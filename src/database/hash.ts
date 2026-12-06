export async function sha256(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持 SHA-256。');
  const data = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function countWords(content: string): number {
  return Array.from(content.replace(/\s/gu, '')).length;
}

export async function hashProjectView<T extends { updatedAt?: string }>(project: T): Promise<string> {
  return sha256(JSON.stringify(project, (key, value) => (
    key === 'updatedAt' || key === 'currentVersionId' || key === 'wordCount' ? undefined : value
  )));
}
