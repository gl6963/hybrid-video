#!/usr/bin/env node
// lint_script.mjs — 干货口播文稿脱水、去AI腔与听觉顺畅度体检脚本（零外部依赖）
// 用法: node lint_script.mjs --input <script.md> [--target-min <minutes>] [--strict] [--json <report.json>]

import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const f = { strict: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') {
      f.strict = true;
    } else if (a.startsWith('--') && argv[i + 1]) {
      f[a.slice(2)] = argv[i + 1];
      i++;
    }
  }
  return f;
}

const flags = parseArgs(process.argv);
if (!flags.input || !fs.existsSync(flags.input)) {
  console.error('用法: node lint_script.mjs --input <script.md> [--target-min <分钟>] [--strict] [--json <report.json>]');
  process.exit(1);
}

const raw = fs.readFileSync(flags.input, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const lines = raw.split('\n');

const errors = [];
const warnings = [];

function addIssue(level, rule, lineNo, snippet, advice) {
  const item = { rule, line: lineNo, snippet: snippet.trim().slice(0, 80), advice };
  if (level === 'error') errors.push(item);
  else warnings.push(item);
}

// 规则表
const AI_CLICHE_PATTERNS = [
  /今天(?:我们)?不讲虚的/g,
  /不绕弯子/g,
  /彻底算明白/g,
  /今天(?:就)?带大家/g,
  /一键三连/g,
  /点赞收藏(?:加)?转发/g,
  /总而言之/g,
  /综上所述/g,
  /归根结底/g,
  /毫不夸张地说/g,
  /令人瞩目/g,
  /横空出世/g,
  /颠覆性/g,
  /换句话说/g,
];

const ANNOUNCER_PADDING_PATTERNS = [
  /聊[^，。]{1,12}之前[，,]?先把[^，。]{1,20}过一下/g,
  /算笔账就(?:非常)?直观(?:了)?/g,
  /先把这层[^，。]{1,14}看明白[，,]?下面/g,
  /这里得交代一下/g,
  /接下来我们(?:来)?看看/g,
  /废话不多说/g,
  /话不多说/g,
  /下面我们就来/g,
  /把这[^，。]{1,8}摊开以后/g,
  /其实都已经写明了/g,
];

const HYPE_MODIFIER_WORDS = [
  '五花八门', '大到离谱', '真金白银', '稳稳当当', '实打实',
  '非常直观', '差了一大截', '特别严', '最省心', '绕不开',
  '不用愁', '一概', '极其', '格外', '惊人', '简直', '稳稳用',
];

const JARGON_TERMS = [
  '递归自进化', '递归自我改进', '困惑度', '监管俘获', '定价锚', '估值锚',
  '流动性溢价', '非对称博弈', '算力通胀', '对齐税', '涌现能力', '规模定律',
  '边际递减', '资本开支周期', '正反馈闭环', '范式转移', '范式重构', '赋能', '抓手',
  '尾部风险', '系统性风险', '市销率', '市盈率', '隐含波动率', '自由现金流折现',
];
const PLAIN_TRANSLATOR_RE = /(?:就像|说白了|也就是|换个说法|简单说|意思是|白话讲|其实就是|好比|翻译成人话|通俗说)/;

const RAW_URL_RE = /(?:https?:\/\/[^\s`]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[a-z0-9._~:/?#[\]@!$&'()*+,;=-]+)/gi;
const VISUAL_TAG_RE = /[【\[]\s*(?:画面|镜头|配图|字幕|动效|B-?roll)[：:][^】\]]*[】\]]/gi;
const MATH_SYM_RE = /[≈÷→⇒≥≤≠]/g;

let hypeHits = 0;
let pivotHits = 0;

lines.forEach((line, idx) => {
  const lineNo = idx + 1;
  const trimmed = line.trim();
  if (!trimmed) return;

  // 1. 纯净提词稿结构检查（禁分镜标签、禁 Markdown 装饰、禁原 URL、禁数学符号）
  for (const m of trimmed.matchAll(VISUAL_TAG_RE)) {
    addIssue('error', 'VISUAL_TAG_INLINE', lineNo, m[0], '定稿正文中严禁夹带【画面…】等分镜标签，请移至 facts_and_visuals.md');
  }
  if (/^#{1,6}\s+/.test(trimmed) || /^---+$/.test(trimmed) || /^>\s+/.test(trimmed) || /^\|.*\|$/.test(trimmed)) {
    addIssue('error', 'MARKDOWN_NOISE', lineNo, trimmed, '纯净提词稿不应包含 Markdown 标题/引用/分割线/表格，请只保留可直接出声读的正文');
  }
  for (const m of trimmed.matchAll(RAW_URL_RE)) {
    addIssue('error', 'RAW_URL_IN_SPEECH', lineNo, m[0], '斜杠网址念出来会绊嘴，请改为自然口语词（如“官方套餐页”），原 URL 移入 facts_and_visuals.md');
  }
  for (const m of trimmed.matchAll(MATH_SYM_RE)) {
    addIssue('error', 'MATH_SYMBOL_IN_SPEECH', lineNo, trimmed, `包含不可直读符号「${m[0]}」，请改写为汉字口语（如“约/除以/折合”）`);
  }

  // 2. 经典 AI 腔套话
  for (const re of AI_CLICHE_PATTERNS) {
    for (const m of trimmed.matchAll(re)) {
      addIssue('error', 'AI_CLICHE', lineNo, m[0], '经典 AI 套话或营销腔，直接删掉，用事实起句');
    }
  }
  if (/不是[^，。！？]{2,14}[，,]?而是[^，。！？]{2,14}/.test(trimmed)) {
    pivotHits++;
    addIssue('warn', 'AI_PIVOT_PATTERN', lineNo, trimmed, '出现“不是…而是…”翻案句式，确认是否为必要事实对比，否则改为平直陈述');
  }

  // 3. 假口语报幕垫话
  for (const re of ANNOUNCER_PADDING_PATTERNS) {
    for (const m of trimmed.matchAll(re)) {
      addIssue('error', 'ANNOUNCER_PADDING', lineNo, m[0], '播音腔报幕垫话，直接删掉，句号落地起下一条事实');
    }
  }

  // 4. 空心情绪修饰词
  for (const w of HYPE_MODIFIER_WORDS) {
    if (trimmed.includes(w)) {
      hypeHits++;
      addIssue('warn', 'HYPE_MODIFIER', lineNo, `${w}  ←  ${trimmed}`, `空心修饰词「${w}」无信息增量，建议删去或换成具体数字/后果`);
    }
  }

  // 4B. 术语黑话未翻译检查（检查本行及相邻上下各 1 行是否给出白话解释）
  const prevNonEmpty = (() => {
    for (let k = idx - 1; k >= 0; k--) if (lines[k].trim()) return lines[k].trim();
    return '';
  })();
  const nextNonEmpty = (() => {
    for (let k = idx + 1; k < lines.length; k++) if (lines[k].trim()) return lines[k].trim();
    return '';
  })();
  const nearbyText = `${prevNonEmpty} ${trimmed} ${nextNonEmpty}`;
  for (const term of JARGON_TERMS) {
    if (trimmed.includes(term) && !PLAIN_TRANSLATOR_RE.test(nearbyText)) {
      addIssue('warn', 'JARGON_UNEXPLAINED', lineNo, `${term}  ←  ${trimmed}`, `黑话/专业术语「${term}」未见紧邻白话翻译（如“说白了/就像/也就是…”），建议改写成生活大白话`);
    }
  }

  // 5. 听觉气口检查（切分子句）
  const cleanLine = trimmed.replace(VISUAL_TAG_RE, '').replace(/`[^`]+`/g, '');
  const clauses = cleanLine.split(/[，。！？；：,!?;\n]+/).filter((c) => c.trim().length > 0);
  for (const cl of clauses) {
    const c = cl.trim();
    // 统计读音单位：汉字算 1，连续英文/数字词算 2
    const cjkCount = (c.match(/[\u4e00-\u9fff]/g) || []).length;
    const enTokens = (c.match(/[A-Za-z0-9]+(?:\.[0-9]+)?/g) || []).length;
    const spokenLen = cjkCount + enTokens * 2;
    if (spokenLen > 38) {
      addIssue('warn', 'LONG_CLAUSE_BREATH', lineNo, c, `单气口子句偏长（约 ${spokenLen} 读音单位 > 38），建议按语义拆成两句防念喘`);
    }
    const deCount = (c.match(/的/g) || []).length;
    if (deCount >= 3) {
      addIssue('warn', 'MULTI_DE_TANGLE', lineNo, c, `单个子句连用 ${deCount} 个“的”字，语流缠绕，建议拆短或改主动句`);
    }
  }
});

// 密度汇总判定：空心修饰词累计 >= 4 升级为 error
if (hypeHits >= 4) {
  errors.push({
    rule: 'HYPE_DENSITY_EXCEEDED',
    line: 0,
    snippet: `全文共检出 ${hypeHits} 处空心情绪修饰词（红线 < 4）`,
    advice: '修饰词过多导致口播显油腻啰嗦，请批量清理为「主语+动作+数字/后果」平直句',
  });
}
if (pivotHits >= 3) {
  errors.push({
    rule: 'AI_PIVOT_OVERUSE',
    line: 0,
    snippet: `全文出现 ${pivotHits} 处“不是…而是…”句式（红线 < 3）`,
    advice: '高频使用翻案句式会带来强烈 AI 腔，请改写为直接陈述',
  });
}

// 统计有效口播字数与预计时长
const bodyText = raw
  .replace(VISUAL_TAG_RE, '')
  .replace(/^#{1,6}\s+.*$/gm, '')
  .replace(/^>\s+.*$/gm, '')
  .replace(/^---+$/gm, '');
const totalCjk = (bodyText.match(/[\u4e00-\u9fff]/g) || []).length;
const totalEnWords = (bodyText.match(/[A-Za-z0-9]+(?:\.[0-9]+)?/g) || []).length;
const effectiveChars = totalCjk + Math.round(totalEnWords * 1.8);
const estMinFast = +(effectiveChars / 280).toFixed(2);
const estMinSlow = +(effectiveChars / 250).toFixed(2);
const estMinMid = +(effectiveChars / 265).toFixed(2);

if (flags['target-min']) {
  const target = parseFloat(flags['target-min']);
  if (!Number.isNaN(target) && target > 0) {
    const budgetMax = Math.round(target * 280 * 1.15);
    if (effectiveChars > budgetMax) {
      warnings.push({
        rule: 'DURATION_OVER_BUDGET',
        line: 0,
        snippet: `有效口播约 ${effectiveChars} 字，预计 ${estMinFast}–${estMinSlow} 分钟，超出目标 ${target} 分钟上限（约 ${budgetMax} 字）`,
        advice: '请砍掉次要铺垫或合并重复举例，把信息密度压回目标时长内',
      });
    }
  }
}

const passed = errors.length === 0 && (!flags.strict || warnings.length === 0);

const report = {
  file: path.resolve(flags.input),
  status: passed ? 'PASS' : 'FAIL',
  strict: flags.strict,
  metrics: {
    cjk_chars: totalCjk,
    en_num_tokens: totalEnWords,
    effective_spoken_chars: effectiveChars,
    est_minutes_range: `${estMinFast}-${estMinSlow}`,
    est_minutes_mid: estMinMid,
    hype_modifier_hits: hypeHits,
    error_count: errors.length,
    warning_count: warnings.length,
  },
  errors,
  warnings,
};

if (flags.json) {
  fs.mkdirSync(path.dirname(path.resolve(flags.json)), { recursive: true });
  fs.writeFileSync(flags.json, JSON.stringify(report, null, 2), 'utf8');
}

console.log(`\n=== Crisp Script Lint Report (${report.status}) ===`);
console.log(`文件: ${path.basename(flags.input)}`);
console.log(`字数: 汉字 ${totalCjk} + 英数词 ${totalEnWords} ≈ 有效口播 ${effectiveChars} 字 | 预计时长 ${estMinFast}–${estMinSlow} 分钟 (按 250–280 字/分)`);
console.log(`结果: ${errors.length} ERROR(s), ${warnings.length} WARNING(s)${flags.strict ? ' [STRICT]' : ''}\n`);

if (errors.length) {
  console.log('❌ ERRORS（必须清零）:');
  for (const e of errors) {
    console.log(`  [L${e.line}] (${e.rule}) ${e.snippet}`);
    console.log(`        → ${e.advice}`);
  }
  console.log('');
}
if (warnings.length) {
  console.log('⚠️  WARNINGS（建议复核精简）:');
  for (const w of warnings) {
    console.log(`  [L${w.line}] (${w.rule}) ${w.snippet}`);
    console.log(`        → ${w.advice}`);
  }
  console.log('');
}

process.exit(passed ? 0 : 1);
