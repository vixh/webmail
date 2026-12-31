import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AiReplyButton } from '../ai-reply-button';
import type { BookingOffer } from '@/lib/ai/booking-types';

const offer: BookingOffer = {
  ticket: 'mock-offer', start:'2027-02-01', end:'2027-02-03', adults:2,
  guest:'guest@example.invalid', name:'Guest Name', breakfast:null, total:'4700.00',
  rooms:[{room:'22',type:'DBL'},{room:'31',type:'DBL'}],
};
const draft = { draft:'We look forward to your visit.', checks:[], ok:true };
const click = (key:string) => fireEvent.click(screen.getByText('ai_reply.' + key));
const field = (key:string) => screen.getByLabelText('ai_reply.' + key);
const change = (key:string, value:string) => fireEvent.change(field(key), {target:{value}});

async function prepare(booking?:BookingOffer, ok=true) {
  const onUse = vi.fn();
  const api = vi.fn(async () => Response.json({...draft,ok,booking}));
  vi.stubGlobal('fetch',api);
  render(<AiReplyButton emailId="stub-message" onUse={onUse} />);
  click('button');
  await act(async () => {click('generate');});
  return {api,onUse};
}
afterEach(() => vi.unstubAllGlobals());

it('shows only eligible offers, keeps ordinary replies unchanged and never submits a booking from this modal', async () => {
  const {onUse,api} = await prepare(offer);
  expect(field('reserve_after_send')).not.toBeChecked();
  expect(screen.queryByText(offer.guest)).toBeNull();
  click('reserve_after_send');
  expect(screen.getByText(offer.guest)).toBeVisible();
  expect(screen.getByText(/2027-02-01/)).toBeVisible();
  expect(screen.getByText(/ai_reply.reserve_no_invoice/)).toBeVisible();
  expect(screen.getByText('ai_reply.insert')).toBeDisabled();
  click('reserve_after_send');
  click('insert');
  expect(onUse).toHaveBeenCalledWith(draft.draft);
  expect(api).toHaveBeenCalledTimes(1);
});

it.each<[BookingOffer | undefined, boolean]>([[undefined,true],[offer,false],[{...offer,rooms:[]},true]])(
  'hides the option without a valid offer or a checked draft',async (booking,ok) => {
    await prepare(booking,ok);
    expect(screen.queryByText('ai_reply.reserve_after_send')).toBeNull();
  });

it('requires valid name, room, meal plan and fresh consent, then hands off only the selected booking', async () => {
  const {onUse,api} = await prepare(offer);
  click('reserve_after_send');
  expect(field('reserve_agreed')).toBeDisabled();
  change('reserve_room','31');
  change('reserve_board','BB');
  change('reserve_name','  ');
  expect(field('reserve_agreed')).toBeDisabled();
  change('reserve_name','  New Guest  ');
  click('reserve_agreed');
  expect(screen.getByText('ai_reply.insert')).toBeEnabled();
  change('reserve_board','RO');
  expect(field('reserve_agreed')).not.toBeChecked();
  expect(screen.getByText('ai_reply.insert')).toBeDisabled();
  click('reserve_agreed');
  click('insert');
  expect(onUse).toHaveBeenCalledWith(draft.draft,{
    name:'New Guest',room:'31',board:'RO',ticket:offer.ticket,guest:offer.guest,
    start:offer.start,end:offer.end,adults:2,
  });
  expect(api).toHaveBeenCalledTimes(1);
});

it('clears consent on editing, closing, generation and changing versions', async () => {
  const {api,onUse} = await prepare({...offer,breakfast:true,rooms:offer.rooms.slice(0,1)});
  const arm = () => {
    expect(field('reserve_after_send')).not.toBeChecked();
    click('reserve_after_send');
    expect(field('reserve_board')).toHaveValue('BB');
    expect(field('reserve_room')).toHaveValue('22');
    click('reserve_agreed');
    expect(field('reserve_agreed')).toBeChecked();
  };
  arm();
  change('draft','Edited');
  arm();
  fireEvent.click(field('close'));
  click('button');
  arm();
  change('changes','Warmer');
  await act(async () => {click('revise');});
  expect(JSON.stringify(api.mock.calls)).not.toContain('mock-offer');
  arm();
  fireEvent.click(field('previous'));
  arm();
  fireEvent.click(field('next'));
  click('insert');
  expect(onUse).toHaveBeenCalledWith(draft.draft);
});
