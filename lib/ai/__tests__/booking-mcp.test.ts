/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookingConfigured, createBooking, type BookingInput } from '../booking-mcp';

vi.mock('node:fs', () => ({
  statSync: vi.fn(() => ({ isFile: () => true, mode: 0o640, size: 32 })),
  readFileSync: vi.fn(() => 'fake-token\n'),
}));

const key = 'mailai:message_0001234';
const input: BookingInput = {
  check_in: '2098-01-03', check_out: '2098-01-05', room: '24', adults: 2, type: 'DBL',
  guest_name: 'Guest Test', guest_email: 'Guest@Example.test', board: 'BB',
};
const empty = { count: 0, stays: [] };
const free = { check_in: input.check_in, check_out: input.check_out, total_available: 1,
  available: [{ num: 24, type: 'DBL', beds: 2 }] };
const ok = { ok: true, client_request_id: key, replayed: false, room: '24',
  check_in: input.check_in, check_out: input.check_out, _id: 'bookingID' };

function reply(id: number, result: unknown, stream = false) {
  const text = JSON.stringify({ jsonrpc: '2.0', id, result: {
    content: [{ type: 'text', text: JSON.stringify(result) }],
  } });
  return stream ? new Response('event: message\r\ndata: ' + text + '\r\n\r\n',
    { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }) : Response.json(JSON.parse(text));
}
const send = vi.fn<typeof fetch>();
beforeEach(() => {
  send.mockReset();
  vi.stubGlobal('fetch', send);
  vi.stubEnv('MAILAI_BOOKING_TOKEN_FILE', '/mock/booking.token');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('booking after a checked hotel reply', () => {
  it('only uses the separate token file and blocks unconfigured mailboxes', async () => {
    expect(bookingConfigured()).toBe(true);
    vi.stubEnv('MAILAI_BOOKING_TOKEN_FILE', '');
    expect(bookingConfigured()).toBe(false);
    expect(await createBooking(input, key)).toEqual({ ok: false, reason: 'disabled' });
    expect(send).toHaveBeenCalledTimes(0);
  });

  it('permits one scoped MCP write after exact checks with no invoice or mail options', async () => {
    const stay = { ...input, cancelled: true };
    const previous = { ...input, cancelled: false, check_in: '2098-01-01', check_out: input.check_in };
    send.mockResolvedValueOnce(reply(1, { count: 2, stays: [stay, previous] }, true))
      .mockResolvedValueOnce(reply(2, free)).mockResolvedValueOnce(reply(3, ok, true));
    const extra = { ...input, items: [{ price: 42 }], option_date: '2098-01-01', details: 'private' };
    expect(await createBooking(extra, key)).toEqual({ ok: true, id: 'bookingID', replayed: false,
      url: 'https://reservations.hotl.cz/reservation/bookingID' });
    const params = send.mock.calls.map(([url, opts]) => {
      expect(url).toBe('https://reservations.hotl.cz/mcp');
      expect(opts).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store',
        headers: { Authorization: 'Bearer fake-token' } });
      return JSON.parse(String(opts?.body)).params;
    });
    expect(params).toEqual([
      { name: 'get_guest_history', arguments: { query: 'guest@example.test' } },
      { name: 'check_availability', arguments: { check_in: input.check_in, check_out: input.check_out, min_adults: 2,
        allow_extra_bed: false, include_alternatives: false } },
      { name: 'create_reservation', arguments: { check_in: input.check_in, check_out: input.check_out,
        room: '24', adults: 2, board: 'BB', guest_name: 'Guest Test', guest_email: 'guest@example.test',
        client_request_id: key } },
    ]);
  });

  it('rejects invalid dates, email, room, party and missing stable key before lookup', async () => {
    for (const bad of [{ check_in: '2098-02-31' }, { check_out: input.check_in }, { adults: 0 },
      { guest_email: 'invalid' }, { guest_name: ' ' }, { room: '24/25' }]) {
      expect(await createBooking({ ...input, ...bad }, key)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(await createBooking(input, '')).toEqual({ ok: false, reason: 'invalid' });
    expect(send).toHaveBeenCalledTimes(0);
  });

  it('does not duplicate overlapping reservations even in another room', async () => {
    send.mockResolvedValueOnce(reply(1, { count: 1, stays: [{ ...input, room: '33', check_in: '2098-01-04', cancelled: false }] }));
    expect(await createBooking(input, key)).toEqual({ ok: false, reason: 'duplicate' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('fails closed on truncated, invalid or failed history checks', async () => {
    for (const body of [reply(1, { count: 50, stays: Array(50).fill({ ...input, cancelled: true }) }),
      reply(1, { count: 1, stays: [{ check_in: 'unknown' }] }), reply(2, empty),
      new Response('', { status: 403 }), Response.json({ error: 'failed' })]) {
      send.mockResolvedValueOnce(body);
      expect(await createBooking(input, key)).toEqual({ ok: false, reason: 'lookup' });
    }
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('requires the exact room, date range, category and sufficient beds still available', async () => {
    for (const item of [{ num: '23' }, { beds: 1 }, { type: 'SGL' }]) {
      send.mockResolvedValueOnce(reply(1, empty)).mockResolvedValueOnce(reply(2, {
        ...free, available: [{ ...free.available[0], ...item }],
      }));
      expect(await createBooking(input, key)).toEqual({ ok: false, reason: 'unavailable' });
    }
    send.mockResolvedValueOnce(reply(1, empty)).mockResolvedValueOnce(reply(2, { ...free, check_in: '2098-01-02' }));
    expect(await createBooking(input, key)).toEqual({ ok: false, reason: 'lookup' });
    expect(send).toHaveBeenCalledTimes(8);
  });

  it('does not retry or report success for a timed out or malformed write', async () => {
    for (const final of [new Error('timeout'), reply(3, { ...ok, _id: '../fake' }), reply(3, { ...ok, client_request_id: 'other' })]) {
      send.mockResolvedValueOnce(reply(1, empty)).mockResolvedValueOnce(reply(2, free));
      if (final instanceof Error) send.mockRejectedValueOnce(final);
      else send.mockResolvedValueOnce(final);
      expect(await createBooking(input, key)).toEqual({ ok: false, reason: 'uncertain' });
    }
    expect(send).toHaveBeenCalledTimes(9);
  });

  it('distinguishes replay, cancelled replay and a room taken concurrently', async () => {
    for (const [result, expected] of [
      [{ ...ok, replayed: true, cancelled: false }, { ok: true, replayed: true }],
      [{ ...ok, replayed: true, cancelled: true }, { ok: false, reason: 'rejected' }],
      [{ error: 'Room not available for requested dates' }, { ok: false, reason: 'unavailable' }],
    ] as const) {
      send.mockResolvedValueOnce(reply(1, empty)).mockResolvedValueOnce(reply(2, free)).mockResolvedValueOnce(reply(3, result));
      expect(await createBooking(input, key)).toMatchObject(expected);
    }
    expect(send).toHaveBeenCalledTimes(9);
  });
});
