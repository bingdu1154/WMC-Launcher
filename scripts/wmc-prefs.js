/**
 * WMC 启动器 · 界面偏好（主题 / 主色 / 材质 / 圆角 / 密度 / 字号 / 动效）
 * ===========================================================================
 * ★ 这个文件是**零依赖**的：只读 localStorage、只改 .wmc-scope 上的 class 和
 *   CSS 变量，不 import 任何别的模块。
 *
 * 为什么单独拆出来：
 *   设置页要用它，但设置页又 import 了 wmc-custom-select（自定义下拉），
 *   而下拉浮层自带一层 .wmc-scope、也需要同步主题 —— 如果 applyPrefs 留在
 *   设置页里，就成了 settings → custom-select → settings 的循环导入，
 *   结果是 `applyPrefs is not defined`（真机上弹窗直接报错）。
 *   抽成独立模块后依赖方向变成单向：谁都能 import 它，它谁也不 import。
 *
 * 用法：
 *   import { applyPrefs, readPrefs } from './wmc-prefs.js';
 *   applyPrefs();              // 把当前偏好刷到所有 .wmc-scope 上
 *   applyPrefs({ theme: 'dark' });
 */

const STORAGE_KEY = 'wmc-ui-prefs';

export const DEFAULT_PREFS = {
  accent: '',          // 空 = 用 tokens 默认的松针绿
  theme: 'light',      // light | dark | auto
  material: 'flat',    // flat | paper | grain
  radius: 'normal',    // sharp | normal | soft
  density: 'normal',   // normal | compact
  fontScale: 1,        // 0.9 | 1 | 1.1
  motion: 'on',        // on | off
};

/**
 * 主色预设：整族一起换（只换一个 --wmc-jade 会出现「深色对不上」）。
 * dark* 一列是深色主题下的对应色 —— 同一个深绿放到深底上会糊成一片，
 * 所以深色下要整体提亮。applyPrefs 会按当前主题选其中一组。
 */
export const ACCENTS = [
  { value: '', label: '松针绿', color: '#3D6B4F', deep: '#2F5741', soft: 'rgba(61, 107, 79, 0.10)', line: 'rgba(61, 107, 79, 0.34)',
    dark: '#6E9E7C', darkDeep: '#86B593', darkSoft: 'rgba(110, 158, 124, 0.16)', darkLine: 'rgba(110, 158, 124, 0.32)' },
  { value: 'slate', label: '石板蓝', color: '#3A5566', deep: '#2C4250', soft: 'rgba(58, 85, 102, 0.10)', line: 'rgba(58, 85, 102, 0.34)',
    dark: '#6E8FA3', darkDeep: '#8DAEBF', darkSoft: 'rgba(110, 143, 163, 0.16)', darkLine: 'rgba(110, 143, 163, 0.32)' },
  { value: 'terra', label: '赤陶', color: '#B4553A', deep: '#96452D', soft: 'rgba(180, 85, 58, 0.10)', line: 'rgba(180, 85, 58, 0.34)',
    dark: '#C97A5B', darkDeep: '#DFA084', darkSoft: 'rgba(201, 122, 91, 0.16)', darkLine: 'rgba(201, 122, 91, 0.32)' },
  { value: 'wheat', label: '麦黄', color: '#A87A32', deep: '#8A6327', soft: 'rgba(168, 122, 50, 0.10)', line: 'rgba(168, 122, 50, 0.34)',
    dark: '#C9A05A', darkDeep: '#DEC085', darkSoft: 'rgba(201, 160, 90, 0.16)', darkLine: 'rgba(201, 160, 90, 0.32)' },
  { value: 'plum', label: '紫棠', color: '#6B4A6E', deep: '#543A57', soft: 'rgba(107, 74, 110, 0.10)', line: 'rgba(107, 74, 110, 0.34)',
    dark: '#A384A8', darkDeep: '#BFA4C4', darkSoft: 'rgba(163, 132, 168, 0.16)', darkLine: 'rgba(163, 132, 168, 0.32)' },
  { value: 'ink', label: '墨黑', color: '#3B3B3B', deep: '#262626', soft: 'rgba(59, 59, 59, 0.10)', line: 'rgba(59, 59, 59, 0.34)',
    dark: '#9C9C9C', darkDeep: '#C2C2C2', darkSoft: 'rgba(156, 156, 156, 0.16)', darkLine: 'rgba(156, 156, 156, 0.32)' },
  { value: 'celadon', label: '青瓷', color: '#4A7A78', deep: '#396160', soft: 'rgba(74, 122, 120, 0.10)', line: 'rgba(74, 122, 120, 0.34)',
    dark: '#6FA7A4', darkDeep: '#8FC6C3', darkSoft: 'rgba(111, 167, 164, 0.16)', darkLine: 'rgba(111, 167, 164, 0.32)' },
];

/** 读偏好 */
export function readPrefs() {
  try {
    const j = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return { ...DEFAULT_PREFS, ...(j && typeof j === 'object' ? j : {}) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** 写偏好 */
export function writePrefs(prefs) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch { /* 忽略 */ }
}

/** 主色亮度（0-255），用来决定按钮上用深字还是浅字 */
function luminance(hex) {
  const h = String(hex || '').replace('#', '');
  if (h.length !== 6) return 0;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return Math.round((r * 299 + g * 587 + b * 114) / 1000);
}

/** 跟随系统时判断当前是不是深色 */
export function systemPrefersDark() {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

/**
 * 把偏好应用到**每一个** .wmc-scope
 * ★ 只改 CSS 变量和 class，不碰任何业务逻辑
 *
 * 为什么要遍历全部：弹窗、信笺浮层、下拉浮层、Toast 都挂在 body 上的
 * 独立 .wmc-scope 里（见 wmc-portal.js / wmc-custom-select.js / wmc-toast.js），
 * 它们**不会继承**外壳那层的偏好 —— 只写第一个 scope 的话，
 * 深色主题下点开账号弹窗，弹窗还是白的。挂载后再调一次即可同步。
 */
export function applyPrefs(prefs = readPrefs()) {
  const scopes = document.querySelectorAll('.wmc-scope');
  if (!scopes.length) return;

  /* ① 主题：auto 时看系统 */
  const wantDark = prefs.theme === 'dark' || (prefs.theme === 'auto' && systemPrefersDark());

  /* ② 主色：整族替换，深色下用提亮过的那一组 */
  const accent = ACCENTS.find((a) => a.value === String(prefs.accent || '')) || ACCENTS[0];
  const accentVars = ['--wmc-jade', '--wmc-jade-deep', '--wmc-jade-soft', '--wmc-jade-line',
    '--wmc-accent', '--wmc-accent-deep', '--wmc-accent-soft', '--wmc-accent-line'];
  const picked = accent.value
    ? (wantDark
      ? { color: accent.dark, deep: accent.darkDeep, soft: accent.darkSoft, line: accent.darkLine }
      : accent)
    : null;

  for (const scope of scopes) {
    scope.classList.toggle('is-dark', wantDark);

    /* ③ 面板材质 */
    for (const name of ['flat', 'paper', 'grain']) {
      scope.classList.toggle(`is-mat-${name}`, (prefs.material || 'flat') === name);
    }

    /* ④ 圆角 */
    scope.classList.toggle('is-radius-sharp', prefs.radius === 'sharp');
    scope.classList.toggle('is-radius-soft', prefs.radius === 'soft');

    /* ⑤ 密度 */
    scope.classList.toggle('is-compact', prefs.density === 'compact');

    /* ⑦ 动效 */
    scope.classList.toggle('is-no-motion', prefs.motion === 'off');

    if (picked) {
      scope.style.setProperty('--wmc-jade', picked.color);
      /* 浅主色配深字，深主色配浅字 —— 否则按钮上的字会糊掉 */
      scope.style.setProperty('--wmc-on-primary', luminance(picked.color) > 140 ? '#23201C' : '#F7FBF8');
      scope.style.setProperty('--wmc-jade-deep', picked.deep);
      scope.style.setProperty('--wmc-jade-soft', picked.soft);
      scope.style.setProperty('--wmc-jade-line', picked.line);
      scope.style.setProperty('--wmc-accent', picked.color);
      scope.style.setProperty('--wmc-accent-deep', picked.deep);
      scope.style.setProperty('--wmc-accent-soft', picked.soft);
      scope.style.setProperty('--wmc-accent-line', picked.line);
    } else {
      for (const name of accentVars) scope.style.removeProperty(name);
      scope.style.removeProperty('--wmc-on-primary');
    }

    /* ⑥ 字号：只记变量，真正生效的是下面写在 <html> 上的根字号 */
    const scale = Number(prefs.fontScale) || 1;
    scope.style.setProperty('--wmc-font-scale', String(scale));
  }

  /* 字号缩放必须作用在**根元素**上：页面里所有字号都是 rem，
     rem 相对 html 计算；只改 .wmc-scope 的字号，里面的 rem 不会跟着动。 */
  const scale = Number(prefs.fontScale) || 1;
  const root = document.documentElement;
  root.style.setProperty('--wmc-font-scale', String(scale));
  if (scale !== 1) root.style.fontSize = `${16 * scale}px`;
  else root.style.removeProperty('font-size');
}
