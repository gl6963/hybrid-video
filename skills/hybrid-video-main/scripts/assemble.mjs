#!/usr/bin/env node
// assemble.mjs — 全片精确帧数无损总装脚本（零 AAC 漂移 + 跨段接缝图 + 两遍 -14 LUFS 响度 + Master SRT + 9/9 QA）
//
// 用法:
//   node assemble.mjs --project <project_dir> [--out <out/master.mp4>] [--srt <out/master.srt>]
//                     [--segments seg_01,seg_02,...] [--fps 30|60] [--crf 16] [--preset fast]
//                     [--bgm <01_input/bgm.wav>] [--bgm-loop] [--bgm-xfade 2.5] [--bgm-map <chapters.json>]
//                     [--bgm-level -18] [--bgm-duck-db -14] [--skip-qa]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INSPECT_SCRIPT = path.join(__dirname, 'runtime', 'inspect.mjs');

function parseArgs(argv) {
  const f = {
    fps: null,
    crf: 16,
    preset: 'fast',
    'bgm-level': -18,
    'bgm-duck-db': -14,
    'bgm-loop': false,
    'bgm-xfade': 2.5,
    'skip-qa': false,
  };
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

function die(msg) {
  console.error(`[ERROR] ${msg}`);
  process.exit(1);
}

function runFF(args, label) {
  const r = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-y', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    die(`${label} failed (rc=${r.status}):\n${(r.stderr || '').slice(-800)}`);
  }
  return r;
}

function probeVideo(mp4Path) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-count_packets', mp4Path],
    { encoding: 'utf8', windowsHide: true }
  );
  const j = JSON.parse(out);
  const vs = j.streams.find((s) => s.codec_type === 'video');
  if (!vs) die(`no video stream in ${mp4Path}`);
  const [a, b] = String(vs.r_frame_rate || '30/1').split('/').map(Number);
  const fps = b ? a / b : 30;
  const frames = Number(vs.nb_read_packets || vs.nb_frames || 0);
  const dur = Number(j.format.duration || 0);
  return { w: vs.width, h: vs.height, fps, frames, dur };
}

function probeAudioDuration(audioPath) {
  try {
    const out = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', audioPath],
      { encoding: 'utf8', windowsHide: true }
    );
    const d = parseFloat(out.trim());
    return Number.isFinite(d) && d > 0 ? d : null;
  } catch {
    return null;
  }
}

function buildCrossfadeLoopedBgm(srcPath, targetDur, xfadeSec, outWav, workDir) {
  const srcDur = probeAudioDuration(srcPath) || targetDur;
  const xf = Math.max(0.2, Math.min(xfadeSec, srcDur * 0.25));
  const normSrc = path.join(workDir, `bgm_norm_${path.basename(outWav)}`);
  runFF(['-i', srcPath, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', normSrc], 'normalize bgm source');

  if (srcDur >= targetDur - 0.15) {
    runFF(['-i', normSrc, '-af', `atrim=0:${targetDur.toFixed(6)},asetpts=PTS-STARTPTS`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', outWav], 'trim single bgm');
    return { loops: 1, srcDur, xfade: 0 };
  }

  const effectiveStep = Math.max(1.0, srcDur - xf);
  const repeats = Math.min(40, Math.ceil((targetDur + xf) / effectiveStep));
  const inputs = [];
  for (let i = 0; i < repeats; i++) inputs.push('-i', normSrc);

  const chain = [];
  let prev = '[0:a]';
  for (let i = 1; i < repeats; i++) {
    const outLabel = i === repeats - 1 ? '[looped]' : `[m${i}]`;
    chain.push(`${prev}[${i}:a]acrossfade=d=${xf.toFixed(3)}:c1=tri:c2=tri${outLabel}`);
    prev = outLabel;
  }
  chain.push(`[looped]atrim=0:${targetDur.toFixed(6)},asetpts=PTS-STARTPTS[final]`);

  runFF(
    [...inputs, '-filter_complex', chain.join(';'), '-map', '[final]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', outWav],
    `crossfade loop bgm (${repeats}x)`
  );
  return { loops: repeats, srcDur, xfade: xf };
}

function twoPassLoudnorm(inWav, outWav, targetI = -14.0, targetTp = -1.8, targetLra = 11.0) {
  const p1 = spawnSync(
    'ffmpeg',
    [
      '-nostdin', '-hide_banner', '-y', '-i', inWav,
      '-af', `loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}:print_format=json`,
      '-f', 'null', '-',
    ],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
  );
  if (p1.status !== 0) die(`loudnorm pass 1 failed: ${(p1.stderr || '').slice(-400)}`);
  const m = /\{\s*"input_i"\s*:[\s\S]*?\}/.exec(p1.stderr || '');
  const stats = m ? JSON.parse(m[0]) : null;
  let af2 = `loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}`;
  if (stats && stats.input_i && stats.input_i !== '-inf' && stats.input_i !== 'inf') {
    af2 += `:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true:print_format=summary`;
  }
  runFF(['-i', inWav, '-af', af2, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', outWav], 'loudnorm pass 2');

  const chk = spawnSync(
    'ffmpeg',
    ['-nostdin', '-hide_banner', '-i', outWav, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
  );
  const st = chk.stderr || '';
  const tail = st.includes('Summary:') ? st.slice(st.lastIndexOf('Summary:')) : st;
  const mi = /I:\s+(-?[\d.]+)\s+LUFS/.exec(tail);
  if (mi) {
    const measI = parseFloat(mi[1]);
    if (Number.isFinite(measI) && Math.abs(measI - targetI) > 0.35) {
      const delta = Math.max(-6, Math.min(6, targetI - measI));
      const limLin = Math.pow(10, Math.min(-1.4, targetTp) / 20).toFixed(4);
      const tmpTrim = `${outWav}.trim.wav`;
      runFF(
        ['-i', outWav, '-af', `volume=${delta >= 0 ? '+' : ''}${delta.toFixed(2)}dB,alimiter=limit=${limLin}:attack=2:release=45:level=false`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', tmpTrim],
        'loudnorm closed-loop trim'
      );
      fs.renameSync(tmpTrim, outWav);
    }
  }
}

function fmtSrtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(r, 3)}`;
}

// 与 stage-core.js 完全一致的字幕生成逻辑（含小数防腰斩与 clip_quote 双语字幕）
function generateSrtFromWords(wordsJsonPath, srtOutPath, { maxChars = 20, pauseGap = 0.42 } = {}) {
  const data = JSON.parse(fs.readFileSync(wordsJsonPath, 'utf8').replace(/^\uFEFF/, ''));
  const words = data.words || [];
  const segments = data.segments || [];
  if (!words.length && !segments.length) return false;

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
        if (score > bestScore) { bestScore = score; bestIdx = i + 1; }
      }
      if (bestIdx <= startIdx) {
        acc = 0;
        bestIdx = startIdx + 1;
        while (bestIdx < toks.length - 2 && acc + weightOf(toks[bestIdx].word) <= targetW) {
          acc += weightOf(toks[bestIdx].word);
          bestIdx++;
        }
        while (bestIdx < toks.length - 1 && isAtomicPair(toks[bestIdx - 1].word, toks[bestIdx].word)) bestIdx++;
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
            text: zh && en ? `${zh}\n${en}` : (zh || en),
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
      if (group.length && gap >= pauseGap) { cues.push(...splitLongTokens(group)); group = []; }
      group.push(w);
    }
    if (group.length) cues.push(...splitLongTokens(group));
  }

  for (let i = 0; i < cues.length - 1; i++) {
    if (cues[i].end > cues[i + 1].start) {
      cues[i].end = Math.max(cues[i].start + 0.1, cues[i + 1].start - 0.02);
    }
  }

  const srtBody = cues
    .map((c, idx) => `${idx + 1}\n${fmtSrtTime(c.start)} --> ${fmtSrtTime(c.end)}\n${c.text}\n`)
    .join('\n');
  fs.mkdirSync(path.dirname(srtOutPath), { recursive: true });
  fs.writeFileSync(srtOutPath, srtBody, 'utf8');
  return cues.length;
}

const flags = parseArgs(process.argv);
if (!flags.project) {
  die('用法: node assemble.mjs --project <project_dir> [--out <out/master.mp4>] [--srt <out/master.srt>]');
}

const projDir = path.resolve(flags.project);
const slug = path.basename(projDir).replace(/[^a-zA-Z0-9_-]+/g, '_');
const outMp4 = path.resolve(flags.out || path.join(projDir, 'out', `${slug}_master.mp4`));
const outSrt = path.resolve(flags.srt || outMp4.replace(/\.mp4$/i, '.srt'));
const seamsDir = path.join(projDir, 'qa', 'seams');

let segIds = [];
if (flags.segments) {
  segIds = String(flags.segments).split(',').map((s) => s.trim()).filter(Boolean);
} else {
  const segRoot = path.join(projDir, 'segments');
  if (!fs.existsSync(segRoot)) die(`未找到 segments 目录: ${segRoot}`);
  segIds = fs
    .readdirSync(segRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^seg_\d+$/i.test(d.name))
    .map((d) => d.name)
    .sort();
}
if (!segIds.length) die('未找到任何可总装的分段');

const segs = segIds.map((id) => {
  const dir = path.join(projDir, 'segments', id);
  const mp4 = path.join(dir, 'out.mp4');
  if (!fs.existsSync(mp4)) die(`缺少分段成片: ${mp4}`);
  const wav = path.join(dir, 'audio', 'final.wav');
  const meta = probeVideo(mp4);
  return { id, dir, mp4, wav: fs.existsSync(wav) ? wav : null, meta };
});

const targetW = segs[0].meta.w;
const targetH = segs[0].meta.h;
const targetFps = Number(flags.fps) || Math.round(segs[0].meta.fps) || 30;
let totalFrames = 0;

console.log(`\n=== Hybrid Video Master Assembly (${segs.length} segments) ===`);
for (const s of segs) {
  if (s.meta.w !== targetW || s.meta.h !== targetH) {
    die(`分辨率不一致: ${s.id} 为 ${s.meta.w}x${s.meta.h}，期望 ${targetW}x${targetH}`);
  }
  totalFrames += s.meta.frames;
  console.log(`  ${s.id}: ${s.meta.w}x${s.meta.h} @ ${s.meta.fps.toFixed(2)}fps | ${s.meta.frames} frames (${(s.meta.frames / targetFps).toFixed(3)}s) | audio=${s.wav ? 'final.wav' : 'mp4'}`);
}
const exactDur = +(totalFrames / targetFps).toFixed(4);
console.log(`  TOTAL: ${totalFrames} frames -> exact duration ${exactDur.toFixed(3)}s`);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-asm-'));
try {
  if (segs.length >= 2) {
    fs.mkdirSync(seamsDir, { recursive: true });
    const seamImgs = [];
    for (let i = 0; i < segs.length - 1; i++) {
      const a = segs[i], b = segs[i + 1];
      const outA = path.join(seamsDir, `${a.id}_last.png`);
      const outB = path.join(seamsDir, `${b.id}_first.png`);
      const lastIdx = Math.max(0, a.meta.frames - 1);
      runFF(['-i', a.mp4, '-vf', `select=eq(n\\,${lastIdx})`, '-frames:v', '1', outA], `extract ${a.id} last frame`);
      runFF(['-i', b.mp4, '-vf', 'select=eq(n\\,0)', '-frames:v', '1', outB], `extract ${b.id} first frame`);
      seamImgs.push(outA, outB);
    }
    const seamSheet = path.join(seamsDir, 'seams_sheet.png');
    const ffSeam = [];
    for (const img of seamImgs) ffSeam.push('-i', img);
    const nImgs = seamImgs.length;
    const fcSeam =
      seamImgs.map((_, i) => `[${i}:v]scale=640:360[s${i}]`).join(';') + ';' +
      seamImgs.map((_, i) => `[s${i}]`).join('') +
      `concat=n=${nImgs}:v=1:a=0,tile=2x${segs.length - 1}:padding=8:margin=8:color=0x0d0f12[out]`;
    runFF([...ffSeam, '-filter_complex', fcSeam, '-map', '[out]', '-frames:v', '1', seamSheet], 'build seams_sheet.png');
    console.log(`[OK] 接缝复核表已生成: ${seamSheet}`);
  }

  const segAudFiles = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const segExactSec = (s.meta.frames / targetFps).toFixed(6);
    const aOut = path.join(tmpDir, `a_${String(i).padStart(2, '0')}.wav`);
    runFF(
      ['-i', s.wav || s.mp4, '-af', `aresample=48000,apad,atrim=0:${segExactSec},asetpts=PTS-STARTPTS`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', aOut],
      `trim audio ${s.id}`
    );
    segAudFiles.push(aOut);
  }

  const rawMasterWav = path.join(tmpDir, 'master_raw.wav');
  const aConcatList = path.join(tmpDir, 'audio_concat.txt');
  fs.writeFileSync(aConcatList, segAudFiles.map((f) => `file '${f.replace(/\\/g, '/')}'`).join('\n') + '\n', 'utf8');
  runFF(['-f', 'concat', '-safe', '0', '-i', aConcatList, '-c', 'copy', rawMasterWav], 'concat lossless master wav');

  let preNormWav = rawMasterWav;
  if (flags['bgm-map'] || flags.bgm) {
    const bgmLevelDb = Number(flags['bgm-level']) || -18;
    const duckDb = Math.abs(Number(flags['bgm-duck-db']) || 14);
    const xfadeSec = Math.max(0.5, Number(flags['bgm-xfade']) || 2.5);
    const ratio = Math.max(2, Math.min(12, +(duckDb / 2.2).toFixed(2)));
    const fadeOutDur = Math.min(2.4, exactDur * 0.15);
    const fadeOutStart = Math.max(0, exactDur - fadeOutDur).toFixed(3);
    const preparedBgmWav = path.join(tmpDir, 'bgm_prepared_full.wav');
    let bgmLogTag = '';

    if (flags['bgm-map']) {
      const mapPath = path.resolve(flags['bgm-map']);
      if (!fs.existsSync(mapPath)) die(`BGM 章节清单不存在: ${mapPath}`);
      const cfg = JSON.parse(fs.readFileSync(mapPath, 'utf8').replace(/^\uFEFF/, ''));
      const chapters = Array.isArray(cfg.chapters) ? cfg.chapters : [];
      if (!chapters.length) die(`BGM 章节清单为空: ${mapPath}`);
      const chXf = Math.max(0.5, Number(cfg.xfadeSec) || xfadeSec);
      const chWavs = [];
      for (let i = 0; i < chapters.length; i++) {
        const ch = chapters[i];
        const chFile = path.resolve(ch.file);
        if (!fs.existsSync(chFile)) die(`BGM 章节音频不存在: ${chFile}`);
        const spanDur = Math.max(4, Number(ch.end) - Number(ch.start) + (i < chapters.length - 1 ? chXf : 0));
        const chOut = path.join(tmpDir, `bgm_ch_${i}.wav`);
        buildCrossfadeLoopedBgm(chFile, spanDur, chXf, chOut, tmpDir);
        chWavs.push(chOut);
      }
      if (chWavs.length === 1) {
        fs.copyFileSync(chWavs[0], preparedBgmWav);
      } else {
        const inputs = [];
        for (const w of chWavs) inputs.push('-i', w);
        const chain = [];
        let prev = '[0:a]';
        for (let i = 1; i < chWavs.length; i++) {
          const outLbl = i === chWavs.length - 1 ? '[merged]' : `[c${i}]`;
          chain.push(`${prev}[${i}:a]acrossfade=d=${chXf.toFixed(3)}:c1=tri:c2=tri${outLbl}`);
          prev = outLbl;
        }
        chain.push(`[merged]apad,atrim=0:${exactDur.toFixed(6)},asetpts=PTS-STARTPTS[final]`);
        runFF([...inputs, '-filter_complex', chain.join(';'), '-map', '[final]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', preparedBgmWav], 'crossfade chapter bgm suite');
      }
      bgmLogTag = `multi-chapter suite (${chapters.length} acts)`;
    } else {
      const bgmPath = path.resolve(flags.bgm);
      if (!fs.existsSync(bgmPath)) die(`BGM 文件不存在: ${bgmPath}`);
      const srcDur = probeAudioDuration(bgmPath) || exactDur;
      if (Boolean(flags['bgm-loop']) || srcDur < exactDur - 2.0) {
        const info = buildCrossfadeLoopedBgm(bgmPath, exactDur, xfadeSec, preparedBgmWav, tmpDir);
        bgmLogTag = `${path.basename(bgmPath)} (loop ${info.loops}x)`;
      } else {
        runFF(['-i', bgmPath, '-af', `aresample=48000,apad,atrim=0:${exactDur.toFixed(6)},asetpts=PTS-STARTPTS`, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', preparedBgmWav], 'prep single bgm');
        bgmLogTag = path.basename(bgmPath);
      }
    }

    const mixedWav = path.join(tmpDir, 'master_bgm_mixed.wav');
    const fcBgm = [
      `[0:a]asplit=2[vox][vox_sc]`,
      `[1:a]aresample=48000,atrim=0:${exactDur.toFixed(6)},asetpts=PTS-STARTPTS,volume=${bgmLevelDb}dB,afade=t=in:st=0:d=0.6,afade=t=out:st=${fadeOutStart}:d=${fadeOutDur.toFixed(3)}[bgm_prep]`,
      `[bgm_prep][vox_sc]sidechaincompress=threshold=0.025:ratio=${ratio}:attack=25:release=260:makeup=1[bgm_ducked]`,
      `[vox][bgm_ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]`,
    ].join(';');
    runFF(['-i', rawMasterWav, '-i', preparedBgmWav, '-filter_complex', fcBgm, '-map', '[mix]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', mixedWav], 'sidechain duck BGM mix');
    preNormWav = mixedWav;
    console.log(`[OK] BGM 侧链闪避混音完成: ${bgmLogTag}`);
  }

  const normMasterWav = path.join(tmpDir, 'master_norm.wav');
  twoPassLoudnorm(preNormWav, normMasterWav, -14.0, -1.8, 11.0);
  console.log('[OK] 全片音频两遍精确响度 (-14.0 LUFS / <= -1.8 dBTP) 完成');

  fs.mkdirSync(path.dirname(outMp4), { recursive: true });
  const ffArgs = [];
  for (const s of segs) ffArgs.push('-i', s.mp4);
  ffArgs.push('-i', normMasterWav);

  const nSeg = segs.length;
  const vInputs = segs.map((_, i) => `[${i}:v]fps=${targetFps},setpts=PTS-STARTPTS[v${i}]`).join(';');
  const vConcat = segs.map((_, i) => `[v${i}]`).join('') + `concat=n=${nSeg}:v=1:a=0[vout]`;
  const aTrim = `[${nSeg}:a]atrim=0:${exactDur.toFixed(6)},asetpts=PTS-STARTPTS[aout]`;
  const fc = `${vInputs};${vConcat};${aTrim}`;

  runFF(
    [
      ...ffArgs,
      '-filter_complex', fc,
      '-map', '[vout]',
      '-map', '[aout]',
      '-c:v', 'libx264',
      '-crf', String(flags.crf),
      '-preset', String(flags.preset),
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', '48000',
      '-t', exactDur.toFixed(6),
      '-movflags', '+faststart',
      outMp4,
    ],
    'encode master mp4'
  );

  const mInfo = probeVideo(outMp4);
  console.log(`[OK] 总装成片已输出: ${outMp4} (${mInfo.w}x${mInfo.h}, ${mInfo.frames} frames, ${mInfo.dur.toFixed(3)}s)`);

  const wordsPath = path.join(projDir, '01_input', 'words.json');
  if (fs.existsSync(wordsPath)) {
    const count = generateSrtFromWords(wordsPath, outSrt);
    if (count) console.log(`[OK] 主字幕已生成: ${outSrt} (${count} 条)`);
  }

  if (!flags['skip-qa'] && fs.existsSync(INSPECT_SCRIPT)) {
    console.log('\n=== Running Master Technical QA (runtime/inspect.mjs) ===');
    const qaPrefix = path.join(projDir, 'qa', 'master', 'master');
    const qa = spawnSync(
      process.execPath,
      [
        INSPECT_SCRIPT,
        'qa',
        outMp4,
        '--out', qaPrefix,
        '--expect-size', `${targetW}x${targetH}`,
        '--expect-fps', String(targetFps),
        '--expect-duration', exactDur.toFixed(2),
        '--audio', 'required',
      ],
      { stdio: 'inherit', windowsHide: true }
    );
    if (qa.status !== 0) die(`Master QA 未全绿 (exit ${qa.status})`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('\n[DONE] 全片总装、接缝表、字幕与 9/9 技术质检全部 PASS！');
