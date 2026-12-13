#!/usr/bin/env node
// verify_handoff.mjs — 前置技能 hybrid-video-pre → 下游 hybrid-video-main 标准交接包(01_input/)完整性校验脚本
// 用法: node verify_handoff.mjs --dir <project>/01_input

import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const f = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i].startsWith('--') && argv[i + 1]) {
      f[argv[i].slice(2)] = argv[i + 1];
      i++;
    }
  }
  return f;
}

const flags = parseArgs(process.argv);
if (!flags.dir || !fs.existsSync(flags.dir)) {
  console.error('用法: node verify_handoff.mjs --dir <project>/01_input');
  process.exit(1);
}

const dir = path.resolve(flags.dir);
const readUtf8 = (p) => fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');

const errors = [];
const warnings = [];

// 1. script_final.md（兼容 script_user.md）
const scriptCandidates = ['script_final.md', 'script_user.md'];
const scriptFile = scriptCandidates.map((n) => path.join(dir, n)).find((p) => fs.existsSync(p));
let scriptText = '';
if (!scriptFile) {
  errors.push('缺少定稿文稿 `script_final.md`');
} else {
  scriptText = readUtf8(scriptFile).trim();
  if (scriptText.length < 30) errors.push(`${path.basename(scriptFile)} 内容过短（< 30 字符）`);
  if (/[【\[]\s*(?:画面|镜头|配图)[：:]/.test(scriptText)) {
    errors.push(`${path.basename(scriptFile)} 仍残留【画面…】分镜标签，未做到纯净提词稿`);
  }
  if (/https?:\/\/|\b[a-z0-9-]+\.[a-z]{2,}\/[a-z0-9]/i.test(scriptText)) {
    errors.push(`${path.basename(scriptFile)} 仍残留不可直读的原始 URL`);
  }
}

// 2. 音频或粗剪视频
const mediaCandidates = ['voice.wav', 'rough.mp4', 'narration.wav'];
const mediaFile = mediaCandidates.map((n) => path.join(dir, n)).find((p) => fs.existsSync(p));
if (!mediaFile) {
  errors.push('缺少真实声音源（需要 `voice.wav` 或 `rough.mp4`）');
} else {
  const stat = fs.statSync(mediaFile);
  if (stat.size < 4096) errors.push(`${path.basename(mediaFile)} 文件异常过小（${stat.size} bytes）`);
}

// 3. words.json 校验
const wordsFile = path.join(dir, 'words.json');
if (!fs.existsSync(wordsFile)) {
  errors.push('缺少词级时间轴 `words.json`（严禁下游无词点瞎猜卡点）');
} else {
  try {
    const wj = JSON.parse(readUtf8(wordsFile));
    const words = Array.isArray(wj) ? wj : (wj.words || []);
    const duration = typeof wj.duration === 'number' ? wj.duration : 0;

    if (duration <= 0) errors.push('words.json 缺少有效的 `duration` 数值（单位秒）');
    if (!wj.provenance || /guess|fake|estimate|手工估算/i.test(String(wj.provenance))) {
      warnings.push('words.json 缺少清晰的真实对齐引擎 `provenance` 字段（应标明如 Qwen3-ForcedAligner / WhisperX）');
    }
    if (!Array.isArray(words) || words.length === 0) {
      errors.push('words.json 中 `words` 数组为空');
    } else {
      let prevStart = -1;
      let orderErrs = 0;
      let boundErrs = 0;
      for (const w of words) {
        const s = Number(w.start);
        const e = Number(w.end);
        if (Number.isNaN(s) || Number.isNaN(e) || s < 0 || e < s || (duration > 0 && e > duration + 0.25)) {
          boundErrs++;
        }
        if (s < prevStart - 0.02) orderErrs++;
        prevStart = s;
      }
      if (boundErrs > 0) errors.push(`words.json 存在 ${boundErrs} 处时间戳越界或 end < start`);
      if (orderErrs > 0) errors.push(`words.json 存在 ${orderErrs} 处时间轴非单调回退`);

      // 4. 专有名词对齐完整性交叉核验（提取文稿中的英文专词检查是否被 ASR 误拼丢失）
      if (scriptText) {
        const corpus = (
          words.map((w) => w.word || w.text || '').join(' ') + ' ' +
          (wj.segments || []).map((s) => s.text || '').join(' ')
        ).toLowerCase();
        const properNouns = [...new Set((scriptText.match(/\b[A-Z][A-Za-z0-9.]{2,}\b/g) || []))];
        const missing = properNouns.filter((term) => !corpus.includes(term.toLowerCase()));
        if (missing.length > 0) {
          warnings.push(`以下英文专有名词在 words.json 中未完整匹配（请确认是否被对齐引擎错拆/漏词）: ${missing.slice(0, 12).join(', ')}`);
        }
      }
    }
  } catch (err) {
    errors.push(`words.json 解析失败: ${err.message}`);
  }
}

// 5. facts_and_visuals.md（可选建议）
if (!fs.existsSync(path.join(dir, 'facts_and_visuals.md'))) {
  warnings.push('未发现 `facts_and_visuals.md`（建议附上核实数据与原始网址清单供下游按需选用）');
}

const passed = errors.length === 0;
console.log(`\n=== Handoff Bundle Verification (${passed ? 'PASS' : 'FAIL'}) ===`);
console.log(`目录: ${dir}`);
console.log(`文稿: ${scriptFile ? path.basename(scriptFile) : 'MISSING'} | 音频: ${mediaFile ? path.basename(mediaFile) : 'MISSING'} | 词轴: ${fs.existsSync(wordsFile) ? 'words.json' : 'MISSING'}`);
console.log(`结果: ${errors.length} ERROR(s), ${warnings.length} WARNING(s)\n`);

if (errors.length) {
  console.log('❌ ERRORS:');
  for (const e of errors) console.log(`  - ${e}`);
  console.log('');
}
if (warnings.length) {
  console.log('⚠️  WARNINGS:');
  for (const w of warnings) console.log(`  - ${w}`);
  console.log('');
}

process.exit(passed ? 0 : 1);
