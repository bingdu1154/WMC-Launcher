/**
 * WMC · 视觉特效运行时（第 215 轮）
 * ===========================================================================
 * 三件事，全部对齐 VersePc2 的做法：
 *   ① 液态玻璃：用 SVG 位移贴图做真实折射（不是模糊）
 *   ② 页面贴边渐隐：只给正文块加 mask，按加速曲线越靠边越透明
 *   ③ 玻璃参数：背景虚化 / 玻璃透明度直接驱动 CSS 变量
 * ===========================================================================
 */
import { readPrefs, onPrefsChange } from './wmc-prefs.js';
import { LiquidGlass } from './wmc-liquid-glass.js';

/* ---------------------------------------------------------------- 贴边渐隐 */
/* 严格照搬 VersePc2 的 glass-page-fade.js：
   不是给整页套一个静态渐变，而是**逐个区块**判断它是否压在页面顶/底边缘，
   压到了才给它加 mask；没压到就清掉。这样滚动时才有"内容滑进边缘消失"的效果。 */
const FADE_HOLD = 10;    /* 顶部完全透明区 */
const FADE_END = 56;     /* 顶部渐隐结束位置 */
const FADE_BOTTOM = 44;  /* 底部渐隐带 */

let fadeActive = false;
let fadeFrame = 0;
const fadedNodes = new Set();

function fadeCanRaf() {
  return typeof requestAnimationFrame === 'function';
}

function clearMask(el) {
  if (!el || !fadedNodes.has(el)) return;
  el.style.webkitMaskImage = '';
  el.style.maskImage = '';
  fadedNodes.delete(el);
}

function setMask(el, gradient) {
  if (el.style.maskImage !== gradient) {
    el.style.webkitMaskImage = gradient;
    el.style.maskImage = gradient;
  }
  fadedNodes.add(el);
}

/** 加速曲线：t=0 在边缘（透明），t=1 在外缘（不透明） */
function bodyMask(holdFrom, endAt, bottomFrom, bottomTo) {
  const stops = [];
  const span = Math.max(1, endAt - holdFrom);
  const curve = [[0, 0], [0.2, 0.04], [0.45, 0.2], [0.7, 0.49], [0.88, 0.77], [1, 1]];
  for (const [t, a] of curve) {
    stops.push(`rgba(0, 0, 0, ${a.toFixed(3)}) ${Math.round(holdFrom + span * t)}px`);
  }
  if (bottomFrom !== null) {
    const bSpan = Math.max(1, bottomTo - bottomFrom);
    const bCurve = [[0, 1], [0.12, 0.77], [0.3, 0.49], [0.55, 0.2], [0.8, 0.04], [1, 0]];
    for (const [t, a] of bCurve) {
      stops.push(`rgba(0, 0, 0, ${a.toFixed(3)}) ${Math.round(bottomFrom + bSpan * t)}px`);
    }
  }
  return `linear-gradient(to bottom, ${stops.join(', ')})`;
}

function fadeUpdate() {
  fadeFrame = 0;
  if (!fadeActive) return;
  const page = document.querySelector('.wmc-page');
  if (!page) return;
  const pageRect = page.getBoundingClientRect();
  const pageTop = pageRect.top;
  const pageBottom = pageRect.bottom;

  /* 内容块在 .wmc-page__inner 里（.wmc-page 是滚动容器，它自己通常只有一个子元素） */
  const contentRoot = page.querySelector('.wmc-page__inner') || page;
  for (const child of Array.from(contentRoot.children)) {
    const cs = getComputedStyle(child);
    if (cs.position === 'sticky' || cs.position === 'fixed' || cs.display === 'none') {
      clearMask(child);
      continue;
    }
    const rect = child.getBoundingClientRect();
    if (rect.height < 1) { clearMask(child); continue; }

    const start = pageTop - rect.top;              /* 顶部被卷进去多少 */
    const topFade = start > 0.5 && start < rect.height;
    const bottomEnd = pageBottom - rect.top;
    const bottomStart = bottomEnd - FADE_BOTTOM;
    const bottomFade = bottomEnd > 0 && bottomStart < rect.height
      && rect.height > FADE_END + FADE_BOTTOM;

    if (!topFade && !bottomFade) { clearMask(child); continue; }

    const holdFrom = topFade ? start + FADE_HOLD : start;
    const endAt = topFade ? start + FADE_END : start + 1;
    setMask(child, bodyMask(holdFrom, endAt, bottomFade ? bottomStart : null, bottomFade ? bottomEnd : 0));
  }
}

function fadeSchedule() {
  if (!fadeActive) return;
  if (!fadeCanRaf()) { fadeUpdate(); return; }
  if (fadeFrame) return;
  fadeFrame = requestAnimationFrame(fadeUpdate);
}

function fadeStart() {
  if (fadeActive) return;
  fadeActive = true;
  fadeSchedule();
}

function fadeStop() {
  fadeActive = false;
  if (fadeFrame) { cancelAnimationFrame(fadeFrame); fadeFrame = 0; }
  fadedNodes.forEach((el) => {
    el.style.webkitMaskImage = '';
    el.style.maskImage = '';
  });
  fadedNodes.clear();
}

function clearFade() { fadeStop(); }

/* ---------------------------------------------------------------- 液态玻璃 */
let glassTargets = [];
let lastGlassSig = '';
const p_g_theme = (v) => v.toFixed(1);

function glassElements() {
  const out = [];
  const nav = document.querySelector('.wmc-app__nav');
  const topbar = document.querySelector('.wmc-topbar');
  if (nav) out.push(nav);
  if (topbar) out.push(topbar);
  /* 主要面板也上玻璃（参考实现同样只作用于"主要区域"） */
  /* 只有导航与顶栏做折射：面板数量太多，每个都要生成位移贴图，明显掉帧 */
  return out;
}

let glassRefreshTimer = 0;
let glassTargetKey = '';

function syncGlass(prefs) {
  /* 没有背景时玻璃没有可折射的内容，开着只会发灰 → 直接不启用 */
  let hasBg = false;
  try { hasBg = String(readPrefs().bgKind || 'none') !== 'none'; } catch { hasBg = false; }
  const on = prefs.glassOn === true && LiquidGlass.supported && hasBg;

  if (!on) {
    if (glassTargets.length) {
      try { LiquidGlass.removeAll(); } catch { /* 忽略 */ }
      glassTargets = [];
      glassTargetKey = '';
    }
    document.documentElement.style.setProperty('--glass-blur', '0px');
    document.querySelectorAll('.wmc-app__nav, .wmc-topbar, .wmc-panel, .wmc-set__section, .wmc-card, .wmc-tools__card')
      .forEach((el) => el.style.removeProperty('background'));
    return;
  }

  const alpha = Number(prefs.glassAlpha ?? 50) / 100;
  /* 背景虚化 → 玻璃雾度（CSS 变量即时生效，不需要重建滤镜） */
  const blurPx = (Number(prefs.glassBlur ?? 30) / 100) * 18;
  document.documentElement.style.setProperty('--glass-blur', blurPx.toFixed(1) + 'px');

  /* 透明度真实驱动底色：0% → 几乎不透明(94)，100% → 明显通透(55)。
     之前只影响滤镜 saturate，肉眼几乎看不出来，所以"调了没反应"。 */
  const tintPct = Math.round(94 - alpha * 39);
  document.querySelectorAll('.wmc-app__nav, .wmc-topbar, .wmc-panel, .wmc-set__section, .wmc-card, .wmc-tools__card').forEach((el) => {
    el.style.setProperty('background',
      `color-mix(in srgb, var(--wmc-paper) ${tintPct}%, transparent)`, 'important');
  });

  const next = glassElements();
  const key = next.map((el) => el.className).join('|');

  /* ★ 只在「目标元素变了」时重建。
     之前参数变化也走 removeAll + apply，每次拖动滑块都会闪一下透明（用户反馈）。 */
  if (key !== glassTargetKey) {
    try { LiquidGlass.removeAll(); } catch { /* 忽略 */ }
    glassTargets = [];
    glassTargetKey = key;
    for (const el of next) {
      try {
        const s = LiquidGlass.apply(el, {
          strength: 0.10 + alpha * 0.16,
          depth: 0.22 + alpha * 0.16,
          chroma: 0.03,
          blur: 1.2,
          saturate: 1.2 + alpha * 0.3,
        });
        if (s) glassTargets.push(el);
      } catch { /* 单个失败不影响其它 */ }
    }
    return;
  }

  /* 参数变化：只重算位移贴图，不销毁元素上的 backdrop-filter（避免闪烁） */
  if (glassRefreshTimer) clearTimeout(glassRefreshTimer);
  glassRefreshTimer = setTimeout(() => {
    glassRefreshTimer = 0;
    for (const el of glassTargets) {
      try {
        const surf = LiquidGlass.apply(el, { strength: 0.10 + alpha * 0.16, depth: 0.22 + alpha * 0.16 });
        if (surf && surf.measure) surf.measure(true);
      } catch { /* 忽略 */ }
    }
  }, 120);
}

/* ---------------------------------------------------------------- 导航布局 */
/**
 * 简约导航的列宽必须用内联样式：实测 CSS 覆盖会被加载顺序/层叠压住
 * （侧栏宽度变了、网格列没变，页面右侧留白 —— 用户截图那次更糟，主体被挤成竖条）。
 * 内联 style + !important 优先级最高，行为确定。
 */
export function applyNavLayout() {
  /* 第 221 轮：用户决定放弃「简约导航栏」，相关布局/上色/收起按钮全部移除。
     保留空实现，避免其它模块调用时报错。 */
  const app = document.querySelector('.wmc-app');
  const body = document.querySelector('.wmc-appBody');
  if (app) app.style.removeProperty('grid-template-columns');
  if (body) body.style.removeProperty('padding-left');
  document.body.classList.remove('wmc-nav-open');
  const scope = document.querySelector('.wmc-scope.wmc-app');
  if (scope) scope.classList.remove('is-nav-capsule');
}

/* ---------------------------------------------------------------- 总入口 */
export function applyEffects(prefs) {
  const p = prefs || readPrefs();

  syncGlass(p);
  /* 胶囊默认展开：收起后只剩左上角一个圆按钮，用户会以为导航没了。
     点按钮才收起，且收起状态会记住到本次会话。 */
  applyNavLayout(true);

  /* 直接从存储读一次：传进来的 prefs 可能是旧的/不完整的对象，
     曾导致 fadeOn 被误判为 false（渐隐完全不生效）。 */
  let wantFade = false;   /* 改由 CSS 类 .is-edge-fade 控制（JS mask 不稳定） */
  try { wantFade = readPrefs().edgeFade !== false; } catch { wantFade = p.edgeFade !== false; }
  if (wantFade) fadeStart();
  else fadeStop();
}

let started = false;
export function mountEffects() {
  if (started) return;
  started = true;
  applyEffects();
  try { window.__wmcApplyNavLayout = applyNavLayout; } catch { /* 忽略 */ }
  /* 首屏渲染完成时间不确定，多补几次 */
  setTimeout(() => fadeSchedule(), 300);
  setTimeout(() => fadeSchedule(), 900);

  try { onPrefsChange((p) => applyEffects(p)); } catch { /* 忽略 */ }

  /* 换页/改尺寸后重新贴一次 mask */
  window.addEventListener('wmc:navigate', () => { fadeSchedule(); applyNavLayout(document.body.classList.contains('wmc-nav-open')); });
  window.addEventListener('resize', () => fadeSchedule());
  window.addEventListener('scroll', () => fadeSchedule(), { passive: true, capture: true });

  if (typeof MutationObserver !== 'undefined') {
    try {
      const host = document.querySelector('[data-wmc-page-host]');
      if (host) {
        const mo = new MutationObserver(() => fadeSchedule());
        mo.observe(host, { childList: true, subtree: true });
        fadeObserver = mo;
      }
    } catch { /* 忽略 */ }
  }
}

export function glassStatus() {
  return { supported: LiquidGlass.supported, targets: glassTargets.length };
}

export function _cleanup() {
  if (fadeObserver) { fadeObserver.disconnect(); fadeObserver = null; }
  if (fadeRaf) { cancelAnimationFrame(fadeRaf); fadeRaf = 0; }
  fadeOn = false;
}
