"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight, Loader2, Sparkles, X } from "@/components/icons";
import { useConfig } from "@/hooks/use-config";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { DRAFT_STREAM, DraftStreamError, readDraftResponse, writerLabel, type DraftStage } from "@/lib/ai/progress";
import { apiFetch } from "@/lib/browser-navigation";
import { getActiveAccountSlotHeaders } from "@/lib/auth/active-account-slot";

import type { DraftTrace } from "@/lib/ai/draft-trace";
import type { BookingOffer, BookingChoice } from "@/lib/ai/booking-types";
import { AiBookingFields, checkedBooking, type BookingFields } from "./ai-booking-fields";
import { DraftReport } from "./ai-draft-report";

interface DraftAnswer {
  booking?: BookingOffer;
  trace?: DraftTrace;
  writer?: string;
  draft: string;
  ok: boolean;
  checks: { code: string; level: "fail" | "warn"; msg: string }[];
  warn?: string[];
  todo?: string[];
}

interface Props {
  emailId: string;
  subject?: string | null;
  onUse: (draft: string, booking?: BookingChoice) => void;
  showLabel?: boolean;
}

const ERROR_KEYS: Record<number, string> = {
  404: "err_not_found", 429: "err_busy", 503: "err_not_configured", 504: "err_timeout",
};

export function useAiReplyEnabled(): boolean {
  return useConfig().aiReplyEnabled === true;
}

export function AiReplyButton(props: Props) {
  return <ReplySession key={props.emailId} {...props} />;
}

// Approximate time from each milestone, based on reception timings. No
// percent complete: knowledge lookups and a second pass are conditional.
const estimates: Record<DraftStage, [number, number]> = {
  reservation: [5, 35], reuse: [5, 35], context: [10, 60], queue: [20, 100], extract: [10, 60], availability: [10, 45],
  knowledge: [15, 60], price: [10, 45], write: [5, 35], check: [1, 5], revise: [5, 35],
};

interface Progress {
  trace?: DraftTrace;
  writer?: string;
  stage: DraftStage;
  started: number;
  since: number;
}

function DraftProgress({ stage, started, since, writer, trace }: Progress) {
  const t = useTranslations();
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - started) / 1000));
  const spent = Math.max(0, Math.floor((now - since) / 5000)) * 5;
  const [min, max] = estimates[stage];
  const clock = [Math.floor(elapsed / 60), elapsed % 60].map(n => String(n).padStart(2, "0")).join(":");
  return (
    <div className="mb-3 flex w-full items-start gap-3 rounded-lg bg-muted px-3 py-2.5 text-sm">
      <Loader2 className="mt-0.5 size-4 shrink-0 text-primary motion-safe:animate-spin" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p role="status" className="font-medium">{t("ai_reply.stage_" + stage)}
          {writer && <span className="ms-2 inline-block text-primary" dir="auto">{writer === "template" ? t("ai_reply.template") : writer}</span>}
        </p>
        {trace && <div className="mt-1 max-h-[20dvh] overflow-y-auto"><DraftReport data={trace} live /></div>}
        <p className="mt-0.5 text-muted-foreground">
          {spent >= max || elapsed >= 100 ? t("ai_reply.longer")
            : t("ai_reply.remaining", { low: Math.max(1, min - spent), high: max - spent })}
        </p>
      </div>
      <span role="timer" aria-label={t("ai_reply.elapsed")} className="shrink-0 font-medium tabular-nums" dir="ltr">{clock}</span>
    </div>
  );
}

// The modal keeps its work only while this message is selected. No browser storage.
function ReplySession({ emailId, subject, onUse, showLabel = true }: Props) {
  const t = useTranslations();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [engine, setEngine] = useState("auto");
  const [instruction, setInstruction] = useState("");
  const [versions, setVersions] = useState<(DraftAnswer & { text: string; edit: string })[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [failureTrace, setFailureTrace] = useState<DraftTrace>();
  const [progress, setProgress] = useState<Progress | null>(null);
  const loading = !!progress;
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [reservation, setReservation] = useState<BookingFields>();
  const version = versions[index];
  const offer = version?.ok && version.booking?.rooms?.length ? version.booking : undefined;
  const booking = checkedBooking(offer, reservation);
  const text = version?.text.trim() ?? "";
  const edit = instruction.trim();
  const regenerate = !!version && !edit && engine !== "auto";
  const canRun = !loading && (!version || regenerate || (!!edit && !!text && text.length <= 4000));

  function close() {
    request.current?.abort();
    request.current = null;
    setProgress(null);
    setReservation(undefined);
    setOpen(false);
  }

  const dialog = useFocusTrap({ isActive: open, onEscape: close });
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  async function run() {
    if (request.current || !canRun) return;
    const controller = new AbortController();
    setReservation(undefined);
    request.current = controller;
    const started = Date.now();
    setFailureTrace(undefined);
    setProgress({ stage: "context", started, since: started });
    setError("");
    try {
      const res = await apiFetch("/api/ai/draft", {
        method: "POST",
        headers: { Accept: DRAFT_STREAM, "X-MailAI-Trace": "1", "Content-Type": "application/json", ...getActiveAccountSlotHeaders() },
        body: JSON.stringify({ emailId, instruction: edit || undefined,
          previousDraft: edit && text ? text : undefined, engine: engine !== "auto" ? engine : undefined }),
        signal: controller.signal,
      });
      const body = res.ok ? await readDraftResponse(res, (stage, writer, trace) => {
        if (request.current === controller) setProgress({ stage, writer, trace, started, since: Date.now() });
      }) as DraftAnswer : null;
      if (controller.signal.aborted) return;
      if (!body || typeof body.draft !== "string" || typeof body.ok !== "boolean" || !Array.isArray(body.checks)) {
        setError(t("ai_reply." + (ERROR_KEYS[res.status] ?? "err_generic")));
        return;
      }
      // Staff tasks are shown separately and never prefilled into guest mail.
      const draft = body.draft.replace(/\[\[[\s\S]*?\]\]/g, "").replace(/\n{3,}/g, "\n\n").trim();
      if (!draft) {
        setFailureTrace(body.trace);
        setError(body.checks.map((c) => c.msg).join(" ") || t("ai_reply.err_generic"));
        return;
      }
      setVersions([...versions, { ...body, writer: writerLabel(body.writer), draft, text: draft, edit }]);
      setIndex(versions.length);
      setInstruction("");
    } catch (reason) {
      const key = reason instanceof DraftStreamError ? ERROR_KEYS[reason.status] : null;
      if (!controller.signal.aborted) setError(t("ai_reply." + (key ?? "err_generic")));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setProgress(null);
      }
    }
  }

  const notes = version ? [
    ...version.checks.filter((c) => c.code !== "todo" || !version.todo?.length).map((c) => c.msg),
    ...(version.warn ?? []), ...(version.todo ?? []),
  ] : [];
  const field = "w-full rounded-md border border-input bg-background px-3 py-2.5 text-base sm:text-sm leading-relaxed placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}
        className="flex flex-row h-8 gap-1.5 py-0" title={t("ai_reply.button_title")}
        aria-label={t("ai_reply.button")} aria-haspopup="dialog">
        <Sparkles className="w-4 h-4" />
        {showLabel && <span className="hidden sm:inline text-sm">{t("ai_reply.button")}</span>}
      </Button>
      {open && createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-2 sm:p-5"
          onKeyDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={id}
            className="flex max-h-[94dvh] w-full max-w-2xl flex-col rounded-xl bg-background text-foreground shadow-xl">
            <header className="flex items-start gap-3 px-4 pt-4 sm:px-6 sm:pt-5">
              <div className="min-w-0 flex-1">
                <h2 id={id} className="flex items-center gap-2 text-xl font-semibold">
                  <Sparkles aria-hidden="true" className="size-5 text-primary" />{t("ai_reply.button")}
                </h2>
                {subject && <p className="mt-1 truncate text-sm text-muted-foreground" title={subject}>{subject}</p>}
              </div>
              <Button type="button" size="icon" variant="ghost" onClick={close} aria-label={t("ai_reply.close")}><X className="size-5" /></Button>
            </header>
            <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
              <div className="mb-4">
                <label className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm font-medium">
                  {t("ai_reply.engine")}{version && <span className="text-sm font-normal text-muted-foreground">{t("ai_reply.next_generation")}</span>}
                  <select className="min-h-10 max-w-full rounded-md border border-input bg-background px-2 text-base sm:text-sm"
                    disabled={loading} value={engine}
                    onChange={e => { setEngine(e.target.value); setError(""); }}>
                    <option value="auto">{t("ai_reply.auto")} · Stealth</option>
                    <option value="local">{t("ai_reply.local")} · GPT-OSS 20B</option>
                    <option value="cloud">{t("ai_reply.cloud")} · OpenAI</option>
                  </select>
                </label>
                {edit && <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
                  {engine === "cloud" ? t("ai_reply.cloud_edits") : t("ai_reply.local_edits")}
                </p>}
              </div>
              {version && (
                <div className="mb-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-sm font-semibold" htmlFor={id + "-draft"}>{t("ai_reply.draft")}</label>
                    {version.writer && <span className="rounded bg-muted px-2 py-1 text-xs font-medium" dir="auto">
                      {version.writer === "template" ? t("ai_reply.template") : version.writer}
                    </span>}
                    {versions.length > 1 && <div className="flex items-center gap-1 text-sm tabular-nums">
                      <Button type="button" variant="ghost" size="icon" disabled={loading || !index}
                        aria-label={t("ai_reply.previous")} onClick={() => { setReservation(undefined); setIndex(index - 1); setError(""); }}>
                        <ChevronLeft className="size-4 rtl:rotate-180" />
                      </Button>
                      <span aria-live="polite">{index + 1} / {versions.length}</span>
                      <Button type="button" variant="ghost" size="icon" disabled={loading || index === versions.length - 1}
                        aria-label={t("ai_reply.next")} onClick={() => { setReservation(undefined); setIndex(index + 1); setError(""); }}>
                        <ChevronRight className="size-4 rtl:rotate-180" />
                      </Button>
                    </div>}
                  </div>
                  {version.trace && <DraftReport key={index} data={version.trace} />}
                  {version.edit && <p className="break-words text-sm text-muted-foreground">{version.edit}</p>}
                  <textarea id={id + "-draft"} dir="auto" readOnly={loading} value={version.text}
                    className={field + " block min-h-32 h-[28dvh] resize-y"}
                    onChange={(e) => {
                      setReservation(undefined);
                      setVersions(versions.map((v, i) => i === index ? { ...v, text: e.target.value } : v));
                    }} />
                  {text.length > 4000 && <p role="alert" className="text-sm text-destructive">{t("ai_reply.too_long")}</p>}
                  {version.text !== version.draft && <p className="text-sm text-muted-foreground">{t("ai_reply.manual")}</p>}
                  {offer && !loading && <AiBookingFields offer={offer} fields={reservation} onChange={setReservation} />}
                  {(!version.ok || notes.length > 0) && (
                    <div className="rounded-md bg-muted px-3 py-2 text-sm" role="status">
                      <p className={version.ok ? "font-medium" : "font-medium text-destructive"}>
                        {t(version.ok ? "ai_reply.check" : "ai_reply.failed_title")}
                      </p>
                      <ul className="list-disc space-y-1 ps-5">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
                    </div>
                  )}
                </div>
              )}
              <label htmlFor={id + "-edit"} className="mb-2 block text-sm font-semibold">
                {t(version ? "ai_reply.changes" : "ai_reply.instructions")}
              </label>
              <textarea ref={input} id={id + "-edit"} maxLength={800} dir="auto" readOnly={loading}
                rows={version ? 2 : 4} className={field + " block resize-y"} value={instruction}
                placeholder={t(version ? "ai_reply.change_example" : "ai_reply.example")}
                onChange={(e) => setInstruction(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void run();
                  }
                }} />
              <p className="mt-2 text-sm text-muted-foreground">{t("ai_reply.draft_only")}</p>
              <details className="mt-2 text-sm">
                <summary className="w-fit cursor-pointer rounded font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                  {t("ai_reply.guide")}
                </summary>
                <ol className="mt-2 list-decimal space-y-1.5 ps-5 leading-relaxed">
                  <li>{t("ai_reply.guide_create")}</li>
                  <li>{t("ai_reply.guide_edit")}</li>
                  <li>{t("ai_reply.guide_insert")}</li>
                </ol>
              </details>
              {error && failureTrace && <DraftReport data={failureTrace} />}
              {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
            </div>
            <footer className="flex flex-wrap justify-end gap-2 border-t border-border p-4 sm:px-6">
              {progress && <DraftProgress {...progress} />}
              {!version && <Button type="button" variant="ghost" onClick={close}>{t("ai_reply.close")}</Button>}
              <Button type="button" variant={version ? "outline" : "default"} disabled={!canRun}
                onClick={() => void run()} className="gap-2">
                {!loading && <Sparkles className="size-4" />}
                <span aria-live="polite">{t(loading ? "ai_reply.loading" : regenerate ? "ai_reply.regenerate" : version ? "ai_reply.revise" : "ai_reply.generate")}</span>
              </Button>
              {version && <Button type="button" disabled={loading || !text || text.includes("[[") || text.includes("]]") || (!!reservation && !booking)}
                onClick={() => {
                  close();
                  if (booking) onUse(text, booking);
                  else onUse(text);
                }}>
                {t(version.ok ? "ai_reply.insert" : "ai_reply.use_anyway")}
              </Button>}
            </footer>
          </div>
        </div>, document.body)}
    </>
  );
}
