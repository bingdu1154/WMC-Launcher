/**
 * WMC · 全局外壳
 * ---------------------------------------------------------------------------
 * 职责：
 *   · 左侧导航（分组 / 选中态金边 / MOD·PACK 角标 / 左下角用户组件）
 *   · 顶部栏（两行页目标题 + 搜索 + 设置齿轮 + 窗口按钮）
 *   · 页面路由（注册 + 懒挂载 + 卸载清理），未实现的页面自动落到占位卡
 *
 * 用法：
 *   const shell = createShell(document.querySelector('[data-wmc-app]'), { bridge });
 *   shell.addPage('home', (host) => mountHome(host, { bridge, shell }));
 *   await shell.navigate('home');
 */
import { el, iconSvg, on, qs, qsa, applySkinHead } from './wmc-dom.js';
import { t, getLocale, onLocaleChange, applyI18n } from './i18n.js';
import { applyLocaleDom } from './wmc-i18n-dom.js';
import { toastInfo, toastErr } from './wmc-toast.js';

/* ============================================================================
   导航结构（任务 1 定稿；任务 2~5 只往里加 id 对应的页面实现）
   ========================================================================== */

export const NAV_GROUPS = [
  {
    title: '开始', i18n: 'nav.groupStart',
    items: [
      { id: 'home', en: 'DASHBOARD', cn: '首页', i18n: 'nav.home', icon: 'home' },
      { id: 'game', en: 'GAME', cn: '游戏下载', i18n: 'nav.game', icon: 'download' },
    ],
  },
  {
    title: '游戏管理', i18n: 'nav.groupGame',
    items: [
      // 实例管理：管理已安装的版本与版本隔离
      { id: 'instances', en: 'INSTANCES', cn: '实例管理', i18n: 'nav.instances', icon: 'layers' },
      { id: 'saves', en: 'SAVES', cn: '存档管理', i18n: 'nav.saves', icon: 'folder', badge: 'SAVES' },
      // 工具箱：常用维护操作（第 217 轮）
      { id: 'tools', en: 'TOOLBOX', cn: '工具箱', icon: 'wrench' },
      // 联机大厅：接入陶瓦联机（本地 HTTP API）
      { id: 'multiplayer', en: 'MULTIPLAYER', cn: '联机大厅', i18n: 'nav.multiplayer', icon: 'users' },
    ],
  },
  {
    title: '资源中心', i18n: 'nav.groupResource',
    items: [
      { id: 'mod', en: 'MODS', cn: '模组下载', i18n: 'nav.mod', icon: 'cube', badge: 'MOD' },
      { id: 'modpack', en: 'MODPACKS', cn: '整合包下载', i18n: 'nav.modpack', icon: 'pack', badge: 'PACK' },
      { id: 'resourcepack', en: 'TEXTURES', cn: '资源包下载', i18n: 'nav.resourcepack', icon: 'palette', badge: 'RP' },
      { id: 'shader', en: 'SHADERS', cn: '光影下载', i18n: 'nav.shader', icon: 'shader', badge: 'SHADER' },
      { id: 'map', en: 'MAPS', cn: '地图下载', i18n: 'nav.map', icon: 'map', badge: 'MAP' },
      { id: 'datapack', en: 'DATAPACKS', cn: '数据包下载', i18n: 'nav.datapack', icon: 'book', badge: 'DATA' },
      { id: 'plugin', en: 'PLUGINS', cn: '服务器插件', i18n: 'nav.plugin', icon: 'plug', badge: 'PLUGIN' },
    ],
  },
  {
    title: '系统', i18n: 'nav.groupSystem',
    items: [
      { id: 'account', en: 'ACCOUNT', cn: '账户中心', i18n: 'nav.account', icon: 'user' },
      // Java 与运行环境：Java 检测 / 内存分配 / 下载源 / 游戏目录
      { id: 'runtime', en: 'RUNTIME', cn: 'Java 与运行环境', i18n: 'nav.runtime', icon: 'cpu' },
      { id: 'settings', en: 'SETTINGS', cn: '启动器设置', i18n: 'nav.settings', icon: 'gear' },
    ],
  },
];

/** id → 页面元信息（标题两行 / 图标 / 分组） */
export const PAGE_META = Object.fromEntries(
  NAV_GROUPS.flatMap((group) => group.items.map((item) => [item.id, { ...item, group: group.title }])),
);

/* ★ 第 110 轮：版本设置是「实例管理」里的子页面，不在左侧导航里，
   但 navigate() 需要 PAGE_META 有条目才肯切过去 —— 单独注册。 */
PAGE_META['instance-settings'] = {
  id: 'instance-settings',
  en: 'VERSION SETTINGS',
  cn: '版本设置',
  group: '游戏管理',
  hidden: true,   // 不渲染到左侧导航
};

/** 未实现页面的说明（点击菜单后主区域显示的两行标题 + 说明卡） */
const PENDING = {
  game: { task: '任务 2', icon: '🪶', text: '游戏下载：接入 Mojang 版本清单（走 BMCLAPI 镜像），提供版本号 / 正式版·快照标签 / 发布时间 / 朱砂红「安装」按钮的极简列表。数据为真实接口，不使用假数据。' },
  instances: { task: '任务 2', icon: '🗂', text: '实例管理：列出已安装的版本与加载器（Forge / Fabric / NeoForge），支持版本隔离目录、复制 / 删除 / 重命名实例，以及为每个实例单独配置内存与 Java。' },
  tools: { task: '任务 2', icon: '🧰', text: '工具箱：打开游戏/版本目录、查看运行环境与 Java 信息、清理图标缓存，均为不动游戏本体的维护操作。' },
  saves: { task: '任务 2', icon: '📁', text: '存档管理：读取 .minecraft/saves，展示世界名称 / 版本 / 最后游玩时间 / 体积，支持备份为 zip、导入与打开目录。' },
  mod: { task: '任务 3', icon: '🧩', text: '模组下载：顶部筛选栏（CurseForge / Modrinth 数据源切换 + 圆角搜索框 + 全部版本 / 全部加载器 / 综合排序三个自定义下拉），下方 3~4 列卡片流，点击「获取」显示真实下载进度。' },
  modpack: { task: '任务 3', icon: '📦', text: '整合包下载：与模组下载共用卡片流与筛选栏，额外提供「一键安装到新版本」入口。' },
  resourcepack: { task: '任务 3', icon: '🎨', text: '资源包下载：按分辨率 / 风格筛选，支持预览图与「获取」。' },
  shader: { task: '任务 3', icon: '🌅', text: '光影下载：列出支持 Iris / OptiFine 的光影包，标注需要的加载器与性能开销。' },
  map: { task: '任务 3', icon: '🗺', text: '地图下载：按玩法 / 规模筛选冒险与建筑地图，支持下载后直接放入 saves。' },
  datapack: { task: '任务 3', icon: '📜', text: '数据包下载：按版本筛选配方 / 进度 / 地形类数据包，可指定放入某个世界。' },
  plugin: { task: '任务 3', icon: '🔌', text: '服务器插件：面向 Paper / Spigot / Fabric 服务端的插件检索与下载，标注兼容的服务端与版本。' },
  account: { task: '任务 5', icon: '👤', text: '账户中心：管理微软正版与离线账号，切换当前账号、查看皮肤与披风预览、修改昵称。' },
  runtime: { task: '任务 4', icon: '⚙', text: 'Java 与运行环境：Java 检测与手动指定、内存分配、下载源选择、游戏目录设置，状态用青玉 / 朱砂两色提示。' },
  settings: { task: '任务 4', icon: '⚙', text: '启动器设置：下载设置（国风下拉 + 线程数）/ 游戏行为（版本隔离、启动后隐藏启动器）/ 启动器外观（宣纸白·水墨黑 + 自定义背景图），所有修改实时写入 config.json。' },
};

/* ============================================================================
   外壳
   ========================================================================== */

export function createShell(root, options = {}) {
  if (!root) throw new Error('createShell: 缺少根节点');
  const bridge = options.bridge || null;

  const hooks = {
    menu: qs(root, '[data-wmc-nav-menu]'),
    titleEn: qs(root, '[data-wmc-title-en]'),
    titleCn: qs(root, '[data-wmc-title-cn]'),
    pageHost: qs(root, '[data-wmc-page-host]'),
    /* 第 111 轮：顶部全局搜索框已按用户要求删除 */
    gear: qs(root, '[data-wmc-gear]'),
    user: qs(root, '[data-wmc-user]'),
    userName: qs(root, '[data-wmc-user-name]'),
    userState: qs(root, '[data-wmc-user-state]'),
    userVersion: qs(root, '[data-wmc-user-version]'),
    userAvatar: qs(root, '[data-wmc-user-avatar]'),
    /* [第 141 轮] 导航栏最下面的反馈按钮 */
    feedback: qs(root, '[data-wmc-feedback]'),
    feedbackIcon: qs(root, '[data-wmc-feedback-icon]'),
    navToggle: qs(root, '[data-wmc-nav-toggle]'),
  };
  if (!hooks.menu) throw new Error('createShell: 缺少 [data-wmc-nav-menu]');

  /* ★ 第 215 轮（图 1 / 参考 VersePc2）：简约导航 = 折叠按钮 + 向下抽出。
     点按钮开合；点了导航项自动收回（对应「导航栏单击自动收回」偏好）。 */
  (function bindNavDrawer() {
    const scope = root.closest('.wmc-scope') || document.querySelector('.wmc-scope');
    if (!scope || !hooks.navToggle) return;
    const sync = (open) => {
      scope.classList.toggle('is-nav-open', open);
      /* 同时挂到 <html>：它不会被页面重绘替换，作为唯一可靠的状态源 */
      document.body.classList.toggle('wmc-nav-open', open);
      hooks.navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      /* 直接写内联样式：实测 CSS 层叠会被页面其它规则压住（opacity 一直是 0），
         内联 + !important 优先级最高，行为确定。 */
      const nav = scope.querySelector('.wmc-app__nav');
      if (!nav) return;
      if (!scope.classList.contains('is-nav-compact')) {
        nav.style.removeProperty('transform');
        nav.style.removeProperty('opacity');
        nav.style.removeProperty('pointer-events');
        return;
      }
      /* 直接作用于文档里所有导航节点：不再依赖 scope 引用的正确性
         （实测用捕获的 scope 查询有时拿不到节点，导致状态不生效） */
      const paint = () => {
        try { window.__wmcApplyNavLayout && window.__wmcApplyNavLayout(scope.classList.contains('is-nav-open')); } catch { /* 忽略 */ }
        const isOpen = scope.classList.contains('is-nav-open');
        const compact = scope.classList.contains('is-nav-compact');
        const nodes = document.querySelectorAll('.wmc-app__nav');
        nodes.forEach((el) => {
          if (!compact) {
            el.style.removeProperty('display');
            el.style.removeProperty('transform');
            el.style.removeProperty('opacity');
            el.style.removeProperty('pointer-events');
            return;
          }
          el.style.setProperty('transform', isOpen ? 'translateY(0)' : 'translateY(-14px)', 'important');
          el.style.setProperty('opacity', isOpen ? '1' : '0', 'important');
          el.style.setProperty('pointer-events', isOpen ? 'auto' : 'none', 'important');
        });
      };
      paint();
      /* 页面重绘可能替换掉导航节点，随后几个时间点再补，避免状态被重置 */
      requestAnimationFrame(paint);
      setTimeout(paint, 120);
      setTimeout(paint, 420);
    };
    hooks.navToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      sync(!scope.classList.contains('is-nav-open'));
    });
    /* 点导航项后收回 */
    document.addEventListener('click', (e) => {
      const item = e.target && e.target.closest ? e.target.closest('.wmc-nav__item') : null;
      if (!item) return;
      let auto = false;
      try {
        const p = JSON.parse(localStorage.getItem('wmc-prefs-v1') || '{}');
        auto = p.navAutoCollapse === true;
      } catch { auto = false; }
      if (auto || scope.classList.contains('is-nav-open')) sync(false);
    });
    /* 点空白处也收回 */
    document.addEventListener('click', (e) => {
      if (!scope.classList.contains('is-nav-open')) return;
      if (e.target && e.target.closest && e.target.closest('.wmc-app__nav, .wmc-navToggle')) return;
      sync(false);
    });
    /* 离开简约模式时复位 */
    window.addEventListener('wmc:navigate', () => {
      if (!scope.classList.contains('is-nav-compact')) sync(false);
    });
  })();
  if (!hooks.pageHost) throw new Error('createShell: 缺少 [data-wmc-page-host]');

  const pages = new Map();
  const cleanups = [];
  const navButtons = new Map();
  let currentId = null;
  let currentHandle = null;
  let windowHintShown = false;

  /* ---------------------------------------------------------------- 导航渲染 */
  function renderNav() {
    const frag = document.createDocumentFragment();
    for (const group of NAV_GROUPS) {
      frag.append(el('div', {
        class: 'wmc-nav__group',
        text: group.i18n ? t(group.i18n) : group.title,
      }));
      for (const item of group.items) {
        const icon = el('span', { class: 'wmc-nav__icon' });
        icon.innerHTML = iconSvg(item.icon, 17);
        const button = el('button', {
          class: 'wmc-nav__item',
          attrs: { type: 'button', 'aria-label': item.i18n ? t(item.i18n) : item.cn },
          dataset: { nav: item.id },
        }, [
          icon,
          el('span', { class: 'wmc-nav__label', text: item.i18n ? t(item.i18n) : item.cn }),
          item.badge ? el('span', { class: 'wmc-nav__badge', text: item.badge }) : null,
        ]);
        navButtons.set(item.id, button);
        frag.append(button);
      }
    }
    hooks.menu.replaceChildren(frag);
  }

  /* ---------------------------------------------------------------- 路由 */
  function addPage(id, mount) {
    pages.set(id, mount);
  }

  /** 生成「任务未开始」的说明卡 */
  function placeholder(info) {
    return el('div', { class: 'wmc-placeholder' }, [
      el('div', { class: 'wmc-placeholder__icon', text: info.icon || '🪶' }),
      el('div', { class: 'wmc-placeholder__title', text: `${info.task} 待开发` }),
      el('div', { class: 'wmc-placeholder__text', text: info.text || '' }),
    ]);
  }

  /* ★ 第 110 轮：navigate 支持 params（版本设置子页需要知道是哪个实例） */
  let currentParams = {};

  async function navigate(id, params) {
    const meta = PAGE_META[id];
    currentParams = params || {};
    if (!meta) return null;

    // 卸载上一个页面
    if (typeof currentHandle === 'function') {
      try { currentHandle(); } catch { /* 卸载失败不影响切换 */ }
    }
    currentHandle = null;

    currentId = id;
    navButtons.forEach((button, key) => {
      const active = key === id;
      button.classList.toggle('wmc-nav__item--active', active);
      button.setAttribute('aria-current', active ? 'page' : 'false');
    });
    if (hooks.titleEn) hooks.titleEn.textContent = meta.en;
    /* 第 115 轮：标题走语言包；英文小标题在各语言下都保留（装饰性） */
    const titleKey = meta.i18n ? ('page.' + meta.id + '.title') : '';
    if (hooks.titleCn) hooks.titleCn.textContent = titleKey ? t(titleKey) : meta.cn;

    hooks.pageHost.replaceChildren();
    /* ★ 第 192 轮（用户要求）：每次切页都播一次进入动画。
       先摘掉类、强制重排，再挂上 —— 否则同一个元素上的 animation
       不会重新播放（浏览器认为它已经在播了）。 */
    hooks.pageHost.classList.remove('wmc-pageIn');
    void hooks.pageHost.offsetWidth;
    hooks.pageHost.classList.add('wmc-pageIn');

    /* ★ 第 202 轮（用户要求）：列表逐条弹出。
       页面里列表容器类名不统一（sv__list / rc__grid / inst__list …），
       这里统一给「名字里带 __list 或 __grid 的容器」挂 .wmc-stagger。
       先摘再挂 + 强制重排，保证每次进页都重新播一遍。 */
    requestAnimationFrame(() => {
      /* ★ 第 210 轮（用户要求「每个页面都要有过渡动画」）：
         整页进入动画原来只挂在 pageHost 上，页面自己的 .wmc-page 不透明底会盖住它，
         看起来像"没动画"。这里给页面本体也挂一次，保证每页都能看到淡入上浮。 */
      const pageEl = hooks.pageHost.querySelector('.wmc-page');
      if (pageEl) {
        pageEl.classList.remove('wmc-pageIn');
        void pageEl.offsetWidth;
        pageEl.classList.add('wmc-pageIn');
      }

      hooks.pageHost.querySelectorAll('[class*="__list"], [class*="__grid"]').forEach((node) => {
        /* 只处理有直接子元素的容器，空列表不用动 */
        if (!node.firstElementChild) return;
        node.classList.remove('wmc-stagger');
        void node.offsetWidth;
        node.classList.add('wmc-stagger');
      });
    });
    if (pages.has(id)) {
      const result = pages.get(id)(hooks.pageHost, api, currentParams);
      currentHandle = typeof result === 'function' ? result : (result?.destroy ?? null);
      /* 页面内容是异步渲染的，先套一遍；各页数据到位后还会再调一次 settleI18n */
      scheduleI18n();
    } else {
      hooks.pageHost.append(placeholder(PENDING[id] || { task: '后续任务', text: '该页面尚未实现。' }));
    }
    /* ★ 第 210 轮：导航完成后广播一次，让「自定义标题」等装饰模块重新套用。
       否则首页重绘会把用户自定义的标题覆盖回 WMC，必须重启才生效（用户实测）。 */
    try {
      window.dispatchEvent(new CustomEvent('wmc:navigate', { detail: { id } }));
    } catch { /* 忽略 */ }

    return currentId;
  }

  /* ---------------------------------------------------------------- 交互 */
  cleanups.push(on(hooks.menu, 'click', (event) => {
    const button = event.target.closest?.('[data-nav]');
    if (button?.dataset.nav) navigate(button.dataset.nav);
  }));

  // 顶部栏：设置齿轮（全局搜索框已按用户要求删除，各页面用自带搜索）
  cleanups.push(on(hooks.gear, 'click', () => navigate('settings')));

  // 窗口按钮：接 Electron 主进程；纯浏览器预览时只提示一次
  const windowActions = { minimize: 'minimize', maximize: 'maximize', close: 'close' };
  for (const button of qsa(root, '[data-wmc-win]')) {
    cleanups.push(on(button, 'click', async () => {
      const action = windowActions[button.dataset.wmcWin];
      if (!action) return;
      const controls = bridge?.windowControls;
      if (bridge?.mode === 'ipc' && controls) {
        try { await controls[action](); return; } catch (error) { toastErr('窗口操作失败', String(error?.message || error)); return; }
      }
      if (!windowHintShown) {
        windowHintShown = true;
        toastInfo('窗口按钮已就绪', '已接好 bridge.windowControls；在浏览器预览里不会真的最小化/关闭，装进 Electron 后即生效。');
      }
    }));
  }

  // 左下角用户组件 → 账户中心（微软正版登录 / 离线 / 皮肤预览）
  cleanups.push(on(hooks.user, 'click', async () => {
    if (typeof options.onUserClick === 'function') { options.onUserClick(); return; }
    try {
      const { openAccountCenter } = await import('./wmc-account.js');
      openAccountCenter({
        bridge,
        /* ★ 第 100 轮修复：切换账号后必须**重新从主进程拉一次**再刷新。
           旧代码直接 updateUser(account)，而 account 是账户中心里可能已经过期的快照
           （比如刚切到离线槽位时，账户中心手里的还是旧的正版账号），
           于是导航栏永远显示「冒险者」。
           用 loadAccount() 走完整链路：account.get → updateUser。 */
        onChanged: () => { loadAccount(); },
      });
    } catch (error) {
      toastErr('打开账户中心失败', String(error?.message || error));
    }
  }));

  /* ======================================================================
     [第 141 轮] 导航栏最下面「反馈与建议」
     真实动作：打开反馈面板，把反馈连同环境诊断写成 markdown 落盘。
     ====================================================================== */
  if (hooks.feedbackIcon) {
    try { hooks.feedbackIcon.innerHTML = iconSvg('chat'); } catch { /* 忽略 */ }
  }
  if (hooks.feedback) {
    cleanups.push(on(hooks.feedback, 'click', async () => {
      try {
        const { openFeedbackPanel } = await import('./wmc-feedback.js');
        openFeedbackPanel({ bridge });
      } catch (error) {
        toastErr('打开反馈面板失败', String(error?.message || error));
      }
    }));
  }

  /* ---------------------------------------------------------------- 用户信息 */
  function updateUser(account, version) {
    const name = account?.name || '冒险者';
    if (hooks.userName) hooks.userName.textContent = name;
    if (hooks.userState) {
      const online = account?.online === true;
      const label = account?.typeLabel || (online ? '正版登录' : '离线登录');
      hooks.userState.replaceChildren(
        el('span', { class: `wmc-nav__dot${online ? '' : ' wmc-nav__dot--offline'}` }),
        el('span', { text: label }),
      );
    }
    /* ═══════════════════════════════════════════════════════════════════
       ★ 第 100 轮修复（用户反馈：换了名字导航栏还是「冒险者」、没皮肤）
       旧代码的问题：
         · 有 skinUrl 时只设 backgroundImage，**没有清掉 textContent**，
           文字和皮肤图叠在一起 → 看起来还是字母
         · 没设 background-size / position → 皮肤贴图平铺，糊成一片
           （皮肤是 64x64，头部在左上 8x8，要放大 8 倍并偏移到头部区域）
         · 切换账号后旧的 backgroundImage 不会被清掉（没有账号时仍显示旧皮肤）
       ═══════════════════════════════════════════════════════════════ */
    if (hooks.userAvatar) {
      /* ★ 第 110 轮：改用 applySkinHead 按容器实际像素裁切。
         旧的 CSS 百分比（800% / -14.29%）在 36px 小头像上只露出左上角一块。 */
      const skinUrl = account?.skinUrl;
      hooks.userAvatar.replaceChildren();
      hooks.userAvatar.style.backgroundImage = '';
      hooks.userAvatar.classList.remove('wmc-nav__avatar--skin');
      if (skinUrl) hooks.userAvatar.classList.add('wmc-nav__avatar--skin');
      applySkinHead(hooks.userAvatar, skinUrl, account?.avatarGlyph || name.charAt(0) || 'W');
      hooks.userAvatar.title = name;
    }
    if (hooks.userVersion) {
      hooks.userVersion.textContent = `WMC · v${version || '1.0.0'}`;
    }
  }

  async function loadAccount() {
    if (!bridge) return null;
    try {
      const [account, system] = await Promise.all([bridge.account(), bridge.systemInfo()]);
      updateUser(account, system?.launcherVersion);
      return account;
    } catch (error) {
      toastErr('读取账号失败', String(error?.message || error));
      return null;
    }
  }

  const api = {
    navigate,
    addPage,
    getId: () => currentId,
    getPageMeta: (id) => PAGE_META[id],
    placeholder,
    updateUser,
    loadAccount,
    /** 供页面调用：把标题临时改成别的两行文案（例如子标签页） */
    setTitle(en, cn) {
      if (hooks.titleEn) hooks.titleEn.textContent = en;
      if (hooks.titleCn) hooks.titleCn.textContent = cn;
    },
    destroy() {
      cleanups.forEach((fn) => fn());
      cleanups.length = 0;
      if (typeof currentHandle === 'function') currentHandle();
      hooks.pageHost.replaceChildren();
      hooks.menu.replaceChildren();
      navButtons.clear();
      pages.clear();
    },
  };

  /* ★ 第 115 轮：语言切换时重绘导航与页面标题。
     页面内容是各页面自己渲染的 —— 它们各自订阅 onLocaleChange。 */
  /* 英文模式下的 DOM 文案替换：同步执行 + 延迟补一次（页面异步渲染完才齐） */
  function scheduleI18n() {
    const run = () => applyLocaleDom(getLocale());
    run();
    /* 页面数据是异步回来的，分几个时间点补一遍（MutationObserver 也会兜底） */
    setTimeout(run, 120);
    setTimeout(run, 600);
    setTimeout(run, 1600);
  }

  const offLocale = onLocaleChange(() => {
    /* 先还原成中文原文，再按新语言重绘 + 翻译，避免英文叠英文 */
    applyLocaleDom('zh-CN');
    renderNav();
    const metaNow = PAGE_META[currentId];
    if (metaNow) {
      const titleKey = metaNow.i18n ? ('page.' + metaNow.id + '.title') : '';
      if (hooks.titleCn) hooks.titleCn.textContent = titleKey ? t(titleKey) : metaNow.cn;
    }
    applyI18n(document);
    /* 让当前页面重新挂载一次，拿到新语言下的文案 */
    if (currentId) {
      try { navigate(currentId, currentParams); } catch { /* 忽略 */ }
    }
    scheduleI18n();
  });
  cleanups.push(offLocale);

  renderNav();
  loadAccount();
  return api;
}