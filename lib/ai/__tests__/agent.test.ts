/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest';
import { askAgent, AgentError, loadAgentConfig, signBody } from '../agent';

const KEY = Buffer.from('k'.repeat(32));

describe('signBody', () => {
  it('matches the agent (Python mailai.sig.sign) byte for byte', () => {
    expect(signBody(KEY, 1000, 'n1', '{"a":1}'))
      .toBe('8b71982f3dc59bdb126a9b07087808db621c4cfc7ddc34583da9040c82ddd7a8');
  });
});

describe('loadAgentConfig', () => {
  const read = (files: Record<string, string>) => (p: string) => {
    if (!(p in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return Buffer.from(files[p]);
  };

  it('is off without a URL or key file, or with a short key', () => {
    expect(loadAgentConfig({}, read({}))).toBeNull();
    expect(loadAgentConfig({ AI_AGENT_URL: 'http://10.8.0.12:8765', AI_AGENT_KEY_FILE: '/k' }, read({}))).toBeNull();
    expect(loadAgentConfig({ AI_AGENT_URL: 'http://10.8.0.12:8765', AI_AGENT_KEY_FILE: '/k' }, read({ '/k': 'short\n' })))
      .toBeNull();
  });

  it('reads the key and trims the newline', () => {
    const cfg = loadAgentConfig({ AI_AGENT_URL: 'http://10.8.0.12:8765/', AI_AGENT_KEY_FILE: '/k' },
      read({ '/k': 'k'.repeat(32) + '\n' }));
    expect(cfg?.url).toBe('http://10.8.0.12:8765');
    expect(cfg?.key.equals(KEY)).toBe(true);
  });
});

describe('askAgent', () => {
  const cfg = { url: 'http://agent', key: KEY };
  const ctx = { current: { id: 'c', text: 'Dotaz' } };

  it('sends a signed body and returns the agent answer', async () => {
    const fetchFn = vi.fn(async () => Response.json({ draft: 'Dobrý den', ok: true, checks: [] }));
    const out = await askAgent(cfg, '/v1/draft', { context: ctx }, { fetchFn, now: () => 1000_000, nonce: () => 'n1' });
    expect(out).toEqual({ draft: 'Dobrý den', ok: true, checks: [] });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe('http://agent/v1/draft');
    expect(init.headers['X-AI-Ts']).toBe('1000');
    expect(init.headers['X-AI-Nonce']).toBe('n1');
    expect(init.headers['X-AI-Sig']).toBe(signBody(KEY, 1000, 'n1', init.body as string));
    expect(init.body).toBe(JSON.stringify({ context: ctx }));
  });

  it('turns agent failures into AgentError without the agent body', async () => {
    const fetchFn = vi.fn(async () => new Response('Traceback /home/viktor secret', { status: 500 }));
    const err = (await askAgent(cfg, '/v1/draft', { context: ctx }, { fetchFn }).catch((e) => e)) as AgentError;
    expect(err).toBeInstanceOf(AgentError);
    expect(String(err.message)).not.toMatch(/Traceback|secret/);
  });

  it('rejects an answer that is not an object', async () => {
    const fetchFn = vi.fn(async () => Response.json(['x']));
    const err = (await askAgent(cfg, '/v1/draft', { context: ctx }, { fetchFn }).catch((e) => e)) as AgentError;
    expect(err).toBeInstanceOf(AgentError);
  });

  it('gives up after the timeout', async () => {
    const fetchFn = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    const err = (await askAgent(cfg, '/v1/draft', { context: ctx }, { fetchFn: fetchFn as never, timeoutMs: 20 }).catch((e) => e)) as AgentError;
    expect(err).toBeInstanceOf(AgentError);
    expect(err.timeout).toBe(true);
  });
});

describe('draft progress', () => {
  const cfg = { url: 'http://agent', key: KEY };
  const headers = { 'Content-Type': 'application/x-ndjson' };
  it('signs the stream request, ignores extra fields, and decodes split UTF-8', async () => {
    const progress = vi.fn();
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ progress: true });
      const data = new TextEncoder().encode('{"stage":"check","raw":"secret"}\n{"result":{"draft":"Čau"}}\n');
      return new Response(new ReadableStream({
        start(c) { for (const byte of data) c.enqueue(Uint8Array.of(byte)); c.close(); },
      }), { headers });
    });
    const data = await askAgent(cfg, '/v1/draft', {}, { fetchFn: fetchFn as typeof fetch, progress });
    expect(progress.mock.calls).toEqual([['check']]);
    expect(data).toEqual({ draft: 'Čau' });
    expect(fetchFn).toHaveBeenCalledOnce();
  });
  it('rejects unknown stages and incomplete streams without another request', async () => {
    for (const text of ['{"stage":"private text"}\n','{"stage":"check"}\n{"result":']) {
      const fetchFn = vi.fn(async () => new Response(text, { headers }));
      const progress = vi.fn();
      await expect(askAgent(cfg, '/v1/draft', {}, { fetchFn, progress })).rejects.toThrow(AgentError);
      expect(progress).not.toHaveBeenCalledWith('private text');
      expect(fetchFn).toHaveBeenCalledOnce();
    }
  });
});

it('allows model labels in progress without forwarding arbitrary metadata', async () => {
  const { readDraftResponse, DRAFT_STREAM } = await import('../progress');
  const progress = vi.fn();
  const res = new Response('{"stage":"write","writer":"GPT-6.3 Astra"}\n{"stage":"check","writer":"guest text"}\n{"result":{}}\n',{headers:{'Content-Type':DRAFT_STREAM}});
  await readDraftResponse(res,progress);
  expect(progress.mock.calls).toEqual([['write','GPT-6.3 Astra'],['check']]);
});

it('only exposes verified status fields at the progress boundary', async () => {
  const { readDraftResponse, DRAFT_STREAM } = await import('../progress');
  const progress = vi.fn();
  const trace = { kind:'invoice', operator:true, reservation:{state:'found',start:'2026-03-01', documents:2,
    name:'secret', id:'secret'}, topics:['secret'], extra:'secret' };
  const res = new Response(JSON.stringify({stage:'reservation',trace})+'\n{"result":{}}\n',
    {headers:{'content-type':DRAFT_STREAM}});
  await readDraftResponse(res,progress);
  expect(progress.mock.calls[0][2]).toMatchObject({kind:'invoice',reservation:{state:'found',documents:2}});
  expect(JSON.stringify(progress.mock.calls)).not.toContain('secret');
});
