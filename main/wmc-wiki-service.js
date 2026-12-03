/**
 * WMC 启动器 · MC 百科中文译名库
 * ===========================================================================
 * ★ 第 116 轮新增（用户反馈：「这个翻译不太好，好多模组都没翻译，
 *   而且以后加了新的模组整合包那些也没翻译啊，模组有的简介也没有中文，
 *   直接照抄 pcl2 的翻译方法」）
 *
 * 照抄 PCL2 的做法（PCLCS/Resource/WikiEntry.cs）：
 *   PCL2 不用在线翻译 API，而是内置一份 **MC 百科（mcmod.cn）的译名数据库**，
 *   把「平台 slug → 中文名」映射好，直接查表。
 *
 *   数据文件：PCLCS/Resource/WikiEntries.txt（946 KB，31510 行）
 *   由 PCL2 官方定期从 MC 百科导出后打包进程序，所以**离线可用、不依赖网络**。
 *
 * 数据格式（每行可含多个条目，用 ¨ 分隔）：
 *   slug串|中文名
 *
 *   slug串的写法决定平台归属：
 *     "industrial-craft@"        → 结尾 @ = CurseForge 和 Modrinth 共用同一 slug
 *     "@redpower2-core"          → 开头 @ = 仅 Modrinth
 *     "buildcraft@build-craft"   → 中间 @ = 前 CurseForge，后 Modrinth
 *     "railcraft"                → 无 @   = 仅 CurseForge
 *
 *   中文名里的 * 表示「需要在后面补英文原名」：
 *     "林业*" → "林业 (Forestry)"
 *
 *   最后一行的 78849 字符是**浏览量排名**的 base-86 压缩数据，
 *   我们暂时不用（PCL2 用它来排序搜索结果），跳过即可。
 * ===========================================================================
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DATA_FILE = path.join(__dirname, '..', 'data', 'wiki-entries.txt');

/** slug → { cn, cfSlug, mrSlug, id } */
let byCf = new Map();
let byMr = new Map();
let bySlugAny = new Map();
/** 中文名 → [{slug, rec}]（第 118 轮新增，用于中文搜索改写） */
let cnIndex = new Map();
let loaded = false;
let entryCount = 0;

/** 把 slug 转成可读英文（PCL2 的 Capitalize 逻辑） */
function slugToName(slug) {
  return String(slug || '')
    .split('-')
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/**
 * 加载数据库（首次调用时执行，之后走内存缓存）
 * 31510 行解析约 50ms，可以接受。
 */
function ensureLoaded() {
  if (loaded) return;
  loaded = true;

  let text = '';
  try {
    text = fs.readFileSync(DATA_FILE, 'utf8');
  } catch (error) {
    console.warn('[WMC] 译名库读取失败：', error.message);
    return;
  }

  const lines = text.split(/\r?\n/);
  /* 最后一行是浏览量压缩数据，去掉 */
  if (lines.length && lines[lines.length - 1].length > 1000) lines.pop();

  let lineNo = 0;
  for (const line of lines) {
    lineNo += 1;
    if (!line) continue;

    /* 一行可能有多个条目，用 ¨ 分隔 */
    for (const chunk of line.split('¨')) {
      if (!chunk) continue;
      const parts = chunk.split('|');
      const slugsPart = parts[0] || '';
      const cnRaw = parts.length >= 2 ? parts[parts.length - 1] : '';

      let cfSlug = '';
      let mrSlug = '';

      if (slugsPart.startsWith('@')) {
        /* 仅 Modrinth */
        mrSlug = slugsPart.replace('@', '');
      } else if (slugsPart.endsWith('@')) {
        /* 两个平台共用 */
        const s = slugsPart.replace(/@$/, '');
        cfSlug = s;
        mrSlug = s;
      } else if (slugsPart.includes('@')) {
        /* 前 CF，后 MR */
        const [a, b] = slugsPart.split('@');
        cfSlug = a;
        mrSlug = b;
      } else {
        /* 仅 CurseForge */
        cfSlug = slugsPart;
      }

      /* 处理中文名里的 * */
      let cn = cnRaw;
      if (cn && cn.includes('*')) {
        const eng = slugToName(mrSlug || cfSlug);
        cn = cn.replace(/\*/g, ` (${eng})`);
      }

      const record = { cn, cfSlug, mrSlug, id: lineNo };
      entryCount += 1;

      if (cfSlug && !byCf.has(cfSlug)) byCf.set(cfSlug, record);
      if (mrSlug && !byMr.has(mrSlug)) byMr.set(mrSlug, record);
      if (cfSlug && !bySlugAny.has(cfSlug)) bySlugAny.set(cfSlug, record);
      if (mrSlug && !bySlugAny.has(mrSlug)) bySlugAny.set(mrSlug, record);
    }
  }

  /* ★ 第 118 轮：建「中文名 → slug」反向索引，
     解决「搜『机械动力』搜不到 Create 本体」的问题。
     Modrinth 只在英文 title/slug 上匹配，中文查询基本失效。
     有了反向索引就能把中文查询改写成英文 slug 再搜。 */
  for (const [slug, rec] of bySlugAny) {
    if (!rec.cn) continue;
    const clean = String(rec.cn).trim();
    if (!clean) continue;
    if (!cnIndex.has(clean)) cnIndex.set(clean, []);
    cnIndex.get(clean).push({ slug, rec });
  }

  /* 同时给每个中文名建「去掉括号说明」的简化形式，提高命中率 */
  for (const [slug, rec] of bySlugAny) {
    if (!rec.cn) continue;
    const base = String(rec.cn).replace(/\s*\([^)]*\)\s*/g, "").replace(/\*/g, "").trim();
    if (!base || base === rec.cn) continue;
    if (!cnIndex.has(base)) cnIndex.set(base, []);
    const arr = cnIndex.get(base);
    if (!arr.some((x) => x.slug === slug)) arr.push({ slug, rec });
  }

  console.log(`[WMC] 译名库已加载：${entryCount} 条（CF ${byCf.size} / MR ${byMr.size}）`);
}

/* ------------------------------------------------------------------ 查询 */

/**
 * 查中文名
 * @param {{slug?:string, source?:string}} params
 *   source: 'curseforge' | 'modrinth'，不传则两边都查
 * @returns {string} 查不到返回空串
 */
function translate(params = {}) {
  ensureLoaded();
  const slug = String(params.slug || '').trim().toLowerCase();
  if (!slug) return '';

  const src = String(params.source || '').toLowerCase();
  let rec = null;
  if (src === 'curseforge') rec = byCf.get(slug);
  else if (src === 'modrinth') rec = byMr.get(slug);
  else rec = bySlugAny.get(slug);

  return rec?.cn || '';
}

/**
 * 给一批项目批量补中文名
 * @param {Array<{slug:string, source?:string}>} items
 * @returns {Array} 原数组（原地补 cnName 字段）
 */
function attachChinese(items = []) {
  ensureLoaded();
  for (const it of items) {
    if (!it || it.cnName) continue;
    const cn = translate({ slug: it.slug, source: it.sourceId || it.source });
    if (cn) it.cnName = cn;
  }
  return items;
}

/**
 * 中文查询 → 候选英文 slug
 * ★ 第 118 轮（用户反馈：「搜机械动力第一个不是机械动力本身，
 *   而且翻译之后的不识别中文」）
 *
 * 思路：译名库里存了「中文名 → slug」，把用户的中文输入拿去反查，
 * 命中就把 slug 作为附加关键词一起发给 Modrinth。
 *
 * @param {string} query 用户输入
 * @returns {{slugs: string[], matchedCn: string[]}}
 */
function suggestSlugs(query) {
  ensureLoaded();
  const q = String(query || '').trim();
  const out = { slugs: [], matchedCn: [] };
  if (!q || !cnIndex.size) return out;

  /* 完全匹配优先 */
  const exact = cnIndex.get(q);
  if (exact && exact.length) {
    out.matchedCn.push(q);
    for (const it of exact) {
      if (!out.slugs.includes(it.slug)) out.slugs.push(it.slug);
    }
    return out;
  }

  /* 包含匹配（用户可能只打了「机械」或「机械动」） */
  const lower = q.toLowerCase();
  for (const [cn, arr] of cnIndex) {
    if (cn.length < 2) continue;
    if (cn.toLowerCase().includes(lower)) {
      out.matchedCn.push(cn);
      /* 越短的匹配通常越接近本体（「机械动力」优于「机械动力：生物科技」） */
      for (const it of arr) {
        if (!out.slugs.includes(it.slug)) out.slugs.push(it.slug);
      }
    }
    if (out.slugs.length >= 12) break;
  }

  return out;
}

/** 统计信息（调试用） */
function stats() {
  ensureLoaded();
  return {
    loaded,
    entries: entryCount,
    curseforge: byCf.size,
    modrinth: byMr.size,
    chineseIndex: cnIndex.size,
    file: DATA_FILE,
  };
}

module.exports = {
  translate,
  attachChinese,
  suggestSlugs,
  stats,
  slugToName,
};
