module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Noto Sans SC"', 'system-ui', 'sans-serif'],
        serif: ['"Noto Serif SC"', 'Georgia', 'serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      colors: {
        // 主色系：深墨色侧边栏
        void:  { DEFAULT: '#0e0c0a', 700: '#1a1714', 800: '#141210', 900: '#0e0c0a' },
        // 纸白主区
        paper: { DEFAULT: '#f9f7f4', 50: '#fdfcfa', 100: '#f9f7f4', 200: '#f0ece6', 300: '#e4ddd3', 400: '#ccc2b4', 500: '#b3a694' },
        // 玫瑰点缀（比原sakura更有力度）
        rose:  { 50: '#fff1f5', 100: '#ffe4ed', 200: '#ffc7d8', 300: '#ffa0ba', 400: '#ff6b96', 500: '#f43f72', 600: '#e11d5a', 700: '#be1249', 800: '#9f1239', 900: '#881337' },
        // 功能中性
        stone: { 50: '#fafaf9', 100: '#f5f5f4', 200: '#e7e5e4', 300: '#d6d3d1', 400: '#a8a29e', 500: '#78716c', 600: '#57534e', 700: '#44403c', 800: '#292524', 900: '#1c1917', 950: '#0c0a09' },
        // 辅助：森绿（已完成状态）
        moss:  { 100: '#dcfce7', 500: '#22c55e', 600: '#16a34a' },
        // 辅助：淡蓝（提示信息）
        slate: { 100: '#f1f5f9', 200: '#e2e8f0', 400: '#94a3b8', 500: '#64748b', 600: '#475569' },
      },
      boxShadow: {
        'panel': '0 1px 3px rgba(0,0,0,0.04), 0 4px 12px rgba(0,0,0,0.06)',
        'sidebar-item': 'inset 3px 0 0 #e11d5a',
      }
    }
  }
};
