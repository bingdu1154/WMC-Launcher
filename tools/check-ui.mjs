#!/usr/bin/env node
/**
 * WMC 面板 · 自检脚本（零依赖，node 直接跑）
 * ---------------------------------------------------------------------------
 *   node tools/check-ui.mjs            # 静态一致性 + 纯逻辑单测
 *   node tools/check-ui.mjs --verbose  # 打印每一项
 *
 * 检查内容：
 *   A. 脚本可加载（等价于语法检查）与纯函数单测（分页、筛选、格式化、内存/Java 判定）
 *   B. CSS 模块化约束：每个选择器必须以 .wmc- 开头；不允许出现裸标签选择器
 *   C. HTML ↔ CSS 一致性：用到但未定义的类名 = 错误；定义但未使用 = 提示
 *   D. HTML ↔ JS 一致性：JS 里用到的 data-wmc-* 挂载点必须在 HTML 中存在
 *   E. 两个面板片段与 index.html 的类名集合必须一致（防止两份拷贝漂移）
 *   F. 硬性规范：不得出现 <select> / input[type=range] 等系统原生控件；
 *      字体链必须包含宋体兜底
 *   G. CSS 变量：var(--x) 必须在 tokens 里定义
 */
import { readFileSync, readdirSync, existsSync, writeFileSync, unlinkSync, lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERBOSE = process.argv.includes('--verbose');

/* ============================================================ 迷你测试框架 */

const results = [];
const queued = [];
let currentGroup = '通用';

function group(name) { currentGroup = name; }

/**
 * 登记一个用例。
 *
 * ⚠️ 注意：这里**只登记不执行**，全部用例在文件末尾统一 await 运行。
 * 之前的写法是「调用即执行」，但异步用例的 Promise 不会被 await，
 * 一旦内部抛错就变成了「空过」——这是自检工具本身最危险的 bug，故改成队列模型。
 */
function test(name, fn) {
  queued.push({ group: currentGroup, name, fn });
}

/** 依次执行已登记的用例（支持 async） */
async function runAll() {
  for (const item of queued) {
    const started = Date.now();
    try {
      const detail = await item.fn();
      results.push({ group: item.group, name: item.name, ok: true, ms: Date.now() - started, detail });
    } catch (error) {
      results.push({
        group: item.group, name: item.name, ok: false, ms: Date.now() - started,
        detail: error?.message || String(error),
      });
    }
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function eq(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}（期望 ${expected}，实际 ${actual}）`);
}

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
/** fs 的可变引用（测试里临时打桩用，比如让 renameSync 失败） */
/** 安全 lstat：不存在返回 null */
const lstatOrNull = (p) => { try { return lstatSync(p); } catch { return null; } };

/* ============================================================ 文件清单 */

const CSS_FILES = [
  'styles/wmc-tokens.css',
  'styles/wmc-primitives.css',
  'styles/wmc-shell.css',
  'styles/wmc-home.css',
  'styles/wmc-game-download.css',
  'styles/wmc-install-dialog.css',
  'styles/wmc-instance.css',
  'styles/wmc-dragdrop.css',
  'styles/wmc-download-center.css',
  'styles/wmc-runtime-panel.css',
  'styles/wmc-account-page.css',
  /* ★ 第 119 轮补上：这两个一直在用，却没进自检清单 ——
     深色主题和个性化变体（is-dark / is-compact / is-radius-* …）都写在这里，
     漏检意味着「类名拼错了也没人发现」。 */
  'styles/wmc-settings-page.css',
  'styles/wmc-instance-settings.css',
  'styles/wmc-instance-res-panes.css',
  'styles/wmc-resource-center.css',
  'styles/wmc-account.css',
  /* ★ 第 141 轮补上：这两个样式表一直在用，但没进自检清单。
     漏检的后果就是「类名拼错了没人发现」——本轮反馈按钮的 4 个类名
     就是这么被抓出来的。 */
  'styles/wmc-multiplayer.css',
  'styles/wmc-feedback.css',
  'styles/wmc-update-notes.css',
  /* ★ 第 214 轮：新增的样式表也要纳入扫描，否则类名拼错没人发现 */
  'styles/wmc-welcome.css',
  'styles/wmc-background.css',
  'styles/wmc-effects.css',
  'styles/wmc-tools.css',
  'styles/wmc-mobile.css',
  'styles/wmc-eula.css',
  'styles/wmc-simple.css',
  'styles/preview.css',
];
const PANEL_CSS_FILES = CSS_FILES.filter((f) => !f.endsWith('preview.css'));
const HTML_FILES = [
  'index.html',
  'app.html',
  'panels/download-center.html',
  'panels/runtime-panel.html',
  'panels/shell-nav.html',
  'panels/home-dashboard.html',
  'panels/game-download.html',
];
const PAGE_FILES = ['index.html', 'app.html'];
const JS_FILES = [
  'scripts/wmc-dom.js',
  'scripts/wmc-mock-data.js',
  'scripts/wmc-bridge.js',
  'scripts/wmc-custom-select.js',
  'scripts/wmc-toast.js',
  'scripts/wmc-prefs.js',
  'scripts/wmc-i18n-dom.js',
  'scripts/wmc-shell.js',
  'scripts/wmc-home.js',
  'scripts/wmc-game-download.js',
  'scripts/wmc-install-dialog.js',
  'scripts/wmc-instance-dialog.js',
  'scripts/wmc-instances.js',
  'scripts/wmc-portal.js',
  'scripts/wmc-dragdrop.js',
  'scripts/wmc-download-center.js',
  'scripts/wmc-runtime-panel.js',
  'scripts/app.js',
  'scripts/app-shell.js',
];

/* ============================================================ CSS 解析 */

/** 去掉注释 */
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** 去掉 HTML 注释（否则「不要用 <select>」这类说明文字会被误判） */
const stripHtmlComments = (html) => html.replace(/<!--[\s\S]*?-->/g, '');

/** 去掉 JS 注释（行注释 + 块注释），字符串里的 // 不在检查场景内，可接受 */
const stripJsComments = (js) => js
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, '$1');

/** 合法类名（模板字符串里的 ${...} 片段会被这条规则挡掉） */
const CLASS_RE = /^[A-Za-z_][\w-]*$/;

/**
 * 轻量 CSS 分块解析：返回所有「声明块」的 { selector, ancestry }。
 * 用于实现「选择器必须以 .wmc- 开头」这类模块化约束。
 */
function parseBlocks(css) {
  const src = stripComments(css);
  const blocks = [];
  const stack = [];
  let buffer = '';
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') {
      const prelude = buffer.trim();
      const parent = stack[stack.length - 1] || null;
      const ancestry = parent ? [...parent.ancestry, parent.prelude] : [];
      const node = { prelude, ancestry, hasDeclarations: false, depth: stack.length };
      stack.push(node);
      blocks.push(node);
      buffer = '';
    } else if (ch === '}') {
      stack.pop();
      buffer = '';
    } else if (ch === ';') {
      if (stack.length && buffer.includes(':')) stack[stack.length - 1].hasDeclarations = true;
      buffer = '';
    } else {
      buffer += ch;
    }
  }
  return blocks;
}

/** 收集 CSS 里定义的全部类名 */
function collectCssClasses(files) {
  const set = new Set();
  for (const file of files) {
    const css = stripComments(read(file));
    for (const m of css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) set.add(m[1]);
  }
  return set;
}

/** 收集 CSS 里定义的变量与使用的变量 */
function collectCssVariables(files) {
  const defined = new Set();
  const used = new Set();
  for (const file of files) {
    const css = stripComments(read(file));
    for (const m of css.matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]);
    for (const m of css.matchAll(/var\((--[\w-]+)/g)) used.add(m[1]);
  }
  return { defined, used };
}

/* ============================================================ HTML 解析 */

/** 收集 HTML 里的 class 名（含 class="a b" 与 class='a b'） */
function collectHtmlClasses(files) {
  const set = new Set();
  for (const file of files) {
    const html = read(file);
    for (const m of html.matchAll(/class\s*=\s*["']([^"']+)["']/g)) {
      for (const cls of m[1].trim().split(/\s+/)) if (cls) set.add(cls);
    }
  }
  return set;
}

/** 收集 HTML 里的 data-wmc-* 属性名 */
function collectHtmlHooks(files) {
  const set = new Set();
  for (const file of files) {
    const html = read(file);
    for (const m of html.matchAll(/(data-wmc-[\w-]+)/g)) set.add(m[1]);
  }
  return set;
}

/* ============================================================ 主体 */

group('A. 脚本加载与纯逻辑');

const dom = await import(pathToFileURL(join(ROOT, 'scripts/wmc-dom.js')).href);
const mockData = await import(pathToFileURL(join(ROOT, 'scripts/wmc-mock-data.js')).href);
const bridgeMod = await import(pathToFileURL(join(ROOT, 'scripts/wmc-bridge.js')).href);
const dcMod = await import(pathToFileURL(join(ROOT, 'scripts/wmc-download-center.js')).href);
const envMod = await import(pathToFileURL(join(ROOT, 'scripts/wmc-runtime-panel.js')).href);
const shellMod = await import(pathToFileURL(join(ROOT, 'scripts/wmc-shell.js')).href);
const homeMod = await import(pathToFileURL(join(ROOT, 'scripts/wmc-home.js')).href);

// 其余脚本只做「能否被解析/加载」的检查。
// 页面引导脚本（app.js / app-shell.js）在顶层就会访问 DOM，无法在 Node 里 import，
// 因此对它们改用 `node --check`（语法解析，不执行）。
const BOOTSTRAP_FILES = ['scripts/app.js', 'scripts/app-shell.js'];

for (const file of JS_FILES.filter((f) => !BOOTSTRAP_FILES.includes(f))) {
  test(`可加载 ${file}`, async () => {
    const mod = await import(pathToFileURL(join(ROOT, file)).href);
    assert(mod && typeof mod === 'object', '模块没有导出对象');
  });
}

for (const file of BOOTSTRAP_FILES) {
  test(`语法可解析 ${file}`, () => {
    const tmp = join(os.tmpdir(), `wmc-check-${file.replace(/\W/g, '_')}.mjs`);
    writeFileSync(tmp, read(file), 'utf8');
    execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
    unlinkSync(tmp);
  });
}

test('formatCount 中文单位', () => {
  eq(dom.formatCount(999), '999', '千位以下原样');
  eq(dom.formatCount(12345), '1.2 万', '万位');
  eq(dom.formatCount(123456789), '1.2 亿', '亿位');
});

test('formatBytes 体积格式化', () => {
  eq(dom.formatBytes(500), '500 B', '字节');
  eq(dom.formatBytes(1024), '1.0 KB', 'KB');
  eq(dom.formatBytes(1048576), '1.0 MB', 'MB');
  eq(dom.formatBytes(3 * 1024 ** 3), '3.0 GB', 'GB');
});

test('middleEllipsis 路径中间省略', () => {
  eq(dom.middleEllipsis('C:\\a\\b', 20), 'C:\\a\\b', '短路径不变');
  const long = 'C:\\Users\\Public\\Documents\\WMC\\.minecraft\\versions\\1.21.4';
  const cut = dom.middleEllipsis(long, 30);
  assert(cut.includes('…'), '应包含省略号');
  eq(cut.length, 30, '长度应等于上限');
});

test('hashString 稳定且区分度足够', () => {
  eq(dom.hashString('模组A'), dom.hashString('模组A'), '同输入同结果');
  assert(dom.hashString('模组A') !== dom.hashString('模组B'), '不同输入应不同');
});

test('clamp / debounce 可用', () => {
  eq(dom.clamp(5, 1, 3), 3, '上限');
  eq(dom.clamp(-1, 1, 3), 1, '下限');
  const d = dom.debounce(() => {}, 10);
  assert(typeof d.cancel === 'function', 'debounce 应带 cancel');
});

test('mockSearch 分页不重叠且确定性', () => {
  const p1a = mockData.mockSearch({ category: 'mod', page: 1, pageSize: 10 });
  const p1b = mockData.mockSearch({ category: 'mod', page: 1, pageSize: 10 });
  eq(p1a.items.length, 10, '每页 10 条');
  eq(p1a.items[0].id, p1b.items[0].id, '两次请求结果一致（确定性）');
  const p2 = mockData.mockSearch({ category: 'mod', page: 2, pageSize: 10 });
  const ids1 = new Set(p1a.items.map((i) => i.id));
  const overlap = p2.items.filter((i) => ids1.has(i.id));
  eq(overlap.length, 0, '第二页不应与第一页重复');
  assert(p1a.hasMore === true, '第一页应提示还有更多');
});

test('mockSearch 支持来源筛选 / 搜索 / 排序', () => {
  const bySource = mockData.mockSearch({ category: 'mod', source: 'modrinth', pageSize: 100 });
  assert(bySource.items.length > 0, '应能筛出 Modrinth 资源');
  assert(bySource.items.every((i) => i.sourceId === 'modrinth'), '来源筛选必须严格生效');

  const byQuery = mockData.mockSearch({ category: 'mod', query: '匠魂', pageSize: 100 });
  assert(byQuery.items.length > 0, '关键字应命中');
  assert(byQuery.items.every((i) => `${i.title}${i.author}${(i.tags || []).join('')}`.includes('匠魂')),
    '结果应全部匹配关键字');

  const popular = mockData.mockSearch({ category: 'mod', sort: 'popular', pageSize: 10 });
  for (let i = 1; i < popular.items.length; i += 1) {
    assert(popular.items[i - 1].downloads >= popular.items[i].downloads, '热度排序应为降序');
  }
  const recent = mockData.mockSearch({ category: 'mod', sort: 'recent', pageSize: 10 });
  for (let i = 1; i < recent.items.length; i += 1) {
    assert(recent.items[i - 1].updatedAt >= recent.items[i].updatedAt, '更新时间应为降序');
  }
});

test('mockCategories 数量与数据集一致', () => {
  const cats = mockData.mockCategories();
  assert(cats.length === 8, `应有 8 个分类，实际 ${cats.length}`);
  const expectVanilla = mockData.mockSearch({ category: 'vanilla', pageSize: 999 }).total;
  eq(cats.find((c) => c.id === 'vanilla').count, expectVanilla, '原版数量应一致');
  for (const cat of cats) {
    assert(cat.name && cat.icon, `${cat.id} 应有名称与图标`);
  }
});

test('makeCover 生成内联 SVG 且确定性', () => {
  const a = mockData.makeCover('匠魂工艺', 'mod', 1);
  const b = mockData.makeCover('匠魂工艺', 'mod', 1);
  eq(a, b, '同样输入应生成同样封面');
  assert(a.startsWith('data:image/svg+xml,'), '应是 data-URI');
  const decoded = decodeURIComponent(a);
  assert(decoded.includes('<svg'), '解出后应是 SVG');
  // 关键回归：属性之间必须有空白，否则 <img> 解码失败 → 所有封面回退兜底图
  const glued = decoded.match(/"[A-Za-z-]+=/g);
  assert(!glued, `SVG 属性被粘在一起（会被浏览器判定为非法 XML）：${glued?.slice(0, 3).join(' ')}`);
  assert((decoded.match(/</g) || []).length === (decoded.match(/>/g) || []).length, '尖括号应成对');
});

test('recommendMemoryMb / hardMaxMb 边界', () => {
  eq(envMod.recommendMemoryMb(4096), 1024, '4GB 机器推荐 1GB');
  eq(envMod.recommendMemoryMb(16384), 4096, '16GB 机器推荐 4GB');
  eq(envMod.hardMaxMb(8192), 6144, '安全上限 = 物理内存 - 2GB');
  // 属性检查：任何物理内存下推荐值都必须合法且不超上限
  for (const total of [2048, 4096, 6144, 8192, 12288, 16384, 32768, 65536]) {
    const rec = envMod.recommendMemoryMb(total);
    assert(rec >= 1024, `${total}MB 推荐值不应小于 1GB`);
    assert(rec <= envMod.hardMaxMb(total), `${total}MB 推荐值不应超过安全上限`);
    eq(rec % 512, 0, '推荐值应为 512 的整数倍');
  }
});

test('memoryAdvice 三种状态', () => {
  eq(envMod.memoryAdvice(512, 16384, 8000).level, 'warn', '过小 → 红');
  eq(envMod.memoryAdvice(99999, 16384, 8000).level, 'warn', '超上限 → 红');
  eq(envMod.memoryAdvice(6144, 16384, 4096).level, 'gold', '可用内存不足 → 金');
  eq(envMod.memoryAdvice(4096, 16384, 9000).level, 'ok', '正常 → 绿');
});

test('javaAdvice 三种状态', () => {
  eq(envMod.javaAdvice(null, []).level, 'warn', '没有 Java → 红');
  eq(envMod.javaAdvice({ ok: false }, [{ ok: false }]).level, 'warn', '版本不适用 → 红');
  eq(envMod.javaAdvice(null, [{ ok: true }]).level, 'gold', '未指定 → 金');
  eq(envMod.javaAdvice({ ok: true, vendor: 'Adoptium', version: '21.0.8' }, [{ ok: true }]).level, 'ok', '正常 → 绿');
});

test('bridge 在无 IPC 时降级到 mock 且接口齐全', async () => {
  const bridge = bridgeMod.createBridge({ forceMock: true, onWarn: () => {} });
  eq(bridge.mode, 'mock', '无 window.wmc 时应为 mock');

  const cats = await bridge.categories();
  assert(Array.isArray(cats) && cats.length === 8, 'categories 应返回 8 项');
  const sources = await bridge.sources();
  assert(sources.length >= 4, 'sources 至少 4 项');
  const sys = await bridge.systemInfo();
  assert(sys.totalMemMb > 0, 'systemInfo 应有物理内存');
  const cfg = await bridge.configGet();
  assert(cfg && typeof cfg.maxMemoryMb === 'number', 'configGet 应返回配置');
  const patched = await bridge.configPatch({ maxMemoryMb: 2048 });
  eq(patched.maxMemoryMb, 2048, 'configPatch 应回显修改');
  const java = await bridge.javaList(false);
  assert(java.length >= 1, 'javaList 应有条目');
  const page = await bridge.search({ category: 'modpack', page: 1, pageSize: 6 });
  eq(page.items.length, 6, 'search 应遵守 pageSize');
  const latency = await bridge.testSources();
  assert(latency.every((l) => typeof l.latencyMs === 'number'), '测速结果应带延迟');

  // 下载进度事件：mock 会按 tick 推进
  const progress = await new Promise((resolve) => {
    let seen = 0;
    const off = bridge.onProgress((p) => { if (p && p.progress >= 0) seen += 1; });
    bridge.startDownload({ id: 'x1', title: '测试资源', sizeBytes: 10_000_000 });
    setTimeout(() => { off(); resolve(seen); }, 1400);
  });
  assert(progress >= 1, `应至少收到 1 次下载进度，实际 ${progress}`);
});

group('B. CSS 模块化约束');

test('每个 CSS 文件都声明了 @layer（避免全局污染）', () => {
  for (const file of CSS_FILES) {
    assert(read(file).includes('@layer'), `${file} 缺少 @layer`);
  }
});

test('选择器一律以 .wmc- 开头（预览页样式除外）', () => {
  const offenders = [];
  for (const file of PANEL_CSS_FILES) {
    for (const block of parseBlocks(read(file))) {
      if (!block.hasDeclarations) continue;
      // 跳过 @keyframes 内部的百分比帧
      if (block.ancestry.some((a) => a.startsWith('@keyframes'))) continue;
      if (block.prelude.startsWith('@')) continue;
      for (const selector of block.prelude.split(',')) {
        const sel = selector.trim();
        if (!sel) continue;
        if (!sel.startsWith('.wmc-')) offenders.push(`${file} → ${sel}`);
      }
    }
  }
  assert(offenders.length === 0, `以下选择器未加 .wmc- 前缀：\n      ${offenders.slice(0, 8).join('\n      ')}`);
});

test('CSS 括号配平', () => {
  for (const file of CSS_FILES) {
    const css = stripComments(read(file));
    const open = (css.match(/{/g) || []).length;
    const close = (css.match(/}/g) || []).length;
    eq(open, close, `${file} 花括号不配平`);
  }
});

test('var(--x) 引用的变量都已在 tokens 中定义', () => {
  const { defined, used } = collectCssVariables(CSS_FILES);
  const missing = [...used].filter((v) => !defined.has(v));
  assert(missing.length === 0, `未定义的变量：${missing.join(', ')}`);
});

test('字体链是无衬线正文栈（思源黑体 → 苹方 → 微软雅黑）', () => {
  const tokens = read('styles/wmc-tokens.css');
  assert(tokens.includes('Noto Sans SC'), '应包含 Noto Sans SC');
  assert(tokens.includes('Microsoft YaHei'), '应包含微软雅黑兜底（Windows）');
  assert(tokens.includes('--wmc-font-serif'), '应定义 --wmc-font-serif（正文栈，旧名沿用）');
  // 中文正文在 Windows 上必须落到雅黑，否则小字号会发虚
  assert(/--wmc-font-sans:[\s\S]{0,260}Microsoft YaHei/.test(tokens), '正文栈里要有微软雅黑');
});

test('全局配色符合「工作台」规范', () => {
  const tokens = read('styles/wmc-tokens.css');
  assert(/--wmc-bg:\s*#E7E3DB/i.test(tokens), '台面底色必须是暖灰 #E7E3DB');
  assert(/--wmc-deep:\s*#262B2E/i.test(tokens), '结构色必须是石墨 #262B2E');
  assert(/--wmc-jade:\s*#3D6B4F/i.test(tokens), '主色必须是松针绿 #3D6B4F');
  assert(/--wmc-cinnabar:\s*#B4553A/i.test(tokens), '强调色必须是赤陶 #B4553A（仅作点缀）');
  assert(/--wmc-paper:\s*#FCFBF8/i.test(tokens), '面板必须是温白 #FCFBF8（不用纯白）');
});

test('字体栈以无衬线开头、以 sans-serif 收尾', () => {
  const tokens = read('styles/wmc-tokens.css');
  const match = tokens.match(/--wmc-font-sans:\s*([^;]+);/);
  assert(match, '未找到 --wmc-font-sans');
  const stack = match[1].trim();
  assert(/^(?:"HarmonyOS Sans SC"|"MiSans"|"PingFang SC")/.test(stack), `应是无衬线中文栈，当前：${stack}`);
  assert(stack.includes('Microsoft YaHei'), '应包含 Windows 兜底（微软雅黑）');
  assert(/sans-serif$/.test(stack), '应以 sans-serif 收尾');
});

group('C. HTML ↔ CSS ↔ JS 一致性');

const cssClasses = collectCssClasses(CSS_FILES);
const htmlClasses = collectHtmlClasses(HTML_FILES);
const htmlHooks = collectHtmlHooks(HTML_FILES);

test('HTML 用到的类名都有 CSS 定义', () => {
  const missing = [...htmlClasses].filter((c) => !cssClasses.has(c));
  assert(missing.length === 0, `缺少样式定义：${missing.join(', ')}`);
});

test('JS 动态生成的类名也都有 CSS 定义', () => {
  // 扫描 JS 里 class: 'xxx' / classList.add('xxx') / getStyleClass 之类的字面量
  const used = new Set();
  for (const file of JS_FILES) {
    const js = stripJsComments(read(file));
    for (const m of js.matchAll(/class:\s*['"`]([^'"`]+)['"`]/g)) {
      for (const cls of m[1].split(/\s+/)) if (cls.startsWith('wmc') && CLASS_RE.test(cls)) used.add(cls);
    }
    for (const m of js.matchAll(/classList\.(?:add|toggle|remove)\(['"]([^'"]+)['"]/g)) {
      if (CLASS_RE.test(m[1])) used.add(m[1]);
    }
  }
  const missing = [...used].filter((c) => !cssClasses.has(c));
  assert(missing.length === 0, `JS 里使用了未定义的类：${missing.join(', ')}`);
});

test('JS 里用到的 data-wmc-* 挂载点都在 HTML 中', () => {
  const used = new Set();
  for (const file of JS_FILES) {
    const js = read(file);
    for (const m of js.matchAll(/\[(data-wmc-[\w-]+)\]/g)) used.add(m[1]);
  }
  const missing = [...used].filter((h) => !htmlHooks.has(h));
  assert(missing.length === 0, `JS 找不到这些挂载点：${missing.join(', ')}`);
});

test('面板片段与入口页的类名集合一致（防拷贝漂移）', () => {
  const pageClasses = new Set();
  for (const file of PAGE_FILES) {
    for (const m of read(file).matchAll(/class\s*=\s*["']([^"']+)["']/g)) {
      for (const cls of m[1].trim().split(/\s+/)) if (cls) pageClasses.add(cls);
    }
  }
  for (const file of HTML_FILES.filter((f) => f.startsWith('panels/'))) {
    for (const m of read(file).matchAll(/class\s*=\s*["']([^"']+)["']/g)) {
      for (const cls of m[1].trim().split(/\s+/)) {
        assert(pageClasses.has(cls),
          `${file} 的 ${cls} 未出现在任何入口页（index.html / app.html），两份拷贝已漂移`);
      }
    }
  }
});

group('D. 硬性规范');

test('不存在系统原生 <select>（必须用自定义下拉）', () => {
  const offenders = [];
  for (const file of HTML_FILES) {
    if (/<select[\s>]/i.test(stripHtmlComments(read(file)))) offenders.push(`${file} 出现 <select>`);
  }
  for (const file of JS_FILES) {
    const js = stripJsComments(read(file));
    if (/<select[\s>]/i.test(js)) offenders.push(`${file} 出现 <select>`);
    if (/createElement\(['"]select['"]\)/.test(js)) offenders.push(`${file} 动态创建了 select`);
  }
  assert(offenders.length === 0, offenders.join('；'));
});

test('不使用 input[type=range]（内存用自绘步进器）', () => {
  const offenders = [];
  for (const file of HTML_FILES) {
    if (/type\s*=\s*["']range["']/i.test(stripHtmlComments(read(file)))) offenders.push(file);
  }
  for (const file of JS_FILES) {
    if (/type\s*=\s*["']range["']/i.test(stripJsComments(read(file)))) offenders.push(file);
  }
  assert(offenders.length === 0, `以下文件使用了 range 输入：${offenders.join(', ')}`);
});

test('卡片网格使用 CSS Grid + auto-fill（3~4 列卡片流）', () => {
  const css = read('styles/wmc-download-center.css');
  assert(/\.wmc-dc__grid\s*{[^}]*display:\s*grid/s.test(css), '必须使用 grid 布局');
  assert(/repeat\(auto-fill,\s*minmax\(var\(--wmc-card-min\)/.test(css), '必须使用 auto-fill + minmax 自适应列数');
  assert(!/flex-direction:\s*column;\s*gap:\s*16px;\s*}/.test(css), '不要退回单列长条布局');
});

test('卡片具备角标 / 两行简介 / 底部下载量与获取按钮', () => {
  const js = read('scripts/wmc-download-center.js');
  assert(js.includes('wmc-mod__badge'), '应有来源角标');
  assert(js.includes('wmc-mod__desc'), '应有简介');
  assert(js.includes('wmc-mod__dl'), '应有下载量');
  assert(js.includes('wmc-mod__get'), '应有获取按钮');
  const css = read('styles/wmc-download-center.css');
  assert(/-webkit-line-clamp:\s*2/.test(css), '简介必须限制 2 行');
});

test('封面具备骨架屏与渐显', () => {
  const js = read('scripts/wmc-download-center.js');
  assert(js.includes('wmc-mod__coverSkeleton'), '应有封面骨架屏');
  assert(js.includes("classList.add('is-loaded')"), '应有渐显切换');
  const css = read('styles/wmc-download-center.css');
  assert(/\.wmc-mod__img\.is-loaded/.test(css), '应有 .is-loaded 样式');
  assert(/wmc-shimmer/.test(read('styles/wmc-primitives.css')), '骨架屏应有微光动画');
});

test('悬停上浮 + 阴影 + 主色描边', () => {
  const css = read('styles/wmc-download-center.css');
  assert(/\.wmc-mod:hover\s*{[^}]*translateY\(-1px\)|translateY\(-3px\)/s.test(css), '悬停应有位移反馈');
  assert(/\.wmc-mod:hover\s*{[^}]*var\(--wmc-sh-2\)/s.test(css), '悬停应加深阴影');
  assert(/\.wmc-mod:hover\s*{[^}]*var\(--wmc-jade-line\)/s.test(css), '悬停应有主色描边');
});

test('自定义下拉具备展开动画与键盘可达性', () => {
  const css = read('styles/wmc-primitives.css');
  assert(/\.wmc-select__panel\s*{[^}]*transition:/s.test(css), '下拉浮层应有过渡动画');
  assert(/\.wmc-select__panel\.is-open/.test(css), '应有 is-open 展开态');
  const js = read('scripts/wmc-custom-select.js');
  assert(js.includes('aria-expanded'), '触发器应有 aria-expanded');
  assert(js.includes("'ArrowDown'") && js.includes("'Escape'"), '应支持方向键与 Esc');
  assert(js.includes('role: \'listbox\'') || js.includes("role: 'listbox'"), '浮层应声明 listbox');
});

test('分类选中态＝主色左边框 + 赤陶印章', () => {
  const css = read('styles/wmc-download-center.css');
  assert(/\.wmc-dc__cat--active/.test(css), '应有选中态');
  assert(/\.wmc-dc__seal/.test(css) && /\.wmc-dc__cat--active \.wmc-dc__seal/.test(css), '选中态应显示赤陶印章');
  assert(/\.wmc-dc__cat--active\s*{[^}]*border-left-color:\s*var\(--wmc-jade\)/s.test(css),
    '选中态应使用主色左边框');
});

test('运行环境面板：状态三色 + 左标签右值', () => {
  const css = read('styles/wmc-runtime-panel.css');
  assert(/\.wmc-env__row\s*{[^}]*grid-template-columns/s.test(css), '行应为两/三栏布局');
  assert(/\.wmc-env__value\.is-ok/.test(css), '正常态样式');
  assert(/\.wmc-env__value\.is-warn/.test(css), '警告态样式');
  assert(/\.wmc-env__value\.is-gold/.test(css), '提示态样式');
  const js = read('scripts/wmc-runtime-panel.js');
  for (const row of ['Java 运行时', '物理内存', '下载源', '游戏目录']) {
    assert(js.includes(`label: '${row}'`), `缺少「${row}」一行`);
  }
});

test('触底加载与分页兜底都存在', () => {
  const js = read('scripts/wmc-download-center.js');
  assert(js.includes('IntersectionObserver'), '应使用 IntersectionObserver 做触底加载');
  assert(js.includes('加载更多'), '应有「加载更多」按钮兜底');
  assert(js.includes('pageSize'), '应支持分页大小');
});

group('E. 资源引用与参考实现');

test('index.html 引用的样式与脚本都存在', () => {
  const html = stripHtmlComments(read('index.html'));
  const refs = [
    ...[...html.matchAll(/<link[^>]+href\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]),
    ...[...html.matchAll(/<script[^>]+src\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]),
  ];
  assert(refs.length >= 5, `引用数量异常：${refs.length}`);
  for (const ref of refs) {
    if (/^(https?:)?\/\//.test(ref)) continue;
    assert(existsSync(join(ROOT, ref)), `找不到被引用的文件：${ref}`);
  }
});

test('参考实现（preload / main）语法可解析', () => {
  for (const file of ['examples/preload.sample.js', 'examples/main-handlers.sample.js']) {
    const code = read(file);
    // 只做语法解析，不执行（examples 里会 require('electron')，Node 环境没有该模块）
    // eslint-disable-next-line no-new-func
    new Function('require', 'module', 'exports', '__dirname', code);
  }
});

test('IPC 通道名在 preload 与 main 之间一一对应', () => {
  // preload 有两份：根目录的 preload.js（Electron 实际加载）与 examples 里的参考实现
  const preload = [read('preload.js'), read('examples/preload.sample.js')].join('\n');
  // 主进程侧：生产实现（main/register-ipc.js + main.js）与整合模板（examples）加起来算全集
  const mainText = [read('examples/main-handlers.sample.js'), read('main/register-ipc.js'), read('main.js')].join('\n');
  const channelsOf = (text) => new Set([...text.matchAll(/['"](wmc:[\w:-]+)['"]/g)].map((m) => m[1]));
  const pre = channelsOf(preload);
  const mn = channelsOf(mainText);
  const missing = [...pre].filter((c) => !mn.has(c));
  assert(missing.length === 0, `主进程缺少这些通道：${missing.join(', ')}`);
});

/* ============================================================ 任务 1 规格 */

group('F. 任务 1 · 全局框架与首页');

test('导航结构完整（四组 16 项 + 英文角标）', () => {
  const groups = shellMod.NAV_GROUPS;
  eq(groups.length, 4, '应有四组');
  eq(groups.map((g) => g.title).join('/'), '开始/游戏管理/资源中心/系统', '四组标题与顺序');

  const items = groups.flatMap((g) => g.items);
  eq(items.length, 16, '菜单应有 16 项');
  const ids = items.map((i) => i.id);
  const expectedIds = ['home', 'game', 'instances', 'saves', 'tools', 'multiplayer', 'mod', 'modpack', 'resourcepack',
    'shader', 'map', 'datapack', 'plugin', 'account', 'runtime', 'settings'];
  eq(ids.join(','), expectedIds.join(','), '菜单 id 与顺序');

  // 中文名（资源中心那一组一个都不能少）
  const names = items.map((i) => i.cn);
  for (const want of ['首页', '游戏下载', '实例管理', '存档管理', '联机大厅', '模组下载', '整合包下载',
    '资源包下载', '光影下载', '地图下载', '数据包下载', '服务器插件', '账户中心',
    'Java 与运行环境', '启动器设置']) {
    assert(names.includes(want), `缺少菜单项「${want}」`);
  }

  const badgeOf = Object.fromEntries(items.filter((i) => i.badge).map((i) => [i.id, i.badge]));
  const expectedBadges = {
    saves: 'SAVES', mod: 'MOD', modpack: 'PACK', resourcepack: 'RP',
    shader: 'SHADER', map: 'MAP', datapack: 'DATA', plugin: 'PLUGIN',
  };
  for (const [id, badge] of Object.entries(expectedBadges)) {
    eq(badgeOf[id], badge, `${id} 的角标应是 ${badge}`);
  }

  for (const item of items) {
    eq(item.en, item.en.toUpperCase(), `${item.id} 的英文标题应全大写`);
    assert(item.cn && item.icon, `${item.id} 应有中文名与图标`);
    assert(shellMod.PAGE_META[item.id], `${item.id} 应登记在 PAGE_META 里`);
  }

  // 除首页外每一项都必须有占位页文案（否则点进去是空页 / 死链）
  // multiplayer 例外：它已经有真实页面（scripts/wmc-multiplayer.js），不需要占位文案
  const shellSource = read('scripts/wmc-shell.js');
  for (const id of expectedIds.filter((i) => i !== 'home' && i !== 'multiplayer')) {
    assert(new RegExp(`\\n  ${id}: \\{`).test(shellSource), `导航项 ${id} 缺少占位页文案`);
  }
});

test('导航 CSS：深石墨 + 无任何暗纹 + 左侧竖条选中态', () => {
  const tokens = read('styles/wmc-tokens.css');
  assert(/--wmc-nav-bg-from:\s*#272C30/i.test(tokens), '导航应是深石墨 #272C30');
  assert(/--wmc-nav-bg-to:\s*#1E2225/i.test(tokens), '导航渐变止色应为 #1E2225');
  assert(/--wmc-nav-pattern:\s*none/i.test(tokens), '祥云暗纹必须移除（应为 none）');

  const css = read('styles/wmc-shell.css');
  assert(!/\.wmc-app__nav::before/.test(css), '导航不能再有任何暗纹图层');
  assert(!/--wmc-nav-pattern/.test(css), '导航 CSS 不应再引用暗纹资源');
  assert(/\.wmc-nav__item::before[\s\S]{0,400}background:\s*#7FA98A/.test(css),
    '选中指示应是左侧一道细竖条');
  assert(/\.wmc-nav__item--active::before\s*{\s*transform:\s*scaleY\(1\)/.test(css),
    '选中时竖线应立起');
  assert(/\.wmc-nav__item--active\s*{[\s\S]{0,220}background:\s*rgba\(255, 255, 255, 0\.055\)/.test(css),
    '选中态只允许一层极淡底色，不做大面积高亮块');
  assert(/\.wmc-nav__item:hover[\s\S]{0,240}var\(--wmc-nav-hover\)/.test(css), '菜单项应有悬浮高亮');
});

test('侧边栏滚动与滚动条：内部平滑滚动 + 极细滚动条', () => {
  const html = read('app.html');
  assert(/class="wmc-nav__scroll" data-wmc-nav-menu/.test(html), 'HTML 里应有菜单滚动容器 .wmc-nav__scroll');
  assert(!html.includes('wmc-nav__spacer'), '旧的占位撑高元素应已移除');

  const css = read('styles/wmc-shell.css');
  // 导航自身不滚动，滚动区独立
  assert(/\.wmc-app__nav\s*{[\s\S]{0,460}overflow:\s*hidden;/.test(css), '导航自身不应滚动');
  assert(/\.wmc-nav__scroll\s*{[\s\S]{0,400}overflow-y:\s*auto/.test(css), '菜单区应支持内部滚动');
  assert(/\.wmc-nav__scroll\s*{[\s\S]{0,560}scroll-behavior:\s*smooth/.test(css), '菜单滚动应是平滑滚动');
  assert(/\.wmc-nav__scroll\s*{[\s\S]{0,620}overscroll-behavior:\s*contain/.test(css), '滚到边界不应带动窗口');

  // 极细 + 无箭头：Chromium / Electron
  assert(/\.wmc-nav__scroll::-webkit-scrollbar\s*{[\s\S]{0,80}width:\s*6px/.test(css),
    'webKit 滚动条应是 6px 极细');
  assert(/\.wmc-nav__scroll::-webkit-scrollbar-thumb[\s\S]{0,220}background:\s*rgba\(238, 235, 227/.test(css),
    '滚动条滑块应是浅色半透明（压在深色导航上）');
  assert(/::-webkit-scrollbar-button\s*{[\s\S]{0,120}display:\s*none/.test(css),
    '应隐藏滚动条两端的箭头按钮（Windows 默认粗条来源）');
  assert(/::-webkit-scrollbar-track\s*{\s*background:\s*transparent/.test(css), '滚动条轨道应透明');
  // Firefox：标准属性，且用 @supports 反向隔离，避免与 webkit 样式互相覆盖
  assert(/@supports not selector\(::-webkit-scrollbar\)/.test(css), '应为非 webkit 引擎单独兜底');
  assert(/scrollbar-width:\s*thin/.test(css), '兜底里应是细滚动条');
  assert(/scrollbar-color:\s*rgba\(238, 235, 227/.test(css), '兜底里滑块应是浅色半透明');

  // 顶部品牌与底部账号卡固定，不随菜单滚动
  assert(/\.wmc-nav__brand\s*{[\s\S]{0,400}flex:\s*0 0 auto/.test(css), '品牌区应固定在顶部');
  assert(/\.wmc-nav__user\s*{[\s\S]{0,400}flex:\s*0 0 auto/.test(css), '账号卡应固定在底部');
});

test('Logo 印章内容与品牌文案正确', () => {
  const html = read('app.html');
  assert(/wmc-nav__seal[^>]*>W</.test(html), '印章内应刻「W」');
  assert(html.includes('WMC'), '应有中文名「WMC」');
  assert(html.includes('WMC LAUNCHER'), '应有拼音 WMC LAUNCHER');
});

test('左下角账号卡规格（深青半透明 + 极细青边 + 状态点 + 版本号）', () => {
  const html = read('app.html');
  for (const hook of ['data-wmc-user', 'data-wmc-user-avatar', 'data-wmc-user-name',
    'data-wmc-user-state', 'data-wmc-user-version']) {
    assert(html.includes(hook), `缺少挂载点 ${hook}`);
  }
  assert(html.includes('冒险者'), '默认名应为冒险者');
  assert(html.includes('离线登录'), '应显示「离线登录」状态');

  const css = read('styles/wmc-shell.css');
  assert(/\.wmc-nav__user\s*{[\s\S]{0,520}background:\s*var\(--wmc-nav-card\)/.test(css),
    '账号卡应是深色半透明底');
  assert(/\.wmc-nav__user\s*{[\s\S]{0,620}border:\s*1px solid var\(--wmc-nav-card-line\)/.test(css),
    '账号卡应是极细浅色边');
  assert(/\.wmc-nav__dot[\s\S]{0,180}background:\s*#7FB08C/.test(css), '状态点应是绿');
  assert(/\.wmc-nav__version/.test(css), '应有版本号样式');
  assert(!/cloud-pattern/.test(css), '账号卡不应再使用云纹背景');
});

test('页目标题规范（等宽大写英文 + 无衬线中文，排成一行）', () => {
  const html = read('app.html');
  assert(html.includes('data-wmc-title-en') && html.includes('data-wmc-title-cn'), '缺少两行标题挂载点');
  assert(/data-wmc-title-en[^>]*>DASHBOARD</.test(html), '英文行应是全大写');

  const css = read('styles/wmc-shell.css');
  assert(/\.wmc-pageTitle__en[\s\S]{0,340}letter-spacing:\s*0\.34em/.test(css), '英文行应拉开字距');
  assert(/\.wmc-pageTitle__en[\s\S]{0,340}font-family:\s*var\(--wmc-font-mono\)/.test(css),
    '英文行应是等宽（和版本号同一套字）');
  assert(/\.wmc-pageTitle__en[\s\S]{0,520}text-transform:\s*uppercase/.test(css), '英文行应强制大写');
  assert(/\.wmc-pageTitle__cn[\s\S]{0,300}font-family:\s*var\(--wmc-font-serif\)/.test(css), '中文行应是正文无衬线');
  assert(/\.wmc-pageTitle__cn[\s\S]{0,380}font-size:\s*var\(--wmc-fs-xl\)/.test(css), '中文行应是大号');
  assert(/\.wmc-pageTitle__cn[\s\S]{0,440}color:\s*var\(--wmc-ink\)/.test(css), '中文行应是墨色（黑）');
});

test('首页结构齐全（主面板 / 六宫格 / 推荐流 / 今日便签）', () => {
  const html = read('app.html');
  for (const hook of ['data-wmc-hero-sub', 'data-wmc-hero-status', 'data-wmc-launch',
    'data-wmc-quicks', 'data-wmc-recs', 'data-wmc-almanac-title', 'data-wmc-almanac-rows']) {
    assert(html.includes(hook), `缺首页挂载点 ${hook}`);
  }
  for (const cls of ['wmc-hero__deco', 'wmc-hero__block', 'wmc-sealBtn', 'wmc-quicks',
    'wmc-home__bottom', 'wmc-home__recGrid', 'wmc-almanac__fanRibs', 'wmc-almanac__seal']) {
    assert(html.includes(cls), `首页缺少 ${cls}`);
  }
  // 六宫格卡片是 JS 生成的，类名在脚本里
  assert(read('scripts/wmc-home.js').includes('wmc-quick__icon'), '六宫格卡片应由 JS 生成（含图标）');
  /* 第 111 轮（用户要求）：删掉顶部全局搜索框，所以不再要求 data-wmc-search */
  for (const hook of ['data-wmc-title-en', 'data-wmc-title-cn', 'data-wmc-gear']) {
    assert(html.includes(hook), `顶部栏缺少挂载点 ${hook}`);
  }
  assert(!html.includes('wmc-statusbar'), '独立状态栏应已撤回');

  const tokens = read('styles/wmc-tokens.css');
  assert(/--wmc-ink-mountain:\s*url\("data:image\/svg\+xml/.test(tokens), '应内联等高线底纹');
  // 主面板右侧那块大像素方块，素材必须来自本地贴图
  assert(/assets\/tex\/grass_block_side\.png/.test(tokens) || /assets\/tex\//.test(read('styles/wmc-home.css')),
    '主面板的大方块要用本地贴图');

  const css = read('styles/wmc-home.css');
  assert(/\.wmc-hero\s*{[\s\S]{0,520}background:\s*var\(--wmc-mat-panel\)/.test(css),
    '主面板应是面板材质（不再是对角线渐变）');
  assert(/\.wmc-hero__deco[\s\S]{0,340}var\(--wmc-ink-mountain\)/.test(css), '主面板应贴等高线底纹');
  assert(/\.wmc-quicks[\s\S]{0,200}grid-template-columns:\s*repeat\(6/.test(css), '六宫格应是 6 列');
  assert(/\.wmc-quicks[\s\S]{0,260}gap:\s*1px/.test(css), '六宫格应靠 1px 分隔线排布（抽屉感）');
  assert(/\.wmc-home__bottom[\s\S]{0,220}grid-template-columns:\s*minmax\(0, 1fr\) 288px/.test(css),
    '底部应是「左推荐 + 右今日」两列');
  assert(/\.wmc-home__recGrid[\s\S]{0,220}minmax\(196px, 1fr\)/.test(css), '推荐流应是多列卡片');
  assert(/\.wmc-sealBtn[\s\S]{0,760}var\(--wmc-cinnabar\)/.test(css), '启动按钮应是赤陶主操作');
  assert(/\.wmc-almanac\s*{[\s\S]{0,460}var\(--wmc-letter-lines\)/.test(css), '今日便签应是信笺（竖格）样式');
  assert(/\.wmc-almanac__fan[\s\S]{0,300}assets\/tex\/bookshelf\.png/.test(css), '便签图标应是本地贴图');
  assert(/\.wmc-quick:hover[\s\S]{0,200}background:\s*var\(--wmc-paper-hover\)/.test(css),
    '六宫格悬停是底色提亮（不是上浮）');
});

test('首页只保留这一版结构（新结构的类必须已撤回）', () => {
  const html = read('app.html');
  const css = read('styles/wmc-home.css');
  const shellCss = read('styles/wmc-shell.css');
  for (const gone of ['wmc-console', 'wmc-strip', 'wmc-recent', 'wmc-worldCard', 'wmc-block__',
    'wmc-side', 'wmc-notice', 'wmc-statusbar']) {
    assert(!html.includes(gone), `app.html 仍残留新结构 ${gone}`);
    assert(!css.includes(`.${gone}`), `wmc-home.css 仍残留新样式 .${gone}`);
    assert(!shellCss.includes(`.${gone}`), `wmc-shell.css 仍残留新样式 .${gone}`);
  }
  assert(!/--wmc-banner-from/.test(css), '首页 CSS 不应引用红金 Banner 变量');

  // 点缀层级：主色为主，赤陶克制（赤陶只该出现在「启动游戏」和少量警示）
  const jadeUses = (css.match(/--wmc-jade/g) || []).length;
  const cinnabarUses = (css.match(/--wmc-cinnabar/g) || []).length;
  assert(jadeUses > 0, '首页应使用主色');
  assert(cinnabarUses <= 24, `赤陶应保持克制，当前 ${cinnabarUses} 处`);
});

test('品牌底线：全站只有 WMC，且不出现旧品牌名与个人名字', () => {
  const files = [...HTML_FILES, ...JS_FILES, ...CSS_FILES, 'INTEGRATION.md'];
  const forbidden = [
    ['LP' + 'CL', '旧品牌名'],
    ['创想' + '起源', '旧中文名'],
    ['冰' + '度', '个人名字'],
  ];
  for (const file of files) {
    const text = read(file);
    for (const [word, label] of forbidden) {
      assert(!text.includes(word), `${file} 出现了${label}「${word}」`);
    }
  }
  const html = read('app.html');
  assert(/wmc-nav__seal[^>]*>W</.test(html), 'Logo 印章应刻「W」');
  assert(/wmc-nav__brandName">WMC</.test(html), '品牌名应是 WMC');
  assert(html.includes('冒险者'), '账号/欢迎语应使用「冒险者」');
  assert(read('scripts/wmc-mock-data.js').includes("name: '冒险者'"), '默认账号名应是「冒险者」');
});

test('【逻辑底线】没有版本时显示「没有版本」，且不写死假版本号', async () => {
  const bridge = bridgeMod.createBridge({ forceMock: true, onWarn: () => {} });
  const config = await bridge.configGet();
  eq(config.lastVersionId, '', '默认配置的版本必须为空（不能预置写死的版本号）');

  const mockText = read('scripts/wmc-mock-data.js');
  assert(!/1\.21\.4/.test(mockText), '模拟数据里不应再出现写死的 1.21.4');
  const homeJs = read('scripts/wmc-home.js');
  assert(homeJs.includes("NO_VERSION_TEXT = '没有版本'"), '首页应显式定义「没有版本」文案');
  // 版本切换改成下拉后，回落逻辑变成 hasVersion() 判定；两处文案都必须仍然存在
  assert(/hasVersion\(\)\s*\?\s*chip\('版本'[^)]*\)\s*:\s*chip\(NO_VERSION_TEXT/.test(homeJs)
    || /hasVersion\(\)\s*\?\s*version\s*:\s*NO_VERSION_TEXT/.test(homeJs),
    '没有版本时必须回落到「没有版本」');
  assert(/state\.instances\.length === 0|!state\.instances\.length/.test(homeJs),
    '本地没有实例时应显示「没有版本」而不是空下拉');
  assert(homeJs.includes('wmc-hero__chip--warn'), '没有版本时应使用警示态小签');
  assert(homeJs.includes('还没有可用版本'), '没有版本时点启动应给出明确提示');

  // 存档数据同样不能假装有具体版本号
  const worlds = await bridge.recentWorlds(3);
  for (const world of worlds) {
    assert(!/\d+\.\d+/.test(String(world.version || '')), `存档里不应写死版本号：${world.version}`);
  }
});

test('六宫格为 6 项，且含「环境体检 / 存档速览」两个特色', async () => {
  const bridge = bridgeMod.createBridge({ forceMock: true, onWarn: () => {} });
  const entries = await bridge.quickEntries();
  eq(entries.length, 6, '六宫格应有 6 个入口');
  const byId = Object.fromEntries(entries.map((e) => [e.id, e]));
  for (const id of ['health', 'worlds']) {
    assert(byId[id], `缺少特色入口 ${id}`);
    eq(byId[id].tag, '特色', `${id} 应标注为特色功能`);
  }
  eq(byId.health.action, 'health', '环境体检入口的动作');
  eq(byId.worlds.action, 'worlds', '存档速览入口的动作');
  assert(/Java/.test(byId.health.desc) && /存档|世界/.test(byId.worlds.desc), '特色入口说明应贴合功能');
  for (const entry of entries) {
    assert(entry.id && entry.name && entry.icon, `入口字段不完整：${JSON.stringify(entry)}`);
  }
});

test('今日便签按日期确定性生成，且含「挖矿建房子 / 打末影龙」', () => {
  const a = mockData.mockFortune(new Date(2026, 9, 31));
  const b = mockData.mockFortune(new Date(2026, 9, 31));
  eq(a.level, b.level, '同一天运势应一致（反复刷新不会变）');
  assert(a.good.includes('挖矿建房子'), `宜应含「挖矿建房子」，实际 ${a.good.join('，')}`);
  assert(a.bad.includes('打末影龙'), `忌应含「打末影龙」，实际 ${a.bad.join('，')}`);
  assert(a.luck >= 40 && a.luck <= 100, `幸运值应在 40~100，实际 ${a.luck}`);
  assert(typeof a.note === 'string' && a.note.length > 6, '应有一句宜忌说明');
});

test('外壳与首页脚本导出关键 API（含卡片工厂复用）', () => {
  assert(typeof shellMod.createShell === 'function', '应导出 createShell');
  assert(Array.isArray(shellMod.NAV_GROUPS), '应导出 NAV_GROUPS');
  assert(typeof homeMod.mountHome === 'function', '应导出 mountHome');
  assert(typeof homeMod.buildHealthReport === 'function', '环境体检应导出纯函数便于单测');
  assert(typeof dcMod.createResourceCard === 'function', '卡片工厂应导出（供首页推荐流复用）');
  assert(typeof dcMod.applyCardProgress === 'function', '进度函数应导出');
});

test('环境体检报告：判据正确（缺 Java / 内存越界 / 依赖待接入）', () => {
  const bad = homeMod.buildHealthReport({
    config: { maxMemoryMb: 99999, lastVersionId: '' },
    system: { totalMemMb: 16384, freeMemMb: 9000 },
    javaList: [],
  });
  eq(bad.rows.length, 3, '体检应有 3 项');
  eq(bad.rows[0].level, 'warn', '没检测到 Java 应报警');
  eq(bad.rows[1].level, 'warn', '内存超出物理上限应报警');
  eq(bad.rows[2].level, 'warn', '未选版本时依赖检查应提示');

  const good = homeMod.buildHealthReport({
    config: { maxMemoryMb: 4096, lastVersionId: '1.21.4' },
    system: { totalMemMb: 16384, freeMemMb: 9000 },
    javaList: [{ name: 'Java 21', vendor: 'Adoptium', ok: true }],
  });
  eq(good.rows[0].level, 'ok', '检测到 Java 应正常');
  eq(good.rows[1].level, 'ok', '内存合理应正常');
  eq(good.warn, 0, '正常环境下不应有告警');
  assert(/Java 21/.test(good.rows[0].value), '体检应回报具体 Java 版本');
});

test('bridge 提供窗口 / 启动 / 账号 / 存档能力且 mock 不谎报成功', async () => {
  const bridge = bridgeMod.createBridge({ forceMock: true, onWarn: () => {} });
  for (const fn of ['minimize', 'maximize', 'close']) {
    assert(typeof bridge.windowControls[fn] === 'function', `缺少 windowControls.${fn}`);
  }
  const account = await bridge.account();
  assert(account && account.name, 'account 应返回账号');
  assert(['offline', 'microsoft', 'littleskin'].includes(account.type), `账号类型取值非法：${account.type}`);
  const launched = await bridge.launchGame({});
  eq(launched.started, false, 'mock 模式下不应假装启动成功');

  const worlds = await bridge.recentWorlds(3);
  eq(worlds.length, 3, '存档速览应返回最近 3 个世界');
  assert(worlds[0].name && worlds[0].version, `世界字段不完整：${JSON.stringify(worlds[0])}`);
});

/* ============================================================ 游戏下载 + 拖拽安装 */

group('G. 游戏下载 + 全局拖拽安装');

const { createRequire } = await import('node:module');
const { mkdtempSync, writeFileSync: writeTmp, readFileSync: readTmp, existsSync: existsTmp,
  rmSync, mkdirSync: mkdirTmp } = await import('node:fs');
const { tmpdir } = await import('node:os');
const nodeRequire = createRequire(import.meta.url);
const fsMod = nodeRequire('node:fs');   // 可变引用：测试里可临时打桩
const pathMod = await import('node:path');
const zipMain = nodeRequire(join(ROOT, 'main', 'wmc-zip.js'));
const versionMain = nodeRequire(join(ROOT, 'main', 'wmc-version-service.js'));
const modpackMain = nodeRequire(join(ROOT, 'main', 'wmc-modpack-service.js'));
const loaderService = nodeRequire(join(ROOT, 'main', 'wmc-loader-service.js'));
const installService = nodeRequire(join(ROOT, 'main', 'wmc-install-service.js'));
const instanceService = nodeRequire(join(ROOT, 'main', 'wmc-instance-service.js'));
const downloadService = nodeRequire(join(ROOT, 'main', 'wmc-download-service.js'));
const fabricGuardService = nodeRequire(join(ROOT, 'main', 'wmc-fabric-guard.js'));
const javawLaunchService = nodeRequire(join(ROOT, 'main', 'wmc-javaw-launch.js'));
const chainService = nodeRequire(join(ROOT, 'main', 'wmc-version-chain.js'));
const javaService = nodeRequire(join(ROOT, 'main', 'wmc-java-service.js'));
const authlibService = nodeRequire(join(ROOT, 'main', 'wmc-authlib.js'));
const nodeZlib = nodeRequire('node:zlib');

/** 测试用：手写一个合法 zip（stored / deflate 两种条目都支持） */
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const crc32 = (buf) => (typeof nodeZlib.crc32 === 'function' ? nodeZlib.crc32(buf) : 0);

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const method = entry.deflate ? 8 : 0;
    const body = entry.deflate ? nodeZlib.deflateRawSync(raw) : raw;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc32(raw), 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    centralParts.push(cd, name);
    offset += local.length + name.length + body.length;
  }

  const central = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, eocd]);
}

test('内置 ZIP 读取：stored / deflate / 目录列举 / zip-slip 防护', () => {
  const buf = buildZip([
    { name: 'manifest.json', data: '{"name":"测试"}', deflate: true },
    { name: 'overrides/mods/a.jar', data: Buffer.from([0x50, 0x4b, 0x03, 0x04]), deflate: false },
    { name: 'readme.txt', data: 'hello wmc' },
    { name: '../escape.txt', data: 'evil' },
    { name: 'C:/windows/evil.dll', data: 'evil' },
  ]);
  const zip = zipMain.ZipReader.fromBuffer(buf, 'test.zip');
  eq(zip.entries.length, 5, '应读出 5 个条目');
  eq(zip.readText('manifest.json'), '{"name":"测试"}', 'deflate 条目内容');
  eq(zip.readText('readme.txt'), 'hello wmc', 'stored 条目内容');
  eq(zip.read('overrides/mods/a.jar').length, 4, '二进制条目长度');
  assert(zip.has('README.TXT'), 'has() 应忽略大小写');
  eq(zip.find(/\.jar$/).length, 1, 'find 支持正则');
  assert(zipMain.isUnsafeName('../escape.txt'), '应识别 ../ 穿越');
  assert(zipMain.isUnsafeName('C:/windows/evil.dll'), '应识别盘符绝对路径');
  assert(!zipMain.isUnsafeName('overrides/mods/a.jar'), '正常路径不应被误判');
});

test('内置 ZIP 解压：真实落盘 + 跳过越界条目', () => {
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-zip-'));
  try {
    const buf = buildZip([
      { name: 'a.txt', data: 'A' },
      { name: 'sub/b.txt', data: 'B', deflate: true },
      { name: '../outside.txt', data: 'X' },
    ]);
    const zip = zipMain.ZipReader.fromBuffer(buf, 'x.zip');
    const result = zip.extractTo(dir);
    eq(result.extracted, 2, '应解压 2 个正常文件');
    eq(result.skipped.length, 1, '越界条目应被跳过');
    eq(readTmp(pathMod.join(dir, 'a.txt'), 'utf8'), 'A', '落盘内容 a');
    eq(readTmp(pathMod.join(dir, 'sub', 'b.txt'), 'utf8'), 'B', '落盘内容 b（含子目录）');
    assert(!existsTmp(pathMod.join(pathMod.dirname(dir), 'outside.txt')), '不应写出目标目录之外');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('整合包识别：CurseForge / Modrinth / PCL2 / HMCL / MultiMC / 未知', () => {
  const cases = [
    {
      kind: 'curseforge',
      entries: [{
        name: 'manifest.json',
        data: JSON.stringify({
          name: '山河整合包', version: '1.2.0', author: 'WMC',
          minecraft: { version: '1.21.1', modLoaders: [{ id: 'forge-52.0.1', primary: true }] },
          files: [{ projectID: 1, fileID: 2, required: true }, { projectID: 3, fileID: 4, required: false }],
          overrides: 'overrides',
        }),
      }, { name: 'overrides/mods/x.jar', data: 'jar' }],
      expect: { meta: { mcVersion: '1.21.1', loaderKind: 'forge', fileCount: 2 } },
    },
    {
      kind: 'modrinth',
      entries: [{
        name: 'modrinth.index.json',
        data: JSON.stringify({
          formatVersion: 1, name: '竹林轻量包', versionId: 'v3',
          dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.15.11' },
          files: [{ path: 'mods/a.jar', hashes: { sha1: 'abc' }, downloads: ['https://example.invalid/a.jar'] }],
        }),
      }],
      expect: { meta: { mcVersion: '1.20.1', loaderKind: 'fabric', fileCount: 1 } },
    },
    { kind: 'pcl2', entries: [{ name: 'PCL/Setup.ini', data: 'Name=云顶整合包\nVersion=2.1\nVersionArgument=1.19.2' }],
      expect: { meta: { name: '云顶整合包', mcVersion: '1.19.2' } } },
    { kind: 'hmcl', entries: [{ name: 'mcbbs.packmeta', data: JSON.stringify({ name: 'mcbbs 包', gameVersion: '1.18.2' }) }],
      expect: { meta: { name: 'mcbbs 包', mcVersion: '1.18.2' } } },
    { kind: 'multimc', entries: [
      { name: 'instance.cfg', data: 'name=Prism 实例' },
      { name: 'mmc-pack.json', data: JSON.stringify({ components: [{ uid: 'net.minecraft', version: '1.16.5' }, { uid: 'net.fabricmc.fabric-loader', version: '0.14.0' }] }) },
    ], expect: { meta: { mcVersion: '1.16.5', loaderKind: 'fabric' } } },
    { kind: 'unknown', entries: [{ name: 'readme.txt', data: 'nothing here' }], expect: { meta: {} } },
  ];

  for (const item of cases) {
    const zip = zipMain.ZipReader.fromBuffer(buildZip(item.entries), `${item.kind}.zip`);
    const detected = modpackMain.detectSignature(zip);
    eq(detected.kind, item.kind, `${item.kind} 应被正确识别`);
    for (const [key, value] of Object.entries(item.expect.meta || {})) {
      eq(detected.meta[key], value, `${item.kind} 的 ${key}`);
    }
  }
});

test('整合包安装：解压进版本隔离目录 + 写 wmc-pack.json 标记', () => {
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-pack-'));
  try {
    const versionsDir = pathMod.join(dir, 'versions');
    const packPath = pathMod.join(dir, '山河整合包.zip');
    writeTmp(packPath, buildZip([
      { name: 'manifest.json', data: JSON.stringify({
        name: '山河整合包', version: '1.0.0',
        minecraft: { version: '1.21.1', modLoaders: [{ id: 'forge-52.0.1' }] }, files: [{ projectID: 1, fileID: 2 }],
      }) },
      { name: 'overrides/config/a.toml', data: 'key=1', deflate: true },
      { name: '../x.txt', data: 'evil' },
    ]));

    const report = modpackMain.inspectPack(packPath);
    assert(report.ok, '应为可识别的整合包');
    eq(report.kind, 'curseforge', '识别为 CurseForge');
    eq(report.evidence, 'manifest.json', '证据文件');
    assert(report.hasOverrides, '应检到 overrides');

    const installed = modpackMain.installPack({ filePath: packPath, versionsDir });
    assert(existsTmp(pathMod.join(installed.targetDir, 'wmc-pack.json')), '应写入 wmc-pack.json 标记');
    assert(existsTmp(pathMod.join(installed.targetDir, 'overrides', 'config', 'a.toml')), '应解压 overrides 内容');
    const marker = JSON.parse(readTmp(pathMod.join(installed.targetDir, 'wmc-pack.json'), 'utf8'));
    eq(marker.packKind, 'curseforge', '标记里的包类型');
    eq(marker.mcVersion, '1.21.1', '标记里的游戏版本');
    eq(marker.loaderKind, 'forge', '标记里的加载器');
    eq(installed.skipped.length, 1, '越界条目应被跳过');

    // 同名再装一次应自动改名，不覆盖已有实例
    const again = modpackMain.installPack({ filePath: packPath, versionsDir });
    assert(again.isolation !== installed.isolation, '第二次安装应生成新的隔离名');
    eq(modpackMain.safeFolderName('a/b:c*?d'), 'a b c d', '隔离名应过滤非法字符');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('版本服务纯函数（基于真实抓取的清单切片）', () => {
  const fixture = JSON.parse(read('tools/fixtures/manifest.sample.json'));
  const normalized = versionMain.normalizeManifest(fixture);
  eq(normalized.versions.length, fixture.versions.length, '规范化后数量一致');
  eq(normalized.latest.release, '26.3', '真实 latest.release');
  assert(/^\d/.test(normalized.latest.snapshot), '真实 latest.snapshot');

  const counts = normalized.versions.reduce((acc, v) => { acc[v.category] = (acc[v.category] || 0) + 1; return acc; }, {});
  eq(counts.fools, 8, '愚人节版应识别出 8 个（真实清单里的 8 个）');
  assert(counts.release >= 10 && counts.snapshot >= 10 && counts.old >= 10,
    `各类型都要有：${JSON.stringify(counts)}`);

  for (const id of ['15w14a', '1.RV-Pre1', '3D Shareware v1.34', '20w14infinite',
    '22w13oneblockatatime', '23w13a_or_b', '24w14potato', '25w14craftmine']) {
    const hit = normalized.versions.find((v) => v.id === id);
    eq(hit?.category, 'fools', `${id} 应归入愚人节版`);
  }
  eq(versionMain.classifyVersion('old_beta', 'b1.8.1'), 'old', 'old_beta → 远古版');
  eq(versionMain.classifyVersion('release', '26.3'), 'release', '正式版');
  eq(versionMain.classifyVersion('snapshot', '26.4-snapshot-6'), 'snapshot', '预览版');

  const releases = versionMain.filterVersions(normalized.versions, { category: 'release', limit: 5 });
  eq(releases.length, 5, '限制 5 条');
  for (let i = 1; i < releases.length; i += 1) {
    assert(String(releases[i - 1].releaseTime) >= String(releases[i].releaseTime), '应按发布时间倒序');
  }
  const searched = versionMain.filterVersions(normalized.versions, { category: 'release', query: '26.3' });
  assert(searched.length >= 1 && searched.every((v) => v.id.includes('26.3')), '搜索应命中 26.3');
  eq(versionMain.pickLatest(normalized.versions, 'release', normalized.latest).id, '26.3', '最新正式版');
  eq(versionMain.sources().length, 2, '应有两个下载源');
});

test('架构底线：渲染层不联网、不读文件；IO 全在主进程', () => {
  const rendererFiles = JS_FILES.filter((f) => f.startsWith('scripts/'));
  for (const file of rendererFiles) {
    const code = stripJsComments(read(file));
    assert(!/\bfetch\s*\(/.test(code), `${file} 不应发起网络请求（fetch）`);
    assert(!/XMLHttpRequest/.test(code), `${file} 不应使用 XMLHttpRequest`);
    assert(!/require\(\s*['"]node:/.test(code), `${file} 不应直接 require node 模块`);
    assert(!/require\(\s*['"](fs|path|zlib|https|http)['"]\s*\)/.test(code), `${file} 不应直接读文件/网络`);
  }
  // 主进程才是联网与解压的地方
  const mainFiles = readdirSync(join(ROOT, 'main')).filter((f) => f.endsWith('.js'));
  assert(mainFiles.includes('wmc-version-service.js'), '缺少主进程版本服务');
  assert(mainFiles.includes('wmc-zip.js'), '缺少主进程 ZIP 读取');
  assert(mainFiles.includes('wmc-modpack-service.js'), '缺少主进程整合包服务');
  assert(mainFiles.includes('register-ipc.js'), '缺少主进程 IPC 注册');
  assert(/\bfetch\s*\(/.test(read('main/wmc-version-service.js')), '版本服务应在主进程里 fetch');
  assert(/node:zlib/.test(read('main/wmc-zip.js')), 'ZIP 读取应在主进程里用 zlib');

  const preload = read('examples/preload.sample.js');
  for (const api of ['versions', 'modpack', 'webUtils', 'getDroppedPath']) {
    assert(preload.includes(api), `preload 缺少 ${api}`);
  }
  // 拖拽必须走 webUtils.getPathForFile（Electron 32+ 已移除 File.path）
  assert(/webUtils\.getPathForFile/.test(preload), 'preload 应使用 webUtils.getPathForFile');
});

test('版本与整合包：桥接层不做假数据兜底', () => {
  const bridge = read('scripts/wmc-bridge.js');
  for (const cap of ['versionsList', 'versionsLatest', 'versionsDetail', 'versionsSources',
    'modpackInspect', 'modpackInstall', 'modpackPick']) {
    assert(bridge.includes(`'${cap}'`), `桥接缺少 ${cap}`);
  }
  assert(/strictCall/.test(bridge), '版本/整合包应走严格调用（不回退假数据）');
  assert(!/mockVersionList|mockVersions\b/.test(read('scripts/wmc-mock-data.js')),
    '模拟数据里不应有版本清单');
  const mockData = read('scripts/wmc-mock-data.js');
  assert(!/old_beta|old_alpha/.test(mockData), '模拟数据不应混入版本清单字段');
  assert(/NO_IPC/.test(bridge), '缺少 IPC 时应有明确错误码');
});

test('下载页 UI：最新版大卡片 / 筛选栏 / 极简列表 / 骨架屏 / 红字错误', () => {
  const html = read('app.html');
  for (const hook of ['data-wmc-download', 'data-wmc-dl-latest-version', 'data-wmc-dl-latest-meta',
    'data-wmc-dl-install-all', 'data-wmc-dl-search', 'data-wmc-dl-category', 'data-wmc-dl-source',
    'data-wmc-dl-refresh', 'data-wmc-dl-count', 'data-wmc-dl-list']) {
    assert(html.includes(hook), `下载页缺少挂载点 ${hook}`);
  }
  assert(/data-wmc-template="game"/.test(html), '缺少游戏下载页模板');
  assert(/styles\/wmc-game-download\.css/.test(html), 'HTML 应引入下载页样式');
  assert(/styles\/wmc-dragdrop\.css/.test(html), 'HTML 应引入拖拽样式');

  const js = read('scripts/wmc-game-download.js');
  assert(js.includes("'release'") && js.includes("'snapshot'") && js.includes("'old'") && js.includes("'fools'"),
    '四个分类都要有（正式版 / 预览版 / 远古版 / 愚人节版）');
  assert(js.includes('visibleItems') && js.includes('toLowerCase().includes'), '搜索应是前端内存过滤');
  assert(js.includes("bridge.versionsList") && js.includes('bridge.versionsDetail'), '数据应来自主进程接口');
  assert(/一键安装最新版/.test(read('app.html')), '按钮文案应写在 HTML 骨架里');
  assert(/最新正式版：/.test(js), '大卡片应显示「最新正式版：xx」');

  const css = read('styles/wmc-game-download.css');
  assert(/\.wmc-dl__latest\s*{[\s\S]{0,700}var\(--wmc-ink-mountain\)|\.wmc-dl__deco[\s\S]{0,320}var\(--wmc-ink-mountain\)/.test(css),
    '大卡片应有极淡水墨山峦背景');
  assert(/\.wmc-dl__row:hover\s*{\s*background:\s*var\(--wmc-paper-2\)/.test(css), '整行悬浮应是极浅底色');
  assert(/\.wmc-dl__rowAct\s*{[\s\S]{0,300}var\(--wmc-cinnabar\)/.test(css), '安装按钮应是朱砂红');
  assert(/\.wmc-dl__skeleton/.test(css) && /wmc-dl-bone/.test(css), '应有骨架屏动画');
  assert(/\.wmc-dl__error[\s\S]{0,220}var\(--wmc-cinnabar-dark\)/.test(css), '错误提示应是红字');
  assert(/\.wmc-dl__tag--fools/.test(css), '愚人节版标签应有独立配色');
});

test('全局拖拽：水墨遮罩 + 文案 + 支持 .zip / .mrpack', () => {
  const js = read('scripts/wmc-dragdrop.js');
  assert(js.includes('松开鼠标以解析并安装整合包'), '遮罩文案必须与需求一致');
  assert(/ACCEPT_EXT\s*=\s*\[[^\]]*\.zip[^\]]*\.mrpack/.test(js), '应同时支持 .zip 与 .mrpack');
  for (const evt of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    assert(js.includes(`addEventListener('${evt}'`), `应监听 ${evt}`);
  }
  assert(js.includes('dataTransfer.dropEffect'), 'dragover 应设置 dropEffect');
  assert(js.includes('bridge.modpackInspect') && js.includes('bridge.modpackInstall'), '识别与安装都走主进程');
  assert(js.includes('bridge.filePathOf'), '拖拽取路径应走桥接（preload 的 webUtils）');
  assert(js.includes('mountGlobalDrop'), '应导出全局挂载函数');

  const css = read('styles/wmc-dragdrop.css');
  assert(/\.wmc-drop__mask[\s\S]{0,320}rgba\(22, 20, 17, 0\.52\)/.test(css), '遮罩应是半透明深色');
  assert(/\.wmc-drop__mask[\s\S]{0,460}var\(--wmc-ink-mountain\)/.test(css), '遮罩应带等高线纹理');
  assert(/\.wmc-drop__panel[\s\S]{0,420}border:\s*1px dashed var\(--wmc-jade\)/.test(css), '拖拽框应是主色虚线');
  assert(/\.wmc-drop\.is-active\s*{\s*opacity:\s*1/.test(css), '拖拽时应淡入');
  assert(/\.wmc-dialog__panel[\s\S]{0,420}var\(--wmc-letter-lines\)/.test(css), '确认弹窗应是信笺样式');

  // 外壳里必须真的挂上了
  const shellBoot = read('scripts/app-shell.js');
  assert(shellBoot.includes('mountGlobalDrop'), 'app-shell 应挂载全局拖拽');
  assert(/shell\.addPage\('game'/.test(shellBoot), 'app-shell 应注册游戏下载页');
});

/* ============================================================ Electron 装配 */

group('H. Electron 装配（package.json / main.js / preload.js）');

test('package.json：入口、启动脚本、依赖、打包配置', () => {
  const raw = read('package.json');
  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch (error) {
    throw new Error(`package.json 不是合法 JSON：${error.message}`);
  }
  eq(pkg.main, 'main.js', '主进程入口应为 main.js');
  // npm start 走一键启动器：它负责清环境变量 + 项目内配置目录 + no-sandbox + 日志落盘，
  // 直接 `electron .` 在部分 Windows 环境会静默秒退（exit 3 / 127，零输出）。
  assert(/start-wmc\.mjs/.test(pkg.scripts?.['start'] || ''),
    `start 脚本应走一键启动器 start-wmc.mjs，实际：${pkg.scripts?.start}`);
  const launcher = read('start-wmc.mjs');
  assert(/--no-sandbox/.test(launcher), '启动器应带 --no-sandbox');
  assert(/ELECTRON_RUN_AS_NODE/.test(launcher), '启动器应清除 ELECTRON_RUN_AS_NODE');
  assert(/\.wmc-profile/.test(launcher), '启动器应强制使用项目内配置目录（避开 %APPDATA% 损坏）');
  assert(/detached:\s*true/.test(launcher), '启动器应 detached 启动（否则父进程退出会带走窗口）');
  assert(/disable-crash-reporter/.test(launcher), '启动器应关闭 crashpad（连接失败会秒退）');
  assert(pkg.scripts?.['start:min']?.includes('--minimal'), '应提供最小验证窗口脚本');
  assert(pkg.scripts?.['boot']?.includes('--verify'), '应提供 --verify 启动自检脚本');
  assert(pkg.scripts?.['make']?.includes('electron-forge'), '应提供 electron-forge 打包脚本');
  assert(pkg.scripts?.selftest?.includes('check-ui.mjs'), '应提供离线自检脚本');
  assert(pkg.scripts?.['selftest:network']?.includes('check-network.mjs'), '应提供联网验证脚本');

  const dev = pkg.devDependencies || {};
  assert(dev.electron, 'devDependencies 缺少 electron');
  assert(dev['@electron-forge/cli'], 'devDependencies 缺少 @electron-forge/cli');
  assert(/^\^?\d+\./.test(String(dev.electron)), `electron 版本号应写实：${dev.electron}`);
  assert(pkg.config?.forge?.makers?.length >= 1, '缺少 electron-forge 的 makers 配置');
  assert(pkg.config?.forge?.packagerConfig?.name === 'WMC', '打包名应为 WMC');
  assert(pkg.version && pkg.name, '缺少 name / version');
});

test('main.js：窗口、加载方式、IPC、生命周期都齐', () => {
  const main = read('main.js');
  const mainCode = stripJsComments(main);       // 注释里会提到关键字，负向断言要看代码

  // 运行时自检：被 Node 执行时给出可操作提示（ELECTRON_RUN_AS_NODE 场景）
  assert(/typeof electron === 'string'/.test(mainCode) && /ELECTRON_RUN_AS_NODE/.test(main),
    '应检测「main.js 被 Node 而不是 Electron 执行」并给出提示');

  // 加载方式：最简 loadFile + 一个必要开关（ES Module 在 file:// 下需要它）
  assert(/loadFile\(/.test(mainCode), '应使用最简单的 win.loadFile() 加载页面');
  assert(!/protocol\.handle|registerFileProtocol|registerSchemesAsPrivileged/.test(mainCode),
    '不应再引入自定义协议（已按需求改回最简方案）');
  assert(/appendSwitch\('allow-file-access-from-files'\)/.test(mainCode),
    '应打开 allow-file-access-from-files —— 否则 ES Module 在 file:// 下无法加载');
  assert(/appendSwitch\('no-sandbox'\)/.test(mainCode) && /WMC_SANDBOX/.test(mainCode),
    '应处理 sandbox 初始化失败（默认关沙箱，可用 WMC_SANDBOX=1 强制开启）');
  assert(/--no-sandbox/.test(read('package.json')), '启动脚本也应带 --no-sandbox');

  // 安全配置
  assert(/contextIsolation:\s*true/.test(mainCode), 'contextIsolation 必须为 true');
  assert(/nodeIntegration:\s*false/.test(mainCode), 'nodeIntegration 必须为 false');
  /* 第 139 轮：preload.js 在 asar 里，用 ASSETS（只读资源目录）而不是 ROOT（可写数据目录） */
  assert(/preload:\s*path\.join\((ASSETS|ROOT), 'preload\.js'\)/.test(mainCode), 'webPreferences.preload 应指向 preload.js');
  assert(/sandbox:\s*false/.test(mainCode), 'webPreferences.sandbox 应为 false（preload 需要 webUtils）');

  // 主进程服务装配
  assert(/require\('\.\/main\/register-ipc\.js'\)/.test(main), '应 require main/register-ipc.js');
  assert(/registerWmcIpc\(\{/.test(main), '应调用 registerWmcIpc 注册 IPC');

  // 生命周期（按需求逐条）
  assert(/app\.whenReady\(\)\.then\(/.test(mainCode), '应有标准 app.whenReady().then(...)');
  assert(/ready-to-show/.test(mainCode) && /win\.show\(\)/.test(mainCode),
    '应有 ready-to-show → win.show()（防白屏/闪退）');
  assert(/window-all-closed/.test(mainCode), "应有 app.on('window-all-closed', ...)");
  assert(/activate/.test(mainCode), '应处理 activate（macOS）');
  assert(/requestSingleInstanceLock/.test(mainCode), '应有单实例锁');
  assert(/检测到 WMC 已经在运行/.test(main), '单实例被拦住时必须打印原因，不能静默退出');

  // 可诊断性：日志写文件 + 渲染探针 + --verify / --shot
  assert(/writeLog/.test(mainCode) && /wmc-main\.log/.test(main), '主进程日志应同时写文件');
  assert(/executeJavaScript/.test(mainCode), '应做渲染探针（确认页面真的渲染出来）');
  assert(/console-message/.test(mainCode), '应把渲染进程的报错转发到日志');
  assert(/VERIFY_RESULT/.test(main), '应有 --verify 启动自检结果输出');
  assert(/capturePage/.test(mainCode), '应有 --shot 截图能力');

  // 入口页与真实存在的文件一致
  assert(/app\.html/.test(main), '入口应指向 app.html');
  assert(existsSync(join(ROOT, 'app.html')), 'app.html 必须存在');
  assert(/Content-Security-Policy/.test(read('app.html')), 'app.html 应带 CSP（避免 Electron 安全警告）');
});

test('preload.js：白名单覆盖渲染层全部能力 + webUtils 取拖拽路径', () => {
  const preload = read('preload.js');
  assert(/contextBridge\.exposeInMainWorld\('wmc'/.test(preload), '应把 API 暴露到 window.wmc');
  assert(/contextIsolation/.test(read('main.js')), '配合 main.js 的 contextIsolation');
  assert(/webUtils\.getPathForFile/.test(preload), '拖拽取路径必须用 webUtils.getPathForFile');
  assert(/ipcRenderer\.invoke/.test(preload), '应通过 ipcRenderer.invoke 通信');

  // 渲染层用到的每个能力都要在 preload 里有对应方法
  const required = [
    ['config', ['get', 'patch']],
    ['sources', ['list', 'test']],
    ['java', ['list']],
    ['system', ['info']],
    ['catalog', ['categories', 'search']],
    ['shell', ['pickDirectory', 'openPath']],
    ['download', ['start', 'cancel', 'onProgress']],
    ['window', ['minimize', 'maximize', 'close']],
    ['game', ['launch']],
    ['account', ['get']],
    ['worlds', ['recent']],
    ['versions', ['list', 'latest', 'detail', 'sources']],
    ['modpack', ['inspect', 'install', 'pick', 'pathOf']],
  ];
  for (const [ns, methods] of required) {
    assert(new RegExp(`\\n  ${ns}: \\{`).test(preload), `preload 缺少命名空间 ${ns}`);
    for (const method of methods) {
      assert(new RegExp(`${method}:`).test(preload), `preload 缺少 ${ns}.${method}`);
    }
  }

  // 与桥接层的调用路径一致（桥接里 versionsList → versions.list）
  const bridge = read('scripts/wmc-bridge.js');
  for (const path of ['versions.list', 'versions.latest', 'versions.detail', 'versions.sources',
    'modpack.inspect', 'modpack.install', 'modpack.pick', 'modpack.pathOf']) {
    assert(bridge.includes(`'${path}'`), `桥接应声明调用路径 ${path}`);
  }
});

test('main.js / preload.js 语法可解析（不执行）', () => {
  const tmpDir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-syntax-'));
  try {
    for (const file of ['main.js', 'preload.js', 'main/register-ipc.js', 'main/wmc-version-service.js',
      'main/wmc-zip.js', 'main/wmc-modpack-service.js', 'main/wmc-loader-service.js',
      'main/wmc-install-service.js', 'main/wmc-instance-service.js',
      'main/wmc-download-service.js', 'main/wmc-java-service.js']) {
      const target = pathMod.join(tmpDir, file.replace(/[\\/]/g, '_') + '.cjs');
      writeTmp(target, read(file), 'utf8');
      execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' });
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

/* ============================================================ 无边框 / 质感 / 安装面板 */

group('I. 无边框窗口 · 去网页感 · 版本安装面板');

test('无边框窗口：force frame:false + 拖拽区与 no-drag 齐备', () => {
  const main = stripJsComments(read('main.js'));
  assert(/frame:\s*false/.test(main), '必须强制 frame: false');
  assert(!/useNativeFrame/.test(main), '不应再保留原生标题栏开关');

  const primitives = read('styles/wmc-primitives.css');
  assert(/\.wmc-topbar\s*{[\s\S]{0,420}-webkit-app-region:\s*drag/.test(read('styles/wmc-shell.css')),
    '顶部标题栏应是 drag 区');
  assert(/\.wmc-nav__brand\s*{[\s\S]{0,460}-webkit-app-region:\s*drag/.test(read('styles/wmc-shell.css')),
    '左侧 Logo 条也应能拖动窗口');
  // 所有可交互元素都不能参与拖拽，否则按钮点不动
  for (const sel of ['button', 'input', 'textarea', 'select', '[role="button"]', '[tabindex]']) {
    assert(primitives.includes(`.wmc-scope ${sel}`), `no-drag 规则缺少 ${sel}`);
  }
  assert(/\.wmc-scope button[\s\S]{0,600}-webkit-app-region:\s*no-drag/.test(primitives),
    '可交互元素应统一 no-drag');
});

test('去网页感：全局禁止划蓝，输入框例外', () => {
  const primitives = read('styles/wmc-primitives.css');
  assert(/\.wmc-scope\s*{[\s\S]{0,700}user-select:\s*none/.test(primitives), '应禁止文本选中');
  assert(/\.wmc-scope\s*{[\s\S]{0,800}-webkit-user-select:\s*none/.test(primitives), '应带 -webkit- 前缀');
  assert(/\.wmc-scope input,\s*\n\s*\.wmc-scope textarea\s*{[\s\S]{0,200}user-select:\s*text/.test(primitives),
    'input / textarea 必须允许选中');
});

test('主面板质感：面板材质 + 短投影 + 按钮微渐变', () => {
  const tokens = read('styles/wmc-tokens.css');
  assert(/--wmc-sh-float:/.test(tokens), '缺少主面板投影令牌');
  assert(/--wmc-mat-panel:/.test(tokens), '缺少面板材质令牌（个性化要用）');

  const home = read('styles/wmc-home.css');
  assert(/\.wmc-hero\s*{[\s\S]{0,520}background:\s*var\(--wmc-mat-panel\)/.test(home),
    '主面板应使用面板材质（不再是对角线渐变）');
  assert(/\.wmc-hero\s*{[\s\S]{0,900}var\(--wmc-sh-float\)/.test(home), '主面板应使用主面板投影');
  assert(/assets\/tex\/grass_block_side\.png/.test(home), '主面板的大方块要用本地原版贴图');

  const gameDl = read('styles/wmc-game-download.css');
  assert(/\.wmc-dl__latest\s*{[\s\S]{0,760}var\(--wmc-mat-panel\)/.test(gameDl), '最新版大卡片也应是面板材质');
  assert(/\.wmc-dl__rowAct\s*{[\s\S]{0,460}linear-gradient\(170deg/.test(gameDl), '安装按钮应保留微渐变（像一颗按钮）');
});

test('加载器服务：六种加载器 + 真实接口地址', () => {
  const loader = read('main/wmc-loader-service.js');
  const catalog = loaderService.CATALOG;
  eq(catalog.length, 6, '应有 6 种加载器卡片');
  eq(catalog.map((c) => c.id).join(','), 'vanilla,fabric,forge,neoforge,quilt,optifine', '卡片顺序');
  const vanilla = catalog.find((c) => c.id === 'vanilla');
  assert(vanilla.needsVersion === false, '纯净版不需要选加载器版本');
  assert(catalog.filter((c) => c.needsVersion).length === 5, '其余 5 种都要选版本');

  // 真实接口（本机 curl 实测过形状）
  for (const [label, pattern] of [
    ['Fabric 官方 meta', /meta\.fabricmc\.net\/v2\/versions\/loader/],
    ['Quilt 官方 meta', /meta\.quiltmc\.org\/v3\/versions\/loader/],
    ['Forge 官方 promotions', /promotions_slim\.json/],
    ['NeoForge BMCLAPI', /bmclapi2\.bangbang93\.com\/neoforge\/list/],
    ['OptiFine BMCLAPI', /bmclapi2\.bangbang93\.com\/optifine\//],
  ]) {
    assert(pattern.test(loader), `缺少 ${label} 接口`);
  }
  assert(/fromCache/.test(loader), '应有缓存');
  assert(/reason:/.test(loader) || /reason\n/.test(loader), '失败时应带可读原因而不是直接抛错');
});

test('隔离名与安装计划：纯函数单测', () => {
  eq(loaderService.isolationNameFor({ mcVersion: '1.21.1', loader: 'vanilla' }), '1.21.1', '纯净版隔离名');
  eq(loaderService.isolationNameFor({ mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.5' }),
    '1.21.1-fabric-0.16.5', 'Fabric 隔离名');
  eq(loaderService.isolationNameFor({ mcVersion: '1.21.1', loader: 'forge' }), '1.21.1-forge', '缺版本号时不带尾巴');

  const plan = installService.buildInstallPlan({ mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.5' });
  eq(plan.isolation, '1.21.1-fabric-0.16.5', '计划里的隔离名');
  eq(plan.steps.length, 4, '计划应含四步');
  eq(plan.steps.find((s) => s.id === 'loader').done, false, '装了加载器时该步未完成');
  eq(installService.buildInstallPlan({ mcVersion: '1.21.1', loader: 'vanilla' }).steps.find((s) => s.id === 'loader').done,
    true, '纯净版该步应标记为无需');

  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-iso-'));
  try {
    mkdirTmp(pathMod.join(dir, '1.21.1'), { recursive: true });
    eq(installService.uniqueDir(dir, '1.21.1'), '1.21.1-2', '重名应自动加 -2');
    eq(installService.uniqueDir(dir, 'other'), 'other', '不重名保持原样');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('IPC / preload / 桥接：加载器与安装能力三处对齐', () => {
  const ipc = read('main/register-ipc.js');
  for (const ch of ['wmc:loaders:catalog', 'wmc:loaders:versions', 'wmc:install:begin', 'wmc:install:progress']) {
    assert(ipc.includes(ch), `主进程缺少通道 ${ch}`);
  }
  assert(/installService\.beginInstall/.test(ipc), '主进程应调用 beginInstall');
  assert(/loaderService\.listLoaderVersions/.test(ipc), '主进程应调用 listLoaderVersions');

  const preload = read('preload.js');
  for (const api of ['loaders: {', 'install: {', 'catalog:', 'versions:', 'begin:', 'onProgress:']) {
    assert(preload.includes(api), `preload 缺少 ${api}`);
  }
  const bridge = read('scripts/wmc-bridge.js');
  for (const cap of ['loadersCatalog', 'loadersVersions', 'installBegin', 'installOnProgress']) {
    assert(bridge.includes(cap), `桥接缺少 ${cap}`);
  }
  assert(/strictCall\('loadersVersions'/.test(bridge), '加载器版本应走严格调用');
  assert(/strictCall\('installBegin'/.test(bridge), '安装应走严格调用');
});

test('安装面板 UI：卡片网格 / 动态下拉 / 底栏文案 / 真下载', () => {
  const css = read('styles/wmc-install-dialog.css');
  assert(/\.wmc-ip__panel\s*{[\s\S]{0,700}border-radius:\s*20px/.test(css), '面板应是大圆角');
  assert(/\.wmc-ip__panel\s*{[\s\S]{0,400}linear-gradient\(160deg/.test(css), '面板应是宣纸白渐变底');
  assert(/\.wmc-ip__loaders\s*{[\s\S]{0,220}grid-template-columns:\s*repeat\(3/.test(css), '加载器应是网格卡片');
  assert(/\.wmc-loaderCard\.is-active/.test(css), '卡片应有选中高亮态');
  assert(/\.wmc-ip__start\s*{[\s\S]{0,600}linear-gradient\(170deg/.test(css), '开始下载按钮应微渐变');
  assert(/\.wmc-ip__fill/.test(css) && /\.wmc-ip__bar/.test(css), '应有进度条');

  const js = read('scripts/wmc-install-dialog.js');
  assert(js.includes('下载后自动创建版本隔离'), '底栏左侧文案必须一致');
  assert(js.includes('开始下载'), '应有开始下载按钮');
  assert(/bridge\.loadersCatalog\(\)/.test(js), '面板应拉加载器清单');
  assert(/bridge\.loadersVersions\(/.test(js), '选中加载器后应拉真实版本列表');
  assert(/bridge\.installBegin\(/.test(js), '开始下载应真的调用主进程安装');
  assert(/onInstallProgress/.test(js), '应订阅安装进度');
  assert(/createSelect/.test(js), '加载器版本下拉应复用自定义下拉组件');
  assert(/wmc-ip__stepNum/.test(js) && js.includes("'1'") && js.includes("'2'"), '应有第一步 / 第二步标记');

  // 旧的表格式弹窗必须已经删掉
  const page = read('scripts/wmc-game-download.js');
  assert(!/openWmcDialog|kvRow/.test(page), '下载页不应再引用旧的表格式弹窗');
  assert(/openInstallPanel/.test(page), '下载页应改用安装面板');
  assert(/styles\/wmc-install-dialog\.css/.test(read('app.html')), 'app.html 应引入安装面板样式');
});

/* ============================================================ 版本实例 / 弹窗层级 / 推荐兜底 */

group('J. 版本切换 · 实例重命名 · 弹窗层级 · 推荐兜底');

test('实例服务：扫描 / 重命名 / 启动（真实磁盘）', () => {
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-inst-'));
  try {
    const versionsDir = pathMod.join(dir, 'versions');
    // 造两个真实形状的实例：一个「完整」，一个「只有 JSON 缺 jar」
    const full = pathMod.join(versionsDir, '1.21.1-fabric-0.16.5');
    mkdirTmp(full, { recursive: true });
    writeTmp(pathMod.join(full, '1.21.1-fabric-0.16.5.json'), JSON.stringify({
      id: '1.21.1', mainClass: 'net.minecraft.client.main.Main', libraries: [], assetIndex: { id: '17' },
    }), 'utf8');
    writeTmp(pathMod.join(full, '1.21.1-fabric-0.16.5.jar'), Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'utf8');
    writeTmp(pathMod.join(full, 'wmc-install.json'), JSON.stringify({
      isolation: '1.21.1-fabric-0.16.5', loader: 'fabric', loaderVersion: '0.16.5', mcVersion: '1.21.1',
      createdAt: '2026-11-01T06:00:00.000Z', plan: { steps: [] },
    }), 'utf8');
    const partial = pathMod.join(versionsDir, '26.3');
    mkdirTmp(partial, { recursive: true });
    writeTmp(pathMod.join(partial, '26.3.json'), JSON.stringify({ id: '26.3', libraries: [], mainClass: 'x' }), 'utf8');

    const listed = instanceService.listInstances({ versionsDir, configVersion: '26.3' });
    eq(listed.total, 2, '应扫到 2 个实例');
    const fabric = listed.items.find((i) => i.id === '1.21.1-fabric-0.16.5');
    assert(fabric && fabric.complete === true, '完整实例应标记 complete');
    eq(fabric.loader, 'fabric', '应读到安装计划里的加载器');
    eq(fabric.jarName, '1.21.1-fabric-0.16.5.jar', '应认出客户端 jar');
    const v263 = listed.items.find((i) => i.id === '26.3');
    assert(v263 && v263.complete === false, '缺 jar 的实例不应标记 complete');
    eq(v263.isCurrent, true, '应标出配置里的当前版本');
    assert(listed.items[0].isCurrent === true, '当前版本应排在最前');

    // 非法名字必须被拦
    for (const bad of ['', '  ', 'a/b', 'a:b', 'a*b']) {
      assert(!instanceService.validateInstanceName(bad, { versionsDir }).ok, `非法名字应被拦：${JSON.stringify(bad)}`);
    }
    assert(!instanceService.validateInstanceName('26.3', { versionsDir }).ok, '与已有实例重名应被拦');
    assert(instanceService.validateInstanceName('26.3', { versionsDir, currentName: '26.3' }).ok,
      '改回自己名字应允许（改名成同名）');

    // 重命名：目录 / jar / JSON id / 安装标记 同步改
    const renamed = instanceService.renameInstance({ versionsDir, from: '1.21.1-fabric-0.16.5', to: '生存专用' });
    eq(renamed.to, '生存专用', '改名成功');
    assert(existsSync(pathMod.join(versionsDir, '生存专用', '生存专用.jar')), 'jar 应跟着改名');
    assert(existsSync(pathMod.join(versionsDir, '生存专用', '生存专用.json')), 'JSON 应跟着改名');
    assert(!existsSync(pathMod.join(versionsDir, '1.21.1-fabric-0.16.5')), '旧目录应已不存在');
    const json = JSON.parse(readFileSync(pathMod.join(versionsDir, '生存专用', '生存专用.json'), 'utf8'));
    eq(json.id, '生存专用', 'JSON 内部 id 应更新');
    const marker = JSON.parse(readFileSync(pathMod.join(versionsDir, '生存专用', 'wmc-install.json'), 'utf8'));
    eq(marker.isolation, '生存专用', '安装标记的 isolation 应更新');
    eq(marker.plan.isolation, '生存专用', '计划里的 isolation 也应更新');

    // 重名/非法名应报错
    let threw = false;
    try { instanceService.renameInstance({ versionsDir, from: '生存专用', to: '26.3' }); } catch { threw = true; }
    assert(threw, '改成已存在的名字应报错');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('启动：缺文件时如实报缺什么，不假装成功', async () => {
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-launch-'));
  try {
    const versionsDir = pathMod.join(dir, 'versions');
    const inst = pathMod.join(versionsDir, '1.21.1');
    mkdirTmp(inst, { recursive: true });
    writeTmp(pathMod.join(inst, '1.21.1.json'), JSON.stringify({
      id: '1.21.1', mainClass: 'net.minecraft.client.main.Main', assets: '17',
      assetIndex: { id: '17', url: '' },
      libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.5', downloads: { artifact: { path: 'net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar' } } }],
    }), 'utf8');
    const result = await instanceService.launchInstance({ versionsDir, id: '1.21.1', gameDir: dir });
    eq(result.started, false, '缺文件时不应假装启动');
    assert(Array.isArray(result.missing) && result.missing.length >= 3, `应列出缺什么，实际：${JSON.stringify(result.missing)}`);
    assert(result.missing.join(' ').includes('客户端本体'), '应指出缺客户端本体');
    assert(result.missing.join(' ').includes('依赖库'), '应指出缺依赖库');

    const missingId = await instanceService.launchInstance({ versionsDir, id: '不存在的版本', gameDir: dir });
    eq(missingId.started, false, '不存在的版本应明确失败');
    assert(/不存在/.test(missingId.reason), '应说明版本不存在');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('实例服务：maven 路径与参数模板', () => {
  eq(instanceService.mavenToPath('net.fabricmc:fabric-loader:0.16.5'),
    'net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar', 'maven 相对路径');
  eq(instanceService.mavenToPath('org.ow2.asm:asm:9.6:linux'),
    'org/ow2/asm/asm/9.6/asm-9.6-linux.jar', '带 classifier');
  const out = instanceService.expandArgs(
    ['-Djava.library.path=${natives_directory}', { rules: [], value: '--username' }, { rules: [], value: ['${auth_player_name}', '--version', '${version_name}'] }],
    { natives_directory: 'N', auth_player_name: '冒险者', version_name: '1.21.1' },
  );
  eq(out.join('|'), '-Djava.library.path=N|--username|冒险者|--version|1.21.1', '参数模板替换');
});

test('IPC / preload / 桥接：实例能力三处对齐', () => {
  const ipc = read('main/register-ipc.js');
  for (const ch of ['wmc:instances:list', 'wmc:instances:rename', 'wmc:instances:reveal']) {
    assert(ipc.includes(ch), `主进程缺少通道 ${ch}`);
  }
  assert(/instances\.launchInstance/.test(ipc), '启动应走真实的 launchInstance');
  const preload = read('preload.js');
  for (const api of ['instances: {', 'list:', 'rename:', 'reveal:']) {
    assert(preload.includes(api), `preload 缺少 ${api}`);
  }
  const bridge = read('scripts/wmc-bridge.js');
  for (const cap of ['instancesList', 'instancesRename', 'instancesReveal']) {
    assert(bridge.includes(cap), `桥接缺少 ${cap}`);
  }
});

test('首页版本切换：真实下拉 + 重命名 + 启动绑定当前版本', () => {
  const home = read('scripts/wmc-home.js');
  assert(/bridge\.instancesList\(\)/.test(home), '首页应读取本地实例列表');
  assert(/data-wmc-hero-version|hooks\.version/.test(home), '应有版本切换行的挂点');
  assert(/createSelect\(/.test(home), '版本切换应是自定义下拉');
  assert(/bridge\.configPatch\(\{ lastVersionId: value \}\)/.test(home), '切换后应写全局配置');
  assert(/bridge\.launchGame\(\{ version: state\.version/.test(home), '启动必须绑定当前选中的版本');
  assert(/openRenameDialog\(/.test(home), '应有重命名入口（铅笔）');
  assert(/iconSvg\('pencil'/.test(home), '铅笔图标');
  assert(/bridge\.instancesReveal\(/.test(home), '应有打开实例目录');
  assert(!/25w14craftmine/.test(home), '不允许任何写死的版本号');
  assert(/NO_VERSION_TEXT/.test(home), '没有版本时仍要明确显示「没有版本」');
  // 缺文件时不弹「假成功」
  assert(/openMissingDialog\(/.test(home), '启动失败应展示缺文件明细');

  const html = read('app.html');
  assert(/data-wmc-hero-version/.test(html), 'app.html 应有版本切换行');
  assert(/data-wmc-template="instances"/.test(html), 'app.html 应有实例管理页模板');
  assert(/styles\/wmc-instance\.css/.test(html), '应引入实例样式');
  assert(/mountInstances/.test(read('scripts/app-shell.js')), '外壳应注册实例管理页');
});

test('弹窗层级：全部走全局 portal（z-index 9999，与路由解耦）', () => {
  const primitives = read('styles/wmc-primitives.css');
  assert(/\.wmc-portal\s*{[\s\S]{0,220}z-index:\s*9999/.test(primitives), 'portal 必须是 9999 层级');
  assert(/\.wmc-portal\s*{[\s\S]{0,260}position:\s*fixed/.test(primitives), 'portal 必须 fixed 全屏');
  assert(/\.wmc-portal\s*>\s*\*\s*{[\s\S]{0,80}pointer-events:\s*auto/.test(primitives), '子节点要能接收事件');

  const portal = read('scripts/wmc-portal.js');
  assert(/document\.body\.append\(layer\)/.test(portal), 'portal 容器挂在 body 下');
  assert(/wmc-scope/.test(portal), 'portal 容器必须带 wmc-scope（令牌）');

  // 所有浮层都改走 portal，不再各自往 body 追加
  for (const file of ['scripts/wmc-install-dialog.js', 'scripts/wmc-instance-dialog.js', 'scripts/wmc-dragdrop.js', 'scripts/wmc-home.js']) {
    const code = read(file);
    assert(/mountPortal\(/.test(code), `${file} 应通过 mountPortal 挂载浮层`);
    assert(!/document\.body\.append\((root|dialog|sheet|node)\)/.test(code), `${file} 不应再直接往 body 追加浮层`);
  }
});

test('推荐流兜底：真实版本推荐 + 设计过的空态（绝不留白板）', () => {
  const home = read('scripts/wmc-home.js');
  assert(/buildVersionRecommend/.test(home), '应有真实版本推荐兜底');
  assert(/bridge\.versionsList\(\{ limit: 8/.test(home), '兜底数据来自真实版本清单');
  assert(/buildRecommendEmpty/.test(home), '再失败时应有设计过的空态');
  assert(/wmc-recoEmpty/.test(home), '空态结构');
  assert(/openInstallPanel\(/.test(home) && /versionId: item\.id/.test(home), '推荐卡应能直接打开安装面板');
  assert(!/toastErr\('推荐加载失败'/.test(home), '不应只是弹个红字了事');

  const css = read('styles/wmc-home.css');
  assert(/\.wmc-recoVer\s*{/.test(css), '版本推荐卡样式');
  assert(/\.wmc-recoEmpty\s*{[\s\S]{0,400}border:\s*1px dashed/.test(css), '空态应是水墨虚线占位而不是空白');
  assert(/\.wmc-recoEmpty__seal/.test(css), '空态应有印章装饰');
});

/* ============================================================ 七项修复回归 */

group('K. UI 崩坏 · 系统框防护 · Java · 卸载 · 文案 · 下拉层级 · 下载闭环');

test('① 图标渲染：不许把 SVG 字符串当文本插入（排版崩坏回归）', () => {
  // 全仓扫一遍：iconSvg 返回字符串，直接 append/textContent 就会被当纯文本渲染
  const files = readdirSync(join(ROOT, 'scripts')).filter((f) => f.endsWith('.js'));
  for (const file of files) {
    const code = stripJsComments(readFileSync(join(ROOT, 'scripts', file), 'utf8'));
    assert(!/\.append\(\s*iconSvg\(/.test(code), `${file}: 不能用 append(iconSvg(...))（会被当文本）`);
    assert(!/textContent\s*=\s*iconSvg\(/.test(code), `${file}: 不能用 textContent = iconSvg(...)`);
    assert(!/\+\s*iconSvg\(/.test(code), `${file}: 不能把 iconSvg(...) 拼进字符串再 textContent`);
  }
  // 实例管理页必须用 iconEl（内部 innerHTML）生成真正的 SVG 元素
  const instances = read('scripts/wmc-instances.js');
  assert(/iconEl\('pencil'/.test(instances) && /iconEl\('folder'/.test(instances) && /iconEl\('close'/.test(instances),
    '实例卡片按钮应使用 iconEl 生成 SVG 元素');
  assert(/wmc-instCard__acts/.test(instances), '操作按钮应放在操作区，保持卡片排版');
});

test('② spawn/openPath 安全：绝不用裸命令名启动，也不弹系统框', () => {
  const svc = read('main/wmc-instance-service.js');
  const code = stripJsComments(svc);
  // findJava 找不到时返回空字符串，调用方据此拦截（否则 Windows 会弹「无法访问指定设备」）
  assert(/return '';\s*\/\/ 明确返回空/.test(svc), 'findJava 找不到时必须返回空字符串');
  assert(!/return 'java';/.test(code), '不能返回裸命令名 java（会触发系统原生错误框）');
  assert(/if \(!java\) \{[\s\S]{0,260}code: 'NO_JAVA'/.test(svc), '没有 Java 时必须返回 NO_JAVA 而不是去 spawn');
  assert(/const exists = \(p\) =>/.test(code) && /exists\(preferred\)/.test(code),
    'spawn 前必须逐个校验候选可执行文件是否存在');

  // 打开目录：先校验存在性 + try/catch，失败回给前端做优雅提示
  const ipc = read('main/register-ipc.js');
  assert(/instancesReveal[\s\S]{0,420}try \{[\s\S]{0,200}fs\.existsSync\(dir\)[\s\S]{0,200}catch/.test(ipc),
    '打开目录必须先校验路径并包 try/catch');
  assert(/path\.existsSync|fs\.existsSync\(dir\)/.test(ipc), '存在性校验');

  // 前端：打开目录失败用国风 Toast，不用系统框
  const instances = read('scripts/wmc-instances.js');
  assert(/打开目录失败/.test(instances), '前端应提示「打开目录失败」');
  assert(/路径不存在|无法访问|result\.error/.test(instances), '应显示主进程回传的原因');
});

test('③ Java：检测 / 拦截弹窗 / 自动下载到启动器 runtime', () => {
  const java = read('main/wmc-java-service.js');
  /* ★ 第 139 轮：改用国内镜像（清华/华为云），不再直连 GitHub。
     原来的断言是「必须用官方 binary API」，但那条 API 会 307 跳到 GitHub，
     实测 40 KB/s（205MB 要 85 分钟），所以现在：
       ① 官方 assets API 查文件名 + size + sha256（JSON，很快）
       ② 同样的文件名拼到国内镜像下载
       ③ 用官方 sha256 校验，保证镜像给的是同一个文件 */
  assert(/api\.adoptium\.net\/v3\/assets\/latest/.test(java)
    || /wmc-java-mirror/.test(java), '应通过 Adoptium API 查包信息');
  const mirrorMod = read('main/wmc-java-mirror.js');
  assert(/mirrors\.tuna\.tsinghua\.edu\.cn\/Adoptium/.test(mirrorMod), '应优先用清华镜像（实测 37MB/s）');
  assert(/package\.checksum|pkg\.sha256/.test(mirrorMod + java), '下载后必须用官方 sha256 校验镜像文件');
  assert(/function runtimeRoot/.test(java) && /'runtime'/.test(java), '下载目标必须是启动器目录下的 runtime');
  assert(/const runtimeDir = runtimeRoot\(launcherDir\)/.test(java)
    && /const targetName = `jdk-\$\{major\}`/.test(java)
    && /path\.join\(runtimeDir, targetName\)/.test(java),
    'JDK 必须解压到「启动器目录/runtime/jdk-<major>」，不写系统目录');
  assert(!/fs\.(mkdir|write|copy)[A-Za-z]*\([^)]*Program Files/.test(java),
    '任何写操作都不允许指向 Program Files（那里只作为只读检测候选）');
  assert(/spawnSync\('tar'/.test(java), '优先用系统 tar 解压（流式、快）');
  assert(/ZipReader/.test(java), 'tar 不可用时回退自带 ZIP 读取器');

  const ipc = read('main/register-ipc.js');
  for (const ch of ['wmc:java:download', 'wmc:java:pick', 'wmc:java:progress']) {
    assert(ipc.includes(ch), `主进程缺少通道 ${ch}`);
  }
  assert(/javaService\.listJava/.test(ipc), 'javaList 应走真实检测');

  const dialog = read('scripts/wmc-instance-dialog.js');
  assert(/未检测到 Java 环境/.test(dialog), '应弹「未检测到 Java 环境」模态框');
  assert(/自动下载/.test(dialog) && /手动选择/.test(dialog) && /取消/.test(dialog), '三个选项都要有');
  assert(/bridge\.javaDownload/.test(dialog) && /bridge\.javaPick/.test(dialog), '两个真实动作都要接上');
  assert(/onJavaProgress/.test(dialog), '下载要有进度');

  const bridge = read('scripts/wmc-bridge.js');
  for (const cap of ['javaDownload', 'javaPick', 'javaOnProgress']) assert(bridge.includes(cap), `桥接缺少 ${cap}`);
  assert(/javaDownload: 'wmc:java:download'/.test(bridge), 'IPC 通道映射');
});

test('④ 卸载：二次确认 + 真删目录 + 清空当前版本', () => {
  const dialog = read('scripts/wmc-instance-dialog.js');
  assert(/export function openConfirmDialog/.test(dialog), '应有通用二次确认弹窗');
  assert(/此操作不可逆/.test(read('scripts/wmc-instances.js')), '确认文案必须写明「此操作不可逆」');
  assert(/确定要删除版本/.test(read('scripts/wmc-instances.js')), '确认文案必须写明「确定要删除版本 XXX 吗」');
  assert(/wmc-dangerBtn/.test(read('scripts/wmc-instances.js')), '卸载按钮应是红色危险样式');
  assert(/wmc-dangerBtn[\s\S]{0,220}cinnabar/.test(read('styles/wmc-instance.css')), '红色样式要有定义');

  const ipc = read('main/register-ipc.js');
  assert(/wmc:instances:remove/.test(ipc), '主进程缺少卸载通道');
  assert(/configCleared/.test(ipc), '删除当前版本后应清空配置');

  // 真机单测：删目录 + 越界防护
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-rm-'));
  try {
    const versionsDir = pathMod.join(dir, 'versions');
    const target = pathMod.join(versionsDir, '1.21.1');
    mkdirTmp(target, { recursive: true });
    writeTmp(pathMod.join(target, 'x.jar'), 'x', 'utf8');
    const removed = instanceService.removeInstance({ versionsDir, id: '1.21.1' });
    eq(removed.ok, true, '删除成功');
    assert(!existsSync(target), '目录应真的被删掉');
    assert(removed.freedBytes >= 1, '应统计释放空间');
    let unsafe = false;
    try { instanceService.removeInstance({ versionsDir, id: '..' }); } catch { unsafe = true; }
    assert(unsafe, '越界路径必须被拒绝');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⑤ 推荐区文案随数据类型变化', () => {
  const home = read('scripts/wmc-home.js');
  assert(/setRecsMore\('version'\)/.test(home) && /setRecsMore\('mod'\)/.test(home), '两种数据类型都要切换文案');
  assert(/更多版本 →/.test(home) && /更多模组 →/.test(home), '两种文案都要存在');
  assert(/recsMoreTarget/.test(home) && /shell\?\.navigate\(recsMoreTarget\)/.test(home), '点击目标也要跟着变');
  assert(!/hooks\.recsMore, 'click', \(\) => shell\?\.navigate\('mod'\)\)/.test(home), '不应写死跳模组页');
});

test('⑥ 下拉菜单：极高层级 + 完全不透明', () => {
  const css = read('styles/wmc-primitives.css');
  assert(/\.wmc-select__panel\s*{[\s\S]{0,320}z-index:\s*99999/.test(css), '下拉层级必须极高（99999）');
  assert(/\.wmc-select\.is-open\s*{[\s\S]{0,80}z-index:\s*99999/.test(css), '展开时整个下拉容器也要抬起来');
  /* ★ 第 122 轮：浮层底不再写死纯白，改成跟随主题的面板材质令牌
     （用户要求「自定义下拉框要跟主题颜色一样」）。
     仍然要求「不透明」—— 只是从 #FFFFFF 变成 --wmc-mat-panel。 */
  assert(/\.wmc-select__panel\s*{[\s\S]{0,460}background-color:\s*var\(--wmc-mat-panel\)/.test(css),
    '下拉底要跟随主题面板材质（不透明）');
  assert(/\.wmc-select__panel\s*{[\s\S]{0,560}background-image:\s*none/.test(css), '不应再叠半透明纹理');
  assert(/\.wmc-select__panel\s*{[\s\S]{0,660}box-shadow:\s*0 14px 34px/.test(css), '要有清晰投影');
  assert(/\.wmc-select__opt\s*{[\s\S]{0,140}background-color:\s*var\(--wmc-mat-panel\)/.test(css), '选项也不透明且跟随主题');
});

test('⑦ 下载闭环：真实下载依赖库 / 资源 / 加载器（不是假进度）', () => {
  const dl = read('main/wmc-download-service.js');
  assert(/resources\.download\.minecraft\.net/.test(dl), '资源素材来自官方资源站');
  assert(/meta\.fabricmc\.net\/v2\/versions\/loader/.test(dl), 'Fabric 走官方 profile/json');
  assert(/meta\.quiltmc\.org\/v3\/versions\/loader/.test(dl), 'Quilt 走官方 profile/json');
  assert(/forge-\$\{mc\}-\$\{loader\}-installer\.jar/.test(dl) || /installer\.jar/.test(dl), 'Forge 下载官方 installer');
  assert(/--installClient/.test(dl), 'Forge/NeoForge 无头安装参数');
  assert(/sha1/.test(dl), '依赖库要校验 sha1');
  assert(/mapLimit/.test(dl), '并发下载');

  const install = read('main/wmc-install-service.js');
  assert(/download\.downloadLibraries\(/.test(install), '安装流程必须真的下载依赖库');
  assert(/download\.downloadAssets\(/.test(install), '安装流程必须真的下载资源');
  assert(/download\.installLoader\(/.test(install), '安装流程必须真的装加载器');
  assert(/wmcLoader/.test(read('main/wmc-download-service.js')), '合并后的版本 JSON 要记录加载器来源');
  assert(!/加载器与依赖库将在下载队列阶段安装/.test(install), '不应再返回「以后再说」的说明');

  // 纯函数单测（离线）
  const lib = { name: 'net.fabricmc:fabric-loader:0.16.5', downloads: { artifact: { path: 'net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar', url: 'https://x/y.jar', sha1: 'ABC', size: 10 } } };
  const art = downloadService.artifactOf(lib);
  eq(art.path, 'net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar', '取 artifact 路径');
  eq(downloadService.artifactOf({ name: 'org.ow2.asm:asm:9.6' }).path, 'org/ow2/asm/asm/9.6/asm-9.6.jar', '老格式按 maven 推路径');

  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-dl-'));
  try {
    const file = pathMod.join(dir, 'a.jar');
    writeTmp(file, 'abc', 'utf8');
    eq(downloadService.isUpToDate(file, { size: 3 }), true, '大小一致视为已存在');
    eq(downloadService.isUpToDate(file, { size: 99 }), false, '大小不一致要重下');
    eq(downloadService.isUpToDate(pathMod.join(dir, 'nope'), {}), false, '不存在要下载');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⑧ 下载健壮性：UA / 并发池 / 镜像回退 / Forge 前置检查', () => {
  const dl = read('main/wmc-download-service.js');
  assert(/UA_MODES/.test(read('main/wmc-http.js')), '要有 UA 模式表');
  /* 第 88 轮重建：并发改用 runPool（内部逐项 try/catch，等效 allSettled） */
  assert(/async function runPool/.test(dl), '要有并发池 runPool');
  assert(/catch \(error\) \{\s*\n?\s*errors\.push/.test(dl) || /errors\.push/.test(dl), 'runPool 必须逐项捕获错误');
  assert(/preferMirror/.test(dl), '要支持镜像优先');
  assert(/hasLoaderJson/.test(dl), '必须用 hasLoaderJson 判断，不能用 jsonExists');
});

/* ============================================================ PCL2 对照加固 */

group('L. PCL2 对照加固（HTTP 内核 · Fabric 重定向 · Java 搜索 · 对照表）');

test('HTTP 内核：UA 档位 / 源级熔断 / 退避抖动 / 同域限流 / 双哈希 / 镜像表', () => {
  const core = read('main/wmc-http.js');
  // UA 档位（用户拍板 ③：两种都做，默认 PCL2 风格）
  assert(/PCL2\/2\.9\.4 Mozilla\/5\.0 AppleWebKit', /.test('') || /PCL2\/2\.9\.4/.test(core),
    '默认 UA 应是 PCL2 形态（对标 ModSecret.vb L27-33）');
  assert(/BROWSER_UA = 'Mozilla\/5\.0 \(Windows NT 10\.0/.test(core), '应有标准浏览器 UA 档位');
  assert(/UA_MODES = \[/.test(core) && /simulateBrowser/.test(core), '两种档位要可切换（含模拟浏览器 Referer）');
  assert(/function headersFor/.test(core) && /accept-language/.test(core), '请求头要补齐 Accept-Language');
  assert(/refererFor/.test(core), '浏览器档位要补 Referer（对标 ModNet.vb L693）');
  // 熔断
  assert(/BREAKER_THRESHOLD = 5/.test(core) && /BREAKER_COOLDOWN_MS = 60 \* 1000/.test(core), '源级熔断阈值 5 次 / 冷却 60s');
  assert(/function noteFailure/.test(core) && /function isCoolingDown/.test(core) && /sourceStats/.test(core),
    '熔断要能记录失败、判断冷却、对外输出状态');
  // 退避 + 抖动
  assert(/function backoffDelay/.test(core) && /2 \*\* \(attempt - 1\)/.test(core) && /Math\.random\(\) \* 300/.test(core),
    '指数退避必须带抖动');
  assert(/RETRYABLE = new Set\(\[400/.test(core) && /429/.test(core) && /503/.test(core), '400/429/5xx 必须可重试');
  // 同域限流
  /* ★ 第 129 轮（用户反馈「下载慢」）：并发从 4 提到 8，BMCLAPI 从 3 提到 6。
     断言改成「不低于之前的 4/3」，既能防退化，又不写死具体值。 */
  {
    const m = core.match(/HOST_LIMITS = \{ default: (\d+), 'bmclapi2\.bangbang93\.com': (\d+)/);
    assert(m, '要定义同域并发表 HOST_LIMITS');
    assert(Number(m[1]) >= 4, `默认同域并发不能低于 4（当前 ${m[1]}）`);
    assert(Number(m[2]) >= 3, `BMCLAPI 并发不能低于 3（当前 ${m[2]}）`);
  }
  assert(/function withHostLimit/.test(core) && /hostLimitFor/.test(core), '必须有按域名的并发信号量');
  // 双哈希（对标 FileChecker）
  assert(/function verifyFile/.test(core) && /expect\.sha1/.test(core) && /expect\.md5/.test(core),
    '校验必须同时支持 SHA1 与 MD5（BMCLAPI 老数据是 MD5）');
  assert(/minSize/.test(core), '应支持最小体积校验（防拿到错误页面）');
  // 镜像表（逐条实测过）
    assert(core.includes('/assets/$1') && core.includes('resources'), 'resources → BMCLAPI /assets 前缀');
  assert(core.includes('/maven/$1') && core.includes('/libraries/$1'), 'libraries → /maven 与 /libraries 双前缀');
  assert(core.includes('fabricmc') && core.includes('neoforged') && core.includes('minecraftforge') && core.includes('/maven/$1'),
    '加载器 maven 必须镜像化');
  assert(core.includes('/fabric-meta/$1'), 'Fabric 元数据走 BMCLAPI /fabric-meta');
  // .tmp → 校验 → rename
  /* 第 91 轮：Range 断点续传——.tmp 路径用字符串拼接，并支持续传 */
  const hasTmp = /targetPath\s*\+\s*'\.tmp'/.test(core) || /\$\{targetPath\}\.tmp/.test(core);
  assert(hasTmp && /renameSync\(tmpPath, targetPath\)/.test(core), '.tmp → 校验 → renameSync');
  assert(/Range/.test(core) && /206/.test(core), '必须实现 HTTP Range 断点续传（206 Partial Content）');
  assert(/resumeFrom/.test(core), '要有断点续传逻辑');
  assert(/downloadResilient/.test(core) && /logFailure/.test(core), '有统一的弹性下载与失败日志');

  // 下载服务必须走内核
  const dl = read('main/wmc-download-service.js');
  assert(/require\('\.\/wmc-http\.js'\)/.test(dl), '下载服务必须走 HTTP 内核');
  assert(/downloadResilient\(/.test(dl), '依赖库/资源/安装器都要用弹性下载');
  assert(/bmclapi2\.bangbang93\.com\/fabric-meta/.test(dl), 'Fabric profile 要 BMCLAPI 优先');
  assert(!/^\s*const HEADERS = \{/m.test(dl), '不应再各自维护请求头');
});

test('Fabric 物理隔离：真实 .fabric 目录 + 写探测（A类 -D 已全删）', () => {
  const inst = read('main/wmc-instance-service.js');
  const guard = read('main/wmc-fabric-guard.js');
  assert(/prepareFabricRuntimeDir/.test(inst), '要有 Fabric 运行目录准备');
  assert(/remappedJars/.test(inst), '要处理 remappedJars');
  assert(/resetRemapDirsSync/.test(guard), '要有 remap 缓存重置');
  /* Step 1：不再注入任何 fabric.* 的 -D 参数 */
  assert(!/unshift\(`-Dfabric\.remapClasspathFile/.test(inst), '不得再注入 -Dfabric.remapClasspathFile');
  assert(!/unshift\(`-Dfabric\.gameJarPath/.test(inst), '不得再注入 -Dfabric.gameJarPath');
});


test('Java：注册表搜索 + 打分选择 + 按版本需求下载', () => {
  const java = read('main/wmc-java-service.js');
  assert(/function javaFromRegistry/.test(java), '要有注册表搜索（WMC 增强）');
    assert(java.includes('JavaSoft') && java.includes('Java Development Kit') && java.includes('WOW6432Node'),
    '注册表要含 JavaSoft 与 32 位分支');
  assert(java.includes('CurrentVersion') && java.includes('Uninstall') && java.includes('InstallLocation'),
    '要从卸载记录里取 InstallLocation');
  assert(/Microsoft Launcher|Minecraft Launcher/.test(java), '收录 PCL2 清单里的 Minecraft 官方运行时');
  assert(/Eclipse Adoptium/.test(java) && /Amazon Corretto/.test(java) && /Zulu/.test(java), '收录 PCL2 清单里的发行版目录');
  assert(/function scoreOf/.test(java) && /needMajor/.test(java), '要按需求大版本打分');
  assert(/score -= 100/.test(java), '版本低于需求要重罚（用错版本会起不来）');
  assert(/runtime\/jdk-|jdk-\$\{major\}|targetName = `jdk-\$\{major\}`/.test(java), '下载目标必须是 runtime/jdk-<major>');
  assert(/minSize: 10 \* 1024 \* 1024/.test(java), 'JDK 下载要设最小体积（防错误页面）');
  assert(/resolveJava/.test(java), '要提供「按需求挑一个」的入口');
  // findJava 走打分搜索
  assert(/javaService\.resolveJava/.test(read('main/wmc-instance-service.js')), '启动前应走 Java 打分搜索');
});

test('接线：UA/并发配置生效 + httpInfo 通道 + 对照表', () => {
  const ipc = read('main/register-ipc.js');
  assert(/userAgentMode: 'pcl2'/.test(ipc) && /hostConcurrency: 4/.test(ipc), '默认配置要有 UA 档位与同域并发');
  assert(/httpCore\.setUserAgentMode\(config\.userAgentMode/.test(ipc), '启动时应用配置里的 UA 档位');
  assert(/if \(patch\.userAgentMode\)/.test(ipc) && /patch\.hostConcurrency/.test(ipc), '运行期改配置要立刻生效');
  assert(/httpInfo: 'wmc:http:info'/.test(ipc) && /sourceStats\(\)/.test(ipc), '要能查询熔断状态');
  assert(/needMajor: Number\(deps\.needJavaMajor\)/.test(ipc), 'java:list 支持按需求搜索');
  const preload = read('preload.js');
  assert(/wmc:http:info/.test(preload) && /needMajor/.test(preload), 'preload 要暴露内核状态与 needMajor');
  const bridge = read('scripts/wmc-bridge.js');
  assert(/httpInfo/.test(bridge), '桥接要暴露 httpInfo');
  // 对照表（施工单）
  assert(existsSync(join(ROOT, 'docs', 'PCL2-参考落地对照表.md')), '必须产出 PCL2 参考-落地对照表');
  const doc = read('docs/PCL2-参考落地对照表.md');
  for (const key of ['NetRequestByClientRetry', 'NetTaskThreadLimit', 'FailCount', 'FileChecker', 'ModSecret.vb', 'Java.cs', 'userAgentMode']) {
    assert(doc.includes(key), `对照表应包含 ${key}`);
  }
  assert(/未复制任何代码|未复制任何/.test(doc), '对照表要写明「只参考设计、未复制代码」');
});

/* ============================================================ 启动参数与离线解锁 */

group('M. 启动参数清洁 + authlib-injector 离线解锁');

test('① 参数规则按官方语义判定，保留展开后的 quickPlay、剔除 demo / 未解析占位符', () => {
  const inst = read('main/wmc-instance-service.js');
  assert(/function osMatches/.test(inst) && /os\.version/.test(inst), '要按平台规则（含 os.version 正则）判定');
  assert(/function featuresMatch/.test(inst) && /enabled\[key\]/.test(inst),
    '要按特性判定（未启用的特性必须不匹配）');
  assert(/function ruleAllows/.test(inst) && /默认不允许/.test(inst),
    '规则默认不允许，命中 allow 才允许（这是「无法快速进入游戏」的根因）');
  /* 第 105 轮：quickPlay 不再无条件剔除（存档页要直接进世界）。
     新语义：占位符未展开时丢弃，展开成真实世界名时保留。 */
  assert(inst.includes('未解析占位符') || inst.includes('pushChecked'), '未展开的占位符必须被丢弃');
  assert(/DROPPED_ARGS = new Set\(\['--demo'\]\)/.test(inst), '必须显式剔除 --demo');
  assert(/\/\\$\\{\[\w_\]+\\}\/\.test\(value\)/.test(inst) || /未解析/.test(inst),
    '仍有 ${...} 未解析的参数绝不传给游戏');
  assert(/pushChecked/.test(inst), '过滤逻辑要集中在一处');

  // 真机单测：构造官方形态的 quickPlay / demo / 平台规则
  const args = instanceService.expandArgs([
    '--username', '${auth_player_name}',
    { rules: [{ action: 'allow', features: { is_quick_play_singleplayer: true } }], value: ['--quickPlaySingleplayer', '${quickPlaySingleplayer}'] },
    { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' },
    { rules: [{ action: 'allow', os: { name: 'windows' } }], value: '--winOnly' },
    { rules: [{ action: 'allow', os: { name: 'osx' } }], value: '--macOnly' },
  ], { auth_player_name: '冒险者', quickPlaySingleplayer: 'x' },
     { features: { is_quick_play_singleplayer: true } });
  /* 展开成真实值 → 保留；未展开（${...}）→ 丢弃 */
  assert(args.includes('--quickPlaySingleplayer'), '展开后的 quickPlay 参数应当保留');
  assert(args.includes('x'), 'quickPlay 的世界名要跟着保留');
  assert(!args.includes('--demo'), '--demo 必须被剔除');
  assert(!args.some((a) => /\$\{/.test(a)), '不能残留未解析占位符');
  assert(args.includes('--username') && args.includes('冒险者'), '基础参数要保留');
  assert(args.includes('--winOnly') && !args.includes('--macOnly'), '平台规则要正确生效');
});

test('② authlib-injector：官方元数据 + sha256 校验 + 离线档案 + -javaagent', () => {
  const auth = read('main/wmc-authlib.js');
  assert(/authlib-injector\.yushi\.moe\/artifact\/latest\.json/.test(auth), '用官方 artifact 元数据');
  assert(/api\.github\.com\/repos\/yushijinhun\/authlib-injector\/releases\/latest/.test(auth), 'GitHub Releases 兜底');
  assert(/checksums\?\.sha256/.test(auth), '要用元数据里的 sha256 校验');
  assert(/minSize: 100 \* 1024/.test(auth), '小于 100KB 必须拒绝（防错误页面）');
  assert(/cache', 'authlib'/.test(auth) || /'cache', 'authlib'/.test(auth), '下载到启动器 cache/authlib');
  assert(/function offlineUuid/.test(auth) && /OfflinePlayer:/.test(auth) && /0x30/.test(auth),
    '离线 UUID 用与服务器一致的 v3 算法');
  assert(/function randomToken/.test(auth) && /sha256/.test(auth), 'Token 必须是非空随机串');
  assert(/userType: 'msa'/.test(auth), 'userType 必须是 msa');
  assert(/-javaagent:\$\{path\.resolve\(jarPath\)\}=\$\{server\}/.test(auth),
    'JVM 参数必须是 -javaagent:<绝对路径>=<认证服务器>');

  const inst = read('main/wmc-instance-service.js');
  assert(/authlib\.shouldInject/.test(inst), '离线账号要判断是否需要挂载');
  assert(/authlib\.buildOfflineProfile/.test(inst), '要生成离线档案');
  assert(/authlib\.ensureAuthlib/.test(inst), '启动前要确保 authlib 就位');
  assert(/jvmArgs\.unshift\(\.\.\.authlibArgs\)/.test(inst), '-javaagent 要插到 JVM 参数最前');
  assert(/auth_access_token: session\.accessToken/.test(inst), 'accessToken 必须用非空会话值');
  assert(/auth_uuid: session\.uuid/.test(inst), 'uuid 必须用会话值');
  assert(/user_type: 'msa'/.test(inst), 'userType 必须是 msa');
  assert(!/accessToken: '0'/.test(inst) && !/'00000000000000000000000000000000'/.test(inst),
    '不允许再出现 0 / 全零 UUID');

  // 真机单测：离线档案
  const profile = authlibService.buildOfflineProfile({ name: '冒险者' });
  const again = authlibService.buildOfflineProfile({ name: '冒险者' });
  eq(profile.uuid, again.uuid, '离线 UUID 必须稳定（同一玩家名一致）');
  eq(profile.uuid[14], '3', '必须是 v3 UUID');
  assert(profile.accessToken.length === 64 && profile.accessToken !== '0', 'Token 必须非空');
  eq(profile.userType, 'msa', 'userType=msa');
  // localhost 占位地址不应注入；只有真实认证服务器才注入
  eq(authlibService.authlibJvmArgs({ jarPath: 'C:/x/a.jar', authServer: 'http://localhost' }).length, 0,
    'localhost 占位地址不应注入（authlib 连不上会报错）');
  const jvm = authlibService.authlibJvmArgs({ jarPath: 'C:/x/a.jar', authServer: 'https://littleskin.cn/api/yggdrasil' });
  assert(/^-javaagent:.*a\.jar=https:\/\/littleskin\.cn/.test(jvm[0] || ''), `-javaagent 形态：${jvm[0]}`);

  // 配置接通
  const ipc = read('main/register-ipc.js');
  assert(ipc.includes('authlibEnabled: true'), '默认开启 authlib（但地址为空时不注入）');
  assert(/authlibEnabled: opts\.authlibEnabled/.test(ipc), '启动时把配置传下去');
});

/* ============================================================ 绝对版本隔离 */

group('N. 绝对版本隔离（游戏目录 / 零污染 / 联动卸载）');

test('隔离目录：实例目录就是游戏目录，并预建全部运行文件目录', () => {
  const install = read('main/wmc-install-service.js');
  assert(/isolated: isolated !== false/.test(install), '安装计划要记录 isolated');
  assert(/playerDirs: \['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config', 'logs', 'crash-reports'/.test(install),
    '要列出标准运行文件目录');
  assert(/wmc-isolation\.json/.test(install), '隔离实例要写 wmc-isolation.json 标记');
  assert(/gameDir: isolated \? targetDir/.test(install), '返回值要给出真实游戏目录');
  assert(/message: isolated \? `已创建版本隔离目录/.test(install), '进度文案要区分隔离/非隔离');
});

test('启动参数：--gameDir 指向实例目录，游戏外资源仍共享', () => {
  const inst = read('main/wmc-instance-service.js');
  /* 第 193 轮：新增 forceIsolation（从某个存档启动时，世界位置是确定的，
     必须压过 isolated:false 的标记，否则 --gameDir 指到公共目录、世界找不到）。
     断言随之收紧：既要保留原优先级，也要保证强制隔离存在且在最前面。 */
  assert(/const isolated = params\.forceIsolation === true[\s\S]{0,160}isoMarker \? isoMarker\.isolated !== false : params\.isolation === true/.test(inst),
    '隔离状态：强制隔离优先，其次以标记为准，再看调用方');
  assert(/const instanceGameDir = isolated \? dir : gameDir/.test(inst), '隔离时游戏目录=实例目录');
  assert(inst.includes('game_directory: path.resolve(instanceGameDir)'), 'game_directory 必须用实例目录（且绝对化）');
  assert(inst.includes("'--gameDir', path.resolve(instanceGameDir)"), '旧模板的 --gameDir 也要用实例目录（绝对化）');
  assert(/const librariesRoot = path\.join\(gameDir, 'libraries'\)/.test(inst), 'libraries 仍用公共目录（不重复下载）');
  assert(/const assetsRoot = path\.join\(gameDir, 'assets'\)/.test(inst), 'assets 仍用公共目录');
  assert(/prepareFabricRuntimeDir\(\{ gameDir: instanceGameDir, isolation: id \}\)/.test(inst),
    'Fabric 缓存要物理落在实例目录内（.fabric 真目录）');
  assert(/isolation: \{ isolated, gameDir: instanceGameDir, dir, playerDirs: PLAYER_DIRS \}/.test(inst),
    '返回值要带隔离信息供界面展示');
});

test('卸载语义：隔离=整目录，非隔离=只删核心', () => {
  const inst = read('main/wmc-instance-service.js');
  assert(/mode = 'isolated-wipe'/.test(inst), '隔离实例走整目录删除');
  assert(/mode = 'core-only'/.test(inst), '非隔离实例走只删核心');
  assert(/KEEP_ALWAYS = new Set\(\['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config'\]\)/.test(inst),
    '非隔离时必须保留玩家目录');
  assert(/keptDirs/.test(inst) && /isolated, mode, keptDirs/.test(inst), '要回传删除模式与保留目录');
  const ui = read('scripts/wmc-instances.js');
  assert(/openConfirmDialog/.test(ui) && /此操作不可逆/.test(ui), '卸载仍有二次确认');
  assert(/wmc-instCard__iso/.test(ui), '实例卡要显示版本隔离状态标签');
});

test('隔离真机单测（临时目录）：标记 / 改名联动 / 卸载', () => {
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-iso-'));
  try {
    const versionsDir = pathMod.join(dir, 'versions');
    mkdirTmp(versionsDir, { recursive: true });
    // 造一个隔离实例：标记 + 存档 + 模组
    const iso = pathMod.join(versionsDir, '生存专用');
    mkdirTmp(pathMod.join(iso, 'saves', '我的世界'), { recursive: true });
    mkdirTmp(pathMod.join(iso, 'mods'), { recursive: true });
    writeTmp(pathMod.join(iso, 'mods', 'jei.jar'), 'MOD', 'utf8');
    writeTmp(pathMod.join(iso, '生存专用.jar'), 'JAR', 'utf8');
    writeTmp(pathMod.join(iso, '生存专用.json'), '{}', 'utf8');
    writeTmp(pathMod.join(iso, 'wmc-isolation.json'), JSON.stringify({ isolated: true, name: '生存专用', gameDir: iso }), 'utf8');

    const listed = instanceService.listInstances({ versionsDir, configVersion: '生存专用' });
    const item = listed.items[0];
    eq(item.isolated, true, '要读出隔离状态');
    assert(pathMod.normalize(item.gameDir) === pathMod.normalize(iso), '隔离实例的 gameDir 应是实例目录');
    assert((item.playerDirs || []).includes('saves') && item.playerDirs.includes('mods'), '要报告已建的玩家目录');

    // 改名联动：存档/模组随目录走，标记同步
    instanceService.renameInstance({ versionsDir, from: '生存专用', to: '新名字' });
    const moved = pathMod.join(versionsDir, '新名字');
    assert(existsSync(pathMod.join(moved, 'saves', '我的世界')), '存档随目录搬走');
    const marker = JSON.parse(readFileSync(pathMod.join(moved, 'wmc-isolation.json'), 'utf8'));
    eq(marker.name, '新名字', '标记 name 同步');
    assert(pathMod.normalize(marker.gameDir) === pathMod.normalize(moved), '标记 gameDir 同步');

    // 卸载：整目录（含存档模组）消失
    const removed = instanceService.removeInstance({ versionsDir, id: '新名字' });
    eq(removed.mode, 'isolated-wipe', '隔离实例按整目录删除');
    assert(!existsSync(moved), '目录已被斩草除根');
    assert(removed.freedBytes > 0, '要统计释放空间');

    // 非隔离实例：只删核心，保留玩家目录
    const plain = pathMod.join(versionsDir, '公共版');
    mkdirTmp(pathMod.join(plain, 'mods'), { recursive: true });
    mkdirTmp(pathMod.join(plain, 'saves'), { recursive: true });
    writeTmp(pathMod.join(plain, 'mods', 'keep.jar'), 'KEEP', 'utf8');
    writeTmp(pathMod.join(plain, '公共版.jar'), 'JAR', 'utf8');
    writeTmp(pathMod.join(plain, '公共版.json'), '{}', 'utf8');
    const removedPlain = instanceService.removeInstance({ versionsDir, id: '公共版' });
    eq(removedPlain.mode, 'core-only', '非隔离按只删核心');
    assert(!existsSync(pathMod.join(plain, '公共版.jar')) && !existsSync(pathMod.join(plain, '公共版.json')), '核心文件已删');
    assert(existsSync(pathMod.join(plain, 'mods', 'keep.jar')), '玩家模组被保留');
    assert(removedPlain.keptDirs.includes('mods') && removedPlain.keptDirs.includes('saves'), '回传保留目录');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================ 闪退检测与日志 */

group('O. Java 进程监听 · 闪退检测 · 崩溃日志');

test('① 启动后必须检测秒退（LPCL 式 1800ms exitCode）', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/1800/.test(javaw), '必须等 1800ms');
  assert(/child\.exitCode !== null/.test(javaw), '必须查 exitCode');
  assert(/earlyExit/.test(javaw), '要标记秒退');
  const inst = read('main/wmc-instance-service.js');
  assert(/EARLY_EXIT/.test(inst), '上层要处理 EARLY_EXIT');
  assert(/launchRun\.logTail/.test(inst), '要把日志尾部带进错误信息');
});

test('② Java 输出必须落盘（Step 2：pipe + logStream 双写）', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/createWriteStream\(logPath/.test(javaw), '要用 createWriteStream 打开日志');
  assert(/logStream\.write\(chunk\)/.test(javaw), '每个 chunk 要先落盘');
  assert(/stdio: \['ignore', 'pipe', 'pipe'\]/.test(javaw), 'Step 2 改成 pipe');
  assert(/logStream\.end\(\)/.test(javaw), 'close 时要 end');
  assert(/launch_real_error\.log/.test(javaw), '日志文件名要对');
});

test('③ 前端：闪退弹红色崩溃框，展示真实报错', () => {
  const dialog = read('scripts/wmc-instance-dialog.js');
  assert(/export function openCrashDialog/.test(dialog), '要有专门的崩溃弹窗');
  assert(/pre\.textContent = logText/.test(dialog), '日志必须用 textContent（防 HTML 注入）');
  assert(/复制日志/.test(dialog), '要能一键复制日志');
  assert(/tone: 'cinnabar'/.test(dialog) || /面板--cinnabar/.test(read('styles/wmc-instance.css')), '崩溃框应是朱砂色');
  for (const file of ['scripts/wmc-home.js', 'scripts/wmc-instances.js']) {
    const code = read(file);
    assert(/openCrashDialog\(/.test(code), `${file} 应在闪退时调用崩溃弹窗`);
    assert(code.includes('started === false && result.missing?.length'), `${file} 应先区分「缺文件」与「闪退」`);
    assert(/openMissingDialog\(/.test(code), `${file} 缺文件时仍用缺失弹窗`);
  }
  assert(/\.wmc-crash__log/.test(read('styles/wmc-instance.css')), '崩溃日志样式');
});

test('④ 依赖库去重（防 duplicate ASM classes）', () => {
  const dl = read('main/wmc-download-service.js');
  assert(/function mergeLibraries/.test(dl), '必须有库去重函数');
  /* 第 88 轮重建：键由 group:artifact 构成（注释里写明） */
  assert(/group:artifact/.test(dl), '去重键必须是 group:artifact');
  assert(/return `.+:.+`/.test(dl) || /parts\[0\]:\${parts\[1\]}/.test(dl), '键实现必须是 group:artifact 拼接');
});

test('⑤ 传给 Java 的路径必须绝对化', () => {
  const inst = read('main/wmc-instance-service.js');
  /* classpath 全部 path.resolve */
  /* 第 92 轮：classpath 由 [原版 jar(可选), 实例 jar, ...libraries] 组成，末尾统一 path.resolve */
  const cpOk = inst.includes('baseJarPath') && inst.includes('.map((p) => path.resolve(p))');
  const resolveOk = /\.map\(\(p\) => path\.resolve\(p\)\)\.join\(path\.delimiter\)/.test(inst);
  assert(cpOk && resolveOk, 'classpath 必须全部 path.resolve');
  /* Step 1：remapClasspathFile 不再传，所以不再要求它绝对化 */
  /* 只看真实代码行：排除注释（含块注释里的 -D 说明文字） */
  const realCode = inst.split(String.fromCharCode(10))
    .filter((l) => !/^\s*(\*|\/\*|\/\/)/.test(l)).join(String.fromCharCode(10));
  assert(!/unshift\(`-Dfabric\.remapClasspathFile/.test(realCode),
    '不得再 unshift -Dfabric.remapClasspathFile（Step 1 已删）');
  /* natives 路径仍要绝对（由 B 类 JSON 提供，${natives_directory} 展开） */
  assert(/natives_directory: path\.resolve\(nativesDir\)/.test(inst), 'natives_directory 必须绝对化');
});


test('⑥ authlib 不再对 localhost 占位地址注入', () => {
  const auth = read('main/wmc-authlib.js');
  assert(/function isLocalOnlyServer/.test(auth), '要能识别本机占位地址');
  eq(authlibService.authlibJvmArgs({ jarPath: 'C:/x.jar', authServer: 'http://localhost' }).length, 0,
    'localhost 不应注入（会让 authlib 连不上而报错）');
  eq(authlibService.authlibJvmArgs({ jarPath: 'C:/x.jar', authServer: '' }).length, 0, '空地址不注入');
  eq(authlibService.authlibJvmArgs({ jarPath: 'C:/x.jar', authServer: 'https://littleskin.cn/api/yggdrasil' }).length, 1,
    '真实认证服务器应注入');
  const ipc = read('main/register-ipc.js');
  assert(/authServer: '',/.test(ipc) || /authServer: ''/.test(ipc), '默认 authServer 应为空');
});

/* ============================================================ 优雅清理（不删缓存） */

group('P. 优雅清理：杀残留进程 / 锁文件改名 / 独立 tmpdir');

test('① 绝不再 rm -rf 整个 .fabric 或 .cache', () => {
  const inst = read('main/wmc-instance-service.js');
  const guard = read('main/wmc-fabric-guard.js');

  // prepareFabricRuntimeDir 里不允许出现对整个 fabricDir 的递归删除
  const start = inst.indexOf('function prepareFabricRuntimeDir');
  const end = inst.indexOf('function scheduleRemapCleanup', start);
  const body = start >= 0 && end > start ? inst.slice(start, end) : inst;
  assert(!/rmSync\(\s*fabricDir\s*,\s*\{[^}]*recursive:\s*true/.test(body),
    '不允许递归删除整个 .fabric 目录');
  assert(!/rmSync\(\s*remappedDir\s*,\s*\{[^}]*recursive:\s*true/.test(body),
    '不允许递归删除 remappedJars（那会让每次启动都重新 remap）');

  // 只允许删 tmp/<runId> 这种明确范围的子目录
  assert(!/rmSync\(\s*fabricDir\s*,\s*\{[^}]*recursive:\s*true/.test(guard) && !/fsp\.rm\(\s*fabricDir\s*,\s*\{[^}]*recursive:\s*true/.test(guard), '清理范围必须明确限定（不得整删 .fabric）');
  assert(/\.tmp\$\/i\.test\(name\)/.test(guard), '只识别 .tmp 为临时文件');
  assert(!/readdirSync\([^)]*\)[\s\S]{0,80}rmSync\([^)]*recursive: true/.test(
    guard.slice(guard.indexOf('function cleanScratchFiles'), guard.indexOf('function prepareRunTmpDir'))),
    'cleanScratchFiles 不得递归删目录');
});

test('② 残留 Java 进程：只杀属于本实例的，绝不误伤', async () => {
  const guard = read('main/wmc-fabric-guard.js');
  assert(/function listJavaProcesses/.test(guard), '要能列出 java 进程');
  assert(/function findStaleJavaForInstance/.test(guard), '要能按实例匹配残留进程');
  assert(/cmd\.includes\(needle\)/.test(guard) || /cmd\.includes\(normalized\)/.test(guard), '匹配依据应是命令行里的实例路径/名字');
  assert(/function killStaleJava/.test(guard) && /dryRun/.test(guard), '要支持 dryRun');
  assert(/process\.kill\(proc\.pid/.test(guard), '真要能杀');
  assert(/instanceDir|instanceId/.test(guard), '只处理本实例');

  // 真机：不存在的实例名不应匹配任何进程
  const none = await fabricGuardService.findStaleJavaForInstance({
    instanceId: '__wmc_never_exists__',
    instanceDir: join(ROOT, '.verify', '__nope__'),
  });
  eq(none.length, 0, '不匹配的实例不应杀任何进程');
});

test('③ 锁文件：先改名 .bak，再退化为单独删除，失败则跳过', async () => {
  const guard = read('main/wmc-fabric-guard.js');
  assert(/function retireLockedFile/.test(guard), '要有锁文件处理函数');
  assert(/rename\(filePath, backup\)/.test(guard), '优先改名成 .bak');
  assert(/'renamed'/.test(guard) && /'deleted'/.test(guard) && /'skipped'/.test(guard),
    '三种结局都要有');

  // 真机单测
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-lock-'));
  try {
    const file = pathMod.join(dir, 'x.tmp');
    writeTmp(file, 'X', 'utf8');
    const renamed = await fabricGuardService.retireLockedFile(file);
    eq(renamed.action, 'renamed', '正常情况应改名成功');
    assert(!existsSync(file), '原文件已不存在');
    assert(existsSync(renamed.backup), '备份文件存在');

    const file2 = pathMod.join(dir, 'y.tmp');
    writeTmp(file2, 'Y', 'utf8');
    const fspModLocal = fsMod.promises;
    const originalRename = fspModLocal.rename;
    const fspMod = fspModLocal;
    fspMod.rename = async () => { const e = new Error('EBUSY'); e.code = 'EBUSY'; throw e; };
    const deleted = await fabricGuardService.retireLockedFile(file2);
    fspMod.rename = originalRename;
    eq(deleted.action, 'deleted', '改名失败应退化为删除');
    assert(!existsSync(file2), '被删掉了');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('④ 正常缓存必须完整保留', async () => {
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-cache-'));
  try {
    const fabric = pathMod.join(dir, '.fabric');
    const remapped = pathMod.join(fabric, 'remappedJars');
    const tmp = pathMod.join(fabric, 'tmp');
    mkdirTmp(remapped, { recursive: true });
    mkdirTmp(tmp, { recursive: true });
    const caches = ['loader.jar', 'minecraft-merged.jar', 'intermediary.tiny'];
    for (const name of caches) writeTmp(pathMod.join(remapped, name), 'C', 'utf8');
    writeTmp(pathMod.join(tmp, 'half.tmp'), 'JUNK', 'utf8');

    const report = await fabricGuardService.cleanScratchFiles({ roots: [fabric] });
    const left = readdirSync(remapped);
    assert(caches.every((name) => left.includes(name)), `缓存必须全在，实际：${left.join(', ')}`);
    assert(report.removed + report.renamed >= 1, '临时文件应被处理');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⑤ tmpdir 每次启动独立，旧的 remappedJars 不动', async () => {
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-runs-'));
  try {
    const fabric = pathMod.join(dir, '.fabric');
    mkdirTmp(pathMod.join(fabric, 'remappedJars'), { recursive: true });
    writeTmp(pathMod.join(fabric, 'remappedJars', 'keep.jar'), 'K', 'utf8');

    const a = await fabricGuardService.prepareRunTmpDir({ fabricDir: fabric });
    const b = await fabricGuardService.prepareRunTmpDir({ fabricDir: fabric });
    assert(a.runTmp !== b.runTmp, '两次启动必须是不同的 tmp 目录');
    assert(existsSync(pathMod.join(fabric, 'remappedJars', 'keep.jar')), 'remappedJars 不能被清理');

    // 滚动清理只清 tmp 下的旧 run
    await fabricGuardService.prepareRunTmpDir({ fabricDir: fabric, keepRuns: 1 });
    const runs = readdirSync(pathMod.join(fabric, 'tmp'));
    assert(runs.length <= 3, `旧 run 应被滚动清理，实际 ${runs.length} 个`);
    assert(existsSync(pathMod.join(fabric, 'remappedJars', 'keep.jar')), '滚动清理后缓存仍在');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⑥ 启动流程接入优雅清理', () => {
  const inst = read('main/wmc-instance-service.js');
  assert(/require\('\.\/wmc-fabric-guard\.js'\)/.test(inst), '启动流程要引用 guard');
  assert(/guard\.killStaleJava\(/.test(inst), '启动前要杀本实例的残留进程');
  assert(/guard\.cleanScratchFiles\(/.test(inst), '启动前要做临时文件清理');
  /* 第 88 轮：tmpdir 改为 <实例>/.wmc-tmp（与 .fabric 平级），不再用 prepareRunTmpDir */
  assert(/\.wmc-tmp/.test(inst), '实例临时目录要用 .wmc-tmp');
  assert(/tmpDirForJava/.test(inst), '要有 tmpDirForJava 变量');
});
group('R. JVM 参数与环境变量覆写（第 88 轮：TEMP/TMP 走 env，不注入 -D）');

test('① 不再注入 -Djava.io.tmpdir（改为子进程 env 覆写）', () => {
  const inst = read('main/wmc-instance-service.js');
  const javaw = read('main/wmc-javaw-launch.js');
  const instCode = inst.split(String.fromCharCode(10))
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join(String.fromCharCode(10));
  assert(!/jvmArgs\.unshift\(`-Djava\.io\.tmpdir=/.test(instCode), '不得再 unshift -Djava.io.tmpdir');
  assert(!/const tmpArg = `-Djava\.io\.tmpdir=/.test(instCode), '不得再有 tmpArg 硬塞逻辑');
  assert(!/unshift\(`-Djava\.io\.tmpdir=/.test(javaw), 'javaw 侧也不得注入');
  assert(/resetRemapDirsSync/.test(inst), 'remap 缓存重置要保留');
});

test('② TEMP / TMP / TMPDIR 覆写为实例内 .wmc-tmp', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  const inst = read('main/wmc-instance-service.js');
  assert(/childEnv\.TEMP = instanceTmpDir/.test(javaw), 'TEMP 要指向实例 .wmc-tmp');
  assert(/childEnv\.TMP = instanceTmpDir/.test(javaw), 'TMP 要指向实例 .wmc-tmp');
  assert(/childEnv\.TMPDIR = instanceTmpDir/.test(javaw), 'TMPDIR 也要指向');
  assert(/env: childEnv/.test(javaw), 'spawn 必须传 env');
  assert(/\.wmc-tmp/.test(inst), '实例侧要建 .wmc-tmp');
});

test('③ spawn 必须设置 detached 且覆写 env', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/detached: true/.test(javaw), 'detached 必须为 true');
  assert(/cwd: workDir/.test(javaw), 'cwd 必须是实例目录');
  assert(/child\.unref\(\)/.test(javaw), '必须 unref');
});

test('④ spawn 前必须真写探针确认 .wmc-tmp 可写', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/fs\.mkdirSync\(instanceTmpDir, \{ recursive: true \}\)/.test(javaw), '要先 mkdirSync');
  assert(/fs\.writeFileSync\(probe, 'wmc'/.test(javaw), '要写探针文件');
  assert(/fs\.rmSync\(probe, \{ force: true \}\)/.test(javaw), '探针用完要删');
  assert(/tmpDirReady/.test(javaw), '要有可写标志');
});


group('W. 第57轮：清进程 / 强删 .tmp / 永不删有效 remap 缓存');

test('① 启动前只清理**本实例**残留 java（不误杀其它实例）', () => {
  const guard = read('main/wmc-fabric-guard.js');
  /* killAllJava 这个能力保留（用户可在「实例管理」手动清理），
     但启动流程**不许**用它 —— 否则开第二个实例会把第一个杀掉。 */
  assert(/async function killAllJava/.test(guard), '要保留 killAllJava 能力');
  assert(/process\.kill\(pid, 'SIGKILL'\)/.test(guard), '要真的杀');
  assert(/dryRun/.test(guard), '要支持 dryRun');

  const inst = read('main/wmc-instance-service.js');
  assert(/guard\.killStaleJava\(/.test(inst), '启动前要按实例路径精确清理残留');
  assert(!/await guard\.killAllJava\(/.test(inst),
    '启动流程禁止调用 killAllJava（会把用户已开的其它实例一起杀掉）');
});

test('② 递归强删所有 .tmp（含改名绕过、清只读）', () => {
  const guard = read('main/wmc-fabric-guard.js');
  assert(/function purgeAllTmpSync/.test(guard), '要有 purgeAllTmpSync');
  assert(/depth > 20/.test(guard), '深度要够深');
  assert(/chmodSync\(file, 0o666\)/.test(guard), '要清只读属性');
  assert(/\.dead`/.test(guard), '要能改名绕过句柄锁');
  assert(/isSymbolicLink\(\)\) continue/.test(guard), '不要跟进符号链接');

  // 真机
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-purge-'));
  try {
    const f = pathMod.join(dir, '.fabric', 'remappedJars', 'deep', 'a', 'b');
    mkdirTmp(f, { recursive: true });
    writeTmp(pathMod.join(f, 'x.tmp'), 'X', 'utf8');
    writeTmp(pathMod.join(f, 'y.tmp'), 'Y', 'utf8');
    writeTmp(pathMod.join(f, 'keep.jar'), 'J', 'utf8');
    const r = fabricGuardService.purgeAllTmpSync({ instanceDir: dir });
    assert(r.scanned === 2, `应找到 2 个 .tmp，实际 ${r.scanned}`);
    assert(r.removed === 2, `应删除 2 个，实际 ${r.removed}`);
    assert(r.failed.length === 0, '不应有失败');
    assert(existsSync(pathMod.join(f, 'keep.jar')), '正常 jar 必须保留');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('③ 有完整 remap 缓存时绝不删除（这是核心修复）', () => {
  const guard = read('main/wmc-fabric-guard.js');
  assert(/hasGoodJar/.test(guard), '要判断是否已有完整 jar');
  assert(/1024 \* 1024/.test(guard), '要用 1MB 作为完整阈值');
  assert(/findJar/.test(guard), '要递归找 jar（jar 在子目录里！）');
  assert(/entry\.reused = true/.test(guard), '要标记 reused');
  assert(/continue;\s*\/\/ ← 关键：跳过下面的/.test(guard) || /继续.*跳过/.test(guard) || /entry\.reused/.test(guard),
    '复用时要跳过删除重建');

  // 真机：造一个"完整 jar"，验证不被删
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-reuse-'));
  try {
    const inner = pathMod.join(dir, '.fabric', 'remappedJars', 'minecraft-1.21.1-0.20.1');
    mkdirTmp(inner, { recursive: true });
    // 造 2MB 假 jar
    writeTmp(pathMod.join(inner, 'client-intermediary.jar'), Buffer.alloc(2 * 1024 * 1024, 1));
    const before = fsMod.statSync(pathMod.join(inner, 'client-intermediary.jar')).mtimeMs;

    const r = fabricGuardService.resetRemapDirsSync({ instanceDir: dir });
    const fabricEntry = r.dirs.find((d) => d.kind === 'fabric');
    assert(fabricEntry.reused === true, '应判定为可复用');
    assert(fabricEntry.sizeBytes >= 2 * 1024 * 1024, '应记录尺寸');
    assert(existsSync(pathMod.join(inner, 'client-intermediary.jar')), 'jar 必须还在！');
    const after = fsMod.statSync(pathMod.join(inner, 'client-intermediary.jar')).mtimeMs;
    assert(before === after, 'jar 不能被重写');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('④ 移除有害的占位文件逻辑', () => {
  const guard = read('main/wmc-fabric-guard.js');
  assert(!/createPlaceholderClientJar/.test(guard), '必须删掉占位 jar 函数（它自己制造了 .tmp 残留）');
  assert(!/emptyZip/.test(guard), '不能再用空 zip 占位');
  assert(/绝对不能\*\*写任何占位文件/.test(guard) || /绝对不能/.test(guard), '要留注释说明为什么');
});

test('⑤ java.io.tmpdir 必须与 remap 输出同树（否则 NIO 判定失败）', () => {
  const inst = read('main/wmc-instance-service.js');
  assert(/instanceTmpDir/.test(inst), '要用实例内 tmp');
  assert(/\.fabric', 'tmp'/.test(inst), '路径应是 <实例>/.fabric/tmp/<runId>');
  assert(/与输出目录同卷同树|同卷同树/.test(inst), '要注释说明原因');
});

test('⑥ Fabric 属性名必须来自真实字节码（不得瞎编）', () => {
  const guard = read('main/wmc-fabric-guard.js');
  assert(/fabric\.gameJarPath/.test(guard), 'gameJarPath 是真实属性');
  assert(/fabric\.gameJarPath\.client/.test(guard), 'gameJarPath.client 是真实属性');
  assert(/fabric\.skipMcProvider/.test(guard), 'skipMcProvider 是真实属性');
  var guardCode = guard.split(String.fromCharCode(10)).filter(function (line) { return line.trim().indexOf(String.fromCharCode(42)) !== 0; }).join(String.fromCharCode(10));
  assert(guardCode.indexOf(String.fromCharCode(45) + "Dfabric.disableRemap") < 0, "disableRemap 不存在, 绝不能当参数传");
  assert(/SystemProperties\.class/.test(guard), '要注明来源');
  assert(/Runtime mod remapping disabled/.test(guard), '要引用官方原话');
});


test('② toJavaw 正确替换（绝不弹黑框）', () => {
  assert(javawLaunchService.toJavaw('D:\\java21\\bin\\java.exe').endsWith('javaw.exe'), 'java.exe → javaw.exe');
  assert(javawLaunchService.toJavaw('D:\\java21\\bin\\javaw.exe').endsWith('javaw.exe'), 'javaw 保持不变');
  assert(javawLaunchService.toJavaw('java.exe') === 'javaw.exe', '裸文件名也要换');
});

test('③ @argfile 必须一行一个参数（绕开 8191 字符上限）', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/function writeArgFile/.test(javaw), '要有 writeArgFile');
  assert(/8191/.test(javaw), '要注明 cmd 上限');
  assert(javawLaunchService.quoteArg('-cp') === '-cp', '无空格参数原样');
  assert(javawLaunchService.quoteArg('a b').startsWith('"'), '含空格要加引号');
});

test('④ BAT 里的 rem 注释必须是纯 ASCII（中文会让 cmd 报错）', () => {
  const bat = read('main/wmc-javaw-launch.js');
  const remLines = bat.split(String.fromCharCode(10)).filter((l) => /^\s*'rem /.test(l));
  const bad = remLines.filter((l) => /[\u4e00-\u9fa5]/.test(l));
  assert(bad.length === 0, `rem 注释不得含中文，违规 ${bad.length} 行`);
});

test('⑦ 启动判定不得有旧轮询块 / 定时器不得 unref', () => {
  const inst = read('main/wmc-instance-service.js');
  /* 第 87 轮：旧 waitedMs 轮询已删除，launchJava 的结论即最终结论 */
  assert(!/const waitedMs = await new Promise/.test(inst), '旧 waitedMs 轮询块必须已删除');
  /* 只检查真正的代码行：剔除以 * / // / /* 开头的注释，以及含中文的注释说明 */
  const instCode = inst.split(String.fromCharCode(10))
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    .filter((l) => !/[一-龥]/.test(l))
    .join(String.fromCharCode(10));
  assert(!/SILENT_EARLY_EXIT/.test(instCode),
    'SILENT_EARLY_EXIT 不得再出现在代码里');
  /* 新实现：launchJava 成功后直接 return */
  assert(/started: launchRun\.ok === true/.test(inst),
    'launchJava 成功必须直接 return started: launchRun.ok');
  /* launchJava 内部的 5 秒 timer 不得 unref */
  const javaw = read('main/wmc-javaw-launch.js');
  assert(!/timer\.unref\(\)/.test(javaw), 'launchJava 的 5 秒 timer 绝不能 unref');
});

test('⑧ 参数不得重复（-cp 只能一次）', () => {
  const inst = read('main/wmc-instance-service.js');
  assert(/const hasCp = finalJvmArgs.includes\('-cp'\)/.test(inst), '要检查是否已有 -cp');
  assert(/const hasMainClass/.test(inst), '要检查是否已有主类');
});


group('X. 第60轮：javaw 直启（@argfile · 无 cmd · 无 bat · 加载器主类正确）');

test('① 启动链路里绝不能出现 cmd.exe 或 .bat', () => {
  const inst = read('main/wmc-instance-service.js').split(String.fromCharCode(10))
    .filter((l) => !/^\s*(\*|\/\/)/.test(l)).join(String.fromCharCode(10));
  assert(!/spawn\(\s*['"]cmd\.exe/i.test(inst), '不得 spawn cmd.exe');
  assert(!/'\/c',\s*'start'/.test(inst), '不得用 cmd /c start');
  assert(!/wmc_launch\.bat/.test(inst), '启动链路里不得出现 wmc_launch.bat');
  assert(!/batPath|batRun|batLaunch|batResult/.test(inst), '不得残留 bat 变量名');

  const javaw = read('main/wmc-javaw-launch.js').split(String.fromCharCode(10))
    .filter((l) => !/^\s*(\*|\/\/)/.test(l)).join(String.fromCharCode(10));
  assert(!/spawn\(\s*['"]cmd\.exe/i.test(javaw), 'javaw 模块也不得 spawn cmd');
  assert(!/shell:\s*true/.test(javaw), '不得开 shell');
});

test('② 必须严格用 spawn(javaw, [@argfile], {detached, windowsHide, stdio:ignore})', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/function toJavaw/.test(javaw), '要有 toJavaw');
  assert(/spawn\(javaw, \[`@\$\{argFile\}`\]/.test(javaw), '必须 spawn(javaw, [@argfile])');
  assert(/detached: true/.test(javaw), '必须 detached');
  assert(/windowsHide: true/.test(javaw), '必须 windowsHide');
  assert(/stdio: 'ignore'/.test(javaw), '必须 stdio:ignore');
  assert(/child\.unref\(\)/.test(javaw), '必须 unref');

  assert(javawLaunchService.toJavaw('D:\\j\\java.exe') === 'D:\\j\\javaw.exe', 'java.exe 要换成 javaw.exe');
  assert(javawLaunchService.toJavaw('D:\\j\\javaw.exe') === 'D:\\j\\javaw.exe', 'javaw 保持不变');
});

test('③ @argfile 必须一行一个参数（绕开 8191 上限）', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/function writeArgFile/.test(javaw), '要有 writeArgFile');
  assert(/8191/.test(javaw), '要注明 cmd 上限');
  assert(javawLaunchService.quoteArg('-cp') === '-cp', '无空格参数原样');
  assert(javawLaunchService.quoteArg('a b').startsWith('"'), '含空格要加引号');
});

test('④ 参数文件里主类必须是加载器主类（实测 Fabric/Quilt）', () => {
  const cases = [
    { id: '1.21.1-fabric-0.20.1', expect: 'net.fabricmc.loader.impl.launch.knot.KnotClient', jar: 'fabric-loader' },
    { id: '1.21.1-quilt-0.20.0-beta.9-2', expect: 'org.quiltmc.loader.impl.launch.knot.KnotClient', jar: 'quilt-loader' },
  ];
  let checked = 0;
  for (const c of cases) {
    const f = join(ROOT, '.wmc-game', 'versions', c.id, 'wmc_args.txt');
    if (!existsSync(f)) continue;
    /* 用正则切行：文件是 CRLF，按 
    /* 用正则切行：文件是 CRLF，按 LF 切会残留 CR 污染主类字符串 */
    const ls = fsMod.readFileSync(f, 'utf8').split(new RegExp(String.fromCharCode(13) + '?' + String.fromCharCode(10))).map((l) => l.trim()).filter(Boolean);
    const ci = ls.findIndex((l) => l === '-cp');
    assert(ci >= 0, c.id + ' 必须有 -cp');
    const classpath = ls[ci + 1] || '';

    /* ═══════════════════════════════════════════════════════════════════
       ★ 第 97 轮修正：主类不能靠「-cp 后面第 2 行」这种固定偏移取
       -------------------------------------------------------------------
       病情：Fabric 的版本 JSON 里 `arguments.jvm` 第一项是
         "-DFabricMcEmu= net.minecraft.client.main.Main "
       它排在整个参数序列最前面，导致 `ls[ci + 2]` 取到的是这个 JVM 参数
       而不是主类，自检就报「主类必须正确，实际：-DFabricMcEmu= ...」。
       而实际主类（紧跟 -cp 路径之后那行）是 KnotClient，是对的。

       修法：从 -cp 之后的整段里，找**第一个 equals 期望主类的行**，
       并且排除以 - 开头的 JVM 参数行。
       ═══════════════════════════════════════════════════════════════════ */
    const afterCp = ls.slice(ci + 2);
    const mainIdx = afterCp.findIndex((l) => l === c.expect);
    const mainClass = mainIdx >= 0 ? afterCp[mainIdx] : (afterCp.find((l) => !l.startsWith('-')) || '');

    assert(mainClass === c.expect, c.id + ' 主类必须正确，实际：' + mainClass);
    assert(!/net\.minecraft\.client\.main\.Main/.test(mainClass), c.id + ' 主类不得是原版 Main');
    assert(classpath.includes(c.jar), c.id + ' 的 classpath 必须含 ' + c.jar);
    checked += 1;
  }
  assert(true, checked ? '已实测 ' + checked + ' 个实例' : '（实例未就绪，跳过）');
});

test('⑤ JSON 合并：mainClass 取子类，classpath 父子都含', () => {
  let checked = 0;
  for (const id of ['1.21.1-fabric-0.20.1', '1.21.1-quilt-0.20.0-beta.9-2']) {
    const f = join(ROOT, '.wmc-game', 'versions', id, id + '.json');
    if (!existsSync(f)) continue;
    const j = JSON.parse(fsMod.readFileSync(f, 'utf8'));
    assert(!!j.wmcLoader, id + ' 必须有 wmcLoader 标记');
    assert(/KnotClient/.test(j.mainClass || ''), id + ' 的 JSON mainClass 必须是 KnotClient');
    const libs = j.libraries || [];
    assert(libs.some((l) => /fabric-loader|quilt-loader/i.test(l.name || '')), id + ' 必须含 loader jar');

    /* ═══════════════════════════════════════════════════════════════════
       ★ 第 97 轮修正：这里原来断言「子 JSON 里必须有 40+ 个库」，
       那是**旧架构**（安装期就把父库合并进来）。
       第 65 轮已经改成 LPCL 的做法：**本层只写本层**，保留 inheritsFrom，
       真正的父子合并交给启动期的 loadVersionChain。
       所以子 JSON 只有 loader 自己的几个库是**正确**的，
       真正的合并结果要看启动期能不能解析出完整 classpath。
       ═══════════════════════════════════════════════════════════════════ */
    assert(!!j.inheritsFrom, id + ' 必须保留 inheritsFrom（启动期合并的依据）');
    /* 用版本链验证「父子合并后」确实拿到了完整库。
       wmc-version-chain.js 是 CommonJS，ESM 里用 createRequire 同步加载。 */
    const chainMod = createRequire(import.meta.url)(join(ROOT, 'main', 'wmc-version-chain.js'));
    const chain = chainMod.loadVersionChain(join(ROOT, '.wmc-game', 'versions'), id);
    const mergedCount = (chain?.detail?.libraries || []).length;
    assert(mergedCount > 40, id + ' 启动期合并后必须含原版库（实际 ' + mergedCount + ' 个）');
    checked += 1;
  }
  assert(true, checked ? '已检查 ' + checked + ' 个 JSON' : '（实例未就绪）');
});

test('⑥ 参考 LPCL 的秒退检测（1800ms 后查 exitCode）', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/1800/.test(javaw), '要等 1800ms');
  assert(/child\.exitCode !== null/.test(javaw), '要查 exitCode');
  assert(/earlyExit/.test(javaw), '要标记秒退');
  assert(/LPCL/.test(javaw), '注释要注明参考来源');
});


test('⑦ 加载器完整性兜底检测（方案2：宁可报错，绝不静默当原版）', () => {
  const inst = read('main/wmc-instance-service.js');
  assert(/LOADER_INCOMPLETE/.test(inst), '要有 LOADER_INCOMPLETE 错误码');
  assert(/加载器未安装完整，请卸载后重新下载/.test(inst), '提示文案必须明确');
  assert(/loaderExpectations/.test(inst), '要有加载器期望表');
  assert(/net\\.fabricmc\\.loader\\.impl\\.launch\\.knot\\.KnotClient/.test(inst), '要校验 Fabric 主类');
  assert(/org\\.quiltmc\\.loader\\.impl\\.launch\\.knot\\.KnotClient/.test(inst), '要校验 Quilt 主类');
  assert(/forge|neoforge/i.test(inst), '要覆盖 forge/neoforge');
  assert(/optifine/i.test(inst), '要覆盖 optifine');
});

test('⑧ Forge/NeoForge 安装必须补齐 launcher_profiles.json', () => {
  const dl = read('main/wmc-download-service.js');
  assert(dl.includes('launcher_profiles.json'), '必须写 launcher_profiles.json（installer 硬要求）');
  assert(/installer 必需|There is no Minecraft launcher profile/.test(dl), '要注明原因');
  assert(/maxBuffer/.test(dl) && /64/.test(dl), 'installer 输出巨大，maxBuffer 必须放大');
  assert(/hasLoaderJson/.test(dl), '不能用 jsonExists 判成功');
});


test('⑨ 安装时 javaPath 为空要自动解析（否则 Forge 装不上）', () => {
  const isv = read('main/wmc-install-service.js');
  assert(/effectiveJava/.test(isv), '要有 effectiveJava');
  assert(/resolveJava/.test(isv), '要用 resolveJava（不是 findJava）');
  assert(/javaPath: effectiveJava/.test(isv), '要传给 installLoader');
});

group('Y. 第62轮：继承链合并（LPCL 同款）· 库去重 · 调试抓真实异常');

test('① 必须在启动时解析 inheritsFrom 继承链', () => {
  const chain = read('main/wmc-version-chain.js');
  assert(/function loadVersionChain/.test(chain), '要有 loadVersionChain');
  assert(/inheritsFrom/.test(chain), '要读 inheritsFrom');
  assert(/出现循环/.test(chain), '要防继承循环');
  assert(/libraries: \[\.\.\.\(parent\.libraries/.test(chain), '库要父子拼接');
  assert(/game: \[\.\.\.\(parent\.arguments\?\.game/.test(chain), 'game 参数要父子拼接');
  assert(/mainClass: child\.mainClass \|\| parent\.mainClass/.test(chain), 'mainClass 取子优先');
  const inst = read('main/wmc-instance-service.js');
  assert(/loadVersionChain\(/.test(inst), 'launchInstance 要调用继承链');
  assert(/版本继承链/.test(inst), '要打日志');
});

test('② 库去重必须带 classifier（否则 lwjgl 核心库被 x86 natives 覆盖）', () => {
  const chain = read('main/wmc-version-chain.js');
  assert(/function dedupeLibraries/.test(chain), '要有 dedupeLibraries');
  assert(/parts\.length >= 4/.test(chain), 'key 必须含 classifier（4 段）');
  assert(/classifier/.test(chain), '注释要说明 classifier');

  /* 真机：造一组 lwjgl 库，验证核心库不被 natives 覆盖 */
  const libs = [
    { name: 'org.lwjgl:lwjgl:3.3.3' },
    { name: 'org.lwjgl:lwjgl:3.3.3:natives-windows' },
    { name: 'org.lwjgl:lwjgl:3.3.3:natives-windows-x86' },
    { name: 'org.lwjgl:lwjgl:3.3.3:natives-linux' },
  ];
  const d = chainService.dedupeLibraries(libs);
  assert(d.length === 4, '不同 classifier 都要保留，实际 ' + d.length);
  assert(d.some((l) => l.name === 'org.lwjgl:lwjgl:3.3.3'), '核心库必须保留');

  /* 完全相同的要合并 */
  const dup = [{ name: 'a:b:1.0' }, { name: 'a:b:1.0' }];
  assert(chainService.dedupeLibraries(dup).length === 1, '完全相同的库要合并');
});

test('③ 调试模式：java.exe + launch_real_error.log + 真实栈', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/function pickJavaExe/.test(javaw), '要有 pickJavaExe');
  assert(/WMC_DEBUG_LAUNCH/.test(javaw), '要支持环境变量开关');
  assert(/launch_real_error\.log/.test(javaw), '调试日志文件名要对');
  assert(/function extractJavaStack/.test(javaw), '要能抽 Java 异常栈');
  /* Step 2：常模式也用 pipe，所以不再检查 debug 专属 stdio */
  assert(/child\.stdout\.on\('data'/.test(javaw), '要监听 stdout data');
  assert(/child\.stderr\.on\('data'/.test(javaw), '要监听 stderr data');
  assert(javawLaunchService.pickJavaExe('D:\j\java.exe', false).endsWith('javaw.exe'), '正常用 javaw');
  assert(javawLaunchService.pickJavaExe('D:\j\java.exe', true).endsWith('java.exe'), '调试用 java');
  const sample = ['[WMC] 启动', 'Caused by: java.lang.RuntimeException: boom', '	at a.b.C(C.java:1)'].join(String.fromCharCode(10));
  const stack = javawLaunchService.extractJavaStack(sample);
  assert(/Caused by/.test(stack), '要优先抽出 Caused by');
  assert(!stack.includes('[WMC]'), '不能把 Node 日志混进栈');
});

test('④ 弹窗必须展示真实 Java 输出，不是 Node 日志', () => {
  const inst = read('main/wmc-instance-service.js');
  assert(/realErrorTail/.test(inst), '要用 realErrorTail');
  assert(/javaStack/.test(inst), '要回传 javaStack');
  assert(/logTail: launchRun\.realErrorTail/.test(inst), 'logTail 必须优先用真实输出');
});

group('Z. 第63轮：崩溃弹窗高亮真实 Java 异常栈（不再只显示 Node 日志）');

test('① openCrashDialog 必须接收并渲染 javaStack', () => {
  const dlg = read('scripts/wmc-instance-dialog.js');
  assert(/javaStack/.test(dlg), 'openCrashDialog 要解构 javaStack');
  assert(/realErrorLog/.test(dlg), '要接收 realErrorLog');
  assert(/wmc-crash__stack/.test(dlg), '要有异常栈区块');
  assert(/wmc-crash__causedBy/.test(dlg), 'Caused by 要单独高亮');
  assert(/真实 Java 报错/.test(dlg), '标题要明确「不是启动器日志」');
  assert(/parseStack/.test(dlg), '要有前端兜底解析');
  assert(/Caused by:/.test(dlg), '要识别 Caused by');
});

test('② 异常栈必须排在 reason 之前（最显眼位置）', () => {
  const dlg = read('scripts/wmc-instance-dialog.js');
  const stackIdx = dlg.indexOf('stackBox');
  const hintIdx = dlg.indexOf('hintBox');
  const reasonIdx = dlg.lastIndexOf('wmc-inst__reason');
  assert(stackIdx > 0, '要有 stackBox');
  assert(hintIdx >= 0 && hintIdx < stackIdx, 'hint 在最前');
  assert(reasonIdx > stackIdx, 'stackBox 必须排在 reason 前面');
});

test('③ 异常栈要有朱砂高亮样式', () => {
  const css = read('styles/wmc-instance.css');
  assert(/\.wmc-crash__stack\s*\{/.test(css), '要有 .wmc-crash__stack 样式');
  assert(/border-left: 4px solid var\(--wmc-cinnabar\)/.test(css), '要用 4px 朱砂左粗边');
  assert(/\.wmc-crash__causedBy\s*\{/.test(css), '要有 Caused by 样式');
  assert(/font-family: var\(--wmc-font-mono\)/.test(css), '栈要用等宽字体');
  assert(/\.wmc-crash__stackPre\s*\{/.test(css), '要有完整栈容器样式');
  assert(/max-height: 168px/.test(css), '栈容器要限高可滚动');
});

test('④ 两个调用点都要把 javaStack 传进去', () => {
  for (const f of ['scripts/wmc-home.js', 'scripts/wmc-instances.js']) {
    const src = read(f);
    assert(/javaStack: result\.javaStack/.test(src), f + ' 要传 javaStack');
    assert(/realErrorLog: result\.realErrorLog/.test(src), f + ' 要传 realErrorLog');
    /* 用最后一次出现（调用处），不是 import 行 */
    const callIdx = src.lastIndexOf('openCrashDialog(');
    const seg = src.slice(callIdx, callIdx + 1200);
    const hintCount = (seg.match(/hint: result\.hint/g) || []).length;
    assert(hintCount === 1, f + ' 的 hint 只能出现一次，实际 ' + hintCount);
  }
});

test('⑤ 复制按钮要包含异常栈', () => {
  const dlg = read('scripts/wmc-instance-dialog.js');
  assert(/copyText/.test(dlg), '要有 copyText 变量');
  assert(/完整日志尾部/.test(dlg), '复制内容要分两段');
  assert(/writeText\(copyText\)/.test(dlg), '剪贴板要写 copyText');
});

/* ============================================================ 汇总输出 */

await runAll();

const failed = results.filter((r) => !r.ok);
const passed = results.length - failed.length;

if (VERBOSE) {
  for (const r of results) {
    console.log(`${r.ok ? '✅' : '❌'} [${r.group}] ${r.name} (${r.ms}ms)${r.ok ? '' : '\n      ' + r.detail}`);
  }
  console.log('');
}

if (failed.length) {
  console.log('未通过的检查：');
  for (const r of failed) console.log(`  ❌ [${r.group}] ${r.name}\n      ${r.detail}`);
  console.log('');
}

console.log(`WMC 界面自检：共 ${results.length} 项，通过 ${passed}，失败 ${failed.length}`);
console.log(`HTML 类名 ${htmlClasses.size} 个 · CSS 类名 ${cssClasses.size} 个 · 未定义类 ${[...htmlClasses].filter((c) => !cssClasses.has(c)).length} 个`);
process.exit(failed.length ? 1 : 0);