/**
 * WMC 启动器 · 加载器服务（主进程，真实网络）
 * ===========================================================================
 * 为「版本安装面板」提供加载器清单与可选版本。所有请求都在主进程完成，
 * 渲染层只通过 IPC 拿结果（架构底线：渲染层不联网）。
 *
 * 已实测的真实接口（2026-11-01，本机 curl 核过形状与条数）：
 *   Fabric    https://meta.fabricmc.net/v2/versions/loader/{mc}
 *             → 255 项（1.21.1），每项 { loader: { version, stable, maven } }
 *   Quilt     https://meta.quiltmc.org/v3/versions/loader/{mc}
 *             → 309 项，每项 { loader: { version, build } }
 *   Forge     https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json
 *             → { promos: { "1.21.1-latest": "52.1.20", "1.21.1-recommended": "52.1.20", … } }
 *   Forge 全量 BMCLAPI https://bmclapi2.bangbang93.com/forge/minecraft/{mc}
 *             → 69 项，每项 { build, version: "52.0.1", mcversion, files: [...] }
 *   NeoForge  https://bmclapi2.bangbang93.com/neoforge/list/{mc}
 *             → 260 项，每项 { version: "21.1.1", rawVersion, installerPath, mcversion }
 *   OptiFine  https://bmclapi2.bangbang93.com/optifine/{mc}
 *             → 8 项，每项 { type: "HD_U", patch: "J1", filename, forge }
 *
 * NeoForge 官方 maven（maven.neoforged.net）在本机 30x/000 不可达，所以走 BMCLAPI 镜像；
 * OptiFine 没有公开 API，官方也不提供版本清单，这里同样用 BMCLAPI 的整理结果，
 * 并在返回里如实标注来源。
 */
'use strict';

const DEFAULTS = { timeoutMs: 15000, cacheTtlMs: 10 * 60 * 1000 };

/** 第一步：加载器卡片（顺序即 UI 顺序） */
const CATALOG = [
  {
    id: 'vanilla',
    label: '纯净版',
    en: 'VANILLA',
    desc: '官方原版，不加任何加载器',
    needsVersion: false,
    badge: '',
    accent: 'jade',
  },
  {
    id: 'fabric',
    label: 'Fabric',
    en: 'FABRIC',
    desc: '轻量、更新最快，模组生态活跃',
    needsVersion: true,
    badge: '推荐',
    accent: 'jade',
  },
  {
    id: 'forge',
    label: 'Forge',
    en: 'FORGE',
    desc: '老牌加载器，整合包兼容性最好',
    needsVersion: true,
    badge: '',
    accent: 'indigo',
  },
  {
    id: 'neoforge',
    label: 'NeoForge',
    en: 'NEOFORGE',
    desc: 'Forge 的新分支，新版本首选',
    needsVersion: true,
    badge: '新',
    accent: 'indigo',
  },
  {
    id: 'quilt',
    label: 'Quilt',
    en: 'QUILT',
    desc: 'Fabric 的演进分支',
    needsVersion: true,
    badge: '',
    accent: 'jade',
  },
  {
    id: 'optifine',
    label: 'OptiFine',
    en: 'OPTIFINE',
    /* 第 92 轮：与 LPCL 对齐（app.js:453 里 OptiFine 也是 disabled + '暂未支持'）。
       OptiFine 的下载需要处理防盗链与 jar 注入，暂不实现，前端按钮禁用。 */
    desc: '暂未支持',
    needsVersion: true,
    disabled: true,
    badge: '暂未支持',
    accent: 'cinnabar',
  },
];

const cache = new Map();   // key → { at, payload }

/* ============================================================================
   工具
   ========================================================================== */

function sourceOf(id, label) {
  return { source: id, sourceLabel: label };
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULTS.timeoutMs);
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'WMC-Launcher/1.0 (+https://wmc-launcher.local)', accept: '*/*' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULTS.timeoutMs);
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'WMC-Launcher/1.0 (+https://wmc-launcher.local)', accept: '*/*' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

/** 试一组地址，返回第一个成功的结果；全失败时把每个失败原因拼出来 */
async function tryEach(attempts) {
  const failures = [];
  for (const attempt of attempts) {
    try {
      const data = await attempt.run();
      return { data, source: attempt.source, sourceLabel: attempt.label };
    } catch (error) {
      failures.push(`${attempt.label}: ${error?.message || error}`);
    }
  }
  const error = new Error(failures.join('；'));
  error.failures = failures;
  throw error;
}

/** 通用缓存包装 */
async function withCache(key, ttl, producer) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return { ...hit.payload, fromCache: true };
  const payload = await producer();
  cache.set(key, { at: Date.now(), payload });
  return { ...payload, fromCache: false };
}

/* ============================================================================
   各加载器的真实取数
   ========================================================================== */

async function fabricVersions(mcVersion, limit) {
  const mc = String(mcVersion || '').trim();
  const result = await tryEach([
    {
      source: 'fabric-meta',
      label: 'Fabric 官方 meta（按游戏版本）',
      run: () => fetchJson(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mc)}`),
    },
    {
      source: 'fabric-meta-all',
      label: 'Fabric 官方 meta（全量筛选）',
      run: async () => {
        const all = await fetchJson('https://meta.fabricmc.net/v2/versions/loader');
        return all.filter((row) => String(row?.loader?.version || '').length).map((row) => ({ loader: row.loader }));
      },
    },
  ]);

  const items = (result.data || [])
    .map((row) => ({
      version: String(row?.loader?.version || ''),
      stable: row?.loader?.stable !== false,
      note: row?.loader?.maven ? String(row.loader.maven) : '',
    }))
    .filter((row) => row.version);

  return { ...sourceOf(result.source, result.sourceLabel), items: items.slice(0, limit) };
}

async function quiltVersions(mcVersion, limit) {
  const mc = String(mcVersion || '').trim();
  const result = await tryEach([
    {
      source: 'quilt-meta',
      label: 'Quilt 官方 meta（按游戏版本）',
      run: () => fetchJson(`https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mc)}`),
    },
    {
      source: 'quilt-meta-all',
      label: 'Quilt 官方 meta（全量筛选）',
      run: async () => {
        const all = await fetchJson('https://meta.quiltmc.org/v3/versions/loader');
        return all.filter((row) => String(row?.loader?.version || '').length);
      },
    },
  ]);

  const items = (result.data || [])
    .map((row) => ({
      version: String(row?.loader?.version || ''),
      stable: !/beta|alpha|rc/i.test(String(row?.loader?.version || '')),
      note: '',
    }))
    .filter((row) => row.version);

  return { ...sourceOf(result.source, result.sourceLabel), items: items.slice(0, limit) };
}

async function forgeVersions(mcVersion, limit) {
  const mc = String(mcVersion || '').trim();
  // 官方 promotions：能直接拿到「推荐 / 最新」两个权威版本号
  const promotions = await tryEach([
    {
      source: 'forge-promotions',
      label: 'Forge 官方 promotions',
      run: () => fetchJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'),
    },
  ]).catch((error) => ({ data: { promos: {} }, source: 'forge-promotions', sourceLabel: `Forge 官方 promotions（失败：${error.message}）` }));

  const promos = promotions.data?.promos || {};
  const ordered = [];
  const push = (version, note, stable) => {
    const v = String(version || '').trim();
    if (!v || ordered.some((row) => row.version === v)) return;
    ordered.push({ version: v, note, stable });
  };
  push(promos[`${mc}-recommended`], '官方推荐', true);
  push(promos[`${mc}-latest`], '最新', true);

  // 全量构建列表（BMCLAPI 整理，含 installer 信息）
  const full = await tryEach([
    {
      source: 'bmclapi-forge',
      label: 'BMCLAPI Forge 列表',
      run: () => fetchJson(`https://bmclapi2.bangbang93.com/forge/minecraft/${encodeURIComponent(mc)}`),
    },
  ]).catch((error) => ({ data: [], source: 'bmclapi-forge', sourceLabel: `BMCLAPI Forge（失败：${error.message}）` }));

  for (const row of (full.data || []).slice().reverse()) {
    const v = String(row?.version || '').trim();
    if (!v) continue;
    const installer = (row.files || []).some((f) => f.category === 'installer');
    push(v, installer ? '含 installer' : '', true);
  }

  const label = ordered.length && promos[`${mc}-recommended`]
    ? 'Forge 官方 promotions + BMCLAPI 全量'
    : (promotions.sourceLabel || full.sourceLabel);

  return { source: 'forge', sourceLabel: label, items: ordered.slice(0, limit) };
}

async function neoforgeVersions(mcVersion, limit) {
  const mc = String(mcVersion || '').trim();
  const result = await tryEach([
    {
      source: 'bmclapi-neoforge',
      label: 'BMCLAPI NeoForge 列表',
      run: () => fetchJson(`https://bmclapi2.bangbang93.com/neoforge/list/${encodeURIComponent(mc)}`),
    },
  ]);

  const items = (result.data || [])
    .map((row, index, array) => ({
      version: String(row?.version || row?.rawVersion || '').replace(/^neoforge-/, ''),
      stable: true,
      note: index === array.length - 1 ? '最新' : (row?.installerPath ? '含 installer' : ''),
    }))
    .filter((row) => row.version)
    .reverse();               // BMCLAPI 是旧→新，这里翻成新→旧

  return { ...sourceOf(result.source, result.sourceLabel), items: items.slice(0, limit) };
}

async function optifineVersions(mcVersion, limit) {
  const mc = String(mcVersion || '').trim();
  const result = await tryEach([
    {
      source: 'bmclapi-optifine',
      label: 'BMCLAPI OptiFine 列表（官方无 API）',
      run: () => fetchJson(`https://bmclapi2.bangbang93.com/optifine/${encodeURIComponent(mc)}`),
    },
  ]);

  const items = (result.data || [])
    .map((row) => ({
      version: `${row.type || 'HD_U'}${row.patch ? `_${row.patch}` : ''}`,
      stable: !/pre/i.test(String(row.patch || '')),
      note: [row.filename, row.forge ? `需 ${row.forge}` : ''].filter(Boolean).join(' · '),
    }))
    .filter((row) => row.version);

  return { ...sourceOf(result.source, result.sourceLabel), items: items.slice(0, limit) };
}

/* ============================================================================
   对外接口
   ========================================================================== */

function catalog() {
  return {
    loaders: CATALOG.map((item) => ({ ...item, hasVersionList: item.needsVersion })),
    note: '加载器版本由主进程实时获取：Fabric / Quilt 走官方 meta，Forge 走官方 promotions + BMCLAPI，NeoForge 与 OptiFine 走 BMCLAPI 镜像。',
  };
}

/**
 * 取某个加载器在指定游戏版本下可用的版本列表。
 * @param {{loader:string, mcVersion:string, limit?:number, force?:boolean}} params
 */
async function listLoaderVersions(params = {}) {
  const loader = String(params.loader || 'vanilla').toLowerCase();
  const mcVersion = String(params.mcVersion || '').trim();
  const limit = Math.max(1, Math.min(Number(params.limit) || 50, 200));
  const ttl = params.force ? 0 : DEFAULTS.cacheTtlMs;
  const entry = CATALOG.find((item) => item.id === loader);

  if (!entry) throw new Error(`未知加载器：${loader}`);
  if (!entry.needsVersion) {
    return { loader, mcVersion, source: 'none', sourceLabel: '无需加载器版本', items: [], fromCache: false };
  }
  if (!mcVersion) throw new Error('缺少游戏版本（mcVersion）');

  return withCache(`${loader}:${mcVersion}:${limit}`, ttl, async () => {
    const fetchers = {
      fabric: fabricVersions,
      quilt: quiltVersions,
      forge: forgeVersions,
      neoforge: neoforgeVersions,
      optifine: optifineVersions,
    };
    const fetcher = fetchers[loader];
    if (!fetcher) throw new Error(`加载器 ${loader} 暂不支持自动获取版本`);

    try {
      const result = await fetcher(mcVersion, limit);
      if (!result.items.length) {
        return {
          loader, mcVersion, source: result.source, sourceLabel: result.sourceLabel,
          items: [], reason: `${entry.label} 没有 ${mcVersion} 的可用版本（该加载器可能还没支持这个游戏版本）`,
        };
      }
      return { loader, mcVersion, ...result, fromCache: false };
    } catch (error) {
      // 不抛给渲染层崩掉：把可读原因带回去，界面显示灰字提示
      return {
        loader, mcVersion, source: 'unavailable', sourceLabel: `${entry.label} 版本列表获取失败`,
        items: [], reason: String(error?.message || error),
      };
    }
  });
}

/** 版本隔离目录名建议：Minecraft-1.21.1-fabric-0.16.5 */
function isolationNameFor({ mcVersion, loader, loaderVersion }) {
  const mc = String(mcVersion || '').trim() || 'unknown';
  const safe = (text) => String(text || '').trim().replace(/[^0-9A-Za-z._+-]/g, '');
  if (!loader || loader === 'vanilla') return `${mc}`;
  const lv = safe(loaderVersion);
  return lv ? `${mc}-${loader}-${lv}` : `${mc}-${loader}`;
}

/** 可读的显示名 */
function displayNameFor({ mcVersion, loader, loaderVersion }) {
  const entry = CATALOG.find((item) => item.id === loader);
  if (!entry || loader === 'vanilla') return String(mcVersion || '');
  return `${mcVersion} · ${entry.label}${loaderVersion ? ` ${loaderVersion}` : ''}`;
}

module.exports = {
  CATALOG,
  catalog,
  listLoaderVersions,
  isolationNameFor,
  displayNameFor,
  fetchJson,
  fetchText,
  tryEach,
};