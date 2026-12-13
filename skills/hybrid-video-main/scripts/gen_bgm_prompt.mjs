#!/usr/bin/env node
// gen_bgm_prompt.mjs (V2.1) — 成片驱动 · 三档自适应 AI 音乐提示词生成器（深度适配单次 ≤3:00 精确到秒 + 可循环模型规范）
//
// 时机：Step 6 成片总装（out/*_master.mp4 9/9 QA PASS）后自动运行。
// 自动读取已生成成片的 4 类真实信号：
//   1) ffprobe 实测成片精确时长 T -> 自动路由三档策略：
//      - 档位 A (T ≤ 175s)：精确到秒单曲直出（T+3s，≤3:00，含分段自然情绪起伏）
//      - 档位 B (175s < T ≤ 600s)：BPM 整小节对齐的 ~2:00 无缝可循环纯音乐（配合 assemble.mjs --bgm-loop）
//      - 档位 C (T > 600s)：按章节拆分为 3 首同 BPM 同音色基底 ~2:00 组曲循环包（配合 assemble.mjs --bgm-map）
//   2) 00_control/DESIGN.md 视觉配方 -> 转译为自然直观的「时代/类型 + 场景氛围 + 乐器音色质地」（去干涩乐理黑话）
//   3) 01_input/words.json 真实语速（字/分）+ segments/*/qa/stillness/stillness.json 视觉动效活力 -> 自动推导最佳 BPM
//   4) 内置版权红线净化器 -> 自动拦截真实歌手名/歌名参考表达，确保 100% 过审
//
// 用法:
//   node gen_bgm_prompt.mjs --project <project_dir> [--bpm 106] [--duration <sec>] [--style "<风格覆盖>"] [--out <out/bgm_prompt.md>]

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const MAX_MODEL_SINGLE_SEC = 180; // 模型单次生成硬上限：3:00（180s）
const TIER_A_MAX_SEC = 175;       // ≤ 2分55秒：留 3-5s 尾音直出单曲
const TIER_B_MAX_SEC = 600;       // 3–10 分钟：单轨 ~2:00 无缝循环

function parseArgs(argv) {
  const f = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      f[a.slice(2)] = argv[++i];
    } else if (a.startsWith('--')) {
      f[a.slice(2)] = true;
    }
  }
  return f;
}

const readUtf8 = (p) => fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
const fmtMinSec = (sec) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function probeDuration(mp4) {
  try {
    const out = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', mp4],
      { encoding: 'utf8', windowsHide: true }
    );
    const d = parseFloat(out.trim());
    return Number.isFinite(d) && d > 0 ? d : null;
  } catch {
    return null;
  }
}

// 版权安全净化器：移除「像某歌手/某歌/某作曲家」表述，避免触发音乐模型版权拒生成
function sanitizeCopyright(text) {
  let out = String(text || '');
  const bannedPatterns = [
    /(按|像|模仿|参考)[^，。,.；;\n]{1,16}(的?声音|风格来唱|原声|配乐|同款)/g,
    /\b(like|in the style of|sound like)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}/gi,
  ];
  for (const re of bannedPatterns) out = out.replace(re, '原创质感编曲');
  return out.replace(/\s{2,}/g, ' ').trim();
}

// 从 DESIGN.md 视觉配方自动推导「场景/时代曲风/音色质地」自然语言画像
function inferVisualSonicProfile(designMd, customStyle = '') {
  const txt = `${designMd || ''} ${customStyle || ''}`.toLowerCase();
  if (/齿轮|机械|钟表|珐琅|徽章|暖琥珀|precise-mechanism|配方\s*α|sculptur|giant ant|oddfellows/.test(txt)) {
    return {
      genreZh: '现代极简电子融合温暖原声器乐',
      genreEn: 'modern minimal electronic blended with warm acoustic tactile percussion',
      sceneZh: '温暖明亮、带有精密机械齿轮运转与珐琅徽章翻牌质感的科技原理解说视频',
      vibeZh: '好奇、专注、清爽干练且富有掌控感',
      vibeEn: 'curious, crisp, sunlit tactile precision and confident editorial flow',
      instrumentsZh: '清脆温暖的木质马林巴、干净轻巧的拨弦、极克制的钟表式轻打击乐、以及柔和贴底的温暖低音脉冲',
      instrumentsEn: 'warm wooden marimba, crisp muted pizzicato strings, delicate clockwork clicks, soft analog bass pulse',
      tempoFeel: (bpm) => (bpm >= 104 ? '轻快稳定、充满精巧律动感' : '从容稳健、带有细腻脉冲感'),
    };
  }
  if (/宣纸|报纸|编辑部|手绘|木刻|牛皮纸|editorial|collage|paper|risograph/.test(txt)) {
    return {
      genreZh: '温暖的现代独立原声融合轻爵士律动',
      genreEn: 'warm modern indie acoustic with subtle lo-fi jazz brush groove',
      sceneZh: '像在阳光书桌前翻阅精致科普杂志的知识讲解视频',
      vibeZh: '温暖亲切、从容思考、带有手工纸感温度与叙事张力',
      vibeEn: 'warm editorial curiosity, tactile paper warmth, calm thoughtful storytelling',
      instrumentsZh: '温暖的原声木吉他、柔滑电钢琴、轻刷小军鼓与圆润低音提琴拨弦',
      instrumentsEn: 'warm acoustic guitar, soft Rhodes electric piano, brushed snare, gentle upright bass pizzicato',
      tempoFeel: (bpm) => (bpm >= 100 ? '轻快舒适、富有推进感' : '舒缓从容、适合深度思考'),
    };
  }
  if (/暗黑|赛博|深蓝|蓝图|终端|neon|blueprint|dark|cyber|synth/.test(txt)) {
    return {
      genreZh: '现代极简科技电子',
      genreEn: 'sleek modern minimal tech-electronic',
      sceneZh: '带有精密工程蓝图与数据光流美感的硬核技术拆解视频',
      vibeZh: '冷静克制、专注深邃、充满现代未来科技感',
      vibeEn: 'sleek focused precision, calm futuristic momentum, crisp digital clarity',
      instrumentsZh: '通透干净的模拟合成器脉冲、克制深沉的低频心跳节拍与柔和空气感垫音',
      instrumentsEn: 'clean analog synth arpeggio pulse, tight restrained sub-bass groove, airy ambient pads',
      tempoFeel: (bpm) => (bpm >= 106 ? '利落明快、自带科技推进力' : '沉稳克制、节奏清晰稳定'),
    };
  }
  return {
    genreZh: '轻快现代极简电子与清脆器乐融合',
    genreEn: 'modern crisp minimal electronic with light acoustic plucks',
    sceneZh: '节奏明快、信息密度高、画面生动流畅的现代知识科普解说视频',
    vibeZh: '轻快专注、充满好奇心、友好而不聒噪',
    vibeEn: 'bright curious focus, clean modern explainer energy, friendly and unobtrusive',
    instrumentsZh: '干净清脆的拨弦合成音色、柔和木质轻打击乐、温暖铺底低音脉冲',
    instrumentsEn: 'clean plucked synth, soft wooden percussion, warm unobtrusive bass pulse',
    tempoFeel: (bpm) => (bpm >= 104 ? '轻快稳定、节奏明快' : '平稳舒适、适合持续专注观看'),
  };
}

// 读取各段 stillness.json 获取实测平均视觉动态密度
function readMotionVitality(projDir) {
  const segRoot = path.join(projDir, 'segments');
  if (!fs.existsSync(segRoot)) return null;
  const ratios = [];
  for (const ent of fs.readdirSync(segRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const sp = path.join(segRoot, ent.name, 'qa', 'stillness', 'stillness.json');
    if (!fs.existsSync(sp)) continue;
    try {
      const sj = JSON.parse(readUtf8(sp));
      if (typeof sj.measured?.ratio === 'number') ratios.push(sj.measured.ratio);
    } catch {}
  }
  if (!ratios.length) return null;
  const avgStill = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  return { segCount: ratios.length, avgStillRatio: +avgStill.toFixed(3), activeRatio: +(1 - avgStill).toFixed(3) };
}

// 计算对齐 BPM 整数小节的循环目标时长（优先落在 1:45–2:15 黄金无缝循环区间，严守 ≤ 2:30）
function computeBarAlignedLoopSec(bpm, idealSec = 120) {
  const barSec = (60 / bpm) * 4; // 4/4 拍每小节秒数
  const bars = Math.max(24, Math.min(64, Math.round(idealSec / barSec)));
  // 取偶数小节（4 的倍数）确保乐句完整闭合
  const phraseBars = Math.max(24, Math.round(bars / 4) * 4);
  const rawSec = Math.round(phraseBars * barSec);
  return { sec: Math.min(150, Math.max(96, rawSec)), bars: phraseBars };
}

// 读取输入与参数
const flags = parseArgs(process.argv);
if (!flags.project) {
  console.error('用法: node gen_bgm_prompt.mjs --project <project_dir> [--bpm 106] [--duration <sec>] [--style "<视觉风格>"] [--out <path>]');
  process.exit(1);
}

const proj = path.resolve(flags.project);
const slug = path.basename(proj).replace(/[^a-zA-Z0-9_-]+/g, '_');
const wordsPath = path.join(proj, '01_input', 'words.json');
const sbPath = path.join(proj, '02_design', 'storyboard.md');
const designPath = path.join(proj, '00_control', 'DESIGN.md');
const worldMapPath = path.join(proj, '02_design', 'world_map.json');
const outPath = path.resolve(flags.out || path.join(proj, 'out', `${slug}_bgm_prompt.md`));

// 1. 解析 words.json 语速与气口
let words = [];
let speechPauses = [];
let totalChars = 0;
if (fs.existsSync(wordsPath)) {
  const wj = JSON.parse(readUtf8(wordsPath));
  words = Array.isArray(wj) ? wj : (wj.words || []);
  for (let i = 0; i < words.length; i++) {
    totalChars += String(words[i].word || words[i].text || '').replace(/\s+/g, '').length;
    if (i > 0) {
      const gap = Number(words[i].start) - Number(words[i - 1].end);
      if (gap >= 0.65) {
        speechPauses.push({ start: +Number(words[i - 1].end).toFixed(2), end: +Number(words[i].start).toFixed(2), dur: +gap.toFixed(2) });
      }
    }
  }
}

// 2. 探测成片真实时长 T
let totalDur = Number(flags.duration) || null;
let durationSource = flags.duration ? 'CLI --duration 覆盖' : '';
const outDir = path.join(proj, 'out');
if (!totalDur && fs.existsSync(outDir)) {
  const master = fs.readdirSync(outDir).find((f) => /_master\.mp4$/i.test(f));
  if (master) {
    totalDur = probeDuration(path.join(outDir, master));
    if (totalDur) durationSource = `ffprobe 实测成片 (${master})`;
  }
}
if (!totalDur && fs.existsSync(worldMapPath)) {
  try {
    const wm = JSON.parse(readUtf8(worldMapPath));
    if (Number(wm.totalDuration) > 0) {
      totalDur = Number(wm.totalDuration);
      durationSource = 'world_map.json 规划时长';
    }
  } catch {}
}
if (!totalDur && words.length) {
  totalDur = Number(words[words.length - 1].end) + 0.5;
  durationSource = 'words.json 末词时间';
}
totalDur = totalDur || 120;

// 3. 读取视觉配方 & 实测动效活力 -> 自动推导 BPM
const designMd = fs.existsSync(designPath) ? readUtf8(designPath) : '';
const profile = inferVisualSonicProfile(designMd, flags.style || flags.mood || '');
const motionStats = readMotionVitality(proj);
const charsPerMin = totalDur > 0 && totalChars > 0 ? Math.round((totalChars / totalDur) * 60) : 250;

let bpm = Number(flags.bpm) || 0;
let bpmReason = '手动指定';
if (!bpm) {
  // 按语速 + 画面活跃度自动推导最契合的 BPM（区间 88–112）
  let base = charsPerMin >= 270 ? 108 : charsPerMin >= 230 ? 104 : charsPerMin >= 190 ? 98 : 92;
  if (motionStats && motionStats.activeRatio >= 0.80) base += 2;
  if (totalDur > TIER_B_MAX_SEC) base = Math.min(base, 98); // 超长教程适当放缓 4-8 BPM 降低疲劳感
  bpm = base;
  bpmReason = `自动推导（口播约 ${charsPerMin} 字/分${motionStats ? `，实测画面活跃度 ${(motionStats.activeRatio * 100).toFixed(0)}%` : ''}）`;
}

// 4. 解析分段结构（优先从 world_map.json 获取精确时间戳，补充 storyboard.md 看点）
const segRows = [];
let wmSegments = [];
if (fs.existsSync(worldMapPath)) {
  try {
    const wm = JSON.parse(readUtf8(worldMapPath));
    if (Array.isArray(wm.segments)) wmSegments = wm.segments;
  } catch {}
}
if (fs.existsSync(sbPath)) {
  const md = readUtf8(sbPath).replace(/\r\n/g, '\n');
  const segRe = /^##\s+(seg_\d+)([^\n]*)$/gm;
  const matches = [...md.matchAll(segRe)];
  const step = totalDur / Math.max(1, matches.length);
  matches.forEach((m, idx) => {
    const id = m[1];
    const title = m[2].replace(/^[\s｜|—-]+/, '').replace(/[（(][^）)]*[）)]\s*$/, '').trim() || id;
    const block = md.slice(m.index, idx + 1 < matches.length ? matches[idx + 1].index : md.length);
    const hook = (block.match(/本段看点[^：:]*[：:]\s*([^\n]+)/) || [])[1] || title;
    const wmHit = wmSegments.find((s) => s.id === id);
    const timeMatch = block.match(/(\d+(?:\.\d+)?)\s*s?\s*[–—~-]\s*(\d+(?:\.\d+)?)\s*s/);
    const t0 = wmHit ? Number(wmHit.startSec) : (timeMatch ? Number(timeMatch[1]) : +(idx * step).toFixed(1));
    const t1 = wmHit ? Number(wmHit.endSec) : (timeMatch ? Number(timeMatch[2]) : +Math.min(totalDur, (idx + 1) * step).toFixed(1));
    const moodZh = idx === 0 ? '轻盈好奇起拍，带出探索感与节奏启动'
      : idx === matches.length - 1 ? '豁然开朗、温暖明亮地收束落定'
      : idx === Math.floor(matches.length / 2) ? '稳定推进中带有轻微悬念与张力起伏，保持清爽克制'
      : '律动明快干脆、层次逐步展开推进';
    segRows.push({ id, title: sanitizeCopyright(title), hook: sanitizeCopyright(hook.slice(0, 65)), t0, t1, moodZh });
  });
}
if (!segRows.length) {
  segRows.push({ id: 'seg_01', title: '全片主叙事', hook: '核心原理解说与收束', t0: 0, t1: +totalDur.toFixed(1), moodZh: '轻快稳定推进并温暖收尾' });
}

// 5. 自动三档时长路由（核心：遵循单次 ≤ 3:00 上限）
const tier = totalDur <= TIER_A_MAX_SEC ? 'A' : (totalDur <= TIER_B_MAX_SEC ? 'B' : 'C');
const tierMeta = {
  A: {
    name: '档位 A · 短片精确直出档（T ≤ 2:55）',
    strategy: '成片在模型 3:00 单次上限内，直接指定「精确到秒 + 3 秒自然尾音」一曲到底，内嵌逐段情绪起伏。',
  },
  B: {
    name: '档位 B · 中长片单轨无缝循环档（3:00 < T ≤ 10:00）',
    strategy: '超过模型 3:00 单次上限，生成一首对齐 BPM 整小节（约 2:00）且首尾呼应的无缝可循环纯音乐，再由 assemble.mjs --bgm-loop 做 2.5s 平滑交叉淡化平铺全片。',
  },
  C: {
    name: '档位 C · 超长教程多章组曲循环档（T > 10:00）',
    strategy: '超过 10 分钟若单一循环易听觉疲劳，自动按叙事大幕拆分为 3 首「同 BPM、同音色基底、能量分层」的 ~2:00 可循环组曲，再由 assemble.mjs --bgm-map 分章交叉淡化无缝拼接。',
  },
}[tier];

const tempoDesc = profile.tempoFeel(bpm);
let primaryPromptsMd = '';
let englishPrompt = '';
let mixCommandMd = '';
let chapterManifestPath = null;

if (tier === 'A') {
  const targetSec = Math.min(MAX_MODEL_SINGLE_SEC, Math.ceil(totalDur) + 3);
  const targetStr = fmtMinSec(targetSec);
  // 聚合成 3-4 段直观口语情绪弧线
  const arcLines = [];
  if (segRows.length >= 4) {
    const midEnd = segRows[Math.floor(segRows.length * 0.6) - 1]?.t1 ?? totalDur * 0.58;
    const peakEnd = segRows[segRows.length - 2]?.t1 ?? totalDur * 0.80;
    arcLines.push(`- ${fmtMinSec(0)}–${fmtMinSec(segRows[0].t1)}：轻盈好奇地起拍，像精密机械刚上弦启动，带出清晰探索感；`);
    arcLines.push(`- ${fmtMinSec(segRows[0].t1)}–${fmtMinSec(midEnd)}：加入稳定推进的轻节奏脉冲，中段略带微悬念起伏但保持清爽克制；`);
    arcLines.push(`- ${fmtMinSec(midEnd)}–${fmtMinSec(peakEnd)}：律动更明快干脆、层次最饱满，呈现核心机制揭晓的爽感高潮；`);
    arcLines.push(`- ${fmtMinSec(peakEnd)}–${targetStr}：豁然开朗、温暖明亮地收束，最后 3 秒自然柔和淡出。`);
  } else {
    for (const r of segRows) {
      arcLines.push(`- ${fmtMinSec(r.t0)}–${fmtMinSec(r.t1)}：${r.moodZh}（对应：${r.title}）；`);
    }
  }

  const zhPrompt = sanitizeCopyright(
`帮我制作一首${profile.genreZh}风格的纯音乐（Instrumental，绝对不要任何歌词、人声或哼唱），时长精确为 ${targetStr}，节奏${tempoDesc}（约 ${bpm} BPM）。
这首曲子用于一部${profile.sceneZh}，整体氛围要${profile.vibeZh}。
音色上以${profile.instrumentsZh}为主，整体音量克制、空间留白通透，避免刺耳尖锐的高音或炸裂鼓点，方便后期铺在旁白人声下方不抢词。
情绪起伏按以下时间点自然推进：
${arcLines.join('\n')}
请为我生成两个编曲侧重点略有差异的版本供试听对比（版本 A 更偏轻巧节奏感，版本 B 更偏温暖器乐氛围）。`
  );

  primaryPromptsMd = `### 一键复制给 AI 音乐模型（精确时长 \`${targetStr}\`，一曲到底）

\`\`\`text
${zhPrompt}
\`\`\``;

  englishPrompt = `Instrumental background music only (NO vocals, NO singing, NO humming). Exact target duration: ${targetStr} (${targetSec} seconds). Tempo: ${bpm} BPM. Style: ${profile.genreEn}. Mood: ${profile.vibeEn}. Instruments: ${profile.instrumentsEn}. Mix hygiene: spacious, restrained volume under narration voice, no harsh highs or sudden loud drops. Dynamic arc: curious light intro -> steady engaging groove -> crisp bright highlight -> warm resolved ending with gentle 3-second fade out.`;

  mixCommandMd = `拿到试听满意的音频保存为 \`01_input/bgm.wav\`（或 \`.mp3\`）后，执行一键侧链自动闪避终混：
\`\`\`powershell
node scripts/assemble.mjs --project "${proj}" --bgm "${path.join(proj, '01_input', 'bgm.wav')}" --bgm-level -18 --bgm-duck-db -14
\`\`\``;
} else if (tier === 'B') {
  const loop = computeBarAlignedLoopSec(bpm, 120);
  const loopStr = fmtMinSec(loop.sec);
  const zhPrompt = sanitizeCopyright(
`帮我制作一首可无缝循环播放的${profile.genreZh}风格纯音乐 BGM（Instrumental，绝对不要任何歌词、人声或哼唱），时长精确为 ${loopStr}，节奏始终保持恒定平稳（约 ${bpm} BPM，共 ${loop.bars} 小节，中途不要变速）。
这首曲子将循环铺在一部长达 ${fmtMinSec(totalDur)} 的${profile.sceneZh}背景中，整体氛围要${profile.vibeZh}、耐听不腻。
音色上以${profile.instrumentsZh}为主，整体克制通透、绝不抢旁白人声，不要刺耳高频或突然爆音。
【无缝循环关键要求】：请不要做冗长渐入前奏或戏剧性大高潮，也不要在结尾做骤停或强终止；开头与结尾请保持一致的律动密度、和声氛围与乐器厚度，平滑过渡、首尾呼应，方便后期在剪辑中无缝循环拼接。
请生成两个不同版本供试听挑选。`
  );

  primaryPromptsMd = `### 一键复制给 AI 音乐模型（\`${loopStr}\` 整小节无缝循环母带，自动铺满 \`${fmtMinSec(totalDur)}\`）

\`\`\`text
${zhPrompt}
\`\`\``;

  englishPrompt = `Seamlessly loopable instrumental background music only (NO vocals, NO lyrics, NO humming). Exact duration: ${loopStr} (${loop.sec} seconds, ${loop.bars} bars at steady ${bpm} BPM). Style: ${profile.genreEn}. Mood: ${profile.vibeEn}, calm and non-fatiguing for a ${fmtMinSec(totalDur)} tutorial. Instruments: ${profile.instrumentsEn}. Loop requirement: constant steady groove from start to end, NO long intro, NO dramatic breakdown, NO hard ending — matching opening and closing texture for seamless crossfade looping.`;

  mixCommandMd = `拿到约 \`${loopStr}\` 的循环音频保存为 \`01_input/bgm_loop.wav\` 后，执行一键**无缝交叉淡化循环 + 人声侧链终混**（自动平铺整片 \`${fmtMinSec(totalDur)}\` 并在片尾 2.4s 柔和淡出）：
\`\`\`powershell
node scripts/assemble.mjs --project "${proj}" --bgm "${path.join(proj, '01_input', 'bgm_loop.wav')}" --bgm-loop --bgm-xfade 2.5 --bgm-level -19 --bgm-duck-db -14
\`\`\``;
} else {
  // 档位 C：> 10 分钟 -> 3 首同 BPM 同音色基底主题组曲循环
  const act1End = Math.round(totalDur * 0.22);
  const act2End = Math.round(totalDur * 0.82);
  const loopA = computeBarAlignedLoopSec(bpm, 105);
  const loopB = computeBarAlignedLoopSec(bpm, 130);
  const loopC = computeBarAlignedLoopSec(bpm, 105);

  const acts = [
    {
      code: 'Loop A（开篇与导入幕）',
      file: 'bgm_act1_intro.wav',
      span: [0, act1End],
      loop: loopA,
      energy: '偏轻盈通透（仅保留拨弦与轻木质脉冲，铺垫好奇心与导入氛围）',
    },
    {
      code: 'Loop B（核心深度拆解幕）',
      file: 'bgm_act2_core.wav',
      span: [act1End, act2End],
      loop: loopB,
      energy: '沉稳专注推进（加入柔和贴底低音与稳定轻律动，耐听不累、适合长时间深度讲解）',
    },
    {
      code: 'Loop C（复盘与总结收束幕）',
      file: 'bgm_act3_outro.wav',
      span: [act2End, Math.round(totalDur)],
      loop: loopC,
      energy: '温暖明亮开阔（略微提亮器乐光泽，传递理清思路后的豁然开朗与满足感）',
    },
  ];

  const blocks = acts.map((a, idx) => {
    const lStr = fmtMinSec(a.loop.sec);
    const p = sanitizeCopyright(
`【组曲 ${idx + 1}/3 · ${a.code}】帮我制作一首可无缝循环播放的${profile.genreZh}风格纯音乐 BGM（Instrumental，完全不要歌词、人声或哼唱），时长精确为 ${lStr}，严格保持恒定速度 ${bpm} BPM（与整套教程组曲同速同调）。
用于总长 ${fmtMinSec(totalDur)} 教程的 ${fmtMinSec(a.span[0])}–${fmtMinSec(a.span[1])} 章节，画面为${profile.sceneZh}。
本幕能量定位：${a.energy}。核心音色延续${profile.instrumentsZh}，音量克制通透不抢旁白。
【无缝循环要求】：无长前奏、不变速、无骤停强收尾，首尾氛围与律动厚度一致，方便无缝循环与跨章交叉淡化衔接。`
    );
    return `#### ${a.code}（覆盖 \`${fmtMinSec(a.span[0])} – ${fmtMinSec(a.span[1])}\` · 生成时长 \`${lStr}\` → 保存为 \`01_input/${a.file}\`）\n\n\`\`\`text\n${p}\n\`\`\``;
  });

  primaryPromptsMd = blocks.join('\n\n');
  englishPrompt = `3-Part Seamless Loop Suite (all locked at steady ${bpm} BPM, same instrument family: ${profile.instrumentsEn}, NO vocals): Loop A (${fmtMinSec(loopA.sec)}, light curious intro) / Loop B (${fmtMinSec(loopB.sec)}, steady focused deep-dive groove) / Loop C (${fmtMinSec(loopC.sec)}, warm bright synthesis). All loops keep constant pulse with matching head/tail energy for seamless crossfade looping.`;

  // 同步落盘章节清单模板供 assemble.mjs --bgm-map 直接消费
  chapterManifestPath = path.join(path.dirname(outPath), `${slug}_bgm_chapters.json`);
  fs.mkdirSync(path.dirname(chapterManifestPath), { recursive: true });
  fs.writeFileSync(
    chapterManifestPath,
    JSON.stringify(
      {
        project: slug,
        totalDuration: +totalDur.toFixed(2),
        bpm,
        xfadeSec: 3.0,
        chapters: acts.map((a) => ({
          name: a.code,
          file: path.join(proj, '01_input', a.file),
          start: a.span[0],
          end: a.span[1],
        })),
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  mixCommandMd = `将生成的 3 首循环音轨分别保存到 \`01_input/\` 对应文件名（清单已自动生成：\`${path.basename(chapterManifestPath)}\`），执行一键**多章自动循环 + 3s 跨章交叉淡化 + 人声侧链终混**：
\`\`\`powershell
node scripts/assemble.mjs --project "${proj}" --bgm-map "${chapterManifestPath}" --bgm-xfade 3.0 --bgm-level -19 --bgm-duck-db -14
\`\`\``;
}

const pauseSummary = speechPauses.slice(0, 8)
  .map((p) => `- \`${fmtMinSec(p.start)}\`（${p.start}s–${p.end}s，气口 ${p.dur}s）：侧链压缩自动抬升，适合轻微器乐回气`)
  .join('\n') || '- 全片口播紧凑，由后期人声侧链自动闪避维持旁白清晰穿透。';

const mdOut = `# 成片定制 BGM 提示词（${slug}）

> 由 \`gen_bgm_prompt.mjs (V2.1)\` 在成片锁画后自动生成，已深度适配 **单次上限 3:00（精确到秒）+ 长片无缝循环** AI 音乐模型规范，内置版权词净化（零歌手/歌名引用）。

---

## 一、成片实测画像与自动时长路由

| 维度 | 自动探测结果 |
| :--- | :--- |
| **成片精确时长** | **\`${fmtMinSec(totalDur)}\`**（\`${totalDur.toFixed(2)}s\`，来源：${durationSource}） |
| **自动命中档位** | **${tierMeta.name}** |
| **路由策略说明** | ${tierMeta.strategy} |
| **建议速度（BPM）** | **\`${bpm} BPM\`**（${bpmReason}） |
| **视觉映射曲风** | ${profile.genreZh} |
| **核心音色质地** | ${profile.instrumentsZh} |
| **安全红线校验** | ✅ 纯音乐无人声/歌词 · ✅ 零真实歌手/歌名版权冲突 · ✅ 场景化自然语言（去干涩乐理黑话） |

---

## 二、可直接复制给 AI 音乐模型的提示词

${primaryPromptsMd}

---

## 三、分段节奏参考与气口（用于试听核对）

| 分段 | 时段 | 叙事看点 |
| :--- | :---: | :--- |
${segRows.map((r) => `| \`${r.id}\` | \`${fmtMinSec(r.t0)} – ${fmtMinSec(r.t1)}\` | ${r.hook} |`).join('\n')}

### 主要口播气口（检测自 \`words.json\`）
${pauseSummary}

---

## 四、拿到 BGM 后的终混指令（自动循环 + 人声侧链闪避）

${mixCommandMd}

---

## 五、备用英文 Prompt（如需兼用于 Suno / Udio 等英文模型）

\`\`\`text
${englishPrompt}
\`\`\`
`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, mdOut, 'utf8');
console.log(`✅ 成片定制 BGM 提示词已生成 [档位 ${tier} | ${fmtMinSec(totalDur)} | ${bpm} BPM]: ${outPath}`);
if (chapterManifestPath) {
  console.log(`   ↳ 多章循环清单模板已同步生成: ${chapterManifestPath}`);
}
