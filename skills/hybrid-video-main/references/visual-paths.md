# Stage 2 双路径视觉定调协议（Visual Paths）

仅在 Stage 2 执行视觉方案定调时阅读。无论走哪条路径，**出口契约完全统一**，全部收敛到 3 份文件，保证下游 Stage 3–4 与并发子 Agent 零差异消费。

---

## 一、统一出口三件套契约（两条路径共用）

| 输出文件 | 职责（只装什么） | 绝对不装什么 |
| :--- | :--- | :--- |
| `shared/theme.js` | 全局设计 Token：主/辅/底/强调/高亮色 Hex、自托管字族与字阶、GSAP 缓动曲线族、字幕与暗角参数 | 不写业务文案或分镜逻辑 |
| `shared/ui-kit.js` | 跨素材一致感轻量 UI 组件：统一左上角信源条、文献荧光高亮聚焦层、左下人名条、关键数字浮标、暗角 | 严禁预制万能正文大卡片/PPT 模板 |
| `02_design/visual_dna.md` | **限半页**。记录 `theme.js` 装不下的隐性导演基因：呈现方式与核心空间隐喻、三类素材（Code/实证/AIGC）的同框互动手法、镜头推拉与转场语法 | 严禁堆砌固定留白百分比、像素圆角或毫秒死规矩 |

---

## 二、路径 1：高审美参考寻源 · 自主设计（无指定参考片时）

**核心原则：绝不闭门空想。** 在出方案前，先按本期题材气质，通过联网检索或 `web-screenshot` 实看 **2–3 个一线高审美真实参考**，从以下精选坐标中定向寻源（不局限于单一类别）：

- **一线商业动态工作室**：Ordinary Folk、Giant Ant、BUCK、Oddfellows、Ravie、Motionographer
- **顶流知识解说与纪录片频道**：Vox（拼贴与档案）、Johnny Harris（地图与调查）、Fern（暗场立体叙事）、Kurzgesagt（高对比扁平几何）、PolyMatter、3Blue1Brown（数学形变）
- **交互设计与数据新闻**：Stripe、Linear、Bloomberg Graphics、NYT Graphics、Codrops、Awwwards

**执行动作**：
1. 对看过的参考做极简提炼：写清**“借哪 2 个基因 → 对应什么可拆分代码部件（Canvas/SVG/Three.js/DOM）→ 明确不借什么”**（剔除依赖逐帧手绘、无法代码拆解的参考）。
2. 先内部否掉第一反应套路（如随手贴黑底发光卡或默认米白小票），围绕 4 个高杠杆维度构思 **2–3 套风格差异鲜明的完整方向**。
3. **真代码多场景验真（🛑 停点①）**：每套方向用本期真实内容与可复用代码部件，渲染 **3–4 张不同功能场景的关键帧**（例如：核心隐喻帧 / 实证网页高亮融合帧 / 跨媒介或数据对比帧），并排呈审供用户挑选或混搭。
4. 用户拍板后，固化统一三件套（`shared/theme.js`、`shared/ui-kit.js`、`02_design/visual_dna.md`）进入 Stage 3。

---

## 三、路径 2：直接借鉴成品视频（反推接口 / 复用风格包）

### 路径 2A：给一条新参考视频 → 双通道反推统一三件套
当用户给出本地参考片（`.mp4`）或视频链接（YouTube / B站等），跳过多方向头脑风暴，直接进入反推：

1. **看神（多模态理解导演语法）**：调用 `watch` 技能完整观看参考片关键片段，重点提炼：① 抽象概念如何视觉化；② 实证截图/原声片段/AIGC 与代码图形如何同框融合；③ 镜头推拉摇移与 Match Cut 转场手法。
2. **量形（物理抽帧取精确数据）**：对本地视频运行底层检测脚本获取客观视觉参数：
   ```powershell
   node "$S/runtime/inspect.mjs" sheet <ref.mp4> --cells 24 --out <project>/qa/ref_sheet.png
   node "$S/runtime/inspect.mjs" grid <ref.mp4> --strips --out <project>/qa/ref
   node "$S/runtime/inspect.mjs" heat <ref.mp4> --out <project>/qa/ref
   ```
   目视 `ref_sheet.png` 精准采样主色/底色/高亮色 Hex、字重对比、信源条/高亮弹窗/人名条/字幕的视觉语言，以及切镜与爆发停顿节奏。
3. **直接编译为统一三件套**：把拆解结果落盘为与路径 1 **完全同格式**的 `shared/theme.js`、`shared/ui-kit.js` 与半页 `02_design/visual_dna.md`（只借鉴视觉语言与镜头语法，绝不抄袭原片题材与素材）。
4. **单方案极速验真（🛑 停点①压缩版）**：套用本期真实内容与刚反推出的三件套，渲染 **1 组 3–4 张不同场景的关键帧**，请用户 10 秒确认还原度与细节微调，确认即进入 Stage 3。

### 路径 2B：复用已验证的频道风格包 → 直接跳过 Stage 2
若用户已有此前验证过并归档的风格三件套（`theme.js` + `ui-kit.js` + `visual_dna.md`），直接拷贝至本项目的 `shared/` 与 `02_design/`，**完全跳过 Stage 2**，零等待直奔 Stage 3 排三轨与出片。
