module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Noto Sans SC"', '"Hiragino Sans"', '"PingFang SC"', 'system-ui', 'sans-serif'],
        serif: ['"Noto Serif SC"', '"Hiragino Mincho ProN"', '"Yu Mincho"', '"Songti SC"', 'Georgia', 'serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        // 深松烟墨主导航轨
        void:  { DEFAULT: '#171513', 700: '#26221e', 800: '#1e1b18', 900: '#171513' },
        ink:   { DEFAULT: '#171513', 700: '#2c2723', 800: '#221f1b', 900: '#171513', 950: '#12100e' },
        // 和纸与象牙纸面
        paper: { DEFAULT: '#f6f3ee', 50: '#fcfbf9', 100: '#f6f3ee', 200: '#f2eee8', 300: '#e8e2d9', 400: '#cfc6b9', 500: '#a89d8e' },
        // 茜草朱红 / 印泥赤（替代刺眼亮玫红）
        rose:  { 50: '#fdf2f3', 100: '#fbe5e7', 200: '#f6ccd0', 300: '#eba5ad', 400: '#dc717e', 500: '#cf4c5c', 600: '#c23b4b', 700: '#a52e3d', 800: '#892734', 900: '#72232f' },
        // 青磁绿（完稿 / 同步 / 缓存命中）
        celadon: { 50: '#f2f7f5', 100: '#e1efe9', 200: '#c3dfd4', 500: '#398470', 600: '#2e6f5e', 700: '#24584b' },
        // 绀青（双语 / POV / 锁定术语）
        aiiro: { 50: '#f2f5f9', 100: '#e3eaf3', 200: '#c6d4e7', 500: '#3b6499', 600: '#2d4f7c', 700: '#233f63' },
        // 琥珀赭（伏笔 / 审校提示）
        ochre: { 50: '#fbf6ed', 100: '#f5ead6', 200: '#e9d3aa', 500: '#cb8832', 600: '#b97828', 700: '#945e1e' },
        // 暖石中性阶
        stone: { 50: '#faf8f5', 100: '#f4f1ec', 200: '#e8e2d9', 300: '#d7cfc4', 400: '#a39b90', 500: '#766f66', 600: '#58524b', 700: '#423d37', 800: '#2a2622', 900: '#1f1c19', 950: '#12100e' },
        // 辅助兼容色
        moss:  { 100: '#e1efe9', 500: '#398470', 600: '#2e6f5e' },
        slate: { 100: '#f1f5f9', 200: '#e2e8f0', 400: '#94a3b8', 500: '#64748b', 600: '#475569' },
      },
      boxShadow: {
        'panel': '0 1px 2px rgba(23, 21, 19, 0.04), 0 6px 18px rgba(23, 21, 19, 0.05)',
        'paper-sheet': '0 1px 2px rgba(23, 21, 19, 0.03), 0 10px 28px rgba(23, 21, 19, 0.05)',
        'book': '0 4px 12px rgba(23, 21, 19, 0.08), 0 1px 3px rgba(23, 21, 19, 0.06)',
        'nav-rail': 'inset -1px 0 0 rgba(255, 255, 255, 0.06)',
        'sidebar-item': 'inset 3px 0 0 #c23b4b',
      }
    }
  }
};
