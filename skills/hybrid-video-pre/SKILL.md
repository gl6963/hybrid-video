---
name: hybrid-video-pre
description: >-
  Use when preparing a video project end-to-end before animation: multi-source news research,
  deep-dive outline, crisp spoken script, empirical screenshot/clip gathering, de-AI voice polish,
  and word-level voiceover alignment into 01_input/ for hybrid-video-main.
---

# Hybrid Video Pre — 视频前置内容工程总控

**核心定位**：覆盖从「情报搜集与定题 → 深度调研与框架 → 干脆体初稿 → 实证编排抓取与融合 → 事实核对、去 AI 味与个性化终审 → 分段配音与 0.01s CUDA 词级强对齐」的确定性内容供应链，最终交付干净、零漂移的标准 **`01_input/` 三件套**（`script_final.md` + `voice.wav & words.json` + `evidence/`），无缝移交 `hybrid-video-main`。

---

## 灵活入口（按手头现状直达对应步骤，绝不空转）
- **从零找选题** → 从 Step 1 开始；
- **已有主题、新闻链接或灵感** → 跳过 Step 1，直入 Step 2 四维深挖与大纲；
- **已有成品口播初稿** → 直入 Step 4 实证抓取融合 → Step 5 去 AI 味终审 → Step 6 配音对齐。

---

## 六步主流程（3 个轻量人工停点 · 严守先纯稿再实证再配音）

```text
① 多源情报 + 轻选题(🛑停点①) ──▶ ② 四维深挖 + 实证轻探矿 + 大纲(🛑停点② → 01_raw.md)
                                              │
④ 实证规划/收割抓取 + 引出词融合 ◀── ③ 平直干脆体初稿 + lint脱水(00_prep/03_draft.md)
          │
          ▼
⑤ 事实核对 + 去AI味与个人声线终审(🛑停点③ 锁稿选声) ──▶ ⑥ 配音/原声嵌轨 + CUDA对齐 + 门禁(01_input/)
```

### Step 1：多源情报采集与轻选题定调（🛑 停点①）
1. 阅读 [references/research-and-raw.md](./references/research-and-raw.md)。先运行确定性采集脚本（建议多留 2 天缓冲防边缘日漏网）：
   `python "<skill>/scripts/fetch_radar.py" --topic "<逗号分隔核心词>" --days 9 --format md`
2. 并行用 `search_web` 补齐官方 Changelog、X (Twitter)、Reddit 实测反证与中文热议；每条核心事实均标 `[T1/T2/T3]` 信源等级并附真实可点击 URL，绝不脑补。
3. 结合工作区 `IP_VOICE.md`（如有），过滤伪热点后输出 **5–8 个简短反常识选题方向**（每题限 2–3 行），请用户 30 秒拍板 1 个主攻方向（支持混搭或切入角度调整）。

### Step 2：四维穿刺深挖 + 实证轻探矿 + 骨架大纲（🛑 停点②）
1. 锁定 1 题后集中火力用 **4 把穿刺镜**深挖：时间纵深（1–4 周伏笔） / 资本账本（Follow the Money） / 牌桌博弈（谁受益谁被卡） / 二次求证与反面声音。
2. **顺手实证轻探矿（不提前批量抓取）**：在调研核验时，顺手确认 **1–2 个决定性一手原文页或人物采访视频源是否真实可达**，将全部原始链接存入候选线索池，防止定稿后抓不到原片被迫返工。
3. 输出深度骨架大纲（核心一条线 + 3–5 模块 + 核验硬数据 + 按 `250–280 字/分` 估算总字数与时长）；用户拍板后按 [references/research-and-raw.md](./references/research-and-raw.md) 落盘 `topics/YYYYMMDD-<slug>/01_raw.md`。

### Step 3：平直干脆体初稿与机械脱水
1. 阅读 [references/script-and-deai.md](./references/script-and-deai.md)，依据 `01_raw.md` 一次写出纯净初稿 `00_prep/03_draft.md`（零 `【画面…】` 分镜标签、零报幕废话、术语当场翻译成生活大白话、零斜杠 URL）。
2. 运行脱水体检并清零 `ERRORS`：`node "<skill>/scripts/lint_script.mjs" --input "<project>/00_prep/03_draft.md" --target-min <M>`。

### Step 4：对照初稿规划实证、收割抓取与自然融合
1. 对照初稿逐段盘点，形成《实证资产规划》（新闻/商业复盘建议每 15–20 秒 1 份实证，含 1–2 段 6–15s 高能原声视频切片）。**视觉多样性原则（宁少勿同质）**：优先抓数据图表、跑分榜单、交互演示、深浅反差页面与原声视频切片；纯文本论坛/评论页原则上最多留 1–2 张高信息密度长评（推荐**一图多用**，下游按楼层局部裁切高亮分别引用不同观点），杜绝堆砌 4–5 张视觉雷同的白底文字截图。
2. **优先收割 Step 2 `01_raw.md` 线索池，再补抓缺口**，统一入库 `01_input/evidence/`（10 秒防反爬切换纪律：遇人机校验或超时即切公开权威镜像，不绕过反爬）：
   - 高清网页截图：调用 `web-screenshot`（`--devices full_hd --timeout 15000`）；
   - 原声/无声视频切片：`prep_evidence.py cookie`（如需清洗 Cookie）→ `prep_evidence.py clip`（自动修复 DASH 丢音轨；无声加 `--mute`）；
   - 生成实证接触表 `prep_evidence.py sheet --dir "<project>/01_input/evidence"` 并目视验货。
3. 对穿插原声切片的段落补入自然引出句（如“听听她当时在台上的原话。”），落盘 `00_prep/clip_spec.json`。
4. **严格边界**：本步**只备实证，绝不提前生成 AIGC**（缺实证但情绪/隐喻强的位置可在 `facts_and_visuals.md` 做轻量标记，留给下游 `hybrid-video-main` 锁完视觉风格后精准生成）。

### Step 5：终审、核对、去 AI 味与个性化定稿（🛑 停点③ · 锁稿选声）
1. 对融合完引出词的文稿做最终精修：反向核对全部日期/数字/归因边界，对照工作区 `IP_VOICE.md` 与 [references/script-and-deai.md](./references/script-and-deai.md) 精炼去 AI 味法则（砍假对比、空心格言与播音腔套话，保留判断锐度与真实口吻），输出 `01_input/script_final.md` 并通过 `lint_script.mjs --strict`。
2. 将纯净终稿（附字数与时长预估）与 `evidence_sheet.png` 一并交用户确认锁稿，并选定配音音色（`--voice 1/2/3` 或真人录音 `--skip-tts`）。

### Step 6：分段配音（含原声嵌轨）+ CUDA 词级强对齐 + 交接门禁
1. 阅读 [references/vo-handoff-contract.md](./references/vo-handoff-contract.md)，将核验事实、一手 URL 与实证/空位映射写入 `01_input/facts_and_visuals.md`。
2. 运行单命令配音与 0.01s 对齐闭环：
   `python "<skill>/scripts/produce_vo.py" --project "<project>" --voice 2 [--clip-spec "<project>/00_prep/clip_spec.json"] [--skip-tts]`
3. 确认 `verify_handoff.mjs --dir "<project>/01_input"` 返回 `0 ERROR / 0 WARNING PASS`，即可移交 `hybrid-video-main` 进入视觉生产。

---

## 五条事实与工程底线（Explain the Why）

| 常见踩坑 | 为什么不能这样做 | 正确做法 |
| :--- | :--- | :--- |
| 省略一手链接或凭记忆补热点数据 | 无溯源信息无法核验，且易混入过时旧闻 | 每条核心事实均附检索确认的原始 URL 与日期；缺口如实声明 |
| 在大纲或初稿阶段提前盲生 AIGC | 下游视觉风格 `theme.js` 尚未锁定，提前生成的图/视频极易风格冲突报废 | 前置只做实证探矿与收割；AIGC 统一留给 `hybrid-video-main` 锁画风后精准生成 |
| 在终稿里夹带 `【画面…】` 标签或斜杠 URL | 提词与 TTS 会直接念出废字破坏语流 | `script_final.md` 保持一句一行零注释纯净文本，原始 URL 归档到 `facts_and_visuals.md` |
| 去 AI 味时偷偷强化结论或编造个人经历 | 破坏客观事实确定度与作者真实声线 | 严格保留原文的否定、限定、时间与归因，只砍空泛铺垫与套话 |
| 未跑真实对齐就按字数均分伪造 `words.json` | 语速起伏必致下游字幕与动画漂移 1–2 秒 | 一律通过 `produce_vo.py` / `align_audiocpp.py` 走真实声学对齐并通过交接门禁 |
