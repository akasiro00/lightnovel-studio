import { expect, it } from 'vitest';
import { LLMConnectionError } from '../../src/llm';
import { failureReason } from '../../src/services/workshop-progress';

it.each([408, 504, 524])('keeps only the gateway timeout status HTTP %i', status => {
  const error = new Error(`上游网关等待模型响应超时（HTTP ${status}）。请降低思考强度、减少单次生成内容或稍后重试`);
  expect(failureReason(error)).toBe(`上游网关超时（HTTP ${status}）`);
});

it.each([
  ['等待模型响应超时（已超过 10 分钟）。如果使用了推理模型或高思考强度', '客户端等待模型响应超时（10 分钟）'],
  ['接口错误（HTTP 502）：上游接口等待模型响应超时（超过 10 分钟），建议在「AI 接口」中调低思考强度', '本地代理等待上游响应超时（10 分钟）'],
  ['上游接口等待模型响应超时（超过 10 分钟）', '本地代理等待上游响应超时（10 分钟）'],
  ['请求超时', '请求超时'],
  ['接口错误（HTTP 502）：无法连接上游接口，请检查 Base URL、网络及 HTTPS 证书', '无法连接上游接口'],
  ['Failed to fetch', '网络连接失败'],
  ['流式连接在生成完成前断开，请重试；已收到的片段未作为完整结果保存', '流式连接中断'],
  ['流式生成失败', '流式生成失败'],
  ['生成已停止', '已取消'],
  ['断点已变化或已处理，请从当前作品重新补全', '稿件或规划需要复核'],
  ['接口错误（HTTP 401）：授权过期', '模型配置或授权异常'],
  ['请先配置 AI API', '模型配置或授权异常'],
  ['存储空间不足', '保存失败'],
  ['模型输出中没有有效 JSON（原始片段：他取消了 HTTP 504 的提示）', '生成未完成，请检查模型输出或前置规划'],
  ['模型输出中没有有效 JSON（原始片段：第 504 章）', '生成未完成，请检查模型输出或前置规划'],
])('summarizes %s without copying private details', (message, expected) => {
  expect(failureReason(new Error(`${message} https://example.invalid/ 私有正文 [敏感信息]`))).toBe(expected);
});

it('distinguishes unavailable local proxy and direct AI connections', () => {
  expect(failureReason(new LLMConnectionError(true))).toBe('无法连接本地代理');
  expect(failureReason(new LLMConnectionError(false))).toBe('无法连接 AI 接口');
});

it('distinguishes cancellation from a timeout that aborted the request', () => {
  expect(failureReason(new DOMException('', 'AbortError'))).toBe('已取消');
  expect(failureReason(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe('请求超时');
});

it('does not copy an unknown thrown value into the journal', () => {
  expect(failureReason({ message: '私有正文' })).toBe('生成未完成，请检查模型输出或前置规划');
});
