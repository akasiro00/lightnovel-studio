const STORAGE_KEY = 'lns_token_usage_calibration_v2';

interface Sample { estimated: number; actual: number; at: number; }
export interface TokenUsageCalibrationSummary {
  sampleCount: number;
  coefficient?: number;
  ready: boolean;
}

function estimateTokens(text: string): number {
  const cjk = (text.match(/[　-鿿＀-￯]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z0-9_]+/g) ?? []).length;
  const punct = (text.match(/[^\sA-Za-z0-9_　-鿿＀-￯]/g) ?? []).length;
  return Math.max(1, Math.ceil(cjk * .85 + latin * 1.35 + punct * .5));
}

function storage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; }
}

export class TokenUsageCalibration {
  record(prompt: string, actualInputTokens?: number): void {
    if (actualInputTokens === undefined || !Number.isFinite(actualInputTokens) || actualInputTokens <= 0) return;
    const store = storage();
    if (!store) return;
    const samples = this.samples();
    samples.push({ estimated: estimateTokens(prompt), actual: actualInputTokens, at: Date.now() });
    try { store.setItem(STORAGE_KEY, JSON.stringify(samples.slice(-50))); } catch { /* metrics never block writing */ }
  }

  summary(): TokenUsageCalibrationSummary {
    const samples = this.samples();
    if (!samples.length) return { sampleCount: 0, ready: false };
    const ratios = samples.map(sample => sample.actual / sample.estimated).sort((a, b) => a - b);
    const middle = Math.floor(ratios.length / 2);
    const coefficient = ratios.length % 2 ? ratios[middle] : (ratios[middle - 1] + ratios[middle]) / 2;
    return { sampleCount: samples.length, coefficient: Math.round(coefficient * 1000) / 1000, ready: samples.length >= 50 };
  }

  clear(): void { storage()?.removeItem(STORAGE_KEY); }

  private samples(): Sample[] {
    const store = storage();
    if (!store) return [];
    try {
      const parsed = JSON.parse(store.getItem(STORAGE_KEY) ?? '[]') as Sample[];
      return parsed.filter(sample => sample && sample.estimated > 0 && sample.actual > 0).slice(-50);
    } catch { return []; }
  }
}

export const tokenUsageCalibration = new TokenUsageCalibration();
