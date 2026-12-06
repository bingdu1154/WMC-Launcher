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
  accent: '',          // 空 = 默认松针绿；可存任意 #RRGGBB（主题色，管按钮）
  customBg: '',        // 自定义模式下的**整片背景色** #RRGGBB
  /* ★ 第 196 轮（用户要求）：背景功能
     none=无背景 / panorama=MC 全景 / image=自定义图片 / video=自定义视频 */
  bgKind: 'none',
  bgImage: '',         // 绝对路径
  bgVideo: '',         // 绝对路径，原样播放不转码（保清晰度）
  bgDim: 0.34,         // 压暗程度，0~0.8，保证前景可读
  /* ★ 第 209 轮：背景音乐 + 自定义标题 */
  bgmPath: '',         // 背景音乐文件（复制到 <启动器>/background/）
  bgmVolume: 0.35,     // 0~1
  bgmOn: true,
  customTitle: '',     // 自定义标题，最多 20 字；空 = 用默认 WMC
  /* ★ 第 214 轮（图 1）：视觉特效 */
  glassOn: false,        // 液态玻璃效果（实验）
  glassBlur: 30,         // 背景虚化 0~100（%）
  glassAlpha: 50,        // 玻璃透明度 0~100（%）
  navCompact: false,     // 简约导航栏
  navHideLabel: false,   // 导航栏按钮名称隐藏
  navAutoCollapse: false,// 导航栏单击自动收回
  rememberWindow: true,  // 记住窗口大小
  startFullscreen: false,// 启动时全屏
  edgeFade: true,        // 页面贴边渐隐
  /* 全景专用：主题 / 转速(1-10) / 是否跟随鼠标 */
  panoTheme: 'overworld',
  panoSpeed: 5,
  panoFollow: true,
  panoUseGame: true,   // true=用游戏自带的全景（版本 jar 里那 6 张）
  bgVolume: 0,         // 视频背景音量 0~1，0 = 静音
  theme: 'light',      // light | dark | auto | custom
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
  /* 通知订阅者：背景层等模块需要跟着变 */
  for (const cb of prefsListeners) {
    try { cb(prefs); } catch { /* 单个订阅者出错不影响别人 */ }
  }
}

/* ★ 第 196 轮：偏好变更订阅（背景层用）。
   以前只有 applyPrefs，改完偏好必须手动再调一次；
   背景层需要「写偏好 → 立刻换背景」，所以加一个轻量订阅。 */
const prefsListeners = new Set();
export function onPrefsChange(cb) {
  if (typeof cb !== 'function') return () => {};
  prefsListeners.add(cb);
  return () => prefsListeners.delete(cb);
}

/** 主色亮度（0-255），用来决定按钮上用深字还是浅字 */
/**
 * 把一个任意色值展开成整套主色变量。
 * [第 184 轮] 用户要求「自定义 = 自己挑颜色当主题色」，
 * 所以主色不能只认 7 套预设，得能吃任意 #RRGGBB。
 */
function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '');
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

/** 把颜色往 target 方向混，amount 0~1 */
function mixHex(hex, target, amount) {
  const a = hexToRgb(hex);
  const b = hexToRgb(target);
  const ch = (x, y) => Math.round(x + (y - x) * amount).toString(16).padStart(2, '0');
  return '#' + ch(a.r, b.r) + ch(a.g, b.g) + ch(a.b, b.b);
}

function rgbaOf(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 任意色值 → 浅色 / 深色两套主色 */
export function accentFromHex(hex) {
  const c = String(hex || '').trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(c)) return null;
  const dark = mixHex(c, '#FFFFFF', 0.30);
  return {
    color: c,
    deep: mixHex(c, '#000000', 0.18),
    soft: rgbaOf(c, 0.10),
    line: rgbaOf(c, 0.34),
    dark,
    darkDeep: mixHex(dark, '#FFFFFF', 0.10),
    darkSoft: rgbaOf(dark, 0.16),
    darkLine: rgbaOf(dark, 0.32),
  };
}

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

  /* ① 主题：auto / custom 时看系统
     custom = 深浅跟系统走，但主色由用户在「主色」里自选组合 */
  const followSystem = prefs.theme === 'auto';
  /* custom 的深浅由用户选的背景色亮度决定，不再跟系统走 */
  const customBgNow = /^#[0-9a-fA-F]{6}$/.test(String(prefs.customBg || '')) ? String(prefs.customBg) : '';
  const wantDark = prefs.theme === 'dark'
    || (followSystem && systemPrefersDark())
    || (prefs.theme === 'custom' && !!customBgNow && luminance(customBgNow) < 140);

  /* ② 主色：整族替换，深色下用提亮过的那一组 */
  const accentVars = ['--wmc-jade', '--wmc-jade-deep', '--wmc-jade-soft', '--wmc-jade-line',
    '--wmc-accent', '--wmc-accent-deep', '--wmc-accent-soft', '--wmc-accent-line'];
  const accent = ACCENTS.find((a) => a.value === String(prefs.accent || '')) || ACCENTS[0];
  /* 自定义色值优先：设置里点「自定义」后 accent 会变成 #RRGGBB */
  const customAccent = accentFromHex(prefs.accent);
  const picked = customAccent
    ? (wantDark
      ? { color: customAccent.dark, deep: customAccent.darkDeep, soft: customAccent.darkSoft, line: customAccent.darkLine }
      : customAccent)
    : (accent.value
      ? (wantDark
        ? { color: accent.dark, deep: accent.darkDeep, soft: accent.darkSoft, line: accent.darkLine }
        : accent)
      : null);

  for (const scope of scopes) {
    scope.classList.toggle('is-dark', wantDark);

    /* ③ 面板材质 */
    for (const name of ['flat', 'paper', 'grain']) {
      scope.classList.toggle(`is-mat-${name}`, (prefs.material || 'flat') === name);
    }

    /* ④ 圆角 */
    scope.classList.toggle('is-radius-sharp', prefs.radius === 'sharp');
    scope.classList.toggle('is-radius-soft', prefs.radius === 'soft');

    /* ★ 第 214 轮：视觉特效 */
    const glassOn = prefs.glassOn === true;
    /* 液态玻璃由 wmc-liquid-glass.js 用 SVG 滤镜接管（类名仅作标记，不参与样式） */
    scope.classList.toggle('is-glass', glassOn);
    scope.style.setProperty('--wmc-glass-blur', String(Math.round((Number(prefs.glassBlur ?? 30) / 100) * 40)) + 'px');
    scope.style.setProperty('--wmc-glass-alpha', String((Number(prefs.glassAlpha ?? 50) / 100).toFixed(2)));
    scope.classList.toggle('is-nav-compact', prefs.navCompact === true);
    scope.classList.toggle('is-nav-nolabel', prefs.navCompact === true && prefs.navHideLabel === true);
    /* 贴边渐隐由 wmc-effects.js 直接写 mask，不再用类名开关 */

    /* ⑤ 密度 */
    scope.classList.toggle('is-compact', prefs.density === 'compact');

    /* ⑦ 动效 */
    scope.classList.toggle('is-no-motion', prefs.motion === 'off');

    /* ★ 第 189 轮（用户实测）：从「自定义」切回黑/白后，之前写进
       style 的背景变量没有清掉，于是黑/白主题仍然顶着自定义底色。
       正确顺序：**每次先清空，再按当前模式决定要不要设**。 */
    const BG_VARS = ['--wmc-bg', '--wmc-paper', '--wmc-paper-2', '--wmc-paper-3',
      '--wmc-paper-hover', '--wmc-ink', '--wmc-ink-2', '--wmc-ink-3', '--wmc-ink-4',
      '--wmc-line', '--wmc-line-2'];
    for (const n of BG_VARS) {
      scope.style.removeProperty(n);
      document.documentElement.style.removeProperty(n);
    }

    const bgHex = /^#[0-9a-fA-F]{6}$/.test(String(prefs.customBg || '')) ? String(prefs.customBg) : '';
    if (prefs.theme === 'custom' && bgHex) {
      const isDarkBg = luminance(bgHex) < 140;
      const setBoth = (name, value) => {
        scope.style.setProperty(name, value);
        document.documentElement.style.setProperty(name, value);
      };
      setBoth('--wmc-bg', bgHex);
      setBoth('--wmc-paper', mixHex(bgHex, '#FFFFFF', isDarkBg ? 0.04 : 0.55));
      setBoth('--wmc-paper-2', mixHex(bgHex, '#FFFFFF', isDarkBg ? 0.10 : 0.42));
      setBoth('--wmc-paper-3', mixHex(bgHex, '#FFFFFF', isDarkBg ? 0.16 : 0.30));
      setBoth('--wmc-paper-hover', mixHex(bgHex, '#FFFFFF', isDarkBg ? 0.14 : 0.70));
      setBoth('--wmc-ink', isDarkBg ? '#F2EFE8' : '#231F1A');
      setBoth('--wmc-ink-2', isDarkBg ? 'rgba(242,239,232,.74)' : 'rgba(35,31,26,.72)');
      setBoth('--wmc-ink-3', isDarkBg ? 'rgba(242,239,232,.52)' : 'rgba(35,31,26,.46)');
      setBoth('--wmc-ink-4', isDarkBg ? 'rgba(242,239,232,.34)' : 'rgba(35,31,26,.28)');
      setBoth('--wmc-line', isDarkBg ? 'rgba(255,255,255,.12)' : 'rgba(35,31,26,.10)');
      setBoth('--wmc-line-2', isDarkBg ? 'rgba(255,255,255,.20)' : 'rgba(35,31,26,.16)');
    }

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
