/**
 * WMC 启动器 · 语言包（i18n）
 * ===========================================================================
 * 第 115 轮新增（用户要求：「把模组下载页面等页面翻译成中文，写个语言包或者
 * 可以翻译的，参考 pcl2」）
 *
 * 关于 PCL2 的做法：它**没有独立语言包**，全部是硬编码中文 +
 * 一张分类名映射表（Modules/Resource/ResourceProject.vb:340-360 里的
 * Case "adventure" : Tags.Add("冒险") 那种）。所以它其实没法切语言。
 *
 * 这里做得比 PCL2 更彻底：
 *   · locales/zh-CN.js  中文（默认）
 *   · locales/en-US.js  英文
 *   · 运行时可切换，写入 localStorage
 *   · 缺词条时回退到中文，再回退到 key（不会显示 undefined）
 *
 * 用法：
 *   import { t, setLocale, getLocale, onLocaleChange } from './i18n.js';
 *   t('page.mod.title')            // '模组下载'
 *   t('meta.items', { n: 1234 })   // '1,234 个模组'
 *
 * 设计约束：
 *   · 不依赖主进程（渲染层独立工作，不需要改 main/）
 *   · 插值用 {name} 占位，不用 eval
 *   · 支持嵌套 key（点号分层）
 * ===========================================================================
 */
import zhCN from '../locales/zh-CN.js';
import enUS from '../locales/en-US.js';

const LOCALES = {
  'zh-CN': zhCN,
  'en-US': enUS,
};

export const AVAILABLE_LOCALES = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en-US', label: 'English' },
];

const STORAGE_KEY = 'wmc-locale';
const DEFAULT_LOCALE = 'zh-CN';

let current = DEFAULT_LOCALE;
/** 当前语言字典 */
let dict = LOCALES[DEFAULT_LOCALE];
/** 语言切换的订阅者 */
const listeners = new Set();

/* ------------------------------------------------------------------ 工具 */

/** 从嵌套对象里按 'a.b.c' 取值 */
function lookup(obj, key) {
  if (!obj || !key) return undefined;
  /* 先试扁平 key（允许 'page.home.title' 直接作为键） */
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  let cur = obj;
  for (const part of String(key).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

/** 插值：把 {n} 换成 params.n */
function interpolate(text, params) {
  if (!params || typeof text !== 'string') return text;
  return text.replace(/\{(\w+)\}/g, (all, k) => {
    const v = params[k];
    return v === undefined || v === null ? all : String(v);
  });
}

/* ------------------------------------------------------------------ 主体 */

/**
 * 取翻译文本
 * @param {string} key      点号路径，如 'page.mod.title'
 * @param {object} [params] 插值参数
 * @returns {string}
 */
export function t(key, params) {
  let value = lookup(dict, key);
  /* 回退 1：当前语言没有 → 用中文 */
  if (value === undefined) value = lookup(LOCALES[DEFAULT_LOCALE], key);
  /* 回退 2：中文也没有 → 显示 key 本身（绝不显示 undefined） */
  if (value === undefined) return key;
  if (typeof value !== 'string') return String(value);
  return interpolate(value, params);
}

/** 当前语言 */
export function getLocale() {
  return current;
}

/**
 * 切换语言
 * @param {string} locale  'zh-CN' | 'en-US'
 * @returns {boolean} 是否切换成功
 */
export function setLocale(locale) {
  const next = String(locale || '');
  if (!LOCALES[next]) return false;
  if (next === current) return true;
  current = next;
  dict = LOCALES[next];
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* 隐私模式忽略 */ }
  try { document.documentElement.setAttribute('lang', next); } catch { /* 忽略 */ }
  for (const fn of listeners) {
    try { fn(next); } catch { /* 单个订阅者出错不影响其它 */ }
  }

  /* ★ 监听器里各页面会重绘（而且数据是异步回来的），
     所以重绘之后还要把 DOM 文案再翻一次 —— 否则刚翻好的英文会被重绘覆盖。
     这里用动态 import 避免 i18n ↔ wmc-i18n-dom 的循环依赖。 */
  const settle = () => {
    import('./wmc-i18n-dom.js')
      .then((m) => m.applyLocaleDom(next))
      .catch(() => { /* 忽略 */ });
  };
  setTimeout(settle, 0);
  setTimeout(settle, 150);
  setTimeout(settle, 700);
  setTimeout(settle, 1800);

  return true;
}

/** 订阅语言变化（返回取消函数） */
export function onLocaleChange(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 初始化：从 localStorage 读上次的选择
 * 在 app-shell.js 里最早调用一次即可。
 */
export function initLocale() {
  let saved = '';
  try { saved = localStorage.getItem(STORAGE_KEY) || ''; } catch { /* 忽略 */ }
  if (saved && LOCALES[saved]) {
    current = saved;
    dict = LOCALES[saved];
  } else {
    /* 首次进入：跟系统语言走，但中文优先 */
    const nav = (typeof navigator !== 'undefined' ? navigator.language : '') || '';
    current = /^zh/i.test(nav) ? 'zh-CN' : (nav ? 'en-US' : DEFAULT_LOCALE);
    dict = LOCALES[current] || LOCALES[DEFAULT_LOCALE];
  }
  try { document.documentElement.setAttribute('lang', current); } catch { /* 忽略 */ }
  return current;
}

/**
 * 批量翻译 DOM：给元素加 data-i18n="key" 即可
 *   <span data-i18n="page.home.title"></span>
 *   <input data-i18n-ph="search.placeholder">
 */
export function applyI18n(root = document) {
  if (!root?.querySelectorAll) return;
  root.querySelectorAll('[data-i18n]').forEach((node) => {
    const key = node.getAttribute('data-i18n');
    if (key) node.textContent = t(key);
  });
  root.querySelectorAll('[data-i18n-ph]').forEach((node) => {
    const key = node.getAttribute('data-i18n-ph');
    if (key) node.setAttribute('placeholder', t(key));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((node) => {
    const key = node.getAttribute('data-i18n-title');
    if (key) node.setAttribute('title', t(key));
  });
}

/** 数字格式化（按语言加千分位） */
export function formatNumber(n) {
  const v = Number(n) || 0;
  try {
    return v.toLocaleString(current === 'en-US' ? 'en-US' : 'zh-CN');
  } catch {
    return String(v);
  }
}

/** 中文习惯的数量级（万/亿），英文用 K/M/B */
export function formatCount(n) {
  const v = Number(n) || 0;
  if (current === 'en-US') {
    if (v >= 1e9) return (v / 1e9).toFixed(1) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return String(v);
  }
  if (v >= 1e8) return (v / 1e8).toFixed(1) + ' 亿';
  if (v >= 1e4) return (v / 1e4).toFixed(1) + ' 万';
  return formatNumber(v);
}

export default { t, getLocale, setLocale, onLocaleChange, initLocale, applyI18n, formatCount, formatNumber, AVAILABLE_LOCALES };
