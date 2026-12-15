# Hybrid Video Main 工程运行契约与 CLI 速查（Runtime Contract）

进入 Stage 3 编码、AIGC 素材预处理、Stage 4 多子 Agent 并发与总装时查阅。离线自托管字体、GSAP 3.15 全家桶与 Three.js 均内置于本技能 `assets/`，零 CDN 依赖。

---

## 一、确定性纯函数渲染契约

Headless Playwright 会乱序抽帧（`--determinism`）与多进程并发渲染，每个分段或封面页必须满足：
1. **全局暴露与 9 字重全量预热**：`window.DUR = <精确秒数>`、`window.render = (t) => { ... }`。页面须预热 `fonts.css` 全部 9 个字重（`IBM Plex Sans SC` 400/600/700、`Source Han Serif SC` 700/900、`Inter` 400/700、`JetBrains Mono` 400/700），并在初始化中执行 `await Promise.all([...document.fonts].map(f => f.load().catch(() => {}))); await document.fonts.ready;`，待图片/帧序列加载完毕后再置 `window.READY = true`，杜绝懒加载引发 0.1% 级确定性像素漂移。
2. **每帧无条件清屏与 GSAP 暂停态寻道**：`renderFrame(t)` 开头须重置矩阵并清空 `1920×1080` 画布（即便条件分支跳过 `stage.beginFrame` 也不留上一帧残影）；所有补间挂入 `director.tl`（`paused: true`），每帧仅 `director.seek(t)`，绝不在 `onStart`/`onComplete` 累加依赖播放顺序的状态。
3. **零随机漂移**：任何抖动、噪点、微倾角统一用 `seededRng(seed)` 或确定性三角函数，禁用 `Math.random()` / `Date.now()`。
4. **封面与 AIGC 裁切比例规范**：裁切静图（如 `cover_16x9.html` / `cover_3x4.html` 复用 AIGC 图）一律基于 `img.naturalWidth / img.naturalHeight` 百分比计算源框，严禁假设 1920×1080 像素坐标硬裁。

---

## 二、风格中立 Starter 与跨素材统一组件（`shared/`）

> **路径约定**：`render.mjs` 启动本地静态服务时自动挂载项目根的 `shared/`、`01_input/`、`02_design/`，因此在 `segments/seg_XX/index.html` 中直接用 `../../shared/fonts/fonts.css`、`../../shared/theme.js`、`../../shared/ui-kit.js`、`../../shared/stage-core.js` 引入公共模块，用 `./words.json` 读取本段词级时基，用 `../../01_input/...` 读取实证图与帧序列。封面页放项目根目录（`cover_16x9.html` / `cover_3x4.html`），用 `./shared/...` 引入。

- **`stage-core.js`**（同轴五层舞台：媒体/AIGC 帧层 + Canvas + Three.js 透明 WebGL + SVG + DOM + 字幕 HUD）：
  - `createStage({ stageEl, theme, THREE, showGrid: false })` — 默认零背景偏见，自动将 `theme` 写入 CSS 变量
  - `stage.beginFrame(t, { x, y, zoom, rot, shakeX, shakeY })` / `stage.endFrame()` / `stage.setSubtitle(subs, t)`
  - `await loadSubtitlesFromWordsUrl('./words.json')` — 唯一字幕入口（保护小数不腰斩、原生支持 `clip_quote` 双语字幕）
  - `await stage.preloadMediaClips([{ id, metaUrl }])` + `stage.drawMediaClip(id, localT, rect, { cover, radius, blurPx, alpha, loop, tint, tintAlpha })`
  - `await stage.preloadImages({ key: url })` — 预载高清实证截图或静态 AIGC 图
- **`theme.js`**（由 `theme.template.js` 定制）：统一导出 `THEME = { colors, fonts, typeScale, easings, chrome }`。
- **`ui-kit.js`**（由 `ui-kit.template.js` 定制，**仅作跨素材一致感覆层，不作主舞台大卡片**）：
  - `drawSourceBar`（左上/右上角统一信源条）、`drawEvidenceSpotlight`（暗场聚光 + 荧光划词高亮真实文献/网页）、`drawLowerThird`（人物/原声采访左下人名条）、`drawStatBadge`（关键数字/日期轻浮标）、`drawVignette`（融合实拍/AIGC 边缘暗角）。
- **`gsap-director.js`**：
  - `createGsapDirector({ duration, wordsData, theme, initialState })` → `director.seek(t)`
  - `findWordTime(wordsData, '关键词', { segIdx, after, before, occurrence, fallback })` / `director.atWord(...)`（长段推荐传 `segIdx` 或 `after` 杜绝早匹配错位）
  - `director.burst` / `anticipateStrike` / `crowdWave` / `drawStroke` / `morphPath` / `arcMove`
- **`motion-kit.js`**：`createCameraRig`、`evalCameraTrack`、`solveFollowCamera`、`handoffCamera`、`burstHold`、`brakeTilt`、`dampedStep`、`staggerWave`、`seededRng`、`ease`、`LAG`
- **`mech-sfx.py`**：按 `sfx_cues.json`（每项 `{ t, type, dur, gain }`）为分段语音合成轻机械音效并做两遍 `-14 LUFS` 标准化。内置 12 种原生 `type`：`servo_glide`（平滑滑轨）、`turbine_rev`（加速蓄力）、`hydraulic_clamp`（重型夹紧/闸门砸落）、`ratchet_clicks`（精密棘轮刻度）、`metal_lock` / `airlock_clunk`（金属锁扣/重落印）、`meter_charge`（数值阶梯充能）、`rod_thud`（低频撞击）、`alert_ping`（双音告警）、`weld_sparks`（高频电弧）、`gear_mesh`（齿轮咬合）、`paper_zip`（纸张/卡片划过）。

---

## 三、AIGC 视觉素材后置入轨（在 Stage 3 三轨规划之后执行）

仅在 Stage 2 锁定 `shared/theme.js` 且 Stage 3 写完 `02_design/timeline_plan.md` 后，按规划清单集中生成 AIGC 素材：
1. **静态 AIGC 视觉**：调用内置 `image-generator`（或外部生图工具），在 Prompt 中锚定 `theme.js` 主色与构图留白，落入 `01_input/aigc/<id>.jpg`。
2. **动态 AIGC 视频（可选，3–8s）**：调用本机已配置的视频生成工具（如 `gemini-omni-1.2-flash` 或外部视频模型）产出 `.mp4`，经 `prep_aigc_clip.mjs` 转为 30fps 确定性帧序列（`meta.json` + `frames/%04d.jpg`），再经 `stage.drawMediaClip(...)` 与代码层、信源条、字幕同帧合成。

---

## 四、多子 Agent 并行分段制作契约（先串后并 · 4 条硬纪律）

1. **先串后并**：主控先跑 `slice_segments.py` 切好全片音频与本地 `words.json`，完成 `seg_01` 验证并定版 `shared/theme.js`、`shared/ui-kit.js`、`02_design/visual_dna.md` 及 `01_input/aigc/` 后，再并行派发 `seg_02..N`。
2. **读写隔离**：每个分段子 Agent **只写各自的 `segments/seg_XX/` 目录**，只读 `shared/`、`01_input/` 与 `02_design/`，绝不修改公共文件或其他分段。
3. **最小交接包**：派发时提供本段 ① `02_design/visual_dna.md` 与 `02_design/timeline_plan.md` 本段小节（三类素材占比、融合方式、镜头与转场）；② `slice_segments.py` 打印的本段逐句 `@时间点` 清单；③ `shared/theme.js` 与 `shared/ui-kit.js` 可用原语；④ 首尾衔接约定（每段 `t=0.00s` 实景承接上段尾帧，不留空画布淡入）。
4. **独立硬检交卷**：每个分段子 Agent 必须独立跑通 `--determinism`、`--text-check`、`render.mjs` 出片、`inspect.mjs qa` 全绿并亲眼复核 `qa/sheet.png` 无叠字/裁切后才能交付。

---

## 五、核心命令行速查（`S = <hybrid-video-main技能目录>/scripts`）

```powershell
# 1. 长片音频与 words.json 按 30fps 帧边界自动/手动切片
python "$S/slice_segments.py" --project <project> --target-sec 35 --fps 30
python "$S/slice_segments.py" --project <project> --cuts "37.17,82.40,126.10" --fps 30

# 2. 实证原声视频 / AIGC 视频转确定性 30fps 帧序列
node "$S/prep_aigc_clip.mjs" --in <clip.mp4> --out <project>/01_input/aigc/<id> --fps 30 --size 1920x1080

# 3. Stage 2 参考片物理拆解（路径 2A）与真代码多场景关键帧预览（停点①）
node "$S/runtime/inspect.mjs" sheet <ref.mp4> --cells 24 --out <project>/qa/ref_sheet.png
node "$S/runtime/inspect.mjs" grid <ref.mp4> --strips --out <project>/qa/ref
node "$S/runtime/inspect.mjs" heat <ref.mp4> --out <project>/qa/ref
node "$S/runtime/render.mjs" <preview_dir> --still 0,1,2,3 --out <project>/qa/preview --sheet
node "$S/runtime/render.mjs" <style_dir> --directions a,b,c --at 0 --out <project>/qa/directions.png

# 4. 分段轻音效 + 确定性检查 + 文本防裁切 + 并发渲染 + 9/9 QA + 接触表
python "<project>/shared/mech-sfx.py" --voice <seg_dir>/audio/voice.wav --cues <seg_dir>/sfx_cues.json --out <seg_dir>/audio/final.wav
node "$S/runtime/render.mjs" <seg_dir> --determinism --size 1920x1080
node "$S/runtime/render.mjs" <seg_dir> --text-check --size 1920x1080 --out <seg_dir>/qa/text
node "$S/runtime/render.mjs" <seg_dir> --out <seg_dir>/out.mp4 --size 1920x1080 --fps 30 --workers 3 --audio <seg_dir>/audio/final.wav --crf 18
node "$S/runtime/inspect.mjs" qa <seg_dir>/out.mp4 --out <seg_dir>/qa/tech --expect-size 1920x1080 --expect-fps 30 --expect-duration <DUR> --audio required
node "$S/runtime/inspect.mjs" sheet <seg_dir>/out.mp4 --out <seg_dir>/qa/sheet.png

# 5. 全片无损总装（-14 LUFS + Master SRT + seams_sheet.png）、BGM 提示词与双 4K 封面
node "$S/assemble.mjs" --project <project> [--bgm <bgm.wav> --bgm-loop --bgm-xfade 2.5]
node "$S/gen_bgm_prompt.mjs" --project <project>
node "$S/runtime/render.mjs" <project>/cover_16x9.html --poster 0 --size 1920x1080 --dpr 2 --png --out <project>/out/<slug>_cover_16x9_4k.png
node "$S/runtime/render.mjs" <project>/cover_3x4.html --poster 0 --size 1080x1440 --dpr 2 --png --out <project>/out/<slug>_cover_3x4_4k.png
```
