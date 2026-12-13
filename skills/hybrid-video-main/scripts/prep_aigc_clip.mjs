#!/usr/bin/env node
// prep_aigc_clip.mjs (V2.0) — POOL_3_AIGC 确定性帧序列预处理 & 统一画风 Prompt 拼装器
//
// 作用：
//   1. 将 3–5 秒 AI 生成视频 (.mp4) 或高精插画 (.png/.jpg/.webp) 规范化为确定性帧序列：
//      <out>/frames/%04d.jpg + <out>/meta.json
//      供 hybrid-stage.js 的 preloadAigcClips / drawAigcClip 按 t 精确取帧，100% 通过 --determinism 校验！
//   2. --build-prompt 模式：自动提取当期 DESIGN.md 的基底色板与材质关键词，输出风格统一的生图/生视频 Prompt。
//
// 用法:
//   node prep_aigc_clip.mjs --in <clip.mp4|image.png> --out <project>/01_input/aigc/<clip_id> [--fps 60] [--size 1920x1080] [--id hook_01]
//   node prep_aigc_clip.mjs --build-prompt --design <project>/00_control/DESIGN.md --subject "<镜头隐喻主体描述>"

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

function parseArgs(argv) {
  const f = { fps: 30, size: '1920x1080', quality: 3 };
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

function buildStylePrompt(designPath, subject) {
  let paletteHint = 'clean editorial palette, balanced lighting, no cluttered text';
  if (designPath && fs.existsSync(designPath)) {
    const raw = fs.readFileSync(designPath, 'utf8');
    const hexes = [...new Set([...raw.matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0]))].slice(0, 5);
    const matMatch = raw.match(/(?:材质|基底|纹理|风格定位)[：:]\s*([^\n]+)/);
    const parts = [];
    if (matMatch) parts.push(matMatch[1].trim());
    if (hexes.length) parts.push(`color palette anchored on ${hexes.join(', ')}`);
    if (parts.length) paletteHint = parts.join('; ');
  }
  console.log('=== POOL_3_AIGC 统一画风提示词（仅供隐喻/钩子/氛围，严禁冒充真实实证） ===\n');
  console.log(`[Subject]\n${subject || '（请填写具象生活隐喻或开场奇观主体）'}\n`);
  console.log(`[Style Lock from DESIGN.md]\n${paletteHint}, tactile physical materiality, shallow depth of field, clean composition with clear negative space for motion-graphics overlays, zero gibberish text, zero watermark, 16:9.\n`);
}

const flags = parseArgs(process.argv);

if (flags['build-prompt']) {
  buildStylePrompt(flags.design ? path.resolve(flags.design) : null, flags.subject || '');
  process.exit(0);
}

if (!flags.in || !flags.out) {
  console.error('用法:\n  node prep_aigc_clip.mjs --in <clip.mp4|img.png> --out <out_dir> [--fps 30|60] [--size 1920x1080] [--id clip_id]\n  node prep_aigc_clip.mjs --build-prompt --design <DESIGN.md> --subject "<主体>"');
  process.exit(1);
}

const inPath = path.resolve(flags.in);
if (!fs.existsSync(inPath)) {
  console.error(`❌ 输入文件不存在: ${inPath}`);
  process.exit(1);
}
const outDir = path.resolve(flags.out);
const framesDir = path.join(outDir, 'frames');
fs.mkdirSync(framesDir, { recursive: true });

// 清理旧帧
for (const old of fs.readdirSync(framesDir)) {
  if (/^\d+\.jpg$/i.test(old)) fs.rmSync(path.join(framesDir, old), { force: true });
}

const [W, H] = String(flags.size).split('x').map(Number);
const fps = Math.max(1, Number(flags.fps) || 30);
const ext = path.extname(inPath).toLowerCase();
const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
const clipId = flags.id || path.basename(outDir);

const vfScale = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
const ffArgs = isImage
  ? ['-nostdin', '-hide_banner', '-y', '-i', inPath, '-vf', vfScale, '-q:v', String(flags.quality), '-frames:v', '1', path.join(framesDir, '0001.jpg')]
  : ['-nostdin', '-hide_banner', '-y', '-i', inPath, '-vf', `fps=${fps},${vfScale}`, '-q:v', String(flags.quality), path.join(framesDir, '%04d.jpg')];

const r = spawnSync('ffmpeg', ffArgs, { encoding: 'utf8', windowsHide: true });
if (r.status !== 0) {
  console.error(`❌ FFmpeg 帧序列预处理失败:\n${(r.stderr || '').slice(-600)}`);
  process.exit(1);
}

const frameFiles = fs.readdirSync(framesDir)
  .filter((f) => /^\d+\.jpg$/i.test(f))
  .sort()
  .map((f) => `frames/${f}`);

if (!frameFiles.length) {
  console.error('❌ 未输出任何帧文件');
  process.exit(1);
}

const sourceHash = crypto.createHash('sha256').update(fs.readFileSync(inPath)).digest('hex').slice(0, 16);
const meta = {
  schemaVersion: 2,
  pool: 'POOL_3_AIGC',
  id: clipId,
  kind: isImage ? 'still' : 'video-sequence',
  sourceFile: inPath,
  sourceHash,
  width: W,
  height: H,
  fps: isImage ? 1 : fps,
  frameCount: frameFiles.length,
  durationSec: isImage ? 0 : +(frameFiles.length / fps).toFixed(3),
  frames: frameFiles,
  policy: '仅限开场钩子、具象隐喻与氛围奇观；严禁冒充 POOL_2_EMPIRICAL 真实一手实证。',
  generatedAt: new Date().toISOString(),
};

const metaPath = path.join(outDir, 'meta.json');
fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
console.log(`✅ [POOL_3_AIGC] 确定性帧序列就绪: ${clipId} | ${frameFiles.length} frames @ ${meta.fps}fps (${meta.durationSec}s) -> ${metaPath}`);
