import React from 'react';

const OBI_PALETTE = [
  { band: '#c23b4b', accent: '#f6ccd0', label: '文库' }, // 茜草朱红
  { band: '#2d4f7c', accent: '#c6d4e7', label: '物语' }, // 绀青
  { band: '#2e6f5e', accent: '#c3dfd4', label: '新篇' }, // 青磁
  { band: '#b97828', accent: '#e9d3aa', label: '随想' }, // 琥珀赭
] as const;

interface BunkoBookCoverProps {
  title: string;
  size?: 'hero' | 'card';
  paletteIndex?: number;
  subtitle?: string;
}

export default function BunkoBookCover({
  title,
  size = 'card',
  paletteIndex = 0,
  subtitle,
}: BunkoBookCoverProps) {
  const cleanTitle = title.trim() || '未命名作品';
  const palette = OBI_PALETTE[Math.abs(paletteIndex) % OBI_PALETTE.length];
  const isHero = size === 'hero';

  return (
    <div
      aria-hidden="true"
      className={`relative shrink-0 overflow-hidden rounded-[6px] border border-paper-300 bg-paper-50 shadow-book select-none ${
        isHero ? 'h-48 w-36 sm:h-52 sm:w-40' : 'h-28 w-20'
      }`}
    >
      {/* 左侧书脊压痕与微高光 */}
      <div
        className="pointer-events-none absolute inset-y-0 left-0 w-2.5"
        style={{
          background:
            'linear-gradient(90deg, rgba(23,21,19,0.08) 0%, rgba(23,21,19,0.02) 55%, rgba(255,255,255,0.45) 75%, transparent 100%)',
        }}
      />

      {/* 右上角极简樱枝/墨线装饰 */}
      {isHero && (
        <svg
          className="pointer-events-none absolute right-0 top-0 h-20 w-24 opacity-80"
          viewBox="0 0 100 80"
          fill="none"
        >
          <path
            d="M100 10 C82 14, 68 20, 50 29 M74 19 C69 12, 62 9, 55 8 M62 24 C57 30, 52 36, 44 40"
            stroke="#58524b"
            strokeWidth="0.9"
            strokeLinecap="round"
            opacity="0.55"
          />
          <circle cx="56" cy="9" r="3" fill="#f6ccd0" stroke="#c23b4b" strokeWidth="0.6" />
          <circle cx="72" cy="18" r="2.4" fill="#fbe5e7" stroke="#c23b4b" strokeWidth="0.6" />
          <circle cx="48" cy="29" r="2.8" fill="#f6ccd0" stroke="#c23b4b" strokeWidth="0.6" />
          <circle cx="88" cy="13" r="2" fill="#fbe5e7" stroke="#c23b4b" strokeWidth="0.5" />
          <circle cx="43" cy="40" r="2" fill="#fbe5e7" stroke="#c23b4b" strokeWidth="0.5" />
        </svg>
      )}

      {/* 竖排书名 */}
      <div
        className={`relative flex h-full w-full items-center justify-center ${
          isHero ? 'pb-12 pt-5 px-4' : 'pb-8 pt-2.5 px-2'
        }`}
      >
        <div
          className={`bunko-vertical font-serif text-stone-900 overflow-hidden ${
            isHero
              ? 'max-h-[124px] text-[13px] font-semibold tracking-[0.16em] leading-relaxed'
              : 'max-h-[68px] text-[10px] font-medium tracking-[0.1em] leading-snug'
          }`}
        >
          {cleanTitle}
        </div>
      </div>

      {/* 底部文库本腰封（Obi） */}
      <div
        className={`absolute inset-x-0 bottom-0 flex items-center justify-between border-t border-black/10 ${
          isHero ? 'h-12 px-3' : 'h-7 px-2'
        }`}
        style={{ backgroundColor: palette.band }}
      >
        <span
          className={`truncate font-sans text-paper-50/90 ${
            isHero ? 'text-[10px] tracking-wider' : 'text-[8px]'
          }`}
        >
          {subtitle?.trim() || palette.label}
        </span>
        {isHero && (
          <span
            className="h-3.5 w-3.5 shrink-0 rounded-[2px] border border-paper-50/40"
            style={{ backgroundColor: palette.accent, opacity: 0.25 }}
          />
        )}
      </div>
    </div>
  );
}
