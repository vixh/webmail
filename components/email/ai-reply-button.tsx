"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight, Loader2, Sparkles, X } from "@/components/icons";
import { useConfig } from "@/hooks/use-config";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { apiFetch } from "@/lib/browser-navigation";
import { getActiveAccountSlotHeaders } from "@/lib/auth/active-account-slot";

interface DraftAnswer {
  draft: string;
  ok: boolean;
  checks: { code: string; level: "fail" | "warn"; msg: string }[];
  warn?: string[];
  todo?: string[];
}

interface Props {
  emailId: string;
  subject?: string | null;
  onUse: (draft: string) => void;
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

// The modal keeps its work only while this message is selected. No browser storage.
function ReplySession({ emailId, subject, onUse, showLabel = true }: Props) {
  const t = useTranslations();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [versions, setVersions] = useState<(DraftAnswer & { text: string; edit: string })[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const version = versions[index];
  const text = version?.text.trim() ?? "";
  const edit = instruction.trim();
  const canRun = !loading && (!version || (!!edit && !!text && text.length <= 4000));

  function close() {
    request.current?.abort();
    request.current = null;
    setLoading(false);
    setOpen(false);
  }

  const dialog = useFocusTrap({ isActive: open, onEscape: close });
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  async function run() {
    if (request.current || !canRun) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/ai/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getActiveAccountSlotHeaders() },
        body: JSON.stringify({ emailId, instruction: edit || undefined, previousDraft: text || undefined }),
        signal: controller.signal,
      });
      const body: DraftAnswer | null = res.ok ? await res.json() : null;
      if (controller.signal.aborted) return;
      if (!body || typeof body.draft !== "string" || typeof body.ok !== "boolean" || !Array.isArray(body.checks)) {
        setError(t("ai_reply." + (ERROR_KEYS[res.status] ?? "err_generic")));
        return;
      }
      // Staff tasks are shown separately and never prefilled into guest mail.
      const draft = body.draft.replace(/\[\[[\s\S]*?\]\]/g, "").replace(/\n{3,}/g, "\n\n").trim();
      if (!draft) {
        setError(body.checks.map((c) => c.msg).join(" ") || t("ai_reply.err_generic"));
        return;
      }
      setVersions([...versions, { ...body, draft, text: draft, edit }]);
      setIndex(versions.length);
      setInstruction("");
    } catch {
      if (!controller.signal.aborted) setError(t("ai_reply.err_generic"));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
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
              {version && (
                <div className="mb-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-sm font-semibold" htmlFor={id + "-draft"}>{t("ai_reply.draft")}</label>
                    {versions.length > 1 && <div className="flex items-center gap-1 text-sm tabular-nums">
                      <Button type="button" variant="ghost" size="icon" disabled={loading || !index}
                        aria-label={t("ai_reply.previous")} onClick={() => { setIndex(index - 1); setError(""); }}>
                        <ChevronLeft className="size-4 rtl:rotate-180" />
                      </Button>
                      <span aria-live="polite">{index + 1} / {versions.length}</span>
                      <Button type="button" variant="ghost" size="icon" disabled={loading || index === versions.length - 1}
                        aria-label={t("ai_reply.next")} onClick={() => { setIndex(index + 1); setError(""); }}>
                        <ChevronRight className="size-4 rtl:rotate-180" />
                      </Button>
                    </div>}
                  </div>
                  {version.edit && <p className="break-words text-sm text-muted-foreground">{version.edit}</p>}
                  <textarea id={id + "-draft"} dir="auto" readOnly={loading} value={version.text}
                    className={field + " block min-h-32 h-[28dvh] resize-y"}
                    onChange={(e) => setVersions(versions.map((v, i) => i === index ? { ...v, text: e.target.value } : v))} />
                  {text.length > 4000 && <p role="alert" className="text-sm text-destructive">{t("ai_reply.too_long")}</p>}
                  {version.text !== version.draft && <p className="text-sm text-muted-foreground">{t("ai_reply.manual")}</p>}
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
              {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
            </div>
            <footer className="flex flex-wrap justify-end gap-2 border-t border-border p-4 sm:px-6">
              {!version && <Button type="button" variant="ghost" onClick={close}>{t("ai_reply.close")}</Button>}
              <Button type="button" variant={version ? "outline" : "default"} disabled={!canRun}
                onClick={() => void run()} className="gap-2">
                {loading ? <Loader2 className="size-4 motion-safe:animate-spin" /> : <Sparkles className="size-4" />}
                <span aria-live="polite">{t(loading ? "ai_reply.loading" : version ? "ai_reply.revise" : "ai_reply.generate")}</span>
              </Button>
              {version && <Button type="button" disabled={loading || !text || text.includes("[[") || text.includes("]]")}
                onClick={() => { close(); onUse(text); }}>
                {t(version.ok ? "ai_reply.insert" : "ai_reply.use_anyway")}
              </Button>}
            </footer>
          </div>
        </div>, document.body)}
    </>
  );
}
