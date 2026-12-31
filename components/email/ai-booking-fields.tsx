import { useLocale, useTranslations } from "next-intl";
import type { BookingChoice, BookingOffer } from "@/lib/ai/booking-types";

export interface BookingFields {
  room: string;
  board: BookingChoice["board"] | "";
  name: string;
  confirmed: boolean;
}

export function checkedBooking(offer?: BookingOffer, fields?: BookingFields): BookingChoice | undefined {
  if (!offer || !fields?.confirmed || !fields.board || !offer.rooms.some(r => r.room === fields.room)) return;
  const name = fields.name.trim();
  if (!name || name.length > 200 || /[\p{Cc}<>]/u.test(name)) return;
  const { ticket, start, end, adults, guest } = offer;
  return { ticket, start, end, adults, guest, name, room: fields.room, board: fields.board };
}

interface Props {
  offer: BookingOffer;
  fields?: BookingFields;
  onChange: (fields?: BookingFields) => void;
}

export function AiBookingFields({ offer, fields, onChange }: Props) {
  const t = useTranslations();
  const locale = useLocale();
  const input = "mt-1 h-10 w-full rounded-md border border-input bg-background px-2 text-base sm:text-sm";
  const checkbox = "mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring";
  return (
    <div className="rounded-lg border border-border px-3 py-2 text-sm">
      <label className="flex cursor-pointer items-start gap-2 font-medium">
        <input type="checkbox" className={checkbox} checked={!!fields} aria-expanded={!!fields}
          onChange={event => onChange(event.target.checked ? {
            room: offer.rooms.length === 1 ? offer.rooms[0].room : "",
            board: offer.breakfast === null ? "" : offer.breakfast ? "BB" : "RO",
            name: offer.name, confirmed: false,
          } : undefined)} />
        {t("ai_reply.reserve_after_send")}
      </label>
      {fields && (
        <div className="mt-2 space-y-2">
          <p className="break-words tabular-nums">
            <bdi dir="ltr">{offer.start} – {offer.end}</bdi> · {t("ai_reply.reserve_adults", { count: offer.adults })}
            {" · "}<bdi>{offer.guest}</bdi>
          </p>
          <div className="grid gap-2 sm:grid-cols-[1.4fr_1fr_1.2fr]">
            <label className="min-w-0">
              {t("ai_reply.reserve_name")}
              <input type="text" className={input} dir="auto" autoComplete="off" maxLength={200} required
                value={fields.name} onChange={event => onChange({ ...fields, name: event.target.value, confirmed: false })} />
            </label>
            <label className="min-w-0">
              {t("ai_reply.reserve_room")}
              <select className={input} required value={fields.room}
                onChange={event => onChange({ ...fields, room: event.target.value, confirmed: false })}>
                <option disabled value="">{t("ai_reply.reserve_choose")}</option>
                {offer.rooms.map(r => <option key={r.room} value={r.room}>{r.room} · {r.type}</option>)}
              </select>
            </label>
            <label className="min-w-0">
              {t("ai_reply.reserve_board")}
              <select className={input} required value={fields.board}
                onChange={event => onChange({ ...fields, board: event.target.value === "BB" ? "BB" : "RO", confirmed: false })}>
                <option disabled value="">{t("ai_reply.reserve_choose")}</option>
                <option value="BB">{t("ai_reply.reserve_bb")}</option>
                <option value="RO">{t("ai_reply.reserve_ro")}</option>
              </select>
            </label>
          </div>
          {(!fields.name.trim() || /[\p{Cc}<>]/u.test(fields.name)) &&
            <p role="status" className="text-destructive">{t("ai_reply.reserve_need_name")}</p>}
          <p className="text-muted-foreground">
            {offer.total && <>{t("ai_reply.reserve_quote", { amount: Number(offer.total).toLocaleString(locale) })} </>}
            {t("ai_reply.reserve_no_invoice")} {t("ai_reply.reserve_hint")}
          </p>
          <label className="flex cursor-pointer items-start gap-2">
            <input type="checkbox" className={checkbox} checked={fields.confirmed}
              disabled={!checkedBooking(offer, { ...fields, confirmed: true })}
              onChange={event => onChange({ ...fields, confirmed: event.target.checked })} />
            {t("ai_reply.reserve_agreed")}
          </label>
        </div>
      )}
    </div>
  );
}
