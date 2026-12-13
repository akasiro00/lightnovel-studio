import { expect, it, vi } from 'vitest';
import { OperationGate } from '../../src/store/operation-gate';

it('serializes short writes after a failing exclusive action, rejecting overlapping foreground actions', async () => {
  const events: string[] = [];
  const gate = new OperationGate(state => events.push(state));
  const first = gate.run(async () => { throw new Error('save failed'); });
  const conflict = gate.run(async () => events.push('conflict'));
  const next = gate.run(async () => events.push('commit'), { waitForIdle: true });
  await expect(first).rejects.toThrow('save failed');
  await expect(conflict).rejects.toThrow('请稍候');
  await next;
  expect(events).toEqual(['foreground', 'background', 'commit', 'idle']);
});

it('waits for the final IME input and cancels a queued write without blocking subsequent work', async () => {
  vi.useFakeTimers();
  try {
    const gate = new OperationGate(() => {});
    const controller = new AbortController();
    const work = vi.fn(async () => 'done');
    gate.startComposition();
    const cancelled = gate.run(work, { waitForIdle: true, signal: controller.signal });
    const commit = gate.run(work, { waitForIdle: true });
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    gate.endComposition();
    gate.startComposition();
    await vi.runAllTimersAsync();
    expect(work).not.toHaveBeenCalled();
    gate.endComposition();
    expect(work).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await expect(commit).resolves.toBe('done');
    expect(work).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
