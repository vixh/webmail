// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { emailHooks, clearAllHooks } from '../plugin-hooks';
import { announceSent, cancelAnnouncedSend, releaseAnnouncedSend, resetAnnouncedSends } from '../plugin-after-send';

const message = { to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi' };

beforeEach(() => {
  vi.useFakeTimers();
  clearAllHooks();
  resetAnnouncedSends();
});
afterEach(() => vi.useRealTimers());

describe('announceSent for a send held back for undo', () => {
  const held = () => ({ scheduled: true, emailId: 'e1', emailSubmissionId: 's1', sendAt: new Date(Date.now() + 10_000).toISOString() });

  it('releases a booking once, following Send now and respecting undo', () => {
    const run = vi.fn();
    announceSent(held(), message, run);
    cancelAnnouncedSend('s1');
    vi.advanceTimersByTime(15_000);
    expect(run).not.toHaveBeenCalled();
    announceSent(held(), message, run);
    const replacement = { ...held(), emailSubmissionId: 's2' };
    releaseAnnouncedSend('s1', replacement);
    vi.advanceTimersByTime(15_000);
    expect(run).toHaveBeenCalledExactlyOnceWith(replacement);
    announceSent(held(), message, run);
    vi.advanceTimersByTime(15_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('never books for later scheduling, filing failure or refusal', () => {
    const run = vi.fn();
    announceSent(held(), { ...message, delayedUntil: held().sendAt }, run);
    announceSent({scheduled: false, filingError: 'failed'}, message, run);
    announceSent({scheduled: false, rejectedRecipients: [{email: 'guest@example.org', smtpReply: '550'}]}, message, run);
    vi.advanceTimersByTime(15_000);
    expect(run).not.toHaveBeenCalled();
  });

  it('reports when the hold runs out', () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    announceSent(held(), message);
    vi.advanceTimersByTime(9_000);
    expect(sent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(sent).toHaveBeenCalledWith({ emailId: 'e1', submissionId: 's1', ...message, scheduledFor: null });
  });

  it('reports at once on "Send now"', () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    announceSent(held(), message);
    releaseAnnouncedSend('s1');
    expect(sent).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('never reports an undone send', () => {
    const sent = vi.fn();
    emailHooks.onAfterEmailSend.register('t', sent);
    announceSent(held(), message);
    cancelAnnouncedSend('s1');
    vi.advanceTimersByTime(20_000);
    expect(sent).not.toHaveBeenCalled();
  });
});
