import { useLocale, useTranslations } from "next-intl";
import type { DraftTrace } from "@/lib/ai/draft-trace";

export function DraftReport({ data, live = false }: { data: DraftTrace; live?: boolean }) {
  const t = useTranslations();
  const locale = useLocale();
  const { guestBookings: bookings, mail, rate, reservation, stay } = data;
  const title = [t("ai_reply.kind_" + data.kind), data.language?.toUpperCase()].filter(Boolean).join(" · ");
  if (live) return <p className="text-sm text-muted-foreground">{title}</p>;

  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const dates = (start: string, end: string) => day.formatRange(new Date(start), new Date(end));
  const price = (value: string, currency: string) => Number(value).toLocaleString(locale) + " " + currency;
  const lines = [
    data.engine && t("ai_reply.mode_" + data.engine),
    data.routeReason && t("ai_reply.route_" + data.routeReason),
    data.guided && data.routeReason !== "guided" && t("ai_reply.guided"),
    data.quoted && t("ai_reply.quoted"),
    data.reused && t("ai_reply.reused"),
  ].filter(Boolean);
  const periods = bookings?.stays?.filter(s => s.start !== reservation?.start || s.end !== reservation?.end) ?? [];
  const rows = [
    ["guest_topics", data.topics.map(k => t("ai_reply.subject_" + k))],
    ["guest_request", stay ? [
      dates(stay.start, stay.end), stay.guests && t("ai_reply.guest_people", { count: stay.guests }),
      stay.rooms && t("ai_reply.guest_rooms", { count: stay.rooms }), stay.group && t("ai_reply.guest_group"),
    ] : []],
    ["guest_reference", reservation ? [
      t("ai_reply.match_" + reservation.state),
      reservation.start && reservation.end && dates(reservation.start, reservation.end),
      reservation.documents !== undefined && t("ai_reply.documents", { count: reservation.documents }),
    ] : []],
    ["guest_matches", bookings ? [
      bookings.count ? t("ai_reply.guest_count", { count: bookings.count }) : t("ai_reply.match_" + bookings.state),
      ...periods.map(s => dates(s.start, s.end)), bookings.partial && t("ai_reply.guest_partial"),
    ] : []],
    ["guest_mail", mail ? [
      mail.thread + mail.history ? t("ai_reply.guest_messages", { thread: mail.thread, history: mail.history, sent: mail.sent }) : t("ai_reply.guest_no_mail"),
      mail.last && t("ai_reply.guest_last", { date: day.format(new Date(mail.last)) }),
    ] : []],
    ["guest_previous", mail?.amounts.map(a => price(a.value, a.currency)) ?? []],
    ["guest_inventory", [data.availability && t("ai_reply.rooms_" + data.availability)]],
    [rate?.state === "group" ? "guest_group_total" : "guest_rate", rate?.total && rate.currency ? [
      price(rate.total, rate.currency), t("ai_reply.guest_nights", { count: rate.nights }),
      rate.breakfast && t("ai_reply.guest_breakfast"),
    ] : [rate ? t("ai_reply.guest_" + rate.state) : data.priced && t("ai_reply.rate_found")]],
    ["guest_extra_bed", [data.alternative && price(data.alternative.total, "CZK")]],
    ["guest_accommodation", [data.payment?.total && price(data.payment.total, "CZK")]],
    ["guest_deadline", [data.payment?.approved && data.payment.due && day.format(new Date(data.payment.due))]],
    ["guest_invoice", [
      data.kind === "invoice" && t(data.operator ? "ai_reply.operator_sent" : "ai_reply.unconfirmed"),
      data.buyer && t("ai_reply.buyer"),
    ]],
    ["guest_guide", [!!data.asked && data.answered !== undefined &&
      t("ai_reply.knowledge_result", { count: data.answered, total: data.asked })]],
    ["guest_checks", data.generations?.length ? [] : data.rejected.map(c => t("ai_reply.rejection", { reason: t("ai_reply.reason_" + c) }))],
  ] as const;
  return (
    <details className="min-w-0 rounded-lg bg-muted px-3 py-2 text-sm">
      <summary className="cursor-pointer break-words font-medium focus-visible:outline-2 focus-visible:outline-ring">
        {t("ai_reply.analysis")} · {title}
      </summary>
      <dl className="mt-2 divide-y divide-border">
        {!!data.generations?.length && (
          <div className="grid gap-x-3 py-1.5 sm:grid-cols-[9rem_1fr]">
            <dt className="text-muted-foreground">{t("ai_reply.generations")}</dt>
            <dd>
              <ol className="list-decimal space-y-1 ps-5">
                {data.generations.map(({ writer, rejected, failed }, index) => (
                  <li key={index} className="break-words">
                    <span className="font-medium" dir="auto">{writer === "template" ? t("ai_reply.template") : writer}</span>
                    {" · "}{failed ? t("ai_reply.no_result") : rejected.length
                      ? t("ai_reply.rejection", { reason: rejected.map(code => t("ai_reply.reason_" + code)).join(", ") })
                      : t("ai_reply.passed")}
                  </li>
                ))}
              </ol>
            </dd>
          </div>
        )}
        {rows.map(([key, values]) => values.some(Boolean) && (
          <div key={key} className="grid gap-x-3 py-1.5 sm:grid-cols-[9rem_1fr]">
            <dt className="text-muted-foreground">{t("ai_reply." + key)}</dt>
            <dd className="min-w-0 break-words tabular-nums">{values.filter(Boolean).join(" · ")}</dd>
          </div>
        ))}
      </dl>
      {lines.length > 0 && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{lines.join(" · ")}</p>}
    </details>
  );
}
