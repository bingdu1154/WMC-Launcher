/**
 * WMC 启动器 · 实例导出为 Modrinth 整合包（.mrpack / .zip）
 * ===========================================================================
 * ★ 第 117 轮重写（用户反馈：「pcl2 导出的是压缩包不是只有一个文件，
 *   你参考 pcl2 导出并照抄参考文件在你的根目录叫无尽贪婪开头的」）
 *
 * 参考样本：`无尽贪婪1.21.1-Fabric 0.19.3.zip`（PCL2 真实导出，46 MB，967 条目）
 *
 * 实测 PCL2 的结构（扩展名 .zip，但内部是标准 .mrpack）：
 *
 *   ├── modrinth.index.json            ← 8614 字节
 *   │     game: "minecraft"
 *   │     formatVersion: 1
 *   │     versionId: "1.0.0"
 *   │     name: "无尽贪婪1.21.1-Fabric 0.19.3"
 *   │     summary: "正式版 1.21.1, Fabric 0.19.3"
 *   │     dependencies: { minecraft: "1.21.1", "fabric-loader": "0.19.3" }
 *   │     files: [ 45 项 ]
 *   │       { path: "mods/architectury-13.0.11-fabric.jar",
 *   │         hashes: { sha1, sha512 },
 *   │         downloads: [ mediafilez.forgecdn, edge.forgecdn, cdn.modrinth ],
 *   │         fileSize: 600921 }
 *   └── overrides/
 *         command_history.txt, options.txt, servers.dat,
 *         config/*, defaultconfigs/*, resourcepacks/*, shaderpacks/*,
 *         schematics/*, screenshots/*, xaero/*, PCL/*, CustomSkinLoader/*
 *
 * **关键差异（上一版做错了）**：
 *   上一版把 mods 全塞进 overrides/，files 留空。
 *   结果：包和原实例一样大（46MB 全是 mod 文件），
 *         对其他启动器来说「这包里没有可下载资源」，信息全丢。
 *
 *   正确做法（PCL2 的做法）：
 *     · 能在 CurseForge / Modrinth 查到的 → 登记进 files[]（带 downloads），
 *       安装时现下载，**包里不存文件** → 包体积极小
 *     · 查不到的（本地自制 / 已下架）→ 退回 overrides/ 兜底
 *     · 配置 / 存档 / 截图等 → 一律 overrides/
 *
 * 查询方式（和 PCL2 LocalResourceLoaders.vb:215-283 同源）：
 *   · Modrinth: POST /v2/version_files { hashes:[sha1], algorithm:"sha1" }
 *   · CurseForge: POST /v1/fingerprints/432 { fingerprints:[murmur2] }
 *   两条都查，命中哪个用哪个的下载地址（都命中就都放进去，PCL2 就是这样）。
 * ===========================================================================
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const MODRINTH = 'https://api.modrinth.com/v2';
const cfUrl = require('./wmc-cf-url.js');
const CF_MIRROR = 'https://mod.mcimirror.top/curseforge';
const UA = { 'User-Agent': 'WMC-Launcher/1.0' };

/* ------------------------------------------------------------------ 可导出项 */

const EXPORT_ITEMS = [
  {
    key: 'gameSettings', label: '游戏本体设置', hint: '键位、音量、视频设置等',
    overrides: ['options.txt', 'optionsof.txt'], default: true,
  },
  {
    key: 'gameProfile', label: '游戏本体个人信息', hint: '命令历史、已保存的快捷栏',
    overrides: ['command_history.txt', 'usercache.json'], default: false,
  },
  {
    key: 'mods', label: 'Mod 模组', hint: 'mods 目录（能查到来源的登记为可下载）',
    resourceDir: 'mods', default: true,
  },
  {
    key: 'modConfig', label: 'Mod 设置', hint: 'config / defaultconfigs',
    overrides: ['config', 'defaultconfigs'], default: true,
  },
  {
    key: 'maps', label: '已绘制的地图', hint: 'Xaero / JourneyMap 数据',
    overrides: ['xaero', 'XaeroWaypoints', 'XaeroWorldMap', 'journeymap'], default: false,
  },
  {
    key: 'jei', label: 'JEI 个人信息', hint: '物品收藏、合成书配置',
    overrides: ['config/jei'], default: false,
  },
  {
    key: 'resourcepacks', label: '资源包', hint: 'resourcepacks 目录',
    resourceDir: 'resourcepacks', default: true,
  },
  {
    key: 'shaderpacks', label: '光影包', hint: 'shaderpacks 目录',
    resourceDir: 'shaderpacks', default: true,
  },
  {
    key: 'screenshots', label: '截图', hint: 'screenshots 目录',
    overrides: ['screenshots'], default: false,
  },
  {
    key: 'schematics', label: '导出的结构', hint: 'schematics 文件夹',
    overrides: ['schematics'], default: false,
  },
  {
    key: 'saves', label: '单人游戏存档', hint: '世界 / 地图',
    overrides: ['saves'], default: false,
  },
  {
    key: 'servers', label: '多人游戏服务器列表', hint: 'servers.dat',
    overrides: ['servers.dat'], default: false,
  },
];

/* ------------------------------------------------------------------ 工具 */

function hashFile(absPath) {
  const buf = fs.readFileSync(absPath);
  return {
    sha1: crypto.createHash('sha1').update(buf).digest('hex'),
    sha512: crypto.createHash('sha512').update(buf).digest('hex'),
    size: buf.length,
  };
}

/**
 * CurseForge 用的 MurmurHash2（fingerprint）
 * 算法来自 CurseForge 官方文档，PCL2 的 LocalResourceLoaders 也是这个。
 */
function murmur2(buffer) {
  const m = 0x5bd1e995;
  const r = 24;
  const len = buffer.length;
  let h = (1 ^ len) >>> 0;
  let i = 0;

  while (len - i >= 4) {
    let k = (buffer[i] | (buffer[i + 1] << 8) | (buffer[i + 2] << 16) | (buffer[i + 3] << 24)) >>> 0;
    k = Math.imul(k, m) >>> 0;
    k = (k ^ (k >>> r)) >>> 0;
    k = Math.imul(k, m) >>> 0;
    h = Math.imul(h, m) >>> 0;
    h = (h ^ k) >>> 0;
    i += 4;
  }

  const rest = len - i;
  if (rest === 3) h = (h ^ (buffer[i + 2] << 16)) >>> 0;
  if (rest >= 2) h = (h ^ (buffer[i + 1] << 8)) >>> 0;
  if (rest >= 1) {
    h = (h ^ buffer[i]) >>> 0;
    h = Math.imul(h, m) >>> 0;
  }

  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, m) >>> 0;
  return (h ^ (h >>> 15)) >>> 0;
}

function walk(dir, base, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.wmc-') || e.name === 'natives' || e.name === 'logs' || e.name === 'crash-reports') continue;
    const abs = path.join(dir, e.name);
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) walk(abs, rel, out);
    else out.push({ abs, rel });
  }
  return out;
}

function measureItem(instanceDir, item) {
  let files = 0;
  let bytes = 0;
  const addOne = (rel) => {
    const abs = path.join(instanceDir, rel);
    let st;
    try { st = fs.statSync(abs); } catch { return; }
    if (st.isDirectory()) {
      for (const f of walk(abs, rel)) { files += 1; bytes += fs.statSync(f.abs).size; }
    } else { files += 1; bytes += st.size; }
  };
  if (item.resourceDir) addOne(item.resourceDir);
  for (const rel of item.overrides || []) addOne(rel);
  return { files, bytes };
}

/* ------------------------------------------------------------------ zip 写入 */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0 ^ (-1);
  for (let i = 0; i < buf.length; i += 1) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xFF];
  return (c ^ (-1)) >>> 0;
}

const STORE_EXT = /\.(jar|zip|png|jpg|jpeg|ogg|mp3|lzma|gz|mca|webp|dat)$/i;

function writeZipStreaming(entries, destZip, onProgress) {
  fs.mkdirSync(path.dirname(destZip), { recursive: true });
  const fd = fs.openSync(destZip, 'w');
  try {
    const central = [];
    let offset = 0;
    let done = 0;

    for (const entry of entries) {
      const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
      let raw;
      if (entry.data) raw = entry.data;
      else if (entry.absPath) {
        try { raw = fs.readFileSync(entry.absPath); } catch { continue; }
      } else continue;

      const store = entry.store === true || STORE_EXT.test(entry.name);
      let payload = raw;
      let method = 0;
      if (!store) {
        try {
          const compressed = zlib.deflateRawSync(raw, { level: 6 });
          if (compressed.length < raw.length) { payload = compressed; method = 8; }
        } catch { /* 压缩失败就存原样 */ }
      }
      const crc = crc32(raw);

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(0, 10);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(payload.length, 18);
      local.writeUInt32LE(raw.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28);

      fs.writeSync(fd, local);
      fs.writeSync(fd, nameBuf);
      fs.writeSync(fd, payload);

      const cen = Buffer.alloc(46);
      cen.writeUInt32LE(0x02014b50, 0);
      cen.writeUInt16LE(20, 4);
      cen.writeUInt16LE(20, 6);
      cen.writeUInt16LE(0x0800, 8);
      cen.writeUInt16LE(method, 10);
      cen.writeUInt32LE(0, 12);
      cen.writeUInt32LE(crc, 16);
      cen.writeUInt32LE(payload.length, 20);
      cen.writeUInt32LE(raw.length, 24);
      cen.writeUInt16LE(nameBuf.length, 28);
      cen.writeUInt32LE(offset, 42);
      central.push(cen, nameBuf);

      offset += local.length + nameBuf.length + payload.length;
      payload = null;
      raw = null;

      done += 1;
      try { onProgress?.(done, entries.length); } catch { /* 忽略 */ }
    }

    const centralBuf = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(done, 8);
    end.writeUInt16LE(done, 10);
    end.writeUInt32LE(centralBuf.length, 12);
    end.writeUInt32LE(offset, 16);
    fs.writeSync(fd, centralBuf);
    fs.writeSync(fd, end);
  } finally {
    fs.closeSync(fd);
  }
}

/* ------------------------------------------------------------------ 元数据 */

function readMeta(instanceDir, id) {
  const plan = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(instanceDir, 'wmc-install.json'), 'utf8')); } catch { return {}; }
  })();
  const vjson = (() => {
    for (const name of [`${id}.json`, 'version.json']) {
      try { return JSON.parse(fs.readFileSync(path.join(instanceDir, name), 'utf8')); } catch { /* 继续 */ }
    }
    return {};
  })();

  const extract = (t) => {
    const m = String(t || '').match(/^(\d+\.\d+(?:\.\d+)?)/);
    return m ? m[1] : '';
  };

  return {
    mcVersion: String(plan.mcVersion || vjson.inheritsFrom || extract(vjson.id) || extract(id) || ''),
    loader: String(plan.loader || '').toLowerCase(),
    loaderVersion: String(plan.loaderVersion || ''),
    plan,
    vjson,
  };
}

function loaderKey(loader, loaderVersion) {
  const map = { fabric: 'fabric-loader', quilt: 'quilt-loader', forge: 'forge', neoforge: 'neoforge' };
  const key = map[loader];
  return (key && loaderVersion) ? { [key]: loaderVersion } : {};
}

/* ------------------------------------------------------------------ 查来源 */

async function lookupModrinth(sha1List) {
  const out = new Map();
  if (!sha1List.length) return out;

  for (let i = 0; i < sha1List.length; i += 100) {
    const batch = sha1List.slice(i, i + 100);
    try {
      const res = await fetch(`${MODRINTH}/version_files?algorithm=sha1`, {
        method: 'POST',
        headers: { ...UA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ hashes: batch, algorithm: 'sha1' }),
      });
      if (!res.ok) continue;
      const json = await res.json();
      for (const [sha1, v] of Object.entries(json || {})) {
        const file = (v.files || []).find((f) => f.hashes?.sha1 === sha1) || (v.files || [])[0];
        if (file?.url) {
          out.set(sha1, {
            projectId: v.project_id,
            versionId: v.id,
            url: file.url,
            filename: file.filename,
          });
        }
      }
    } catch { /* 网络失败就跳过，走 overrides 兜底 */ }
  }
  return out;
}

async function lookupCurseForge(fingerprints) {
  const out = new Map();
  if (!fingerprints.length) return out;

  for (let i = 0; i < fingerprints.length; i += 200) {
    const batch = fingerprints.slice(i, i + 200);
    try {
      const res = await fetch(`${CF_MIRROR}/v1/fingerprints/432`, {
        method: 'POST',
        headers: { ...UA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fingerprints: batch }),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const matches = json?.data?.exactMatches || [];
      for (const m of matches) {
        const f = m.file;
        if (!f) continue;
        const fp = Number(f.fileFingerprint);
        const urls = [];
        if (f.downloadUrl) {
          urls.push(String(f.downloadUrl)
            .replace('edge.forgecdn.net', 'mod.mcimirror.top')
            .replace('mediafilez.forgecdn.net', 'mod.mcimirror.top')
            .replace('media.forgecdn.net', 'mod.mcimirror.top'));
        }
        out.set(fp, {
          modId: f.modId,
          fileId: f.id,
          urls,
          filename: f.fileName,
          fileSize: f.fileLength,
        });
      }
    } catch { /* 忽略 */ }
  }
  return out;
}

/* ------------------------------------------------------------------ 导出 */

async function exportMrpack(opts = {}) {
  const { instanceDir, id, items = [], destPath, packName, packVersion, packSelection } = opts;
  if (!instanceDir || !fs.existsSync(instanceDir)) throw new Error('实例目录不存在');
  if (!destPath) throw new Error('缺少导出路径');

  const selected = new Set(items);
  const meta = readMeta(instanceDir, id);
  const entries = [];

  const report = (message, done = 0, total = 1) => {
    try { opts.onProgress?.({ done, total, message }); } catch { /* 忽略 */ }
  };

  /* ---- ① 收集资源文件并算 hash ---- */
  const resources = [];
  for (const item of EXPORT_ITEMS) {
    if (!selected.has(item.key) || !item.resourceDir) continue;
    const dir = path.join(instanceDir, item.resourceDir);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { names = []; }
    const picked = packSelection?.[item.key];
    if (Array.isArray(picked)) names = names.filter((n) => picked.includes(n));

    for (const name of names) {
      if (name.startsWith('.')) continue;
      const abs = path.join(dir, name);
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      if (!st.isFile()) continue;

      report(`正在计算 ${name} 的校验值…`, resources.length, resources.length + 20);
      const buf = fs.readFileSync(abs);
      resources.push({
        item, name, abs,
        rel: `${item.resourceDir}/${name}`,
        sha1: crypto.createHash('sha1').update(buf).digest('hex'),
        sha512: crypto.createHash('sha512').update(buf).digest('hex'),
        size: buf.length,
        fp: murmur2(buf),
      });
    }
  }

  /* ---- ② 批量查来源 ---- */
  report('正在查询资源来源…', 0, 1);
  const [mrMap, cfMap] = await Promise.all([
    lookupModrinth(resources.map((r) => r.sha1)),
    lookupCurseForge(resources.map((r) => r.fp)),
  ]);

  /* ---- ③ 分流 ---- */
  const filesRecords = [];
  let overrideOnly = 0;

  for (const r of resources) {
    const mr = mrMap.get(r.sha1);
    const cf = cfMap.get(r.fp);

    const downloads = [];
    /* CurseForge 的地址排前面（PCL2 也是这个顺序） */
    /* ★ 第 120 轮：CurseForge 的地址展开成多个 CDN 变体（照抄 PCL2） */
    if (cf?.urls?.length) {
      for (const u of cfUrl.expandAll(cf.urls)) {
        if (!downloads.includes(u)) downloads.push(u);
      }
    }
    if (mr?.url) downloads.push(mr.url);

    if (downloads.length) {
      filesRecords.push({
        path: r.rel,
        hashes: { sha1: r.sha1, sha512: r.sha512 },
        downloads,
        fileSize: r.size,
      });
    } else {
      overrideOnly += 1;
      entries.push({ name: `overrides/${r.rel}`, absPath: r.abs });
    }
  }

  /* ---- ④ 非资源项 → overrides/ ---- */
  let totalWalk = 0;
  for (const item of EXPORT_ITEMS) {
    if (!selected.has(item.key) || item.resourceDir) continue;
    for (const rel of item.overrides || []) {
      const abs = path.join(instanceDir, rel);
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      totalWalk += st.isDirectory() ? walk(abs, rel).length : 1;
    }
  }

  let walked = 0;
  for (const item of EXPORT_ITEMS) {
    if (!selected.has(item.key) || item.resourceDir) continue;
    for (const rel of item.overrides || []) {
      const abs = path.join(instanceDir, rel);
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      if (st.isDirectory()) {
        for (const f of walk(abs, '')) {
          walked += 1;
          if (walked % 10 === 0) report(`正在打包 ${f.rel}…`, walked, totalWalk);
          entries.push({ name: `overrides/${rel}/${f.rel}`, absPath: f.abs });
        }
      } else {
        walked += 1;
        entries.push({ name: `overrides/${rel}`, absPath: abs });
      }
    }
  }

  /* 去重（config 与 config/jei 同时选中时会重复） */
  const seen = new Set();
  const deduped = [];
  for (const e of entries) {
    if (seen.has(e.name)) continue;
    seen.add(e.name);
    deduped.push(e);
  }

  /* ---- ⑤ modrinth.index.json ---- */
  report('正在生成 modrinth.index.json…', 0, 1);
  const dependencies = {
    minecraft: meta.mcVersion || '1.21.1',
    ...loaderKey(meta.loader, meta.loaderVersion),
  };

  const loaderLabel = meta.loader
    ? `${meta.loader.charAt(0).toUpperCase()}${meta.loader.slice(1)} ${meta.loaderVersion}`.trim()
    : '原版';

  const index = {
    game: 'minecraft',
    formatVersion: 1,
    versionId: String(packVersion || '1.0.0'),
    name: String(packName || id),
    summary: `${meta.mcVersion || '?'}, ${loaderLabel}`,
    files: filesRecords,
    dependencies,
  };

  deduped.unshift({
    name: 'modrinth.index.json',
    data: Buffer.from(JSON.stringify(index, null, 2), 'utf8'),
  });

  /* ---- ⑥ 写盘 ---- */
  report('正在写入压缩包…', 0, deduped.length);
  writeZipStreaming(deduped, destPath, (done, total) => {
    report(`正在写入 ${done}/${total}…`, done, total);
  });

  const size = fs.statSync(destPath).size;
  return {
    ok: true,
    path: destPath,
    sizeBytes: size,
    fileCount: deduped.length,
    packName: index.name,
    packVersion: index.versionId,
    mcVersion: dependencies.minecraft,
    loader: meta.loader,
    loaderVersion: meta.loaderVersion,
    format: 'mrpack',
    indexedFiles: filesRecords.length,
    overridesOnly: overrideOnly,
    overrideEntries: deduped.length - 1 - filesRecords.length,
  };
}

module.exports = {
  EXPORT_ITEMS,
  measureItem,
  exportMrpack,
  writeZipStreaming,
  readMeta,
  loaderKey,
  hashFile,
  murmur2,
  lookupModrinth,
  lookupCurseForge,
};
