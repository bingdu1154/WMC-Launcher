/**
 * WMC · 自定义标题（第 209 轮）
 * ===========================================================================
 * 用户要求：把主页上写着 WMC 的地方换成用户自己写的文字，并且限制字数。
 *
 * 影响范围（刻意保守，只动"品牌展示位"，不动功能文案）：
 *   ① 首页大标题 .wmc-hero__title（原本是 WMC）
 *   ② 首页小标 .wmc-hero__eyebrow（原本是 WMC LAUNCHER）
 *   ③ 左侧导航顶部品牌名 .wmc-nav__brandName（原本是 WMC）
 *
 * 不动的：窗口标题、版本号、按钮文字。
 * 字数上限 20（中英文都按字符算）。
 * ===========================================================================
 */
import { readPrefs, onPrefsChange } from './wmc-prefs.js';

export const TITLE_MAX = 20;

const DEFAULTS = {
  hero: 'WMC',
  eyebrow: 'WMC LAUNCHER',
  brand: 'WMC',
};

function clean(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
}

/** 应用自定义标题 */
export function applyCustomTitle(prefs) {
  const p = prefs || readPrefs();
  const custom = clean(p.customTitle);

  const hero = document.querySelector('.wmc-hero__title');
  const eyebrow = document.querySelector('.wmc-hero__eyebrow');
  const brand = document.querySelector('.wmc-nav__brandName');

  /* ★ 第 212 轮：只在文字真的不同才写。
     否则 MutationObserver 会被自己写的 textContent 再次触发 → 每帧重复改 DOM，
     applyPrefs 被拖到 700ms 一次（实测），整个设置页都卡。 */
  const setText = (node, value) => {
    if (node && node.textContent !== value) node.textContent = value;
  };
  setText(hero, custom || DEFAULTS.hero);
  setText(eyebrow, custom ? 'MY LAUNCHER' : DEFAULTS.eyebrow);
  setText(brand, custom || DEFAULTS.brand);

  /* 标题过长时缩小一点，避免撑破版面 */
  if (hero) {
    const len = (custom || DEFAULTS.hero).length;
    hero.style.fontSize = len > 10 ? 'clamp(28px, 4.4vw, 52px)' : '';
  }
}

let started = false;
export function mountCustomTitle() {
  if (started) return;
  started = true;
  applyCustomTitle();
  try { onPrefsChange((p) => applyCustomTitle(p)); } catch { /* 忽略 */ }

  /* 每次切页/重绘后再套一次：首页重绘会把标题写回 WMC（用户实测要重启才生效） */
  const reapply = () => {
    /* 等这一帧的 DOM 落定再改，避免被页面自己的渲染覆盖 */
    requestAnimationFrame(() => applyCustomTitle());
  };
  window.addEventListener('wmc:navigate', reapply);
  window.addEventListener('focus', reapply);
  /* 兜底：Observe 页面容器，页面内容重建时补一次（轻量，只有变化才触发） */
  try {
    const host = document.querySelector('[data-wmc-page-host]');
    if (host && typeof MutationObserver !== 'undefined') {
      let scheduled = false;
      const mo = new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
          scheduled = false;
          applyCustomTitle();
        });
      });
      mo.observe(host, { childList: true, subtree: true });
    }
  } catch { /* 忽略 */ }
}
