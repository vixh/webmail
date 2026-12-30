import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiReplyButton } from '../ai-reply-button';

type Answer = { status: number; body: unknown };
let answers: Array<Answer | Promise<Answer>>;
const calls: Array<{ url: string; init: RequestInit }> = [];

beforeEach(() => {
  answers = [];
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const a = await answers.shift()!;
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const OK = {
  draft: 'Dobrý den,\n\nmáme volno.\n\n[[цена: укажите сами]]', ok: true, status: 'available',
  checks: [{ code: 'todo', level: 'warn', msg: 'есть места [[…]], которые нужно дописать' }],
  ask: [], todo: ['цена: укажите сами'], warn: [],
};

async function openDialog() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /ai_reply\.button/ }));
  });
}

async function click() {
  await openDialog();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ai_reply.generate' })); });
}

describe('AiReplyButton', () => {
  it('opens the short guide without requesting or inserting a reply', async () => {
    const onUse = vi.fn();
    render(<AiReplyButton emailId="M1" onUse={onUse} />);
    await openDialog();
    const guide = screen.getByText('ai_reply.guide');
    expect(guide.closest('details')).not.toHaveAttribute('open');
    fireEvent.click(guide);
    expect(screen.getByText('ai_reply.guide_insert')).toBeVisible();
    expect(calls).toHaveLength(0);
    expect(onUse).not.toHaveBeenCalled();
  });

  it('opens before generation, uses the edited version, and allows going back', async () => {
    const onUse = vi.fn();
    answers.push({status:200,body:{...OK,todo:['уточните цену']}}, {status:200,body:{...OK,draft:'Short reply'}});
    render(<AiReplyButton emailId="M1" onUse={onUse} />);
    await openDialog();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(calls).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('ai_reply.instructions'), {target:{value:'Будь вежливым'}});
    await act(async () => { fireEvent.click(screen.getByText('ai_reply.generate')); });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({emailId:'M1', instruction:'Будь вежливым'});
    expect(screen.getByText('уточните цену')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('ai_reply.draft'), {target:{value:'Manual edit'}});
    fireEvent.change(screen.getByLabelText('ai_reply.changes'), {target:{value:'Сократи'}});
    await act(async () => { fireEvent.click(screen.getByText('ai_reply.revise')); });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({emailId:'M1',instruction:'Сократи', previousDraft:'Manual edit'});
    expect(screen.getByLabelText('ai_reply.draft')).toHaveValue('Short reply');
    fireEvent.click(screen.getByLabelText('ai_reply.previous'));
    expect(screen.getByLabelText('ai_reply.draft')).toHaveValue('Manual edit');
    expect(onUse).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('ai_reply.insert'));
    expect(onUse).toHaveBeenCalledWith('Manual edit');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the previous draft and instructions if a revision times out', async () => {
    answers.push({status:200,body:OK},{status:504,body:{}});
    render(<AiReplyButton emailId="M1" onUse={vi.fn()} />);
    await click();
    fireEvent.change(screen.getByLabelText('ai_reply.changes'), {target:{value:'Shorter'}});
    await act(async () => { fireEvent.click(screen.getByText('ai_reply.revise')); });
    expect(screen.getByText('ai_reply.err_timeout')).toBeTruthy();
    expect(screen.getByLabelText('ai_reply.draft')).toHaveValue(OK.draft.split('[[')[0].trim());
    expect(screen.getByLabelText('ai_reply.changes')).toHaveValue('Shorter');
  });

  it('asks for a draft of this mail and puts a checked draft into the reply editor', async () => {
    answers.push({ status: 200, body: OK });
    const onUse = vi.fn();
    render(<AiReplyButton emailId="M1" onUse={onUse} />);
    await click();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/ai/draft');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ emailId: 'M1' });
    expect(onUse).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('ai_reply.insert'));
    expect(onUse).toHaveBeenCalledWith(OK.draft.split('[[')[0].trim());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps a draft that failed the checks out of the editor until asked', async () => {
    answers.push({ status: 200, body: { ...OK, ok: false, checks: [{ code: 'price', level: 'fail', msg: 'в ответе есть цена' }] } });
    const onUse = vi.fn();
    render(<AiReplyButton emailId="M1" onUse={onUse} />);
    await click();
    expect(onUse).not.toHaveBeenCalled();
    expect(screen.getByText('в ответе есть цена')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ai_reply.use_anyway' }));
    expect(onUse).toHaveBeenCalledWith(OK.draft.split('[[')[0].trim());
  });

  it('sends one request however often it is clicked while waiting', async () => {
    let release!: (a: Answer) => void;
    answers.push(new Promise<Answer>((r) => { release = r; }));
    render(<AiReplyButton emailId="M1" onUse={vi.fn()} />);
    await click();
    expect(screen.getByText('ai_reply.loading').closest('button')).toBeDisabled();
    expect(calls).toHaveLength(1);
    await act(async () => release({ status: 200, body: OK }));
  });

  it('says what went wrong and never opens the editor on errors', async () => {
    const onUse = vi.fn();
    for (const [status, key] of [[503, 'err_not_configured'], [504, 'err_timeout'], [429, 'err_busy'], [500, 'err_generic']] as const) {
      answers.push({ status, body: { error: 'x' } });
      const { unmount } = render(<AiReplyButton emailId="M1" onUse={onUse} />);
      await click();
      expect(screen.getByText(`ai_reply.${key}`)).toBeTruthy();
      unmount();
    }
    expect(onUse).not.toHaveBeenCalled();
  });

  it('drops an answer that arrives after another mail was opened', async () => {
    let release!: (a: Answer) => void;
    answers.push(new Promise<Answer>((r) => { release = r; }));
    const onUse = vi.fn();
    const { rerender } = render(<AiReplyButton emailId="M1" onUse={onUse} />);
    await click();
    rerender(<AiReplyButton emailId="M2" onUse={onUse} />);
    expect(calls[0].init.signal?.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => release({ status: 200, body: OK }));
    expect(onUse).not.toHaveBeenCalled();
  });
});

it('shows live milestones and elapsed time, stops on completion and never auto-inserts', async () => {
  const onUse = vi.fn();
  let send!: (v: unknown) => void;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
    start(c) { send = v => c.enqueue(new TextEncoder().encode(JSON.stringify(v) + '\n')); },
  }), { headers: { 'Content-Type': 'application/x-ndjson' } })));
  vi.useFakeTimers();
  try {
    render(<AiReplyButton emailId="M1" onUse={onUse} />);
    await click();
    expect(screen.getByText('ai_reply.stage_context')).toBeVisible();
    await act(async () => send({stage:'extract'}));
    expect(screen.getByText('ai_reply.stage_extract')).toBeVisible();
    await act(async () => send({stage:'revise'}));
    expect(screen.getByText('ai_reply.stage_revise')).toBeVisible();
    act(() => vi.advanceTimersByTime(37000));
    expect(screen.getByRole('timer')).toHaveTextContent('00:37');
    expect(screen.getByText('ai_reply.longer')).toBeVisible();
    await act(async () => send({result:OK}));
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByLabelText('ai_reply.draft')).toHaveValue(OK.draft.split('[[')[0].trim());
    expect(onUse).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
