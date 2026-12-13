---
name: hybrid-video-main
description: >-
  Use when turning a finalized 01_input/ handoff bundle (voiceover audio, word-level words.json,
  script, and empirical evidence assets) into a 1080p hybrid explainer video mixing Code-Video,
  real media evidence, and AIGC visuals on one audio timeline. Not for news research, scriptwriting,
  or voiceover synthesis (use hybrid-video-pre for those).
---

# Hybrid Video Main — 多模态音频时间轴视频导演技能

**核心定位**：承接 `hybrid-video-pre`（或自备）产出的标准 `01_input/` 交接包，以**音频词级时间轴（`voice.wav` + `words.json`）**为唯一脊柱，将 **Code-Video（HTML/SVG/Canvas/Three.js + GSAP）**、**真实实证素材（网页截图/原声视频切片）** 与 **AIGC 视觉素材（概念生图/动态片段）** 有机编排并同框融合，并用一套本片专属的**统一设计接口（`theme.js` + `ui-kit.js` + `visual_dna.md`）**将异构素材焊成风格一致的作品。

本技能是**方法型总控**：只锚定 4 个高杠杆导演维度、双路径视觉定调机制、真画面校准点与底层工程硬契约，绝不以繁琐微参数束缚创意。

---

## 一、四个高杠杆导演维度（每片主动思考，不套死公式）

1. **呈现方式**：整片如何把抽象信息翻译成可视的空间结构、物理隐喻或视觉主线，严禁用文本框/卡片堆砌替代画面演绎。
2. **视觉风格与设计系统**：除配色、材质与光影基调外，固化全片共享的 **UI 与字体语言**——`shared/theme.js`（色板、字族字阶、主缓动曲线、字幕与暗角）与轻量 `shared/ui-kit.js`（统一左上角信源条、文献高亮聚焦层、人名条、数据浮标、暗角），让异源素材拥有高度一致的成片质感。
3. **三类内容在时间轴上的分配、穿插与融合**：站在精确秒数与真实实证包之上，分配每段由 **Code-Video / 实证素材 / AIGC** 谁做主角、谁做伴随层，并主动设计同框互动（实证暗场推镜与数据剥离、AIGC 底图叠加遥测图形、原声视频配统一人名条与双语字幕），拒绝生硬贴片硬切。
4. **动效与镜头**：设计有呼吸感的宏微景别切换、推拉摇移、Match Cut 衔接与爆发/停顿节奏反差，避免全场固定焦距平推。

---

## 二、极简四阶段流程（先锁画风，再排三轨并生成 AIGC · 2 个真画面停点 · 支持直通）

```text
① 锁时基、切分段、帧化实证视频 ─▶ ② 双路径视觉定调 → 统一三件套接口(🛑停点①；复用风格包可跳过)
                                                 │
④ 读写隔离并发出片 + 总装 + 双4K封面 ◀── ③ 全片三轨规划 + 按theme.js备齐AIGC + seg_01真样片(🛑停点②)
```

### Stage 1：锁时基、切分段与帧化实证视频
1. 核验 `<project>/01_input/` 已备齐 `voice.wav`、`words.json`（词级时间戳，含可选 `clip_inserts`）及 `evidence/`；拷贝本技能 `assets/fonts/` 与 `assets/starter/` 至 `<project>/shared/`。
2. 长片（`> 45s`）运行 `slice_segments.py` 按 30fps 帧边界切出各段音频、本地 `words.json` 及逐句 `@时间点` 清单（自动避开 `clip_quote` 内部）。
3. 将 `01_input/evidence/` 中已有的**真实实证视频切片**经 `prep_aigc_clip.mjs` 转为确定性 30fps 帧序列（此时暂不盲生 AIGC，待 Stage 2 锁完画风后按色板精准生成）。

### Stage 2：双路径视觉定调 → 统一三件套接口（🛑 视觉停点①）
阅读 [references/visual-paths.md](./references/visual-paths.md)，根据是否有对标视频选择对应路径，**两条路径最终收敛到完全同格式的 3 份出口文件**：`shared/theme.js` + `shared/ui-kit.js` + 半页 `02_design/visual_dna.md`。
- **路径 1（高审美寻源 · 自主设计）**：先看 2–3 个一线视觉参考源提炼基因（绝不闭门造车），提出 **2–3 套风格迥异的完整方向**，每套用真代码渲 **3–4 张不同功能场景关键帧** 并排交用户拍板或混搭，再固化三件套。
- **路径 2A（成品视频反推 · 压缩定调）**：用户提供参考视频时，用 `watch` + `inspect.mjs` 直接反推出同格式三件套，跳过多套脑暴，直接套本期真实内容渲 **单方案 3–4 张关键帧** 交用户 10 秒验真还原度。
- **路径 2B（复用已归档风格包 · 直接跳过 Stage 2）**：复用此前已验证的频道风格三件套，直接拷入 `shared/` 与 `02_design/`，零等待进入 Stage 3。

### Stage 3：全片三轨内容规划、按画风备齐 AIGC 与 `seg_01` 真样片（🛑 视觉停点②）
1. **全片三轨内容规划**：落盘精简的 `02_design/timeline_plan.md`——基于真实秒数、现有实证包与已锁定的视觉三件套，逐段写清 `@词级锚点`、`CODE / EMPIRICAL / AIGC` 占比与同框融合手法、镜头运镜、转场接棒与轻音效点。
2. **按锁定画风精准生成并帧化 AIGC**：对照 `timeline_plan.md` 中规划出的 AIGC 镜头清单，严格锚定已锁定的 `shared/theme.js` 色板、光影与构图留白，集中生成静态或动态 AIGC 素材（动态视频经 `prep_aigc_clip.mjs` 转为确定性 30fps 帧序列），入库 `01_input/aigc/`。
3. **首段真样片验手感**：阅读 [references/runtime-contract.md](./references/runtime-contract.md)，由主控独立完成 `segments/seg_01/out.mp4`（绑定词级锚点与 `mech-sfx.py` 轻音效），跑通客观硬检并目视 `qa/sheet.png` 排穿帮，交用户 **1× 实看实听定手感**（若用户开启“直通模式”，在停点①确认后可直接连跑至总装）。

### Stage 4：读写隔离并行制作、无损总装与双 4K 封面
1. 锁定 `shared/theme.js`、`shared/ui-kit.js`、`02_design/visual_dna.md` 及已备齐的 `01_input/aigc/` 后，按 [references/runtime-contract.md](./references/runtime-contract.md) 的并行契约派发子 Agent 并发制作 `seg_02..N`（只写各自目录，`t=0.00s` 首帧实景承接上段尾帧，各自过硬检并目视 `sheet.png`）。
2. 收齐后运行 `assemble.mjs` 一键无损总装（精确帧对齐、`-14.0 LUFS`、Master SRT、接缝图 `seams_sheet.png` 与 9/9 QA），目视核对接缝无闪白。
3. 按需运行 `gen_bgm_prompt.mjs` 出定制 BGM 提示词（拿到音乐后可 `--bgm` 侧链混音），并导出横竖双 4K 封面。

---

## 三、仅守 5 条铁律（Explain the Why）

| 常见踩坑 | 为什么不能这样做 | 正确做法 |
| :--- | :--- | :--- |
| 把 `ui-kit.js` 写成万能文字卡片/小票框模板 | 并发子 Agent 会偷懒批量盖卡片，整片退化成 PPT | `ui-kit.js` 只做信源条、文献高亮聚焦、人名/数据标等轻量统一覆层；主舞台自由创作 |
| 手猜秒数触发动画或自写按字数均分字幕 | 语速波动导致 1–2 秒音画漂移，均分切词易腰斩小数如 `2.74` | 动作点用带作用域的 `findWordTime`；字幕一律走 `loadSubtitlesFromWordsUrl('./words.json')` |
| 使用 `Math.random()` 或随播放顺序累加状态 | 并发与乱序抽帧必然跳帧，通不过 `--determinism` | 纯函数 `render(t)`：`director.seek(t)` + `seededRng(seed)` |
| 未定画风就提前盲生 AIGC，或拿 AIGC 伪造实证 | 提前生成与画风冲突会报废；伪造实证损害公信力 | AIGC 必须在 Stage 2 锁完 `theme.js` 后按三轨规划精准生成，且仅用于隐喻/氛围并如实标明 |
| 只看脚本全绿就宣称成片完美 | 自动质检测不出节奏呆板、遮挡穿帮与质感落差 | 必看每段 `sheet.png` 与总装 `seams_sheet.png`，明确将 1× 观感终审交回人类 |
