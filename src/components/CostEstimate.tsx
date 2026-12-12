import React, { useState } from 'react';
import type { TokenPrices } from '../services/llm-usage';

export default function CostEstimate({ input, output, prices }: { input: number; output: number; prices?: TokenPrices }) {
  const [rates, setRates] = useState([String(prices?.input ?? ''), String(prices?.output ?? '')]);
  const valid = rates.every(value => value !== '' && Number.isFinite(+value) && +value >= 0);
  const cost = (input * Number(rates[0]) + output * Number(rates[1])) / 1_000_000;
  return <details className="mt-2 text-xs">
    <summary className="cursor-pointer">费用估算{valid ? ` · 按普通输入、输出上限约 ¥${cost.toFixed(4)}（未计缓存差价）` : ' · 未指定单价'}</summary>
    <div className="mt-2 flex flex-wrap gap-3">{['输入', '输出'].map((label, i) => <label key={label}>{label}（元 / 百万 tokens）
      <input className="ml-1 w-20 border-b" type="number" min="0" step="any" value={rates[i]}
        onChange={e => setRates(rates.map((v, j) => i === j ? e.target.value : v))}/>
    </label>)}</div>
  </details>;
}
