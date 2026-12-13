import { describe, expect, it, vi } from 'vitest';
import { canPerform, CreationJobs, type MemoryIntent, type MemoryWorker, type RollingIntent } from '../../src/services/creation-jobs';

function intent(chapterId: string, automatic = false): MemoryIntent {
  return { projectId: 'A', chapterId, volumeId: 'vol', number: 1, automatic, mode: 'auto', contentHash: 'hash', status: 'complete' };
}

function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { pending, release };
}

describe('creation jobs', () => {
  it('keeps explicitly requested rolling outlines in the planning permission tier', () => {
    const rolling: RollingIntent = { kind: 'rolling', projectId: 'A', volumeId: 'vol', tailChapterId: null,
      number: 1, count: 5, automatic: false };
    const run = vi.fn(async () => ({ message: 'done' }));
    const smartJobs = new CreationJobs(() => () => {});
    smartJobs.setProject({ id: 'A', collaborationMode: 'smart' });
    smartJobs.enqueueRolling(rolling, run);
    expect(smartJobs.snapshot().active?.collaborationIntent).toBe('plan');

    const editorJobs = new CreationJobs(() => () => {});
    editorJobs.setProject({ id: 'A', collaborationMode: 'editor' });
    expect(() => editorJobs.enqueueRolling(rolling, run)).toThrow(/编辑陪写/);
  });
  it('requires cancellation before changing an already scheduled rolling range', async () => {
    const jobs = new CreationJobs(() => () => {});
    jobs.setProject({ id: 'A' });
    const release = jobs.holdImmediate()!;
    const rolling: RollingIntent = { kind: 'rolling', projectId: 'A', volumeId: 'vol', tailChapterId: 'chapter-5',
      number: 6, count: 5, automatic: false };
    const run = vi.fn(async () => ({ message: 'done' }));
    const id = jobs.enqueueRolling(rolling, run);

    expect(jobs.enqueueRolling({ ...rolling }, run)).toBe(id);
    expect(() => jobs.enqueueRolling({ ...rolling, count: 2 }, run)).toThrow(/取消/);
    expect(jobs.snapshot().queued).toHaveLength(1);

    release();
    await vi.waitFor(() => expect(jobs.snapshot().active).toBeUndefined());
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('shares one lane with immediate tasks, assigns billing per job, prioritizes manual FIFO and deduplicates', async () => {
    const events: string[] = [];
    const jobs = new CreationJobs(job => {
      events.push(`open:${job.chapterId}`);
      return () => events.push(`close:${job.chapterId}`);
    });
    jobs.setProject({ id: 'A' });
    const release = jobs.holdImmediate()!;
    expect(canPerform('immediate', jobs.snapshot())).toBe('block');
    expect(canPerform('destructive', jobs.snapshot())).toBe('block');
    expect(canPerform('memory', jobs.snapshot(), 'a')).toBe('queue');
    const run = vi.fn(async () => ({ message: 'done' }));
    const id = jobs.enqueue(intent('a', true), run);
    expect(jobs.enqueue(intent('a', true), run)).toBe(id);
    jobs.enqueue(intent('b'), run);
    jobs.enqueue(intent('c'), run);
    jobs.cancel(jobs.enqueue(intent('d'), run));
    expect(events).toEqual([]);
    release();
    expect(jobs.holdImmediate()).toBeNull();
    await vi.waitFor(() => expect(events).toEqual(['open:b', 'close:b', 'open:c', 'close:c', 'open:a', 'close:a']));
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('queues a fresh attempt while the cancelled worker is still exiting', async () => {
    const jobs = new CreationJobs(() => () => {});
    jobs.setProject({ id: 'A' });
    const response = gate();
    const old = jobs.enqueue(intent('a'), async () => {
      await response.pending;
      return { message: 'late' };
    });
    jobs.cancel(old);
    const retry = vi.fn(async () => ({ message: 'done' }));
    expect(canPerform('memory', jobs.snapshot(), 'a')).toBe('queue');
    const next = jobs.enqueue(intent('a'), retry);
    expect(next).not.toBe(old);
    expect(jobs.enqueue(intent('a'), retry)).toBe(next);
    expect(retry).not.toHaveBeenCalled();
    response.release();
    await vi.waitFor(() => expect(jobs.snapshot().notice?.id).toBe(next));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('aborts an old session including A → B → A and never preempts an active request', async () => {
    const jobs = new CreationJobs(() => () => {});
    jobs.setProject({ id: 'A' });
    const response = gate();
    const run = vi.fn(async () => ({ message: 'queued' }));
    let signal: AbortSignal | undefined;
    jobs.enqueue(intent('a', true), async (_, control) => {
      signal = control.signal;
      await response.pending;
      return { message: 'late' };
    });
    jobs.enqueue(intent('b'), run);
    expect(run).not.toHaveBeenCalled();
    jobs.setProject({ id: 'B' });
    jobs.setProject({ id: 'A' });
    expect(signal?.aborted).toBe(true);
    response.release();
    await vi.waitFor(() => expect(jobs.snapshot().active).toBeUndefined());
    expect(jobs.snapshot().notice).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  it('cancels one entry, blocks late commits and closes the old billing scope before the next opens', async () => {
    const scopes: string[] = [];
    const signals: AbortSignal[] = [];
    const jobs = new CreationJobs(({ volumeId, chapterId }, controller) => {
      scopes.push(`${volumeId}/${chapterId}`);
      signals.push(controller.signal);
      return () => { scopes.push('closed'); };
    });
    jobs.setProject({ id: 'A' });
    const response = gate();
    const commit = vi.fn();
    const run: MemoryWorker = async (job, control) => {
      expect(control.signal).toBe(signals.at(-1));
      control.phase('running');
      await response.pending;
      control.phase('committing');
      commit(job.chapterId);
      return { message: '完成', candidateId: job.chapterId };
    };
    const first = jobs.enqueue(intent('a'), run);
    expect(jobs.enqueue(intent('a'), run)).toBe(first);
    const cancelled = jobs.enqueue(intent('b'), run);
    jobs.enqueue({ ...intent('c'), volumeId: 'other', number: 3, unit: '话' }, run);
    jobs.cancel(cancelled);
    expect(jobs.snapshot().queued.map(job => job.chapterId)).toEqual(['c']);
    expect(signals[0].aborted).toBe(false);
    jobs.cancel(first);
    expect(signals[0].aborted).toBe(true);
    expect(scopes).toEqual(['vol/a']);
    response.release();
    await vi.waitFor(() => expect(jobs.snapshot().active).toBeUndefined());
    expect(scopes).toEqual(['vol/a', 'closed', 'other/c', 'closed']);
    expect(signals[1].aborted).toBe(false);
    expect(commit.mock.calls).toEqual([['c']]);
    expect(jobs.snapshot().notice).toMatchObject({ message: '第 3 话 · 完成', candidateId: 'c' });
    jobs.dismiss();
    expect(jobs.snapshot().notice).toBeUndefined();
  });

  it('retries only submission, holds the lane and protects an in-flight commit', async () => {
    const jobs = new CreationJobs(() => () => {});
    jobs.setProject({ id: 'A' });
    const transaction = gate();
    const request = vi.fn();
    let signal!: AbortSignal;
    const id = jobs.enqueue(intent('a'), async (_, control) => {
      signal = control.signal;
      request();
      control.phase('waiting');
      await control.waitForRetry();
      control.phase('committing');
      await transaction.pending;
      return { message: '待审', candidateId: 'result' };
    });
    const retry = jobs.snapshot();
    expect(retry.active?.phase).toBe('retry');
    expect(jobs.holdImmediate()).toBeNull();
    expect(canPerform('memory', retry, 'a')).toBe('block');
    expect(canPerform('memory', retry, 'b')).toBe('queue');
    expect(canPerform('write', retry, 'b')).toBe('allow');
    expect(canPerform('destructive', retry)).toBe('block');
    jobs.retry();
    jobs.retry();
    await vi.waitFor(() => expect(jobs.snapshot().active?.phase).toBe('committing'));
    jobs.cancel(id);
    expect(signal.aborted).toBe(false);
    transaction.release();
    await vi.waitFor(() => expect(jobs.snapshot().notice?.candidateId).toBe('result'));
    expect(jobs.snapshot().notice?.message).toBe('第 1 章 · 待审');
    expect(request).toHaveBeenCalledTimes(1);
    expect(retry.active?.phase).toBe('retry');
    expect(canPerform('immediate', jobs.snapshot())).toBe('allow');
  });

  it('drops a pending retry on cancellation and releases the lane exactly once', async () => {
    const close = vi.fn();
    const jobs = new CreationJobs(() => close);
    jobs.setProject({ id: 'A' });
    const submit = vi.fn();
    const id = jobs.enqueue(intent('a'), async (_, control) => {
      await control.waitForRetry();
      submit();
      return { message: '完成' };
    });
    jobs.cancel(id);
    jobs.retry();
    await vi.waitFor(() => expect(jobs.snapshot().notice?.message).toContain('已取消'));
    expect(submit).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    const release = jobs.holdImmediate()!;
    expect(jobs.holdImmediate()).toBeNull();
    release();
  });

  it('finishes an existing transaction without publishing its result to another project', async () => {
    const jobs = new CreationJobs(() => () => {});
    jobs.setProject({ id: 'A' });
    const changed = vi.fn();
    const unsubscribe = jobs.subscribe(changed);
    const transaction = gate();
    let signal!: AbortSignal;
    jobs.enqueue(intent('a'), async (_, control) => {
      signal = control.signal;
      control.phase('committing');
      await transaction.pending;
      return { message: '完成', candidateId: 'old' };
    });
    const snapshot = jobs.snapshot();
    expect(jobs.snapshot()).toBe(snapshot);
    expect(snapshot.active?.signal).toBe(signal);
    expect(changed).toHaveBeenCalled();
    unsubscribe();
    changed.mockClear();
    jobs.setProject({ id: 'B' });
    expect(signal.aborted).toBe(false);
    expect(jobs.holdImmediate()).toBeNull();
    expect(() => jobs.enqueue(intent('b'), vi.fn())).toThrow('作品已切换');
    transaction.release();
    await vi.waitFor(() => expect(jobs.snapshot().active).toBeUndefined());
    expect(jobs.snapshot().notice).toBeUndefined();
    expect(changed).not.toHaveBeenCalled();
  });
});
