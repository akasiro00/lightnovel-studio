import assert from 'node:assert/strict';
import test from 'node:test';
import { readLLMStream } from '../src/llm-stream.ts';

function response(text) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({ start(controller) {
    // 单字节切片同时覆盖UTF-8字符、JSON、CRLF和SSE事件的分片。
    for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}

test('Chat SSE reconstructs UTF-8 prose and ignores reasoning deltas', async () => {
  const data = await readLLMStream(response([
    ': heartbeat', '',
    'data: {"choices":[{"delta":{"reasoning_content":"private"}}]}', '',
    'data: {"choices":[{"delta":{"content":"你好"}}]}', '',
    'data: {"choices":[{"delta":{"content":"世界"},"finish_reason":"stop"}]}', '',
    'data: [DONE]', '', '',
  ].join('\r\n')));
  assert.equal(data.choices[0].message.content, '你好世界');
});

test('Responses SSE extracts only output_text and accepts authoritative completed output', async () => {
  const data = await readLLMStream(response([
    'event: response.reasoning_summary_text.delta', 'data: {"type":"response.reasoning_summary_text.delta","delta":"private"}', '',
    'data: {"type":"response.output_text.delta","delta":"小说"}', '',
    'data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"小说全文"}]}]}}', '', '',
  ].join('\n')));
  assert.equal(data.output[0].content[0].text, '小说全文');
});

test('truncated streams, API errors and incomplete model output fail instead of saving partial prose', async () => {
  for (const text of [
    'data: {"type":"response.output_text.delta","delta":"partial"}\n\n',
    'data: {"error":{"message":"upstream timeout"}}\n\n',
    'data: {"type":"response.incomplete"}\n\n',
    'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\n',
  ]) await assert.rejects(readLLMStream(response(text)));
});

test('onDelta receives prose deltas in order and excludes reasoning events', async () => {
  const chatChunks = [];
  await readLLMStream(response([
    'data: {"choices":[{"delta":{"reasoning_content":"secret"}}]}', '',
    'data: {"choices":[{"delta":{"content":"第一"}}]}', '',
    'data: {"choices":[{"delta":{"content":"段"},"finish_reason":"stop"}]}', '',
    'data: [DONE]', '', '',
  ].join('\n')), (delta, acc) => chatChunks.push([delta, acc]));
  assert.deepEqual(chatChunks, [['第一', '第一'], ['段', '第一段']]);

  const responsesChunks = [];
  await readLLMStream(response([
    'data: {"type":"response.reasoning_summary_text.delta","delta":"secret"}', '',
    'data: {"type":"response.output_text.delta","delta":"甲"}', '',
    'data: {"type":"response.output_text.delta","delta":"乙"}', '',
    'data: {"type":"response.completed","response":{"status":"completed","output_text":"甲乙"}}', '', '',
  ].join('\n')), (delta, acc) => responsesChunks.push([delta, acc]));
  assert.deepEqual(responsesChunks, [['甲', '甲'], ['乙', '甲乙']]);
});
