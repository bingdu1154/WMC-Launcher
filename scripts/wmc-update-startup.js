/**
 * WMC 启动器 · 启动时检测更新
 * ===========================================================================
 * [第 181 轮] 用户要求：
 *   · 启动就检测有没有新版本
 *   · 「有新版本时显示提醒」→ 弹窗问用户要不要下载
 *   · 「有新版本时自动下载」→ 直接后台下载，下完再弹提示
 *
 * 这里只做「检测 + 分派」，下载进度和完成提示沿用已有的机制：
 *   下载中 → 右下角浮窗（wmc-download-float）
 *   下载完 → 更新日志弹窗（wmc-update-dialog，由 mountUpdateProgressWatcher 的 onDone 触发）
 * ===========================================================================
 */
import { el, on } from './wmc-dom.js';
import { mountPortal } from './wmc-portal.js';

const SEEN_KEY = 'wmc-last-prompted-update';

/** 提醒弹窗：发现新版本，要不要下载 */
function openAskDialog({ currentVersion, latestVersion, notes, onDownload, onLater }) {
  const wrap = el('div', { class: 'wmc-updlogs__wrap' });
  const backdrop = el('div', { class: 'wmc-updlogs__backdrop' });
  const body = el('div', { class: 'wmc-updlogs__notes' });
  const noteText = String(notes || '').trim();

  const close = () => {
    wrap.classList.remove('is-open');
    setTimeout(() => unmount?.(), 180);
  };

  /* 说明文字：只展示前 900 字，避免弹窗过长 */
  if (noteText) {
    const pre = el('div', { class: 'wmc-updlogs__p', text: noteText.slice(0, 900) });
    body.append(pre);
  } else {
    body.append(el('div', { class: 'wmc-updlogs__empty', text: '这个版本没有写更新说明。' }));
  }

  const btnLater = el('button', { class: 'wmc-updlogs__btn', attrs: { type: 'button' }, text: '稍后再说' });
  const btnNow = el('button', {
    class: 'wmc-updlogs__btn wmc-updlogs__btn--primary',
    attrs: { type: 'button' },
    text: '立即下载',
  });

  on(btnLater, 'click', () => { try { onLater?.(); } catch { /* 忽略 */ } close(); });
  on(btnNow, 'click', () => { try { onDownload?.(); } catch { /* 忽略 */ } close(); });
  on(backdrop, 'click', close);

  const panel = el('div', { class: 'wmc-updlogs' }, [
    el('div', { class: 'wmc-updlogs__head' }, [
      el('div', { class: 'wmc-updlogs__title', text: '发现新版本' }),
      el('div', {
        class: 'wmc-updlogs__ver',
        text: currentVersion && latestVersion ? `v${currentVersion} → v${latestVersion}` : `v${latestVersion}`,
      }),
    ]),
    el('div', { class: 'wmc-updlogs__body' }, [
      el('div', { class: 'wmc-updlogs__label', text: '更新日志' }),
      body,
    ]),
    el('div', { class: 'wmc-updlogs__hint', text: '关掉这个窗口不会影响使用，下次启动还会再提醒。' }),
    el('div', { class: 'wmc-updlogs__foot' }, [
      el('div', { class: 'wmc-updlogs__actions' }, [btnLater, btnNow]),
    ]),
  ]);

  wrap.append(backdrop, panel);
  const unmount = mountPortal(wrap);
  requestAnimationFrame(() => wrap.classList.add('is-open'));

  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  return { close };
}

/**
 * 启动时检查一次
 * @param {object} opts { bridge, delayMs }
 */
export function scheduleStartupUpdateCheck(opts = {}) {
  const bridge = opts.bridge;
  const rawNs = (typeof window !== 'undefined' && window.wmc) ? window.wmc : null;
  const update = (rawNs && rawNs.update) || bridge?.update || null;
  if (!update || typeof update.check !== 'function') return;

  const delay = Number(opts.delayMs) || 4000;

  setTimeout(async () => {
    try {
      const src = await (update.getSource ? update.getSource() : Promise.resolve({}));
      const mode = String(src?.mode || 'auto');
      if (mode === 'off') return;

      const info = await update.check();
      if (!info || !info.hasUpdate) return;

      const latest = String(info.latestVersion || '');
      const current = String(info.currentVersion || '');

      /* 自动下载：直接后台下载，右下角浮窗会显示进度；
         下载完成后由 update watch 的 onDone 弹出更新日志 */
      if (mode === 'auto') {
        try { await update.download(); } catch { /* 失败静默，浮窗会显示错误 */ }
        return;
      }

      /* 提醒模式：同一个版本只弹一次，用户选了「稍后」就不再烦他 */
      let seen = '';
      try { seen = localStorage.getItem(SEEN_KEY) || ''; } catch { /* 忽略 */ }
      if (seen === latest) return;

      openAskDialog({
        currentVersion: current,
        latestVersion: latest,
        notes: info.notes,
        onDownload: async () => {
          try { localStorage.setItem(SEEN_KEY, latest); } catch { /* 忽略 */ }
          try { await update.download(); } catch { /* 忽略 */ }
        },
        onLater: () => {
          try { localStorage.setItem(SEEN_KEY, latest); } catch { /* 忽略 */ }
        },
      });
    } catch {
      /* 启动检测失败不打扰用户：网络不通、仓库没 Release 都会走到这 */
    }
  }, delay);
}
