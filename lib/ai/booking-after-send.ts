import { apiFetch } from '@/lib/browser-navigation';
import { getActiveAccountSlotHeaders } from '@/lib/auth/active-account-slot';
import type { SendEmailResult } from '@/lib/jmap/types';
import type { SentMessage } from '@/lib/plugin-after-send';
import { toast } from '@/stores/toast-store';
import type { BookingChoice } from './booking-types';

export function bookingAfterSend(booking: BookingChoice | undefined, sourceEmailId: string | undefined,
  result: SendEmailResult, message: SentMessage, t: (key: string) => string) {
  if (!booking) return;
  const warn = (key: string) => toast.warning(t('ai_reply.' + key), { duration: 0 });
  if (!sourceEmailId || !result.emailId || !result.emailSubmissionId || result.filingError
    || result.rejectedRecipients?.length || message.delayedUntil
    || (result.scheduled && !Number.isFinite(Date.parse(result.sendAt ?? '')))) {
    warn('reserve_skipped');
    return;
  }
  const headers = { ...getActiveAccountSlotHeaders(), 'Content-Type': 'application/json' };
  const { ticket, room, name, board } = booking;
  return async (sent = result) => {
    if (!sent.emailSubmissionId || sent.emailId !== result.emailId || sent.filingError || sent.rejectedRecipients?.length) {
      warn('reserve_skipped');
      return;
    }
    toast.info(t('ai_reply.reserve_checking'));
    try {
      // Send now replaces the submission and may still hold it for one second.
      if (sent !== result && sent.sendAt) {
        const delay = Date.parse(sent.sendAt) - Date.now();
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, Math.min(delay, 3000)));
      }
      const response = await apiFetch('/api/ai/booking', {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({ emailId: sourceEmailId, submissionId: sent.emailSubmissionId,
          sentId: sent.emailId, ticket, room, name, board, confirmed: true }),
      });
      const reply = await response.json();
      if (response.ok && reply.ok === true && typeof reply.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(reply.id)) {
        const url = 'https://reservations.hotl.cz/reservation/' + reply.id;
        toast.success(t('ai_reply.reserve_done'), { duration: 0, action: {
          label: t('ai_reply.reserve_open'), onClick: () => window.open(url, '_blank', 'noopener,noreferrer'),
        } });
      } else if (reply.reason === 'duplicate' || reply.reason === 'unavailable') {
        warn('reserve_' + reply.reason);
      } else if (response.ok && ['unsent', 'disabled', 'invalid', 'lookup', 'rejected'].includes(reply.reason)) {
        warn('reserve_skipped');
      } else {
        warn('reserve_unknown');
      }
    } catch {
      warn('reserve_unknown');
    }
  };
}
