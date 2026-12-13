# Hybrid Video — 端到端多模态时间轴视频制作技能套件

面向 AI 深度解说 / 评论 / 复盘视频的**全流程双技能套件**，以单一仓库统一维护，采用 **「确定性内容工程（`hybrid-video-pre`）→ 标准化 `01_input/` 契约 → 方法型多模态视觉导演（`hybrid-video-main`）」** 解耦架构。

```text
【前置内容工程 · hybrid-video-pre】
  多源情报快扫 + 轻选题拍板 ──▶ 四维深挖 + 实证轻探矿(01_raw.md) ──▶ 平直干脆体初稿 + lint脱水
       ──▶ 实证密度规划/抓取与原声融合 ──▶ 终审去AI味与个人声线定稿 ──▶ 分段配音 + 0.01s CUDA强对齐
                                              │
                                              ▼  唯一交接契约：01_input/
                           script_final.md + voice.wav + words.json + evidence/
                                              │
                                              ▼
【正式视觉生产 · hybrid-video-main】
  Stage 1: 锁时基、30fps帧边界切段 + 帧化真实实证视频
  Stage 2: 双路径视觉定调（路径1高审美寻源原创 / 路径2A成品视频反推 / 路径2B复用风格包）
           ──▶ 统一出口三件套：shared/theme.js + shared/ui-kit.js + 02_design/visual_dna.md
  Stage 3: 全片三轨内容规划(02_design/timeline_plan.md) ──▶ 按锁定theme.js生成并帧化AIGC素材
           ──▶ 首段 seg_01 真实动效样片 1× 验手感
  Stage 4: 多子 Agent 读写隔离并行制作 seg_02..N ──▶ 无损总装(-14 LUFS + SRT + 接缝图) + 双4K封面
```

---

## 仓库结构

```text
hybrid-video/
├── README.md
└── skills/
    ├── hybrid-video-pre/      # 前置内容工程（情报/选题深挖/干脆成稿/实证抓取/去AI终审/配音对齐）
    └── hybrid-video-main/     # 正式视觉生产（音频轴三类素材融合/双路径定调/并发渲染/总装封面）
```

---

## 安装与使用（Skills Manager / Agent）

本仓库遵循标准多技能 Monorepo 结构，推至 GitHub 后可直接通过 Skills Manager 按子路径分别安装或更新：

```bash
# 从本地仓库安装（开发期）
skills-manager-cli skills install ./skills/hybrid-video-pre --local
skills-manager-cli skills install ./skills/hybrid-video-main --local

# 或推送到 GitHub 后直接安装（后续支持 skills update 自动同步）
skills-manager-cli skills install https://github.com/gl6963/hybrid-video/tree/main/skills/hybrid-video-pre
skills-manager-cli skills install https://github.com/gl6963/hybrid-video/tree/main/skills/hybrid-video-main
```

---

## 本机环境依赖说明

### `hybrid-video-pre`（前置内容工程）
- **Python 3.10+**（`fetch_radar.py` 仅使用标准库；`prep_evidence.py` / `produce_vo.py` 依赖 `ffmpeg` / `ffprobe`，视频下载按需调用 `yt-dlp`）；
- **Node.js 18+**（运行 `lint_script.mjs` 与 `verify_handoff.mjs`）；
- **配音与词级对齐**（均支持环境变量配置，零硬编码私人密钥）：
  - `GEMINI_TTS_SCRIPT`：指向本机 `gemini_tts.py`（默认自动查找 `~/.gemini/config/skills/gemini-tts/scripts/gemini_tts.py`，也可 `--skip-tts` 使用真人录音）；
  - `AUDIOCPP_CLI` / `AUDIOCPP_ALIGNER_MODEL` / `AUDIOCPP_ASR_MODEL`（或 `~/.config/hybrid-video/paths.json`）：本地 CUDA `audio.cpp` 强制对齐工具；
- **配套工具技能**：网页高清截图调用 `web-screenshot`，多模态看片调用 `watch`。

### `hybrid-video-main`（正式视觉生产）
- **Node.js 18+ + Playwright Chromium**（驱动无头确定性并发渲染）；
- **FFmpeg / FFprobe**（音视频编码、`-14 LUFS` 响度标准化、接缝接触表）；
- **Python 3.10+**（`slice_segments.py` 切段与 `mech-sfx.py` 轻机械音效混音）；
- **零外部前端依赖**：中英数离线字体、GSAP 3.15 全家桶与 Three.js 均内置于 `skills/hybrid-video-main/assets/`。
