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

  if (hero) hero.textContent = custom || DEFAULTS.hero;
  if (eyebrow) eyebrow.textContent = custom ? 'MY LAUNCHER' : DEFAULTS.eyebrow;
  if (brand) brand.textContent = custom || DEFAULTS.brand;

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
}
