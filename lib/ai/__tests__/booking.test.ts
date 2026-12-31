/** @vitest-environment node */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/ai/booking/route';
import { bookingOffer } from '../booking';
import { bookingConfigured, createBooking } from '../booking-mcp';
import { draftTrace } from '../draft-trace';
import { resetAiLimits } from '../limit';
import type { JmapCall, JmapMethodCall } from '../jmap-context';
import type { MailContext } from '../mail-context';
import { openJmap } from '../request';

const mailbox = 'test-desk-a@marie-luisa.cz';
const guest = 'guest@example.org';
const key = Buffer.alloc(32, 7);
const stay = { start: '2098-01-03', end: '2098-01-05', guests: 2, rooms: 1 };
const trace = { kind: 'booking', stay, availability: 'available', guestBookings: { state: 'absent' } };
const options = [{ room: '24', type: 'DBL' }];
const context: MailContext = {
  guest, current: {
    id: 'm1', threadId: 't1', messageId: '<message@example.org>', date: '2097-11-03',
    direction: 'in', from: guest, fromName: 'Test Guest', to: [mailbox],
    subject: 'Reservation', text: 'One double room', truncated: false, source: 'current',
  }, thread: [], history: [], dropped: 0,
};
const success = { ok: true, id: 'r1', url: 'https://reservations.hotl.cz/reservation/r1', replayed: false } as const;
let creds: { username: string; trusted: boolean } | null;
const call = vi.fn<JmapCall>();
vi.mock('@/lib/stalwart/credentials', () => ({ getStalwartCredentials: async () => creds }));
vi.mock('../agent', () => ({ loadAgentConfig: () => ({ key }) }));
vi.mock('../request', async orig => ({
  ...await orig<typeof import('../request')>(), openJmap: vi.fn(),
}));
vi.mock('../booking-mcp', () => ({ bookingConfigured: vi.fn(), createBooking: vi.fn() }));

function offer(overrides = {}, rooms: unknown = options, mail = context) {
  return bookingOffer(key, mailbox, mail, draftTrace({ ...trace, ...overrides }), rooms, true);
}

function request(overrides = {}, site = 'same-origin') {
  return new NextRequest('https://webmail.example.org/api/ai/booking', {
    method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': site },
    body: JSON.stringify({
      emailId: 'm1', ticket: offer()!.ticket, sentId: 'm2', submissionId: 's1',
      confirmed: true, room: '24', name: ' Test Guest ', board: 'BB', ...overrides,
    }),
  });
}

function rows(submission = {}, sent = {}, original = {}): JmapMethodCall[] {
  return [
    ['Email/get', { list: [
      { id: 'm1', from: [{ email: guest }], messageId: ['message@example.org'], ...original },
      { id: 'm2', from: [{ email: mailbox }], inReplyTo: ['message@example.org'],
        to: [{ email: guest }], mailboxIds: { S: true }, keywords: {}, ...sent },
    ] }, 'mail'],
    ['Mailbox/get', { list: [{ id: 'S', role: 'sent' }] }, 'folders'],
    ['Identity/get', { list: [{ id: 'i1', email: mailbox }] }, 'identities'],
    ['EmailSubmission/get', { list: [{
      id: 's1', identityId: 'i1', emailId: 'm2', sendAt: new Date().toISOString(), undoStatus: 'final',
      envelope: { rcptTo: [{ email: guest }] }, deliveryStatus: { [guest]: { delivered: 'yes' } },
      ...submission,
    }] }, 'submission'],
  ];
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('AI_REPLY_ENABLED', 'true');
  vi.stubEnv('MAILAI_BOOKING_MAILBOXES', mailbox + ', test-desk-b@marie-luisa.cz');
  resetAiLimits();
  creds = { username: mailbox, trusted: true };
  vi.mocked(bookingConfigured).mockReturnValue(true);
  vi.mocked(createBooking).mockResolvedValue(success);
  vi.mocked(openJmap).mockResolvedValue({ accountId: 'A', call });
  call.mockImplementation(async () => rows());
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('Reservation offer', () => {
  it('requires an exact mailbox match even when a ticket was issued before access was removed', async () => {
    const pending = request();
    vi.stubEnv('MAILAI_BOOKING_MAILBOXES', undefined);
    expect(offer()).toBeUndefined();
    expect((await POST(pending)).status).toBe(403);
    vi.stubEnv('MAILAI_BOOKING_MAILBOXES', '*,x' + mailbox);
    expect(offer()).toBeUndefined();
    expect(openJmap).not.toHaveBeenCalled();
    expect(createBooking).not.toHaveBeenCalled();
  });

  it('only offers suitable rooms for a verified single stay', () => {
    expect(offer({ kind: 'availability' }, [...options, { room: '0', type: 'SGL' }, { room: '2', type: 'unknown' }]))
      .toMatchObject({ rooms: options, breakfast: true, guest, adults: 2, name: 'Test Guest' });
    for (const change of [
      { kind: 'change' }, { kind: 'invoice' }, { availability: 'unknown' }, { reservation: { state: 'found' } },
      { stay: { ...stay, group: true } }, { stay: { ...stay, rooms: 2 } }, { stay: { ...stay, guests: 4 } },
      { stay: { ...stay, start: '2000-01-01' } }, { stay: { ...stay, start: stay.end } },
      { guestBookings: { state: 'found', count: 1, stays: [stay] } },
    ]) expect(offer(change)).toBeUndefined();
    expect(offer({}, [])).toBeUndefined();
    expect(offer({}, [...options, ...options])).toBeUndefined();
    for (const change of [{ messageId: null }, { from: mailbox }, { truncated: true }, { direction: 'out' as const }]) {
      expect(offer({}, options, { ...context, current: { ...context.current, ...change } })).toBeUndefined();
    }
  });
});

describe('POST /api/ai/booking', () => {
  it('requires same-origin, a trusted authorized session, a valid mail id and enabled booking', async () => {
    expect((await POST(request({}, 'cross-site'))).status).toBe(403);
    expect((await POST(request({ emailId: 'invalid id' }))).status).toBe(400);
    expect((await POST(request({ ticket: 'x'.repeat(9100) }))).status).toBe(413);
    creds = null;
    expect((await POST(request())).status).toBe(401);
    creds = { username: mailbox, trusted: false };
    expect((await POST(request())).status).toBe(403);
    creds = { username: 'other@marie-luisa.cz', trusted: true };
    expect((await POST(request({ username: mailbox }))).status).toBe(403);
    creds = { username: mailbox, trusted: true };
    vi.mocked(bookingConfigured).mockReturnValue(false);
    expect((await POST(request())).status).toBe(403);
    vi.stubEnv('AI_REPLY_ENABLED', '');
    expect((await POST(request())).status).toBe(404);
    expect(openJmap).not.toHaveBeenCalled();
    expect(createBooking).not.toHaveBeenCalled();
  });

  it('uses the signed stay only and returns the reservation link with no-store', async () => {
    const response = await POST(request({
      check_in: '2099-01-01', guest: 'other@example.org', adults: 3, client_request_id: 'other',
      create_invoice: true, send: true,
    }));
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(success);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0][0].every(([method, args]) => method.endsWith('/get') && args.accountId === 'A')).toBe(true);
    expect(createBooking).toHaveBeenCalledTimes(1);
    expect(createBooking).toHaveBeenCalledWith({
      check_in: stay.start, check_out: stay.end, guest_name: 'Test Guest', guest_email: guest, adults: 2,
      board: 'BB', room: '24', type: 'DBL',
    }, expect.stringMatching(/^mailai:[a-f0-9]{64}$/));
  });

  it('rejects altered, expired or cross-account tickets and invalid selections before reading messages', async () => {
    vi.useFakeTimers();
    const { ticket } = offer()!;
    for (const change of [
      { ticket: ticket + '!' }, { ticket: 'x' + ticket }, { ticket: '' }, { emailId: 'other' },
      { name: ' ' }, { name: '<test>' }, { name: 'x'.repeat(201) }, { name: 'a\nb' }, { room: '25' },
      { board: 'HB' }, { confirmed: 'true' }, { confirmed: false }, { sentId: 'm1' }, { submissionId: '?' },
    ]) expect(await (await POST(request(change))).json()).toEqual({ ok: false, reason: 'invalid' });
    creds = { username: 'test-desk-b@marie-luisa.cz', trusted: true };
    expect(await (await POST(request({ ticket }))).json()).toEqual({ ok: false, reason: 'invalid' });
    creds = { username: mailbox, trusted: true };
    vi.advanceTimersByTime(31 * 60_000);
    expect(await (await POST(request({ ticket }))).json()).toEqual({ ok: false, reason: 'invalid' });
    expect(openJmap).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(createBooking).not.toHaveBeenCalled();
  });

  it('requires the correct sent reply, guest, sender identity and final accepted submission', async () => {
    const other = [{ email: 'other@example.org' }];
    for (const response of [
      rows({ undoStatus: 'canceled' }), rows({ emailId: 'other' }), rows({ identityId: 'other' }),
      rows({ sendAt: '2020-01-01T10:00:00Z' }), rows({ sendAt: '2099-01-01T10:00:00Z' }),
      rows({ deliveryStatus: { [guest]: { delivered: 'no' } } }), rows({ envelope: { rcptTo: other } }),
      rows({ envelope: { rcptTo: [...other, { email: guest }] } }), rows({}, { mailboxIds: { I: true } }),
      rows({}, { keywords: { $draft: true } }), rows({}, { from: other }), rows({}, { to: other }),
      rows({}, { cc: other }), rows({}, { bcc: other }), rows({}, { inReplyTo: ['other'] }),
      rows({}, {}, { from: other }), rows({}, {}, { messageId: ['other'] }),
    ]) {
      call.mockResolvedValueOnce(response);
      expect(await (await POST(request())).json()).toEqual({ ok: false, reason: 'unsent' });
    }
    expect(createBooking).not.toHaveBeenCalled();
  });

  it.each(['final', 'canceled', 'pending'])('rechecks pending once, then handles %s', async status => {
    vi.useFakeTimers();
    call.mockResolvedValueOnce(rows({ undoStatus: 'pending' })).mockResolvedValueOnce(rows({ undoStatus: status }));
    const response = POST(request());
    await vi.advanceTimersByTimeAsync(1500);
    expect(await (await response).json()).toEqual(status === 'final' ? success : { ok: false, reason: 'unsent' });
    expect(call).toHaveBeenCalledTimes(2);
    expect(createBooking).toHaveBeenCalledTimes(status === 'final' ? 1 : 0);
  });

  it('reuses the incoming message key across versions and returns duplicate and uncertain without retries', async () => {
    vi.mocked(createBooking).mockResolvedValueOnce({ ok: false, reason: 'uncertain' })
      .mockResolvedValueOnce({ ok: false, reason: 'duplicate' });
    for (const reason of ['uncertain', 'duplicate']) {
      expect(await (await POST(request())).json()).toEqual({ ok: false, reason });
    }
    expect(createBooking).toHaveBeenCalledTimes(2);
    expect(vi.mocked(createBooking).mock.calls[0][1]).toBe(vi.mocked(createBooking).mock.calls[1][1]);
  });

  it('fails closed without leaking JMAP errors or writing when the submission cannot be checked', async () => {
    call.mockRejectedValueOnce(new Error('private data'));
    const res = await POST(request());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Booking status unknown' });
    expect(createBooking).not.toHaveBeenCalled();
  });
});
