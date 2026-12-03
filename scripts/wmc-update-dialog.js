/**
 * WMC 启动器 · 更新日志弹窗
 * ===========================================================================
 * [第 145 轮] 用户要求：新版本自动下载好了之后，弹窗显示更新日志（Release notes）。
 *
 * 数据来源：GitHub Release 的 body（也就是作者在 Release 页面写的那段说明）。
 * 主进程 check() 已经把它放在 `notes` 里返回，这里只负责显示。
 *
 * 安全要点：Release notes 是**外部内容**（仓库被别人改 / 被投毒都可能），
 * 所以一律用 DOM 节点 + textContent 拼，绝不 innerHTML。
 * 只支持最基础的 markdown：标题、列表、代码块、粗体、行内代码。
 * ===========================================================================
 */
import { el, on } from './wmc-dom.js';
import { mountPortal } from './wmc-portal.js';

/**
 * 行内格式：`**粗**` 与 `` `代码` ``，其余当纯文本
 * 用节点拼，不做字符串替换成 HTML
 */
function inlineNodes(text) {
  const nodes = [];
  const src = String(text || '');
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) nodes.push(document.createTextNode(src.slice(last, m.index)));
    const token = m[0];
    if (token.startsWith('**')) {
      nodes.push(el('strong', { text: token.slice(2, -2) }));
    } else {
      nodes.push(el('code', { class: 'wmc-updlogs__code', text: token.slice(1, -1) }));
    }
    last = m.index + token.length;
  }
  if (last < src.length) nodes.push(document.createTextNode(src.slice(last)));
  return nodes;
}

/**
 * 把 release notes 渲染成节点（安全：不碰 innerHTML）
 * 支持的语法只到「够用」为止，不追求完整 markdown。
 */
export function renderNotes(text) {
  const frag = document.createDocumentFragment();
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) {
    frag.append(el('div', { class: 'wmc-updlogs__empty', text: '作者这次没有写更新说明。' }));
    return frag;
  }

  const lines = raw.split('\n');
  let codeBuf = null;
  let listBuf = null;

  const flushList = () => {
    if (listBuf) { frag.append(listBuf); listBuf = null; }
  };
  const flushCode = () => {
    if (codeBuf) {
      frag.append(el('pre', { class: 'wmc-updlogs__pre' }, [el('code', { text: codeBuf.join('\n') })]));
      codeBuf = null;
    }
  };

  for (const line of lines) {
    /* 代码围栏 */
    if (/^\s*```/.test(line)) {
      if (codeBuf) { flushCode(); } else { flushList(); codeBuf = []; }
      continue;
    }
    if (codeBuf) { codeBuf.push(line); continue; }

    if (!line.trim()) { flushList(); continue; }

    /* 标题 */
    const h = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flushList();
      const level = h[1].length;
      frag.append(el('div', {
        class: `wmc-updlogs__h wmc-updlogs__h--${Math.min(level, 3)}`,
        text: h[2].trim(),
      }));
      continue;
    }

    /* 列表项 */
    const li = /^\s*[-*+]\s+(.*)$/.exec(line);
    const liNum = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (li || liNum) {
      if (!listBuf) listBuf = el('ul', { class: 'wmc-updlogs__ul' });
      const item = el('li', { class: 'wmc-updlogs__li' });
      item.append(...inlineNodes((li || liNum)[1]));
      listBuf.append(item);
      continue;
    }

    /* 普通段落 */
    flushList();
    const p = el('div', { class: 'wmc-updlogs__p' });
    p.append(...inlineNodes(line));
    frag.append(p);
  }

  flushList();
  flushCode();
  return frag;
}

/**
 * 打开「发现新版本」弹窗
 * @param {object} opts
 * @param {string} opts.currentVersion 当前版本
 * @param {string} opts.latestVersion  新版本
 * @param {string} opts.notes          Release notes（markdown 文本）
 * @param {boolean} opts.packaged      是否打包版（决定「立即安装」的文案）
 * @param {function} opts.onInstallNow 点「立即安装」的回调
 * @param {function} opts.onInstallLater 点「退出时安装」的回调
 * @returns {{close:()=>void, element:HTMLElement}|null}
 */
export function openUpdateDialog(opts = {}) {
  const cur = String(opts.currentVersion || '').trim();
  const next = String(opts.latestVersion || '').trim();
  const packaged = opts.packaged === true;
  /* 自动下载模式下不再问「要不要装」，只把更新了什么告诉他 */
  const autoQueued = opts.autoQueued === true;

  const card = el('div', {
    class: 'wmc-updlogs wmc-scope',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '新版本已下载' },
  });

  let disposed = false;
  let unmount = null;

  function close() {
    if (disposed) return;
    disposed = true;
    try {
      card.classList.add('wmc-updlogs--closing');
      wrap.classList.add('wmc-updlogs__wrap--closing');
    } catch { /* 忽略 */ }
    setTimeout(() => {
      try { unmount?.(); } catch { /* 忽略 */ }
      try { wrap.remove(); } catch { /* 忽略 */ }
    }, 180);
    document.removeEventListener('keydown', onKey, true);
  }

  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  /* ---------------- 头部 ---------------- */
  const head = el('div', { class: 'wmc-updlogs__head' }, [
    el('div', { class: 'wmc-updlogs__headText' }, [
      el('div', { class: 'wmc-updlogs__title', text: '发现新版本' }),
      el('div', { class: 'wmc-updlogs__ver' }, [
        cur ? el('span', { class: 'wmc-updlogs__from', text: 'v' + cur }) : null,
        cur ? el('span', { class: 'wmc-updlogs__arrow', text: '→' }) : null,
        el('span', { class: 'wmc-updlogs__to', text: 'v' + (next || '?') }),
      ].filter(Boolean)),
    ]),
    (() => {
      const x = el('button', { class: 'wmc-updlogs__close', attrs: { type: 'button', 'aria-label': '关闭' } });
      x.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M18.3 5.71 12 12l6.3 6.29-1.41 1.42L10.59 13.4 4.3 19.71 2.89 18.3 9.18 12 2.89 5.71 4.3 4.29l6.29 6.3 6.3-6.3z"/></svg>';
      on(x, 'click', close);
      return x;
    })(),
  ]);

  /* ---------------- 更新日志 ---------------- */
  const notesBox = el('div', { class: 'wmc-updlogs__notes' });
  notesBox.append(renderNotes(opts.notes));

  const body = el('div', { class: 'wmc-updlogs__body' }, [
    el('div', { class: 'wmc-updlogs__label', text: '更新日志' }),
    notesBox,
    el('div', {
      class: 'wmc-updlogs__hint',
      text: autoQueued
        ? '更新包已下载完成，已排入队列 —— 关闭启动器时会自动安装，下次打开就是新版本。'
        : (packaged
          ? '更新包已下载完成。点「立即安装并重启」会启动安装程序，启动器随之退出。'
          : '更新包已下载完成。点「立即安装」会覆盖启动器文件，之后重新打开即可。'),
    }),
  ]);

  /* ---------------- 按钮 ---------------- */
  const btnNow = el('button', {
    class: 'wmc-updlogs__btn wmc-updlogs__btn--primary',
    attrs: { type: 'button' },
    text: packaged ? '立即安装并重启' : '立即安装',
  });
  on(btnNow, 'click', async () => {
    if (btnNow.disabled) return;
    btnNow.disabled = true;
    btnNow.textContent = '正在安装…';
    try { await opts.onInstallNow?.(); } catch { /* 忽略，调用方自己 toast */ }
    close();
  });

  const btnLater = el('button', {
    class: 'wmc-updlogs__btn',
    attrs: { type: 'button' },
    text: '退出时安装',
  });
  on(btnLater, 'click', async () => {
    if (btnLater.disabled) return;
    btnLater.disabled = true;
    try { await opts.onInstallLater?.(); } catch { /* 忽略 */ }
    close();
  });

  const btnClose = el('button', {
    class: 'wmc-updlogs__btn wmc-updlogs__btn--ghost',
    attrs: { type: 'button' },
    text: '稍后再说',
  });
  on(btnClose, 'click', close);

  /* 自动模式：只给一个「知道了」，安装已经在调用方排好队 */
  const actions = (() => {
    if (!autoQueued) return [btnClose, btnLater, btnNow];
    /* 注意：wmc-dom 的 el() 只处理 attrs，不认 onClick —— 必须用 on() 绑，
       否则按钮点了没有任何反应（踩过）。 */
    const okBtn = el('button', {
      class: 'wmc-updlogs__btn wmc-updlogs__btn--primary',
      attrs: { type: 'button' },
      text: '知道了',
    });
    on(okBtn, 'click', close);
    return [okBtn];
  })();

  const foot = el('div', { class: 'wmc-updlogs__foot' }, [
    el('div', { class: 'wmc-updlogs__actions' }, actions),
  ]);

  card.append(head, body, foot);

  const backdrop = el('div', { class: 'wmc-updlogs__backdrop' });
  on(backdrop, 'click', close);

  const wrap = el('div', { class: 'wmc-updlogs__wrap' }, [backdrop, card]);
  unmount = mountPortal(wrap);

  /* Esc 关闭 */
  document.addEventListener('keydown', onKey, true);

  return { close, element: card };
}
