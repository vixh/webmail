// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { bookingAfterSend } from '../booking-after-send';
import { apiFetch } from '@/lib/browser-navigation';
import { toast } from '@/stores/toast-store';
import { announceSent, cancelAnnouncedSend, releaseAnnouncedSend } from '@/lib/plugin-after-send';

vi.mock('@/lib/browser-navigation', () => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/auth/active-account-slot', () => ({ getActiveAccountSlotHeaders: () => ({'X-JMAP-Cookie-Slot':'2'}) }));
vi.mock('@/stores/toast-store', () => ({toast:{warning:vi.fn(), info:vi.fn(), success:vi.fn()}}));
const choice = { ticket:'signed', room:'2', name:'Guest', guest:'g@example.org', board:'BB' as const,
  adults:2, start:'2030-01-02', end:'2030-01-03' };
const sent = { emailId:'sent', emailSubmissionId:'s1', scheduled:false };
const msg = { to:[choice.guest], cc:[], bcc:[], subject:'Re: hotel' };
const t = (s:string) => s;
beforeEach(() => vi.clearAllMocks());

describe('post-send booking', () => {
  it('only submits after release, and uses the replacement submission on send now', async () => {
    const held = {...sent, scheduled:true, sendAt:new Date(Date.now()+60_000).toISOString()};
    const release = bookingAfterSend(choice,'original',held,msg,t);
    announceSent(held,msg,release);
    cancelAnnouncedSend('s1');
    expect(apiFetch).not.toHaveBeenCalled();
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ok:true,id:'abc',url:'https://invalid.example'}));
    announceSent(held,msg,release);
    releaseAnnouncedSend('s1',{...sent,emailSubmissionId:'new'});
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
    expect(apiFetch).toHaveBeenCalledOnce();
    const [target, init] = vi.mocked(apiFetch).mock.calls[0];
    expect(target).toBe('/api/ai/booking');
    expect(init?.headers).toHaveProperty('X-JMAP-Cookie-Slot', '2');
    expect(JSON.parse(String(init?.body))).toEqual({emailId:'original',submissionId:'new',sentId:'sent',
      ticket:'signed',room:'2',name:'Guest',board:'BB',confirmed:true});
    const open = vi.fn();
    vi.stubGlobal('window', {open});
    try {
      const options = vi.mocked(toast.success).mock.calls[0][1];
      if (typeof options === 'object') options.action?.onClick();
      expect(open).toHaveBeenCalledWith('https://reservations.hotl.cz/reservation/abc','_blank','noopener,noreferrer');
    } finally { vi.unstubAllGlobals(); }
  });

  it('skips missing choice, scheduled or partially failed mail', () => {
    expect(bookingAfterSend(undefined,'original',sent,msg,t)).toBeUndefined();
    expect(bookingAfterSend(choice,'original',sent,{...msg,delayedUntil:'later'},t)).toBeUndefined();
    expect(bookingAfterSend(choice,'original',{...sent,filingError:'error'},msg,t)).toBeUndefined();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('warns without retrying on uncertain write', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('timeout'));
    await bookingAfterSend(choice,'original',sent,msg,t)?.();
    expect(apiFetch).toHaveBeenCalledOnce();
    expect(toast.warning).toHaveBeenCalledWith('ai_reply.reserve_unknown',{duration:0});
  });
});
