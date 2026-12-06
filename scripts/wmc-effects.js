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
/* 参数照搬参考实现：顶部 10px 全透明 → 56px 渐隐结束；底部 44px 渐隐带 */
const FADE_HOLD = 10;
const FADE_END = 56;
const FADE_BOTTOM = 44;

let fadeOn = false;
let fadeRaf = 0;
let fadeObserver = null;

function fadeMask() {
  const stops = [];
  const span = Math.max(1, FADE_END - FADE_HOLD);
  /* 加速曲线：越靠近边缘变化越快（与参考实现一致） */
  const curve = [[0, 0], [0.2, 0.04], [0.45, 0.2], [0.7, 0.49], [0.88, 0.77], [1, 1]];
  for (const [t, a] of curve) {
    stops.push(`rgba(0,0,0,${a.toFixed(3)}) ${Math.round(FADE_HOLD + span * t)}px`);
  }
  const bottomFrom = 0;
  const bCurve = [[0, 0], [0.12, 0.23], [0.3, 0.51], [0.55, 0.8], [0.8, 0.96], [1, 1]];
  for (const [t, a] of bCurve) {
    stops.push(`rgba(0,0,0,${a.toFixed(3)}) calc(100% - ${Math.round(FADE_BOTTOM * (1 - t))}px)`);
  }
  void bottomFrom;
  return `linear-gradient(to bottom, ${stops.join(', ')})`;
}

function applyFade() {
  window.__wmcFadeDebug = { fadeOn, pages: document.querySelectorAll('.wmc-page').length };
  if (!fadeOn) return;
  const pages = document.querySelectorAll('.wmc-page');
  const mask = fadeMask();
  pages.forEach((p) => {
    if (p.style.maskImage !== mask) {
      p.style.webkitMaskImage = mask;
      p.style.maskImage = mask;
    }
  });
}

function clearFade() {
  document.querySelectorAll('.wmc-page').forEach((p) => {
    p.style.maskImage = '';
    p.style.webkitMaskImage = '';
  });
}

function scheduleFade() {
  if (fadeRaf) return;
  fadeRaf = requestAnimationFrame(() => {
    fadeRaf = 0;
    applyFade();
  });
}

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
  document.querySelectorAll('.wmc-panel, .wmc-set__section').forEach((el) => {
    out.push(el);
  });
  return out.slice(0, 12);
}

function syncGlass(prefs) {
  const on = prefs.glassOn === true && LiquidGlass.supported;
  if (!on) {
    if (glassTargets.length) {
      try { LiquidGlass.removeAll(); } catch { /* 忽略 */ }
      glassTargets = [];
    }
    document.documentElement.style.setProperty('--glass-blur', '0px');
    return;
  }

  /* 背景虚化 → 玻璃本体的雾度（0~100 映射到 0~24px，参考实现默认 1.5px 起步） */
  const blurPx = (Number(prefs.glassBlur ?? 30) / 100) * 24;
  document.documentElement.style.setProperty('--glass-blur', blurPx.toFixed(1) + 'px');

  const next = glassElements();
  /* 目标**或参数**变了就重建。之前只比目标，导致拖动滑块完全没反应（用户反馈）。 */
  const sig = `${p_g_theme(blurPx)}|${Number(prefs.glassAlpha ?? 50)}|${next.length}`;
  const same = next.length === glassTargets.length
    && next.every((el, i) => el === glassTargets[i])
    && lastGlassSig === sig;
  if (same) return;
  lastGlassSig = sig;

  try { LiquidGlass.removeAll(); } catch { /* 忽略 */ }
  glassTargets = [];
  for (const el of next) {
    try {
      const alpha = Number(prefs.glassAlpha ?? 50) / 100;
      const s = LiquidGlass.apply(el, {
        strength: 0.18 + alpha * 0.30,
        depth: 0.35 + alpha * 0.25,
        blur: 0.8 + (Number(prefs.glassBlur ?? 30) / 100) * 3,
        saturate: 1.5 + alpha * 0.5,
      });
      if (s) glassTargets.push(el);
    } catch { /* 单个失败不影响其它 */ }
  }
}

/* ---------------------------------------------------------------- 导航布局 */
/**
 * 简约导航的列宽必须用内联样式：实测 CSS 覆盖会被加载顺序/层叠压住
 * （侧栏宽度变了、网格列没变，页面右侧留白 —— 用户截图那次更糟，主体被挤成竖条）。
 * 内联 style + !important 优先级最高，行为确定。
 */
export function applyNavLayout(open) {
  const app = document.querySelector('.wmc-app');
  const nav = document.querySelector('.wmc-app__nav');
  if (!app || !nav) return;

  let compact = false;
  try { compact = readPrefs().navCompact === true; } catch { compact = false; }

  const clear = (el) => {
    ['position', 'top', 'left', 'bottom', 'width', 'z-index', 'box-shadow',
      'transform', 'opacity', 'pointer-events', 'border-radius', 'transition']
      .forEach((k) => el.style.removeProperty(k));
  };

  if (!compact) {
    app.style.removeProperty('grid-template-columns');
    clear(nav);
    const body = document.querySelector('.wmc-appBody');
    if (body) body.style.removeProperty('padding-left');
    return;
  }

  /* 简约导航：窄导轨（64px）/ 展开（200px），导航始终在文档流里 ——
     不脱离流就不会把内容挤坏（这是上一版浮层出问题的根因）。 */
  const cols = open ? '200px minmax(0, 1fr)' : '64px minmax(0, 1fr)';
  app.style.setProperty('grid-template-columns', cols, 'important');
  clear(nav);
  nav.style.setProperty('width', open ? '200px' : '64px', 'important');
}

/* ---------------------------------------------------------------- 总入口 */
/* 页面可能在渲染后被整体替换，稍后再补一次，避免 mask 落在旧节点上 */
function scheduleFadeTwice() {
  applyFade();                      /* 立即试一次（页面已存在时马上生效） */
  scheduleFade();
  setTimeout(() => applyFade(), 180);
  setTimeout(() => applyFade(), 520);
}

export function applyEffects(prefs) {
  const p = prefs || readPrefs();

  syncGlass(p);
  /* default collapsed to 64px rail; click the toggle to expand */
  applyNavLayout(false);

  /* 直接从存储读一次：传进来的 prefs 可能是旧的/不完整的对象，
     曾导致 fadeOn 被误判为 false（渐隐完全不生效）。 */
  let wantFade = false;   /* 改由 CSS 类 .is-edge-fade 控制（JS mask 不稳定） */
  try { wantFade = readPrefs().edgeFade !== false; } catch { wantFade = p.edgeFade !== false; }
  if (wantFade && !fadeOn) {
    fadeOn = true;
    scheduleFadeTwice();
  } else if (!wantFade && fadeOn) {
    fadeOn = false;
    clearFade();
  } else if (fadeOn) {
    scheduleFade();
  }
}

let started = false;
export function mountEffects() {
  if (started) return;
  started = true;
  applyEffects();
  try { window.__wmcApplyNavLayout = applyNavLayout; } catch { /* 忽略 */ }
  /* 首屏渲染完成时间不确定，多补几次 */
  setTimeout(() => applyFade(), 300);
  setTimeout(() => applyFade(), 900);

  try { onPrefsChange((p) => applyEffects(p)); } catch { /* 忽略 */ }

  /* 换页/改尺寸后重新贴一次 mask */
  window.addEventListener('wmc:navigate', () => { scheduleFadeTwice(); applyNavLayout(document.body.classList.contains('wmc-nav-open')); });
  window.addEventListener('resize', () => scheduleFade());

  if (typeof MutationObserver !== 'undefined') {
    try {
      const host = document.querySelector('[data-wmc-page-host]');
      if (host) {
        const mo = new MutationObserver(() => scheduleFadeTwice());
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
