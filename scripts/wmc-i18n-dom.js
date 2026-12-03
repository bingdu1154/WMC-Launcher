/**
 * WMC 启动器 · 英文模式下的 DOM 文案替换
 * ===========================================================================
 * 项目里写死的中文有 1300 多处，分布在 20 多个模块里。逐条改成 t('key')
 * 风险太高（模板字符串、插值、动态拼接都要动），所以改用「展示层替换」：
 *
 *   切到 en-US 时 → 遍历可见文本节点 / placeholder / title，
 *   按 locales/en-strings.js 的对照表把中文整串换成英文。
 *   逻辑、变量、DOM 结构一律不动；查不到的中文原样保留（不会空白）。
 *
 * 三个要点：
 *   ① 只换「整串匹配」的文本，不碰带变量拼出来的半截句子（避免把中文语法换坏）；
 *   ② 换完给节点打标记，切回中文时用保存的原文还原 —— 不靠反向查表；
 *   ③ 页面重渲染后需要重新跑一次（外壳在每次 navigate 后调用）。
 */
import { TEXT, PATTERNS } from '../locales/en-strings.js';
import { t } from './i18n.js';

const CJK = /[\u4e00-\u9fa5]/;
/** 原文缓存：node → 原始中文（切回中文时还原） */
const ORIGINALS = new WeakMap();
/** 已经在英文下处理过的节点，避免重复跑时把英文再当中文 */
const DONE = new WeakSet();

/** 把一句中文换成英文；查不到返回 null */
function translateText(raw) {
  const s = raw.trim();
  if (!s || !CJK.test(s)) return null;

  /* 1) 精确匹配 */
  if (Object.prototype.hasOwnProperty.call(TEXT, s)) {
    const hit = TEXT[s];
    // 保留原来的前后空白，避免拼接处粘在一起
    return raw.replace(s, hit);
  }

  /* 2) 带变量的句子 */
  for (const [re, build] of PATTERNS) {
    const m = s.match(re);
    if (m) return raw.replace(s, build(m));
  }

  /* 3) 语言包里已有的词条（导航、页面标题等走这条） */
  return null;
}

/** 处理一个文本节点 */
function handleTextNode(node) {
  const raw = node.nodeValue;
  if (!raw || !CJK.test(raw)) return;

  if (!ORIGINALS.has(node)) ORIGINALS.set(node, raw);
  const next = translateText(raw);
  if (next !== null && next !== raw) {
    node.nodeValue = next;
    DONE.add(node);
  }
}

/** 还原成中文 */
function restoreTextNode(node) {
  const original = ORIGINALS.get(node);
  if (original !== undefined && node.nodeValue !== original) node.nodeValue = original;
}

/** 处理 placeholder / title / aria-label */
function handleAttr(el, attr) {
  const raw = el.getAttribute(attr);
  if (!raw || !CJK.test(raw)) return;

  const key = `__wmcI18n_${attr}`;
  if (!el.dataset[key]) el.dataset[key] = raw;
  const next = translateText(raw);
  if (next !== null && next !== raw) el.setAttribute(attr, next);
}

function restoreAttr(el, attr) {
  const key = `__wmcI18n_${attr}`;
  const original = el.dataset[key];
  if (original !== undefined && el.getAttribute(attr) !== original) el.setAttribute(attr, original);
}

const ATTRS = ['placeholder', 'title', 'aria-label'];

/**
 * 对一棵子树套用 / 还原英文
 * @param {Element} root
 * @param {boolean} toEnglish  true=换英文，false=还原中文
 */
export function applyEnglishDom(root = document.body, toEnglish = true) {
  if (!root || root.nodeType !== 1) return;

  try {
    /* 一次遍历完所有文本节点（比「每个元素再翻子节点」稳，也不会漏掉深层） */
    if (typeof document !== 'undefined' && document.createTreeWalker) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      const nodes = [];
      let n = walker.nextNode();
      while (n) { nodes.push(n); n = walker.nextNode(); }
      for (const node of nodes) {
        try {
          if (toEnglish) handleTextNode(node);
          else restoreTextNode(node);
        } catch { /* 单条失败无所谓 */ }
      }
    } else {
      /* 没有 TreeWalker 的兜底（Node 环境测试用） */
      const walk = (node) => {
        for (const child of node.childNodes || []) {
          if (child.nodeType === 3) {
            try { if (toEnglish) handleTextNode(child); else restoreTextNode(child); } catch { /* 忽略 */ }
          } else if (child.nodeType === 1) walk(child);
        }
      };
      walk(root);
    }

    /* 属性单独跑：只查带 placeholder / title / aria-label 的元素 */
    const els = [root, ...root.querySelectorAll('[placeholder], [title], [aria-label]')];
    for (const el of els) {
      for (const attr of ATTRS) {
        const current = el.getAttribute && el.getAttribute(attr);
        if (!current) continue;
        try {
          if (toEnglish) handleAttr(el, attr);
          else restoreAttr(el, attr);
        } catch { /* 忽略 */ }
      }
    }
  } catch (error) {
    console.warn('[WMC] 英文文案替换失败：', error?.message || error);
  }
}

/** 当前是否处于英文模式 */
let englishActive = false;
/** 补翻的观察器 */
let observer = null;

/**
 * 页面里的内容是各页**异步**渲染出来的（等 IPC 数据回来才画），
 * 切语言的瞬间只能翻到已经存在的那部分。所以开一个观察器：
 * 英文模式下，任何新增 / 改动的文本节点自动补翻一次。
 * 这样不用在每个页面里手动调用，也不会漏掉后来的数据。
 */
function ensureObserver() {
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver((records) => {
    if (!englishActive) return;
    for (const rec of records) {
      if (rec.type === 'characterData') {
        try { handleTextNode(rec.target); } catch { /* 忽略 */ }
      } else if (rec.type === 'childList') {
        for (const node of rec.addedNodes) {
          if (node.nodeType === 3) {
            try { handleTextNode(node); } catch { /* 忽略 */ }
          } else if (node.nodeType === 1) {
            try { applyEnglishDom(node, true); } catch { /* 忽略 */ }
          }
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}

/** 让整页切到英文 / 还原中文（由外壳在语言变化时调用） */
export function applyLocaleDom(locale) {
  const english = String(locale || '').startsWith('en');
  englishActive = english;
  try {
    document.documentElement.setAttribute('lang', english ? 'en' : 'zh-CN');
    if (english) {
      applyEnglishDom(document.body, true);
      ensureObserver();
    } else {
      observer?.disconnect();
      observer = null;
      applyEnglishDom(document.body, false);
    }
  } catch { /* 单点失败不影响整页 */ }
}
