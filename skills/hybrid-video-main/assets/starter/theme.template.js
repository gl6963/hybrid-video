// theme.template.js — 本片全局主题配置模板（拍板方向后拷贝并定制为 shared/theme.js）
// 所有分段（Code-Video / 实证覆层 / AIGC 合成 / 字幕 HUD）共享此唯一视觉配置源，确保全片质感统一。

export const THEME = {
  name: 'Editorial Signal (Customize Per Video)',

  colors: {
    bg: '#0E1116',           // 主舞台背景色（浅色或深色主题按本期风格自由设定）
    surface: '#161B22',      // 轻覆层底色（信源条 / 人名条 / 浮标）
    surfaceLight: '#F7F5F0', // 亮场切换底色（用于冷暖/明暗节奏反差）
    ink: '#F3F4F6',          // 主文字色
    inkMuted: '#9BA3AF',     // 次要说明/元数据色
    inkOnLight: '#14171C',   // 亮场文字色
    accent: '#FF4D3D',       // 主强调色（告警、高光点、核心曲线）
    accent2: '#38BDF8',      // 次强调色（对照数据、科技轴线）
    highlight: '#FACC15',    // 文献/网页荧光高亮色
    border: 'rgba(255, 255, 255, 0.14)',
    scrim: 'rgba(8, 11, 16, 0.72)',
  },

  fonts: {
    display: "'Source Han Serif SC', serif",
    sans: "'IBM Plex Sans SC', 'Inter', sans-serif",
    mono: "'JetBrains Mono', 'IBM Plex Sans SC', 'Inter', monospace",
  },

  typeScale: {
    hero: 96,
    title: 56,
    stat: 64,
    body: 30,
    label: 24,
    source: 22,
    subtitle: 42,
  },

  // 统一缓动曲线表（由 gsap-director.js 的 registerThemeEasings 自动注册为 theme.<key>）
  easings: {
    camera: 'M0,0 C0.30,0 0.25,1 1,1',
    reveal: 'M0,0 C0.16,1 0.30,1 1,1',
    snap: 'M0,0 C0.12,1.15 0.24,1.04 0.52,1 0.76,1 1,1',
    exit: 'M0,0 C0.50,0 0.75,0.40 1,1',
  },

  chrome: {
    radius: 10,
    borderWidth: 1.5,
    sourceMarginX: 48,
    sourceMarginY: 38,
    subtitleBg: 'rgba(14, 17, 22, 0.88)',
    subtitleFg: '#F9FAFB',
    subtitleBorder: 'rgba(255, 255, 255, 0.12)',
    vignetteStrength: 0.38,
  },
};

export function fontSpec(theme, { family = 'sans', size = 28, weight = 700 } = {}) {
  const fam = theme?.fonts?.[family] || "'IBM Plex Sans SC', sans-serif";
  return `${weight} ${size}px ${fam}`;
}
