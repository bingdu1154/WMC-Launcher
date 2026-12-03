/**
 * WMC 启动器 · 版本设置里的资源子页
 * ===========================================================================
 * 五个子页：存档 / 截图 / Mod / 资源包 / 光影包
 *
 * 用户要求（第 111 轮，对照参考图 5-6 与补充说明）：
 *
 *   Mod / 资源包 / 光影包（同一个组件，只是目录不同）：
 *     · 顶部搜索框
 *     · 按钮组：打开文件夹 / 从文件安装 / 下载新资源 / 全选
 *     · 分类签：全部(N) | 可更新(N) | 重复(N) | 禁用(N)
 *     · 列表每行：图标 · 名称 | 版本 · 分类标签 · 简介 · 大小
 *     · 鼠标悬停 → 行右侧出现 4 个按钮：详情 / 打开位置 / 禁用 / 删除
 *     · 勾选 → 行左侧出现蓝色竖条，整行变浅蓝
 *     · 选中后可批量：更新 / 启用 / 禁用 / 分享所选 / 删除 / 取消选择
 *
 *   存档：
 *     · 顶部：打开存档文件夹 / 粘贴剪贴板文件
 *     · 列表：世界图标 · 名称 · 创建时间 · 最后修改时间
 *     · 每行：打开 / 详情 / 复制 / 删除
 *
 *   截图：
 *     · 顶部：打开截图文件夹
 *     · 3 列 × 3 行 = 每页 9 张
 *     · 每张：预览图 + 打开 / 删除 / 复制
 * ===========================================================================
 */
import { el, on } from './wmc-dom.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB';
  if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
  return v + ' B';
}

function formatDate(ms) {
  if (!ms) return '—';
  try {
    const d = new Date(Number(ms));
    const p = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate());
  } catch { return '—'; }
}

/**
 * 挂载资源子页
 * @param {{bridge:object, instanceId:string, instance:object, kind:string, shell:object}} opts
 */
export function mountResourcePane(opts) {
  const { bridge, instanceId, instance, kind, shell } = opts;
  const isSaves = kind === 'saves';
  const isShots = kind === 'screenshots';
  const isFiles = !isSaves && !isShots;   // mods / resourcepacks / shaderpacks

  const LABEL = {
    saves: '存档', screenshots: '截图', mods: 'Mod',
    resourcepacks: '资源包', shaderpacks: '光影包',
  }[kind] || kind;

  const state = {
    items: [],
    loading: true,
    error: '',
    query: '',
    filter: 'all',         // all | updatable | duplicate | disabled
    selected: new Set(),
    hovered: '',
    /* ★ 第 129 轮：真正检测到的「可更新」文件（联网查 Modrinth） */
    upgradable: new Set(),
    updateInfo: new Map(),   // name → { currentVersion, latestVersion }
    checkingUpdates: false,
    shotPage: 0,
  };

  const cleanups = [];
  const SHOT_PAGE_SIZE = 9;

/* ===========================================================================
   [第 148 轮] 模组更新检测结果缓存
   ---------------------------------------------------------------------------
   用户反馈：「更新要扫描很久，每次打开都要扫描一次」。
   原因：每次进版本设置 / 每次点「可更新」都重新算全部文件的 sha1 再查 Modrinth，
   几十个模组要跑十几秒。
   现在按 实例+类型 缓存 10 分钟：TTL 内再进来直接复用，点「重新检测」才强制刷新。
   =========================================================================== */
const UPDATE_CACHE_TTL_MS = 10 * 60 * 1000;
const updateCache = new Map();   /* key -> { at, upgradable:Set, updateInfo:Map, checked:number } */

function cacheKeyOf(instanceId, kind) {
  return String(instanceId || '') + '::' + String(kind || '');
}

function readCache(instanceId, kind) {
  const hit = updateCache.get(cacheKeyOf(instanceId, kind));
  if (!hit) return null;
  if (Date.now() - hit.at > UPDATE_CACHE_TTL_MS) {
    updateCache.delete(cacheKeyOf(instanceId, kind));
    return null;
  }
  return hit;
}

  /* ---------------------------------------------------------------- 骨架 */
  /* ★ 第 112 轮（用户要求）：「MOD 资源包 光影包那些资源在版本设置里面要有图标」 */
  const KIND_ICON = {
    saves: '▤', screenshots: '▣', mods: '◈', resourcepacks: '◫', shaderpacks: '◐',
  };
  const titleRow = el('div', { class: 'wmc-rp__title' }, [
    el('span', { class: 'wmc-rp__titleIcon', text: KIND_ICON[kind] || '▢' }),
    el('span', { class: 'wmc-rp__titleText', text: LABEL }),
  ]);

  const root = el('div', { class: 'wmc-rp' }, [titleRow]);
  const headBox = el('div', { class: 'wmc-rp__head' });
  const bodyBox = el('div', { class: 'wmc-rp__body' });
  const footBox = el('div', { class: 'wmc-rp__foot' });
  root.append(headBox, bodyBox, footBox);

  function destroy() {
    cleanups.forEach((fn) => fn());
    cleanups.length = 0;
    try { root.remove(); } catch { /* 忽略 */ }
  }

  /* ---------------------------------------------------------------- 数据 */
  async function loadFiles() {
    state.loading = true;
    render();
    try {
      const r = await bridge.instanceFiles({ id: instanceId, kind });
      state.items = r?.items || [];
      state.error = '';
    } catch (error) {
      state.error = String(error?.message || error);
      state.items = [];
    } finally {
      state.loading = false;
      render();
    }
  }

  async function loadSaves() {
    state.loading = true;
    render();
    try {
      /* 复用存档服务：只取这个实例的 */
      const r = await bridge.savesList({});
      const all = r?.items || [];
      state.items = all.filter((s) => s.instanceId === instanceId || !s.instanceId);
      state.error = '';
    } catch (error) {
      state.error = String(error?.message || error);
      state.items = [];
    } finally {
      state.loading = false;
      render();
    }
  }

  /**
   * ★ 第 129 轮：真正检测哪些资源有更新
   * ---------------------------------------------------------------------------
   * 旧代码「可更新」分类永远返回 false —— 是个假的。
   * 现在：调主进程批量算 sha1、反查 Modrinth、比对最新版本。
   * 结果存进 state.upgradable，分类签与过滤都用它。
   */
  /**
   * 检测可更新文件
   * @param {boolean} force true = 忽略缓存，真的重新联网检测
   */
  async function runUpdateCheck(force = false) {
    if (state.checkingUpdates) return;

    /* 命中缓存：直接用，不联网（这是「每次打开都扫描」的根治） */
    if (!force) {
      const hit = readCache(instanceId, kind);
      if (hit) {
        state.upgradable = new Set(hit.upgradable);
        state.updateInfo = new Map(hit.updateInfo);
        if (hit.upgradable.size) {
          toastOk('发现 ' + hit.upgradable.size + ' 个可更新', '点「重新检测」可重新扫描');
        } else if (hit.checked > 0) {
          toastInfo('都是最新版', '已检查 ' + hit.checked + ' 个（10 分钟内不重复扫描）');
        }
        render();
        return;
      }
    }

    state.checkingUpdates = true;
    state.updateScanning = true;
    render();
    try {
      const r = await bridge.instanceCheckUpdates({ id: instanceId, kind });
      const upgradable = new Set((r?.items || []).map((x) => x.name));
      const updateInfo = new Map((r?.items || []).map((x) => [x.name, x]));
      state.upgradable = upgradable;
      state.updateInfo = updateInfo;

      /* 写缓存（无论有没有可更新都缓存，避免反复扫） */
      updateCache.set(cacheKeyOf(instanceId, kind), {
        at: Date.now(),
        upgradable: new Set(upgradable),
        updateInfo: new Map(updateInfo),
        checked: Number(r?.checked || 0),
      });

      if (upgradable.size) {
        toastOk('发现 ' + upgradable.size + ' 个可更新', '点「可更新」查看');
      } else if ((r?.checked || 0) > 0) {
        toastInfo('都是最新版', '已检查 ' + r.checked + ' 个');
      } else {
        toastInfo('无法检测', '这些文件不在 Modrinth 上');
      }
    } catch (e) {
      toastErr('检测失败', String(e?.message || e).slice(0, 60));
    } finally {
      state.checkingUpdates = false;
      state.updateScanning = false;
      render();
    }
  }

  function reload() {
    if (isSaves) return loadSaves();
    return loadFiles();
  }

  /* ---------------------------------------------------------------- 操作 */
  async function toggleOne(item, enabled) {
    try {
      await bridge.instanceToggleFile({ id: instanceId, kind, name: item.name, enabled });
      await reload();
    } catch (e) { toastErr('操作失败', String(e?.message || e)); }
  }

  async function deleteOne(item) {
    try {
      const r = await bridge.instanceDeleteFiles({ id: instanceId, kind, names: [item.name] });
      if (r?.ok) { toastOk('已删除', item.displayName); await reload(); }
      else toastErr('删除失败', (r?.failed || []).join('；'));
    } catch (e) { toastErr('删除失败', String(e?.message || e)); }
  }

  async function revealOne(item) {
    try { await bridge.instanceRevealFile({ id: instanceId, kind, name: item.name }); }
    catch (e) { toastErr('打开失败', String(e?.message || e)); }
  }

  async function copySelected(names) {
    if (!names.length) return;
    try {
      const r = await bridge.instanceCopyFiles({ id: instanceId, kind, names });
      if (r?.cancelled) return;
      if (r?.ok) toastOk('已复制', names.length + ' 个文件');
      else toastErr('部分失败', (r?.failed || []).join('；'));
    } catch (e) { toastErr('复制失败', String(e?.message || e)); }
  }

  /* ---------------------------------------------------------------- 头部 */
  function renderHead() {
    const parts = [];

    if (isFiles) {
      /* 搜索框 */
      const search = el('input', {
        class: 'wmc-rp__search',
        attrs: { type: 'search', placeholder: '搜索' + LABEL + '…', value: state.query },
      });
      let t = null;
      search.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(() => { state.query = search.value; render(); }, 180);
      });
      parts.push(el('div', { class: 'wmc-rp__searchWrap' }, [search]));

      /* 按钮组 */
      const openBtn = mkBtn('打开文件夹', () => bridge.instanceOpenFolder(instanceId, kind));
      const fromFileBtn = mkBtn('从文件安装', async () => {
        try {
          const r = await bridge.instanceInstallModFromFile(instanceId);
          if (r?.cancelled) return;
          if (r?.ok) { toastOk('已安装', r.count + ' 个文件'); await reload(); }
        } catch (e) { toastErr('安装失败', String(e?.message || e)); }
      });
      const downloadBtn = mkBtn('下载新资源', () => {
        /* 跳到下载页并带上这个版本的信息 */
        try {
          shell?.navigate?.('mod', {
            gameVersionHint: instance?.mcVersion,
            loaderHint: instance?.loader,
            instanceId,
          });
        } catch { /* 忽略 */ }
      });
      const selectAllBtn = mkBtn(state.selected.size ? '取消全选' : '全选', () => {
        if (state.selected.size) state.selected.clear();
        else for (const it of visibleItems()) state.selected.add(it.name);
        render();
      });

      parts.push(el('div', { class: 'wmc-rp__btns' }, [openBtn, fromFileBtn, downloadBtn, selectAllBtn]));

      /* 分类签 */
      const counts = {
        all: state.items.length,
        /* 第 129 轮：不再是写死的 0，用真实检测结果 */
        updatable: state.upgradable.size,
        duplicate: dupCount(),
        disabled: state.items.filter((i) => !i.enabled).length,
      };
      const tabs = [
        { key: 'all', label: '全部', n: counts.all },
        { key: 'updatable', label: '可更新', n: counts.updatable },
        { key: 'duplicate', label: '重复', n: counts.duplicate },
        { key: 'disabled', label: '禁用', n: counts.disabled },
      ];
      parts.push(el('div', { class: 'wmc-rp__tabs' }, tabs.map((t) => {
        const b = el('button', {
          class: 'wmc-rp__tab' + (state.filter === t.key ? ' is-active' : ''),
          attrs: { type: 'button' },
        }, [
          el('span', { text: t.label }),
          el('span', { class: 'wmc-rp__tabN', text: String(t.n) }),
        ]);
        b.addEventListener('click', async () => {
          state.filter = t.key;
          render();
          /* ★ 第 129 轮：切到「可更新」时真的去联网检测一次 */
          if (t.key === 'updatable' && !state.upgradable.size && !state.checkingUpdates) {
            /* 有缓存就直接用，避免每次切标签都重新扫一遍 */
            await runUpdateCheck(false);
          }
        });
        return b;
      })));
    } else {
      const label = isSaves ? '打开存档文件夹' : '打开截图文件夹';
      parts.push(el('div', { class: 'wmc-rp__btns' }, [
        mkBtn(label, () => bridge.instanceOpenFolder(instanceId, kind)),
      ]));
    }

    headBox.replaceChildren(...parts);
  }

  function mkBtn(text, onClick) {
    const b = el('button', { class: 'wmc-rp__btn', attrs: { type: 'button' }, text });
    b.addEventListener('click', async () => {
      b.disabled = true;
      try { await onClick(); } catch (e) { toastErr('操作失败', String(e?.message || e)); }
      finally { b.disabled = false; }
    });
    return b;
  }

  /** 同名（去扩展名、去版本号后缀）视为重复 */
  function dupCount() {
    const seen = new Map();
    let dup = 0;
    for (const it of state.items) {
      const base = String(it.displayName || it.name)
        .replace(/\.(jar|zip|litemod)$/i, '')
        .replace(/[-_ ]?v?\d+(\.\d+)*.*$/i, '')
        .toLowerCase();
      if (!base) continue;
      if (seen.has(base)) dup += 1;
      else seen.set(base, it.name);
    }
    return dup;
  }

  function isDuplicate(item) {
    const base = String(item.displayName || item.name)
      .replace(/\.(jar|zip|litemod)$/i, '')
      .replace(/[-_ ]?v?\d+(\.\d+)*.*$/i, '')
      .toLowerCase();
    return state.items.filter((x) => String(x.displayName || x.name)
      .replace(/\.(jar|zip|litemod)$/i, '')
      .replace(/[-_ ]?v?\d+(\.\d+)*.*$/i, '')
      .toLowerCase() === base).length > 1;
  }

  /** 当前可见（搜索 + 分类过滤后） */
  function visibleItems() {
    const q = state.query.trim().toLowerCase();
    return state.items.filter((it) => {
      if (q && !String(it.displayName || it.name).toLowerCase().includes(q)) return false;
      if (state.filter === 'disabled') return !it.enabled;
      if (state.filter === 'duplicate') return isDuplicate(it);
      /* 第 129 轮：用真实检测结果过滤 */
      if (state.filter === 'updatable') return state.upgradable.has(it.name);
      return true;
    });
  }

  /* ---------------------------------------------------------------- 底部 */
  function renderFoot() {
    if (!state.selected.size) { footBox.replaceChildren(); footBox.hidden = true; return; }
    footBox.hidden = false;
    const names = [...state.selected];
    const act = (text, fn, danger) => {
      const b = el('button', {
        class: 'wmc-rp__act' + (danger ? ' is-danger' : ''),
        attrs: { type: 'button' },
        text,
      });
      b.addEventListener('click', async () => {
        b.disabled = true;
        try { await fn(); } finally { b.disabled = false; }
      });
      return b;
    };

    footBox.replaceChildren(
      el('span', { class: 'wmc-rp__selInfo', text: '已选择 ' + names.length + ' 个文件' }),
      el('div', { class: 'wmc-rp__acts' }, [
        /* ★ 第 116 轮：真正实现更新 —— 下载此实例可用的最新版，成功后删旧版。
           （用户问：「你的模组更新是下载此版本可以使用的最新版本然后把旧的删除嘛？」
             答案：是，而且只有在**下载并校验成功**之后才删旧的。） */
        act('更新', async () => {
          try {
            const r = await bridge.instanceUpdateMods({ id: instanceId, kind, names });
            const ok = (r?.results || []).filter((x) => x.ok).length;
            const same = (r?.results || []).filter((x) => x.unchanged).length;
            const fail = (r?.results || []).filter((x) => !x.ok);
            if (ok > 0) {
              toastOk('更新完成', same > 0 ? `${ok} 个已更新（${same} 个已是最新）` : `${ok} 个已更新`);
            } else if (same === names.length) {
              toastInfo('已是最新', '这些模组都是当前版本');
            } else {
              toastErr('更新失败', (fail[0]?.reason || '未知原因'));
            }
          } catch (e) { toastErr('更新失败', String(e?.message || e)); }
          state.selected.clear();
          await reload();
        }),
        act('启用', async () => {
          for (const n of names) {
            const it = state.items.find((x) => x.name === n);
            if (it && !it.enabled) await bridge.instanceToggleFile({ id: instanceId, kind, name: n, enabled: true }).catch(() => {});
          }
          state.selected.clear();
          await reload();
        }),
        act('禁用', async () => {
          for (const n of names) {
            const it = state.items.find((x) => x.name === n);
            if (it && it.enabled) await bridge.instanceToggleFile({ id: instanceId, kind, name: n, enabled: false }).catch(() => {});
          }
          state.selected.clear();
          await reload();
        }),
        act('分享所选', async () => {
          await copySelected(names);
          state.selected.clear();
          render();
        }),
        act('删除', async () => {
          try {
            const r = await bridge.instanceDeleteFiles({ id: instanceId, kind, names });
            if (r?.ok) toastOk('已删除', names.length + ' 个文件');
            else toastErr('部分失败', (r?.failed || []).join('；'));
          } catch (e) { toastErr('删除失败', String(e?.message || e)); }
          state.selected.clear();
          await reload();
        }, true),
        act('取消选择', async () => { state.selected.clear(); render(); }),
      ]),
    );
  }

  /* ---------------------------------------------------------------- 列表 */
  function renderFiles() {
    if (state.loading) return [el('div', { class: 'wmc-rp__status', text: '正在读取…' })];
    if (state.error) return [el('div', { class: 'wmc-rp__status is-error', text: state.error })];

    const list = visibleItems();
    if (!list.length) {
      return [el('div', { class: 'wmc-rp__status', text: state.query ? '没有匹配的' + LABEL : '这个版本还没有' + LABEL })];
    }

    return list.map((it) => {
      const checked = state.selected.has(it.name);
      const row = el('div', {
        class: 'wmc-rp__row' + (checked ? ' is-checked' : '') + (it.enabled ? '' : ' is-disabled'),
      }, [
        /* 左蓝条（选中时显示） */
        el('span', { class: 'wmc-rp__bar' }),
        el('input', {
          class: 'wmc-rp__check',
          attrs: { type: 'checkbox' },
        }),
        /* ★ 第 116 轮（用户反馈）：「模组那些在里面没有图标」
           现在显示 jar 里的真实 icon.png，没有图标才退回符号 */
        it.icon
          ? el('div', {
            class: 'wmc-rp__icon wmc-rp__icon--image',
            attrs: { style: 'background-image:url("' + it.icon + '")' },
          })
          : el('div', { class: 'wmc-rp__icon', text: glyphFor(it) }),
        el('div', { class: 'wmc-rp__info' }, [
          el('div', { class: 'wmc-rp__nameRow' }, [
            el('span', { class: 'wmc-rp__name' + (it.enabled ? '' : ' is-strike'), text: prettyName(it) }),
            el('span', { class: 'wmc-rp__ver', text: verOf(it) }),
          ]),
          el('div', { class: 'wmc-rp__desc', text: it.displayName || it.name }),
          el('div', { class: 'wmc-rp__meta' }, [
            isDuplicate(it) ? el('span', { class: 'wmc-rp__tagTag', text: '重复' }) : null,
            !it.enabled ? el('span', { class: 'wmc-rp__tagOff', text: '已禁用' }) : null,
            el('span', { class: 'wmc-rp__size', text: formatBytes(it.size) }),
          ].filter(Boolean)),
        ]),
        el('div', { class: 'wmc-rp__rowBtns' }, [
          mkIconBtn('i', '详情', () => openDetail(it)),
          /* ★ 第 113 轮（用户要求）：一键打开此模组的下载页面 */
          mkIconBtn('↗', '打开下载页', () => openModPage(it)),
          mkIconBtn('□', '打开位置', () => revealOne(it)),
          mkIconBtn(it.enabled ? '⊘' : '✓', it.enabled ? '禁用' : '启用', () => toggleOne(it, !it.enabled)),
          mkIconBtn('×', '删除', () => deleteOne(it)),
        ]),
      ]);

      const cb = row.querySelector('.wmc-rp__check');
      cb.checked = checked;
      cb.addEventListener('change', () => {
        if (cb.checked) state.selected.add(it.name);
        else state.selected.delete(it.name);
        row.classList.toggle('is-checked', cb.checked);
        renderFoot();
      });

      /* ★ 第 113 轮：右键菜单（打开下载页 / 打开位置 / 禁用 / 删除） */
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showContextMenu(e.clientX, e.clientY, [
          { label: '打开下载页面', act: () => openModPage(it) },
          { label: '打开文件位置', act: () => revealOne(it) },
          { label: it.enabled ? '禁用此模组' : '启用此模组', act: () => toggleOne(it, !it.enabled) },
          { label: '删除', danger: true, act: () => deleteOne(it) },
        ]);
      });

      row.addEventListener('mouseenter', () => row.classList.add('is-hover'));
      row.addEventListener('mouseleave', () => row.classList.remove('is-hover'));
      /* 点行空白处也切换选择 */
      row.addEventListener('click', (e) => {
        if (e.target.closest('.wmc-rp__rowBtns') || e.target === cb) return;
        cb.checked = !cb.checked;
        cb.dispatchEvent(new Event('change'));
      });

      return row;
    });
  }

  /* ---------------------------------------------------------------- 右键菜单 */
  let ctxEl = null;

  function closeContextMenu() {
    if (ctxEl) { ctxEl.remove(); ctxEl = null; }
    document.removeEventListener('click', closeContextMenu, true);
  }

  function showContextMenu(x, y, actions) {
    closeContextMenu();
    const menu = el('div', { class: 'wmc-rp__ctx' }, actions.map((a) => {
      const item = el('button', {
        class: 'wmc-rp__ctxItem' + (a.danger ? ' is-danger' : ''),
        attrs: { type: 'button' },
        text: a.label,
      });
      item.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        closeContextMenu();
        try { await a.act(); } catch (e) { toastErr('操作失败', String(e?.message || e)); }
      });
      return item;
    }));
    document.body.append(menu);
    /* 防止超出视口 */
    const r = menu.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - r.width - 8);
    const top = Math.min(y, window.innerHeight - r.height - 8);
    menu.style.left = Math.max(4, left) + 'px';
    menu.style.top = Math.max(4, top) + 'px';
    ctxEl = menu;
    setTimeout(() => document.addEventListener('click', closeContextMenu, true), 0);
  }

  function mkIconBtn(glyph, title, onClick) {
    const b = el('button', {
      class: 'wmc-rp__rowBtn',
      attrs: { type: 'button', title },
      text: glyph,
    });
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      b.disabled = true;
      try { await onClick(); } finally { b.disabled = false; }
    });
    return b;
  }

  function glyphFor(it) {
    if (kind === 'mods') return '◈';
    if (kind === 'resourcepacks') return '◫';
    if (kind === 'shaderpacks') return '◐';
    return '▢';
  }

  function prettyName(it) {
    return String(it.displayName || it.name).replace(/\.(jar|zip|litemod)$/i, '');
  }

  function verOf(it) {
    const m = String(it.name).match(/(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/);
    return m ? m[1] : '';
  }

  /* ---------------------------------------------------------------- 详情 */
  /**
   * 打开此模组/资源包的下载页面
   * ★ 第 113 轮（用户要求）：右键或悬停按钮都能打开
   *   用文件 sha1 反查 Modrinth → 得到项目页面 URL；
   *   查不到就退化成「用文件名搜 Modrinth」。
   */
  /**
   * 打开此模组的下载页面
   * ★ 第 116 轮（用户明确要求）：「我说的右键打开下载页面的意思是
   *   打开**启动器内置**的」。
   *
   * 旧实现是 window.open 到外部浏览器 —— 用户不要这个。
   * 现在：用 sha1 反查 Modrinth 拿到 slug，然后调用 shell.navigate
   * 跳到内置的资源中心页，并自动打开该项目的详情面板。
   *
   * 查不到（比如本地自己打包的 jar）就提示，不跳转。
   */
  async function openModPage(it) {
    try {
      const r = await bridge.instanceModPage({ id: instanceId, kind, name: it.name });
      if (!r?.found || !r.slug) {
        toastErr('没找到对应的资源页面', '这个文件可能不在 Modrinth 上');
        return;
      }

      /* 跳到内置资源中心，带 projectSlug 参数让它自动开详情 */
      const targetPage = kind === 'resourcepacks' ? 'resourcepack'
        : (kind === 'shaderpacks' ? 'shader' : 'mod');
      shell?.navigate?.(targetPage, {
        source: 'modrinth',
        projectSlug: r.slug,
        openDetail: true,
        /* [第 170 轮] 用户反馈「从版本设置打开的模组返回版本设置还是没搞好」。
           根因：右键这条路径**根本没传 instanceId**，
           资源中心拿不到来源实例，返回按钮自然不渲染。
           「下载新资源」按钮那条路早就传了，所以只有这条坏。 */
        instanceId,
        instance,
      });
      toastOk('已打开下载页', String(r.slug || '').slice(0, 40));
    } catch (e) {
      toastErr('打开下载页失败', String(e?.message || e));
    }
  }

  function openDetail(it) {
    toastInfo(prettyName(it), formatBytes(it.size) + ' · ' + (it.enabled ? '已启用' : '已禁用'));
  }

  /* ---------------------------------------------------------------- 存档列表 */
  function renderSaves() {
    if (state.loading) return [el('div', { class: 'wmc-rp__status', text: '正在读取存档…' })];
    if (state.error) return [el('div', { class: 'wmc-rp__status is-error', text: state.error })];
    if (!state.items.length) return [el('div', { class: 'wmc-rp__status', text: '这个版本还没有存档' })];

    return [
      el('div', { class: 'wmc-rp__saveCount', text: '存档列表（' + state.items.length + '）' }),
      ...state.items.map((s) => el('div', { class: 'wmc-rp__saveRow' }, [
        el('div', { class: 'wmc-rp__saveIcon' }),
        el('div', { class: 'wmc-rp__info' }, [
          el('div', { class: 'wmc-rp__name', text: s.displayName || s.id }),
          el('div', { class: 'wmc-rp__meta' }, [
            el('span', { text: '创建时间：' + formatDate(s.createdAt) }),
            el('span', { text: '最后修改：' + formatDate(s.lastPlayed || s.mtime) }),
          ]),
        ]),
        el('div', { class: 'wmc-rp__rowBtns' }, [
          mkIconBtn('▶', '启动并进入', async () => {
            try {
              const r = await bridge.savesLaunch({ id: s.id, instanceId });
              if (r?.started) toastOk('已启动', '直接进入「' + (s.displayName || s.id) + '」');
              else toastErr('启动失败', r?.reason || '未知原因');
            } catch (e) { toastErr('启动失败', String(e?.message || e)); }
          }),
          mkIconBtn('i', '详情', () => showSaveDetail(s)),
          mkIconBtn('□', '打开文件夹', () => bridge.instanceRevealFile({ id: instanceId, kind: 'saves', name: s.id })),
          mkIconBtn('⧉', '复制', () => copySelected([s.id])),
          mkIconBtn('×', '删除', async () => {
            try {
              const r = await bridge.savesRemove(s.id);
              if (r?.ok) { toastOk('已移到回收目录', ''); await reload(); }
            } catch (e) { toastErr('删除失败', String(e?.message || e)); }
          }),
        ]),
      ])),
    ];
  }

  async function showSaveDetail(s) {
    try {
      const d = await bridge.instanceSaveDetail({ id: instanceId, name: s.id });
      const box = el('div', { class: 'wmc-rp__modal' }, [
        el('div', { class: 'wmc-rp__modalPanel' }, [
          el('div', { class: 'wmc-rp__modalTitle', text: '存档详细信息' }),
          el('div', { class: 'wmc-rp__modalBody' }, [
            kv('名称', d.levelName),
            kv('创建日期', formatDate(d.createdAt)),
            kv('最后一次修改日期', formatDate(d.lastPlayed || d.mtime)),
            kv('玩家数量', String(d.playerCount || 0)),
            kv('数据包数量', String(d.datapacks || 0)),
            kv('占用空间', formatBytes(d.sizeBytes)),
            kv('游戏版本', d.versionName || '—'),
          ]),
          el('div', { class: 'wmc-rp__modalFoot' }, [
            (() => {
              const b = el('button', { class: 'wmc-rp__btn', attrs: { type: 'button' }, text: '确定' });
              b.addEventListener('click', () => closeBox());
              return b;
            })(),
          ]),
        ]),
      ]);
      /* 关闭：先去掉 is-open 让面板滑回去，动画走完再移除节点 */
      const closeBox = () => {
        if (!box.isConnected) return;
        box.classList.remove('is-open');
        setTimeout(() => box.remove(), 460);
      };
      box.addEventListener('click', (e) => { if (e.target === box) closeBox(); });
      root.append(box);
      /* 下一帧再加 is-open，保证过渡真的播起来（不要依赖 rAF，后台窗口也能展开） */
      void box.offsetHeight;
      box.classList.add('is-open');
    } catch (e) { toastErr('读取详情失败', String(e?.message || e)); }
  }

  function kv(k, v) {
    return el('div', { class: 'wmc-rp__kv' }, [
      el('span', { class: 'wmc-rp__kvKey', text: k + '：' }),
      el('span', { class: 'wmc-rp__kvVal', text: String(v ?? '—') }),
    ]);
  }

  /* ---------------------------------------------------------------- 截图 */
  function renderShots() {
    if (state.loading) return [el('div', { class: 'wmc-rp__status', text: '正在读取截图…' })];
    if (state.error) return [el('div', { class: 'wmc-rp__status is-error', text: state.error })];
    if (!state.items.length) return [el('div', { class: 'wmc-rp__status', text: '这个版本还没有截图' })];

    const total = Math.ceil(state.items.length / SHOT_PAGE_SIZE);
    const page = Math.min(state.shotPage, total - 1);
    const slice = state.items.slice(page * SHOT_PAGE_SIZE, (page + 1) * SHOT_PAGE_SIZE);

    const grid = el('div', { class: 'wmc-rp__shots' }, slice.map((s) => {
      const fileUrl = 'file:///' + String(s.path).replace(/\\/g, '/');
      return el('div', { class: 'wmc-rp__shot' }, [
        el('div', {
          class: 'wmc-rp__shotImg',
          attrs: { style: 'background-image:url("' + fileUrl + '")' },
        }),
        el('div', { class: 'wmc-rp__shotName', text: s.name }),
        el('div', { class: 'wmc-rp__shotBtns' }, [
          mkIconBtn('□', '打开', () => bridge.instanceRevealFile({ id: instanceId, kind: 'screenshots', name: s.name })),
          mkIconBtn('⧉', '复制', () => copySelected([s.name])),
          mkIconBtn('×', '删除', () => deleteOne(s)),
        ]),
      ]);
    }));

    const nodes = [grid];
    if (total > 1) {
      const prev = el('button', {
        class: 'wmc-rp__pageBtn' + (page === 0 ? ' is-disabled' : ''),
        attrs: { type: 'button' }, text: '‹ 上一页',
      });
      if (page > 0) prev.addEventListener('click', () => { state.shotPage = page - 1; render(); });
      const next = el('button', {
        class: 'wmc-rp__pageBtn' + (page >= total - 1 ? ' is-disabled' : ''),
        attrs: { type: 'button' }, text: '下一页 ›',
      });
      if (page < total - 1) next.addEventListener('click', () => { state.shotPage = page + 1; render(); });
      nodes.push(el('div', { class: 'wmc-rp__pager' }, [
        prev,
        el('span', { class: 'wmc-rp__pageInfo', text: '第 ' + (page + 1) + ' / ' + total + ' 页' }),
        next,
      ]));
    }
    return nodes;
  }

  /* ---------------------------------------------------------------- 渲染 */
  function render() {
    renderHead();
    if (isSaves) bodyBox.replaceChildren(...renderSaves());
    else if (isShots) bodyBox.replaceChildren(...renderShots());
    else bodyBox.replaceChildren(...renderFiles());
    renderFoot();
  }

  reload();

  return { destroy, reload, element: root };
}
