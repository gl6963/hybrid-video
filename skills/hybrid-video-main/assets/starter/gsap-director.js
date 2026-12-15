// gsap-director.js — GSAP 3.15 确定性时间轴导演内核 + 作用域词级锚点查找
// 所有动画挂载于 paused Timeline，window.render(t) 每次调用 director.seek(t) 精确驱动 tl.time(t, true)。

import { gsap } from './vendor/gsap/index.js';
import { CustomEase } from './vendor/gsap/CustomEase.js';
import { CustomBounce } from './vendor/gsap/CustomBounce.js';
import { CustomWiggle } from './vendor/gsap/CustomWiggle.js';
import { MorphSVGPlugin } from './vendor/gsap/MorphSVGPlugin.js';
import { DrawSVGPlugin } from './vendor/gsap/DrawSVGPlugin.js';
import { MotionPathPlugin } from './vendor/gsap/MotionPathPlugin.js';
import { SplitText } from './vendor/gsap/SplitText.js';
import { LAG } from './motion-kit.js';

let registered = false;

export function ensureGsapRegistered() {
  if (registered) return;
  registered = true;
  gsap.registerPlugin(
    CustomEase,
    CustomBounce,
    CustomWiggle,
    MorphSVGPlugin,
    DrawSVGPlugin,
    MotionPathPlugin,
    SplitText
  );
  gsap.ticker.lagSmoothing(0);
  if (typeof gsap.ticker.sleep === 'function') gsap.ticker.sleep();

  // 基础通用职责曲线族
  CustomEase.create('tv.camera', 'M0,0 C0.30,0 0.25,1 1,1');
  CustomEase.create('tv.push', 'M0,0 C0.35,0.10 0.25,1 1,1');
  CustomEase.create('tv.reveal', 'M0,0 C0.16,1 0.30,1 1,1');
  CustomEase.create('tv.travel', 'M0,0 C0.22,0.72 0.22,1 1,1');
  CustomEase.create('tv.process', 'M0,0 C0.42,0 0.58,1 1,1');
  CustomEase.create('tv.leave', 'M0,0 C0.50,0 0.75,0.40 1,1');
  CustomEase.create('tv.fall', 'M0,0 C0.55,0 0.90,0.35 1,1');
  CustomEase.create('tv.burst', 'M0,0 C0.12,1.18 0.24,1.06 0.48,1 0.66,1 0.84,1 1,1');
  CustomEase.create('tv.anticipate', 'M0,0 C0.14,-0.16 0.26,-0.18 0.36,0.08 0.50,1.08 0.72,1 1,1');
  CustomBounce.create('tv.stamp', { strength: 0.32, squash: 2.2, squashID: 'tv.stamp-squash' });
  CustomWiggle.create('tv.impact', { wiggles: 5, type: 'easeOut' });
}

// 注册本片 theme.js 中定义的全局缓动曲线为 theme.<key>
export function registerThemeEasings(theme) {
  ensureGsapRegistered();
  const easings = theme?.easings;
  if (!easings || typeof easings !== 'object') return;
  for (const [k, pathStr] of Object.entries(easings)) {
    if (typeof pathStr === 'string' && pathStr.startsWith('M')) {
      CustomEase.create(`theme.${k}`, pathStr);
    }
  }
}

// 词级精确查找（支持 segIdx / after / before 作用域限定，彻底杜绝长段早匹配错位）
export function findWordTime(wordsData, keyword, {
  occurrence = 1,
  after = null,
  before = null,
  segIdx = null,
  fallback = 0,
} = {}) {
  const words = Array.isArray(wordsData) ? wordsData : (wordsData?.words || []);
  const segments = Array.isArray(wordsData) ? [] : (wordsData?.segments || []);
  const norm = (s) => String(s || '').replace(/[^\w\u4e00-\u9fff]+/g, '').toLowerCase();
  const target = norm(keyword);
  if (!target || !words.length) return fallback;

  let minT = after != null ? Number(after) : -Infinity;
  let maxT = before != null ? Number(before) : Infinity;

  if (segIdx != null && segments[segIdx]) {
    minT = Math.max(minT, Number(segments[segIdx].start) - 0.15);
    maxT = Math.min(maxT, Number(segments[segIdx].end) + 0.15);
  }

  // 第一轮：严格词首前缀匹配（确保返回值始终是 target 真实首字的 start，杜绝滑窗提前 1–1.5s 触发）
  let hit = 0;
  for (let i = 0; i < words.length; i++) {
    const wt = Number(words[i].start);
    if (wt < minT || wt > maxT) continue;
    const first = norm(words[i].word || words[i].text);
    if (!first) continue;
    if (!target.startsWith(first) && !first.startsWith(target)) continue;

    let acc = '';
    for (let j = i; j < Math.min(words.length, i + 12); j++) {
      if (Number(words[j].start) > maxT) break;
      acc += norm(words[j].word || words[j].text);
      if (acc.startsWith(target)) {
        hit++;
        if (hit === occurrence) return wt;
        i = j;
        break;
      }
      if (!target.startsWith(acc)) break;
    }
  }

  // 第二轮兜底：仅在单 token 内部包含子串时触发（如单 token "GPT63" 查 "63"），仍精准落在该 token 起点
  hit = 0;
  for (let i = 0; i < words.length; i++) {
    const wt = Number(words[i].start);
    if (wt < minT || wt > maxT) continue;
    if (norm(words[i].word || words[i].text).includes(target)) {
      hit++;
      if (hit === occurrence) return wt;
    }
  }
  return fallback;
}

export function createGsapDirector({
  duration = 10,
  wordsData = null,
  theme = null,
  initialState = {},
} = {}) {
  ensureGsapRegistered();
  if (theme) registerThemeEasings(theme);

  const state = structuredClone(initialState);
  const tl = gsap.timeline({ paused: true, smoothChildTiming: false });

  function atWord(keyword, { lead = 0.08, occurrence = 1, after = null, before = null, segIdx = null, fallback = 0 } = {}) {
    const wt = findWordTime(wordsData, keyword, { occurrence, after, before, segIdx, fallback });
    return Math.max(0, +(wt - lead).toFixed(3));
  }

  function burst(target, fromVars, toVars, atSec, { dur = 0.34, ease = 'tv.burst' } = {}) {
    tl.fromTo(target, { ...fromVars }, { ...toVars, duration: dur, ease, immediateRender: false }, atSec);
    return tl;
  }

  function anticipateStrike(target, {
    from,
    anticipation,
    to,
    atSec,
    antDur = 0.12,
    strikeDur = 0.28,
    ease = 'tv.burst',
    follower = null,
    followerVars = null,
    followerLag = LAG.near,
  }) {
    const tAnt = Math.max(0, atSec - antDur);
    tl.fromTo(target, { ...from }, { ...anticipation, duration: antDur, ease: 'power2.in', immediateRender: false }, tAnt);
    tl.to(target, { ...to, duration: strikeDur, ease, immediateRender: false }, atSec);
    if (follower && followerVars) {
      tl.to(follower, { ...followerVars, duration: 0.32, ease: 'tv.impact', immediateRender: false }, atSec + strikeDur * 0.55 + followerLag);
    }
    return tl;
  }

  function crowdWave(targets, fromVars, toVars, atSec, {
    dur = 0.32,
    amount = 0.45,
    from = 'start',
    grid = 'auto',
    ease = 'tv.burst',
  } = {}) {
    tl.fromTo(
      targets,
      { ...fromVars },
      { ...toVars, duration: dur, ease, stagger: { amount, from, grid }, immediateRender: false },
      atSec
    );
    return tl;
  }

  function drawStroke(svgPathTarget, atSec, { dur = 0.42, from = '0%', to = '100%', ease = 'tv.process' } = {}) {
    tl.fromTo(svgPathTarget, { drawSVG: from }, { drawSVG: to, duration: dur, ease, immediateRender: false }, atSec);
    return tl;
  }

  function morphPath(svgPathTarget, targetShape, atSec, { dur = 0.45, ease = 'tv.travel' } = {}) {
    tl.to(svgPathTarget, { morphSVG: targetShape, duration: dur, ease, immediateRender: false }, atSec);
    return tl;
  }

  function arcMove(target, pathPoints, atSec, { dur = 0.55, autoRotate = false, ease = 'tv.travel' } = {}) {
    tl.to(target, { motionPath: { path: pathPoints, curviness: 1.35, autoRotate }, duration: dur, ease, immediateRender: false }, atSec);
    return tl;
  }

  function seek(t) {
    const clamped = Math.max(0, Math.min(duration, Number(t) || 0));
    tl.time(clamped, true);
    return state;
  }

  return {
    gsap,
    tl,
    state,
    seek,
    atWord,
    burst,
    anticipateStrike,
    crowdWave,
    drawStroke,
    morphPath,
    arcMove,
    LAG,
  };
}

export {
  gsap,
  CustomEase,
  CustomBounce,
  CustomWiggle,
  MorphSVGPlugin,
  DrawSVGPlugin,
  MotionPathPlugin,
  SplitText,
};
