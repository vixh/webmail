// Rebuild the operator view at both stream boundaries. Never pass through MCP,
// guest IDs, model prompts, knowledge fragments, or rejected reply text.
export function writerLabel(value: unknown): string | undefined {
  return typeof value === 'string' && /^(?:template|OpenAI|GPT-OSS 20B|Qwen3\.5 (?:9B|4B)|GPT-[56](?:\.\d{1,2})?(?: (?:Sol|Terra|Luna|Astra|mini|nano))?)$/.test(value) ? value : undefined;
}

const kinds = ['availability', 'booking', 'cancel', 'change', 'invoice', 'lost', 'document', 'payment',
  'poststay', 'question', 'info', 'ad', 'other', 'unknown'];
const topics = ['location','photos','buildings','bathroom','dinner','terms','water','deadline','euros',
  'budget','apartment','dogs','coach','online','deposit','method','breakfast','parking','group_enquiry'];
const checks = ['invoice','buyer','dispatch','claim','ask','topic','price','date','confirm','lang','avail','coverage','scope',
  'details','todo_extra','empty','rooms','duration','discount','promise','contact','guests','breakfast','internal',
  'ai','capacity','alternatives','decline','wording','missing'];
function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function pick(value: unknown, options: string[]) {
  return typeof value === 'string' && options.includes(value) ? value : undefined;
}
function count(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1000 ? value : undefined;
}
function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : undefined;
}
function period(value: unknown) {
  const x = obj(value);
  const start = date(x.start), end = date(x.end);
  return start && end && start < end ? {start, end} : undefined;
}
function amount(value: unknown) {
  return typeof value === 'string' && /^\d{1,9}(?:\.\d{1,2})?$/.test(value) ? value : undefined;
}
function bookingSummary(value: unknown) {
  const x = obj(value);
  const state = pick(x.state, ['found','absent','offline','unverified']);
  if (!state) return;
  if (state !== 'found') return {state};
  const total = count(x.count);
  const stays = Array.isArray(x.stays) ? x.stays.slice(0, 3).map(period).filter(p => p !== undefined) : [];
  if (!total || total > 50 || !stays.length || stays.length > total) return {state: 'unverified'};
  return {state, count: total, stays, partial: x.partial === true};
}
function mailSummary(value: unknown) {
  const x = obj(value);
  const thread = count(x.thread), history = count(x.history), sent = count(x.sent);
  if (thread === undefined || history === undefined || sent === undefined || sent > thread + history) return;
  const amounts = thread && sent && x.priorOffer === true && Array.isArray(x.amounts)
    ? x.amounts.slice(0, 3).flatMap(item => {
      const row = obj(item);
      const value = amount(row.value), currency = pick(row.currency, ['CZK','EUR','USD']);
      return value && currency ? [{value, currency}] : [];
    }) : [];
  return {thread, history, sent, last: thread + history ? date(x.last) : undefined, priorOffer: !!amounts.length, amounts};
}
function rateSummary(value: unknown) {
  const x = obj(value);
  const state = pick(x.state, ['verified','prior','manual','group']);
  if (!state) return;
  if (state !== 'verified' && state !== 'group') return {state};
  const total = amount(x.total), nights = count(x.nights);
  const currency = state === 'group' ? 'EUR' : 'CZK';
  if (!total || Number(total) <= 0 || !nights || nights > 30 || x.currency !== currency) return {state: 'manual'};
  return {state, total, currency, nights, breakfast: x.breakfast === true};
}
export function draftTrace(raw: unknown, attempts?: unknown) {
  const x = obj(raw);
  const kind = pick(x.kind, kinds);
  if (!kind) return;
  const request = obj(x.stay), dates = period(request);
  const rate = rateSummary(x.rate);
  const alt = obj(x.alternative);
  const extraBed = alt.available === true && alt.priceSource === 'market_direct+extra_bed' ? amount(alt.total) : undefined;
  const payment = obj(x.payment);
  const r = obj(x.reservation);
  const state = pick(r.state, ['found','absent','multiple','offline','unverified','cancelled']);
  const matched = state === 'found' || state === 'cancelled';
  const generations = Array.isArray(x.generations) ? x.generations.slice(0, 3).flatMap(item => {
    const row = obj(item);
    const writer = writerLabel(row.writer);
    if (!writer || (row.failed !== true && !Array.isArray(row.rejected))) return [];
    const rejected = Array.isArray(row.rejected) ? row.rejected.slice(0, 12).map(c => pick(c, checks) ?? 'other') : [];
    return [{writer, failed: row.failed === true, rejected: [...new Set(rejected)]}];
  }) : [];
  const failed = Array.isArray(attempts) ? attempts.slice(0, 2).flat().slice(0, 12) : [];
  return {
    kind, language: pick(x.language, ['cs','en','de','uk','ru']),
    generations, routeReason: pick(x.routeReason, ['guided', 'utc_reset', 'no_cloud']),
    engine: pick(x.engine, ['auto','local','cloud']), guided: x.guided === true,
    reused: x.reused === true, quoted: x.quoted === true,
    operator: x.operator === true, buyer: x.buyer === true,
    topics: topics.filter(t => Array.isArray(x.topics) && x.topics.includes(t)),
    reservation: state ? {state, start: matched ? date(r.start) : undefined, end: matched ? date(r.end) : undefined,
      documents: matched ? count(r.documents) : undefined} : undefined,
    guestBookings: bookingSummary(x.guestBookings), mail: mailSummary(x.mail),
    stay: dates ? {...dates, group: request.group === true, guests: count(request.guests) || undefined,
      rooms: count(request.rooms) || undefined} : undefined,
    rate,
    alternative: extraBed && Number(extraBed) > 0
      ? {available:true,priceSource:'market_direct+extra_bed',total:extraBed} : undefined,
    payment: Object.keys(payment).length ? {
      total: amount(payment.total), due: date(payment.due), approved: payment.approved === true,
    } : undefined,
    availability: pick(x.availability, ['available','insufficient','unknown']),
    priced: rate ? rate.state === 'verified' : x.priced === true, asked: count(x.asked), answered: count(x.answered),
    rejected: [...new Set(failed.map(c => pick(c, checks) ?? 'other'))],
  };
}
export type DraftTrace = NonNullable<ReturnType<typeof draftTrace>>;
