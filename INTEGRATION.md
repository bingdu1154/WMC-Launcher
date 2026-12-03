# WMC 界面重构 · 接入与替换指南

> 本目录是「下载中心」与「运行环境」两个面板的完整前端实现（HTML / CSS / JS，零依赖、零框架）。
> 目标：**把你的旧页面整体换掉**，且不污染启动器其它页面。

---

## 0. 交付物清单

```
wmc-ui/
├── index.html                      # 独立预览页（浏览器直接打开即可看效果）
├── panels/
│   ├── download-center.html        # ← 复制这段 DOM 到你的页面
│   └── runtime-panel.html          # ← 同上
├── styles/
│   ├── wmc-tokens.css             # 设计令牌（颜色/字体/圆角/阴影/动效/纹理）
│   ├── wmc-primitives.css         # 通用组件（按钮/自定义下拉/徽标/状态/骨架屏/Toast/卡片）
│   ├── wmc-download-center.css    # 下载中心
│   ├── wmc-runtime-panel.css      # 运行环境
│   └── preview.css                 # 仅预览页用，接入时不要拷贝
├── scripts/
│   ├── wmc-dom.js                 # DOM/格式化工具（纯函数，可单测）
│   ├── wmc-bridge.js              # Electron IPC ↔ 渲染层 适配器（含 mock 兜底）
│   ├── wmc-mock-data.js           # 离线预览数据（含内联 SVG 封面）
│   ├── wmc-custom-select.js       # 自定义下拉组件（无原生 <select>）
│   ├── wmc-toast.js               # 通知浮层
│   ├── wmc-download-center.js     # 下载中心逻辑
│   ├── wmc-runtime-panel.js       # 运行环境逻辑
│   └── app.js                      # 仅预览页的装配示例
├── examples/
│   ├── preload.sample.js           # ← preload 参考实现（contextBridge 白名单）
│   └── main-handlers.sample.js     # ← 主进程 ipcMain.handle 参考实现
├── tools/check-ui.mjs              # 自检：静态一致性 + 纯逻辑单测（44 项）
└── INTEGRATION.md                  # 本文件
```

**全部依赖只有 4 个 CSS + 6 个 JS**（`wmc-dom / wmc-bridge / wmc-custom-select / wmc-toast` 是底座，
两个面板脚本各一个），没有任何 npm 包，也不需要打包器——直接把文件拷进你的渲染层目录即可。

---

## 1. 先看效果（30 秒）

```bash
# 直接用浏览器打开（会走内置模拟数据）
start wmc-ui/index.html
```

或用 Electron 快速验证：

```js
// 主进程里临时加一行
win.loadFile('wmc-ui/index.html');
```

预览页右上角可以切换「下载中心 / 运行环境」；
右下角会弹 Toast；控制台里 `wmcPanel.bridge.provider` 能看到每个能力最终由 IPC 还是 mock 提供。

---

## 2. 三种替换方式（按你现有架构选一种）

### 方式 A：原生 HTML/JS 渲染层（改动最小，推荐）

1. 把 `styles/wmc-*.css`（**不含 preview.css**）拷到你的样式目录，在页面 `<head>` 里按顺序引入：
   ```html
   <link rel="stylesheet" href="./styles/wmc-tokens.css" />
   <link rel="stylesheet" href="./styles/wmc-primitives.css" />
   <link rel="stylesheet" href="./styles/wmc-download-center.css" />
   <link rel="stylesheet" href="./styles/wmc-runtime-panel.css" />
   ```
2. 把 `panels/download-center.html`、`panels/runtime-panel.html` 的内容粘到你原来的 `#download-page` /
   `#runtime-page` 容器里（**整段替换旧 DOM**）。
3. 把 `scripts/` 拷进去，在渲染脚本里挂载：
   ```html
   <script type="module">
     import { createBridge } from './scripts/wmc-bridge.js';
     import { mountDownloadCenter } from './scripts/wmc-download-center.js';
     import { mountRuntimePanel } from './scripts/wmc-runtime-panel.js';

     const bridge = createBridge();               // 有 window.wmc 走 IPC，否则走 mock

     const dc = await mountDownloadCenter(document.querySelector('[data-wmc-dc]'), { bridge });
     const env = await mountRuntimePanel(document.querySelector('[data-wmc-env]'), { bridge });

     // 路由切换 / 窗口关闭时记得清理（下面第 8 节有说明）
     window.addEventListener('beforeunload', () => { dc.destroy(); env.destroy(); });
   </script>
   ```
4. 删掉旧页面的 JS 初始化（旧的下拉框、旧列表渲染），避免两套逻辑同时跑。

> 如果你的渲染层是 `file://` 直接加载（没开打包器），`<script type="module">` 依然可用，
> 但**必须**用 `type="module"`，普通 `<script>` 里写 `import` 会报错。

### 方式 B：Vue / React 组件

**Vue 3**（`panels/*.html` 的结构放进 `<template>`，动态部分交给挂载函数）：

```vue
<template>
  <div class="download-page">
    <!-- 直接把 panels/download-center.html 的内容粘进来（含 .wmc-scope 外层） -->
    <section class="wmc-dc" data-wmc-dc> … </section>
  </div>
</template>

<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { createBridge } from '@/wmc/scripts/wmc-bridge.js';
import { mountDownloadCenter } from '@/wmc/scripts/wmc-download-center.js';

const el = ref(null);
let panel = null;

onMounted(async () => {
  panel = await mountDownloadCenter(el.value.querySelector('[data-wmc-dc]'), { bridge: createBridge() });
});
onBeforeUnmount(() => panel?.destroy());
</script>
```

要点：`wmc-*` 脚本操作的是**真实 DOM**，所以组件不要用 `v-if` 频繁重建挂载点；
如果需要切换，请在 `onActivated` 重新 `mount`、`onDeactivated` 调 `destroy()`。

**React** 同理：`useRef` + `useEffect`，注意 `StrictMode` 下 `useEffect` 会执行两次，
务必在 cleanup 里调用 `panel.destroy()`（否则会出现两个下拉浮层）。

### 方式 C：iframe / `<webview>` 完全隔离（旧页面样式特别脏时）

```html
<iframe src="./wmc-ui/index.html" style="width:100%;height:100%;border:0" />
```

好处是 CSS/JS 100% 不互相影响；代价是要通过 `postMessage` 传递数据。
如果你只是被旧页面的全局样式污染困扰，更推荐方式 A + 第 5 节的 `@layer` 方案。

---

## 3. 主进程要补的 IPC（复制 examples 两个文件即可）

Electron 的安全模型要求 `contextIsolation: true` + `contextBridge` 白名单，所以：

1. `examples/preload.sample.js` → 放进你现有的 preload（或单独 require）。
   它把 `window.wmc` 暴露出来，方法名与面板期望的**入参形状**一一对应。
2. `examples/main-handlers.sample.js` → 在 `app.whenReady()` 后调一次：

   ```js
   const { registerWmcHandlers } = require('./main-handlers.sample.js');
   registerWmcHandlers({
     configStore:   你的配置模块,
     catalog:       你的资源目录模块,
     javaDetector:  你的 Java 检测模块,
     downloader:    你的下载队列模块,
     sources:       你的下载源模块,
   });
   ```

3. 每个依赖都是**可选**的：没传的部分会用内置默认实现（空列表 / 假进度），
   因此你可以先把界面接上，再逐个把接口替换成真实实现。

> 如果你的 IPC 名字不是 `wmc:xxx`，**不用改这两个示例**，只改
> `scripts/wmc-bridge.js` 顶部的 `IPC_MAP`（一个对象集中描述命名空间、方法路径、通道名与事件名）。
> 面板代码完全不知道这些名字。

---

## 4. 数据契约（面板用到的全部接口）

| 能力 | IPC 通道 | 入参 | 返回 |
| --- | --- | --- | --- |
| 读配置 | `wmc:config:get` | — | `{ javaPath, maxMemoryMb, minMemoryMb, downloadSource, downloadThreads, gameDir, verifyDownloads }` |
| 写配置 | `wmc:config:patch` | 部分配置对象 | 合并后的完整配置 |
| 下载源列表 | `wmc:sources:list` | — | `[{ value, label, desc }]` |
| 下载源测速 | `wmc:sources:test` | — | `[{ value, label, latencyMs }]`（不可达给 `-1`） |
| Java 列表 | `wmc:java:list` | `{ refresh?: boolean }` | `[{ id, name, version, vendor, path, arch, ok, reason? }]` |
| 系统信息 | `wmc:system:info` | — | `{ os, arch, cpuCount, totalMemMb, freeMemMb, launcherVersion, gameDir, gameDirWritable, paths }` |
| 分类 | `wmc:catalog:categories` | — | `[{ id, name, icon, count }]` |
| 搜索 | `wmc:catalog:search` | `{ category, source, query, sort, page, pageSize }` | `{ items, total, page, pageSize, hasMore }` |
| 选目录 | `wmc:shell:pick-directory` | `{ initial? }` | 路径 或 `null` |
| 打开目录 | `wmc:shell:open` | `{ path }` | `boolean` |
| 开始下载 | `wmc:download:start` | 资源对象 | `{ id }` |
| 取消下载 | `wmc:download:cancel` | `{ id }` | `boolean` |
| 下载进度（主→渲染） | `wmc:download:progress` | — | `{ id, itemId, title, progress: 0~1, receivedBytes, totalBytes, speedBytesPerSec?, state? }` |

`items[]` 元素形状（**这是卡片渲染的全部字段**）：

```jsonc
{
  "id": "mod-12",
  "category": "mod",            // vanilla | mod | modpack | datapack | resourcepack | shader | map | plugin
  "title": "匠魂工艺",
  "author": "墨白",
  "desc": "在保留原版平衡的前提下扩充玩法……",   // 卡片只显示 2 行
  "sourceId": "modrinth",       // curseforge | modrinth | official
  "sourceLabel": "Modrinth",
  "sourceClass": "modrinth",    // 角标配色：curseforge | modrinth | official
  "downloads": 1283947,
  "tags": ["forge", "1.20.1"],
  "updatedAt": 1730000000000,
  "cover": "https://…/cover.jpg", // 也接受 data:URI；缺失时自动显示兜底封面
  "installed": false,
  "sizeBytes": 18432000
}
```

---

## 5. 样式隔离：为什么不会影响启动器其它页面

三重保险，任选其一都够用：

1. **CSS `@layer`**：所有样式都在 `@layer wmc.tokens / wmc.components / wmc.panels` 里。
   未分层（unlayered）的旧样式**优先级高于**任何 layer —— 所以你的旧页面不会被新面板的样式覆盖；
   反过来，如果旧样式用 `!important` 或极高的选择器压住了面板，只需把面板放进更高优先级的语境：
   ```css
   /* 需要「新面板压过旧全局样式」时，在你的宿主样式里声明一次层级顺序 */
   @layer wmc.tokens, wmc.components, wmc.panels, wmc.preview;
   ```
2. **类名前缀**：面板里**只有 `.wmc-*` 类**，没有裸标签选择器（`button {}`、`input {}` 一个都没有）。
   自检脚本会强制这条规则（`tools/check-ui.mjs` → B 组），所以以后加样式也不会破功。
3. **作用域容器**：所有面板都必须套在 `.wmc-scope` 里，设计令牌（CSS 变量）只在这一层声明。
   下拉浮层会被挂到 `document.body`（避免被父级 `overflow` 裁切），因此它自带 `.wmc-scope`
   类以继承变量 —— 这是唯一出现在作用域容器外的节点。

旧页面清理清单：删掉旧的下拉框样式、旧的列表样式、旧的 `#download-page .card {...}` 之类规则，
以及旧的 `new SomeSelect()` 初始化代码。**保留**字体、滚动条、窗口拖拽等全局规则。

---

## 6. 字体：确保是宋体

`wmc-tokens.css` 里的字体链是：

```css
--wmc-font-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", "STSong", "Times New Roman", serif;
```

- **Windows**：自带 `SimSun`（宋体），实测本机 `C:\Windows\Fonts\simsun.ttc` 存在 → 无需任何操作。
- **macOS**：自带 `Songti SC` → 无需操作。
- **Linux / 想统一视觉**：装一次思源宋体即可（二选一）：
  ```bash
  # 1) 系统安装（推荐）
  sudo apt install fonts-noto-cjk     # Debian/Ubuntu
  # 2) 或项目内置：把 NotoSerifSC-Regular.woff2 放到 assets/fonts/，然后在 tokens 里加：
  ```
  ```css
  @layer wmc.tokens {
    @font-face {
      font-family: "Noto Serif SC";
      src: url("../assets/fonts/NotoSerifSC-Regular.woff2") format("woff2");
      font-weight: 400;
      font-display: swap;
    }
  }
  ```
  说明：`@font-face` 必须在 layer 内或用唯一名字，避免和其它页面的字体定义冲突；
  inset 字体文件会随 Electron 打包进 `asar`，用相对路径即可（不要用绝对 `file://`）。

---

## 7. 交互与性能实现点

| 要求 | 实现位置 | 做法 |
| --- | --- | --- |
| 触底加载 | `wmc-download-center.js` | `IntersectionObserver` 监听网格尾部哨兵（`rootMargin: 320px`）；不支持时自动退化为「加载更多」按钮 |
| 分页 | 同上 | `pageSize`（默认 24）随 `search` 传给主进程；`hasMore` 控制是否继续 |
| 请求竞态 | 同上 | `requestToken` 作废旧响应，快速切分类/搜索不会「闪回旧数据」 |
| 骨架屏 | `wmc-download-center.js` + primitives.css | 列表加载时先渲染 8 张同尺寸骨架卡；封面另有独立骨架（`.wmc-mod__coverSkeleton`），图片 `onload` 后 `.is-loaded` 淡入 |
| 长列表开销 | download-center.css | `content-visibility: auto` + `contain-intrinsic-size`，视口外卡片跳过渲染（Chromium 支持，Electron 即 Chromium） |
| 悬停动效 | download-center.css | `translateY(-3px)` + `--wmc-sh-lift` + 金色发光环，全部走 CSS 过渡，无 JS |
| 键盘可达 | `wmc-custom-select.js` | ↑↓ / Enter / Space / Esc / Home / End / 首字母跳跃；`role=combobox + listbox` + `aria-activedescendant` |
| 内存条 | `wmc-runtime-panel.js` | 自绘步进器（±512MB）+ 金色进度条；超过安全上限变朱砂红 |
| 卸载清理 | 两个面板的 `destroy()` | 断开 IntersectionObserver、解绑所有事件、销毁下拉、清空 DOM —— 路由来回切换不会泄漏 |

---

## 8. 自检工具

```bash
node tools/verify-all.mjs           # 一键：静态自检 + 渲染校验（自动找本机 Edge/Chrome）+ 出截图
node tools/check-ui.mjs             # 静态自检（44 项，无需浏览器）
node tools/check-ui.mjs --verbose   # 打印每一项
node tools/verify-all.mjs --render  # 只跑渲染校验（62 项，需要 Chromium）
```

- **静态自检**（`check-ui.mjs`）：不需要浏览器，检查结构一致性 + 纯逻辑（分页/筛选/格式化/内存与 Java 判定）。
- **渲染校验**（`verify-render.html` + `parse-render-report.mjs`）：用**无头 Chromium 真的把面板渲染一遍**，
  再读回**计算样式、几何尺寸、CSSOM 规则、动画名**做断言——例如「网格实际是 4 列」「获取按钮的计算背景色
  确实是 `rgb(193, 54, 46)`」「下拉浮层的父节点确实是 `BODY` 且 `position: fixed`」。
  这一步能抓住纯静态检查抓不到的问题，也会把 `download-center.png / dropdown-open.png / runtime.png`
  三张截图写到 `.verify/` 供人工复核。
  另有两个 URL 参数可用于深链与截图自动化：`?panel=runtime`、`?open=source|sort`。

它检查的东西（这些也正是最容易改坏的地方）：

- **A 逻辑**：分页不重叠、来源/关键字筛选、排序、封面生成、内存与 Java 判定、mock 桥接全链路
- **B CSS**：每个选择器必须以 `.wmc-` 开头；括号配平；`var()` 引用的变量都已定义；字体链含 SimSun；金/朱砂取值正确
- **C 一致性**：HTML 用到的类名都有样式；JS 动态生成的类名都有样式；`data-wmc-*` 挂载点齐全；**两个面板片段与 index.html 不漂移**
- **D 硬性规范**：不许出现 `<select>` 与 `input[type=range]`；网格必须是 `auto-fill + minmax`；卡片必须有角标/两行简介/下载量/获取按钮；必须有骨架屏与渐显；悬停必须有上浮+阴影+金边；下拉必须有展开动画与键盘支持；分类选中态必须卷轴+印章；运行环境必须三色状态
- **E 引用**：`index.html` 引用的文件都存在；`examples/*` 语法可解析；**preload 与 main 的通道名一一对应**

> 建议把它挂到你的 `npm run lint` 或 CI 上，改样式/改字段后跑一遍，能挡住绝大多数「改完白屏」。

### 8.1 这两套自检在本次交付中抓出的真实缺陷

留着这段是为了说明「为什么要给 UI 也建自检」——下面这两个 bug 用肉眼和纯静态检查都不容易发现：

| 缺陷 | 症状 | 根因 | 修复 |
| --- | --- | --- | --- |
| 封面永不显示 | 卡片一直停在骨架屏，或退回兜底首字；`<img>` 全被移除 | 生成封面时把换行连同**后面的空格**一起删了，跨行的 SVG 属性被粘成 `serif"font-size="104"` → 浏览器判定 XML 非法 → 触发 `error` | 换行折成**一个空格**（`svg.replace(/\s*\n\s*/g, ' ')`），并在静态自检里加了「属性之间必须有空白」的回归断言 |
| 封面 `src` 从未赋值 | 同上（两处叠加，症状一致） | `createCard()` 里创建了 `<img>` 却忘了 `img.src = item.cover` | 补上赋值，并处理「后端没给封面」时直接走兜底；渲染校验里加了「≥80% 封面已加载」「骨架全部让位」两条断言 |

渲染校验还立刻暴露了一个**启动期崩溃**：`Cannot access 'onReset' before initialization`
（`cleanups.push(...)` 写在 `const onReset` 之前，踩了 TDZ），导致运行环境面板整个挂不上——
在浏览器里表现为「面板白屏」，而语法/一致性检查完全看不出来。

---

## 8.2 任务 1 交付说明（全局框架 + 左侧导航 + 首页）

**本次新增的文件**

| 文件 | 作用 |
| --- | --- |
| `app.html` | 应用入口：外壳（导航 + 顶栏 + 页面宿主）+ 首页骨架模板 `<template data-wmc-template="home">` |
| `panels/shell-nav.html` | 外壳片段（可直接粘到你现有渲染页） |
| `panels/home-dashboard.html` | 首页骨架片段 |
| `styles/wmc-shell.css` | 外壳：深红导航、祥云山峦暗纹、金印章、用户组件、顶部栏、**两行页目标题**、占位卡 |
| `styles/wmc-home.css` | 首页：Banner 渐变、灯笼铜钱、六宫格、推荐区、运势挂件 |
| `scripts/wmc-shell.js` | 导航数据与路由（`NAV_GROUPS` / `PAGE_META` / `createShell`） |
| `scripts/wmc-home.js` | 首页数据装配（`mountHome`） |
| `scripts/app-shell.js` | 引导：建桥 → 注入图标 → 建壳 → 注册页面 → 进入首页（支持 `?page=` 深链） |

**全局规范落地位置**

| 规范 | 位置 |
| --- | --- |
| 宣纸白 `#F9F4E8` / 朱砂红 `#C04851` / 金 `#D4AF37` | `wmc-tokens.css`（自检会断言这三个值） |
| 全局宋体（`SimSun` 优先） | `--wmc-font-serif: "SimSun","Songti SC","Noto Serif SC",…,serif`（自检断言 SimSun 必须排第一） |
| 页目标题两行（金色大写英文 + 大号黑宋体中文） | `.wmc-pageTitle__en` / `.wmc-pageTitle__cn`；HTML 挂载点 `[data-wmc-title-en]` / `[data-wmc-title-cn]`，切页时由 `createShell` 按 `PAGE_META` 自动更新 |
| 左侧导航深红 + 祥云山峦暗纹 | `--wmc-nav-bg-*` + `--wmc-nav-pattern`（内联 SVG），`.wmc-app__nav::before` 平铺 |
| 金印章 Logo「W」 | `.wmc-nav__seal` + `wmc-nav__brandName/Pinyin` |
| 两组菜单 + 角标 | `NAV_GROUPS`（开始 / 资源中心），角标 `MOD` / `PACK` / `RP` |
| 选中态金边高亮 | `.wmc-nav__item--active { border-left-color: var(--wmc-gold) }` |
| 左下角用户组件 | `.wmc-nav__user`（金边圆角框 + 云纹 `--wmc-cloud-pattern`）+ 金头像 + 状态点 + 版本号 |
| 顶栏搜索 / 齿轮 / 窗口按钮 | `.wmc-topbar__*` / `.wmc-winbtn*`，挂载点 `[data-wmc-search]` `[data-wmc-gear]` `[data-wmc-win=…]` |
| Banner（红→暗红 + 山峦云纹 + 灯笼铜钱 + 金色启动按钮 + 状态栏） | `.wmc-banner*` / `.wmc-lantern*` / `.wmc-coin*` / `.wmc-launchBtn` / `.wmc-banner__chip` |
| 六宫格快捷入口（米白底 + 细金边） | `.wmc-home__quick`（6 列）+ `.wmc-quick*`，数据来自 `bridge.quickEntries()` |
| 底部「左推荐 / 右运势」 | `.wmc-home__bottom { grid-template-columns: minmax(0,1fr) 268px }`，推荐流复用 `createResourceCard()` |

**已经能点的东西（供你测试时对照）**

1. 左侧 6 个菜单项任意切换：页目标题两行会跟着变，未实现的页面显示「任务 X 待开发」占位卡（不是死链）。
2. 顶部搜索框输入后回车 → 提示「全局搜索将在任务 3 接入」。
3. 齿轮按钮 → 直接跳到「启动器设置」（任务 4 占位页）。
4. 三个窗口按钮 → 已接 `bridge.windowControls`，浏览器预览里只提示一次，装进 Electron 后生效。
5. 左下角用户组件 → 提示「账户中心将在任务 5 实现」。
6. 金色「启动游戏」→ 走 `bridge.launchGame()`，mock 下**不会假装成功**，会明确告诉你需要接入主进程。
7. 六宫格任一格 → 路由到对应页面；推荐流的「获取」按钮会真的跑起 mock 下载进度条。
8. 右下角运势挂件按当天日期确定性生成（同一天刷新结果不变）。

**待接线的 IPC（三个）**：`wmc:window:*`（无边框窗口三键）、`wmc:game:launch`、`wmc:account:get`；
`examples/preload.sample.js` 与 `examples/main-handlers.sample.js` 已经补齐这三个通道与参考实现。
任务 2~5 的页面只需在 `app-shell.js` 里各加一行 `shell.addPage(id, …)`。

---

## 9. 常见坑

| 现象 | 原因与处理 |
| --- | --- |
| 下拉浮层被卡片/滚动区裁掉 | 不应该发生（浮层挂在 `body` 并 `position: fixed`）。若你改成了内联浮层，父级 `overflow: hidden` 会裁切 |
| 双击 index.html 时 `fetch` 报 CORS | 本方案**不使用 fetch**（面板骨架直接写在 HTML 里）。如果你自己加了 `fetch('./panels/x.html')`，请改回内联或走 IPC |
| 打包后字体/封面 404 | 用 `path.join(__dirname, ...)` / 相对路径；asar 内的资源要用 `app.asar` 兼容路径，或把字体放 `extraResources` |
| 面板出现两次 / 下拉有两个浮层 | React `StrictMode` 或路由重复 mount → 必须在 cleanup 里 `panel.destroy()` |
| 宋体没生效 | 检查是否被旧页面的 `font-family` 全局规则压过；面板的字体的作用域是 `.wmc-scope`，若旧规则写了 `body * { font-family: ... }`，把它删掉或加 `:not(.wmc-scope *)` |
| 图片一直空白 | 若 `cover` 为空字符串，卡片会走兜底封面；若你的 CSP 限制了 `img-src`，需要把封面域名（`https://media.forgecdn.net` 等）加进 `img-src` |
| 状态色不对 | 运行环境的三色判定在 `memoryAdvice()` / `javaAdvice()` 两个纯函数里，阈值可在 `wmc-runtime-panel.js` 顶部调整 |

---

## 10. 与设计要求逐条对照

| 设计要求 | 落地位置 |
| --- | --- |
| 全局宋体 / 思源宋体 | `wmc-tokens.css` 的 `--wmc-font-serif`（含 SimSun + Songti SC 兜底） |
| 下载源不要原生下拉、微圆角 + 极细金边 + 宣纸白 + 平滑展开 | `wmc-primitives.css` 的 `.wmc-select*`（`#FBF8F0` + `rgba(212,175,55,.45)` + `cubic-bezier` 展开） |
| 抛弃单列长条，改 3~4 列卡片网格 | `wmc-download-center.css` 的 `.wmc-dc__grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(var(--wmc-card-min), 1fr)) }` |
| 左侧 8 类分类 + 选中态「朱砂印章 / 金边卷轴」 | `.wmc-dc__cat--active`（金色左竖线 + 卷轴轴头伪元素）+ `.wmc-dc__seal`（朱砂印章，−5° 旋转） |
| 卡片：封面 / 角标 / 标题作者简介 / 底部下载量与获取按钮 | `createCard()` + `.wmc-mod__*` 系列 |
| 简介 2 行省略 | `.wmc-mod__desc { -webkit-line-clamp: 2 }` |
| 获取按钮朱砂红、悬停金边加深 | `.wmc-btn--primary:hover { border-color: var(--wmc-gold); box-shadow: 0 0 0 2px var(--wmc-gold-glow) }` |
| 悬停上浮 + 阴影加深 + 边框微发光 | `.wmc-mod:hover` |
| 运行环境改分组卡片 + 标签灰/值深 + 三色状态 | `wmc-runtime-panel.js` 的 `makeRow/group` + `.wmc-env__value.is-ok/is-gold/is-warn` |
| 运行环境的下载源下拉与上方统一 | 同一份 `CustomSelect`，同一份 `.wmc-select*` 样式 |
| 触底加载 / 分页 | `IntersectionObserver` + 「加载更多」+ `pageSize` |
| 骨架屏 / 渐显 | `.wmc-skeleton` + `.wmc-mod__img.is-loaded` |
| CSS 模块化、不影响其它页面 | `@layer` + `.wmc-` 前缀 + `.wmc-scope` 容器（自检强制） |

---

## 11. 下一步建议

1. 先按方式 A 接上界面，让两个面板**跑在 mock 数据**上确认视觉；
2. 再用 `examples/` 把 `config / catalog / java / download` 四个接口换成你的真实实现；
3. 把「下载中心」旧页面的 CSS/JS 删除，并在 `check-ui.mjs` 里加一条「禁止旧类名」的规则，防止回潮；
4. 如需「资源详情页 / 安装向导」，复用 `.wmc-card`、`.wmc-btn`、`CustomSelect`、`toast` 即可，无需新增样式体系。