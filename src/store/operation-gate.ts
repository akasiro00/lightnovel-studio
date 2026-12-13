export type OperationState = 'idle' | 'foreground' | 'background';
export interface OperationOptions {
  waitForIdle?: boolean;
  signal?: AbortSignal;
}

// Both manual actions and short background transactions share one owner.
export class OperationGate {
  private locked = false;
  private composing = false;
  private finishInput?: ReturnType<typeof setTimeout>;
  private readonly waiting = new Set<() => void>();

  constructor(private readonly change: (state: OperationState) => void) {}

  startComposition() {
    clearTimeout(this.finishInput);
    this.composing = true;
  }

  endComposition() {
    if (!this.composing) return;
    clearTimeout(this.finishInput);
    // compositionend can precede the editor's last input event.
    this.finishInput = setTimeout(() => {
      this.composing = false;
      this.advance();
    }, 0);
  }

  private advance() {
    if (this.locked) return;
    const next = this.waiting.values().next().value;
    if (next && !this.composing) next();
    else this.change('idle');
  }

  async run<T>(work: () => Promise<T>, { waitForIdle, signal }: OperationOptions = {}): Promise<T> {
    signal?.throwIfAborted();
    if (this.locked || this.composing) {
      if (!waitForIdle) throw new Error('作品正在编辑或保存，请稍候再操作。');
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          this.waiting.delete(acquire);
          reject(signal?.reason);
        };
        const acquire = () => {
          this.waiting.delete(acquire);
          signal?.removeEventListener('abort', abort);
          this.locked = true;
          resolve();
        };
        this.waiting.add(acquire);
        signal?.addEventListener('abort', abort, { once: true });
      });
    } else this.locked = true;
    try {
      signal?.throwIfAborted();
      this.change(waitForIdle ? 'background' : 'foreground');
      return await work();
    } finally {
      this.locked = false;
      this.advance();
    }
  }
}
