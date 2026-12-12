import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { handleLLMProxy } from '../server/llm-proxy.ts';
import { buildLLMRequest } from '../src/llm-api.ts';

let upstreamUrl;
let proxyUrl;
let forwarded = 0;
const upstream = createServer(async (req, res) => {
  forwarded++;
  let raw = '';
  for await (const chunk of req) raw += chunk;
  res.setHeader('Content-Type', 'application/json');
  if (req.headers.authorization !== 'Bearer test-key') {
    res.writeHead(401).end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  } else if (req.url === '/redirect/models') {
    res.writeHead(302, { Location: upstreamUrl + '/v1/models' }).end();
  } else if (req.url === '/large/models') {
    res.end('x'.repeat(8 * 1024 * 1024 + 1));
  } else if (req.url === '/stream/chat/completions') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n');
    await new Promise(resolve => setTimeout(resolve, 100));
    res.end('data: [DONE]\n\n');
  } else if (req.url === '/v1/models') {
    res.end(JSON.stringify({ data: [{ id: 'gpt-6.1-sol' }] }));
  } else if (req.url === '/v1/chat/completions') {
    const body = JSON.parse(raw);
    assert.equal(body.messages[0].content, 'Reply with OK.');
    res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
  } else if (req.url === '/v1/responses') {
    const body = JSON.parse(raw);
    assert.equal(body.input, 'Reply with OK.');
    assert.deepEqual(body.reasoning, { effort: 'medium' });
    assert.equal(body.max_output_tokens, 4096);
    assert.ok(!('messages' in body));
    res.end(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] }));
  } else res.writeHead(404).end('{}');
});
const proxy = createServer((req, res) => void handleLLMProxy(req, res));
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
before(async () => { upstreamUrl = await listen(upstream); proxyUrl = await listen(proxy); });
after(async () => {
  await Promise.all([proxy, upstream].map(server => new Promise(resolve => server.close(resolve))));
});
const config = () => ({ provider: 'custom', baseUrl: upstreamUrl, apiKey: 'test-key', model: 'gpt-6.1-sol' });
const call = (data, headers = {}, method = 'POST') => fetch(proxyUrl + '/api/llm', {
  method, headers: { 'Content-Type': 'application/json', 'X-LN-Studio': '1', Origin: proxyUrl, ...headers },
  body: method === 'POST' ? JSON.stringify(data) : undefined,
});

test('proxy rejects invalid cache hints before contacting the upstream', async () => {
  const before = forwarded;
  for (const bad of [{ cacheKey: 'book title' }, { cacheControl: { type: 'arbitrary' } }]) {
    const response = await call({ config: { ...config(), cacheMode: 'advanced' }, operation: 'generate',
      input: { prompt: 'Reply with OK.', maxTokens: 128, ...bad } });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /缓存/);
  }
  assert.equal(forwarded, before);
});

test('same-origin proxy reaches an upstream without CORS headers for models and generation', async () => {
  const models = await call({ config: config(), operation: 'models' });
  assert.equal(models.status, 200);
  assert.equal((await models.json()).data[0].id, 'gpt-6.1-sol');
  const completion = await call({ config: config(), operation: 'generate', input: { prompt: 'Reply with OK.', maxTokens: 128 } });
  assert.equal(completion.status, 200);
  assert.equal((await completion.json()).choices[0].message.content, 'OK');
});

test('proxy preserves upstream authentication status', async () => {
  const response = await call({ config: { ...config(), apiKey: 'invalid' }, operation: 'models' });
  assert.equal(response.status, 401);
  assert.match((await response.json()).error.message, /Invalid API key/);
});

test('proxy forwards Responses using selected reasoning parameters', async () => {
  const response = await call({ config: { ...config(), apiFormat: 'responses', reasoningEffort: 'medium' }, operation: 'generate', input: { prompt: 'Reply with OK.', maxTokens: 4096 } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).output[0].content[0].text, 'OK');
});

test('proxy forwards SSE immediately without buffering until generation completes', async () => {
  const response = await call({ config: { ...config(), baseUrl: upstreamUrl + '/stream' }, operation: 'generate', input: { prompt: 'Reply with OK.', maxTokens: 4096 } });
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const first = await reader.read();
  const text = new TextDecoder().decode(first.value);
  assert.match(text, /first/);
  assert.doesNotMatch(text, /DONE/);
  let rest = '';
  while (true) { const { done, value } = await reader.read(); if (done) break; rest += new TextDecoder().decode(value); }
  assert.match(rest, /DONE/);
});

test('cross-site requests, wrong method and missing app header never reach upstream', async () => {
  const beforeCount = forwarded;
  for (const [headers, method] of [[{ Origin: 'https://other.example' }, 'POST'], [{ 'X-LN-Studio': '' }, 'POST'], [{ 'Content-Type': 'text/plain' }, 'POST'], [{}, 'GET']]) {
    assert.equal((await call({ config: config(), operation: 'models' }, headers, method)).status, 403);
  }
  assert.equal(forwarded, beforeCount);
});

test('invalid operations, providers and oversized request bodies are rejected', async () => {
  const beforeCount = forwarded;
  for (const data of [
    { config: config(), operation: 'arbitrary-url' },
    { config: { ...config(), provider: 'unknown' }, operation: 'models' },
    { config: config(), operation: 'generate', input: { prompt: 'x', maxTokens: -1 } },
    { padding: 'x'.repeat(2 * 1024 * 1024 + 1) },
  ]) assert.equal((await call(data)).status, 400);
  assert.equal(forwarded, beforeCount);
});

test('redirects and excessive responses are rejected', async () => {
  for (const path of ['/redirect', '/large']) {
    const response = await call({ config: { ...config(), baseUrl: upstreamUrl + path }, operation: 'models' });
    assert.equal(response.status, 502);
  }
});

test('built-in providers ignore custom URLs and use the proper authentication scheme', () => {
  const input = { prompt: 'test', maxTokens: 16000 };
  const gemini = buildLLMRequest({ ...config(), provider: 'gemini' }, 'generate', input);
  assert.ok(gemini.url.startsWith('https://generativelanguage.googleapis.com/'));
  assert.equal(gemini.headers['x-goog-api-key'], 'test-key');
  assert.equal(JSON.parse(gemini.body).generationConfig.maxOutputTokens, 16000);
  const claude = buildLLMRequest({ ...config(), provider: 'claude' }, 'models');
  assert.ok(claude.url.startsWith('https://api.anthropic.com/'));
  assert.equal(claude.headers['x-api-key'], 'test-key');
  const openai = buildLLMRequest({ ...config(), provider: 'openai' }, 'models');
  assert.equal(openai.url, 'https://api.openai.com/v1/models');
});
