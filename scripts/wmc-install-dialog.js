/**
 * WMC 启动器 · 版本安装面板（专业级下载配置弹窗）
 * ---------------------------------------------------------------------------
 * 三步走：
 *   ① 加载器卡片网格（纯净版 / Fabric / Forge / NeoForge / Quilt / OptiFine），点击高亮
 *   ② 选中需要加载器的项后，下方出现该加载器的**真实版本下拉**
 *      （Fabric/Quilt 官方 meta；Forge 官方 promotions + BMCLAPI；NeoForge/OptiFine 走 BMCLAPI）
 *   ③ 底部：左「下载后自动创建版本隔离」（可改隔离名） / 右「开始下载」
 *
 * 「开始下载」是真动作：主进程会创建 versions/<隔离名>/、写入 wmc-install.json 安装计划，
 * 并真实下载客户端本体（client.jar），边下边回报进度，下完校验 sha1。
 * 渲染层只负责显示；所有网络与文件操作都在主进程。
 */
import { createSelect } from './wmc-custom-select.js';
import { el, formatBytes, iconSvg, on } from './wmc-dom.js';
import { mountPortal } from './wmc-portal.js';
import { openJavaDialog } from './wmc-instance-dialog.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';

const GLYPH = {
  vanilla: '原', fabric: 'F', forge: 'FG', neoforge: 'NF', quilt: 'Q', optifine: 'OF',
};

/* 关闭动画时长：对齐 CSS 的 --wmc-slide-dur，让面板能完整滑回去 */
const CLOSE_ANIM_MS = 460;

/** 隔离名建议（与主进程 wmc-loader-service.js 的 isolationNameFor 保持一致） */
export function isolationNameFor({ mcVersion, loader, loaderVersion }) {
  const mc = String(mcVersion || '').trim() || 'unknown';
  const safe = (text) => String(text || '').trim().replace(/[^0-9A-Za-z._+-]/g, '');
  if (!loader || loader === 'vanilla') return mc;
  const lv = safe(loaderVersion);
  return lv ? `${mc}-${loader}-${lv}` : `${mc}-${loader}`;
}

/**
 * 打开版本安装面板。
 * @param {{bridge:object, versionId:string, source?:string, onDone?:(result:object)=>void}} options
 * @returns {{close:()=>void, element:HTMLElement}}
 */
export function openInstallPanel(options) {
  const { bridge, versionId, source = 'official', onDone } = options;
  if (!bridge) throw new Error('openInstallPanel: 缺少 bridge');
  if (!versionId) throw new Error('openInstallPanel: 缺少 versionId');

  const state = {
    loaders: [],
    loader: 'vanilla',
    loaderVersion: '',
    items: [],
    loading: false,
    busy: false,
    closed: false,
    error: '',
    result: null,
  };

  const cleanups = [];
  let versionSelect = null;

  /* ---------------------------------------------------------------- 结构 */
  const closeBtn = el('button', { class: 'wmc-ip__close', attrs: { type: 'button', 'aria-label': '关闭' } });
  closeBtn.innerHTML = iconSvg('close', 15);

  const loaderList = el('div', { class: 'wmc-ip__loaders', attrs: { role: 'radiogroup', 'aria-label': '选择加载器' } });
  const versionSlot = el('div');
  const versionRow = el('div', { class: 'wmc-ip__versionRow' }, [
    el('span', { class: 'wmc-ip__versionText', text: '纯净版无需选择加载器版本' }),
    versionSlot,
  ]);
  const versionNote = el('div', { class: 'wmc-ip__versionNote' });

  const progressText = el('span', { text: '准备中…' });
  const progressPct = el('span', { class: 'wmc-ip__progressPct', text: '0%' });
  const progressFill = el('div', { class: 'wmc-ip__fill' });
  const progress = el('div', { class: 'wmc-ip__progress' }, [
    el('div', { class: 'wmc-ip__progressTop' }, [progressText, progressPct]),
    el('div', { class: 'wmc-ip__bar' }, [progressFill]),
  ]);

  const resultBox = el('div', { class: 'wmc-ip__result' });
  const errorBox = el('div', { class: 'wmc-ip__error' });

  const isolationInput = el('input', {
    class: 'wmc-ip__isolationInput',
    attrs: { type: 'text', 'aria-label': '版本隔离目录名' },
  });
  isolationInput.value = isolationNameFor({ mcVersion: versionId, loader: 'vanilla' });

  const startBtn = el('button', { class: 'wmc-ip__start', attrs: { type: 'button' }, text: '开始下载' });
  const isolationHint = el('span', { class: 'wmc-ip__isolationLabel' }, [
    '下载后自动创建版本隔离 · ', el('b', { text: isolationInput.value }),
  ]);

  cleanups.push(on(isolationInput, 'input', () => {
    const name = isolationInput.value.trim() || isolationNameFor({
      mcVersion: versionId, loader: state.loader, loaderVersion: state.loaderVersion,
    });
    isolationHint.replaceChildren('下载后自动创建版本隔离 · ', el('b', { text: name }));
  }));

  const panel = el('div', { class: 'wmc-ip__panel' }, [
    el('div', { class: 'wmc-ip__hd' }, [
      el('div', { class: 'wmc-ip__titleWrap' }, [
        el('div', { class: 'wmc-ip__title', text: `下载 ${versionId}` }),
        el('div', {
          class: 'wmc-ip__sub',
          text: `版本隔离 · 来源 ${source === 'bmclapi' ? 'BMCLAPI 镜像' : 'Mojang 官方源'} · 文件与网络全部由主进程处理`,
        }),
      ]),
      closeBtn,
    ]),
    el('div', { class: 'wmc-ip__bd' }, [
      el('div', {}, [
        el('div', { class: 'wmc-ip__stepLabel' }, [
          el('span', { class: 'wmc-ip__stepNum', text: '1' }), '选择加载器',
        ]),
        loaderList,
      ]),
      el('div', {}, [
        el('div', { class: 'wmc-ip__stepLabel' }, [
          el('span', { class: 'wmc-ip__stepNum', text: '2' }), '选择加载器版本',
        ]),
        versionRow,
        versionNote,
      ]),
      progress,
      resultBox,
      errorBox,
    ]),
    el('div', { class: 'wmc-ip__ft' }, [
      el('div', { class: 'wmc-ip__isolation' }, [isolationHint, isolationInput]),
      el('div', { class: 'wmc-ip__actions' }, [startBtn]),
    ]),
  ]);

  const root = el('div', {
    class: 'wmc-ip wmc-scope',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': `下载 ${versionId}` },
  }, [panel]);

  // 挂进全局浮层容器（z-index 9999）：永远盖在当前页面上方，且不影响当前路由
  const unmount = mountPortal(root);
  // 用「强制 reflow」代替 requestAnimationFrame：窗口在后台不回帧时也能立刻进入打开态
  void root.offsetHeight;
  root.classList.add('is-open');

  /* ---------------------------------------------------------------- 关闭 */
  function close() {
    if (state.closed) return;
    state.closed = true;
    cleanups.forEach((fn) => fn());
    cleanups.length = 0;
    versionSelect?.destroy();
    document.removeEventListener('keydown', onKey);
    root.classList.remove('is-open');
    setTimeout(unmount, CLOSE_ANIM_MS);
  }

  function onKey(event) {
    if (event.key !== 'Escape') return;
    // 下拉展开时 Esc 交给下拉自己处理，不要顺手把整个安装面板关掉
    if (document.querySelector('.wmc-select__panel.is-open')) return;
    close();
  }
  document.addEventListener('keydown', onKey);
  cleanups.push(on(root, 'mousedown', (event) => { if (event.target === root) close(); }));
  cleanups.push(on(closeBtn, 'click', close));

  /* ---------------------------------------------------------------- 第一步：加载器卡片 */
  function renderLoaders() {
    loaderList.replaceChildren(...state.loaders.map((loader) => {
      /* 第 92 轮：disabled 的加载器（OptiFine）按钮置灰、不可点 */
      const isDisabled = loader.disabled === true;
      const card = el('button', {
        class: `wmc-loaderCard${loader.id === state.loader ? ' is-active' : ''}${isDisabled ? ' is-disabled' : ''}`,
        attrs: {
          type: 'button',
          role: 'radio',
          'aria-checked': String(loader.id === state.loader),
          'aria-disabled': isDisabled ? 'true' : 'false',
          title: isDisabled ? `${loader.label} 暂未支持` : loader.desc,
          ...(isDisabled ? { disabled: 'disabled' } : {}),
        },
      }, [
        el('div', { class: 'wmc-loaderCard__top' }, [
          el('span', { class: 'wmc-loaderCard__glyph', text: GLYPH[loader.id] || '?' }),
          el('span', {}, [
            el('span', { class: 'wmc-loaderCard__name', text: loader.label }),
            el('span', { class: 'wmc-loaderCard__en', text: loader.en || '' }),
          ]),
        ]),
        el('span', { class: 'wmc-loaderCard__desc', text: loader.desc }),
        loader.badge ? el('span', { class: 'wmc-loaderCard__badge', text: loader.badge }) : null,
      ]);
      if (!isDisabled) cleanups.push(on(card, 'click', () => selectLoader(loader.id)));
      return card;
    }));
  }

  function currentLoader() {
    return state.loaders.find((item) => item.id === state.loader) || null;
  }

  /* ---------------------------------------------------------------- 第二步：加载器版本 */
  function renderVersionRow() {
    const loader = currentLoader();
    const needs = !!loader?.needsVersion;
    versionRow.classList.toggle('is-empty', !needs);

    const textNode = versionRow.firstElementChild;
    if (!needs) {
      textNode.textContent = '纯净版无需选择加载器版本';
      textNode.className = 'wmc-ip__versionText';
      versionSelect?.destroy();
      versionSelect = null;
      versionSlot.replaceChildren();
      versionNote.textContent = '';
      return;
    }

    if (state.loading) {
      textNode.textContent = `正在获取 ${loader.label} 的版本列表…`;
      textNode.className = 'wmc-ip__versionText';
      versionNote.textContent = '';
      return;
    }

    if (!state.items.length) {
      textNode.textContent = state.error || `${loader.label} 暂无可用版本`;
      textNode.className = 'wmc-ip__versionText wmc-ip__versionText--warn';
      versionNote.textContent = state.error
        ? '可以换一个加载器，或稍后重试；也可以先用「纯净版」安装游戏本体。'
        : '';
      versionSelect?.destroy();
      versionSelect = null;
      versionSlot.replaceChildren();
      return;
    }

    textNode.textContent = `共 ${state.items.length} 个版本可选`;
    textNode.className = 'wmc-ip__versionText';

    if (!versionSelect) {
      versionSelect = createSelect({
        items: state.items.map((item) => ({
          value: item.version,
          label: `${item.version}${item.note ? `（${item.note}）` : ''}`,
        })),
        value: state.loaderVersion || state.items[0].version,
        ariaLabel: `${loader.label} 版本`,
        minWidth: 200,
        onChange: (value) => {
          state.loaderVersion = value;
          syncIsolation();
        },
      });
      versionSlot.replaceChildren(versionSelect.element);
    } else {
      // 注意 setItems(items, value?)：第二个参数是「选中值」，不是选项对象
      versionSelect.setItems(state.items.map((item) => ({
        value: item.version,
        label: `${item.version}${item.note ? `（${item.note}）` : ''}`,
      })));
      versionSelect.setValue(state.loaderVersion || state.items[0].version, { silent: true });
    }

    const picked = state.items.find((item) => item.version === state.loaderVersion) || state.items[0];
    versionNote.textContent = [
      picked?.note ? `说明：${picked.note}` : '',
      /beta|alpha|rc/i.test(picked?.version || '') ? '注意：这是测试版，可能与部分模组不兼容' : '',
    ].filter(Boolean).join(' · ');
  }

  function syncIsolation() {
    const suggested = isolationNameFor({
      mcVersion: versionId, loader: state.loader, loaderVersion: state.loaderVersion,
    });
    // 用户改过名字就不覆盖（只在仍是「建议值」时自动跟随）
    const previousSuggestions = state.previousSuggestions || [];
    if (!isolationInput.value.trim() || previousSuggestions.includes(isolationInput.value.trim())) {
      isolationInput.value = suggested;
    }
    state.previousSuggestions = [...previousSuggestions, suggested];
    isolationHint.replaceChildren('下载后自动创建版本隔离 · ', el('b', { text: isolationInput.value.trim() }));
  }

  /* ---------------------------------------------------------------- 选择加载器 → 拉真实版本 */
  async function selectLoader(loaderId) {
    if (state.busy || loaderId === state.loader) return;
    state.loader = loaderId;
    state.loaderVersion = '';
    state.items = [];
    state.error = '';
    renderLoaders();
    syncIsolation();

    const loader = currentLoader();
    if (!loader?.needsVersion) {
      state.loading = false;
      renderVersionRow();
      return;
    }

    state.loading = true;
    renderVersionRow();
    try {
      const data = await bridge.loadersVersions({ loader: loaderId, mcVersion: versionId });
      if (state.closed) return;
      state.items = data.items || [];
      state.error = data.items?.length ? '' : (data.reason || '');
      state.loaderVersion = state.items[0]?.version || '';
      state.sourceLabel = data.sourceLabel || '';
    } catch (error) {
      if (state.closed) return;
      state.items = [];
      state.error = String(error?.message || error);
    } finally {
      if (!state.closed) {
        state.loading = false;
        renderVersionRow();
        syncIsolation();
      }
    }
  }

  /* ---------------------------------------------------------------- 开始下载（真实动作） */
  async function beginInstall() {
    if (state.busy) return;
    const loader = currentLoader();
    if (loader?.needsVersion && !state.loaderVersion) {
      toastErr('还没有选择加载器版本', '请先在上面选一个版本，或改选「纯净版」');
      return;
    }

    state.busy = true;
    state.error = '';
    state.result = null;
    errorBox.classList.remove('is-on');
    resultBox.classList.remove('is-on');
    progress.classList.add('is-on');
    startBtn.disabled = true;
    startBtn.textContent = '正在下载…';
    progressText.textContent = '读取版本详情…';
    progressPct.textContent = '0%';
    progressFill.style.width = '0%';

    const off = bridge.onInstallProgress?.((payload) => {
      if (state.closed) return;
      if (payload?.message) progressText.textContent = payload.message;
      if (typeof payload?.progress === 'number') {
        const pct = Math.round(payload.progress * 100);
        progressPct.textContent = `${pct}%`;
        progressFill.style.width = `${pct}%`;
      }
      if (payload?.receivedBytes && payload?.totalBytes) {
        progressText.textContent = `${payload.message || '正在下载'} ${formatBytes(payload.receivedBytes)} / ${formatBytes(payload.totalBytes)}`;
      }
    });

    try {
      const result = await bridge.installBegin({
        versionId,
        loader: state.loader,
        loaderVersion: state.loaderVersion,
        source,
        // 用户可能在面板里改过隔离名
        isolation: isolationInput.value.trim() || undefined,
      });

      if (state.closed) return;
      state.result = result;
      progressFill.style.width = '100%';
      progressPct.textContent = '100%';
      progressText.textContent = '完成';

      // Forge/NeoForge 前置检查没过（NEED_JAVA）→ 直接弹 Java 引导框，装好后自动重试安装
      if (result.loader?.code === 'NEED_JAVA') {
        progress.classList.remove('is-on');
        progressText.textContent = '';
        openJavaDialog({
          bridge,
          major: result.detail?.javaVersion?.majorVersion || 21,
          onReady: () => { startBtn.textContent = '开始下载'; startBtn.disabled = false; beginInstall(); },
        });
        toastInfo('需要 Java', 'Forge/NeoForge 安装必须要有 Java，已帮你打开下载引导');
        return;
      }

      resultBox.replaceChildren(...[
        el('div', {}, ['隔离目录：', el('b', { text: result.isolation })]),
        el('div', {}, ['安装位置：', el('span', { class: 'wmc-mono', text: result.targetDir })]),
        el('div', {}, result.clientJar
          ? ['客户端本体：', el('b', { text: `${formatBytes(result.clientJar.sizeBytes)} · sha1 校验通过` })]
          : ['客户端本体：', el('b', { text: '已跳过（仅创建隔离目录与安装计划）' })]),
        result.libraries
          ? el('div', {}, ['依赖库：', el('b', { text: `${result.libraries.downloaded + result.libraries.skipped} 个就绪（新下载 ${result.libraries.downloaded}）` }),
            result.libraries.failures ? el('span', { class: 'wmc-inst__hint is-warn', text: ` · 失败 ${result.libraries.failures} 个` }) : null])
          : null,
        result.assets
          ? el('div', {}, ['资源素材：', el('b', { text: `${result.assets.downloaded + result.assets.skipped}/${result.assets.total} 个就绪` }),
            result.assets.failures ? el('span', { class: 'wmc-inst__hint is-warn', text: ` · 失败 ${result.assets.failures} 个` }) : null])
          : null,
        el('div', {}, ['加载器：', el('b', { text: result.loader?.ok ? `${result.loader.id === 'vanilla' ? '纯净版' : `${result.loader.id} ${result.loader.version} 已装好`}` : '安装未完成' }),
          result.loader?.source ? el('span', { class: 'wmc-inst__hint', text: ` · 来源 ${result.loader.source}` }) : null]),
        result.loader?.mainClass
          ? el('div', {}, ['主类：', el('span', { class: 'wmc-mono', text: result.loader.mainClass })])
          : null,
        result.loader?.note ? el('div', { class: 'wmc-inst__hint', text: result.loader.note }) : null,
        el('div', {}, ['安装计划：', el('span', { class: 'wmc-mono', text: 'wmc-install.json' })]),
      ].filter(Boolean));
      resultBox.classList.add('is-on');
      toastOk('安装完成', `${result.isolation} 已就绪`);
      onDone?.(result);
    } catch (error) {
      if (state.closed) return;
      state.error = String(error?.message || error);
      errorBox.textContent = `下载失败：${state.error}`;
      errorBox.classList.add('is-on');
      toastErr('下载失败', state.error);
      progress.classList.remove('is-on');
    } finally {
      off?.();
      if (!state.closed) {
        state.busy = false;
        startBtn.disabled = false;
        startBtn.textContent = '重新下载';
      }
    }
  }

  cleanups.push(on(startBtn, 'click', beginInstall));

  /* ---------------------------------------------------------------- 首次渲染 */
  renderVersionRow();
  (async () => {
    try {
      const data = await bridge.loadersCatalog();
      if (state.closed) return;
      state.loaders = data.loaders || [];
      // 默认选中「纯净版」以外的推荐项？保持纯净版最稳（下载量最小、不依赖加载器）
      state.loader = 'vanilla';
      renderLoaders();
      renderVersionRow();
      syncIsolation();
    } catch (error) {
      if (state.closed) return;
      errorBox.textContent = `加载器清单获取失败：${String(error?.message || error)}`;
      errorBox.classList.add('is-on');
    }
  })();

  toastInfo(`准备下载 ${versionId}`, '先选加载器，再点右下角「开始下载」');

  return { close, element: root, getState: () => ({ ...state }) };
}