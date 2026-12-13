# 配音、词级对齐与下游交接契约（VO & Handoff Contract）

Step 6 执行配音对齐与封包交接时阅读。本技能的终点，即下游 `hybrid-video-main` Stage 1 的唯一标准输入。

---

## 一、标准交接包结构（`<project>/01_input/`）

```text
<project>/01_input/
├── script_final.md          # 锁定纯净提词稿（UTF-8 无 BOM，一句一行，零标签零 URL）
├── voice.wav                # 真实音轨（分段 TTS + 原声切片统一 -14 LUFS；或真人录音）
├── words.json               # 0.01s 真实声学词级时间戳（含可选 clip_quote 原声双语段）
├── facts_and_visuals.md     # 核验数据、完整原始 URL、实证映射与可选“缺实证情绪空位提示”
└── evidence/                # 实证高清网页截图、原声/无声视频切片及 evidence_sheet.png
```

---

## 二、可移植环境路径配置（零硬编码，支持环境变量）

1. **TTS 配音脚本（`produce_vo.py`）**：
   - 解析顺序：`--tts-script` 参数 → 环境变量 `GEMINI_TTS_SCRIPT` → `~/.gemini/config/skills/gemini-tts/scripts/gemini_tts.py`；
   - 默认调用 `gemini-3.8-flash-tts`（`--voice 1/2/3`）；真人录音或已有音轨传 `--skip-tts`。
2. **本地 CUDA 词级强对齐（`align_audiocpp.py`）**：
   - 解析顺序：`--cli / --model / --asr-model` → 环境变量 `AUDIOCPP_CLI / AUDIOCPP_ALIGNER_MODEL / AUDIOCPP_ASR_MODEL` → `~/.config/hybrid-video/paths.json`（自动兼容旧 `~/.config/crisp-script-vo/paths.json`）→ 系统 PATH；
   - **免漂移分流机制**：单次 `--task align` 硬上限 120s（1500 tokens × 80ms）。`<= 110s` 单次直通零切块；`> 110s` 先由原生 `qwen3_asr + forced_aligner` 取得全片声学锚点，再按 `<= 95s` 句间静音中点切块精对齐，**严禁静默退化为按字数均分盲切**。

---

## 三、原声切片嵌轨规格（`00_prep/clip_spec.json`）

顶层必须为 JSON 数组，`file` 相对 `01_input/`：

```json
[
  {
    "id": "sarah_friar_3b_ad",
    "split_after": "听听她当时在峰会台上的原话。",
    "file": "evidence/ev_clip_sarah_friar.mp4",
    "source_label": "Sarah Friar (OpenAI CFO) · Axios AI+ Summit",
    "gap_sec": 0.35,
    "subtitles": [
      {
        "rel_start": 0.0,
        "rel_end": 4.3,
        "text": "在网购星期一那天，虽然只是拿单天算的，我不想过度夸大",
        "text_en": "On Cyber Monday, it is taking a one day, so I don't want to oversell it,"
      }
    ]
  }
]
```

---

## 四、核心脚本速查（`S = <hybrid-video-pre技能目录>/scripts`）

```powershell
# 1. 多源情报快扫（自动多留 2 天缓冲）
python "$S/fetch_radar.py" --topic "<逗号分隔核心词>" --days 9 --format md

# 2. 口播稿脱水与纯净度体检（终审加 --strict）
node "$S/lint_script.mjs" --input "<project>/01_input/script_final.md" --target-min 5 --strict

# 3. 实证采集：Cookie 零明文清洗 / 防丢音轨视频精准裁片 / 拼合接触表验货
python "$S/prep_evidence.py" cookie --in "<raw_cookie.md>"
python "$S/prep_evidence.py" clip --url "<URL>" --start 04:58 --end 05:10 --out "<project>/01_input/evidence/quote.mp4" [--mute]
python "$S/prep_evidence.py" sheet --dir "<project>/01_input/evidence"

# 4. 一键分段配音（可选 --clip-spec 嵌原声）+ CUDA 0.01s 强对齐 + 下游门禁终检
python "$S/produce_vo.py" --project "<project>" --voice 2 [--clip-spec "<project>/00_prep/clip_spec.json"] [--skip-tts]
node "$S/verify_handoff.mjs" --dir "<project>/01_input"
```

确认 `lint_script.mjs --strict` 与 `verify_handoff.mjs` 均返回 `0 ERROR / 0 WARNING PASS` 后，直接交棒 `hybrid-video-main`。
