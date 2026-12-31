import { expect, it } from 'vitest';
import type { BookingChoice } from '@/lib/ai/booking-types';
import { useProTabStore } from '@/stores/pro-tab-store';

it('keeps a booking only for the selected, open reply and respects cancellation after draft saves', () => {
  const { openComposeTab, clearComposeBooking, updateComposeDraft, closeTab } = useProTabStore.getState();
  const booking: BookingChoice = {
    ticket: 'ticket-for-test-only', room: '101', guest: 'guest@example.org', name: 'Test Guest',
    board: 'BB', start: '2027-01-05', end: '2027-01-06', adults: 2,
  };
  const reply = { mode: 'reply' as const, title: 'Re: Stay', sourceEmailId: 'original' };
  const booked = openComposeTab({ ...reply, sessionId: 1, booking });
  const plain = openComposeTab({ ...reply, sessionId: 2 });
  const data = (id: string) => useProTabStore.getState().tabs.find(t => t.id === id)?.composeData;
  const draft = {
    to: booking.guest, body: 'Hello!', subject: reply.title, mode: reply.mode,
    cc: '', bcc: '', showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', draftId: null,
  };
  updateComposeDraft(booked, draft);
  expect(data(booked)?.booking).toEqual(booking);
  expect(data(booked)?.initialData).not.toHaveProperty('booking');
  expect(data(plain)?.booking).toBeUndefined();
  const persisted = useProTabStore.persist.getOptions().partialize!(useProTabStore.getState());
  expect(JSON.stringify(persisted)).not.toContain(booking.ticket);
  clearComposeBooking(booked);
  updateComposeDraft(booked, { ...draft, body: 'Final text.' });
  expect(data(booked)?.booking).toBeUndefined();
  expect(data(booked)?.initialData?.body).toBe('Final text.');
  closeTab(plain);
  closeTab(booked);
});
