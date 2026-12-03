# WMC 启动器 · UI 交接书

> **项目位置**：`<项目目录>`（本次改版的副本）
> **原始版本**：`<项目目录>`（**未改动**，可随时对比 / 回滚）
> **技术栈**：Electron 45 + Node 24 · 原生 ES Module · 无框架 · 无构建
> **验证基线**：`npm run selftest` → **160/160**，`npm run verify` → **186/186**（五个校验台全绿）

---

## 一、这次改了什么（先读这节）

一句话：**从「水墨青绿国风」改成「一张工作台」**，并补上了个性化。

| 项 | 改版前 | 改版后 |
|---|---|---|
| 视觉定位 | 《千里江山图》式水墨青绿，宣纸底 + 宋体 + 折扇印章 | 桌面工具：暖灰台面 + 深石墨工具轨 + 温白面板 + 等宽数字 |
| 字体 | 宋体优先（SimSun），小字号发虚 | 无衬线正文（思源黑 / 苹方 / 雅黑）+ 等宽数字（Cascadia Mono） |
| 层次 | 大阴影「浮空卡片」+ 毛玻璃 + 渐变 | 底色差 + 一道 1px 结构线 + 极短投影 |
| 主色 | 青玉 #4E8C7E | 松针绿 #3D6B4F（可在设置里换 7 套） |
| 强调色 | 朱砂 #C04851（到处都是印章） | 赤陶 #B4553A（**只**给「启动游戏」和少量警示） |
| 装饰 | 水墨远山、折扇、朱砂印章、祥云 | 等高线底纹、原版方块贴图（取自本地 jar） |
| 设置页 | 6 项外观 | **7 项个性化 + 实时预览 + 深色主题**（见第七节） |
| 页面 | 账户中心 / Java 运行环境是「待开发」占位卡 | 两个都接上了真实实现 |

### 顺手修掉的三个真 bug

1. **游戏下载页整页空白**（严重）
   下载进度浮窗和游戏下载页**共用同一个类名 `.wmc-dl`**。浮窗那份样式里有
   `position: fixed; opacity: 0`，把这套规则一起吃到了页面根节点上 →
   整个游戏下载页以 `opacity: 0` 渲染，用户看到的是白屏。
   **修法**：浮窗类名独立成 `.wmc-float`（`styles/wmc-shell.css` + `scripts/wmc-download-float.js`）。

2. **Java 与运行环境页空屏**
   主进程 `wmc:java:list` 返回的是**报告对象** `{ items, count, best, note, … }`，
   但 `wmc-runtime-panel.js` 和 `wmc-home.js` 都当它是数组用 →
   `state.javaList.find is not a function`，页面直接崩成空白。
   **修法**：在 `scripts/wmc-bridge.js` 的 `javaList()` 里统一成数组，
   同时把原报告挂在数组的 `.report` 上，需要 `note` / `count` 的地方还能拿到。

3. **账户中心 / 运行环境永远显示「任务 X 待开发」**
   两个页面的实现（`wmc-account.js` / `wmc-runtime-panel.js`）其实早就写好了，
   只是没注册到路由上。
   **修法**：`scripts/app-shell.js` 里补注册；账户中心新增落地页
   `scripts/wmc-account-page.js`（把当前账号摊开 + 一个入口打开原来的账号弹窗）。

### 第 119 轮：个性化「没生效」的四个根因

用户反馈「有些子页面没应用个性化、账户中心和设置页只做了一部分」，
排查下来是**四个互相独立**的问题，都修了：

**① 版本设置页自带一层 `.wmc-scope`，把偏好整层盖掉了**（最隐蔽）
`wmc-instance-settings.js` 里写的是 `class: 'wmc-isPage wmc-scope is-inline'`。
`.wmc-scope` 会**重新声明整套设计令牌**，而 `applyPrefs()` 把深色 / 主色 /
圆角写在**外层**那个 `.wmc-scope` 的 class 和内联变量上 —— 里面这层一盖，
个性化在这一页就完全不生效（深色不深、换主色没反应）。
**修法**：去掉内层 `wmc-scope`，让它直接继承外壳的令牌。

**② 弹窗 / 浮层 / Toast 是挂在 body 上的独立 `.wmc-scope`，没人给它们套偏好**
`applyPrefs()` 原来只写 `document.querySelector('.wmc-scope')`（第一个），
所以「深色主题下点开账号中心，弹窗还是白的」。
**修法**：`applyPrefs()` 改成遍历**所有** `.wmc-scope`；
`wmc-portal.js` / `wmc-toast.js` / `wmc-custom-select.js` 在创建容器、
挂载节点、打开浮层时各同步一次。

**③ `applyPrefs` 循环导入，真机上直接报错**
设置页 `import` 了自定义下拉，下拉又反过来 `import` 设置页取 `applyPrefs`
→ `applyPrefs is not defined`，弹窗直接崩。
**修法**：把偏好逻辑抽成**零依赖**的 `scripts/wmc-prefs.js`，
依赖方向变成单向（谁都能 import 它，它谁也不 import）；
`wmc-settings-page.js` 只做 re-export，老路径仍可用。

**④ 两个页面写死 760px 宽，右边一大片空白**
`.wmc-set` / `.wmc-acp` 都是 `max-width: 760px`，看着像「只做了一半」。
**修法**：铺满内容区（上限 1180px），设置项与账号信息按可用宽度自动排两列；
账户页的 4 个离线槽位固定 4 列等宽（窄屏降 2 列），不再留半格灰底。

**顺带**：
- `tools/check-ui.mjs` 的 `CSS_FILES` 漏了 `wmc-settings-page.css` 等 4 个文件，
  深色主题和个性化变体的类名从来没被校验过。补上后受检类名从 461 → **872**。
- 清掉一批在深色下会发白的写死值：`rgba(255,255,255,0.9x)` 渐变、
  `#FFFFFF` 输入框底色、`rgba(255,255,255,0.38)` 半透明槽位底，
  全部换成 `--wmc-mat-panel` / `--wmc-line` / `--wmc-paper-2` 这类令牌。

---

## 二、你的职责边界

### ✅ 可以改

| 范围 | 文件 |
|---|---|
| 设计令牌 | `styles/wmc-tokens.css` |
| 样式表 | `styles/*.css` |
| 前端脚本的渲染部分 | `scripts/*.js` 里生成 DOM、CSS 类名、事件绑定的代码 |
| 页面结构 | `app.html`、`panels/*.html` |
| 图标与图片 | `assets/`（含 `assets/tex/` 里从原版 jar 抽出的方块贴图） |
| 语言包 | `locales/zh-CN.js`、`locales/en-US.js` |

### ❌ 绝对不能改

| 范围 | 原因 |
|---|---|
| **`main/` 下全部模块** | 主进程。版本安装、Java 启动、登录、下载校验、存档读写、文件系统操作 |
| **`preload.js`** | IPC 桥接层，改了会破坏安全边界 |
| **`window.wmc.*` 的方法签名与返回结构** | 前后端数据契约 |
| `main.js` | Electron 入口 |

为什么不能动后端：每条逻辑都是真机验证过的，涉及中文路径推导、安装器进程管理、
sha1/sha512 校验、自写 NBT 解析、Java 进程 pid 探活。改错一处用户可能丢存档或启动不了游戏。

> 本次改版**没有动 `main/` 和 `preload.js` 一个字节**，也通过了通道一致性验证
> （`selftest` 会检查 preload 与 main 的 IPC 名称一一对应）。

---

## 三、启动与验证

```bat
cd /d <项目目录>

npm start              :: 启动
npm run start:min      :: 最小化启动
npm run dev            :: 开发模式

npm run selftest       :: 静态检查（160 项）★ 必须全绿
npm run verify         :: 渲染检查（186 项）★ 必须全绿
```

**两个都必须全绿才算改完。** 当前基线：`selftest 160/160`、`verify 186/186`。

---

## 四、页面清单

`scripts/app-shell.js` 里注册：

```
home              首页
game              游戏下载
instances         实例管理
saves             存档管理
multiplayer       联机大厅（★ 第 137 轮新增：陶瓦联机 Terracotta）
instance-settings 版本设置（实例管理里点「设置」进入的子页）
account           账户中心（★ 本次新接上真实实现）
runtime           Java 与运行环境（★ 本次新接上真实实现）
settings          启动器设置（★ 本次重做：7 项个性化）
+ 7 个资源分类      mod / modpack / resourcepack / shader / map / datapack / plugin
```

### 注册新页面（三件套，缺一不可）

```js
// 1) 写 mount 函数，返回 destroy
export function mountXxx(host, api, params) {
  host.replaceChildren(el('div', ...));
  return () => { /* 清理 */ };
}

// 2) 在 app-shell.js 注册
shell.addPage('xxx', (host, api, params = {}) => mountXxx(host, { ...api, bridge }, params));

// 3) ★ 必须在 PAGE_META 里加条目，否则 navigate('xxx') 返回 null
PAGE_META['xxx'] = { id: 'xxx', en: 'XXX', cn: '中文名', group: '系统', hidden: true };
```

### ★ 联机大厅（multiplayer）的特殊约束

这一页接的是第三方程序 **Terracotta | 陶瓦联机**（AGPL-3.0-or-later）。
它的 README「许可」一节给了例外条款，第 2 条原文：

> 您的程序通过本作品提供的进程间通信接口（如 HTTP API）与未经修改的本作品
> 应用程序进行交互，**且在您的程序用户界面明显处标识了本作品的版权信息**。

所以这一页有两个**不能动**的底线：

1. **不允许**把 terracotta 的二进制打进安装包、也不允许链接它的代码，
   只能通过 `main/wmc-terracotta-service.js` 里的本地 HTTP 调用与它交互；
2. **不允许**删掉页面底部那块 `.wmc-mp__credit`（版权 + AGPL 声明）。
   删了就违反例外条款，整个 WMC 会被 AGPL 传染。

UI-only AI 可以改这一页的样式、布局、文案（除了版权块），但不能碰
`main/wmc-terracotta-service.js` 和 `preload.js` 里 `wmc.terracotta.*` 的签名。

第 3 步最容易忘。账户中心 / 运行环境以前就是「只在 PENDING 里写了占位文案、
没在 app-shell 里注册」，所以永远显示待开发。

---

## 五、数据从哪来

渲染层通过 `window.wmc` 调主进程。**这是唯一数据来源**。

```js
window.wmc.config.get() / .patch({ ... })
window.wmc.instances.list()  → { items: [{ id, mcVersion, loader, running, ... }] }
window.wmc.instanceSettings.get(id) / .patch(id, {}) / .options()
window.wmc.catalog.search({ category, source, query, gameVersion, loader, sort, page, pageSize })
window.wmc.onInstallProgress(cb)   // 版本安装 / 补全文件
window.wmc.catalog.onProgress(cb)  // 整合包安装 / 资源下载
```

### 必须记住的约定

**1. `catalog.search` 的 `page` 是 1-based** —— UI 按 0-based 渲染时记得 `state.page + 1`。

**2. bridge 层只能传一个参数** —— `get('实例名')` ✓，`get({ id: '实例名' })` ✗。

**3. 进度有两条通道** —— 整合包走 `catalogProgress`，版本安装走 `installProgress`，浮窗两个都订阅。

**4. CurseForge 用数字 ID，Modrinth 用 slug**
```js
const lookupId = sourceId === 'curseforge' ? (item.id || item.slug) : (item.slug || item.id);
```

**5. 有两个返回值是「对象装数组」，别当数组用**（本次踩到）

| 能力 | 真实返回 |
|---|---|
| `javaList()` | `{ items, count, best, note, … }` → **bridge 已统一成数组**，报告挂在 `.report` |
| `accountOfflineSlots()` | `{ slots: [...] }` → 渲染层要取 `.slots` |

---

## 六、设计系统（本次重点）

### 6.1 设计令牌：`styles/wmc-tokens.css`

所有颜色、字体、圆角、阴影、材质都在这里，挂在 `.wmc-scope` 上。

```css
/* 台面 / 面板 */
--wmc-bg:       #E7E3DB   /* 页面台面：暖灰 */
--wmc-paper:    #FCFBF8   /* 面板：温白，不用纯白 */
--wmc-paper-2:  #F4F1EB   /* 次级分区 / 表头 */
--wmc-paper-3:  #E9E4DA   /* 轨道 / 更深的块 */

/* 结构 */
--wmc-deep:     #262B2E   /* 石墨：侧栏、通知、暗色块 */

/* 主色（可在设置里换整族） */
--wmc-jade:      #3D6B4F
--wmc-jade-deep: #2F5741

/* 强调（只给启动按钮和少量警示） */
--wmc-cinnabar:  #B4553A

/* 文字（带暖，不用纯灰） */
--wmc-ink:   #23201C      --wmc-ink-2: #4A463F
--wmc-ink-3: #7B756B      --wmc-ink-4: #A8A296

/* 字体 */
--wmc-font-sans: 思源黑 → 苹方 → 雅黑 → system-ui
--wmc-font-mono: Cascadia Mono → JetBrains Mono → Consolas

/* 圆角（桌面工具：只磨掉锐角） */
--wmc-r-xs: 3px  --wmc-r-sm: 5px  --wmc-r-md: 8px  --wmc-r-lg: 12px

/* 材质（个性化会改这几项） */
--wmc-mat-panel:  #FCFBF8   /* 面板底色 */
--wmc-mat-grain:  none      /* 面板纹理 */
--wmc-hairline-w: 1px       /* 结构线粗细 */
```

**规则**：
- 只用 tokens 里的变量，`selftest` 会检查 `var(--wmc-*)` 是否都声明过
- 新增变量必须先加到 `wmc-tokens.css`
- 类名统一 `.wmc-` 前缀
- 深色主题**不在** tokens 里，在 `wmc-settings-page.css` 的 `.is-dark` 里覆盖同名变量

### 6.2 怎么写出「不像 AI」的界面（这次的取舍）

- **不靠阴影堆层级**：一道 1px 结构线 + 底色差，比 `0 8px 32px` 的浮空卡片更像桌面软件
- **一屏只有一个实心彩色按钮**：其余全是细线或纯文字
- **数字一律等宽**：版本号、体积、内存、UUID 用 `--wmc-font-mono`，上下能对齐
- **不用 emoji 当图标**：全部是 24×24 线性 SVG（`scripts/wmc-dom.js` 的 `ICONS`）
- **记忆点只能有一个**：首页那块放大的草方块（真实贴图），其余地方一律收着
- **不做毛玻璃**：`backdrop-filter` 只在拖拽遮罩上出现一次

### 6.3 素材：`assets/tex/`

首页的大方块、今日便签的图标用的都是**原版游戏贴图**，从本地已安装的
`.wmc-game/versions/1.21.1/1.21.1.jar` 里抽出来的（`unzip` 即可，不联网）：

```
assets/tex/grass_block_side.png   首页大方块的前面
assets/tex/grass_block_top.png    首页大方块的草皮
assets/tex/bookshelf.png          今日便签的图标
assets/tex/oak_planks.png         备用（木料）
assets/tex/stone_bricks.png       备用（石砖）
assets/tex/cobblestone.png        备用
assets/tex/diamond_ore.png        备用
assets/tex/glowstone.png          备用
```

用法要点：**像素贴图放大必须 `image-rendering: pixelated`**，否则会糊成一团。
需要新贴图时从 jar 里抽：

```bat
:: bash / git-bash 下
unzip -p .wmc-game/versions/1.21.1/1.21.1.jar assets/minecraft/textures/block/<名字>.png > assets/tex/<名字>.png
```

---

## 七、个性化（本次新增的核心功能）

### 7.1 用户能调什么

设置页 → 个性化，**全部即时生效，不用重启**：

| 项 | 可选值 | 实现方式 |
|---|---|---|
| 界面语言 | 简中 / English | 语言包 |
| 主题 | 浅色 / 深色 / 跟随系统 | `.wmc-scope.is-dark` 覆盖 token |
| 主色 | 松针绿 / 石板蓝 / 赤陶 / 麦黄 / 紫棠 / 墨黑 / 青瓷 | 内联覆盖 `--wmc-jade` 一族 |
| 面板材质 | 纯色 / 纸纹 / 颗粒 | `--wmc-mat-grain` |
| 圆角 | 硬角 / 标准 / 圆润 | `--wmc-r-*` 三档 |
| 界面密度 | 标准 / 紧凑 | `.is-compact` |
| 字号 | 90% / 100% / 110% | `--wmc-font-scale` |
| 界面动效 | 开启 / 关闭 | `.is-no-motion` |

页面底部还有一块**实时预览小样**，改任何一项都能看到面板、圆角、主色的实际效果。

### 7.2 怎么实现的（要加新选项就照这个来）

全部在 `scripts/wmc-settings-page.js`：

```js
const DEFAULT_PREFS = {
  accent: '',          // 主色预设 key，空 = 默认松针绿
  theme: 'light',      // light | dark | auto
  material: 'flat',    // flat | paper | grain
  radius: 'normal',    // sharp | normal | soft
  density: 'normal',   // normal | compact
  fontScale: 1,
  motion: 'on',
};

applyPrefs(prefs)   // 只改 .wmc-scope 上的 class 和 CSS 变量
readPrefs()         // 从 localStorage['wmc-ui-prefs'] 读
```

**三个必须遵守的点**：

1. **只碰 class 和 CSS 变量**，绝不碰业务逻辑
2. **主色要整族一起换**。只换 `--wmc-jade` 会出现「浅色能看、深色糊掉」——
   `ACCENTS` 里每个预设都有浅色 / 深色两组值，`applyPrefs` 按当前主题选
3. **深色主题只覆盖 token**，不写新的选择器。要调深色配色，改
   `wmc-settings-page.css` 里 `.wmc-scope.is-dark { ... }` 的变量即可

`applyPrefs()` 在 `app-shell.js` 启动时调一次（保证首屏就是用户上次的配置）。

---

## 八、语言包

```
scripts/i18n.js        引擎：t() / setLocale() / onLocaleChange() / formatCount()
locales/zh-CN.js       简体中文
locales/en-US.js       英文（key 一一对应）
```

**三层兜底**：当前语言没有 → 中文 → key 本身。不会显示 `undefined`。

语言切换后**不要**在模块顶层求值 `t()`（只执行一次）。两种正确做法：

```js
get cn() { return t('rc.catMod'); }        // 1) getter
onLocaleChange(() => rerender());          // 2) 订阅
```

装饰性英文小标题（`WMC LAUNCHER`、`RECOMMENDED`）**故意不翻译**，它们是视觉元素。

---

## 九、必须遵守的约定

### 9.1 不要引入框架
项目刻意保持「无构建」。不要加 React / Vue / Tailwind / webpack / vite。

### 9.2 不要用 `window.prompt` / `window.alert`
Electron 未实现，返回 `null`。用 `scripts/wmc-instance-dialog.js` 的 `openConfirmDialog`，
或参考 `wmc-instance-settings.js` 里的 `askInline`。

### 9.3 不要用原生 `<select>` 和 `input[type=range]`
用 `scripts/wmc-custom-select.js` 的 `createSelect()`；内存用自绘步进器。
`selftest` 会直接拦下来。

### 9.4 层级

```
普通弹窗        z-index: 1200
右键菜单        z-index: 1500
下载浮窗        z-index: 1400
全局 portal     z-index: 9999
下拉浮层        z-index: 99999
```

### 9.5 布局陷阱（全是真踩过的）

**a) flex column 里的块会被压扁**
`.wmc-is__body` 是 flex column，子元素默认 `flex-shrink: 1`。
有 `overflow: hidden` 的子元素空间不足时会被压成 0 高度。
**修法**：`flex: 0 0 auto;`

**b) 百分比高度链会断**
用 `flex: 1 1 auto` + `min-height: 0` 比 `height: 100%` 可靠。

**c) 双重滚动**
`.wmc-page` 自带 `overflow-y: auto`，页面内部又有滚动容器时，
底部分页条会被推到整页最底部。**修法**：`:has(> .wmc-rc)` 关掉外层滚动。

**d) 子页标题跟着列表滚**
外层 `overflow: hidden`，子页 `flex: 1 1 auto; height: 100%`，
头部 `flex: 0 0 auto`，只有列表 `overflow-y: auto`。

**e) CSS 百分比 `background-position` 在小元素上算错**
皮肤头像裁切踩过：`background-size: 800%` 时容器 36px 算出 -36px，正确值是 64px。
**必须用像素值**（已有 `applySkinHead()` 工具函数）。

**f) 窗口最小高度写死会溢出**
`.wmc-app { height: 100dvh; min-height: 480px }`。
曾写成 620px，窗口只有 555px 时整块溢出。

**g) 同一套类名被两个东西共用会互相污染**（本次踩到）
下载浮窗和游戏下载页都叫 `.wmc-dl`，浮窗的 `position: fixed; opacity: 0`
把整个游戏下载页变成了白屏。**新组件一律给独立前缀**。

**h) 宽窗口能装下的东西，窄窗口会挤掉真控件**
首页主面板右侧那块大方块，在 1000px 宽时会把「重命名 / 打开目录」挤出可视区。
**修法**：`@media (max-width: 1180px)` 时把装饰收起来，先保功能。

### 9.6 改完必须自查

不要只看代码，要**真的打开看**。历史多次出现「逻辑正确但视觉坏了」。

```bat
npm run selftest        :: 必须 160/160
npm run verify          :: 必须 186/186
```

然后**真的启动看一眼**，并且**缩小窗口再看一眼**（很多问题只在小窗口出现）。

---

## 十、测试脚本怎么写

`.verify/` 目录放临时验证脚本。本次新增了一个通用预览工具
（`.verify/preview2.cjs`，带真实 IPC，数据来自 `.wmc-game`）：

```bat
:: 按页面截图
npx electron .verify/preview2.cjs --page=home --out=D:/shot/home.png --wait=9000

:: 指定窗口尺寸（看窄窗口）
npx electron .verify/preview2.cjs --page=home --w=1000 --h=620 --out=D:/shot/small.png

:: 带个性化偏好（看深色 / 换主色 / 紧凑）
npx electron .verify/preview2.cjs --page=home --prefs={"theme":"dark","accent":"slate"} --out=D:/shot/dark.png

:: 注入一段 JS 做交互后再截
npx electron .verify/preview2.cjs --page=game --js="document.querySelector('[data-wmc-dl-install-all]').click()" --out=D:/shot/dlg.png
```

> 注意：该脚本没传 `--prefs` 时会主动清掉 localStorage，避免上一次的深色一直粘着。

更复杂的场景照 `tools/` 里现成的写法：

```js
const { app, BrowserWindow } = require('electron');
app.commandLine.appendSwitch('no-sandbox');
app.whenReady().then(async () => {
  const { registerWmcIpc } = require(path.join(ROOT, 'main', 'register-ipc.js'));
  registerWmcIpc({ gameDir: G, logger: console, userDataDir: P, initialConfig: { gameDir: G } });
  const win = new BrowserWindow({ /* … */ });
  await win.loadFile(path.join(ROOT, 'app.html'));
  await new Promise((r) => setTimeout(r, 3000));
  const result = await win.webContents.executeJavaScript('/* … */');
  console.log(JSON.stringify(result));
  app.exit(0);
});
```

---

## 十一、改版记录

| 轮次 | 内容 |
|---|---|
| 第 1–117 轮 | 原版：水墨青绿、宣纸底、宋体、印章 / 折扇 / 远山 |
| **第 118 轮（本次）** | **改成「工作台」：暖灰台面 + 石墨工具轨 + 温白面板 + 等宽数字；7 项个性化 + 深色主题；接入原版方块贴图；修 3 个真 bug；账户中心 / 运行环境接上真实实现** |

### 本次涉及的文件

**新增**
```
styles/wmc-account-page.css     账户中心落地页样式
scripts/wmc-account-page.js     账户中心落地页
assets/tex/*.png                从本地 jar 抽出的原版方块贴图（8 张，16 KB）
.verify/preview2.cjs            通用预览截图工具（带真实 IPC）
```

**重写**
```
styles/wmc-tokens.css           整套设计令牌
styles/wmc-primitives.css       通用组件层
styles/wmc-shell.css            外壳 + 下载浮窗（类名独立成 .wmc-float）
styles/wmc-home.css             首页
styles/wmc-settings-page.css    设置页 + 个性化变体 + 深色主题
scripts/wmc-settings-page.js    7 项个性化的逻辑
```

**其余样式表**：只做了「值 → token」的等价替换（去硬编码颜色 / 圆角 / 阴影），
选择器与结构一个没动，所以行为不变。

**改动很小的文件**
```
app.html                        首页右侧换成大方块；注册 runtime / account 的样式
panels/home-dashboard.html      同上（保持两份不漂移）
scripts/app-shell.js            注册 account / runtime 页
scripts/wmc-bridge.js           javaList 统一成数组（修 bug 2）
scripts/wmc-download-float.js   类名 .wmc-dl → .wmc-float（修 bug 1）
```

**测试基线同步更新**：`tools/check-ui.mjs` 与五个 `tools/verify-*.html` 里的
颜色 / 字体断言跟着新设计改了（原来写死「宋体」「#4E8C7E」「金色发光」这类
旧美术方向断言），**检查的意图一条没减**，数量还从 159 涨到 160（补了漏检的 4 个样式文件）+ 186。

---

## 十二、还没做的（想继续可以往这走）

- 首页「为你推荐」在资源目录不可用时回落到版本卡，那块**空态**还可以再打磨
- 资源中心的详情面板（点开某个模组后的那一屏）还是旧结构，只是换了配色，
  可以按新的「工作台」语言重排
- 拖拽安装的确认弹窗、崩溃弹窗也还是旧结构，同样只换了配色
- 个性化还可以加「强调色单独选」（现在强调色固定赤陶）
- 背景图支持（用户自定义启动器背景）

---

**你的工作只有一个目标：让它更好看、更好用。**
后端稳定性是底线 —— 宁可 UI 朴素，也不要让用户丢数据。

祝顺利。
