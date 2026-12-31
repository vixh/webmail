// Shared by the signed agent client and the browser. The only intermediate
// data allowed are validated steps, public model labels and structured status.
import { draftTrace, writerLabel, type DraftTrace } from './draft-trace';
export const DRAFT_STREAM = 'application/x-ndjson';
const stages = ['context', 'queue', 'extract', 'reservation', 'reuse', 'availability', 'knowledge', 'price', 'write', 'check', 'revise'] as const;
export type DraftStage = typeof stages[number];

export { writerLabel };

export class DraftStreamError extends Error {
  constructor(readonly status: number) { super('Draft stream interrupted'); }
}

export async function readDraftResponse(res: Response, progress: (stage: DraftStage, writer?: string, trace?: DraftTrace) => void): Promise<unknown> {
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
        const writer = writerLabel(event.writer);
        const trace = draftTrace(event.trace);
        if (trace) progress(event.stage, writer, trace);
        else if (writer) progress(event.stage, writer);
        else progress(event.stage);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
