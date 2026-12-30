// Shared by the signed agent client and the browser. The only intermediate
// data allowed across either boundary are these stage names.
export const DRAFT_STREAM = 'application/x-ndjson';
const stages = ['context', 'queue', 'extract', 'availability', 'knowledge', 'price', 'write', 'check', 'revise'] as const;
export type DraftStage = typeof stages[number];

export class DraftStreamError extends Error {
  constructor(readonly status: number) { super('Draft stream interrupted'); }
}

export async function readDraftResponse(res: Response, progress: (stage: DraftStage) => void): Promise<unknown> {
  if (!res.headers.get('content-type')?.startsWith(DRAFT_STREAM)) return res.json();
  if (!res.body) throw new DraftStreamError(502);
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new DraftStreamError(502);
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.error) throw new DraftStreamError(event.error === 504 ? 504 : 502);
        if (event.result) return event.result;
        if (!stages.includes(event.stage)) throw new DraftStreamError(502);
        progress(event.stage);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
