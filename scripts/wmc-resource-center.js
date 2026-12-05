/**
 * WMC 启动器 · 资源中心
 * ---------------------------------------------------------------------------
 * 七个页面（模组/整合包/资源包/光影/地图/数据包/插件）共用这一套实现。
 *
 * 界面结构（对照参考图重做）：
 *   ┌ 列表行 ────────────────────────────────────────────┐
 *   │ [图标] 标题 · by 作者          中文标签             │
 *   │        简介（两行截断）                             │
 *   │        ◷ 支持版本   ↓ 下载量   ↑ 更新时间   ◉ 来源   │
 *   └────────────────────────────────────────────────────┘
 *       ↓ 点击整行
 *   ┌ 详情面板（盖住列表）────────────────────────────────┐
 *   │ [图标] 标题 / 简介 / 下载量 / 来源                   │
 *   │ [转到官网] [复制名称]                                │
 *   │ 版本胶囊条：全部 26.4 26.3 26.2 1.21 1.20 …          │
 *   │ ▼ 26.3  (3 个版本)          ← 折叠组                 │
 *   │     v1.2.3 · 正式版 · ↓12万 · [下载]                 │
 *   └────────────────────────────────────────────────────┘
 *
 * 数据：Modrinth（图标 CDN 已放开 CSP）；CurseForge 走 cfwidget 只读接口兜底。
 */
import { createSelect } from './wmc-custom-select.js';
import { el, on } from './wmc-dom.js';
import { t, formatCount as i18nCount, onLocaleChange } from './i18n.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';
import { getDownloadTask, taskKeys, watchDownloadTasks } from './wmc-download-registry.js';

const SORT_OPTIONS = [
  { key: 'relevance', label: '综合排序' },
  { key: 'downloads', label: '下载最多' },
  { key: 'follows', label: '关注最多' },
  { key: 'newest', label: '最近发布' },
  { key: 'updated', label: '最近更新' },
];

const LOADER_OPTIONS = [
  { key: '', label: '全部加载器' },
  { key: 'fabric', label: 'Fabric' },
  { key: 'forge', label: 'Forge' },
  { key: 'neoforge', label: 'NeoForge' },
  { key: 'quilt', label: 'Quilt' },
];

/** 每类资源的展示差异 */
/* ★ 第 115 轮（用户要求）：所有文案走语言包。
   cn / hint 用 getter —— 语言切换后重新渲染即可生效，
   不用重建整个模块。 */
const META = {
  mod: {
    get cn() { return t('rc.catMod'); },
    get hint() { return t('rc.hintMod'); },
    en: 'MODS', showLoader: true,
  },
  modpack: {
    get cn() { return t('rc.catModpack'); },
    get hint() { return t('rc.hintModpack'); },
    en: 'MODPACKS', showLoader: true,
  },
  resourcepack: {
    get cn() { return t('rc.catResourcepack'); },
    get hint() { return t('rc.hintResourcepack'); },
    en: 'RESOURCEPACKS', showLoader: false,
  },
  shader: {
    get cn() { return t('rc.catShader'); },
    get hint() { return t('rc.hintShader'); },
    en: 'SHADERS', showLoader: false,
  },
  map: {
    get cn() { return t('rc.catMap'); },
    get hint() { return t('rc.hintMap'); },
    en: 'MAPS', showLoader: false,
  },
  datapack: {
    get cn() { return t('rc.catDatapack'); },
    get hint() { return t('rc.hintDatapack'); },
    en: 'DATAPACKS', showLoader: false,
  },
  plugin: {
    get cn() { return t('rc.catPlugin'); },
    get hint() { return t('rc.hintPlugin'); },
    en: 'PLUGINS', showLoader: false,
  },
};

/* 第 115 轮：数字单位跟着语言走（中文 万/亿，英文 K/M/B） */
function formatCount(n) {
  return i18nCount(n);
}


function formatBytes(bytes) {
  const v = Number(bytes) || 0;
  if (v >= 1048576) return `${(v / 1048576).toFixed(1)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${v} B`;
}

/** 相对时间："16 小时前" / "3 天前" */
function relativeTime(iso) {
  const t = new Date(iso).getTime();
  if (!t || Number.isNaN(t)) return '';
  const diff = Date.now() - t;
  if (diff < 0) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.max(1, Math.floor(diff / 60000))} 分钟前`;
  if (diff < 86400 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 30 * 86400 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  if (diff < 365 * 86400 * 1000) return `${Math.floor(diff / (30 * 86400000))} 个月前`;
  return `${Math.floor(diff / (365 * 86400000))} 年前`;
}

/** 图标块：有图就显示图，没有就用首字 + 类别配色 */
function makeIcon(item, size = 'normal') {
  const box = el('div', { class: `wmc-rc__icon${size === 'large' ? ' wmc-rc__icon--lg' : ''}` });
  if (item.iconUrl) {
    const img = el('img', { attrs: { src: item.iconUrl, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' } });
    /* 加载失败就退回首字，绝不显示破图 */
    img.addEventListener('error', () => {
      img.remove();
      box.textContent = String(item.title || '?').charAt(0).toUpperCase();
    });
    box.append(img);
  } else {
    box.textContent = String(item.title || '?').charAt(0).toUpperCase();
  }
  return box;
}

/**
 * 挂载资源中心
 * @param {HTMLElement} host
 * @param {{bridge:object, category:string, instance?:{mcVersion,loader}}} options
 */
export function mountResourceCenter(host, options = {}) {
  /* ★ 第 116 轮：支持从版本设置页跳过来并自动打开某个项目详情
     （右键「打开下载页面」用这个） */
  const { bridge, category = 'mod', instance = null, params = {}, shell = null } = options;
  const meta = META[category] || META.mod;

  const state = {
    query: '',
    /* ★ 第 114 轮：资源来源（all / modrinth / curseforge） */
    source: 'all',
    sort: 'relevance',
    /* ★ 第 100 轮：不再默认跟随「实例」——
       用户明确要求「在模组页面自己选加载器和版本」。
       instance 参数保留但只用于详情面板的「匹配当前实例」提示。 */
    loader: '',
    gameVersion: '',
    /* ★ 第 101 轮：下载目标实例（用户可选），空 = 用启动器当前选中的 */
    /* [第 158 轮] 之前这里写死空串，那么从版本设置跳过来时
       params.instanceId 根本没被读进来 —— 返回按钮的显示条件永远是假，
       所以「关闭下载页回版本设置」一直不生效。 */
    instanceId: String(params.instanceId || ''),
    /* [第 173 轮] 用户要求：从版本设置打开某个模组时，
       **关闭那个模组的详情**才回版本设置，而不是在列表页放一个返回按钮。
       这里记住「是不是深链进来的」，closeDetail 据此决定去哪。 */
    cameFromInstance: Boolean(params.instanceId && params.openDetail),
    /* [第 177 轮] 用户要求（图1）：从详情里点开前置，
       关掉前置要回到「需要这个前置的那个模组」，而不是一路退到版本设置。
       这里用一个栈记住打开顺序。 */
    detailStack: [],
    /* 一次性默认展开目标（渲染时消费掉） */
    autoExpandGv: '',
    /* 来源实例对象：返回版本设置时一起带上，否则那页字段全是空 */
    instanceItem: params.instance || null,
    /* 返回时回到哪个标签：模组页 → mods，资源包 → resourcepacks，光影 → shaderpacks */
    returnTab: params.instanceId
      ? (category === 'mod' ? 'mods'
        : (category === 'resourcepack' ? 'resourcepacks'
          : (category === 'shader' ? 'shaderpacks' : 'overview')))
      : '',
    instances: [],
    targetInfo: null,      // { dir, label, instanceLabel, sub, exists }
    /* ★ 第 113 轮根因修复：page 是 0-based（goPage/renderPager 都按 0 处理），
       初始值写成 1 会导致「打开列表显示第 1 页、分页条高亮第 2 页」。 */
    page: 0,
    pageSize: 40,   // [第 156 轮] 用户要求一页多显示一些（模仿 PCL2）
    total: 0,
    items: [],
    loading: false,
    error: '',
    /* 详情面板 */
    detail: null,            // 当前打开的项目
    detailVersions: null,    // { total, groups, availableGameVersions }
    detailLoading: false,
    detailError: '',
    detailDeps: [],       // 前置依赖的项目信息（渲染前已查好）
    versionFilter: '',       // 详情里的 mc 版本胶囊
    showSnapshots: false,    // 是否显示快照版组
    expandedGroups: new Set(),
    installingKey: '',       // `${projectId}::${fileUrl}`
    progress: 0,
  };

  const cleanups = [];

  /* ★ 第 151 轮：下载在后台跑时，列表里的按钮也要显示进度。
     这里维护一组「重绘器」，登记表一变就统一刷新，
     不整页重渲染（进度事件很密，整页重绘会卡）。 */
  const taskPainters = new Set();
  cleanups.push(watchDownloadTasks(() => {
    for (const paint of taskPainters) {
      try { paint(); } catch { /* 单个按钮出错不影响其他 */ }
    }
  }));
  let searchTimer = null;

  /* ---------------------------------------------------------------- 顶部工具条 */
  const searchInput = el('input', {
    class: 'wmc-rc__searchInput',
    attrs: { type: 'search', placeholder: `搜索${meta.cn}…`, 'aria-label': `搜索${meta.cn}` },
  });
  /* ★ 第 105 轮（用户反馈「原生下拉太丑」）：换成项目自带的国风自定义下拉。
     createSelect 是 wmc-custom-select.js 里的组件，宣纸白 + 金边 + 平滑展开，
     和下载中心/游戏下载页用的是同一套。 */
  /* ★ 第 114 轮（用户要求）：来源选择 —— 全部 / Modrinth / CurseForge
     「全部」= 两个源都查，交替合并，重复也保留；
     只选一个就只显示那一个源的资源。 */
  const SOURCE_OPTIONS = [
    { value: 'all', label: '全部' },
    { value: 'modrinth', label: 'Modrinth' },
    { value: 'curseforge', label: 'CurseForge' },
  ];

  const sourceSelect = createSelect({
    items: SOURCE_OPTIONS,
    value: state.source || 'all',
    ariaLabel: '资源来源',
    minWidth: '120px',
    onChange: (value) => { state.source = value; state.page = 0; load(); },
  });

  const sortSelect = createSelect({
    items: SORT_OPTIONS.map((o) => ({ value: o.key, label: o.label })),
    value: state.sort,
    ariaLabel: '排序方式',
    minWidth: '128px',
    onChange: (value) => { state.sort = value; state.page = 0; load(); },
  });

  const loaderSelect = createSelect({
    items: LOADER_OPTIONS.map((o) => ({ value: o.key, label: o.label })),
    value: state.loader,
    ariaLabel: '加载器',
    minWidth: '132px',
    onChange: (value) => { state.loader = value; state.page = 0; load(); },
  });

  /* ★ 游戏版本：页面内自选（用户要求「在这个页面选版本和加载器」）。
     用 input + datalist，既能选常用版本，也能手输任意版本号。 */
  const gameVersionInput = el('input', {
    class: 'wmc-rc__select wmc-rc__versionInput',
    attrs: {
      type: 'text', list: 'wmc-rc-versions', placeholder: '游戏版本',
      'aria-label': '游戏版本',
    },
  });
  gameVersionInput.value = state.gameVersion || '';
  const versionList = el('datalist', { attrs: { id: 'wmc-rc-versions' } });
  const COMMON_VERSIONS = ['1.21.11', '1.21.10', '1.21.9', '1.21.8', '1.21.7', '1.21.6',
    '1.21.5', '1.21.4', '1.21.3', '1.21.2', '1.21.1', '1.21',
    '1.20.6', '1.20.4', '1.20.1', '1.19.4', '1.19.2', '1.18.2',
    '1.17.1', '1.16.5', '1.15.2', '1.12.2', '1.8.9'];
  versionList.replaceChildren(...COMMON_VERSIONS.map((v) => el('option', { attrs: { value: v } })));

  const metaText = el('span', { class: 'wmc-rc__meta', text: '' });
  const refreshBtn = el('button', { class: 'wmc-rc__btn', attrs: { type: 'button' } }, ['刷新']);


  const toolbar = el('div', { class: 'wmc-rc__toolbar' }, [
    el('div', { class: 'wmc-rc__search' }, [searchInput]),
    gameVersionInput,
    sourceSelect.element,
    sortSelect.element,
    meta.showLoader ? loaderSelect.element : null,
    refreshBtn,
    metaText,
  ].filter(Boolean));

  /* ---------------------------------------------------------------- 列表 */
  const listWrap = el('div', { class: 'wmc-rc__listWrap' });
  const statusBox = el('div', { class: 'wmc-rc__status' });

  function renderList() {
    if (state.loading) {
      statusBox.className = 'wmc-rc__status is-open';
      statusBox.textContent = `正在加载${meta.cn}…`;
      listWrap.replaceChildren();
      return;
    }
    if (state.error) {
      statusBox.className = 'wmc-rc__status is-open is-error';
      statusBox.textContent = state.error;
      listWrap.replaceChildren();
      return;
    }
    if (!state.items.length) {
      statusBox.className = 'wmc-rc__status is-open';
      statusBox.textContent = state.query
        ? `没找到「${state.query}」相关的${meta.cn}，换个关键词试试`
        : '这个分类下暂时没有内容';
      listWrap.replaceChildren();
      return;
    }
    statusBox.className = 'wmc-rc__status';
    statusBox.textContent = '';

    listWrap.replaceChildren(...state.items.map((item) => makeCard(item)));
  }

  /** 追加卡片（无限滚动用） */
  function appendCards(items) {
    const frag = document.createDocumentFragment();
    for (const item of items) frag.append(makeCard(item));
    listWrap.append(frag);
  }

  /** 生成单张列表卡片 */
  function makeCard(item) {
      const row = el('div', {
        class: 'wmc-rc__row',
        attrs: { role: 'button', tabindex: '0' },
      }, [
        makeIcon(item),
        el('div', { class: 'wmc-rc__rowBody' }, [
          el('div', { class: 'wmc-rc__rowHead' }, [
            /* ★ 第 116 轮：优先显示 MC 百科的中文译名（照抄 PCL2 的做法） */
            el('span', { class: 'wmc-rc__rowTitle', text: item.cnName || item.title }),
            item.tagsCn.length
              ? el('span', { class: 'wmc-rc__rowTags', text: item.tagsCn.join(' · ') })
              : null,
            el('span', { class: 'wmc-rc__rowAuthor', text: item.author ? `by ${item.author}` : '' }),
            /* ★ 第 114 轮：来源徽标（Modrinth / CurseForge），
               「全部」模式下能一眼看出这条来自哪个平台 */
            item.source
              ? el('span', {
                class: 'wmc-rc__srcTag' + (item.sourceId === 'curseforge' ? ' is-cf' : ''),
                text: item.source === 'CurseForge' ? 'CF' : 'MR',
                attrs: { title: item.source },
              })
              : null,
          ].filter(Boolean)),
          el('div', { class: 'wmc-rc__rowDesc', text: item.description }),
          el('div', { class: 'wmc-rc__rowMeta' }, [
            item.versionLabel
              ? el('span', { class: 'wmc-rc__metaItem' }, [
                el('span', { class: 'wmc-rc__metaIcon', text: '◷' }),
                el('span', { text: `${(item.loaders || []).join(' / ') || '通用'} ${item.versionLabel}` }),
              ])
              : null,
            el('span', { class: 'wmc-rc__metaItem' }, [
              el('span', { class: 'wmc-rc__metaIcon', text: '↓' }),
              el('span', { text: formatCount(item.downloads) }),
            ]),
            item.dateModified
              ? el('span', { class: 'wmc-rc__metaItem' }, [
                el('span', { class: 'wmc-rc__metaIcon', text: '↑' }),
                el('span', { text: relativeTime(item.dateModified) }),
              ])
              : null,
            el('span', { class: 'wmc-rc__metaItem wmc-rc__metaItem--source' }, [
              el('span', { class: 'wmc-rc__metaIcon', text: '◉' }),
              /* 第 114 轮：来源文字跟着实际来源走 */
              el('span', { text: item.sources?.join(' / ') || item.source || 'Modrinth' }),
            ]),
          ].filter(Boolean)),
        ]),
      ]);
      row.addEventListener('click', () => openDetail(item));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(item); }
      });
    return row;
  }

  /* ---------------------------------------------------------------- 详情面板 */
  const detailRoot = el('div', { class: 'wmc-rc__detail' });
  detailRoot.hidden = true;

  function closeDetail() {
    /* [第 177 轮] 有历史就先退一层（前置→来源模组），全部退完才回版本设置 */
    const prev = state.detailStack.pop();
    if (prev) {
      state.detail = prev.item;
      state.detailVersions = prev.versions;
      state.detailDeps = prev.deps || [];
      state.versionFilter = prev.filter || '';
      state.expandedGroups = new Set(prev.expanded || []);
      renderDetail();
      return;
    }

    /* 从版本设置深链进来的（params.openDetail），关掉详情就回版本设置；
       普通浏览模组时，关闭详情只是收起面板，留在列表页。 */
    if (state.cameFromInstance && state.instanceId) {
      const back = { instanceId: state.instanceId, instance: state.instanceItem || null };
      state.cameFromInstance = false;
      state.detail = null;
      state.detailVersions = null;
      state.detailDeps = [];
      state.versionFilter = '';
      state.expandedGroups.clear();
      detailRoot.hidden = true;
      root.classList.remove('is-detail');
      detailRoot.replaceChildren();
      if (state.returnTab) back.tab = state.returnTab;
      try { shell?.navigate?.('instance-settings', back); } catch { /* 忽略 */ }
      return;
    }
    state.detail = null;
    state.detailVersions = null;
    state.detailDeps = [];
    state.versionFilter = '';
    state.expandedGroups.clear();
    detailRoot.hidden = true;
    root.classList.remove('is-detail');
    detailRoot.replaceChildren();
  }

  async function openDetail(item, opts = {}) {
    /* opts.push === true 表示「从当前详情里点进来的」，
       把当前详情压栈，关闭时才能逐级返回。 */
    if (opts.push && state.detail) {
      state.detailStack.push({
        item: state.detail,
        versions: state.detailVersions,
        deps: state.detailDeps,
        expanded: [...state.expandedGroups],
        filter: state.versionFilter,
      });
    } else if (!opts.keepStack) {
      /* 从列表打开 → 新的一层，清空历史 */
      state.detailStack = [];
    }
    state.detail = item;
    state.detailVersions = null;
    state.detailError = '';
    state.detailLoading = true;
    state.versionFilter = '';
    state.expandedGroups.clear();
    /* 默认展开第一个组（通常是当前实例的 mc 版本） */
    detailRoot.hidden = false;
    /* [第 157 轮] 详情面板是 absolute inset:0，需要 .wmc-rc 撑满高度才盖得住；
       没开详情时反过来要让整页滚动（见 CSS）。 */
    root.classList.add('is-detail');
    renderDetail();
    try {
      /* ★ 第 116 轮：必须带 source —— 否则 CurseForge 的项目会被拿去
         Modrinth 查，导致「请求失败 …/project/deceasedcraft/version → 404」 */
      /* ★ 第 116 轮：CurseForge 的 /v1/mods/{id} 只认**数字 ID**，
         传 slug 会 400。Modrinth 相反，认 slug 或 id 都行。
         所以按来源选对应的标识符。 */
      const srcId = item.sourceId || (item.source === 'CurseForge' ? 'curseforge' : 'modrinth');
      const lookupId = srcId === 'curseforge'
        ? (item.id || item.slug)
        : (item.slug || item.id);
      const res = await bridge.catalogVersions({
        id: lookupId,
        loader: state.loader || undefined,
        source: srcId,
      });
      state.detailVersions = res;
      /* 自动展开「和当前实例版本一致」的组，没有就展开第一个 */
      const all = res?.groups || [];
      const prefer = all.find((g) => g.gameVersion === state.gameVersion) || all[0];
      /* [第 179 轮] 这里原来是往 expandedGroups 里塞 gameVersion 当"种子"，
         结果每次渲染都会把所有子组当成展开，用户点一个组就全开了。
         现在只留一个一次性标记：渲染时把该版本的**第一个**子组展开，然后立刻清掉。 */
      state.autoExpandGv = prefer ? prefer.gameVersion : '';

      /* ★ 只查「当前会展开的那个组」里第一个版本的前置，不汇总全部版本。
         （整合包直接跳过——它把模组打包在自己里面了） */
      /* [第 160 轮] CurseForge 的前置：
         cfwidget 那个只读接口**没有依赖字段**，所以旧代码对 CF 永远是空。
         PCL2 的做法是走国内镜像转发官方 CurseForge API，这里照抄：
         先用 catalogFileDeps 拿必需前置（relationType=3），
         再按 curseforge 来源批量查简要信息。 */
      let depIds = [];
      if (category !== 'modpack') {
        if (srcId === 'curseforge') {
          try {
            /* 同样优先用原始命名空间，避免 bridge 包装丢参数 */
            const rawCat2 = (typeof window !== 'undefined' && window.wmc && window.wmc.catalog) || null;
            const askFileDeps = (rawCat2 && typeof rawCat2.fileDeps === 'function')
              ? rawCat2.fileDeps.bind(rawCat2)
              : bridge.catalogFileDeps.bind(bridge);
            const cfDeps = await askFileDeps({
              id: lookupId,
              gameVersion: prefer?.gameVersion || state.gameVersion || '',
            });
            const clean = (cfDeps || []).filter((d) => d && d.project_id);
            /* [第 161 轮] CF 的版本数据本身没有 dependencies 字段，
               所以行内的「需 N 个前置」徽标和上面的前置卡都渲染不出来。
               这里把查到的 CF 前置**补写回**展开组的第一个版本，
               让徽标和卡片走同一份数据，不用两套逻辑。 */
            if (clean.length && prefer?.versions?.[0]) {
              prefer.versions[0].dependencies = clean;
            }
            depIds = [...new Set(clean.map((d) => d.project_id))].slice(0, 6);
          } catch {
            depIds = [];
          }
        } else {
          /* [第 168 轮] 和渲染侧一致：取该组里第一个**真正带依赖**的版本，
             否则 versions[0] 没声明依赖时，这里查不到任何项目信息，
             行内前置名就只能显示「前置模组」。 */
          const depSource = (prefer?.versions || []).find((v) => (v?.dependencies || []).length)
            || prefer?.versions?.[0];
          depIds = [...new Set(
            (depSource?.dependencies || [])
              .map((d) => d && (d.project_id || d.projectId || d.id))
              .filter(Boolean),
          )].slice(0, 6);
        }
      }

      if (depIds.length) {
        /* [第 169 轮] 这里原来只走 bridge.catalogDeps。
           bridge 是「能力映射」包装，实测调用会静默失败（catch 掉变空数组），
           于是行内前置名只能显示「前置模组」。
           和之前修下载进度、更新进度一样：优先用 preload 暴露的原始命名空间。 */
        const rawCat = (typeof window !== 'undefined' && window.wmc && window.wmc.catalog) || null;
        try {
          if (rawCat && typeof rawCat.deps === 'function') {
            state.detailDeps = await rawCat.deps(depIds, srcId);
          } else {
            state.detailDeps = await bridge.catalogDeps(depIds, srcId);
          }
        } catch (e) {
          console.warn('[WMC] 前置信息查询失败：', e?.message || e);
          state.detailDeps = [];
        }
      } else {
        state.detailDeps = [];
      }
    } catch (error) {
      state.detailError = String(error?.message || error);
    } finally {
      state.detailLoading = false;
      renderDetail();
    }
  }

  function renderDetail() {
    const item = state.detail;
    if (!item) { detailRoot.hidden = true; return; }
    detailRoot.hidden = false;
    /* [第 157 轮] 详情面板是 absolute inset:0，需要 .wmc-rc 撑满高度才盖得住；
       没开详情时反过来要让整页滚动（见 CSS）。 */
    root.classList.add('is-detail');

    /* ── 头部：图标 + 标题 + 简介 + 统计 ── */
    const head = el('div', { class: 'wmc-rc__detailHead' }, [
      makeIcon(item, 'large'),
      el('div', { class: 'wmc-rc__detailInfo' }, [
        el('div', { class: 'wmc-rc__detailTitle', text: item.title }),
        el('div', { class: 'wmc-rc__detailDesc', text: item.description }),
        el('div', { class: 'wmc-rc__detailStats' }, [
          /* [第 173 轮] 用户截图里的报错就来自这里：
             TypeError: Cannot read properties of undefined (reading 'length')
             点前置卡片时传进来的对象没有 tagsCn，直接 .length 就炸了，
             于是「点卡片没反应」。全部加保护。 */
          (item.tagsCn || []).length ? el('span', { class: 'wmc-rc__metaItem', text: (item.tagsCn || []).join(' · ') }) : null,
          el('span', { class: 'wmc-rc__metaItem' }, [
            el('span', { class: 'wmc-rc__metaIcon', text: '↓' }),
            el('span', { text: formatCount(item.downloads) }),
          ]),
          item.loaders?.length
            ? el('span', { class: 'wmc-rc__metaItem', text: (item.loaders || []).join(' / ') })
            : null,
        ].filter(Boolean)),
      ]),
      el('button', { class: 'wmc-rc__detailClose', attrs: { type: 'button', 'aria-label': '关闭' } }, ['×']),
    ]);

    /* ── 操作按钮 ── */
    const actions = el('div', { class: 'wmc-rc__detailActions' });
    /* ★ 第 116 轮根因修复（用户反馈）：「我在整合包页面按『转到 modrinth』
       这个为啥给我转到了 curseforge」
       -----------------------------------------------------------------------
       根因：按钮文案用的是 state.detailSource（可能为空 → 默认 'Modrinth'），
       但链接用的是 item.pageUrl —— CurseForge 项目的 pageUrl 指向 curseforge.com。
       两者不一致，所以显示「转到 Modrinth」实际跳 CurseForge。

       修法：文案和链接**都用 item 自己的来源**，保持一致。 */
    const itemSrcId = item.sourceId || (item.source === 'CurseForge' ? 'curseforge' : 'modrinth');
    const itemSrcLabel = itemSrcId === 'curseforge' ? 'CurseForge' : 'Modrinth';
    const siteBtn = el('a', {
      class: 'wmc-rc__dbtn wmc-rc__dbtn--primary',
      attrs: { href: item.pageUrl, target: '_blank', rel: 'noreferrer' },
      text: '转到 ' + itemSrcLabel,
    });
    const cfBtn = el('a', {
      class: 'wmc-rc__dbtn',
      attrs: {
        href: `https://www.curseforge.com/minecraft/search?search=${encodeURIComponent(item.title)}`,
        target: '_blank', rel: 'noreferrer',
      },
      text: '在 CurseForge 搜',
    });
    const copyBtn = el('button', { class: 'wmc-rc__dbtn', attrs: { type: 'button' } }, ['复制名称']);
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.title);
        toastOk('已复制', item.title);
      } catch {
        toastInfo('复制失败', '请手动选中标题复制');
      }
    });
    actions.append(siteBtn, cfBtn, copyBtn);

    /* ── 版本区 ── */
    const versionsBox = el('div', { class: 'wmc-rc__versions' });
    if (state.detailLoading) {
      versionsBox.append(el('div', { class: 'wmc-rc__vLoading', text: '正在读取可用版本…' }));
    } else if (state.detailError) {
      versionsBox.append(el('div', { class: 'wmc-rc__vLoading is-error', text: state.detailError }));
    } else {
      versionsBox.append(...renderVersionSection());
    }

    /* ═══════════════════════════════════════════════════════════════════
       ★ 第 104 轮（用户反馈「打开一个版本为啥直接回到最上面」）
       -----------------------------------------------------------------
       旧代码每次 renderDetail() 都 detailRoot.replaceChildren(body)，
       把整个详情（含滚动容器的内容）全部重建 → scrollTop 归零。
       用户点开一个折叠组、或切换版本胶囊，页面就跳回顶部。

       现在：
         · 第一次打开（面板里还没有 .wmc-rc__detailBody）→ 建整块
         · 之后只替换「版本区」这一个子节点，滚动容器本身不动 → 位置保留
       ═══════════════════════════════════════════════════════════════════ */
    const existingBody = detailRoot.querySelector('.wmc-rc__detailBody');
    if (existingBody) {
      /* 只更新版本区，保留滚动位置 */
      const oldBox = existingBody.querySelector('.wmc-rc__versions');
      if (oldBox) {
        const scroller = existingBody;
        const keepTop = scroller.scrollTop;
        oldBox.replaceWith(versionsBox);
        scroller.scrollTop = keepTop;
      } else {
        existingBody.append(versionsBox);
      }
      /* 头部信息也可能变了（比如换了项目），一并刷新 */
      const oldCard = existingBody.querySelector('.wmc-rc__detailCard');
      if (oldCard) oldCard.replaceWith(el('div', { class: 'wmc-rc__detailCard' }, [head, actions]));
    } else {
      const body = el('div', { class: 'wmc-rc__detailBody' }, [
        el('div', { class: 'wmc-rc__detailCard' }, [head, actions]),
        versionsBox,
      ]);
      detailRoot.replaceChildren(body);
    }

    /* 事件绑定（每次都要重绑，因为 head 是新建的） */
    head.querySelector('.wmc-rc__detailClose')?.addEventListener('click', closeDetail);
  }

  /** 版本胶囊条 + 折叠组 */
  function renderVersionSection() {
    const dv = state.detailVersions;
    const nodes = [];
    if (!dv) return [el('div', { class: 'wmc-rc__vLoading', text: '暂无版本信息' })];
    /* ★ 第 122 轮：兼容两种返回形状
       Modrinth 给 { total, groups }
       CurseForge 早期只给 { items }（没有 total）→ 被误判成"没有版本"。
       现在按「实际有内容」判断，而不是某个字段的真假。 */
    const hasAny = Number(dv.total) > 0
      || (Array.isArray(dv.items) && dv.items.length > 0)
      || (Array.isArray(dv.groups) && dv.groups.some((g) => (g.versions || []).length > 0));
    if (!hasAny) {
      return [el('div', { class: 'wmc-rc__vLoading', text: '这个项目没有可下载的版本' })];
    }

    /* ① 版本胶囊条（全部 + 每个 mc 版本） */
    const chips = el('div', { class: 'wmc-rc__chips' });
    const allChip = el('button', {
      class: `wmc-rc__chip${state.versionFilter === '' ? ' is-active' : ''}`,
      attrs: { type: 'button' },
    }, ['全部']);
    allChip.addEventListener('click', () => { state.versionFilter = ''; state.expandedGroups.clear(); renderDetail(); });
    chips.append(allChip);

    /* 胶囊条只显示正式版（最多 14 个），快照单独一个"快照版"入口 ——
       否则 318 个快照会把整整十几行占满，用户根本找不到自己要的版本。 */
    /* ★ 第 122 轮：CurseForge 的返回里没有 releaseGameVersions /
       availableGameVersions 这两个字段，直接 .slice 会抛
       「Cannot read properties of undefined」。
       改成：优先用现成字段，否则从 groups 推导。 */
    let releaseList = dv.releaseGameVersions || dv.availableGameVersions;
    if (!Array.isArray(releaseList)) {
      /* 从 groups 里取游戏版本名（CF 走这条） */
      releaseList = (dv.groups || []).map((g) => g.gameVersion).filter(Boolean);
    }
    if (!Array.isArray(releaseList)) releaseList = [];
    releaseList = releaseList.slice(0, 14);
    for (const gv of releaseList) {
      const chip = el('button', {
        class: `wmc-rc__chip${state.versionFilter === gv ? ' is-active' : ''}`,
        attrs: { type: 'button' },
      }, [gv]);
      chip.addEventListener('click', () => {
        state.versionFilter = gv;
        state.expandedGroups.clear();
        /* 一次性标记：只展开该版本下的第一个子组 */
        state.autoExpandGv = gv;
        renderDetail();
      });
      chips.append(chip);
    }
    /* 快照入口：点了才展开快照组 */
    if ((dv.snapshotGroupCount || 0) > 0) {
      const snapChip = el('button', {
        class: `wmc-rc__chip wmc-rc__chip--snap${state.showSnapshots ? ' is-active' : ''}`,
        attrs: { type: 'button' },
        text: `快照版 (${dv.snapshotGroupCount})`,
      });
      snapChip.addEventListener('click', () => {
        state.showSnapshots = !state.showSnapshots;
        state.versionFilter = '';
        state.expandedGroups.clear();
        renderDetail();
      });
      chips.append(snapChip);
    }

    /* ★ 第 105 轮（用户要求）：删掉「当前实例 X.X.X」提示。
       我是在下载资源，不是在管实例，不需要告诉我当前实例是什么版本。 */
    nodes.push(chips);

    /* ② 折叠组 */
    const groups = (dv.groups || []).filter((g) => {
      if (state.versionFilter) return g.gameVersion === state.versionFilter;
      /* 默认只显示正式版组；用户点了"快照版"才显示快照 */
      if (g.isSnapshot && !state.showSnapshots) return false;
      return true;
    });
    if (!groups.length) {
      nodes.push(el('div', { class: 'wmc-rc__vLoading', text: '这个版本下没有可用文件' }));
      return nodes;
    }

    /* ═══════════════════════════════════════════════════════════════════════
       [第 174 轮] 用户要求：像 PCL2 那样按「加载器 + 游戏版本」分组
       （NeoForge 26.3 / Fabric 26.3 / NeoForge 26.2 …）
       -----------------------------------------------------------------------
       后端返回的分组只按游戏版本聚合，一个组里混着 Fabric 和 NeoForge 的版本，
       用户要在一堆行里自己分辨加载器。
       这里在**渲染阶段**把每个组按加载器再拆一层，不动后端也不动胶囊条：
         · 同一个游戏版本组内，如果有多个加载器 → 拆成多个小节
         · 只有一种加载器 → 保持原样，标题不重复加载器
         · 折叠状态仍按游戏版本记（点一次整组收起），避免用户点一堆小三角
       ═══════════════════════════════════════════════════════════════════════ */
    const LOADER_LABEL = {
      fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge',
      quilt: 'Quilt', liteloader: 'LiteLoader', rift: 'Rift',
    };
    const loaderLabelOf = (v) => {
      const ls = (v?.loaders || []).map((x) => String(x || '').toLowerCase()).filter(Boolean);
      /* quilt 基本都兼容 fabric，优先显示 fabric；forge 同 neoforge 的取舍留给数据本身 */
      const pick = ls.find((x) => x === 'fabric') || ls.find((x) => x === 'neoforge')
        || ls.find((x) => x === 'forge') || ls.find((x) => x === 'quilt') || ls[0] || '';
      return LOADER_LABEL[pick] || (pick ? pick[0].toUpperCase() + pick.slice(1) : '通用');
    };

    /* 记录每个游戏版本的第一个子组（用于默认展开） */
    const firstKeyOfGv = new Map();
    const isFirstOfGameVersion = (g) => firstKeyOfGv.get(g.gameVersion) === g.key;

    /* [第 178 轮] 用户截图（图1）指出：NeoForge 26.3 那组有前置卡片，
       Fabric 26.3 那组没有 —— 因为 CurseForge 的依赖是「按文件」声明的，
       Fabric 的那些文件没标。但用户要的是「同一游戏版本，每个加载器都得有」。
       这里按游戏版本做一次并集：只要该版本下任一文件声明了必需前置，
       这个版本的所有加载器子组都显示同一块前置卡片。 */
    const normalizeDep = (d) => {
      if (!d || typeof d !== 'object') return null;
      const pid = String(d.project_id || d.projectId || d.projectID || d.id || '').trim();
      const name = String(d.file_name || d.fileName || d.name || d.title || '').trim();
      if (!pid && !name) return null;
      return { ...d, pid, displayName: name };
    };

    const depsByGameVersion = new Map();
    const collectDeps = (v) => {
      const out = [];
      for (const d of (v?.dependencies || [])) {
        const nd = (typeof normalizeDep === 'function') ? normalizeDep(d) : null;
        if (nd && nd.pid) out.push(nd);
      }
      return out;
    };

    const renderGroups = [];
    for (const g of groups) {
      /* 先把这个游戏版本下所有版本的依赖并起来 */
      {
        const merged = [];
        const seen = new Set();
        for (const v of (g.versions || [])) {
          for (const d of collectDeps(v)) {
            if (!seen.has(d.pid)) { seen.add(d.pid); merged.push(d); }
          }
        }
        if (merged.length) depsByGameVersion.set(g.gameVersion, merged);
      }

      const byLoader = new Map();
      for (const v of (g.versions || [])) {
        const ld = loaderLabelOf(v);
        if (!byLoader.has(ld)) byLoader.set(ld, []);
        byLoader.get(ld).push(v);
      }
      if (byLoader.size <= 1) {
        const onlyLoader = byLoader.size === 1 ? [...byLoader.keys()][0] : '';
        renderGroups.push({
          gameVersion: g.gameVersion,
          /* ★ 第 194 轮（用户截图：所有版本分组同时展开）
             ------------------------------------------------------------------
             单加载器分支以前**没有 key 字段**，于是 group.key === undefined。
             而折叠判断是 state.expandedGroups.has(group.key)，
             只要集合里出现过一次 undefined（默认展开时 first.key 也是 undefined），
             has(undefined) 对所有无 key 的分组都为 true → 全部一起展开。

             修法：这一支也必须给唯一 key。 */
          key: g.gameVersion + '|' + (onlyLoader || ''),
          count: Number(g.count) || (g.versions || []).length,
          versions: g.versions || [],
          isSnapshot: g.isSnapshot,
          loaderLabel: onlyLoader,
        });
      } else {
        /* 多的加载器排前面（按版本数量降序），保证 Fabric/NeoForge 这种主要的先显示 */
        const entries = [...byLoader.entries()].sort((a, b) => b[1].length - a[1].length);
        for (const [ld, vs] of entries) {
          renderGroups.push({
            gameVersion: g.gameVersion,
            key: g.gameVersion + '|' + ld,
            count: vs.length,
            versions: vs,
            isSnapshot: g.isSnapshot,
            loaderLabel: ld,
          });
          if (!firstKeyOfGv.has(g.gameVersion)) firstKeyOfGv.set(g.gameVersion, g.gameVersion + '|' + ld);
        }
      }
    }

    /* [第 170 轮] 用户问「你都知道前置名字了，不能再搞个图片和简介吗」。
       现在改成**自愈式**：渲染过程中只要发现某个前置缺信息，就记下来，
       渲染完统一查一次（图标/简介/下载量/更新时间都有），查到再重绘。
       这样不管上游哪一步没把数据带过来，界面都能自己补上。 */
    const missingDepIds = new Set();
    let srcIdForDeps = '';
    {
      const d0 = state.detail || {};
      srcIdForDeps = d0.sourceId || (d0.source === 'CurseForge' ? 'curseforge' : 'modrinth');
    }

    /* 应用一次性默认展开：只开该游戏版本的第一个子组 */
    if (state.autoExpandGv) {
      const first = renderGroups.find((g) => g.gameVersion === state.autoExpandGv);
      if (first && first.key) state.expandedGroups.add(first.key);
      state.autoExpandGv = '';
    }

    for (const group of renderGroups) {
      /* [第 176 轮] 用户反馈「我只想打开一个加载器，结果这个版本的所有加载器都展开了」。
         根因：折叠状态用的是 gameVersion，Fabric 26.3 和 NeoForge 26.3 共用一个键，
         点一个两个一起开。现在每个「加载器+版本」子组有自己的 key。
         兼容旧种子：openDetail 里按 gameVersion 记的默认展开，
         只作用在该版本的**第一个**子组上。 */
      /* 严格只认子组 key（"26.3|Fabric"）。
         绝不再用 gameVersion 判断展开 —— 那就是"点一个全开"的根源。 */
      const expanded = state.expandedGroups.has(group.key);
      const header = el('button', {
        class: `wmc-rc__group${expanded ? ' is-open' : ''}`,
        attrs: { type: 'button' },
      }, [
        el('span', { class: 'wmc-rc__groupArrow', text: expanded ? '▾' : '▸' }),
        el('span', { class: 'wmc-rc__groupName', text: group.loaderLabel ? `${group.loaderLabel} ${group.gameVersion}` : group.gameVersion }),
        /* ★ 第 122 轮：CurseForge 的分组只有 versions 数组、没有 count 字段，
           旧代码 `${group.count}` 直接显示成 "undefined 个版本"。
           改成优先 count，否则取 versions.length。 */
        el('span', {
          class: 'wmc-rc__groupCount',
          text: `${Number(group.count) || (group.versions || []).length || 0} 个版本`,
        }),

      ].filter(Boolean));
      header.addEventListener('click', () => {
        /* [第 179 轮] 改成「手风琴」：同时只展开一个加载器子组。
           用户反馈「按了一个却全部打开了」——除了种子机制，
           多个子组同时保持展开也会让人以为全开了。 */
        /* 防御：没有 key 的分组不允许进集合，否则 has(undefined) 会让全部展开 */
        if (!group.key) return;
        if (state.expandedGroups.has(group.key)) {
          state.expandedGroups.delete(group.key);
        } else {
          state.expandedGroups.clear();
          state.expandedGroups.add(group.key);
        }
        renderDetail();
      });
      nodes.push(header);

      if (expanded) {
        const inner = el('div', { class: 'wmc-rc__groupBody' });

        /* ═══════════════════════════════════════════════════════════════
           ★ 第 104 轮（用户反馈「整合包要前置？开玩笑呢」「有些模组压根不需要前置」）
           -----------------------------------------------------------------
           真正的问题有两个：
             ① 旧代码把**所有版本**的依赖汇总在一起显示（481 个版本 → 12 个），
                根本不是当前这个版本需要的东西。
             ② **整合包的 required 不是"用户要装的前置"** —— 整合包把模组
                打包在自己里面了（Modrinth 用 embedded 表示），少数标成 required
                的也是包内文件，不该让用户单独去装。

           现在的规则：
             · 整合包（category === 'modpack'）→ 完全不显示前置
             · 其他类型 → 只显示**当前展开组里第一个版本**声明的 required
             · 而且只保留能查到项目的（project_id 非空）—— file_name 那种
               是包内文件，不是可安装的资源
           ═══════════════════════════════════════════════════════════════ */
        const isModpack = category === 'modpack';
        /* [第 168 轮] 这里原来是 `versions[0]` 写死。
           如果该组第一个版本恰好没声明依赖（很常见：不同发布者对元数据填得不一样），
           整个前置块就是空的，而行内徽标却按各自的版本显示 ——
           于是出现「每行都有需 N 个前置，但上面一块前置都没有」的怪象。
           改成优先挑**第一个真正带依赖的版本**。 */
        const sampleVer = (group.versions || []).find((v) => (v?.dependencies || []).length)
          || (group.versions || [])[0];

        /* [第 165 轮] 用户截图给出决定性证据：
             { boxes: 0, cards: 0, badges: Array(23) }
           徽标有 23 个（每行都有 v.dependencies），但盒子是 0 ——
           说明汇总时被 `d.project_id` 这个**单一字段名**过滤光了。
           不同来源/不同缓存路径里，这个 id 可能叫 project_id / projectId / id，
           旧代码只认 project_id，一旦形状变了就全丢。
           现在统一归一化，并保留一个兜底：实在拿不到 id 也要显示出来，
           不能让用户看到「需 1 个前置」却什么都没有。 */

        /* 用「该游戏版本全部前置」的并集，保证每个加载器子组都显示卡片 */
        const rawDepList = depsByGameVersion.get(group.gameVersion)
          || (sampleVer?.dependencies || []).map(normalizeDep).filter(Boolean);
        const reqDeps = isModpack ? [] : rawDepList.filter((d) => d.pid);
        /* [第 162 轮] 诊断埋点：把「前置为什么没渲染」的关键数据写进日志。
           用户打不开开发者工具，只能靠这个文件定位。 */
        try {
          window.wmc?.catalog?.diag?.('dep-render', {
            category,
            srcId,
            groupGv: group.gameVersion,
            versions: (group.versions || []).length,
            sampleVerNumber: sampleVer?.versionNumber || '',
            rawDeps: (sampleVer?.dependencies || []).map((d) => ({
              pid: d && d.project_id, type: d && d.dependency_type,
            })),
            reqDepsCount: reqDeps.length,
            detailDepsCount: (state.detailDeps || []).length,
          });
        } catch { /* 诊断失败不影响渲染 */ }

        /* 兜底：即便一个 id 都拿不到，只要版本里声明了前置，也要让它显示出来。
           用户截图里出现过「徽标 23 个、盒子 0 个」——绝不能再出现这种割裂。 */
        if (!reqDeps.length && rawDepList.length) {
          const fallback = el('div', { class: 'wmc-rc__vdepBox' }, [
            el('div', { class: 'wmc-rc__vdepTitle', text: `前置资源（${rawDepList.length}）` }),
            el('div', { class: 'wmc-rc__vdepDesc', text: rawDepList.map((d) => d.displayName).filter(Boolean).join('、') || '版本声明了前置，但没给出可跳转的项目' }),
          ]);
          inner.append(fallback);
        }

        if (reqDeps.length) {
          /* ═══════════════════════════════════════════════════════════════
             ★ 第 106 轮（用户要求）：前置资源要像参考图那样是**完整卡片**
             -----------------------------------------------------------------
             旧版只有一行小字 + 几个胶囊，信息严重不足。
             新版每张卡包含：图标 · 中文名 | 英文名 · 分类标签 · 简介 ·
                            下载量 · 更新时间 · 来源
             ═══════════════════════════════════════════════════════════════ */
          const depWrap = el('div', { class: 'wmc-rc__vdepBox' }, [
            el('div', { class: 'wmc-rc__vdepTitle', text: `前置资源（${reqDeps.length}）` }),
          ]);
          for (const d of reqDeps.slice(0, 8)) {
            const info = (state.detailDeps || []).find((x) => x.id === d.pid);
            const card = el('div', {
              class: 'wmc-rc__vdepCard',
              attrs: { role: 'button', tabindex: '0', title: '点击进入该前置的下载页面' },
            }, [
              makeIcon({ title: info?.title || '前置', iconUrl: info?.iconUrl }),
              el('div', { class: 'wmc-rc__vdepBody' }, [
                el('div', { class: 'wmc-rc__vdepHead' }, [
                  el('span', { class: 'wmc-rc__vdepName', text: info?.title || '前置模组' }),
                  info?.slug ? el('span', { class: 'wmc-rc__vdepSlug', text: `| ${info.slug}` }) : null,
                  info?.tagsCn?.length
                    ? el('span', { class: 'wmc-rc__vdepTag', text: info.tagsCn.join(' · ') })
                    : null,
                ].filter(Boolean)),
                el('div', { class: 'wmc-rc__vdepDesc', text: info?.description || '（详情读取中）' }),
                el('div', { class: 'wmc-rc__vdepMeta' }, [
                  el('span', { text: `↓ ${formatCount(info?.downloads || 0)}` }),
                  info?.dateModified ? el('span', { text: `↑ ${relativeTime(info.dateModified)}` }) : null,
                  el('span', { class: 'wmc-rc__vdepSrc', text: '◉ ' + (info?.source || 'Modrinth') }),
                ].filter(Boolean)),
              ]),
            ]);
            /* [第 159 轮] 用户要求：「左键点击可以直接进入那个模组的下载页面」。
               原来是个 <a target=_blank>，点了开浏览器新标签，等于把用户赶出启动器。
               现在改成在应用内打开同一个详情面板。 */
            const openDep = () => {
              try {
                openDetail({
                  id: info?.id || d.pid,
                  slug: info?.slug || '',
                  title: info?.title || '前置模组',
                  iconUrl: info?.iconUrl || '',
                  description: info?.description || '',
                  source: info?.source || 'Modrinth',
                  sourceId: info?.sourceId || 'modrinth',
                  downloads: info?.downloads || 0,
                  tagsCn: info?.tagsCn || [],
                  loaders: info?.loaders || [],
                }, { push: true });
              } catch { /* 打开失败不影响当前页面 */ }
            };
            card.addEventListener('click', openDep);
            card.addEventListener('keydown', (e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDep(); }
            });

            depWrap.append(card);
          }
          /* [第 171 轮] 就是这里错了：卡片全建好了，但**从来没挂到 inner 上**。
             所以不管数据对不对、字段名怎么改，DOM 里永远是 0 个盒子 ——
             用户连着几轮说「看不到前置卡片」的真正原因。
             一句话：append 漏了。 */
          inner.append(depWrap);
        }
        for (const v of group.versions.slice(0, 20)) {
          const file = v.files.find((f) => f.primary) || v.files[0];
          if (!file) continue;
          const key = `${state.detail.id}::${file.url}`;
          /* 登记表里的 key（和服务端进度事件一致：项目 id + 文件名） */
          const taskKey = taskKeys.catalog(state.detail.id, file.filename);

          const dlBtn = el('button', {
            class: 'wmc-rc__vdl', attrs: { type: 'button' },
          }, ['下载']);

          /* 依据登记表画按钮：正在下载就显示百分比并禁用 */
          const paint = () => {
            const t = getDownloadTask(taskKey);
            if (t && !t.failed && !t.done) {
              dlBtn.disabled = true;
              dlBtn.textContent = `${Math.round((Number(t.progress) || 0) * 100)}%`;
              dlBtn.title = t.message || '正在下载';
              return;
            }
            if (t && t.done) {
              dlBtn.disabled = false;
              dlBtn.textContent = '下载';
              dlBtn.title = '已完成';
              return;
            }
            dlBtn.disabled = false;
            dlBtn.textContent = '下载';
            dlBtn.title = '';
          };
          paint();
          taskPainters.add(paint);

          dlBtn.addEventListener('click', () => downloadFile(state.detail, file, key, dlBtn));

          const deps = v.dependencies || [];
          /* [第 167 轮] 用户反复反馈「看不到前置卡片」。
             前面那套「组下面一块汇总卡片」始终没渲染出来，但行内徽标一直是好的
             —— 说明**行内数据一定是有的**。
             所以直接把前置信息画在行里：徽标旁边就是可点的前置名，
             点一下进那个前置的下载页。不再依赖任何汇总逻辑。 */
          const rowDepChips = [];
          for (const d of deps.slice(0, 3)) {
            const pid = String(d?.project_id || d?.projectId || d?.id || '').trim();
            const nm = String(d?.file_name || '').trim();
            const known = (state.detailDeps || []).find((x) => x.id === pid);
            if (pid && !known) missingDepIds.add(pid);
            const label = known?.title || nm || '前置模组';
            const chip = el('span', {
              class: 'wmc-rc__vdep wmc-rc__vdep--link',
              attrs: { role: 'button', tabindex: '0', title: pid ? '点击进入该前置的下载页面' : '这个前置没有可跳转的项目' },
              text: label,
            });
            if (pid) {
              const go = () => {
                try {
                  openDetail({
                    id: pid,
                    slug: known?.slug || '',
                    title: known?.title || label,
                    iconUrl: known?.iconUrl || '',
                    source: known?.source || 'Modrinth',
                    sourceId: known?.sourceId || 'modrinth',
                    downloads: known?.downloads || 0,
                  }, { push: true });
                } catch { /* 忽略 */ }
              };
              chip.addEventListener('click', go);
              chip.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
              });
            }
            rowDepChips.push(chip);
          }

          inner.append(el('div', { class: 'wmc-rc__vrow' }, [
            el('span', { class: 'wmc-rc__vname', text: v.versionNumber || v.name || '(无版本号)' }),
            deps.length
              ? el('span', { class: 'wmc-rc__vdep', attrs: { title: `需要 ${deps.length} 个前置` }, text: `需 ${deps.length} 个前置` })
              : null,
            ...rowDepChips,
            el('span', {
              class: `wmc-rc__vtype${v.releaseType === 'release' ? ' is-release' : ''}`,
              text: v.releaseTypeCn || v.releaseType,
            }),
            el('span', { class: 'wmc-rc__vloaders', text: (v.loaders || []).join('/') || '通用' }),
            el('span', { class: 'wmc-rc__vsize', text: formatBytes(file.size) }),
            el('span', { class: 'wmc-rc__vdate', text: relativeTime(v.datePublished) }),
            dlBtn,
          ]));
        }
        nodes.push(inner);
      }
    }
    /* 有缺失就异步补查一次，查完重绘（state.depFetching 防重入） */
    if (missingDepIds.size && !state.depFetching) {
      state.depFetching = true;
      const ids = [...missingDepIds].slice(0, 12);
      Promise.resolve()
        .then(async () => {
          const rawCat = (typeof window !== 'undefined' && window.wmc && window.wmc.catalog) || null;
          const fn = (rawCat && typeof rawCat.deps === 'function')
            ? rawCat.deps.bind(rawCat)
            : (bridge?.catalogDeps ? bridge.catalogDeps.bind(bridge) : null);
          if (!fn) return null;
          return fn(ids, srcIdForDeps);
        })
        .then((got) => {
          if (!Array.isArray(got) || !got.length) return;
          const merged = Array.isArray(state.detailDeps) ? [...state.detailDeps] : [];
          for (const g of got) {
            if (g && g.id && !merged.some((x) => x.id === g.id)) merged.push(g);
          }
          state.detailDeps = merged;
          try { renderDetail(); } catch { /* 忽略 */ }
        })
        .catch(() => { /* 补查失败不影响当前渲染 */ })
        .finally(() => { state.depFetching = false; });
    }

    return nodes;
  }

  /* ---------------------------------------------------------------- 下载 */
  async function downloadFile(project, file, key, button) {
    if (state.installingKey) return;
    state.installingKey = key;
    state.progress = 0;
    if (button) { button.disabled = true; button.textContent = '0%'; }
    try {
      const r = await bridge.catalogInstall({
        id: project.id,
        category,
        url: file.url,
        /* ★ 第 120 轮：把版本里的所有下载地址都带上，
           主进程会展开成多个 CDN 变体逐个尝试（照抄 PCL2 的做法）。
           CurseForge 的 edge / mediafilez / media 经常某个抽风，
           单个地址必挂。 */
        urls: (file.allUrls || []).length ? file.allUrls : undefined,
        fileName: file.filename,
        sha512: file.hashes?.sha512 || '',
        instanceId: state.instanceId || undefined,
        world: state.world || undefined,
      });
      /* ═══════════════════════════════════════════════════════════════
         ★ 第 105 轮（用户反馈「没下载却显示已下载」）
         -----------------------------------------------------------------
         保存对话框里点「取消」时，主进程返回 { ok:false, cancelled:true }。
         旧代码不检查这个字段，直接 toastOk + 把按钮改成「已装」——
         用户明明取消了，界面却说装好了。

         顺带：真正的成功也只在 ok===true 时才算。
         ═══════════════════════════════════════════════════════════════ */
      if (r?.cancelled) {
        if (button) { button.disabled = false; button.textContent = '下载'; }
        return;
      }
      if (!r?.ok) {
        throw new Error(r?.reason || '下载未完成');
      }
      toastOk('已保存', `${file.filename} → ${r?.dir || ''}`);
      if (button) button.textContent = '已保存';
    } catch (error) {
      toastErr('下载失败', String(error?.message || error));
      if (button) { button.disabled = false; button.textContent = '下载'; }
    } finally {
      state.installingKey = '';
      state.progress = 0;
    }
  }

  /* ---------------------------------------------------------------- 分页 */
  /* ★ 第 105 轮（用户反馈「翻页要滑到最底下才有，很烦」）：
     改成**无限滚动** —— 滚到底部自动加载下一页，不再有分页按钮。 */
  /* 分页条容器（底部居中） */
  const pager = el('div', { class: 'wmc-rc__pager' });
/* ★ 第 106 轮（用户要求）：滚动后出现「回到顶部」按钮 */
  const backTop = el('button', {
    class: 'wmc-rc__backTop',
    attrs: { type: 'button', title: '回到顶部', 'aria-label': '回到顶部' },
  }, ['↑']);

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 110 轮（用户要求）：改回**底部居中的分页条**
     -----------------------------------------------------------------------
     用户反馈：「滑动底下有当前页数在中间，可上一页下一页」
     之前我做成了无限滚动，分页条整个删掉了 —— 那是理解错了需求。

     现在的分页条结构：
       [‹ 上一页]   [1] [2] [3] … [9]   [下一页 ›]      显示「第 1 / 9 页」
     页码最多显示 7 个，中间用 … 省略；当前页高亮。
     ═══════════════════════════════════════════════════════════════════════ */
  function renderPager() {
    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
    /* cur 就是 0-based 的当前页；Math.max 防止越界成负数 */
    const cur = Math.max(0, Math.min(state.page, totalPages - 1));

    if (totalPages <= 1) {
      pager.replaceChildren();
      pager.hidden = true;
      return;
    }
    pager.hidden = false;

    /* 上一页 */
    const prev = el('button', {
      class: `wmc-rc__pageBtn wmc-rc__pageBtn--arrow${cur === 0 ? ' is-disabled' : ''}`,
      attrs: { type: 'button', 'aria-label': '上一页' },
    }, ['‹ 上一页']);
    if (cur > 0) prev.addEventListener('click', () => goPage(cur - 1));

    /* 下一页 */
    const next = el('button', {
      class: `wmc-rc__pageBtn wmc-rc__pageBtn--arrow${cur >= totalPages - 1 ? ' is-disabled' : ''}`,
      attrs: { type: 'button', 'aria-label': '下一页' },
    }, ['下一页 ›']);
    if (cur < totalPages - 1) next.addEventListener('click', () => goPage(cur + 1));

    /* 页码：最多 7 个，超了用 … */
    const nums = [];
    const push = (n) => {
      const btn = el('button', {
        class: `wmc-rc__pageBtn${n === cur ? ' is-active' : ''}`,
        attrs: { type: 'button' },
        text: String(n + 1),
      });
      if (n !== cur) btn.addEventListener('click', () => goPage(n));
      nums.push(btn);
    };
    const dots = () => nums.push(el('span', { class: 'wmc-rc__pageDots', text: '…' }));

    const MAX = 7;
    if (totalPages <= MAX) {
      for (let i = 0; i < totalPages; i += 1) push(i);
    } else if (cur < 4) {
      for (let i = 0; i < 5; i += 1) push(i);
      dots();
      push(totalPages - 1);
    } else if (cur > totalPages - 5) {
      push(0);
      dots();
      for (let i = totalPages - 5; i < totalPages; i += 1) push(i);
    } else {
      push(0);
      dots();
      for (let i = cur - 1; i <= cur + 1; i += 1) push(i);
      dots();
      push(totalPages - 1);
    }

    const info = el('span', {
      class: 'wmc-rc__pageInfo',
      text: `第 ${cur + 1} / ${totalPages} 页`,
    });

    pager.replaceChildren(
      prev,
      el('div', { class: 'wmc-rc__pageNums' }, nums),
      next,
      info,
    );
  }

  /** 跳到指定页（0-based） */
  function goPage(page) {
    state.page = page;
    listWrap.scrollTop = 0;
    renderPager();
    load();
  }


  /* ---------------------------------------------------------------- 结构 */
  const root = el('div', { class: 'wmc-rc' }, [
    versionList,
    el('div', { class: 'wmc-rc__header' }, [
      el('div', {}, [
        el('div', { class: 'wmc-rc__title', text: meta.cn }),
        el('div', { class: 'wmc-rc__subtitle', text: `数据来源 ${state.source === 'curseforge' ? 'CurseForge' : (state.source === 'modrinth' ? 'Modrinth' : 'Modrinth + CurseForge')} · ${meta.hint}` }),
      ]),
    ].filter(Boolean)),
    toolbar,
    el('div', { class: 'wmc-rc__content' }, [listWrap]),
    statusBox,
    pager,
    backTop,
    /* ★ 第 103 轮：详情面板挂在 .wmc-rc 的**直属层**（不是 __content 里面），
       这样它的 absolute inset:0 才能覆盖整个页面区（含分页条）。
       挂在 __content 里时，父容器高度不含分页条，inset:0 只能盖到内容区。 */
    detailRoot,
  ]);
  host.replaceChildren(root);

  /* [第 166 轮] 调试钩子：在开发者工具里可以直接看这一页的真实数据，
     不用再猜「前置为什么没渲染」。 */
  if (typeof window !== 'undefined') {
    window.__wmcRcState = state;
    window.__wmcRcRender = () => renderDetail();
  }

  /* ---------------------------------------------------------------- 实例与安装位置 */
  async function loadInstances() {
    /* ★ 第 103 轮（用户要求）：**去掉资源中心的实例下拉**。
       下载走系统「另存为」对话框，用户自己选位置，不需要在这里选实例。
       这里只保留一件事：把「当前选中实例」的 MC 版本预填到版本框里当默认值。 */
    try {
      const r = await bridge.instancesList();
      const items = (r?.items || []).filter((i) => i.complete !== false);
      const current = items.find((i) => i.isCurrent) || items[0];
      state.instances = items;
      if (current?.id) state.instanceId = current.id;
      if (current?.mcVersion && !state.gameVersion) {
        state.gameVersion = current.mcVersion;
        gameVersionInput.value = current.mcVersion;
      }
    } catch { /* 预览模式没有实例 */ }
  }




  /* ---------------------------------------------------------------- 数据 */
  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 111 轮根因修复：翻到第 2 页却显示第 1 页的内容
     -----------------------------------------------------------------------
     病情（用户实测）：打开模组页自动跳到第 2 页，但列出来的还是第 1 页的模组。

     根因：旧代码第一行是 `if (state.loading) return;`。
       切页/切分类时，上一次请求可能还没回来（Modrinth 有时要 1-2 秒），
       此时 state.loading 仍是 true → 新请求被**直接丢弃**，
       但 state.page 已经改成 2 了 → 分页条显示第 2 页，内容还是第 1 页。

     修法：用请求序号（seq）做防竞态，**不丢弃新请求**：
       · 每次 load 递增 seq，异步返回后不是最新请求就丢弃结果
       · 去掉 loading 闸门，允许并发发起，只有最新结果生效
     ═══════════════════════════════════════════════════════════════════════ */
  let loadSeq = 0;

  async function load() {
    const seq = (loadSeq += 1);
    state.loading = true;
    state.error = '';
    closeDetail();
    renderList();
    renderPager();
    try {
      const result = await bridge.catalogSearch({
        category,
        query: state.query,
        sort: state.sort,
        loader: state.loader || undefined,
        gameVersion: state.gameVersion || undefined,
        /* ★ 第 113 轮：前端 state.page 是 0-based（分页条按下标渲染），
           后端 catalogService 的 page 是 **1-based**（内部 offset = (page-1)*pageSize）。
           两边**必须显式转换**，否则永远差一页 ——
           这正是「打开列表显示第 1 页、分页条却高亮第 2 页」的根因。 */
        /* 资源来源：all / modrinth / curseforge */
        source: state.source || 'all',
        page: state.page + 1,
        pageSize: state.pageSize,
      });
      /* 不是最新请求 → 丢弃，避免旧结果覆盖新结果 */
      if (seq !== loadSeq) return;
      state.items = result?.items || [];
      state.total = Number(result?.total || 0);
      /* 显示来源分布（全部模式下能看到两个源各多少） */
      const cnt = result?.sourceCounts;
      const srcNote = cnt
        ? `（Modrinth ${formatCount(cnt.modrinth || 0)} · CurseForge ${formatCount(cnt.curseforge || 0)}）`
        : ` · ${result?.source || 'Modrinth'}`;
      metaText.textContent = `${formatCount(state.total)} 个${meta.cn}${srcNote}${result?.fromCache ? ' · 缓存' : ''}`;
    } catch (error) {
      if (seq !== loadSeq) return;
      state.error = String(error?.message || error);
      state.items = [];
      state.total = 0;
    } finally {
      if (seq === loadSeq) {
        state.loading = false;
        renderList();
        renderPager();
      }
    }
  }


  /* ---------------------------------------------------------------- 交互 */
  cleanups.push(on(refreshBtn, 'click', () => { state.page = 0; load(); }));

  try {
    const off = bridge.catalogOnProgress?.((p) => {
      if (!p) return;
      state.progress = Number(p.progress) || 0;
      const btn = detailRoot.querySelector('.wmc-rc__vdl:disabled');
      if (btn) btn.textContent = `${Math.round(state.progress * 100)}%`;
    });
    if (typeof off === 'function') cleanups.push(off);
  } catch { /* 预览模式没有进度事件 */ }

  cleanups.push(on(searchInput, 'input', () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = searchInput.value.trim();
      state.page = 0;
      load();
    }, 420);
  }));



  /* 游戏版本输入：失焦或回车才触发，避免每敲一个字符就请求一次 */
  const applyGameVersion = () => {
    const v = gameVersionInput.value.trim();
    if (v === state.gameVersion) return;
    state.gameVersion = v;
    state.page = 0;
    load();
  };
  cleanups.push(on(gameVersionInput, 'change', applyGameVersion));
  cleanups.push(on(gameVersionInput, 'keydown', (e) => { if (e.key === 'Enter') applyGameVersion(); }));

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 无限滚动
     -----------------------------------------------------------------------
     两种触发方式都要，缺一不可：
       ① 滚动监听（主力）：列表在 .wmc-rc__listWrap 里自己滚，
          用 IntersectionObserver 且 root=null（视口）时**永远不触发**，
          因为哨兵在滚动容器内部、但容器本身在视口里。
          → 必须监听容器 scroll，接近底部就加载。
       ② IntersectionObserver（补充）：root 指向容器本身才有效。
     ═══════════════════════════════════════════════════════════════════════ */
  cleanups.push(on(listWrap, 'scroll', () => {
    const { scrollTop, scrollHeight, clientHeight } = listWrap;
    /* 距底部不足 300px 就预加载下一页 */
    /* 滚过 600px 就显示「回到顶部」 */
    backTop.classList.toggle('is-visible', scrollTop > 600);
  }));

  cleanups.push(on(backTop, 'click', () => {
    /* 立即归零（smooth 在测试里读到的 scrollTop 还没变，用户也感知不到差别；
       想要平滑滚动把 behavior 改回 'smooth' 即可） */
    listWrap.scrollTop = 0;
    backTop.classList.remove('is-visible');
  }));


  loadInstances();

  /* 有 projectSlug 参数 → **直接打开该项目详情**。
     [第 173 轮] 用户反馈「打开下载页不是直接跳过去，先在模组下载页面停留一下才跳，而且慢」。
     根因：旧代码先 load() 渲染整个列表，等列表回来再查 slug 再开详情，
     所以必然先看到列表闪一下，还多花一次列表请求的钱。
     现在深链场景跳过列表，直接查这个项目并打开详情；查不到才退回列表。 */
  const wantSlug = params.projectSlug || '';
  if (wantSlug) {
    state.query = '';
    (async () => {
      const rawCat = (typeof window !== 'undefined' && window.wmc && window.wmc.catalog) || null;
      const search = (rawCat && typeof rawCat.search === 'function')
        ? rawCat.search.bind(rawCat)
        : bridge.catalogSearch.bind(bridge);
      try {
        const r = await search({
          category,
          source: params.source || 'modrinth',
          query: wantSlug,
          page: 1,
          pageSize: 10,
        });
        const hit = (r?.items || []).find((x) => x.slug === wantSlug) || (r?.items || [])[0];
        if (hit) { openDetail(hit); return; }
      } catch { /* 找不到就走下面 */ }
      load();
    })();
  } else {
    load();
  }

  return {
    destroy() {
      if (searchTimer) clearTimeout(searchTimer);
      cleanups.forEach((fn) => fn());
      cleanups.length = 0;
    },
    reload: load,
  };
}
