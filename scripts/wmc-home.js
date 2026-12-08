/**
 * WMC 启动器 · 首页（Dashboard）
 * ---------------------------------------------------------------------------
 * 页面结构写在 app.html 的 <template data-wmc-template="home"> 里（便于整段搬走），
 * 这里只负责装配数据与交互：
 *   · 主面板：欢迎语 + 状态栏（版本 / 内存 / Java）+ 印章「启动游戏」
 *   · 六宫格：磨砂微光卡片；「环境体检」「存档速览」是特色功能
 *   · 为你推荐：复用下载中心的卡片工厂（封面渐变 + 小图标）
 *   · 右侧：今日便签（宜 / 忌 / 一句提醒）
 *
 * 逻辑底线：
 *   · **没有检测到游戏版本时一律显示「没有版本」**，绝不写死任何具体版本号；
 *   · 点「启动游戏」时若没有版本，会引导去「游戏下载」页。
 */
import { createResourceCard } from './wmc-download-center.js';
import { createSelect } from './wmc-custom-select.js';
import { applySkinHead, el, formatBytes, iconSvg, on, qs } from './wmc-dom.js';
import { openCrashDialog, openJavaDialog, openMissingDialog, openRenameDialog } from './wmc-instance-dialog.js';
import { mountPortal } from './wmc-portal.js';
import { openInstallPanel } from './wmc-install-dialog.js';
import { memoryAdvice } from './wmc-runtime-panel.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';

/** 版本类型的中文标签（推荐卡上显示） */
const TAG_TEXT = { release: '正式版', snapshot: '预览版', old: '远古版', fools: '愚人节版', other: '' };

/** 首页推荐列在 mock 模式下给封面留一点骨架屏时间 */
const COVER_SKELETON_MS = 160;
/** 浮层关闭动画时长（与 CSS 的 --wmc-dur-slow 对齐） */
/* 浮层关闭动画时长（与 CSS 的 --wmc-slide-dur 对齐，滑回去才看得全） */
const SHEET_ANIM_MS = 460;
/** 没有版本时的明确文案（底线要求，别改成别的占位） */
const NO_VERSION_TEXT = '没有版本';

/* ============================================================================
   环境体检：纯函数，便于单测（自检脚本会直接调用它）
   ---------------------------------------------------------------------------
   只依据手上已有的真实数据做判断，不编造结论：
     · Java 运行时 —— 来自 bridge.javaList()
     · 内存分配   —— 复用运行环境面板的 memoryAdvice()，全站同一套阈值
     · 缺失依赖   —— 需要版本清单（任务 2 接入），当前如实标注为「待接入」
   ========================================================================== */
export function buildHealthReport({ config = {}, system = {}, javaList = [] } = {}) {
  const rows = [];

  const javas = Array.isArray(javaList) ? javaList.filter((j) => j && j.ok !== false) : [];
  rows.push(javas.length
    ? {
      key: 'Java 运行时',
      value: `${javas.length} 个可用 · ${javas[0].name || 'Java'}${javas[0].vendor ? ` · ${javas[0].vendor}` : ''}`,
      level: 'ok',
    }
    : { key: 'Java 运行时', value: '未检测到，启动前需要先装一个 Java 21', level: 'warn' });

  const maxMb = Number(config.maxMemoryMb) || 0;
  const totalMb = Number(system.totalMemMb) || 0;
  const advice = maxMb && totalMb ? memoryAdvice(maxMb, totalMb, system.freeMemMb) : null;
  rows.push({
    key: '内存分配',
    value: maxMb
      ? `${maxMb} MB${advice?.text ? ` · ${advice.text}` : ''}`
      : '未设置，将按物理内存自动推荐',
    level: advice?.level === 'warn' ? 'warn' : (advice?.level === 'gold' ? 'info' : 'ok'),
  });

  const version = String(config.lastVersionId || '').trim();
  rows.push({
    key: '缺失依赖',
    value: version
      ? `${version} 的依赖清单需要版本库（任务 2 接入后逐项校验）`
      : `${NO_VERSION_TEXT}：选择版本后再校验 libraries / assets`,
    level: version ? 'info' : 'warn',
  });

  return {
    rows,
    ok: rows.filter((r) => r.level === 'ok').length,
    warn: rows.filter((r) => r.level === 'warn').length,
  };
}

/* ============================================================================
   页面装配
   ========================================================================== */
export async function mountHome(host, { bridge, shell } = {}) {
  if (!host) throw new Error('mountHome: 缺少宿主节点');
  if (!bridge) throw new Error('mountHome: 缺少 bridge');

  /* ★ 第 210 轮：首页是模板克隆出来的，每次导航都会得到默认的「WMC」大字。
     这里在装配时立刻按偏好覆盖一次，否则用户自定义标题要重启才生效。 */
  try {
    const { applyCustomTitle } = await import('./wmc-custom-title.js');
    applyCustomTitle();
  } catch { /* 忽略 */ }

  const hooks = {
    sub: qs(host, '[data-wmc-hero-sub]'),
    version: qs(host, '[data-wmc-hero-version]'),
    status: qs(host, '[data-wmc-hero-status]'),
    launch: qs(host, '[data-wmc-launch]'),
    launchIcon: qs(host, '[data-wmc-launch-icon]'),
    secondary: qs(host, '[data-wmc-hero-secondary]'),
    quicks: qs(host, '[data-wmc-quicks]'),
    recs: qs(host, '[data-wmc-recs]'),
    recsMore: qs(host, '[data-wmc-recs-more]'),
    almanacTitle: qs(host, '[data-wmc-almanac-title]'),
    almanacDate: qs(host, '[data-wmc-almanac-date]'),
    almanacRows: qs(host, '[data-wmc-almanac-rows]'),
    almanacNote: qs(host, '[data-wmc-almanac-note]'),
  };

  const cleanups = [];
  const cardHandles = new Map();   // itemId → 卡片句柄（进度回填）
  let openSheetClose = null;

  if (hooks.launchIcon) hooks.launchIcon.innerHTML = iconSvg('play', 16);

  /* 简洁模式：把头像放进首屏中央（仿 Verse 那种居中卡片） */
  function ensureHeroAvatar() {
    try {
      const prefs = readPrefsSafe();
      const hero = host.querySelector('.wmc-hero');
      if (!hero) return;
      let av = hero.querySelector('.wmc-hero__avatar');
      if (!prefs.simpleMode) { if (av) av.remove(); return; }
      if (!av) {
        av = document.createElement('div');
        av.className = 'wmc-hero__avatar';
        hero.insertBefore(av, hero.firstChild);
      }
      /* 不能直接克隆导航头像：applySkinHead 按 32px 算好了 background-size/position，
         克隆到 96px 容器里就只显示左上角一块（用户看到的"乱改"就是这个）。
         这里按 96px 重新绘制一次。 */
      let inner = av.querySelector('.wmc-hero__avatarInner');
      if (!inner) {
        inner = document.createElement('span');
        inner.className = 'wmc-hero__avatarInner wmc-nav__avatar';
        av.append(inner);
      }
      inner.textContent = '';
      applySkinHead(inner, account?.skinUrl, (account?.name || 'W').charAt(0).toUpperCase());
    } catch { /* 忽略 */ }
  }
  /* 偏好变化 / 页面重建时也要跟着变：轮询（开销极低） */
  const avatarTimer = setInterval(ensureHeroAvatar, 1200);
  cleanups.push(() => clearInterval(avatarTimer));

  function readPrefsSafe() {
    try {
      return JSON.parse(localStorage.getItem('wmc-ui-prefs') || '{}');
    } catch { return {}; }
  }

  /* ---------------------------------------------------------------- 数据 */
  let config = await bridge.configGet();

  /* ★ 第 210 轮（用户反馈「首页加载慢」）：
     原来首屏要等三类扫描全部回来才渲染 —— javaList 会扫磁盘上的 Java，
     systemInfo 读内存信息，慢的时候要一秒多，页面就一直是白屏。
     现在先渲染骨架（占位值），数据到了再补一次，首屏立即可见。 */
  let system = {};
  let javaList = [];
  let account = null;
  const homeDataReady = Promise.all([
    bridge.systemInfo().catch(() => ({})),
    bridge.javaList(false).catch(() => []),
    bridge.account().catch(() => null),
  ]).then(([s, j, a]) => {
    system = s || {};
    javaList = Array.isArray(j) ? j : [];
    account = a || null;
    try { render(); ensureHeroAvatar(); } catch { /* 渲染还没建好就等下一轮 */ }
  }).catch(() => { /* 忽略 */ });

  const memory = Number(config?.maxMemoryMb) || 0;
  const java = Array.isArray(javaList) && javaList.length ? javaList[0] : null;

  /** 当前选中的版本实例（真实来自本地 versions 目录） */
  const state = {
    instances: [],
    version: String(config?.lastVersionId || '').trim(),
    loadingInstances: true,
    error: '',
  };

  /** 读本地已安装版本；配置里的版本不存在时回落到第一个已装实例（一个都没有就是「没有版本」） */
  async function loadInstances({ silent = false } = {}) {
    try {
      const data = await bridge.instancesList();
      state.instances = data.items || [];
      if (!state.instances.some((item) => item.id === state.version)) {
        state.version = state.instances[0]?.id || '';
      }
      // 让配置与界面保持一致（否则首页显示已装版本、启动却拿旧 id）
      if (state.version && state.version !== String(config?.lastVersionId || '').trim()) {
        try { config = await bridge.configPatch({ lastVersionId: state.version }); } catch { /* 写配置失败不影响展示 */ }
      }
      state.error = '';
    } catch (error) {
      state.instances = [];
      state.error = String(error?.message || error);
      if (!silent) toastErr('读取本地版本失败', state.error);
    } finally {
      state.loadingInstances = false;
    }
    return state.instances;
  }

  const hasVersion = () => state.version.length > 0;
  const currentInstance = () => state.instances.find((item) => item.id === state.version) || null;

  function syncHeroText() {
    if (hooks.sub) {
      const inst = currentInstance();
      hooks.sub.textContent = hasVersion()
        ? `欢迎回来，${account?.name || '冒险者'} · 当前版本 ${inst?.displayName && inst.displayName !== inst.id ? `${inst.displayName}（${inst.id}）` : state.version} · 一切就绪`
        : `欢迎回来，${account?.name || '冒险者'} · 当前版本 ${NO_VERSION_TEXT} · 去「游戏下载」装一个吧`;
    }
    if (hooks.status) {
      const chip = (label, value, warn = false) => el('span', {
        class: `wmc-hero__chip${warn ? ' wmc-hero__chip--warn' : ''}`,
      }, value ? [`${label} `, el('b', { text: value })] : [label]);
      const inst = currentInstance();
      hooks.status.replaceChildren(
        // 没有版本时如实显示「没有版本」，不编造版本号
        hasVersion() ? chip('版本', state.version) : chip(NO_VERSION_TEXT, '', true),
        inst ? chip('加载器', inst.loader ? `${inst.loader}${inst.loaderVersion ? ' ' + inst.loaderVersion : ''}` : '纯净版') : null,
        inst ? chip(inst.complete ? '文件' : '文件不完整', inst.complete ? '已就绪' : '缺依赖', !inst.complete) : null,
        chip('内存', memory ? `${memory} MB` : '自动'),
        java
          ? chip('Java', `${String(java.name).replace(/^Java\s?/, '')} · ${java.vendor || '未知'}`)
          : chip('Java 未检测到', '', true),
      );
    }
  }

  /* ---------------------------------------------------------------- 版本切换行（下拉 + 重命名 + 打开目录） */
  function renderVersionRow() {
    if (!hooks.version) return;
    const pill = el('div', { class: `wmc-verPill${state.instances.length ? '' : ' wmc-verPill--none'}` });
    pill.append(el('span', { class: 'wmc-verPill__label', text: '当前版本' }));

    if (!state.instances.length) {
      // 没有本地版本：给明确文案 + 一个去下载的入口，绝不写死假版本号
      pill.append(el('b', { text: NO_VERSION_TEXT }));
      const go = el('button', { class: 'wmc-ghostBtn wmc-ghostBtn--sm', attrs: { type: 'button' }, text: '去游戏下载' });
      cleanups.push(on(go, 'click', () => shell?.navigate('game')));
      pill.append(go);
      hooks.version.replaceChildren(pill);
      return;
    }

    const select = createSelect({
      items: state.instances.map((item) => ({
        value: item.id,
        label: item.displayName && item.displayName !== item.id
          ? `${item.displayName}（${item.id}）`
          : item.id,
      })),
      value: state.version || state.instances[0].id,
      ariaLabel: '切换当前版本',
      minWidth: 190,
      onChange: async (value) => {
        state.version = value;
        try {
          config = await bridge.configPatch({ lastVersionId: value });
        } catch (error) {
          toastErr('写入配置失败', String(error?.message || error));
        }
        const inst = currentInstance();
        toastOk('已切换当前版本', inst?.complete === false
          ? `${value}（文件不完整，启动时会提示缺什么）`
          : value);
        syncHeroText();
        renderVersionRow();
      },
    });
    versionSelect = select;
    pill.append(select.element);

    const inst = currentInstance();
    if (inst) {
      pill.append(el('span', {
        class: 'wmc-verPill__badge',
        text: [inst.loader || '纯净版', inst.complete ? '文件就绪' : '缺依赖'].join(' · '),
      }));
    }

    // 重命名（铅笔）
    const renameBtn = el('button', {
      class: 'wmc-verIconBtn',
      attrs: { type: 'button', title: '重命名这个版本实例', 'aria-label': '重命名版本实例' },
    });
    renameBtn.innerHTML = iconSvg('pencil', 14);
    if (!inst) renameBtn.setAttribute('disabled', 'disabled');
    cleanups.push(on(renameBtn, 'click', () => {
      const target = currentInstance();
      if (!target) return;
      openRenameDialog({
        bridge,
        instance: target,
        onRenamed: async (result) => {
          state.version = result?.to || target.id;
          await loadInstances({ silent: true });
          syncHeroText();
          renderVersionRow();
        },
      });
    }));
    pill.append(renameBtn);

    // 打开实例目录
    const folderBtn = el('button', {
      class: 'wmc-verIconBtn',
      attrs: { type: 'button', title: '在资源管理器里打开', 'aria-label': '打开实例目录' },
    });
    folderBtn.innerHTML = iconSvg('folder', 14);
    cleanups.push(on(folderBtn, 'click', async () => {
      if (!currentInstance()) return;
      try {
        const result = await bridge.instancesReveal({ id: state.version });
        if (result && result.ok === false) toastErr('打开目录失败', result.error || '路径不存在');
      } catch (error) {
        toastErr('打开目录失败', String(error?.message || error));
      }
    }));
    pill.append(folderBtn);

    hooks.version.replaceChildren(pill);
  }

  let versionSelect = null;
  cleanups.push(() => { versionSelect?.destroy?.(); versionSelect = null; });

  async function launchGame() {
    if (!hasVersion()) {
      toastInfo('还没有可用版本', '先去「游戏下载」安装一个版本，再回来启动。');
      shell?.navigate('game');
      return;
    }
    if (hooks.launch?.disabled) return;
    const original = hooks.launch.textContent;
    hooks.launch.disabled = true;
    hooks.launch.textContent = '正在准备…';
    try {
      // 启动的就是当前下拉选中的版本（主进程按 id 解析 versions/<id>/ 再拼命令行）
      await homeDataReady;   /* 账号可能还没回来 */
      /* 安卓：交给 FCL 内核的 GameActivity 启动；桌面仍走主进程 spawn */
      let result;
      if (typeof WMCAndroid !== 'undefined' && bridge.gameAndroid) {
        result = await bridge.gameAndroid.launch({ version: state.version });
      } else {
        result = await bridge.launchGame({ version: state.version, account: account?.id });
      }
      if (result?.started === false && result.code === 'NO_JAVA') {
        // Java 缺失：拦截并用模态框引导（自动下载到启动器 runtime / 手动选择 / 取消）
        openJavaDialog({
          bridge,
          major: result.detail?.needJavaMajor || 21,
          onReady: () => launchGame(),
        });
      } else if (result?.started === false && result.missing?.length) {
        // 缺文件：列出缺什么，引导去下载
        openMissingDialog({
          version: state.version,
          reason: String(result.reason || '未启动'),
          missing: result.missing || [],
          onGoDownload: () => shell?.navigate('game'),
        });
      } else if (result?.started === false) {
        // Java 闪退：红色弹窗 + 真实日志（绝不再提示"已启动"）
        openCrashDialog({
          version: state.version,
          reason: String(result.reason || 'Java 进程未能保持运行'),
          code: result.code,
          exitCode: result.exitCode,
          livedMs: result.livedMs,
          logTail: result.logTail,
          stderr: result.stderr,
          stdout: result.stdout,
          logPath: result.logPath,
          /* 第 63 轮：把真实 Java 异常栈与调试日志路径传给弹窗 */
          javaStack: result.javaStack,
          realErrorLog: result.realErrorLog,
          hint: result.hint,
        });
      } else if (result?.started) {
        // 启动前主进程清掉了 Fabric remap 缓存残片的话，也告诉用户一声
        if (result.remapCleanup?.removed) {
          toastInfo('已清理 Fabric 缓存残片', `清理了 ${result.remapCleanup.removed} 个 .tmp 文件，避免启动报错`);
        }
        toastOk('游戏已启动', `${state.version} · Java ${result.java || ''} · 依赖库 ${result.libraries || 0} 个`);
      }
    } catch (error) {
      toastErr('启动失败', String(error?.message || error));
    } finally {
      hooks.launch.disabled = false;
      hooks.launch.textContent = original;
    }
  }

  if (hooks.launch) cleanups.push(on(hooks.launch, 'click', launchGame));
  if (hooks.secondary) cleanups.push(on(hooks.secondary, 'click', () => shell?.navigate('game')));

  // 先渲染一次骨架（显示「正在读取本地版本…」），拿到真实数据后再渲染
  if (hooks.version) {
    hooks.version.replaceChildren(el('div', { class: 'wmc-verPill' }, [
      el('span', { class: 'wmc-verPill__label', text: '当前版本' }),
      el('b', { text: '正在读取本地版本…' }),
    ]));
  }
  await loadInstances({ silent: true });
  syncHeroText();
  renderVersionRow();

  /* ---------------------------------------------------------------- 六宫格 */
  const quickEntries = await bridge.quickEntries();
  if (hooks.quicks) {
    hooks.quicks.replaceChildren(...quickEntries.map((entry) => {
      const icon = el('span', { class: 'wmc-quick__icon' });
      icon.innerHTML = iconSvg(entry.icon, 18);
      const node = el('button', {
        class: 'wmc-quick',
        attrs: { type: 'button', title: entry.desc },
      }, [
        icon,
        el('span', { class: 'wmc-quick__name', text: entry.name }),
        el('span', { class: 'wmc-quick__desc', text: entry.desc }),
        entry.tag ? el('span', { class: 'wmc-quick__tag', text: entry.tag }) : null,
      ]);
      cleanups.push(on(node, 'click', () => {
        if (entry.action === 'health') openHealthSheet();
        else if (entry.action === 'worlds') openWorldsSheet();
        else if (shell?.getPageMeta?.(entry.id)) shell.navigate(entry.id);
        else toastInfo(entry.name, `${entry.name}会在后续任务接入`);
      }));
      return node;
    }));
  }

  /* ---------------------------------------------------------------- 推荐流 */
  const recGrid = hooks.recs ? qs(hooks.recs, '.wmc-home__recGrid') : null;
  // 「更多 XX →」的文案与跳转目标必须跟着数据类型走：
  //   展示的是模组 → 更多模组（去模组页）；展示的是游戏版本 → 更多版本（去游戏下载页）
  let recsMoreTarget = 'mod';
  function setRecsMore(kind) {
    const isVersion = kind === 'version';
    recsMoreTarget = isVersion ? 'game' : 'mod';
    if (hooks.recsMore) hooks.recsMore.textContent = isVersion ? '更多版本 →' : '更多模组 →';
  }
  if (hooks.recsMore) cleanups.push(on(hooks.recsMore, 'click', () => shell?.navigate(recsMoreTarget)));

  if (recGrid) {
    let items = [];
    try {
      items = await bridge.recommended(4);
    } catch (error) {
      items = [];
      // 不再弹红字吓人：下面会走「真实版本推荐 / 优雅占位」两条兜底
      console.warn('[WMC] 资源目录不可用：', error?.message || error);
    }

    if (items?.length) {
      setRecsMore('mod');
      recGrid.replaceChildren(...items.map((item) => {
        const handle = createResourceCard(item, {
          coverSkeletonMs: bridge.mode === 'mock' ? COVER_SKELETON_MS : 0,
          compact: true,
          onOpen: (it) => toastInfo(it.title, `${it.sourceLabel} · 作者 ${it.author} · ${it.downloads.toLocaleString('zh-CN')} 次下载`),
          onDownload: async (it, h) => {
            h.getBtn.classList.add('is-busy');
            h.getBtn.textContent = '准备中…';
            try {
              await bridge.startDownload(it);
              h.node.classList.add('is-downloading');
              h.getBtn.textContent = '下载中 0%';
            } catch (error) {
              h.getBtn.classList.remove('is-busy');
              h.getBtn.textContent = '获取';
              toastErr('下载失败', String(error?.message || error));
            }
          },
        });
        cardHandles.set(item.id, handle);
        return handle.node;
      }));
    } else {
      /* 资源目录还没接入 → 用**真实的官方版本清单**做推荐（不是假数据）。
         再失败就渲染设计过的空态，绝不留大白板。 */
      setRecsMore('version');
      const fallbackCards = await buildVersionRecommend();
      recGrid.replaceChildren(...(fallbackCards.length ? fallbackCards : [buildRecommendEmpty()]));
    }
  }

  /** 兜底推荐：真实版本清单里的 最新正式版 / 最新预览版 / 一个愚人节版 */
  async function buildVersionRecommend() {
    try {
      const data = await bridge.versionsList({ limit: 8, source: 'auto' });
      const picked = [];
      const push = (item, tag) => {
        if (item && !picked.some((p) => p.id === item.id)) picked.push({ ...item, _tag: tag });
      };
      push(data?.latest?.release, '最新正式版');
      push(data?.latest?.snapshot, '最新预览版');
      for (const item of data?.items || []) {
        if (item.category === 'fools') { push(item, '愚人节版'); break; }
      }
      for (const item of data?.items || []) {
        if (picked.length >= 4) break;
        if (item.category === 'release') push(item, '稳定可选');
      }
      return picked.slice(0, 4).map((item) => {
        const installBtn = el('button', { class: 'wmc-recoVer__btn', attrs: { type: 'button' }, text: '安装' });
        const node = el('div', { class: 'wmc-recoVer' }, [
          el('div', { class: 'wmc-recoVer__tag', text: item._tag }),
          el('div', { class: 'wmc-recoVer__id', text: item.id }),
          el('div', { class: 'wmc-recoVer__meta', text: `${TAG_TEXT[item.category] || item.type || ''} · ${String(item.releaseTime || '').slice(0, 10)}` }),
          installBtn,
        ]);
        node.addEventListener('click', () => openInstallPanel({
          bridge,
          versionId: item.id,
          source: data?.source || 'auto',
          onDone: async () => {
            await loadInstances({ silent: true });
            syncHeroText();
            renderVersionRow();
          },
        }));
        return node;
      });
    } catch (error) {
      console.warn('[WMC] 版本推荐也不可用：', error?.message || error);
      return [];
    }
  }

  /** 设计过的空态（水墨占位，不是白板） */
  function buildRecommendEmpty() {
    const go = el('button', { class: 'wmc-ghostBtn wmc-ghostBtn--sm', attrs: { type: 'button' }, text: '去游戏下载' });
    go.addEventListener('click', () => shell?.navigate('game'));
    const retry = el('button', { class: 'wmc-ghostBtn wmc-ghostBtn--sm', attrs: { type: 'button' }, text: '重试' });
    retry.addEventListener('click', () => { shell?.navigate('home'); });
    return el('div', { class: 'wmc-recoEmpty' }, [
      el('div', { class: 'wmc-recoEmpty__seal', text: '荐' }),
      el('div', { class: 'wmc-recoEmpty__title', text: '推荐内容暂时取不到' }),
      el('div', { class: 'wmc-recoEmpty__hint', text: '资源目录还没接入（模组 / 整合包接口），网络也可能不通。可以先装一个游戏版本，或稍后重试。' }),
      el('div', { class: 'wmc-recoEmpty__acts' }, [go, retry]),
    ]);
  }

  // 下载进度回填（与下载中心同一套 onProgress 协议）
  cleanups.push(bridge.onProgress((payload) => {
    const handle = cardHandles.get(payload?.itemId);
    if (!handle) return;
    handle.setProgress(payload.progress ?? 0);
    if ((payload.progress ?? 0) >= 1) handle.getBtn.classList.remove('is-busy');
  }));

  /* ---------------------------------------------------------------- 水墨黄历 */
  const fortune = await bridge.fortune();
  if (hooks.almanacTitle) hooks.almanacTitle.textContent = `今日 · ${fortune.level}`;
  if (hooks.almanacDate) hooks.almanacDate.textContent = `${fortune.date} · 幸运值 ${fortune.luck}`;
  if (hooks.almanacRows) {
    const rows = [
      { key: '宜', text: fortune.good.join('，'), cls: 'wmc-almanac__val--good' },
      { key: '忌', text: fortune.bad.join('，'), cls: 'wmc-almanac__val--bad' },
    ];
    hooks.almanacRows.replaceChildren(...rows.map((row) => el('div', { class: 'wmc-almanac__row' }, [
      el('span', { class: 'wmc-almanac__key', text: row.key }),
      el('span', { class: `wmc-almanac__val ${row.cls}`, text: row.text }),
    ])));
  }
  if (hooks.almanacNote) hooks.almanacNote.textContent = fortune.note;

  /* ---------------------------------------------------------------- 信笺浮层 */
  function openSheet({ title, buildBody, hint }) {
    closeSheet();
    const sheet = el('div', {
      // 浮层挂在 <body> 上（避免被父级 overflow 裁切），因此必须自带 .wmc-scope
      // 才能继承设计令牌 —— 否则 var(--wmc-*) 全部失效，颜色会变成透明。
      class: 'wmc-sheet wmc-scope',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    });

    const closeBtn = el('button', {
      class: 'wmc-sheet__close',
      attrs: { type: 'button', 'aria-label': '关闭' },
    });
    closeBtn.innerHTML = iconSvg('close', 14);

    const body = el('div', { class: 'wmc-sheet__bd' });
    buildBody(body);

    const panel = el('div', { class: 'wmc-sheet__panel' }, [
      el('div', { class: 'wmc-sheet__hd' }, [
        el('span', { class: 'wmc-sheet__title', text: title }),
        closeBtn,
      ]),
      body,
      hint ? el('div', { class: 'wmc-sheet__hint', text: hint }) : null,
    ]);

    sheet.append(panel);
    mountPortal(sheet);           // 统一挂进全局浮层容器（层级 9999，与路由解耦）
    // 下一帧再加 is-open，保证过渡动画真的播起来
    // 强制 reflow 后再加 is-open：不依赖 rAF（后台窗口也能正常展开）
    void sheet.offsetHeight;
    sheet.classList.add('is-open');

    const onKey = (event) => { if (event.key === 'Escape') closeSheet(); };
    document.addEventListener('keydown', onKey);
    const offMask = on(sheet, 'mousedown', (event) => { if (event.target === sheet) closeSheet(); });
    const offClose = on(closeBtn, 'click', closeSheet);

    openSheetClose = () => {
      offMask();
      offClose();
      document.removeEventListener('keydown', onKey);
      sheet.classList.remove('is-open');
      setTimeout(() => sheet.remove(), SHEET_ANIM_MS);
      openSheetClose = null;
    };
    closeBtn.focus?.();
    return sheet;
  }

  function closeSheet() {
    if (openSheetClose) openSheetClose();
  }

  /* ---- 特色功能一：环境体检 ---- */
  function openHealthSheet() {
    const report = buildHealthReport({ config, system, javaList });
    openSheet({
      title: '环境体检',
      hint: '体检只做只读检测，不会修改任何文件。Java 与内存为实时读取的真实数据；依赖清单会在任务 2 接入版本库后逐项校验。',
      buildBody(body) {
        const wrap = el('div', { class: 'wmc-health' });
        wrap.append(...report.rows.map((row) => el('div', { class: 'wmc-health__row' }, [
          el('span', { class: 'wmc-health__key', text: row.key }),
          el('span', {
            class: `wmc-health__val${row.level === 'ok' ? ' wmc-health__val--ok' : ''}${row.level === 'warn' ? ' wmc-health__val--warn' : ''}`,
            text: row.value,
          }),
          el('span', {
            class: `wmc-health__dot${row.level === 'warn' ? ' wmc-health__dot--warn' : ''}`,
            attrs: { 'aria-hidden': 'true' },
          }),
        ])));
        body.append(wrap);
        if (report.warn === 0) toastOk('体检完成', '一切正常，可以放心开新档');
        else toastInfo('体检完成', `有 ${report.warn} 项需要处理`);
      },
    });
  }

  /* ---- 特色功能二：存档速览 ---- */
  function openWorldsSheet() {
    openSheet({
      title: '存档速览',
      hint: '数据来自 .minecraft/saves：按 level.dat 的最后游玩时间排序取最近 3 个世界；没有存档时这里会明确显示「暂无游玩记录」。',
      buildBody(body) {
        const list = el('div', { class: 'wmc-worlds' });
        list.append(el('div', { class: 'wmc-sheet__hint', text: '正在读取存档…' }));
        body.append(list);

        bridge.recentWorlds(3).then((worlds) => {
          if (!worlds?.length) {
            list.replaceChildren(el('div', { class: 'wmc-worlds__empty', text: '暂无游玩记录' }));
            return;
          }
          list.replaceChildren(...worlds.map((world) => {
            const icon = el('span', { class: 'wmc-world__icon', attrs: { 'aria-hidden': 'true' } });
            icon.innerHTML = iconSvg('map', 18);
            const meta = [
              world.version, world.lastPlayed,
              world.playtime ? `游玩 ${world.playtime}` : null,
              world.sizeBytes ? formatBytes(world.sizeBytes) : null,
            ].filter(Boolean).join(' · ');

            const act = el('button', { class: 'wmc-world__act', attrs: { type: 'button' }, text: '打开目录' });
            act.addEventListener('click', async () => {
              if (!world.dir) {
                toastInfo('打开目录', '接入主进程后会直接打开该存档所在文件夹');
                return;
              }
              const done = await bridge.openPath(world.dir);
              if (!done) toastErr('打开失败', world.dir);
            });

            return el('div', { class: 'wmc-world' }, [
              icon,
              el('div', {}, [
                el('div', { class: 'wmc-world__name', text: world.name }),
                el('div', { class: 'wmc-world__meta', text: meta || '—' }),
              ]),
              act,
            ]);
          }));
        }).catch((error) => {
          list.replaceChildren(el('div', { class: 'wmc-sheet__hint', text: `读取存档失败：${error?.message || error}` }));
        });
      },
    });
  }

  /* ---------------------------------------------------------------- 卸载 */
  return {
    destroy() {
      closeSheet();
      cleanups.forEach((fn) => fn());
      cleanups.length = 0;
      cardHandles.clear();
      if (hooks.quicks) hooks.quicks.replaceChildren();
      if (recGrid) recGrid.replaceChildren();
    },
  };
}