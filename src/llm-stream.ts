export type StreamDeltaCallback = (delta: string, accumulated: string) => void;

export interface StreamProgressEvent {
  phase: 'waiting' | 'reasoning' | 'streaming';
  chars: number;
  reasoningChars: number;
  preview?: string;
}

export type StreamProgressCallback = (event: StreamProgressEvent) => void;

// 仅收集最终正文；推理事件和工具事件不会混入小说或JSON结果。
export async function readLLMStream(
  response: Response,
  onDelta?: StreamDeltaCallback,
  onProgress?: StreamProgressCallback,
): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('接口没有返回响应内容');
  const decoder = new TextDecoder();
  let buffer = '', content = '', bytes = 0, reasoningChars = 0;
  let completed = false, result: Record<string, unknown> | undefined;
  let usage: Record<string, unknown> | undefined;
  const mergeUsage = (next: Record<string, unknown>) => {
    const merged = { ...usage, ...next };
    for (const key of ['input_tokens_details', 'prompt_tokens_details', 'output_tokens_details', 'completion_tokens_details']) {
      const a = usage?.[key], b = next[key];
      if (a && b && typeof a === 'object' && typeof b === 'object') merged[key] = { ...a, ...b };
    }
    usage = merged;
  };
  let finishReason: unknown;
  const handleEvent = (event: string) => {
    const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data === '[DONE]') { completed = true; return; }
    let value;
    try { value = JSON.parse(data); } catch { throw new Error('接口返回了无法解析的流式数据，请检查所选 API 协议'); }
    if (value.error || value.type === 'error') throw new Error(value.error?.message || value.message || '流式生成失败');
    if (value.type === 'response.failed') throw new Error(value.response?.error?.message || '模型生成失败');
    if (value.type === 'response.incomplete') throw new Error('模型输出不完整或被截断，请降低思考强度或增加输出额度后重试');
    if ((value.type === 'response.reasoning_summary_text.delta' || value.type === 'response.reasoning_text.delta')
      && typeof value.delta === 'string' && value.delta.length > 0) {
      reasoningChars += value.delta.length;
      onProgress?.({ phase: 'reasoning', chars: content.length, reasoningChars });
    }
    if (value.type === 'response.output_text.delta' && typeof value.delta === 'string' && value.delta.length > 0) {
      content += value.delta;
      onDelta?.(value.delta, content);
      onProgress?.({ phase: 'streaming', chars: content.length, reasoningChars, preview: content.slice(-80) });
    }
    if (value.type === 'response.completed') {
      result = value.response;
      if (value.response?.usage && typeof value.response.usage === 'object') mergeUsage(value.response.usage);
      finishReason = value.response?.status;
      completed = true;
    }
    if (value.usage && typeof value.usage === 'object') mergeUsage(value.usage);
    for (const choice of Array.isArray(value.choices) ? value.choices : []) {
      const reasoningChunk = typeof choice.delta?.reasoning_content === 'string'
        ? choice.delta.reasoning_content
        : (typeof choice.delta?.reasoning === 'string' ? choice.delta.reasoning : '');
      if (reasoningChunk.length > 0) {
        reasoningChars += reasoningChunk.length;
        onProgress?.({ phase: 'reasoning', chars: content.length, reasoningChars });
      }
      if (typeof choice.delta?.content === 'string' && choice.delta.content.length > 0) {
        content += choice.delta.content;
        onDelta?.(choice.delta.content, content);
        onProgress?.({ phase: 'streaming', chars: content.length, reasoningChars, preview: content.slice(-80) });
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
      if (choice.finish_reason === 'length') throw new Error('模型输出被截断，请降低思考强度或增加输出额度后重试');
      if (choice.finish_reason === 'stop') completed = true;
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 8 * 1024 * 1024) throw new Error('上游响应过大，请减少单次输出内容');
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        handleEvent(buffer.slice(0, index));
        buffer = buffer.slice(index + 2);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleEvent(buffer);
    if (!completed) throw new Error('流式连接在生成完成前断开，请重试；已收到的片段未作为完整结果保存');
    // 兼容只在 completed 给完整output或只发delta的服务。
    if (result && Array.isArray(result.output) && result.output.length) return usage ? { ...result, usage } : result;
    return {
      status: 'completed', output_text: content,
      choices: [{ message: { content }, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    };
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
