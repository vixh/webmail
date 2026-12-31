import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { draftTrace } from '@/lib/ai/draft-trace';
import { DraftReport } from '../ai-draft-report';

vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  const t = createTranslator({ locale:'en', messages });
  return { useTranslations: () => t, useLocale: () => 'en' };
});

const period = {start:'2026-03-10', end:'2026-03-11'};
const sample = {
  kind:'booking',language:'cs',topics:['breakfast','deposit','group_enquiry','private'],engine:'cloud',
  stay:{...period, guests:2, rooms:1},
  guestBookings:{state:'found',count:1,stays:[period]},
  mail:{thread:2,history:1,sent:1,last:'2026-02-01',priorOffer:true,amounts:[{currency:'EUR',value:'71'}]},
  rate:{state:'verified',currency:'CZK',total:'2150.00',nights:1,breakfast:true},
};

it('keeps guest history inside a single closed report and distinguishes quoted amounts from current rates', () => {
  const data = draftTrace(sample)!;
  const {container,rerender} = render(<DraftReport data={data} live />);
  expect(screen.getByText('Booking · CS')).toBeVisible();
  expect(container).not.toHaveTextContent('EUR');
  rerender(<DraftReport data={data} />);
  expect(container.querySelectorAll('details')).toHaveLength(1);
  const title = screen.getByText('MailAI checks · Booking · CS');
  expect(title.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(title);
  expect(screen.getByText('Deposit · Breakfast · Group enquiry')).toBeVisible();
  expect(screen.getByText(/Bookings found 1/)).toBeVisible();
  expect(screen.getByText(/In thread 2 · Other 1 · Sent by us 1/)).toBeVisible();
  expect(screen.getByText('Amounts in our email').nextElementSibling).toHaveTextContent('71 EUR');
  expect(screen.getByText('Direct rate estimate').nextElementSibling).toHaveTextContent('2,150 CZK · Nights 1 · Breakfast included');
});

it('limits and filters nested fields at every stream boundary', () => {
  const trace = draftTrace({...sample,
    guestBookings:{state:'found',count:4,guest:'secret',stays:Array(4).fill({...period,price:'secret'})},
    mail:{...sample.mail,body:'secret',amounts:[{value:'secret',currency:'EUR'},{value:'71',currency:'CZK',token:'secret'}]},
    rate:{...sample.rate,url:'secret'}, stay:{...sample.stay,name:'secret'},
  })!;
  expect(trace.guestBookings?.stays).toHaveLength(3);
  expect(trace.mail?.amounts).toEqual([{value:'71',currency:'CZK'}]);
  expect(JSON.stringify(trace)).not.toContain('secret');
  expect(draftTrace(trace)).toEqual(trace);
});

it('discards unverified bookings, malformed dates, impossible counts and invalid rates', () => {
  const trace = draftTrace({...sample,guestBookings:{...sample.guestBookings,state:'offline'},
    stay:{...period,start:'2026-02-30'},mail:{...sample.mail,sent:10},rate:{...sample.rate,currency:'EUR'},priced:true})!;
  expect(trace.guestBookings).toEqual({state:'offline'});
  expect(trace.stay).toBeUndefined();
  expect(trace.mail).toBeUndefined();
  expect(trace.rate).toEqual({state:'manual'});
  expect(trace.priced).toBe(false);
});

it('shows ordered attempts and reasons without exposing intermediate drafts', () => {
  const data = draftTrace({...sample, engine:'auto', routeReason:'guided', generations:[
    {writer:'GPT-OSS 20B',rejected:['ask','ask'],draft:'secret'},
    {writer:'GPT-OSS 20B',rejected:[]},
    {writer:'secret',rejected:[]},
  ]}, [['ask'],[]])!;
  expect(JSON.stringify(data)).not.toContain('secret');
  expect(draftTrace(data)?.generations).toEqual(data.generations);
  render(<DraftReport data={data} />);
  fireEvent.click(screen.getByText('MailAI checks · Booking · CS'));
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveTextContent('GPT-OSS 20B · Draft rejected · Unexpected request');
  expect(items[1]).toHaveTextContent('GPT-OSS 20B · Checks passed');
  expect(screen.getByText(/Auto keeps instructions and edits local/)).toBeVisible();
});

it('distinguishes a blocked correction from a second rejection', () => {
  const data = draftTrace({...sample, generations:[
    {writer:'GPT-6.2 Sol',rejected:['price']}, {writer:'GPT-6.2 Sol',failed:true},
  ]})!;
  render(<DraftReport data={data} />);
  fireEvent.click(screen.getByText('MailAI checks · Booking · CS'));
  expect(screen.getAllByRole('listitem')[1]).toHaveTextContent('GPT-6.2 Sol · No draft received');
});

it('separates group EUR, additional beds and accommodation from other charges', () => {
  const data = draftTrace({kind:'question', rate:{state:'group',total:'1250',currency:'EUR',nights:1},
    alternative:{available:true,total:'4321',priceSource:'market_direct+extra_bed'},
    payment:{approved:true,total:'3700',due:'2028-01-15',name:'secret'}})!;
  const safe = draftTrace(data)!;
  expect(safe).toEqual(data);
  expect(JSON.stringify(safe)).not.toContain('secret');
  render(<DraftReport data={safe}/>);
  expect(screen.getByText('Group total').nextElementSibling).toHaveTextContent('1,250 EUR');
  expect(screen.getByText(/Triple with extra bed/).nextElementSibling).toHaveTextContent('4,321 CZK');
  expect(screen.getByText('Room charge only').nextElementSibling).toHaveTextContent('3,700 CZK');
  expect(screen.getByText('Agreed deposit deadline').nextElementSibling).toHaveTextContent('2028');
  expect(draftTrace({...data,rate:{...data.rate,currency:'CZK'}})?.rate).toEqual({state:'manual'});
});
