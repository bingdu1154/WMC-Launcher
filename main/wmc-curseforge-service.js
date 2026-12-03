/**
 * WMC 启动器 · CurseForge 资源目录（走 mcimirror 镜像，不需要 API Key）
 * ===========================================================================
 * ★ 第 114 轮新增（用户要求：「pcl2 的 curseforge api 来源它的源码里面有你直接照抄」）
 *
 * 照抄 PCL2 的做法（Plain Craft Launcher 2/Modules/Minecraft/ModDownload.vb:1306-1314）：
 *
 *   Public Function DlSourceModGet(Original As String) As String
 *       Return Original.
 *           Replace("api.curseforge.com", "mod.mcimirror.top/curseforge").
 *           Replace("edge.forgecdn.net", "mod.mcimirror.top").
 *           ...
 *   End Function
 *
 * 也就是说：把官方 API 域名换成 mcimirror 镜像就行，**不需要 API Key**。
 *   （PCL2 开源版的 CurseForgeAPIKey 是从环境变量读的空字符串，
 *     它实际也靠镜像工作 —— ModSecret.vb:12）
 *
 * 实测可用：
 *   GET https://mod.mcimirror.top/curseforge/v1/mods/search
 *       ?gameId=432&classId=6&gameVersion=1.21.1&modLoaderType=4&index=0&pageSize=20
 *   → { data: [...], pagination: { totalCount } }
 *
 * CurseForge 的固定 ID：
 *   gameId  = 432（Minecraft）
 *   classId = 6   模组        / 4471 整合包 / 12 资源包 / 6552 光影
 *             6945 数据包     / 17   地图
 *   modLoaderType：1=Forge 4=Fabric 5=Quilt 6=NeoForge
 * ===========================================================================
 */
'use strict';

const wiki = require('./wmc-wiki-service.js');
const cfUrl = require('./wmc-cf-url.js');

const MIRROR = 'https://mod.mcimirror.top/curseforge';
const OFFICIAL = 'https://api.curseforge.com';
const TIMEOUT_MS = 20000;

/* CurseForge 的 gameId / classId */
const GAME_ID = 432;

/** WMC 分类 → CurseForge classId */
const CLASS_ID = {
  mod: 6,
  modpack: 4471,
  resourcepack: 12,
  shader: 6552,
  datapack: 6945,
  map: 17,
  plugin: 5,          // 服务端插件在 CF 里属于 "Bukkit Plugins"
};

/** 加载器 → CurseForge modLoaderType */
const LOADER_TYPE = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
};

/** WMC 排序 → CurseForge sortField */
const SORT_FIELD = {
  relevance: 2,       // Popularity
  downloads: 6,       // TotalDownloads
  follows: 3,         // Popularity 近似
  newest: 11,         // Released
  updated: 3,         // LastUpdated
};

/* ------------------------------------------------------------------ 请求 */

function buildHeaders() {
  return {
    'User-Agent': 'WMC-Launcher/1.0 (mirror mode)',
    Accept: 'application/json',
  };
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: buildHeaders(), signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 把官方域名换成镜像（照抄 PCL2 DlSourceModGet） */
function toMirror(url) {
  return String(url || '')
    .replace('api.curseforge.com', 'mod.mcimirror.top/curseforge')
    .replace('edge.forgecdn.net', 'mod.mcimirror.top')
    .replace('mediafilez.forgecdn.net', 'mod.mcimirror.top')
    .replace('media.forgecdn.net', 'mod.mcimirror.top');
}

/* ------------------------------------------------------------------ 归一化 */

/** CurseForge 的 categories 是 { id, name } 数组 */
function categoriesOf(mod) {
  const list = Array.isArray(mod?.categories) ? mod.categories : [];
  return list.map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean);
}

/** 从 latestFiles 里猜加载器 */
function loadersOf(mod) {
  const out = new Set();
  const files = Array.isArray(mod?.latestFiles) ? mod.latestFiles : [];
  for (const f of files) {
    for (const gv of f?.gameVersions || []) {
      const low = String(gv).toLowerCase();
      if (low === 'fabric') out.add('fabric');
      else if (low === 'forge') out.add('forge');
      else if (low === 'neoforge') out.add('neoforge');
      else if (low === 'quilt') out.add('quilt');
    }
  }
  return [...out];
}

/**
 * CurseForge mod → WMC 卡片字段
 * 尽量对齐 Modrinth normalizeHit 的输出，前端不用区分来源
 */
function normalizeCfMod(mod) {
  const cats = categoriesOf(mod);
  const loaders = loadersOf(mod);
  const slug = String(mod?.slug || mod?.id || '');

  /* ★ 第 116 轮：查 MC 百科译名（照抄 PCL2 的内置数据库做法） */
  const cnName = wiki.translate({ slug, source: 'curseforge' });

  return {
    id: String(mod?.id || ''),
    slug,
    cnName,
    title: String(mod?.name || ''),
    description: String(mod?.summary || ''),
    iconUrl: String(mod?.logo?.thumbnailUrl || mod?.logo?.url || ''),
    projectType: 'mod',
    downloads: Number(mod?.downloadCount || 0),
    follows: Number(mod?.thumbsUpCount || 0),
    tagsCn: cats.slice(0, 3),
    tags: [...cats, ...loaders],
    loaders,
    dateModified: String(mod?.dateModified || ''),
    /* CurseForge 的项目页固定是这个形状 */
    pageUrl: mod?.links?.websiteUrl
      || `https://www.curseforge.com/minecraft/${cfPathOf(cls => cls)}/${slug}`,
    source: 'CurseForge',
    sourceId: 'curseforge',
    /* 版本号 */
    versionName: (mod?.latestFiles?.[0]?.displayName) || '',
  };
}

/** classId → URL 路径段 */
function cfPathOf(classId) {
  const map = {
    6: 'mc-mods',
    4471: 'modpacks',
    12: 'texture-packs',
    6552: 'shaders',
    6945: 'data-packs',
    17: 'worlds',
    5: 'bukkit-plugins',
  };
  return map[classId] || 'mc-mods';
}

/* ------------------------------------------------------------------ 搜索 */

/**
 * 搜索 CurseForge
 * @param {object} params
 * @param {string} params.category   WMC 分类 key
 * @param {string} [params.query]
 * @param {string} [params.gameVersion]
 * @param {string} [params.loader]
 * @param {string} [params.sort]
 * @param {number} [params.page]     1-based（和 wmc-catalog-service 一致）
 * @param {number} [params.pageSize]
 */
async function search(params = {}) {
  const category = String(params.category || 'mod');
  const classId = CLASS_ID[category];
  if (!classId) throw new Error('CurseForge 不支持这个分类：' + category);

  const page = Math.max(1, Number(params.page) || 1);
  const pageSize = Math.min(50, Math.max(1, Number(params.pageSize) || 20));
  const sort = String(params.sort || 'relevance');

  const url = new URL(MIRROR + '/v1/mods/search');
  url.searchParams.set('gameId', String(GAME_ID));
  url.searchParams.set('classId', String(classId));
  url.searchParams.set('index', String((page - 1) * pageSize));
  url.searchParams.set('pageSize', String(pageSize));

  const sortField = SORT_FIELD[sort];
  if (sortField) {
    url.searchParams.set('sortField', String(sortField));
    url.searchParams.set('sortOrder', 'desc');
  }
  if (params.query) url.searchParams.set('searchFilter', String(params.query));
  if (params.gameVersion) url.searchParams.set('gameVersion', String(params.gameVersion));
  if (params.loader) {
    const lt = LOADER_TYPE[String(params.loader).toLowerCase()];
    if (lt) url.searchParams.set('modLoaderType', String(lt));
  }

  const json = await fetchJson(url.toString());
  const total = Number(json?.pagination?.totalCount || 0);
  const items = (json?.data || []).map((m) => {
    const item = normalizeCfMod(m);
    /* 修正 pageUrl 里的分类路径 */
    if (!m?.links?.websiteUrl) {
      item.pageUrl = `https://www.curseforge.com/minecraft/${cfPathOf(classId)}/${item.slug}`;
    }
    return item;
  });

  return {
    category,
    label: '',
    en: '',
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    page,
    pageSize,
    sort,
    items,
    source: 'CurseForge',
    sourceId: 'curseforge',
  };
}

/* ------------------------------------------------------------------ 详情 / 版本 */

/** 项目详情 */
async function detail(params = {}) {
  const id = String(params.id || '').trim();
  if (!id) throw new Error('缺少项目 ID');
  const json = await fetchJson(`${MIRROR}/v1/mods/${encodeURIComponent(id)}`);
  const mod = json?.data;
  if (!mod) throw new Error('CurseForge 没返回项目数据');
  return {
    ...normalizeCfMod(mod),
    body: String(mod?.summary || ''),
    gallery: (mod?.screenshots || []).map((s) => s?.thumbnailUrl || s?.url).filter(Boolean),
  };
}

/**
 * 项目文件列表（版本）
 * CurseForge 的版本要再查一次 /v1/mods/{id}/files
 */
/**
 * 项目文件列表（版本）
 * ★ 第 122 轮根因修复（用户反馈）：「只有 CF 有的模组无法下载」
 * -------------------------------------------------------------------------
 * 病情：CurseForge 独有的模组，详情页显示「这个项目没有可下载的版本」。
 * 根因：旧返回值是 { id, items, source }，**没有 total**，
 *       而前端判断 `if (!dv.total)` —— undefined 当假，全被当空。
 * 修法：补上 total 和 groups（前端两个字段都认）。
 */
async function versions(params = {}) {
  const id = String(params.id || '').trim();
  if (!id) throw new Error('缺少项目 ID');
  const pageSize = Math.min(50, Math.max(1, Number(params.pageSize) || 50));

  const url = new URL(`${MIRROR}/v1/mods/${encodeURIComponent(id)}/files`);
  url.searchParams.set('pageSize', String(pageSize));
  if (params.gameVersion) url.searchParams.set('gameVersion', String(params.gameVersion));
  if (params.loader) {
    const lt = LOADER_TYPE[String(params.loader).toLowerCase()];
    if (lt) url.searchParams.set('modLoaderType', String(lt));
  }

  const json = await fetchJson(url.toString());
  const files = json?.data || [];

  const items = files.map((f) => ({
    id: String(f.id || ''),
    name: String(f.displayName || f.fileName || ''),
    versionNumber: String(f.displayName || f.fileName || ''),
    gameVersions: Array.isArray(f.gameVersions) ? f.gameVersions : [],
    loaders: (f.gameVersions || []).filter((g) => /fabric|forge|quilt|neoforge/i.test(String(g))),
    datePublished: f.fileDate ? new Date(f.fileDate).toISOString() : '',
    downloads: Number(f.downloadCount || 0),
    files: [{
      url: toMirror(f.downloadUrl || ''),
      /* 第 120 轮：多 CDN 变体，安装器逐个尝试 */
      allUrls: cfUrl.expandAll([f.downloadUrl || '']),
      filename: String(f.fileName || ''),
      size: Number(f.fileSize || 0),
      primary: true,
      hashes: {},
    }],
    dependencies: [],
    source: 'CurseForge',
  }));

  return {
    id,
    ok: true,
    total: items.length,
    items,
    groups: buildGroups(items),
    source: 'CurseForge',
  };
}

/** 把版本按「MC 版本」分组（前端的 renderVersionSection 要用） */
function buildGroups(items) {
  const map = new Map();
  for (const it of items) {
    /* CurseForge 的 gameVersions 里既有 "1.21.1" 也有 "Fabric" 这类标签；
       取第一个像版本号的 */
    const mc = (it.gameVersions || []).find((g) => /^\d+\.\d+/.test(String(g))) || '未知';
    if (!map.has(mc)) map.set(mc, []);
    map.get(mc).push(it);
  }
  /* ★ 版本号按「数值」降序：1.21.1 > 1.20.1 > 1.19.2
     注意不能直接字符串比较（"1.9" > "1.10" 会出错），要逐段转数字。
     "未知" 永远排最后。 */
  const parse = (v) => {
    const m = String(v).match(/^(\d+(?:\.\d+)*)/);
    return m ? m[1].split('.').map((x) => Number(x) || 0) : null;
  };
  return [...map.entries()]
    .sort((a, b) => {
      const pa = parse(a[0]);
      const pb = parse(b[0]);
      if (!pa && !pb) return 0;
      if (!pa) return 1;          // 未知排最后
      if (!pb) return -1;
      for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        const x = pa[i] || 0;
        const y = pb[i] || 0;
        if (x !== y) return y - x;   // 降序
      }
      return 0;
    })
    .map(([gameVersion, vs]) => ({ gameVersion, versions: vs }));
}

module.exports = {
  GAME_ID,
  CLASS_ID,
  LOADER_TYPE,
  SORT_FIELD,
  search,
  detail,
  versions,
  normalizeCfMod,
  toMirror,
  cfPathOf,
};
