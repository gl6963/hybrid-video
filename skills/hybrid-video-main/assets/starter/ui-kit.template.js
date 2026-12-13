// ui-kit.template.js — 跨素材一致感轻量 UI 覆层组件库（按本期风格定制为 shared/ui-kit.js）
//
// 定位纪律：
//   这些部件专门用来给 Code-Video、真实实证截图/原声视频、AIGC 镜头穿上“同一套视觉制服”
//   （统一左上角信源条、文献荧光高亮聚焦、人名条、关键数字浮标、暗角融合），
//   绝不拿它们替代主舞台的自由视觉创作或堆砌满屏文本框！

import { clamp01, ease } from './motion-kit.js';

function fontSpec(theme, { family = 'sans', size = 28, weight = 700 } = {}) {
  const fam = theme?.fonts?.[family] || "'IBM Plex Sans SC', sans-serif";
  return `${weight} ${size}px ${fam}`;
}

function withScreenSpace(ctx, drawFn) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawFn();
  ctx.restore();
}

// 1. 屏幕固定左上/右上角统一信源条（适用所有三类素材：实证截图 / 采访原片 / AIGC 标识 / 数据源）
export function drawSourceBar(ctx, theme, {
  label = '',
  sublabel = '',
  tag = 'SOURCE',
  tagColor = null,
  progress = 1,
  align = 'left', // 'left' | 'right'
  x = null,
  y = null,
  W = 1920,
} = {}) {
  const p = ease.reveal(clamp01(progress));
  if (p <= 0.01 || (!label && !tag)) return;

  const ch = theme.chrome || {};
  const mx = x ?? (ch.sourceMarginX ?? 48);
  const my = y ?? (ch.sourceMarginY ?? 38);
  const padX = 18;
  const h = 50;
  const gap = 12;
  const r = Math.min(ch.radius ?? 10, 12);

  withScreenSpace(ctx, () => {
    ctx.globalAlpha = p;

    ctx.font = fontSpec(theme, { family: 'mono', size: 23, weight: 700 });
    const tagW = tag ? Math.ceil(ctx.measureText(tag).width) + 22 : 0;

    ctx.font = fontSpec(theme, { family: 'sans', size: Math.max(24, theme.typeScale?.source ?? 24), weight: 600 });
    const lblW = label ? Math.ceil(ctx.measureText(label).width) : 0;

    const subTxt = sublabel ? ` · ${sublabel}` : '';
    ctx.font = fontSpec(theme, { family: 'mono', size: 23, weight: 400 });
    const subW = subTxt ? Math.ceil(ctx.measureText(subTxt).width) + 6 : 0;

    const totalW = padX * 2 + tagW + (tagW && lblW ? gap : 0) + lblW + subW;
    const slide = (1 - p) * 26 * (align === 'right' ? 1 : -1);
    const bx = (align === 'right' ? W - mx - totalW : mx) + slide;
    const by = my;

    // 轻半透明胶囊底座
    ctx.fillStyle = theme.colors?.surface || 'rgba(18,22,29,0.86)';
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 6;
    ctx.beginPath();
    ctx.roundRect(bx, by, totalW, h, r);
    ctx.fill();
    ctx.shadowColor = 'transparent';

    ctx.strokeStyle = theme.colors?.border || 'rgba(255,255,255,0.16)';
    ctx.lineWidth = ch.borderWidth ?? 1.5;
    ctx.stroke();

    let cx = bx + padX;
    const cy = by + h / 2;

    if (tag) {
      const badgeColor = tagColor || theme.colors?.accent || '#FF4D3D';
      ctx.fillStyle = badgeColor;
      ctx.beginPath();
      ctx.roundRect(cx, by + 8, tagW, h - 16, Math.max(4, r - 4));
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = fontSpec(theme, { family: 'mono', size: 23, weight: 700 });
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, cx + tagW / 2, cy + 0.5);
      cx += tagW + gap;
    }

    if (label) {
      ctx.fillStyle = theme.colors?.ink || '#F3F4F6';
      ctx.font = fontSpec(theme, { family: 'sans', size: Math.max(24, theme.typeScale?.source ?? 24), weight: 600 });
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx, cy + 0.5);
      cx += lblW;
    }

    if (subTxt) {
      ctx.fillStyle = theme.colors?.inkMuted || '#9BA3AF';
      ctx.font = fontSpec(theme, { family: 'mono', size: 23, weight: 400 });
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(subTxt, cx + 4, cy + 0.5);
    }
  });
}

// 2. 真实文献/网页截图聚光聚焦 + 动态荧光笔划词高亮（世界坐标调用，原生随镜头推拉摇移！）
export function drawEvidenceSpotlight(ctx, theme, {
  img,
  rect,                     // { x, y, w, h } 截图在当前坐标系的位置（左上角）
  alpha = 1,
  radius = 12,
  borderColor = null,
  shadow = true,
  dimOutside = 0,           // 0..1 截图内部非高亮区压暗强度（配合 highlights 使用）
  highlights = [],          // [{ x, y, w, h, color, progress }] 相对截图的归一化坐标 (0..1)
  cover = false,            // false 完整保留原文不裁切；true 铺满裁切
} = {}) {
  if (!img || alpha <= 0.005 || !rect) return;
  const { x, y, w, h } = rect;
  const r = radius ?? (theme.chrome?.radius ?? 10);

  ctx.save();
  ctx.globalAlpha *= alpha;

  if (shadow) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = 42;
    ctx.shadowOffsetY = 18;
    ctx.fillStyle = '#0B0E14';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    ctx.shadowColor = 'transparent';
  }

  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.clip();

  if (cover) {
    const ir = img.width / img.height;
    const rr = w / h;
    let sx = 0, sy = 0, sw = img.width, sh = img.height;
    if (ir > rr) { sw = img.height * rr; sx = (img.width - sw) / 2; }
    else { sh = img.width / rr; sy = (img.height - sh) / 2; }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  } else {
    ctx.drawImage(img, x, y, w, h);
  }

  // 若启用局部聚焦压暗，仅挖亮高亮条区域，形成“文献聚焦弹窗/推镜阅读”感
  if (dimOutside > 0.01 && highlights.length) {
    ctx.save();
    ctx.fillStyle = `rgba(6, 9, 14, ${clamp01(dimOutside) * 0.62})`;
    ctx.fillRect(x, y, w, h);

    // 把高亮区域原样重绘回清晰态并叠加半透明荧光扫光
    for (const hl of highlights) {
      const hp = ease.reveal(clamp01(hl.progress ?? 1));
      if (hp <= 0.01) continue;
      const hx = x + hl.x * w;
      const hy = y + hl.y * h;
      const hw = hl.w * w * hp;
      const hh = hl.h * h;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(hx - 6, hy - 4, hw + 12, hh + 8, 6);
      ctx.clip();
      ctx.drawImage(img, x, y, w, h);
      ctx.fillStyle = hl.color || theme.colors?.highlight || '#FACC15';
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = 0.34 * hp;
      ctx.fillRect(hx - 6, hy - 4, hw + 12, hh + 8);
      ctx.restore();

      ctx.strokeStyle = hl.color || theme.colors?.highlight || '#FACC15';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(hx - 6, hy - 4, hw + 12, hh + 8, 6);
      ctx.stroke();
    }
    ctx.restore();
  } else if (highlights.length) {
    // 不压暗背景时，直接做荧光扫笔高亮
    for (const hl of highlights) {
      const hp = ease.reveal(clamp01(hl.progress ?? 1));
      if (hp <= 0.01) continue;
      const hx = x + hl.x * w;
      const hy = y + hl.y * h;
      const hw = hl.w * w * hp;
      const hh = hl.h * h;
      ctx.save();
      ctx.fillStyle = hl.color || theme.colors?.highlight || '#FACC15';
      ctx.globalAlpha *= 0.32 * hp;
      ctx.beginPath();
      ctx.roundRect(hx, hy, hw, hh, 4);
      ctx.fill();
      ctx.restore();
    }
  }

  ctx.restore();

  // 外框细描边
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = borderColor || theme.colors?.border || 'rgba(255,255,255,0.18)';
  ctx.lineWidth = theme.chrome?.borderWidth ?? 1.5;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.stroke();
  ctx.restore();
}

// 3. 人物/原声采访统一左下人名条（屏幕坐标，避开底部字幕带）
export function drawLowerThird(ctx, theme, {
  name = '',
  title = '',
  progress = 1,
  x = 56,
  y = 852,
  accentColor = null,
} = {}) {
  const p = ease.reveal(clamp01(progress));
  if (p <= 0.01 || !name) return;

  const r = theme.chrome?.radius ?? 10;
  const barCol = accentColor || theme.colors?.accent || '#FF4D3D';

  withScreenSpace(ctx, () => {
    ctx.globalAlpha = p;
    ctx.font = fontSpec(theme, { family: 'sans', size: 30, weight: 700 });
    const nameW = Math.ceil(ctx.measureText(name).width);
    ctx.font = fontSpec(theme, { family: 'sans', size: 24, weight: 500 });
    const titleW = title ? Math.ceil(ctx.measureText(title).width) : 0;

    const boxW = Math.max(nameW, titleW) + 56;
    const boxH = title ? 90 : 58;
    const slide = (1 - p) * -32;
    const bx = x + slide;

    ctx.fillStyle = theme.colors?.surface || 'rgba(18,22,29,0.9)';
    ctx.shadowColor = 'rgba(0,0,0,0.34)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 8;
    ctx.beginPath();
    ctx.roundRect(bx, y, boxW, boxH, r);
    ctx.fill();
    ctx.shadowColor = 'transparent';

    // 左侧统一视觉竖条
    ctx.fillStyle = barCol;
    ctx.beginPath();
    ctx.roundRect(bx, y, 7, boxH, [r, 0, 0, r]);
    ctx.fill();

    ctx.fillStyle = theme.colors?.ink || '#F3F4F6';
    ctx.font = fontSpec(theme, { family: 'sans', size: 30, weight: 700 });
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(name, bx + 24, y + 12);

    if (title) {
      ctx.fillStyle = theme.colors?.inkMuted || '#9BA3AF';
      ctx.font = fontSpec(theme, { family: 'sans', size: 24, weight: 500 });
      ctx.fillText(title, bx + 24, y + 52);
    }
  });
}

// 4. 关键数字/日期轻浮标（可在世界坐标或屏幕坐标叠加在 AIGC / 实证 / 代码之上）
export function drawStatBadge(ctx, theme, {
  value = '',
  label = '',
  accent = null,
  progress = 1,
  x = 0,
  y = 0,
  screenSpace = false,
} = {}) {
  const p = ease.reveal(clamp01(progress));
  if (p <= 0.01 || !value) return;

  const paint = () => {
    ctx.save();
    ctx.globalAlpha *= p;
    const scale = 0.88 + 0.12 * p;
    ctx.translate(x, y + (1 - p) * 14);
    ctx.scale(scale, scale);

    ctx.font = fontSpec(theme, { family: 'mono', size: 42, weight: 700 });
    const valW = Math.ceil(ctx.measureText(value).width);
    ctx.font = fontSpec(theme, { family: 'sans', size: 24, weight: 600 });
    const lblW = label ? Math.ceil(ctx.measureText(label).width) : 0;

    const w = Math.max(valW, lblW) + 48;
    const h = label ? 98 : 68;
    const r = theme.chrome?.radius ?? 10;

    ctx.fillStyle = theme.colors?.surface || 'rgba(18,22,29,0.9)';
    ctx.shadowColor = 'rgba(0,0,0,0.32)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 8;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, r);
    ctx.fill();
    ctx.shadowColor = 'transparent';

    ctx.strokeStyle = accent || theme.colors?.accent || '#FF4D3D';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = accent || theme.colors?.accent || '#FF4D3D';
    ctx.font = fontSpec(theme, { family: 'mono', size: 42, weight: 700 });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(value, 0, label ? -14 : 1);

    if (label) {
      ctx.fillStyle = theme.colors?.ink || '#F3F4F6';
      ctx.font = fontSpec(theme, { family: 'sans', size: 24, weight: 600 });
      ctx.fillText(label, 0, 27);
    }
    ctx.restore();
  };

  if (screenSpace) withScreenSpace(ctx, paint);
  else paint();
}

// 5. 柔和边缘暗角（将 AIGC / 实拍视频片段顺滑融合到统一色彩氛围中）
export function drawVignette(ctx, theme, { strength = null, W = 1920, H = 1080 } = {}) {
  const s = strength ?? (theme.chrome?.vignetteStrength ?? 0.35);
  if (s <= 0.005) return;
  withScreenSpace(ctx, () => {
    const grad = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.34, W / 2, H / 2, Math.hypot(W, H) * 0.56);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, `rgba(4,7,12,${clamp01(s)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  });
}
