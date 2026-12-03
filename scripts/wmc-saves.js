/**
 * WMC 启动器 · 存档管理页
 * ---------------------------------------------------------------------------
 * 展示所有世界的真实信息（名字 / 版本 / 游戏模式 / 硬核 / 体积 / 最后游玩），
 * 这些字段来自主进程解析 level.dat 的 NBT —— 不是靠目录名猜的。
 *
 * 支持：
 *   · 备份为 zip（落到 backups/saves）
 *   · 从 zip 导入（自动处理"多包了一层目录"的情况）
 *   · 删除（移到 backups/deleted，不直接 rm —— 误删世界最痛）
 *   · 打开世界目录
 */
import { el, on } from './wmc-dom.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';

function formatBytes(bytes) {
  const v = Number(bytes) || 0;
  if (v >= 1073741824) return `${(v / 1073741824).toFixed(2)} GB`;
  if (v >= 1048576) return `${(v / 1048576).toFixed(1)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${v} B`;
}

/** 距现在多久：刚刚 / 5 分钟前 / 3 小时前 / 2 天前 / 具体日期 */
function formatAgo(ms) {
  const v = Number(ms) || 0;
  if (v < 60 * 1000) return '刚刚';
  if (v < 3600 * 1000) return `${Math.floor(v / 60000)} 分钟前`;
  if (v < 86400 * 1000) return `${Math.floor(v / 3600000)} 小时前`;
  if (v < 30 * 86400 * 1000) return `${Math.floor(v / 86400000)} 天前`;
  if (v < 365 * 86400 * 1000) return `${Math.floor(v / (30 * 86400000))} 个月前`;
  return `${Math.floor(v / (365 * 86400000))} 年前`;
}

function formatTime(ms) {
  const v = Number(ms) || 0;
  if (!v) return '未知';
  const d = new Date(v);
  const now = Date.now();
  const diff = now - v;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 86400 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  return d.toLocaleDateString('zh-CN');
}

export function mountSaves(host, options = {}) {
  const { bridge } = options;

  const state = {
    items: [],
    total: 0,
    totalBytes: 0,
    savesDir: '',
    exists: false,
    loading: true,
    error: '',
    busyId: '',
    backups: [],
  };

  const cleanups = [];

  /* ---------------------------------------------------------------- 结构 */
  const titleEl = el('div', { class: 'wmc-sv__title', text: '存档管理' });
  const subtitleEl = el('div', { class: 'wmc-sv__subtitle', text: '读取 level.dat 的真实世界信息' });

  const refreshBtn = el('button', { class: 'wmc-sv__btn', attrs: { type: 'button' } }, ['刷新']);
  const revealBtn = el('button', { class: 'wmc-sv__btn', attrs: { type: 'button' } }, ['打开 saves 目录']);

  const summary = el('div', { class: 'wmc-sv__summary' });
  const list = el('div', { class: 'wmc-sv__list' });
  const statusBox = el('div', { class: 'wmc-sv__status' });

  const root = el('div', { class: 'wmc-sv' }, [
    el('div', { class: 'wmc-sv__header' }, [
      el('div', {}, [titleEl, subtitleEl]),
      el('div', { class: 'wmc-sv__actions' }, [refreshBtn, revealBtn]),
    ]),
    summary,
    list,
    statusBox,
  ]);

  host.replaceChildren(root);

  /* ---------------------------------------------------------------- 渲染 */
  function renderSummary() {
    if (!state.exists) {
      summary.replaceChildren(
        el('span', { class: 'wmc-sv__chip wmc-sv__chip--warn', text: '还没有 saves 目录（进一次游戏就会生成）' }),
      );
      return;
    }
    /* ⚠ replaceChildren 会把 null 当成字符串 "null" 插进去（实测界面上真的出现了 null），
       所以必须先 filter 掉空值。 */
    const chips = [
      el('span', { class: 'wmc-sv__chip', text: `${state.total} 个世界` }),
      el('span', { class: 'wmc-sv__chip', text: `共 ${formatBytes(state.totalBytes)}` }),
    ];
    if (state.backups.length) {
      chips.push(el('span', { class: 'wmc-sv__chip', text: `${state.backups.length} 个备份` }));
    }
    const versions = [...new Set(state.items.map((i) => i.instanceLabel).filter(Boolean))];
    if (versions.length > 1) {
      chips.push(el('span', { class: 'wmc-sv__chip', text: `来自 ${versions.length} 个版本` }));
    }
    summary.replaceChildren(...chips);
  }

  /* ★ 第 109 轮：删除待确认状态。
     必须声明在 renderList 之前 —— renderList 里要读它决定按钮文字。
     旧代码声明在文件末尾，renderList 首次渲染时抛 ReferenceError，
     整个列表渲染与事件绑定全部失效 → 用户点「删除」毫无反应。 */
  const pendingDelete = new Map();   // id → 定时器

  function disarmDelete(id) {
    const timer = pendingDelete.get(id);
    if (timer) clearTimeout(timer);
    pendingDelete.delete(id);
  }

  function renderList() {
    if (state.loading) {
      statusBox.className = 'wmc-sv__status is-open';
      statusBox.textContent = '正在读取存档…';
      list.replaceChildren();
      return;
    }
    if (state.error) {
      statusBox.className = 'wmc-sv__status is-open is-error';
      statusBox.textContent = state.error;
      list.replaceChildren();
      return;
    }
    statusBox.className = 'wmc-sv__status';
    statusBox.textContent = '';

    if (!state.items.length) {
      list.replaceChildren(el('div', { class: 'wmc-sv__empty' }, [
        el('div', { class: 'wmc-sv__emptyTitle', text: '还没有任何世界' }),
        el('div', { class: 'wmc-sv__emptyText', text: '进游戏创建一个世界，或者点右上角「导入存档 zip」' }),
      ]));
      return;
    }

    list.replaceChildren(...state.items.map((item) => {
      const busy = state.busyId === item.id;

      const iconBox = el('div', { class: 'wmc-sv__icon' });
      if (item.hasIcon) {
        /* icon.png 在存档目录里，用 file:// 路径直接显示 */
        const src = `file:///${String(item.dir).replace(/\\/g, '/')}/icon.png`;
        const img = el('img', { attrs: { src, alt: '' } });
        img.addEventListener('error', () => { iconBox.textContent = (item.displayName || '?').charAt(0); });
        iconBox.append(img);
      } else {
        iconBox.textContent = (item.displayName || '?').charAt(0);
      }

      const badges = el('div', { class: 'wmc-sv__badges' });
      if (item.version) badges.append(el('span', { class: 'wmc-sv__badge', text: item.version }));
      if (item.gameMode) badges.append(el('span', { class: 'wmc-sv__badge', text: item.gameMode }));
      if (item.hardcore) badges.append(el('span', { class: 'wmc-sv__badge wmc-sv__badge--danger', text: '极限' }));
      if (item.cheats) badges.append(el('span', { class: 'wmc-sv__badge', text: '作弊' }));
      if (!item.complete) badges.append(el('span', { class: 'wmc-sv__badge wmc-sv__badge--warn', text: '不完整' }));

      const actions = el('div', { class: 'wmc-sv__rowActions' });

      /* ★ 第 105 轮：一键启动对应版本并直接进入这个存档 */
      const playBtn = el('button', { class: 'wmc-sv__mini wmc-sv__mini--primary', attrs: { type: 'button' } }, ['启动并进入']);
      playBtn.disabled = busy || !item.instanceId;
      if (!item.instanceId) playBtn.title = '这个存档不在任何版本目录下，无法自动定位版本';
      playBtn.addEventListener('click', () => doLaunch(item, playBtn));

      const backupBtn = el('button', { class: 'wmc-sv__mini', attrs: { type: 'button' } }, [busy ? '处理中…' : '备份']);
      backupBtn.disabled = busy;
      backupBtn.addEventListener('click', () => doBackup(item));

      const revealBtn2 = el('button', { class: 'wmc-sv__mini', attrs: { type: 'button' } }, ['打开目录']);
      revealBtn2.addEventListener('click', () => doReveal(item));

      const armed = pendingDelete.has(item.id);
      const delBtn = el('button', {
        class: `wmc-sv__mini wmc-sv__mini--danger${armed ? ' is-armed' : ''}`,
        attrs: { type: 'button' },
      }, [armed ? '确认删除?' : '删除']);
      delBtn.disabled = busy;
      delBtn.addEventListener('click', () => doDelete(item, delBtn));

      actions.append(playBtn, backupBtn, revealBtn2, delBtn);

      return el('div', { class: 'wmc-sv__row' }, [
        iconBox,
        el('div', { class: 'wmc-sv__rowBody' }, [
          el('div', { class: 'wmc-sv__rowHead' }, [
            el('span', { class: 'wmc-sv__rowTitle', text: item.displayName }),
            item.instanceLabel
              ? el('span', { class: 'wmc-sv__instanceTag', text: item.instanceLabel })
              : null,
          ].filter(Boolean)),
          el('div', { class: 'wmc-sv__rowMeta' }, [
            el('span', { text: item.dirName !== item.displayName ? item.dirName : '' }),
            el('span', { text: `最后游玩 ${formatAgo(item.agoMs || (Date.now() - (item.lastPlayedMs || 0)))}` }),
            el('span', { text: formatBytes(item.sizeBytes) }),
          ].filter((x) => x.textContent)),
          badges,
        ]),
        actions,
      ]);
    }));
  }

  /* ---------------------------------------------------------------- 数据 */
  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 109 轮：load 加请求序号，防止「旧请求覆盖新结果」
     -----------------------------------------------------------------------
     病情（用户反馈「存档管理的刷新是假刷新」）：
       实测：调 saves.remove 删掉世界后，DOM 里还显示它；
       但紧接着直接调 saves.list 返回的是正确结果。
       说明不是后端缓存，而是前端**两次 load 竞态**：
       删除成功后 doDelete 调了 load()，用户点「刷新」又调一次，
       先发出的请求后返回 → 用旧数据覆盖了新数据。

     修法：每次 load 递增序号，只有「最新那次」的结果才允许写 state。
     ═══════════════════════════════════════════════════════════════════════ */
  let loadSeq = 0;

  async function load() {
    const seq = (loadSeq += 1);
    state.loading = true;
    state.error = '';
    renderList();
    try {
      const [res, backups] = await Promise.all([
        bridge.savesList({}),
        bridge.savesBackups().catch(() => ({ items: [] })),
      ]);
      if (seq !== loadSeq) return;      // 旧请求，丢弃
      state.items = res?.items || [];
      state.total = Number(res?.total || 0);
      state.totalBytes = Number(res?.totalBytes || 0);
      state.savesDir = res?.savesDir || '';
      state.exists = !!res?.exists;
      state.backups = backups?.items || [];
      subtitleEl.textContent = state.savesDir || '读取 level.dat 的真实世界信息';
    } catch (error) {
      if (seq !== loadSeq) return;
      state.error = String(error?.message || error);
      state.items = [];
    } finally {
      if (seq === loadSeq) {
        state.loading = false;
        renderSummary();
        renderList();
      }
    }
  }

  async function doLaunch(item, button) {
    if (state.busyId) return;
    state.busyId = item.id;
    renderList();
    const old = button.textContent;
    button.textContent = '启动中…';
    try {
      const r = await bridge.savesLaunch({ id: item.id, instanceId: item.instanceId });
      if (r?.started) {
        toastOk('已启动', `${item.instanceLabel} · 直接进入「${item.displayName}」`);
      } else {
        toastErr('启动失败', r?.reason || '未知原因');
      }
    } catch (error) {
      toastErr('启动失败', String(error?.message || error));
    } finally {
      state.busyId = '';
      button.textContent = old;
      renderList();
    }
  }

  async function doBackup(item) {
    if (state.busyId) return;
    state.busyId = item.id;
    renderList();
    try {
      const r = await bridge.savesBackup(item.id);
      toastOk('备份完成', `${formatBytes(r.sizeBytes)} → backups/saves`);
      await load();
    } catch (error) {
      toastErr('备份失败', String(error?.message || error));
    } finally {
      state.busyId = '';
      renderList();
    }
  }

  async function doReveal(item) {
    try {
      const r = await bridge.savesReveal(item.id);
      if (!r?.ok) toastErr('打开失败', r?.error || '系统拒绝了打开请求');
    } catch (error) {
      toastErr('打开失败', String(error?.message || error));
    }
  }

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 109 轮根因修复：存档「删除」点两次没反应
     -----------------------------------------------------------------------
     病情（用户反馈：存档管理的刷新是假刷新，删了的版本还在）：
       点「删除」→ 按钮变成「确认删除?」→ 再点一次 → 什么都没发生。

     根因：旧代码把「已武装」状态存在 DOM 按钮上（button.dataset.armed），
       但第一次点击后立刻 renderList()，它会 list.replaceChildren(...)
       **重建所有按钮** —— 旧节点被丢弃，第二次点击拿到全新按钮，
       dataset.armed 不存在 → 又进入「武装」分支 → 永远删不掉。
     ═══════════════════════════════════════════════════════════════════════ */

  async function doDelete(item, button) {
    if (state.busyId) return;

    /* 第一步：标记待确认（状态存在 state，不存 DOM） */
    if (!pendingDelete.has(item.id)) {
      pendingDelete.set(item.id, setTimeout(() => {
        pendingDelete.delete(item.id);
        renderList();
      }, 5000));
      if (button) { button.textContent = '确认删除?'; button.classList.add('is-armed'); }
      return;
    }

    /* 第二步：真删 */
    disarmDelete(item.id);
    state.busyId = item.id;
    try {
      const r = await bridge.savesRemove(item.id);
      const movedTo = String(r?.movedTo || '').split(/[\\/]/).pop() || '';
      toastOk('已移到回收目录', movedTo ? `backups/deleted/${movedTo}` : '可在 backups/deleted 找回');
      await load();
    } catch (error) {
      toastErr('删除失败', String(error?.message || error));
    } finally {
      state.busyId = '';
      renderList();
    }
  }



  /* ---------------------------------------------------------------- 交互 */
  cleanups.push(on(refreshBtn, 'click', () => load()));
  cleanups.push(on(revealBtn, 'click', async () => {
    try {
      const r = await bridge.savesReveal();
      if (!r?.ok) toastErr('打开失败', r?.error || '系统拒绝了打开请求');
    } catch (error) {
      toastErr('打开失败', String(error?.message || error));
    }
  }));

  load();

  return {
    destroy() { cleanups.forEach((fn) => fn()); cleanups.length = 0; },
    reload: load,
  };
}
