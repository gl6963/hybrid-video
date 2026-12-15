// stage-core.js — 风格中立五层同轴混合舞台控制器
// 支持：媒体/AIGC 确定性帧序列 + L1 Canvas + L2 Three.js 透明 WebGL + L3 SVG + L4 DOM + L5 词级字幕 HUD
// 零默认背景偏见（不强加纸纹/网格），所有基础配色与字阶自动继承本片 shared/theme.js。

import { seededRng } from './motion-kit.js';

// 从 words.json 直接动态切分单行字幕轨（保护小数如 2.74 不腰斩，原生兼容 clip_quote 原声双语字幕）
export function buildSubtitlesFromWords(wordsData, { maxChars = 20, pauseGap = 0.42 } = {}) {
  const words = Array.isArray(wordsData) ? wordsData : (wordsData?.words || []);
  const segments = Array.isArray(wordsData) ? [] : (wordsData?.segments || []);
  if (!words.length && !segments.length) return [];

  const norm = (s) => String(s || '').replace(/[^\w\u4e00-\u9fff]+/g, '').toLowerCase();
  const weightOf = (s) => {
    const cjk = (String(s).match(/[\u4e00-\u9fff]/g) || []).length;
    const asc = (String(s).match(/[A-Za-z0-9]+(?:\.[0-9]+)?/g) || []).reduce((acc, t) => acc + Math.max(1.5, t.length * 0.6), 0);
    return cjk + asc;
  };
  const isAtomicPair = (a, b) => {
    const prev = String(a || '').trim();
    const next = String(b || '').trim();
    if (!prev || !next) return false;
    if (/[0-9.%+-]$/.test(prev) && /^[0-9.%+-]/.test(next)) return true;
    if (/[0-9]$/.test(prev) && /^[%℃°万亿千百十倍元美刀kKmMbB]/.test(next)) return true;
    if (/[.·\-/]$/.test(prev) || /^[.·\-/]/.test(next)) return true;
    return false;
  };
  const joinTokens = (toks) => {
    let text = '';
    for (let i = 0; i < toks.length; i++) {
      const w = String(toks[i].word || '').trim();
      if (!w) continue;
      const prev = i > 0 ? String(toks[i - 1].word || '').trim() : '';
      const needSpace = prev && (
        (/[A-Za-z]$/.test(prev) && /^[A-Za-z0-9]/.test(w)) ||
        (/[0-9]$/.test(prev) && /^[A-Za-z]{2,}/.test(w))
      );
      text += (needSpace ? ' ' : '') + w;
    }
    return text.replace(/[，。！？；：、,!?;:]+$/g, '').trim();
  };

  // 从原句按各分片归一化字符数回切文本，保留小数点/连字符/货币符（如 GPT-6.3、$26.54）
  const sliceSourceByTokens = (sourceText, slices) => {
    const cleanSrc = String(sourceText || '').trim();
    if (!cleanSrc) return null;
    const totalTokNormLen = slices.reduce(
      (sum, sl) => sum + sl.reduce((a, t) => a + norm(t.word).length, 0),
      0
    );
    if (!totalTokNormLen || norm(cleanSrc).length !== totalTokNormLen) return null;

    const isNormChar = (ch) => /[\w\u4e00-\u9fff]/.test(ch);
    const outTexts = [];
    let pos = 0;
    for (let sIdx = 0; sIdx < slices.length; sIdx++) {
      const need = slices[sIdx].reduce((a, t) => a + norm(t.word).length, 0);
      while (pos < cleanSrc.length && /[，。！？；：、,!?;:\s]/.test(cleanSrc[pos])) pos++;
      const segStart = pos;
      let seen = 0;
      while (pos < cleanSrc.length && seen < need) {
        if (isNormChar(cleanSrc[pos])) seen++;
        pos++;
      }
      // 保留紧跟末字后的单位或闭合标点（如 %、”、《》右侧）
      while (pos < cleanSrc.length && /[%℃°”’」』）】)]/.test(cleanSrc[pos])) pos++;
      const piece = cleanSrc.slice(segStart, pos).replace(/[，。！？；：、,!?;:]+$/g, '').trim();
      outTexts.push(piece);
    }
    return outTexts.every(Boolean) ? outTexts : null;
  };

  const splitLongTokens = (toks, sourceText = '') => {
    const totalW = toks.reduce((a, t) => a + weightOf(t.word), 0);
    if (totalW <= maxChars || toks.length <= 2) {
      const text = sourceText ? sourceText.replace(/[，。！？；：、,!?;:]+$/g, '').trim() : joinTokens(toks);
      return [{ start: Number(toks[0].start), end: Math.max(Number(toks[0].start) + 0.25, Number(toks[toks.length - 1].end)), text }];
    }
    const numParts = Math.ceil(totalW / maxChars);
    const targetW = totalW / numParts;
    const BREAK_AFTER = new Set(['的', '了', '在', '把', '向', '和', '与', '到', '让', '被', '给', '就', '却', '但', '而', '从', '对', '用', '为']);
    const slices = [];
    let startIdx = 0;
    for (let p = 0; p < numParts - 1; p++) {
      let bestIdx = -1;
      let bestScore = -1e9;
      let acc = 0;
      const minLeft = Math.max(4, targetW * 0.55);
      const maxLeft = Math.min(maxChars, targetW * 1.25);
      for (let i = startIdx; i < toks.length - 2; i++) {
        acc += weightOf(toks[i].word);
        if (acc < minLeft) continue;
        if (acc > maxLeft) break;
        const gap = Math.max(0, Number(toks[i + 1].start) - Number(toks[i].end));
        const distPenalty = Math.abs(acc - targetW) * 0.35;
        const wordBonus = BREAK_AFTER.has(String(toks[i].word).slice(-1)) ? 1.8 : 0;
        const asciiBoundary = (/[A-Za-z0-9]$/.test(toks[i].word) !== /^[A-Za-z0-9]/.test(toks[i + 1].word)) ? 1.2 : 0;
        const atomicPenalty = isAtomicPair(toks[i].word, toks[i + 1].word) ? -100 : 0;
        const score = gap * 12 + wordBonus + asciiBoundary + atomicPenalty - distPenalty;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i + 1;
        }
      }
      if (bestIdx <= startIdx) {
        acc = 0;
        bestIdx = startIdx + 1;
        while (bestIdx < toks.length - 2 && acc + weightOf(toks[bestIdx].word) <= targetW) {
          acc += weightOf(toks[bestIdx].word);
          bestIdx++;
        }
        while (bestIdx < toks.length - 1 && isAtomicPair(toks[bestIdx - 1].word, toks[bestIdx].word)) {
          bestIdx++;
        }
      }
      slices.push(toks.slice(startIdx, bestIdx));
      startIdx = bestIdx;
    }
    const tail = toks.slice(startIdx);
    if (tail.length) slices.push(tail);

    const preserved = sliceSourceByTokens(sourceText, slices);
    return slices.map((slice, idx) => ({
      start: Number(slice[0].start),
      end: Math.max(Number(slice[0].start) + 0.25, Number(slice[slice.length - 1].end)),
      text: preserved ? preserved[idx] : joinTokens(slice),
    }));
  };

  const cues = [];
  if (segments.length > 0) {
    let pos = 0;
    const n = words.length;
    for (const seg of segments) {
      if (seg && seg.kind === 'clip_quote') {
        const zh = String(seg.text || '').replace(/[，。！？；：、,!?;:]+$/g, '').trim();
        const en = String(seg.text_en || '').trim();
        if (zh || en) {
          cues.push({
            start: Number(seg.start),
            end: Math.max(Number(seg.start) + 0.25, Number(seg.end)),
            text: zh || en,
            textEn: zh && en ? en : '',
            kind: 'clip_quote',
            speaker: String(seg.speaker || ''),
          });
        }
        continue;
      }
      const rawClauses = String(seg.text || '')
        .split(/(?:[，。！？；：、!?;]+|(?<!\d),(?!\d))/)
        .map((c) => c.trim())
        .filter(Boolean);
      const mapped = [];
      for (const cl of rawClauses) {
        const target = norm(cl);
        if (!target) continue;
        const slice = [];
        let consumed = '';
        while (pos < n && consumed.length < target.length) {
          slice.push(words[pos]);
          consumed += norm(words[pos].word);
          pos++;
        }
        if (slice.length) mapped.push({ text: cl, toks: slice, weight: weightOf(cl) });
      }
      const merged = [];
      for (const item of mapped) {
        const prev = merged[merged.length - 1];
        const gap = prev ? Number(item.toks[0].start) - Number(prev.toks[prev.toks.length - 1].end) : 999;
        if (prev && prev.weight + item.weight + 1 <= maxChars && gap < pauseGap) {
          prev.text = `${prev.text} ${item.text}`;
          prev.toks = prev.toks.concat(item.toks);
          prev.weight += item.weight + 1;
        } else {
          merged.push({ ...item });
        }
      }
      for (const m of merged) {
        if (m.weight <= maxChars) {
          cues.push({
            start: Number(m.toks[0].start),
            end: Math.max(Number(m.toks[0].start) + 0.25, Number(m.toks[m.toks.length - 1].end)),
            text: m.text.replace(/[，。！？；：、,.!?;:]+$/g, '').trim(),
          });
        } else {
          cues.push(...splitLongTokens(m.toks, m.text));
        }
      }
    }
  } else {
    let group = [];
    for (const w of words) {
      const gap = group.length ? Number(w.start) - Number(group[group.length - 1].end) : 0;
      if (group.length && gap >= pauseGap) {
        cues.push(...splitLongTokens(group));
        group = [];
      }
      group.push(w);
    }
    if (group.length) cues.push(...splitLongTokens(group));
  }

  for (let i = 0; i < cues.length - 1; i++) {
    if (cues[i].end > cues[i + 1].start) {
      cues[i].end = Math.max(cues[i].start + 0.1, cues[i + 1].start - 0.02);
    }
  }
  return cues;
}

export async function loadSubtitlesFromWordsUrl(url = './words.json', opts = {}) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
  const data = await res.json();
  return buildSubtitlesFromWords(data, opts);
}

// 将本片 theme.js 同步为 CSS 自定义变量，让 DOM/SVG/字幕 HUD 与 Canvas 自动同源统一
export function applyThemeToStage(stageEl, theme) {
  if (!stageEl || !theme) return;
  const s = stageEl.style;
  const c = theme.colors || {};
  const f = theme.fonts || {};
  const ts = theme.typeScale || {};
  const ch = theme.chrome || {};
  if (c.bg) s.setProperty('--hv-bg', c.bg);
  if (c.ink) s.setProperty('--hv-ink', c.ink);
  if (c.accent) s.setProperty('--hv-accent', c.accent);
  if (c.accent2) s.setProperty('--hv-accent2', c.accent2);
  if (f.display) s.setProperty('--hv-font-display', f.display);
  if (f.sans) s.setProperty('--hv-font-sans', f.sans);
  if (f.mono) s.setProperty('--hv-font-mono', f.mono);
  if (ts.subtitle) s.setProperty('--fs-sub', `${ts.subtitle}px`);
  if (ch.subtitleBg) s.setProperty('--hv-sub-bg', ch.subtitleBg);
  if (ch.subtitleFg) s.setProperty('--hv-sub-fg', ch.subtitleFg);
  if (ch.subtitleBorder) s.setProperty('--hv-sub-border', ch.subtitleBorder);
  if (ch.radius != null) s.setProperty('--hv-radius', `${ch.radius}px`);
}

export function createStage({
  stageEl,
  W = 1920,
  H = 1080,
  theme = null,
  palette = {},
  THREE = null,
  seed = 42,
  showGrid = false, // 风格中立：默认不强加网格底纹
} = {}) {
  const tc = theme?.colors || {};
  const P = {
    bg: tc.bg || '#0E1116',
    ink: tc.ink || '#F3F4F6',
    muted: tc.inkMuted || '#9BA3AF',
    accent: tc.accent || '#FF4D3D',
    accent2: tc.accent2 || '#38BDF8',
    gridColor: 'rgba(128,136,152,0.08)',
    ...palette,
  };

  applyThemeToStage(stageEl, theme);

  const fit = () => {
    const q = new URLSearchParams(location.search);
    const vw = +(q.get('w') || window.innerWidth || W);
    const vh = +(q.get('h') || window.innerHeight || H);
    stageEl.style.width = `${W}px`;
    stageEl.style.height = `${H}px`;
    stageEl.style.transformOrigin = 'top left';
    stageEl.style.transform = `scale(${Math.min(vw / W, vh / H)})`;
  };
  fit();
  window.addEventListener('resize', fit);

  const l1Canvas = stageEl.querySelector('#l1-canvas');
  l1Canvas.width = W;
  l1Canvas.height = H;
  const ctx = l1Canvas.getContext('2d');

  // 确定性图片预载（高清实证截图 / 静态 AIGC 图）
  const images = new Map();
  async function preloadImages(urlMap = {}) {
    const entries = Object.entries(urlMap);
    await Promise.all(entries.map(([key, url]) => new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'sync';
      img.onload = () => { images.set(key, img); resolve(img); };
      img.onerror = () => reject(new Error(`Image load failed [${key}]: ${url}`));
      img.src = url;
    })));
    return images;
  }

  // 确定性视频帧序列仓库（统一承载 实证原声视频切片 与 AIGC 动态视频片段）
  const mediaClips = new Map();
  async function preloadMediaClips(clipList = []) {
    for (const item of clipList) {
      const metaRes = await fetch(item.metaUrl);
      if (!metaRes.ok) throw new Error(`Clip meta load failed: ${item.metaUrl}`);
      const meta = await metaRes.json();
      const baseDir = item.metaUrl.replace(/\/[^/]+$/, '');
      const imgs = [];
      for (const rel of meta.frames || []) {
        const img = new Image();
        img.decoding = 'sync';
        img.src = `${baseDir}/${rel}`;
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error(`Clip frame failed: ${img.src}`));
        });
        imgs.push(img);
      }
      mediaClips.set(item.id || meta.id, { meta, imgs });
    }
    return mediaClips;
  }

  function drawMediaClip(clipId, localT, rect, {
    blurPx = 0,
    radius = 0,
    alpha = 1,
    loop = false,
    cover = true,
    tint = null,       // 可选统一色温轻罩色（让异源实拍/AIGC融入全局配色）
    tintAlpha = 0.14,
  } = {}) {
    const clip = mediaClips.get(clipId);
    if (!clip || !clip.imgs.length || alpha <= 0.005) return false;
    const fps = clip.meta.fps || 30;
    const total = clip.imgs.length;
    let idx = Math.floor(Math.max(0, localT) * fps);
    idx = loop ? (idx % total) : Math.min(total - 1, idx);
    const img = clip.imgs[idx];

    ctx.save();
    ctx.globalAlpha *= alpha;
    if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;
    if (radius > 0) {
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
      ctx.clip();
    }
    if (cover) {
      const ir = img.width / img.height;
      const rr = rect.w / rect.h;
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (ir > rr) { sw = img.height * rr; sx = (img.width - sw) / 2; }
      else { sh = img.width / rr; sy = (img.height - sh) / 2; }
      ctx.drawImage(img, sx, sy, sw, sh, rect.x, rect.y, rect.w, rect.h);
    } else {
      ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h);
    }
    if (tint && tintAlpha > 0.005) {
      ctx.filter = 'none';
      ctx.globalAlpha *= tintAlpha;
      ctx.fillStyle = tint;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
    ctx.restore();
    return true;
  }

  // L2: Three.js 透明正交同轴层（按需传入 THREE）
  const l2Canvas = stageEl.querySelector('#l2-webgl');
  let three = null;
  if (THREE && l2Canvas) {
    l2Canvas.width = W;
    l2Canvas.height = H;
    const renderer = new THREE.WebGLRenderer({ canvas: l2Canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(W, H, false);
    renderer.setPixelRatio(1);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -2000, 2000);
    camera.position.set(0, 0, 800);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    keyLight.position.set(320, 480, 700);
    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.8);
    rimLight.position.set(-450, -240, 420);
    const ambLight = new THREE.AmbientLight(0xffffff, 0.72);
    scene.add(keyLight, rimLight, ambLight);
    three = { THREE, renderer, scene, camera };
  }

  const svgWorld = stageEl.querySelector('#svg-world');
  const domWorld = stageEl.querySelector('#dom-world');
  const subEl = stageEl.querySelector('#hud-subtitle');

  let currentCam = { x: 0, y: 0, zoom: 1, rot: 0, shakeX: 0, shakeY: 0 };

  function worldToScreen(cam, wx, wy) {
    const dx = (wx - cam.x) * cam.zoom;
    const dy = (wy - cam.y) * cam.zoom;
    const c = Math.cos(cam.rot || 0), s = Math.sin(cam.rot || 0);
    return {
      x: W / 2 + dx * c - dy * s + (cam.shakeX || 0),
      y: H / 2 + dx * s + dy * c + (cam.shakeY || 0),
    };
  }

  function beginFrame(t, cam = {}, { bgColor = null } = {}) {
    currentCam = {
      x: cam.x ?? 0,
      y: cam.y ?? 0,
      zoom: cam.zoom ?? 1,
      rot: cam.rot ?? 0,
      shakeX: cam.shakeX ?? 0,
      shakeY: cam.shakeY ?? 0,
    };

    const cx = W / 2 + currentCam.shakeX;
    const cy = H / 2 + currentCam.shakeY;
    const rotDeg = (currentCam.rot * 180) / Math.PI;

    ctx.save();
    ctx.fillStyle = bgColor || P.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.translate(cx, cy);
    ctx.rotate(currentCam.rot);
    ctx.scale(currentCam.zoom, currentCam.zoom);
    ctx.translate(-currentCam.x, -currentCam.y);

    if (showGrid) {
      const hw = (W / 2) / currentCam.zoom + 240;
      const hh = (H / 2) / currentCam.zoom + 240;
      const x0 = Math.floor((currentCam.x - hw) / 120) * 120;
      const x1 = Math.ceil((currentCam.x + hw) / 120) * 120;
      const y0 = Math.floor((currentCam.y - hh) / 120) * 120;
      const y1 = Math.ceil((currentCam.y + hh) / 120) * 120;
      ctx.strokeStyle = P.gridColor;
      ctx.lineWidth = 1 / currentCam.zoom;
      ctx.beginPath();
      for (let x = x0; x <= x1; x += 120) { ctx.moveTo(x, y0); ctx.lineTo(x, y1); }
      for (let y = y0; y <= y1; y += 120) { ctx.moveTo(x0, y); ctx.lineTo(x1, y); }
      ctx.stroke();
    }

    if (svgWorld) {
      svgWorld.setAttribute(
        'transform',
        `translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) rotate(${rotDeg.toFixed(3)}) scale(${currentCam.zoom.toFixed(4)}) translate(${(-currentCam.x).toFixed(2)}, ${(-currentCam.y).toFixed(2)})`
      );
    }

    if (domWorld) {
      domWorld.style.transformOrigin = '0 0';
      domWorld.style.transform =
        `translate(${cx.toFixed(2)}px, ${cy.toFixed(2)}px) rotate(${rotDeg.toFixed(3)}deg) scale(${currentCam.zoom.toFixed(4)}) translate(${(-currentCam.x).toFixed(2)}px, ${(-currentCam.y).toFixed(2)}px)`;
    }

    if (three) {
      const { camera } = three;
      camera.left = (-W / 2) / currentCam.zoom;
      camera.right = (W / 2) / currentCam.zoom;
      camera.top = (H / 2) / currentCam.zoom;
      camera.bottom = (-H / 2) / currentCam.zoom;
      camera.position.set(currentCam.x - currentCam.shakeX / currentCam.zoom, -currentCam.y + currentCam.shakeY / currentCam.zoom, 800);
      camera.rotation.set(0, 0, -currentCam.rot);
      camera.updateProjectionMatrix();
    }
  }

  function endFrame({ renderThree = true } = {}) {
    ctx.restore();
    if (three && renderThree) {
      three.renderer.render(three.scene, three.camera);
    }
  }

  function setSubtitle(cues, t) {
    if (!subEl) return;
    const cue = cues.find((c) => t >= c.start && t < c.end);
    if (!cue) {
      subEl.style.display = 'none';
      return;
    }
    subEl.style.display = 'inline-flex';
    subEl.dataset.kind = cue.kind || 'narration';
    const txtEl = subEl.querySelector('.sub-txt');
    if (txtEl) txtEl.textContent = cue.text;
    let enEl = subEl.querySelector('.sub-en');
    if (cue.textEn) {
      if (!enEl) {
        enEl = document.createElement('span');
        enEl.className = 'sub-en';
        enEl.style.cssText = 'display:block;font-size:0.62em;line-height:1.25;opacity:0.86;font-weight:500;margin-top:2px;letter-spacing:0.01em;';
        subEl.appendChild(enEl);
      }
      subEl.style.flexDirection = 'column';
      subEl.style.alignItems = 'center';
      enEl.textContent = cue.textEn;
      enEl.style.display = 'block';
    } else if (enEl) {
      enEl.style.display = 'none';
    }
  }

  const rng = seededRng(seed);

  return {
    W, H, P, ctx, three, rng, images, mediaClips,
    beginFrame, endFrame,
    preloadImages,
    preloadMediaClips, drawMediaClip,
    preloadAigcClips: preloadMediaClips,
    drawAigcClip: drawMediaClip,
    setSubtitle, worldToScreen,
  };
}

// 兼容别名
export const createHybridStage = createStage;
