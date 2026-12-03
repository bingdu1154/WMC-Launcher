/**
 * WMC 启动器 · 资源中心数据服务（模组 / 整合包 / 资源包 / 光影 / 地图 / 数据包 / 插件）
 * ===========================================================================
 * 数据源（多源，按顺序尝试）：
 *   ① Modrinth 官方 API  —— 搜索/版本/详情全部可用，免密钥，国内直连（实测 0.3-1.1s）
 *   ② CurseForge（cfwidget 公开接口）—— 只支持「按项目查详情」，不支持搜索，
 *      作为「详情补全 + 备用下载地址」的第二源。
 *
 * 为什么不用 CurseForge 官方 api.curseforge.com：
 *   实测无 Key 直接 403（`Forbidden: API Key missing or invalid`），
 *   网页端 www.curseforge.com 也 403（Cloudflare）。这是硬性限制，不是没努力。
 *   cfwidget 是社区维护的公开只读接口，能拿到标题/简介/缩略图/下载量/文件列表。
 *
 * ★ 本轮的三个重点改进（用户反馈「全是英文 / 没图标 / 页面草率」）：
 *   ① **类型中文化**：categories 里是 `optimization` / `library` / `decoration` 这种
 *      英文 slug，界面直接显示很难看。这里做一张映射表翻成中文。
 *   ② **图标**：Modrinth 的 icon_url 走 cdn.modrinth.com，CSP 已放开；
 *      没有图标的给一个「首字母 + 类别色」的占位块。
 *   ③ **版本/加载器联动**：把当前选中的实例信息带进来，默认筛选到它，
 *      用户点开详情就能直接下「对这个实例可用」的版本。
 */
'use strict';

const http = require('./wmc-http.js');

const wiki = require('./wmc-wiki-service.js');
const cfUrlHelper = require('./wmc-cf-url.js');

const MODRINTH = 'https://api.modrinth.com/v2';
const CFWIDGET = 'https://api.cfwidget.com';

/** 七类资源 */
const CATEGORIES = [
  { key: 'mod', projectType: 'mod', label: '模组', en: 'MODS', icon: 'cube', defaultSort: 'relevance', dir: 'mods' },
  { key: 'modpack', projectType: 'modpack', label: '整合包', en: 'MODPACKS', icon: 'pack', defaultSort: 'relevance', dir: 'modpacks' },
  { key: 'resourcepack', projectType: 'resourcepack', label: '资源包', en: 'RESOURCEPACKS', icon: 'palette', defaultSort: 'relevance', dir: 'resourcepacks' },
  { key: 'shader', projectType: 'shader', label: '光影', en: 'SHADERS', icon: 'shader', defaultSort: 'relevance', dir: 'shaderpacks' },
  { key: 'map', projectType: 'datapack', label: '地图', en: 'MAPS', icon: 'map', defaultSort: 'relevance', dir: 'saves', subFilter: 'worldgen' },
  { key: 'datapack', projectType: 'datapack', label: '数据包', en: 'DATAPACKS', icon: 'book', defaultSort: 'relevance', dir: 'datapacks' },
  { key: 'plugin', projectType: 'plugin', label: '服务器插件', en: 'PLUGINS', icon: 'plug', defaultSort: 'relevance', dir: 'plugins' },
];

const SORTS = [
  { key: 'relevance', label: '综合排序' },
  { key: 'downloads', label: '下载最多' },
  { key: 'follows', label: '关注最多' },
  { key: 'newest', label: '最近发布' },
  { key: 'updated', label: '最近更新' },
];

/* ══════════════════════════════════════════════════════════════════════════
   ① 分类名词中文化
   ---------------------------------------------------------------------------
   Modrinth 的 categories 是英文 slug（optimization / library / decoration…），
   直接显示在卡片上就是一堆英文。这张表覆盖常见 slug，
   表里没有的保留原文（总比瞎翻译好）。
   ══════════════════════════════════════════════════════════════════════════ */
const CATEGORY_CN = {
  /* 通用 */
  library: '支持库', api: '前置库', optimization: '性能优化', utility: '实用工具',
  decoration: '装饰', storage: '存储', worldgen: '世界生成', adventure: '冒险',
  magic: '魔法', technology: '科技', equipment: '装备', mobs: '生物', food: '食物',
  game_mechanics: '玩法机制', transportation: '运输', mob_drops: '生物掉落',
  crafting: '合成', farming: '农业', mini_game: '小游戏', combat: '战斗',
  management: '管理', social: '社交', economy: '经济', questing: '任务',
  scripted: '脚本', serverside: '仅服务端', datapack: '数据包',
  /* 资源包 / 光影 */
  realistic: '写实', fantasy: '奇幻', simplistic: '简约', vanilla_like: '原版风格',
  medieval: '中世纪', modern: '现代', cartoon: '卡通', cute: '可爱',
  atmospheric: '氛围', lighting: '光照', realistic_water: '水体',
  high: '高配', medium: '中配', low: '低配', potato: '低配',
  shaders: '光影', bloom: '泛光', color_enhancement: '色彩增强',
  /* 加载器（保持原名更清楚，但也给中文标注） */
  fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt',
  iris: 'Iris', optifine: 'OptiFine', canvas: 'Canvas',
  /* 插件相关 */
  paper: 'Paper', spigot: 'Spigot', bukkit: 'Bukkit', purpur: 'Purpur',
  velocity: 'Velocity', folia: 'Folia', bungeecord: 'BungeeCord',
  /* 地图 */
  parkour: '跑酷', puzzle: '解谜', survival: '生存', horror: '恐怖',
  city: '城市', landscape: '景观',
  /* 补充：实测未覆盖的 slug */
  babric: 'Babric', cursed: '诅咒', game_mechanics: '玩法机制',
  'game-mechanics': '玩法机制', modloader: '加载器', neoforge_extra: 'NeoForge 扩展',
  /* 资源包/光影实测常见 */
  '16x': '16x', '32x': '32x', '64x': '64x', '128x': '128x', '256x': '256x',
  '512x+': '512x+', blocks: '方块', entities: '实体', environment: '环境',
  fonts: '字体', gui: '界面', items: '物品', audio: '音效', core_shaders: '核心光影',
  reflections: '反射', shadows: '阴影', path_tracing: '光追',
};

/** 清洗描述里的 HTML 实体与标签（Modrinth 的 description 偶尔带 &amp; 之类） */
function cleanText(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .trim();
}

/** 加载器 slug → 展示名（保留公认英文名，只是首字母大写；非加载器的给中文） */
function loaderCn(slug) {
  const s = String(slug || '').toLowerCase();
  const map = {
    fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt',
    iris: 'Iris', optifine: 'OptiFine', canvas: 'Canvas',
    paper: 'Paper', spigot: 'Spigot', bukkit: 'Bukkit', purpur: 'Purpur',
    folia: 'Folia', velocity: 'Velocity', bungeecord: 'Bungee',
    sponge: 'Sponge', datapack: '数据包', minecraft: '原版',
  };
  return map[s] || slug;
}

/** 英文 slug → 中文（找不到就原样返回） */
function cnTag(slug) {
  const k = String(slug || '').toLowerCase().replace(/\s+/g, '_');
  return CATEGORY_CN[k] || String(slug || '');
}

/* 缓存 */
const cache = new Map();
const CACHE_MS = 5 * 60 * 1000;
const keyOf = (p) => JSON.stringify(p);

function categoryOf(key) {
  return CATEGORIES.find((c) => c.key === key) || CATEGORIES[0];
}

/* ══════════════════════════════════════════════════════════════════════════
   ② 搜索
   ══════════════════════════════════════════════════════════════════════════ */

function buildFacets(params = {}) {
  const category = categoryOf(params.category);
  const facets = [[`project_type:${category.projectType}`]];

  /* 地图：Modrinth 没有独立 map 类型，用 datapack + worldgen 近似 */
  if (category.key === 'map') facets.push(['categories:worldgen']);

  if (params.gameVersion) facets.push([`versions:${params.gameVersion}`]);
  if (params.loader) facets.push([`categories:${params.loader}`]);
  return facets;
}

/* ══════════════════════════════════════════════════════════════════════════════
   ★ 第 114 轮（用户要求）：支持「全部 / Modrinth / CurseForge」三种来源
   ------------------------------------------------------------------------------
   语义：
     source='all'          → 两个源都查，结果**交替合并**（重复的保留，不去重）
     source='modrinth'     → 只查 Modrinth
     source='curseforge'   → 只查 CurseForge（走 mcimirror 镜像，不需要 API Key）

   为什么重复也保留：用户明确说「有重复的也没问题」——
   同一个模组在两个平台上是两个独立的发布页/版本，合并去重反而会丢信息。
   ══════════════════════════════════════════════════════════════════════════════ */

const SOURCE_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'modrinth', label: 'Modrinth' },
  { value: 'curseforge', label: 'CurseForge' },
];

/**
 * 多源搜索（对外入口，替代原来的单一 search）
 * @param {object} params  除原有字段外，新增 params.source
 */
async function searchAllSources(params = {}) {
  const source = String(params.source || 'all').toLowerCase();

  /* 单一来源：直接转发 */
  if (source === 'curseforge') {
    const cf = require('./wmc-curseforge-service.js');
    /* ★ 第 118 轮：CurseForge 也做中文改写 + 匹配度重排，
       和 Modrinth 保持一致体验（用户搜「机械动力」两边都要对） */
    const q = String(params.query || '').trim();
    let cfQuery = q;
    let cfSlugs = [];
    if (q && /[一-龥]/.test(q)) {
      try {
        const sug = wiki.suggestSlugs(q);
        cfSlugs = (sug?.slugs || []).slice(0, 3);
        if (cfSlugs.length) cfQuery = cfSlugs[0];
      } catch { /* 忽略 */ }
    }

    const r = await cf.search({ ...params, query: cfQuery });
    const cat = categoryOf(params.category || 'mod');
    return {
      ...r,
      items: rankByRelevance(r.items || [], q, cfSlugs),
      query: q,
      rewritten: cfQuery !== q ? cfQuery : '',
      label: cat.label,
      en: cat.en,
      sourceOptions: SOURCE_OPTIONS,
    };
  }
  if (source === 'modrinth') {
    const r = await search(params);
    return {
      ...r,
      /* 每个 item 也标上来源，前端可以统一显示来源徽标 */
      items: (r.items || []).map((it) => ({ ...it, source: 'Modrinth', sourceId: 'modrinth' })),
      source: 'Modrinth',
      sourceId: 'modrinth',
      sourceOptions: SOURCE_OPTIONS,
    };
  }

  /* 全部：两个源并发查，交替合并 */
  const pageSize = Math.min(50, Math.max(1, Number(params.pageSize) || 20));
  const halfSize = Math.max(1, Math.ceil(pageSize / 2));
  const nextPage = Math.max(1, Number(params.page) || 1);

  const [mrResult, cfResult] = await Promise.allSettled([
    search({ ...params, page: nextPage, pageSize: halfSize }),
    require('./wmc-curseforge-service.js').search({ ...params, page: nextPage, pageSize: halfSize }),
  ]);

  const mrItems = mrResult.status === 'fulfilled' ? (mrResult.value.items || []) : [];
  const cfItems = cfResult.status === 'fulfilled' ? (cfResult.value.items || []) : [];
  const mrTotal = mrResult.status === 'fulfilled' ? Number(mrResult.value.total || 0) : 0;
  const cfTotal = cfResult.status === 'fulfilled' ? Number(cfResult.value.total || 0) : 0;

  /* 交替合并：A1 B1 A2 B2 … 这样两种来源都能出现在第一屏 */
  const merged = [];
  const len = Math.max(mrItems.length, cfItems.length);
  for (let i = 0; i < len; i += 1) {
    if (mrItems[i]) merged.push({ ...mrItems[i], source: 'Modrinth', sourceId: 'modrinth' });
    if (cfItems[i]) merged.push({ ...cfItems[i], source: 'CurseForge', sourceId: 'curseforge' });
  }

  const cat = categoryOf(params.category || 'mod');
  const errors = [];
  if (mrResult.status === 'rejected') errors.push('Modrinth：' + String(mrResult.reason?.message || mrResult.reason));
  if (cfResult.status === 'rejected') errors.push('CurseForge：' + String(cfResult.reason?.message || cfResult.reason));

  const total = mrTotal + cfTotal;
  return {
    category: cat.key,
    label: cat.label,
    en: cat.en,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    page: nextPage,
    pageSize,
    sort: params.sort || cat.defaultSort,
    items: merged,
    source: '全部',
    sourceId: 'all',
    sourceCounts: { modrinth: mrTotal, curseforge: cfTotal },
    sourceErrors: errors,
    sourceOptions: SOURCE_OPTIONS,
  };
}

async function search(params = {}) {
  const category = categoryOf(params.category || 'mod');
  const page = Math.max(1, Number(params.page) || 1);
  const pageSize = Math.min(50, Math.max(1, Number(params.pageSize) || 20));
  const sort = SORTS.some((s) => s.key === params.sort) ? params.sort : category.defaultSort;

  const key = keyOf({
    category: category.key, query: params.query || '',
    gameVersion: params.gameVersion || '', loader: params.loader || '',
    sort, page, pageSize,
  });

  if (!params.force) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      return { ...hit.data, fromCache: true, cachedAt: new Date(hit.at).toISOString() };
    }
  }

  const url = new URL(`${MODRINTH}/search`);
  url.searchParams.set('limit', String(pageSize));
  url.searchParams.set('offset', String((page - 1) * pageSize));
  url.searchParams.set('index', sort);
  url.searchParams.set('facets', JSON.stringify(buildFacets({ ...params, category: category.key })));
  /* ═══════════════════════════════════════════════════════════════════════════
     ★ 第 118 轮根因修复（用户反馈）：
       「我搜一个比如『机械动力』它第一个不是机械动力本身，
        搜索机制有问题，匹配度高才搜索出来，一点关系没得也能搜索出来，
        而且翻译之后的不识别中文」
     ---------------------------------------------------------------------------
     根因：
       ① Modrinth 只在**英文 title / slug** 上匹配，中文「机械动力」命中不到 Create；
       ② 它返回全文检索模糊结果，含大量无关项；
       ③ 结果按 popularity 排，本体可能排在附加包后面。

     修法（三层）：
       ① 中文 → 英文 slug 改写（译名库反查 suggestSlugs）
       ② 查询串附上 slug，让 Modrinth 能命中本体
       ③ 拿回结果后本地按匹配度重排（见 rankByRelevance）
     ═══════════════════════════════════════════════════════════════════════════ */
  const query = String(params.query || '').trim();
  let searchQuery = query;

  /* ① 中文查询 → 候选 slug */
  let cnSlugs = [];
  if (query && /[\u4e00-\u9fa5]/.test(query)) {
    try {
      const sug = wiki.suggestSlugs(query);
      cnSlugs = (sug?.slugs || []).slice(0, 3);
      if (cnSlugs.length) {
        /* ★ 关键：Modrinth 的多词查询是 **AND** 逻辑，
           「机械动力 create」要求同时含两者 → 0 结果。
           所以中文查询时**只用 slug** 去搜，中文本身丢弃。 */
        searchQuery = cnSlugs[0];
        console.log('[WMC] 中文查询改写：' + query + ' → ' + searchQuery);
      }
    } catch { /* 译名库不可用就原样搜 */ }
  }

  if (searchQuery) url.searchParams.set('query', searchQuery);

  let json;
  try {
    const res = await http.fetchJsonResilient(url.toString(), {
      preferMirror: false, retries: 3, timeoutMs: 25000,
      headers: { 'User-Agent': 'WMC-Launcher/1.0 (github.com/wmc-launcher)' },
    });
    json = res.json;
  } catch (error) {
    const err = new Error(`Modrinth 请求失败：${String(error?.message || error).split('\n')[0]}`);
    err.code = 'CATALOG_REQUEST_FAILED';
    throw err;
  }

  const data = {
    category: category.key,
    label: category.label,
    en: category.en,
    total: Number(json?.total_hits || 0),
    totalPages: Math.max(1, Math.ceil(Number(json?.total_hits || 0) / pageSize)),
    page, pageSize, sort,
    items: rankByRelevance((json?.hits || []).map(normalizeHit), query, cnSlugs),
    source: 'Modrinth',
  };

  cache.set(key, { at: Date.now(), data });
  return { ...data, fromCache: false, cachedAt: new Date().toISOString() };
}

/* ══════════════════════════════════════════════════════════════════════════════
   ★ 第 118 轮：按「查询匹配度」重排搜索结果
   ------------------------------------------------------------------------------
   用户抱怨：「一点关系都没得也能搜索出来」。
   Modrinth 的全文检索会返回大量弱相关项，而且按 popularity 排。

   这里做本地重排，打分规则（分越高越靠前）：
     100  title 或中文名**完全等于**查询
      80  title 或中文名**以查询开头**
      60  title 或中文名**包含**查询
      40  查询命中 slug
      20  查询命中 tags
       0  只是全文检索命中（不相干）
   同分时按下载量降序，保证本体（下载量高）在前。
   ══════════════════════════════════════════════════════════════════════════════ */
function rankByRelevance(items, query, cnSlugs) {
  const q = String(query || '').trim();
  if (!q || !items.length) return items;

  const lower = q.toLowerCase();
  const slugSet = new Set((cnSlugs || []).map((x) => String(x).toLowerCase()));

  const scoreOf = (it) => {
    const title = String(it.title || '').toLowerCase();
    const cn = String(it.cnName || '').toLowerCase();
    const slug = String(it.slug || '').toLowerCase();
    const tags = (it.tags || []).join(' ').toLowerCase();

    /* 完全相等 */
    if (title === lower || cn === lower) return 100;
    /* 中文名去掉括号后完全相等也算 */
    const cnBase = cn.replace(/\s*\([^)]*\)\s*/g, '').trim();
    if (cnBase && cnBase === lower) return 100;
    /* 开头匹配 */
    if (title.startsWith(lower) || cn.startsWith(lower) || cnBase.startsWith(lower)) return 80;
    /* 包含 */
    if (title.includes(lower) || cn.includes(lower)) return 60;
    /* slug 命中（中文查询改写成 slug 的情况） */
    if (slugSet.size && slugSet.has(slug)) return 75;
    if (slug.includes(lower)) return 50;
    /* tags */
    if (tags.includes(lower)) return 20;
    return 0;
  };

  return items
    .map((it, i) => ({ it, i, score: scoreOf(it) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const da = Number(a.it.downloads || 0);
      const db = Number(b.it.downloads || 0);
      if (db !== da) return db - da;
      return a.i - b.i;
    })
    .filter((x) => x.score > 0 || !q)   /* 完全不相干的直接丢掉 */
    .map((x) => x.it);
}

/** Modrinth hit → 卡片字段（含中文标签） */
function normalizeHit(hit) {
  const raw = Array.isArray(hit.categories) ? hit.categories : [];
  const loaderTags = raw.filter((c) => /^(fabric|forge|neoforge|quilt|iris|optifine)$/i.test(c));
  const typeTags = raw.filter((c) => !loaderTags.includes(c));

  /* 支持的游戏版本：Modrinth 给的是完整列表，卡片上显示前两个 + "+" */
  const versions = Array.isArray(hit.versions) ? hit.versions : [];
  const latestVersions = versions.slice(-2).reverse();
  const versionLabel = latestVersions.length
    ? (latestVersions.length > 1 ? `${latestVersions[0]} +` : latestVersions[0])
    : '';

  /* ★ 第 116 轮：查 MC 百科译名（照抄 PCL2 的内置数据库做法） */
  const hitSlug = String(hit.slug || '');
  const cnName = wiki.translate({ slug: hitSlug, source: 'modrinth' });

  return {
    id: String(hit.project_id || hit.slug || ''),
    slug: hitSlug,
    cnName,
    title: String(hit.title || '(无标题)'),
    author: String(hit.author || ''),
    description: cleanText(hit.description),
    iconUrl: String(hit.icon_url || ''),
    downloads: Number(hit.downloads || 0),
    follows: Number(hit.follows || 0),
    /* 原始英文标签 */
    categories: raw,
    /* 中文标签（界面显示这个） */
    tagsCn: typeTags.map(cnTag).filter(Boolean).slice(0, 4),
    /* 加载器（保持英文原名，玩家都认这个） */
    loaders: loaderTags.map((l) => l.charAt(0).toUpperCase() + l.slice(1)),
    versionLabel,
    projectType: String(hit.project_type || ''),
    dateModified: String(hit.date_modified || ''),
    latestVersion: String(hit.latest_version || ''),
    license: String(hit.license || ''),
    pageUrl: `https://modrinth.com/${projectPageSlug(hit.project_type)}/${hit.slug || hit.project_id}`,
    /* 这个包同时存在于哪个源（用于「多源下载」提示） */
    sources: ['Modrinth'],
  };
}

function projectPageSlug(type) {
  const map = {
    mod: 'mod', modpack: 'modpack', resourcepack: 'resourcepack',
    shader: 'shader', datapack: 'datapack', plugin: 'plugin',
  };
  return map[String(type || '')] || 'project';
}

/* ══════════════════════════════════════════════════════════════════════════
   ③ 版本列表（详情面板展开用）
   ---------------------------------------------------------------------------
   返回**全量历史版本**，按发布时间倒序。界面按游戏版本折叠：
     26.3  ▸ 3 个版本
     26.2  ▸ 1 个版本
   ══════════════════════════════════════════════════════════════════════════ */
async function projectVersions(idOrSlug, filter = {}) {
  const id = encodeURIComponent(String(idOrSlug || '').trim());
  if (!id) throw new Error('缺少项目 id');

  const url = new URL(`${MODRINTH}/project/${id}/version`);
  if (filter.loader) url.searchParams.append('loaders', JSON.stringify([filter.loader]));

  const res = await http.fetchJsonResilient(url.toString(), {
    preferMirror: false, retries: 2, timeoutMs: 25000,
    headers: { 'User-Agent': 'WMC-Launcher/1.0' },
  });
  const list = Array.isArray(res.json) ? res.json : [];

  const mapped = list.map((v) => ({
    id: String(v.id || ''),
    versionNumber: String(v.version_number || ''),
    name: String(v.name || ''),
    releaseType: String(v.version_type || 'release'),
    releaseTypeCn: ({ release: '正式版', beta: '测试版', alpha: '内测版' })[String(v.version_type)] || '',
    gameVersions: Array.isArray(v.game_versions) ? v.game_versions : [],
    /* ★ 第 101 轮：loaders 去重并压缩。
       Modrinth 的 plugin 会把 bukkit/folia/paper/purpur/spigot 全列出来，
       界面上这一串会撑爆单元格、和相邻字段重叠（用户反馈的"字体重合"）。
       规则：去重 → 保留前 3 个 → 其余用 "+N" 表示。 */
    loaders: (() => {
      const arr = Array.isArray(v.loaders) ? [...new Set(v.loaders.map((x) => String(x).toLowerCase()))] : [];
      if (!arr.length) return [];
      if (arr.length <= 3) return arr.map(loaderCn);
      return [...arr.slice(0, 3).map(loaderCn), `+${arr.length - 3}`];
    })(),
    datePublished: String(v.date_published || ''),
    downloads: Number(v.downloads || 0),
    files: (v.files || []).map((f) => ({
      url: String(f.url || ''),
      /* 第 120 轮：统一形状，给安装器逐个尝试（Modrinth 通常只有一个地址） */
      allUrls: cfUrlHelper.expandAll([String(f.url || '')]),
      filename: String(f.filename || ''),
      size: Number(f.size || 0),
      primary: !!f.primary,
      hashes: f.hashes || {},
    })),
    /* ★ 第 102 轮（用户要求「有前置条件要像参考图那样显示」）：
       Modrinth 的 version.dependencies 里 dependency_type 有四种：
         required   必需（不装就跑不起来）
         optional   可选
         incompatible 冲突
         embedded   已内置（不用管）
       这里只保留 required，并带上项目 id 供界面查名字。 */
    dependencies: (v.dependencies || []).filter((d) => d && d.dependency_type === 'required'),
  }));

  mapped.sort((a, b) => String(b.datePublished).localeCompare(String(a.datePublished)));

  /* 按游戏版本分组（折叠用）。一个版本可能支持多个 mc 版本，
     归到它支持的**最新**那个，避免重复出现在每组里。 */
  const groups = new Map();
  for (const v of mapped) {
    const gv = pickPrimaryGameVersion(v.gameVersions);
    if (!groups.has(gv)) groups.set(gv, []);
    groups.get(gv).push(v);
  }

  const grouped = [...groups.entries()].map(([gameVersion, versions]) => ({
    gameVersion,
    count: versions.length,
    versions,
    /** 是不是快照版（26w14a / 26.4-snapshot-10 这种） */
    isSnapshot: isSnapshotVersion(gameVersion),
  }));

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 排序规则（用户反馈「打开全是快照版，看不到自己要的正式版」）：
       Modrinth 的 versions 里混着大量快照（26.4-snapshot-10、26w14a…），
       按版本号倒序排的话，快照会把正式版全挤到后面几十屏。

       正确做法：
         ① **正式版优先**（isSnapshot=false 的组排前面）
         ② 正式版内部按版本号倒序（1.21.1 > 1.21 > 1.20.6）
         ③ 快照版统一排在最后，内部也倒序
     这样用户打开详情第一眼看到的就是 1.21.1 / 1.20.1 这些他真正在用的版本。
     ═══════════════════════════════════════════════════════════════════════ */
  grouped.sort((a, b) => {
    if (a.isSnapshot !== b.isSnapshot) return a.isSnapshot ? 1 : -1;
    return compareVersion(b.gameVersion, a.gameVersion);
  });

  /* 胶囊条同理：正式版在前，快照在后 */
  const allGameVersions = [...new Set(mapped.flatMap((v) => v.gameVersions))];
  const releaseVersions = allGameVersions.filter((v) => !isSnapshotVersion(v))
    .sort((a, b) => compareVersion(b, a));
  const snapshotVersions = allGameVersions.filter((v) => isSnapshotVersion(v))
    .sort((a, b) => compareVersion(b, a));

  return {
    total: mapped.length,
    filtered: mapped,
    groups: grouped,
    /** 正式版在前、快照在后 */
    availableGameVersions: [...releaseVersions, ...snapshotVersions],
    releaseGameVersions: releaseVersions,
    snapshotGameVersions: snapshotVersions,
    releaseGroupCount: grouped.filter((g) => !g.isSnapshot).length,
    snapshotGroupCount: grouped.filter((g) => g.isSnapshot).length,
  };
}

/**
 * 判断一个 mc 版本号是不是快照
 * 快照的两种写法：
 *   · 26w14a    （周快照：年份 w 周数 + 字母）
 *   · 26.4-snapshot-10 / 1.21-snapshot-3  （Modrinth 扰动过的形式）
 * 正式版永远形如 1.21.1 / 26.3 / 1.20
 */
function isSnapshotVersion(v) {
  const s = String(v || '');
  if (/snapshot/i.test(s)) return true;
  /* 周快照：26w14a */
  if (/^\d{2}w\d{2}[a-z]$/i.test(s)) return true;
  /* 预览版：26.3-pre-3 / 1.21.1-pre1 / 26.2-rc-1 / -beta2 / -alpha1
     ★ 注意 `-pre-3` 这种**带第二个连字符**的写法（Modrinth 就是这么标的），
       正则要允许中间的连字符，否则匹配不到（实测踩过）。 */
  if (/[-_](pre|rc|beta|alpha|snapshot)[-_]?\d*$/i.test(s)) return true;
  return false;
}

/** 从 ["1.21.1","1.20.1"] 里挑「最主要」的那个（优先正式版本号） */
function pickPrimaryGameVersion(list) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return '未知';
  const release = arr.filter((v) => /^\d+\.\d+(\.\d+)?$/.test(v));
  const pool = release.length ? release : arr;
  return pool.slice().sort((a, b) => compareVersion(b, a))[0];
}

/** 版本号比较：1.21.1 > 1.21 > 1.20.6 */
function compareVersion(a, b) {
  const pa = String(a || '').split(/[.\-+]/).map((x) => (isNaN(Number(x)) ? 0 : Number(x)));
  const pb = String(b || '').split(/[.\-+]/).map((x) => (isNaN(Number(x)) ? 0 : Number(x)));
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

/* ══════════════════════════════════════════════════════════════════════════
   ④ 详情（含 CurseForge 兜底）
   ══════════════════════════════════════════════════════════════════════════ */
async function projectDetail(idOrSlug) {
  const id = encodeURIComponent(String(idOrSlug || '').trim());
  if (!id) throw new Error('缺少项目 id');

  const res = await http.fetchJsonResilient(`${MODRINTH}/project/${id}`, {
    preferMirror: false, retries: 2, timeoutMs: 25000,
    headers: { 'User-Agent': 'WMC-Launcher/1.0' },
  });
  const j = res.json || {};
  return {
    id: String(j.id || ''),
    slug: String(j.slug || ''),
    title: String(j.title || ''),
    description: String(j.description || ''),
    body: String(j.body || ''),
    iconUrl: String(j.icon_url || ''),
    downloads: Number(j.downloads || 0),
    followers: Number(j.followers || 0),
    categories: (j.categories || []).map(cnTag),
    loaders: j.loaders || [],
    gameVersions: j.game_versions || [],
    projectType: String(j.project_type || ''),
    sourceUrl: String(j.source_url || ''),
    issuesUrl: String(j.issues_url || ''),
    license: j.license || {},
  };
}

/**
 * CurseForge 详情（走 cfwidget 公开接口）
 * 官方 api.curseforge.com 无 Key 一律 403，这是唯一可用的只读途径。
 * 支持传 slug（如 "jei"）或 projectId。
 * @param {string} slugOrId
 * @param {string} cfType 形如 mc-mods / mc-mods（整合包用 modpacks）
 */
async function curseforgeDetail(slugOrId, cfType = 'mc-mods') {
  const id = encodeURIComponent(String(slugOrId || '').trim());
  if (!id) throw new Error('缺少 CurseForge slug');
  const url = `${CFWIDGET}/minecraft/${cfType}/${id}`;
  const res = await http.fetchJsonResilient(url, {
    preferMirror: false, retries: 2, timeoutMs: 20000,
    headers: { 'User-Agent': 'WMC-Launcher/1.0' },
  });
  const j = res.json || {};
  return {
    source: 'CurseForge',
    id: String(j.id || ''),
    title: String(j.title || ''),
    summary: String(j.summary || ''),
    thumbnail: String(j.thumbnail || ''),
    downloads: Number(j.downloads?.total || 0),
    monthlyDownloads: Number(j.downloads?.monthly || 0),
    categories: (j.categories || []).map((c) => c.name || cnTag(c)),
    url: String(j.urls?.curseforge || ''),
    files: (j.files || []).map((f) => ({
      id: f.id, name: f.name, displayName: f.display,
      type: f.type, version: f.version, size: f.size,
      uploadedAt: f.uploaded_at, url: f.url,
    })),
  };
}

/**
 * 批量取项目简要信息（用于把依赖的 project_id 翻成「名字 + 图标」）
 * @param {string[]} ids
 */
/* ===========================================================================
   [第 160 轮] CurseForge 前置依赖（用户要求「CF 的也要有前置，模仿 PCL2」）
   ---------------------------------------------------------------------------
   cfwidget 那个免费只读接口**没有依赖字段**，所以之前 CF 资源只能没有前置。
   PCL2 的路子是走国内镜像转发官方 CurseForge API —— 效果等价于有 Key。
   这里用同样的思路：https://mod.mcimirror.top/curseforge/v1/...
   实测 /mods/{id} 的 latestFiles[].dependencies 里带 relationType：
     1=EmbeddedLibrary 2=Optional 3=Required 4=Tool 5=Incompatible 6=Include
   只要 3（必需）。
   =========================================================================== */
const CF_MIRROR = 'https://mod.mcimirror.top/curseforge/v1';

/** 取某个 CF 项目的必需前置（按游戏版本过滤，取不到就取最新文件） */
async function curseforgeRequiredDeps(modId, gameVersion = '') {
  const id = String(modId || '').trim();
  if (!id) return [];
  try {
    const res = await http.fetchJsonResilient(`${CF_MIRROR}/mods/${encodeURIComponent(id)}`, {
      preferMirror: false, retries: 2, timeoutMs: 15000,
      headers: { 'User-Agent': 'WMC-Launcher/1.0' },
    });
    const d = res.json?.data || res.json || {};
    const files = Array.isArray(d.latestFiles) ? d.latestFiles : [];
    if (!files.length) return [];
    /* 优先挑支持当前游戏版本的文件 */
    const pick = (gameVersion
      ? files.find((f) => Array.isArray(f.gameVersions) && f.gameVersions.includes(gameVersion))
      : null) || files[0];
    const deps = Array.isArray(pick.dependencies) ? pick.dependencies : [];
    return deps
      .filter((x) => x && Number(x.relationType) === 3 && x.modId)
      .map((x) => ({ project_id: String(x.modId), dependency_type: 'required' }));
  } catch {
    return [];
  }
}

/** CF 项目简要信息（给前置卡片用），形状和 Modrinth 的 projectsBrief 对齐 */
async function curseforgeBrief(ids = []) {
  const list = [...new Set((ids || []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 20);
  if (!list.length) return [];
  const out = [];
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const i = cursor;
      cursor += 1;
      if (i >= list.length) return;
      const id = list[i];
      try {
        const res = await http.fetchJsonResilient(`${CF_MIRROR}/mods/${encodeURIComponent(id)}`, {
          preferMirror: false, retries: 1, timeoutMs: 15000,
          headers: { 'User-Agent': 'WMC-Launcher/1.0' },
        });
        const d = res.json?.data || res.json || {};
        if (!d.id) continue;
        out.push({
          id: String(d.id),
          slug: String(d.slug || ''),
          title: String(d.name || ''),
          description: cleanText(d.summary),
          iconUrl: String(d.logo?.thumbnailUrl || d.logo?.url || ''),
          projectType: 'mod',
          downloads: Number(d.downloadCount || 0),
          tagsCn: (Array.isArray(d.categories) ? d.categories : []).map((c) => c?.name || '').filter(Boolean).slice(0, 3),
          dateModified: String(d.dateModified || ''),
          pageUrl: String(d.links?.websiteUrl || ''),
          source: 'CurseForge',
          sourceId: 'curseforge',
        });
      } catch { /* 单个失败跳过 */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
  return out;
}

async function projectsBrief(ids = [], source = '') {
  if (String(source).toLowerCase() === 'curseforge') return curseforgeBrief(ids);
  const list = [...new Set((ids || []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 20);
  if (!list.length) return [];
  const url = new URL(`${MODRINTH}/projects`);
  url.searchParams.set('ids', JSON.stringify(list));
  try {
    const res = await http.fetchJsonResilient(url.toString(), {
      preferMirror: false, retries: 2, timeoutMs: 20000,
      headers: { 'User-Agent': 'WMC-Launcher/1.0' },
    });
    const arr = Array.isArray(res.json) ? res.json : [];
    return arr.map((j) => ({
      id: String(j.id || ''),
      slug: String(j.slug || ''),
      title: String(j.title || ''),
      description: cleanText(j.description),
      iconUrl: String(j.icon_url || ''),
      projectType: String(j.project_type || ''),
      downloads: Number(j.downloads || 0),
      /* ★ 第 106 轮：前置卡片要显示分类标签和更新时间 */
      tagsCn: (Array.isArray(j.categories) ? j.categories : []).map(cnTag).filter(Boolean).slice(0, 3),
      dateModified: String(j.updated || j.date_modified || ''),
      pageUrl: `https://modrinth.com/${projectPageSlug(j.project_type)}/${j.slug || j.id}`,
    }));
  } catch {
    return [];
  }
}

module.exports = {
  searchAllSources,
  SOURCE_OPTIONS,
  CATEGORIES, SORTS, CATEGORY_CN,
  projectsBrief,
  curseforgeRequiredDeps,
  categoryOf, cnTag, buildFacets,
  search, projectVersions, projectDetail, curseforgeDetail,
  normalizeHit, compareVersion, pickPrimaryGameVersion, cleanText, isSnapshotVersion, loaderCn,
  clearCache: () => cache.clear(),
};
