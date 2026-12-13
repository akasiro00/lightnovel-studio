import React, { useEffect, useState } from 'react';
import { Cpu } from 'lucide-react';
import {
  LLM_MODULE_META,
  loadLLMRoutingConfig,
  PROVIDER_LABELS,
  resolveLLMProfile,
  setModuleLLMRoute,
  subscribeLLMConfig,
  type LLMModuleKey,
  type LLMRoutingConfig,
} from '../llm';

interface Props {
  moduleKey: LLMModuleKey;
  compact?: boolean;
  className?: string;
}

export default function ModuleModelPicker({ moduleKey, compact = false, className = '' }: Props) {
  const [routing, setRouting] = useState<LLMRoutingConfig>(loadLLMRoutingConfig);

  useEffect(() => subscribeLLMConfig(() => {
    setRouting(loadLLMRoutingConfig());
  }), []);

  const meta = LLM_MODULE_META.find(item => item.key === moduleKey);
  const selectedId = routing.moduleRoutes[moduleKey] ?? '';
  const defaultProfile = routing.profiles.find(p => p.id === routing.defaultProfileId) ?? routing.profiles[0];
  const activeProfile = resolveLLMProfile(moduleKey);

  if (routing.profiles.length === 0) {
    return (
      <span className={`inline-flex items-center gap-1 text-[11px] text-amber-700 ${className}`}>
        <Cpu size={12} /> 未配置 AI 接口
      </span>
    );
  }

  const defaultLabel = defaultProfile
    ? `跟随默认（${defaultProfile.name} · ${defaultProfile.model}）`
    : '跟随默认接口';

  if (compact) {
    return (
      <label
        className={`inline-flex items-center gap-1.5 text-xs text-stone-600 ${className}`}
        title={meta ? `${meta.label}当前接口：${activeProfile ? `${activeProfile.name} (${activeProfile.model})` : '未配置'}` : undefined}
      >
        <Cpu size={13} className="text-stone-400 shrink-0" />
        <select
          aria-label={`${meta?.label ?? moduleKey}接口`}
          value={selectedId}
          onChange={e => setModuleLLMRoute(moduleKey, e.target.value || null)}
          className="field-input py-1 px-2 text-xs max-w-[200px]"
          style={{ width: 'auto', minWidth: 130, padding: '4px 8px', fontSize: 11 }}
        >
          <option value="">{defaultLabel}</option>
          {routing.profiles.map(profile => (
            <option key={profile.id} value={profile.id}>
              {profile.name} · {profile.model}
            </option>
          ))}
        </select>
      </label>
    );
  }

  return (
    <div className={className}>
      <div className="flex items-center justify-between mb-1 gap-2">
        <label className="text-xs font-medium text-stone-500 flex items-center gap-1">
          <Cpu size={12} className="text-stone-400" />
          <span>{meta?.label ?? '当前模块'}接口</span>
        </label>
        {activeProfile && (
          <span className="text-[11px] text-stone-400 truncate max-w-[140px]" title={`${PROVIDER_LABELS[activeProfile.provider]} · ${activeProfile.model}`}>
            {activeProfile.model}
          </span>
        )}
      </div>
      <select
        aria-label={`${meta?.label ?? moduleKey}接口`}
        value={selectedId}
        onChange={e => setModuleLLMRoute(moduleKey, e.target.value || null)}
        className="w-full px-3 py-2 rounded-lg border border-paper-300 text-xs text-stone-700 bg-paper-50 focus:outline-none focus:border-rose-600 focus:ring-1 focus:ring-rose-200"
      >
        <option value="">{defaultLabel}</option>
        {routing.profiles.map(profile => (
          <option key={profile.id} value={profile.id}>
            {profile.name} · {profile.model}
          </option>
        ))}
      </select>
    </div>
  );
}
