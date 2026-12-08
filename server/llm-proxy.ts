import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { buildLLMRequest } from '../src/llm-api.ts';

const MAX_BODY = 2 * 1024 * 1024;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new Error('请求内容过大，最多支持 2MB')); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('请求已取消')));
  });
}

export async function handleLLMProxy(req: IncomingMessage, res: ServerResponse) {
  const sendError = (status: number, message: string) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: { message } }));
  };
  const origin = req.headers.origin;
  if (req.method !== 'POST' || req.headers['x-ln-studio'] !== '1'
    || !req.headers['content-type']?.startsWith('application/json')
    || req.headers['sec-fetch-site'] === 'cross-site') {
    sendError(403, '代理只接受本应用的 AI 请求'); return;
  }
  if (origin) {
    try {
      if (new URL(origin).origin !== `http://${req.headers.host}`) { sendError(403, '不允许跨站访问本地代理'); return; }
    } catch { sendError(403, '无效的请求来源'); return; }
  }
  let request;
  let operation;
  try {
    const data = JSON.parse(await readBody(req));
    operation = data.operation;
    request = buildLLMRequest(data.config, operation, data.input);
  } catch (error) {
    sendError(400, error instanceof Error ? error.message : '无效的 AI 请求'); return;
  }
  const controller = new AbortController();
  const onClose = () => { if (!res.writableEnded) controller.abort(); };
  res.on('close', onClose);
  const timeout = AbortSignal.timeout(operation === 'models' ? 30000 : 600000);
  try {
    const upstream = await fetch(request.url, { ...request, redirect: 'error', signal: AbortSignal.any([controller.signal, timeout]) });
    const reader = upstream.body?.getReader();
    const streaming = upstream.ok && upstream.headers.get('content-type')?.includes('text/event-stream');
    if (streaming) {
      res.writeHead(upstream.status, {
        'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 8 * 1024 * 1024) {
          await reader.cancel();
          if (streaming) { res.write('data: {"error":{"message":"上游响应过大，请减少单次输出内容"}}\n\n'); res.end(); }
          else sendError(502, '上游响应过大，请减少单次输出内容');
          return;
        }
        if (streaming) {
          if (!res.write(value)) await new Promise<void>(resolve => {
            const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
            res.once('drain', done); res.once('close', done);
          });
        } else chunks.push(value);
      }
    }
    if (streaming) { res.end(); return; }
    res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
    res.end(Buffer.concat(chunks));
  } catch {
    if (!controller.signal.aborted) {
      const message = timeout.aborted ? '上游接口等待模型响应超时（超过 10 分钟），建议在「AI 接口」中调低思考强度或稍后重试'
        : '无法连接上游接口，请检查 Base URL、网络及 HTTPS 证书；如地址有重定向，请填写最终 API 地址';
      if (res.headersSent) { res.write(`data: ${JSON.stringify({ error: { message } })}\n\n`); res.end(); }
      else sendError(502, message);
    }
  } finally { res.off('close', onClose); }
}

export function llmProxyPlugin(): Plugin {
  return {
    name: 'local-llm-proxy',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== '/api/llm') { next(); return; }
        void handleLLMProxy(req, res);
      });
    },
  };
}
