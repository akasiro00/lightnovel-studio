import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import * as llm from '../src/llm.ts';
import { buildLLMRequest } from '../src/llm-api.ts';

const requests = [];
const upstream = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  requests.push({ path: req.url, method: req.method, body: raw && JSON.parse(raw) });
  res.setHeader('Content-Type', 'application/json');
  if (req.url.startsWith('/timeout/')) {
    res.writeHead(524, { 'Content-Type': 'text/html' }).end('<html>Cloud gateway timeout</html>');
    return;
  }
  if (req.headers.authorization !== 'Bearer test-key') {
    res.writeHead(401).end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  } else if (req.url.endsWith('/models')) {
    res.end(JSON.stringify({ data: [{ id: 'gpt-6.1-sol' }, { id: 'model-b' }, { id: 'gpt-6.1-sol' }, { id: null }] }));
  } else if (req.url.endsWith('/chat/completions')) {
    res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
  } else if (req.url.endsWith('/responses')) {
    const body = JSON.parse(raw);
    if (body.model === 'stream-model') {
      assert.equal(body.stream, true);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"response.output_text.delta","delta":"测试成功"}\n\n');
      res.end('data: {"type":"response.completed","response":{"status":"completed"}}\n\n');
      return;
    }
    res.end(JSON.stringify({
      status: body.model === 'incomplete-model' ? 'incomplete' : 'completed',
      incomplete_details: body.model === 'incomplete-model' ? { reason: 'max_output_tokens' } : null,
      output: [{ type: 'reasoning', summary: [{ text: 'private reasoning must not become prose' }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
    }));
  } else {
    res.writeHead(404).end(JSON.stringify({ error: { message: 'Unknown route' } }));
  }
});
let baseUrl;
const config = () => ({ provider: 'custom', baseUrl, model: 'gpt-6.1-sol', apiKey: 'test-key' });
before(async () => {
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${upstream.address().port}`;
});
after(() => new Promise(resolve => upstream.close(resolve)));

test('fetches real model IDs and adds /v1 for a bare origin', async () => {
  const models = await llm.listModels(config());
  assert.deepEqual(models.map(model => model.id), ['gpt-6.1-sol', 'model-b']);
  assert.equal(requests.at(-1).path, '/v1/models');
  assert.equal(requests.at(-1).method, 'GET');
});

test('accepts a versioned base or a pasted completions endpoint', async () => {
  for (const suffix of ['/v1/', '/v1/chat/completions', '/gateway/v2/chat/completions']) {
    await llm.listModels({ ...config(), baseUrl: baseUrl + suffix });
    assert.equal(requests.at(-1).path, suffix.startsWith('/gateway') ? '/gateway/v2/models' : '/v1/models');
  }
});

test('connection test sends a short real completion using unsaved configuration', async () => {
  const result = await llm.testConnection(config());
  assert.ok(result.latencyMs >= 0);
  assert.equal(result.preview, 'OK');
  const request = requests.at(-1);
  assert.equal(request.path, '/v1/chat/completions');
  assert.equal(request.body.model, 'gpt-6.1-sol');
  assert.equal(request.body.max_completion_tokens, 4096);
  assert.equal(llm.getConfig(), null, 'testing must not save or activate this configuration');
});

test('authentication errors contain HTTP status and a useful message', async () => {
  await assert.rejects(llm.listModels({ ...config(), apiKey: 'invalid-key' }), /401.*Invalid API key/);
});

test('HTML gateway 524 is reported as upstream timeout, not an invalid Base URL', async () => {
  await assert.rejects(llm.testConnection({ ...config(), baseUrl: baseUrl + '/timeout' }), error => {
    assert.match(error.message, /524/);
    assert.match(error.message, /超时/);
    assert.doesNotMatch(error.message, /Base URL|非 JSON|重启/);
    return true;
  });
});

test('rejects empty or invalid endpoint configuration before making requests', async () => {
  await assert.rejects(llm.listModels({ ...config(), baseUrl: '' }), /Base URL/);
  await assert.rejects(llm.listModels({ ...config(), baseUrl: 'ftp://example.com' }), /HTTP|HTTPS/);
  await assert.rejects(llm.testConnection({ ...config(), model: '' }), /模型/);
});

test('model fetching can be cancelled when configuration changes', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(llm.listModels(config(), controller.signal), error => error.name === 'AbortError');
});

test('Responses uses input, max_output_tokens and reasoning.effort for the selected model', async () => {
  const result = await llm.testConnection({ ...config(), apiFormat: 'responses', reasoningEffort: 'medium' });
  assert.equal(result.preview, 'OK');
  const request = requests.at(-1);
  assert.equal(request.path, '/v1/responses');
  assert.equal(request.body.input, 'Reply with OK.');
  assert.equal(request.body.max_output_tokens, 4096);
  assert.deepEqual(request.body.reasoning, { effort: 'medium' });
  assert.equal(request.body.store, false);
  for (const key of ['messages', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'temperature']) assert.ok(!(key in request.body), key);
});

test('a pasted Responses endpoint can fetch models and generate without duplicate paths', async () => {
  const cfg = { ...config(), baseUrl: baseUrl + '/v1/responses', apiFormat: 'responses' };
  await llm.listModels(cfg);
  assert.equal(requests.at(-1).path, '/v1/models');
  await llm.testConnection(cfg);
  assert.equal(requests.at(-1).path, '/v1/responses');
});

test('both protocols send explicit supported reasoning and temperature settings', () => {
  for (const apiFormat of ['responses', 'chat-completions']) {
    const request = buildLLMRequest({ ...config(), model: 'custom-model', apiFormat, reasoningEffort: 'low', temperature: 0.3 }, 'generate', { prompt: 'test', maxTokens: 2048 });
    const body = JSON.parse(request.body);
    assert.equal(body.temperature, 0.3);
    assert.deepEqual(apiFormat === 'responses' ? body.reasoning : body.reasoning_effort, apiFormat === 'responses' ? { effort: 'low' } : 'low');
  }
});

test('default settings omit forced reasoning and temperature for either protocol', () => {
  for (const apiFormat of ['responses', 'chat-completions']) {
    const body = JSON.parse(buildLLMRequest({ ...config(), model: 'gpt-5.5', apiFormat }, 'generate', { prompt: 'test', maxTokens: 2048 }).body);
    for (const key of ['reasoning', 'reasoning_effort', 'temperature']) assert.ok(!(key in body), key);
  }
});

test('invalid protocol, effort, temperature and known GPT-6.1 Sol combinations are rejected', () => {
  for (const patch of [{ apiFormat: 'invalid' }, { reasoningEffort: 'invalid' }, { temperature: -1 }, { temperature: 3 }, { temperature: NaN }, { reasoningEffort: 'none' }, { temperature: 0.8 }]) {
    assert.throws(() => buildLLMRequest({ ...config(), ...patch }, 'generate', { prompt: 'test', maxTokens: 2048 }));
  }
});

test('temperature is allowed for GPT-6 Sol only with explicit reasoning none', () => {
  const cfg = { ...config(), model: 'gpt-6-sol', apiFormat: 'responses', temperature: 0 };
  assert.throws(() => buildLLMRequest({ ...cfg, reasoningEffort: 'high' }, 'generate', { prompt: 'test', maxTokens: 2048 }));
  const body = JSON.parse(buildLLMRequest({ ...cfg, reasoningEffort: 'none' }, 'generate', { prompt: 'test', maxTokens: 2048 }).body);
  assert.equal(body.temperature, 0);
});

test('incomplete Responses output is never treated as a successful connection', async () => {
  await assert.rejects(llm.testConnection({ ...config(), model: 'incomplete-model', apiFormat: 'responses' }), /不完整|截断/);
});

test('Responses generation consumes streaming output from the actual HTTP request', async () => {
  const result = await llm.testConnection({ ...config(), apiFormat: 'responses', model: 'stream-model' });
  assert.equal(result.preview, '测试成功');
});

test('saving and reloading retains protocol and sampling settings used by prose generation', async () => {
  const memory = new Map();
  const previous = globalThis.localStorage;
  globalThis.localStorage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  try {
    const cfg = { ...config(), apiFormat: 'responses', model: 'custom-model', reasoningEffort: 'medium', temperature: 0.6 };
    llm.initLLM(cfg);
    assert.deepEqual(llm.loadLLMConfig(), cfg);
    assert.equal(await llm.gen('chapter prompt', 6000), 'OK');
    assert.equal(requests.at(-1).path, '/v1/responses');
    assert.equal(requests.at(-1).body.temperature, 0.6);
    assert.equal(requests.at(-1).body.max_output_tokens, 6000);
    assert.deepEqual(requests.at(-1).body.reasoning, { effort: 'medium' });
  } finally { globalThis.localStorage = previous; }
});
