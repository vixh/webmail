// Server only. Bind the selectable rooms to the verified draft and mailbox.
// No model-produced text, HTML or client-provided dates become MCP arguments.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { MailContext } from './mail-context';
import { firstMessageId } from './mail-context';
import { result, type JmapCall } from './jmap-context';
import type { Email, EmailSubmission } from '../jmap/types';
import type { DraftTrace } from './draft-trace';
import { bookingConfigured, createBooking, type BookingInput } from './booking-mcp';
import type { BookingOffer } from './booking-types';

function bookingMailbox(username: string): boolean {
  const account = username.toLowerCase();
  return /^[^@,\s]+@marie-luisa\.cz$/.test(account)
    && (process.env.MAILAI_BOOKING_MAILBOXES ?? '').split(',').some(entry => entry.trim().toLowerCase() === account);
}

const validId = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,255}$/.test(s);
const allowedType = (s: unknown): s is BookingInput['type'] => s === 'SGL' || s === 'DBL' || s === 'TRPL';
const address = (s?: string) => s?.trim().toLowerCase();
const lifetime = 30 * 60_000;
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' });

function signature(key: Buffer, encoded: string) {
  return createHmac('sha256', key).update('mailai-booking-v1:').update(encoded).digest();
}

export function eligible(account: {username:string; trusted:boolean}) {
  return account.trusted === true && bookingMailbox(account.username) && bookingConfigured();
}

interface Ticket {
  start: string; end: string; adults: number; rooms: BookingOffer['rooms'];
  mailbox: string; emailId: string; guest: string; messageId: string; issued: number;
}

export function bookingOffer(key: Buffer, mailbox: string, context: MailContext, trace: DraftTrace | undefined,
                             options: unknown, breakfast: unknown): BookingOffer | undefined {
  const {current,guest} = context;
  const stay = trace?.stay;
  if (!bookingMailbox(mailbox) || !validId(current.id) || !current.messageId
      || !/^<[^<>\s]{1,998}>$/.test(current.messageId)
      || !guest || guest.length > 254 || guest !== address(guest) || guest.endsWith('@marie-luisa.cz')
      || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(guest)
      || current.direction !== 'in' || current.from !== guest || current.truncated || !trace
      || !['availability','booking'].includes(trace.kind) || trace.availability !== 'available'
      || trace.reservation || !stay || stay.group || (stay.rooms && stay.rooms !== 1)
      || stay.start < today.format(Date.now()) || stay.start >= stay.end
      || !stay.guests || stay.guests > 3 || !Array.isArray(options)) return;
  if (trace.guestBookings?.stays?.some(s => s.start < stay.end && s.end > stay.start)) return;
  const rooms = options.filter(r => r && typeof r.room === 'string' && /^[1-9]\d{0,3}$/.test(r.room)
      && allowedType(r.type)).slice(0,40).map(({room,type})=>({room,type}));
  if (!rooms.length || new Set(rooms.map(r => r.room)).size !== rooms.length) return;
  const {start,end,guests:adults} = stay;
  const details: Ticket = {start,end,adults,rooms,mailbox,emailId:current.id,guest,messageId:current.messageId,issued:Date.now()};
  const encoded = Buffer.from(JSON.stringify(details)).toString('base64url');
  const ticket = encoded + '.' + signature(key,encoded).toString('base64url');
  return {ticket,start,end,adults,rooms,name:current.fromName,guest,breakfast:typeof breakfast === 'boolean' ? breakfast : null,
    total:trace.rate?.state === 'verified' ? trace.rate.total : undefined};
}

function verify(key: Buffer, ticket: unknown): Ticket | undefined {
  if (typeof ticket !== 'string' || ticket.length > 7000) return;
  const [encoded,mac,...rest] = ticket.split('.');
  if (!encoded || !mac || rest.length) return;
  const supplied = Buffer.from(mac,'base64url');
  if (supplied.length !== 32 || supplied.toString('base64url') !== mac
      || !timingSafeEqual(supplied,signature(key,encoded))) return;
  const data = JSON.parse(Buffer.from(encoded,'base64url').toString('utf8')) as Ticket;
  if (data.issued > Date.now() || Date.now()-data.issued > lifetime) return;
  return data;
}

type Session = {accountId: string; call: JmapCall};
async function sentReply(jmap: Session, ticket: Ticket, sentId: string, subId: string, retry = true): Promise<boolean> {
  const {call,accountId} = jmap;
  const rows = await call([
    ['Email/get',{accountId,ids:[ticket.emailId,sentId],properties:['id','mailboxIds','keywords','from','to','cc','bcc','messageId','inReplyTo']},'mail'],
    ['Mailbox/get',{accountId,ids:null,properties:['id','role']},'folders'],
    ['Identity/get',{accountId,ids:null,properties:['id','email']},'identities'],
    ['EmailSubmission/get',{accountId,ids:[subId],properties:['id','identityId','emailId','sendAt','undoStatus','deliveryStatus','envelope']},'submission'],
  ]);
  const messages = result<{list:Email[]}>(rows,'mail').list;
  const original = messages.find(m=>m.id===ticket.emailId);
  const sent = messages.find(m=>m.id===sentId);
  const submitted = result<{list:EmailSubmission[]}>(rows,'submission').list.find(s=>s.id===subId);
  const folders = result<{list:{id:string;role:string}[]}>(rows,'folders').list;
  const identities = result<{list:{id:string;email:string}[]}>(rows,'identities').list;
  const sender = address(sent?.from?.[0]?.email);
  if (!original || !sent || original.keywords?.$draft || original.from?.length!==1
    || firstMessageId(original.messageId)!==ticket.messageId
    || address(original.from?.[0]?.email)!==ticket.guest || firstMessageId(sent.inReplyTo)!==ticket.messageId
    || (Array.isArray(sent.inReplyTo) && sent.inReplyTo.length!==1)
    || sent.from?.length!==1 || !sender?.endsWith('@marie-luisa.cz')
    || sent.to?.length!==1 || address(sent.to[0].email)!==ticket.guest
    || sent.cc?.length || sent.bcc?.length
    || !submitted || submitted.emailId!==sent.id
    || !identities.some(i=>i.id===submitted.identityId && address(i.email)===sender)
    || submitted.envelope?.rcptTo?.length!==1 || address(submitted.envelope.rcptTo[0].email)!==ticket.guest
    || Object.values(submitted.deliveryStatus ?? {}).some(s=>s.delivered==='no')) return false;
  const when=Date.parse(submitted.sendAt ?? '');
  if (!Number.isFinite(when) || when < ticket.issued - 1000 || when > Date.now()+1000) return false;
  // Give an expiring undo window one chance to settle. Only repeat reads.
  if (retry && submitted.undoStatus==='pending') {
    await new Promise(resolve => setTimeout(resolve, 1500));
    return sentReply(jmap,ticket,sentId,subId,false);
  }
  return submitted.undoStatus==='final' && !sent.keywords?.$draft
    && folders.some(f=>f.role==='sent' && sent.mailboxIds?.[f.id]===true);
}

export async function finishBooking(key:Buffer, mailbox:string, emailId:string, body: Record<string,unknown>,
                                    openSession: () => Promise<Session>) {
  const ticket = verify(key,body.ticket);
  const {sentId,submissionId,room,name,board} = body;
  const selection = ticket?.rooms.find(r=>r.room===room);
  if (!ticket || !bookingMailbox(mailbox) || ticket.mailbox!==mailbox || ticket.emailId!==emailId
      || !validId(sentId) || !validId(submissionId) || sentId===emailId || body.confirmed!==true
      || !selection || !allowedType(selection.type) || typeof name!=='string' || !name.trim()
      || name.length>200 || /[\p{Cc}<>]/u.test(name) || (board!=='BB' && board!=='RO'))
    return {ok:false,reason:'invalid'} as const;
  if (!await sentReply(await openSession(),ticket,sentId,submissionId)) return {ok:false,reason:'unsent'} as const;
  // Same incoming message across both mailboxes or draft versions => same reservation key.
  const keyId='mailai:'+createHash('sha256').update(ticket.messageId).digest('hex');
  return createBooking({check_in:ticket.start,check_out:ticket.end,adults:ticket.adults,
    room:selection.room,type:selection.type,guest_name:name.trim(),guest_email:ticket.guest,board},keyId);
}
