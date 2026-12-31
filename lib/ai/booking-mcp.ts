// Server only. The caller must verify the operator, accepted reply and original
// guest message before supplying these fields. Never expose the MCP token to MailAI.
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export interface BookingInput {
  check_in: string;
  check_out: string;
  room: string;
  type: 'SGL' | 'DBL' | 'TRPL';
  adults: number;
  guest_name: string;
  guest_email: string;
  board: 'BB' | 'RO';
}

export type BookingResult =
  | { ok: true; id: string; url: string; replayed: boolean }
  | { ok: false; reason: 'disabled' | 'invalid' | 'duplicate' | 'unavailable' | 'lookup' | 'rejected' | 'uncertain' };

const HOST = 'https://reservations.hotl.cz';
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' });

function tokenFromFile(): string | undefined {
  const file = process.env.MAILAI_BOOKING_TOKEN_FILE;
  if (!file || !isAbsolute(file)) return;
  try {
    const meta = statSync(file);
    if (!meta.isFile() || (meta.mode & 0o027) !== 0 || meta.size > 4096) return;
    const token = readFileSync(file, 'utf8').trim();
    if (/^[!-~]+$/.test(token)) return token;
  } catch {
    // An absent or unreadable token disables the action.
  }
}

export function bookingConfigured(): boolean {
  return !!tokenFromFile();
}

function date(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function call(token: string, id: number, name: 'check_availability' | 'get_guest_history' | 'create_reservation',
                    args: Record<string, unknown>) {
  const response = await fetch(HOST + '/mcp', {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: 'Bearer ' + token, 'MCP-Protocol-Version': '2025-03-26',
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (!response.ok) throw new Error('Reservations unavailable');
  const body = await response.text();
  const data = response.headers.get('content-type')?.startsWith('text/event-stream')
    ? body.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')
    : body;
  const rpc: unknown = JSON.parse(data);
  if (!record(rpc) || rpc.jsonrpc !== '2.0' || rpc.id !== id || rpc.error || !record(rpc.result)
      || rpc.result.isError || !Array.isArray(rpc.result.content) || rpc.result.content.length !== 1) {
    throw new Error('Invalid RPC reply');
  }
  const item = rpc.result.content[0];
  if (item?.type !== 'text' || typeof item.text !== 'string') throw new Error('Invalid MCP reply');
  const result: unknown = JSON.parse(item.text);
  if (!record(result)) throw new Error('Invalid reservation data');
  return result;
}

export async function createBooking(input: BookingInput, clientRequestId: string): Promise<BookingResult> {
  const token = tokenFromFile();
  if (!token) return { ok: false, reason: 'disabled' };
  const { check_in, check_out, room, adults, type, guest_name, guest_email, board } = input;
  if (!date(check_in) || !date(check_out) || check_out <= check_in || check_in < today.format(Date.now())
      || typeof room !== 'string' || !/^[1-9]\d{0,3}$/.test(room)
      || !['SGL', 'DBL', 'TRPL'].includes(type) || !Number.isInteger(adults) || adults < 1
      || !['BB', 'RO'].includes(board) || typeof guest_name !== 'string' || !guest_name.trim()
      || guest_name.length > 200 || /[\p{Cc}<>]/u.test(guest_name)
      || typeof guest_email !== 'string' || guest_email.length > 254
      || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(guest_email)
      || typeof clientRequestId !== 'string' || !/^[a-zA-Z0-9_:-]{16,128}$/.test(clientRequestId)) {
    return { ok: false, reason: 'invalid' };
  }
  const email = guest_email.toLowerCase();
  let writing = false;
  try {
    // get_guest_history is an uncached exact lookup. Refuse truncated histories.
    const history = await call(token, 1, 'get_guest_history', { query: email });
    if (history.error || !Array.isArray(history.stays) || history.count !== history.stays.length || history.count >= 50) {
      return { ok: false, reason: 'lookup' };
    }
    for (const stay of history.stays) {
      if (!record(stay) || typeof stay.cancelled !== 'boolean' || !date(stay.check_in)
          || !date(stay.check_out) || stay.check_out < stay.check_in) return { ok: false, reason: 'lookup' };
      if (!stay.cancelled && stay.check_in < check_out && stay.check_out > check_in) {
        return { ok: false, reason: 'duplicate' };
      }
    }

    const free = await call(token, 2, 'check_availability', {
      check_in, check_out, min_adults: adults, allow_extra_bed: false, include_alternatives: false,
    });
    if (free.error || free.check_in !== check_in || free.check_out !== check_out || !Array.isArray(free.available)
        || free.total_available !== free.available.length) return { ok: false, reason: 'lookup' };
    const matches = free.available.filter(r => record(r) && String(r.num) === room);
    if (matches.length !== 1 || matches[0].type !== type || !Number.isInteger(matches[0].beds) || matches[0].beds < adults) {
      return { ok: false, reason: 'unavailable' };
    }

    // One write only. Never pass through invoice items, option dates or extra fields.
    writing = true;
    const result = await call(token, 3, 'create_reservation', {
      check_in, check_out, room, adults, board, guest_name: guest_name.trim(), guest_email: email,
      client_request_id: clientRequestId,
    });
    if (result.error === 'Room not available for requested dates') return { ok: false, reason: 'unavailable' };
    if (result.error || result.cancelled) return { ok: false, reason: 'rejected' };
    const id = result._id;
    if (result.ok !== true || result.client_request_id !== clientRequestId || typeof result.replayed !== 'boolean'
        || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)
        || result.check_in !== check_in || result.check_out !== check_out || String(result.room) !== room) {
      return { ok: false, reason: 'uncertain' };
    }
    return { ok: true, id, url: HOST + '/reservation/' + encodeURIComponent(id), replayed: result.replayed };
  } catch {
    // Never let a booking failure turn into a resend of the guest's message.
    return { ok: false, reason: writing ? 'uncertain' : 'lookup' };
  }
}
