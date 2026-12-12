import test from 'node:test';
import assert from 'node:assert/strict';
import { readUsage, sumUsage, cacheLabel, inputSavings } from '../src/services/llm-usage.ts';
import { readLLMStream } from '../src/llm-stream.ts';
import { buildLLMRequest } from '../src/llm-api.ts';
import { startTrace, cacheHistory, clearCache, analysisSlot } from '../src/services/cache-telemetry.ts';
import { genWithMeta, initLLM, setGenerationScope, setDefaultGenerationSignal } from '../src/llm.ts';

const config = { provider: 'custom', baseUrl: 'https://example.invalid', model: 'test', apiKey: crypto.randomUUID() };
const scope = { projectId: 'book-a', lang: 'zh' };
const input = { prompt: '序章'.repeat(500) + '\n作者指令：继续', maxTokens: 200 };
const body = (profile, request) => JSON.parse(buildLLMRequest(profile, 'generate', request).body);

test('explicit rejection downgrades only the next request; timeout never retries; running task keeps its scope', async t => {
  const calls = [];
  const book = { projectId: 'before-switch', lang: 'zh' };
  initLLM({ ...config, model: 'compat', cacheMode: 'advanced' });
  setGenerationScope(book);
  setDefaultGenerationSignal(new AbortController().signal);
  setGenerationScope(scope);
  t.after(() => { setDefaultGenerationSignal(); setGenerationScope(); });
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) return Response.json({ error: { message: 'unsupported parameter', param: 'prompt_cache_key' } }, { status: 400 });
    if (calls.length === 2) return Response.json({ choices: [{ message: { content: '结果' } }], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 75 } } });
    return Response.json({}, { status: 504 });
  });
  const send = () => genWithMeta('写作', 30, undefined, undefined, 'writing');
  await assert.rejects(send(), /未自动重发/);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].prompt_cache_key);
  await send();
  assert.equal(calls[1].prompt_cache_key, undefined);
  assert.equal(cacheHistory(book.projectId)[0].usage.cachedInputTokens, 75);
  await assert.rejects(send(), /超时/);
  assert.equal(calls.length, 3);
});

test('auto does not probe custom endpoints; opt-in uses anonymous scoped keys on both protocols', () => {
  for (const apiFormat of ['responses', 'chat-completions']) {
    const custom = { ...config, apiFormat };
    const advanced = { ...custom, cacheMode: 'advanced', cacheRetention: '24h' };
    const trace = (c, s = scope) => startTrace(c, input, s, 'writing').input;
    assert.equal(body(custom, trace(custom)).prompt_cache_key, undefined);
    const key = body(advanced, trace(advanced)).prompt_cache_key;
    assert.match(key, /^[a-f0-9]{64}$/);
    assert.equal(body(advanced, trace(advanced)).prompt_cache_retention, '24h');
    assert.equal(body(advanced, trace(advanced)).prompt_cache_key, key);
    assert.equal(trace({ ...advanced, updatedAt: Date.now() }).cacheKey, key);
    assert.notEqual(trace(advanced, { ...scope, lang: 'ja' }).cacheKey, key);
    assert.notEqual(trace(advanced, { ...scope, projectId: 'book-b' }).cacheKey, key);
    assert.equal(body({ ...custom, cacheMode: 'standard' }, trace(advanced)).prompt_cache_key, undefined);
    if (apiFormat === 'responses') assert.equal(body(advanced, trace(advanced)).store, false);
    assert.throws(() => body(advanced, { ...input, cacheKey: 'raw title' }));
  }
});

test('analysis expiry, profile edits and opt-out cannot reuse results', t => {
  const profile = { ...config, id: 'editor', updatedAt: 1 };
  const review = c => analysisSlot('expiry', 'style', '原文', c);
  review(profile).save('review');
  assert.equal(review({ ...profile, updatedAt: 2 }).available(), false);
  assert.equal(review({ ...profile, id: 'second' }).available(), false);
  assert.equal(review({ ...profile, cacheMode: 'off' }).available(), false);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 31 * 60 * 1000);
  assert.equal(review(profile).read(), undefined);
});

test('Claude cache writes are opt-in; Gemini never receives incompatible fields', () => {
  for (const provider of ['claude', 'gemini']) {
    const c = { ...config, provider, cacheMode: 'advanced' };
    const request = startTrace(c, input, scope, 'writing').input;
    assert.equal(body(c, request).cache_control?.type, provider === 'claude' ? 'ephemeral' : undefined);
    assert.equal(body({ ...c, cacheMode: 'auto' }, request).cache_control, undefined);
  }
});

test('prefix estimates and short-lived analysis entries are scoped and clearable', () => {
  clearCache(scope.projectId);
  startTrace(config, input, scope, 'writing').finish(20, 10);
  startTrace(config, { ...input, prompt: input.prompt.replace('继续', '改写') }, scope, 'writing').finish(30);
  const history = cacheHistory(scope.projectId);
  assert.ok(history[0].prefixChars >= 1000);
  assert.equal(history[0].changed, '作者指令');
  assert.equal(cacheHistory('book-b').length, 0);
  assert.doesNotMatch(JSON.stringify(history), /序章|example.invalid|book-a/);
  const slot = (id, prompt, c = config) => analysisSlot(id, 'explain', prompt, c);
  slot('book-a', 'p').save('answer');
  assert.equal(slot('book-a', 'p').read(), 'answer');
  assert.equal(slot('book-b', 'p').read(), undefined);
  assert.equal(slot('book-a', 'q').read(), undefined);
  assert.equal(slot('book-a', 'p', { ...config, model: 'other' }).read(), undefined);
  assert.equal(slot('book-a', 'p', { ...config, cacheMode: 'off' }).read(), undefined);
  clearCache('book-a');
  assert.equal(slot('book-a', 'p').read(), undefined);
  assert.equal(cacheHistory('book-a').length, 0);
});

test('Chat and Responses count cache reads and writes inside input, not on top', () => {
  for (const name of ['prompt', 'input']) {
    const result = readUsage({ usage: { [`${name}_tokens`]: 2000, [`${name}_tokens_details`]: { cached_tokens: 1500, cache_write_tokens: 300 },
      completion_tokens: 120, completion_tokens_details: { reasoning_tokens: 20 }, total_tokens: 2120 } }, 'custom');
    assert.deepEqual(result, { inputTokens: 2000, outputTokens: 120, cachedInputTokens: 1500, cacheWriteTokens: 300,
      uncachedInputTokens: 200, reasoningTokens: 20, totalTokens: 2120 });
    assert.equal(inputSavings(result, { input: 10, read: 2, write: 15 }), 0.0105);
    assert.equal(inputSavings(result, { input: 10, read: 2 }), undefined);
  }
});

test('Claude reports ordinary tokens separately, Gemini includes cached input', () => {
  const claude = readUsage({ usage: { input_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 45 } }, 'claude');
  assert.equal(claude.inputTokens, 165);
  assert.equal(claude.uncachedInputTokens, 20);
  const gemini = readUsage({ usageMetadata: { promptTokenCount: 120, cachedContentTokenCount: 100, thoughtsTokenCount: 9, totalTokenCount: 140 } }, 'gemini');
  assert.equal(gemini.inputTokens, 120);
  assert.equal(gemini.uncachedInputTokens, 20);
  assert.equal(gemini.reasoningTokens, 9);
});

test('partial batches, missing and explicit zero are distinct', () => {
  const zero = readUsage({ usage: { prompt_tokens: 10, prompt_cache_hit_tokens: 0 } }, 'custom');
  const missing = readUsage({ usage: { prompt_tokens: 5 } }, 'custom');
  assert.match(cacheLabel(zero), /未命中/);
  assert.match(cacheLabel(missing), /未返回/);
  assert.equal(sumUsage([undefined, undefined]), undefined);
  const batch = sumUsage([missing, zero, undefined]);
  assert.equal(batch.inputTokens, 15);
  assert.match(cacheLabel(batch), /部分/);
  assert.doesNotMatch(cacheLabel(batch), /未命中/);
  assert.equal(inputSavings(batch, { input: 10, read: 1 }), undefined);
  assert.equal(readUsage({ usage: { prompt_tokens: 1, prompt_tokens_details: { cached_tokens: 10 } } }, 'custom').cachedInputTokens, undefined);
});

test('off, missing task and unscoped calls use no cache hints or diagnostic records', () => {
  const c = { ...config, provider: 'openai' };
  const local = { ...scope, projectId: 'off-book' };
  const auto = startTrace(c, input, local, 'writing');
  assert.ok(body(c, auto.input).prompt_cache_key);
  for (const trace of [startTrace({ ...c, cacheMode: 'off' }, input, local, 'writing'),
    startTrace(c, input, local), startTrace(c, input, undefined, 'writing')]) {
    assert.equal(body(c, trace.input).prompt_cache_key, undefined);
    trace.finish(200);
  }
  assert.equal(cacheHistory(local.projectId).length, 0);
});

test('chat terminal usage-only frame retains explicit zero and finish reason', async () => {
  const events = [{ choices: [{ delta: { content: '测试' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 30, prompt_tokens_details: { cached_tokens: 0 } } }];
  const result = await readLLMStream(new Response(events.map(e => 'data: ' + JSON.stringify(e)).join('\n\n') + '\n\ndata: [DONE]'));
  assert.equal(result.choices[0].finish_reason, 'stop');
  assert.equal(readUsage(result, 'custom').cachedInputTokens, 0);
});

test('SSE usage survives split frames and a completed full output', async () => {
  const events = [{ usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 80 } } },
    { type: 'response.completed', response: { output: [{ type: 'message' }], usage: { output_tokens: 20 } } }];
  const result = await readLLMStream(new Response(events.map(e => 'data: ' + JSON.stringify(e)).join('\n\n')));
  assert.equal(readUsage(result, 'openai').cachedInputTokens, 80);
  assert.equal(readUsage(result, 'openai').outputTokens, 20);
});
