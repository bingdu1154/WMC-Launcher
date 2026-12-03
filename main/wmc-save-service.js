/**
 * WMC 启动器 · 存档管理服务
 * ===========================================================================
 * 能力：
 *   · 列出所有世界（名称 / 版本 / 最后游玩 / 体积 / 游戏模式 / 是否硬核）
 *   · 备份为 zip（落到 <实例>/backups/saves/）
 *   · 从 zip 导入（校验目录结构，防 zip-slip）
 *   · 删除到回收站（不直接 rm，给用户留后悔的余地）
 *   · 打开世界目录
 *
 * 关键技术点：**读 level.dat 的 NBT**
 *   世界的版本号、游戏模式、是否硬核、种子、生成器都存在 saves/<世界>/level.dat 里。
 *   它是 gzip 压缩的 NBT 二进制格式。自己实现一个只读的最小 NBT 解析器，
 *   比引第三方库（prismarine-nbt 等）更可控 —— 我们只需要读几个标量字段。
 *
 * NBT 格式回顾（BigEndian）：
 *   TAG_Compound(10) 名字长度+名字 若干 TAG... TAG_End(0)
 *   TAG_String(8)    名字长度+名字  长度(u16)+UTF8 字节
 *   TAG_Int(3)       ...           int32
 *   TAG_Long(4)      ...           int64
 *   TAG_Byte(1)      ...           int8
 *   TAG_List(9)      ...          元素类型(u8)+长度(int32)+元素
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

/* ------------------------------------------------------------------ 最小 NBT 解析器 */

const TAG_END = 0;
const TAG_BYTE = 1;
const TAG_SHORT = 2;
const TAG_INT = 3;
const TAG_LONG = 4;
const TAG_FLOAT = 5;
const TAG_DOUBLE = 6;
const TAG_BYTE_ARRAY = 7;
const TAG_STRING = 8;
const TAG_LIST = 9;
const TAG_COMPOUND = 10;
const TAG_INT_ARRAY = 11;
const TAG_LONG_ARRAY = 12;

/** 只解析到需要的深度，遇到大数组直接跳过（省内存） */
function parseNbt(buf) {
  let offset = 0;

  const readU8 = () => { const v = buf.readUInt8(offset); offset += 1; return v; };
  const readI8 = () => { const v = buf.readInt8(offset); offset += 1; return v; };
  const readU16 = () => { const v = buf.readUInt16BE(offset); offset += 2; return v; };
  const readI16 = () => { const v = buf.readInt16BE(offset); offset += 2; return v; };
  const readI32 = () => { const v = buf.readInt32BE(offset); offset += 4; return v; };
  const readI64 = () => { const v = Number(buf.readBigInt64BE(offset)); offset += 8; return v; };
  const readF32 = () => { const v = buf.readFloatBE(offset); offset += 4; return v; };
  const readF64 = () => { const v = buf.readDoubleBE(offset); offset += 8; return v; };
  const readStr = () => {
    const len = readU16();
    const v = buf.toString('utf8', offset, offset + len);
    offset += len;
    return v;
  };

  function readPayload(type) {
    switch (type) {
      case TAG_BYTE: return readI8();
      case TAG_SHORT: return readI16();
      case TAG_INT: return readI32();
      case TAG_LONG: return readI64();
      case TAG_FLOAT: return readF32();
      case TAG_DOUBLE: return readF64();
      case TAG_BYTE_ARRAY: { const n = readI32(); offset += n; return `<bytes:${n}>`; }
      case TAG_STRING: return readStr();
      case TAG_INT_ARRAY: { const n = readI32(); offset += n * 4; return `<ints:${n}>`; }
      case TAG_LONG_ARRAY: { const n = readI32(); offset += n * 8; return `<longs:${n}>`; }
      case TAG_LIST: {
        const elemType = readU8();
        const n = readI32();
        const arr = [];
        /* 只保留前 64 个元素，避免大列表（比如实体）把内存吃光 */
        for (let i = 0; i < n; i += 1) {
          const v = readPayload(elemType);
          if (i < 64) arr.push(v);
        }
        return arr;
      }
      case TAG_COMPOUND: {
        const obj = {};
        for (;;) {
          const t = readU8();
          if (t === TAG_END) break;
          const name = readStr();
          obj[name] = readPayload(t);
        }
        return obj;
      }
      default:
        /* 未知类型：无法安全跳过，直接抛错由上层兜底 */
        throw new Error(`未知 NBT 标签类型 ${type}`);
    }
  }

  const rootType = readU8();
  if (rootType !== TAG_COMPOUND) throw new Error('level.dat 根标签不是 Compound');
  readStr();                     // 根名字（通常是空串）
  return readPayload(TAG_COMPOUND);
}

/**
 * 读一个世界的 level.dat
 * @returns {{versionName, versionId, gameMode, hardcore, seed, generatorName, lastPlayed, levelName}|null}
 */
function readLevelDat(worldDir) {
  const file = path.join(worldDir, 'level.dat');
  if (!fs.existsSync(file)) return null;
  try {
    const raw = fs.readFileSync(file);
    /* level.dat 是 gzip 压缩的；有的整合包会放未压缩的，两种都试 */
    let buf = raw;
    if (raw[0] === 0x1f && raw[1] === 0x8b) buf = zlib.gunzipSync(raw);
    const root = parseNbt(buf);
    const d = root?.Data || root || {};
    const GAME_MODES = ['生存模式', '创造模式', '冒险模式', '旁观模式'];
    const gm = Number(d.GameType ?? 0);
    const gen = Number(d.generatorName ?? 0);
    const GENERATORS = { 0: '默认', 1: '超平坦', 2: '大型生物群系', 3: '放大化', 4: '单生物群系', 5: '调试' };
    return {
      levelName: String(d.LevelName || ''),
      versionName: String(d.Version?.Name || ''),
      versionId: Number(d.Version?.Id ?? 0),
      gameMode: GAME_MODES[gm] || `未知(${gm})`,
      gameModeId: gm,
      hardcore: d.hardcore === 1 || d.Hardcore === 1,
      allowCommands: d.allowCommands === 1 || d.AllowCommands === 1,
      seed: d.WorldGenSettings?.seed ?? d.RandomSeed ?? null,
      generatorName: GENERATORS[gen] || String(d.generatorName ?? ''),
      lastPlayed: Number(d.LastPlayed ?? 0),
      dayTime: Number(d.DayTime ?? 0),
      spawnX: Number(d.SpawnX ?? 0),
      spawnY: Number(d.SpawnY ?? 0),
      spawnZ: Number(d.SpawnZ ?? 0),
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ 扫描 */

function dirSize(dir, depth = 3) {
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) {
        if (depth > 0) total += dirSize(full, depth - 1);
      } else {
        total += fs.statSync(full).size;
      }
    } catch { /* 跳过读不到的项 */ }
  }
  return total;
}

/**
 * 列出存档
 * @param {{gameDir:string, limit?:number}} params
 */
/**
 * ★ 第 102 轮（用户要求）：存档要按**每个版本**分别扫描
 * ---------------------------------------------------------------------------
 * Minecraft 的版本隔离会让每个实例有自己独立的 saves：
 *   .wmc-game/versions/<实例>/saves/<世界>/
 * 旧实现只看 <gameDir>/saves，所以隔离实例的存档一个都看不到。
 *
 * 现在：遍历 versions/ 下所有实例，各自扫 saves，合并成一个列表，
 * 每条带上「属于哪个版本」，并算出「距现在多久」。
 */
function listSaves(params = {}) {
  const gameDir = params.gameDir;
  if (!gameDir) throw new Error('缺少 gameDir');

  const versionsDir = path.join(gameDir, 'versions');
  const collected = [];
  const versionDirs = [];

  /* ① 先扫描各实例自己的 saves（版本隔离的标准布局） */
  let entries = [];
  try { entries = fs.readdirSync(versionsDir, { withFileTypes: true }); } catch { entries = []; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const instSaves = path.join(versionsDir, entry.name, 'saves');
    if (!fs.existsSync(instSaves)) continue;
    versionDirs.push({ version: entry.name, dir: instSaves });
    collected.push(...scanSavesDir(instSaves, entry.name));
  }

  /* ★ 第 103 轮（用户明确要求）：**不再扫描全局 <gameDir>/saves**
     ---------------------------------------------------------------------
     理由：WMC 的版本隔离让每个实例都有自己的 saves，
     全局 saves 目录既不会被任何实例读取、也不会被游戏写入，
     扫它只会在界面上多出一个"全局"分组和一条不存在的路径。
     现在只认 versions/<实例>/saves。 */

  collected.sort((a, b) => b.lastPlayedMs - a.lastPlayedMs);
  const limited = params.limit ? collected.slice(0, Number(params.limit)) : collected;

  return {
    savesDir: versionDirs[0]?.dir || path.join(versionsDir, ''),
    versionSaves: versionDirs,
    exists: collected.length > 0,
    total: collected.length,
    totalBytes: collected.reduce((sum, i) => sum + i.sizeBytes, 0),
    items: limited,
  };
}

/** 扫描单个 saves 目录 */
function scanSavesDir(savesDir, instanceId) {
  let entries = [];
  try { entries = fs.readdirSync(savesDir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((dir) => {
      const full = path.join(savesDir, dir.name);
      let stat = null;
      try { stat = fs.statSync(full); } catch { /* 忽略 */ }
      const nbt = readLevelDat(full);
      const hasIcon = fs.existsSync(path.join(full, 'icon.png'));
      const hasRegion = fs.existsSync(path.join(full, 'region'));
      const lastPlayedMs = nbt?.lastPlayed || stat?.mtimeMs || 0;
      return {
        id: dir.name,
        dir: full,
        /* 属于哪个版本（空 = 全局） */
        instanceId,
        instanceLabel: instanceId || '全局',
        displayName: nbt?.levelName || dir.name,
        dirName: dir.name,
        version: nbt?.versionName || '',
        gameMode: nbt?.gameMode || '',
        hardcore: !!nbt?.hardcore,
        cheats: !!nbt?.allowCommands,
        generator: nbt?.generatorName || '',
        seed: nbt?.seed ?? null,
        lastPlayedMs,
        /* 距现在多久（前端直接显示，不用自己算） */
        agoMs: lastPlayedMs ? Math.max(0, Date.now() - lastPlayedMs) : 0,
        mtimeMs: stat?.mtimeMs || 0,
        sizeBytes: dirSize(full),
        hasIcon,
        hasRegion,
        complete: !!nbt && hasRegion,
        nbtReadable: !!nbt,
      };
    });
}


/* ------------------------------------------------------------------ 备份 / 导入 / 删除 */

/**
 * ★ 第 107 轮根因修复：定位一个世界真正在哪个 saves 目录下。
 * ---------------------------------------------------------------------------
 * 第 102 轮把 listSaves 改成了扫描 versions/<实例>/saves/（版本隔离），
 * 但 backupSave / deleteSave 还在写死 <gameDir>/saves/<id> ——
 * 于是「列表里看得到世界上，点备份却说存档不存在」。
 *
 * 这里统一按顺序找：
 *   ① versions/<某实例>/saves/<id>   ← 版本隔离（主流）
 *   ② <gameDir>/saves/<id>           ← 全局（兼容旧数据）
 * @returns {{worldDir:string, savesDir:string, instanceId:string}|null}
 */
function locateWorld(gameDir, id) {
  const name = String(id || '').trim();
  if (!gameDir || !name) return null;
  if (name.includes('..') || name.includes('/') || name.includes('\\')) return null;

  /* ① 各实例下的 saves */
  const versionsDir = path.join(gameDir, 'versions');
  let entries = [];
  try { entries = fs.readdirSync(versionsDir, { withFileTypes: true }); } catch { entries = []; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const savesDir = path.join(versionsDir, entry.name, 'saves');
    const worldDir = path.join(savesDir, name);
    try {
      if (fs.existsSync(worldDir) && fs.statSync(worldDir).isDirectory()) {
        return { worldDir, savesDir, instanceId: entry.name };
      }
    } catch { /* 继续找 */ }
  }

  /* ② 全局 saves（兼容） */
  const globalSaves = path.join(gameDir, 'saves');
  const globalWorld = path.join(globalSaves, name);
  try {
    if (fs.existsSync(globalWorld) && fs.statSync(globalWorld).isDirectory()) {
      return { worldDir: globalWorld, savesDir: globalSaves, instanceId: '' };
    }
  } catch { /* 忽略 */ }

  return null;
}

function backupsDir(gameDir) {
  return path.join(gameDir, 'backups', 'saves');
}

/** 备份一个世界为 zip */
async function backupSave(params = {}) {
  const { gameDir, id } = params;
  if (!gameDir || !id) throw new Error('缺少 gameDir 或存档名');
  const located = locateWorld(gameDir, id);
  if (!located) throw new Error(`存档不存在：${id}`);
  const worldDir = located.worldDir;
  if (!fs.existsSync(worldDir)) throw new Error(`存档不存在：${id}`);

  const { crc32 } = (() => {
    /* 复用项目里的 zip 模块如果提供了 crc32；没有就自己算 */
    try { return require('./wmc-zip.js'); } catch { return {}; }
  })();

  const dir = backupsDir(gameDir);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safe = String(id).replace(/[^\w\u4e00-\u9fa5-]/g, '_');
  const zipPath = path.join(dir, `${safe}-${stamp}.zip`);

  /* 用项目自带的 zip 写入能力；没有就用一个最小实现 */
  const ZipWriter = require('./wmc-zip.js');
  if (typeof ZipWriter.writeZip === 'function') {
    await ZipWriter.writeZip(worldDir, zipPath);
  } else {
    writeZipSimple(worldDir, zipPath);
  }

  const stat = fs.statSync(zipPath);
  return {
    ok: true,
    id: String(id),
    zipPath,
    sizeBytes: stat.size,
    note: '备份已保存到游戏目录的 backups/saves 下',
  };
}

/**
 * 最小 zip 写入（store 模式，不压缩）
 * 只在本机没有 zip 写库时兜底；Minecraft 存档里的 region 文件本来就是压缩过的，
 * 再压一次收益很低，所以 store 模式体积损失可以接受。
 */
function writeZipSimple(srcDir, destZip) {
  const files = [];
  const walk = (dir, prefix) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const name = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, name);
      else files.push({ name, full });
    }
  };
  walk(srcDir, '');

  const chunks = [];
  const central = [];
  let offset = 0;
  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c;
    }
    return t;
  })();
  const crc32buf = (buf) => {
    let c = 0 ^ (-1);
    for (let i = 0; i < buf.length; i += 1) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xFF];
    return (c ^ (-1)) >>> 0;
  };

  for (const f of files) {
    const data = fs.readFileSync(f.full);
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32buf(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);          // UTF-8 名
    local.writeUInt16LE(0, 8);               // store
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt32LE(0, 12);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);

  fs.mkdirSync(path.dirname(destZip), { recursive: true });
  fs.writeFileSync(destZip, Buffer.concat([...chunks, centralBuf, end]));
}

/** 列出已有备份 */
function listBackups(gameDir) {
  const dir = backupsDir(gameDir);
  if (!fs.existsSync(dir)) return { dir, total: 0, items: [] };
  const items = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.zip$/i.test(e.name))
    .map((e) => {
      const full = path.join(dir, e.name);
      const st = fs.statSync(full);
      return { name: e.name, path: full, sizeBytes: st.size, mtimeMs: st.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { dir, total: items.length, items };
}

/** 从 zip 导入世界 */
async function importSave(params = {}) {
  const { gameDir, zipPath, name } = params;
  if (!gameDir || !zipPath) throw new Error('缺少 gameDir 或 zipPath');
  if (!fs.existsSync(zipPath)) throw new Error('zip 文件不存在');

  const ZipReader = require('./wmc-zip.js').ZipReader;
  let zip;
  try { zip = ZipReader.open(zipPath); } catch (error) {
    throw new Error(`无法打开 zip：${error?.message || error}`);
  }

  const names = zip.names();
  /* zip 里可能多包一层目录（用户直接压缩了世界文件夹），需要识别出来 */
  let root = '';
  const hasLevelDatAtRoot = names.some((n) => /^level\.dat$/i.test(n));
  if (!hasLevelDatAtRoot) {
    const firstSegs = new Set(names.map((n) => n.split('/')[0]).filter(Boolean));
    if (firstSegs.size === 1) {
      const only = [...firstSegs][0];
      if (names.some((n) => new RegExp(`^${only.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/level\\.dat$`, 'i').test(n))) {
        root = `${only}/`;
      }
    }
  }
  if (!root && !hasLevelDatAtRoot) {
    throw new Error('这个 zip 里找不到 level.dat，不像是 Minecraft 世界存档');
  }

  const baseName = String(name || path.basename(zipPath, path.extname(zipPath)) || 'imported').trim();
  /* 导入目标：指定 instanceId 就放进那个实例，否则用全局 saves（兼容） */
  const targetInstance = String(params.instanceId || '').trim();
  const savesDir = targetInstance
    ? path.join(gameDir, 'versions', targetInstance, 'saves')
    : path.join(gameDir, 'saves');
  fs.mkdirSync(savesDir, { recursive: true });

  /* 重名就加后缀，绝不覆盖现有世界 */
  let target = path.join(savesDir, baseName);
  let index = 2;
  while (fs.existsSync(target)) { target = path.join(savesDir, `${baseName}-${index}`); index += 1; }

  let extracted = 0;
  for (const entryName of names) {
    if (!entryName.startsWith(root)) continue;
    const rel = entryName.slice(root.length);
    if (!rel || rel.endsWith('/')) continue;
    /* 防 zip-slip：拒绝 .. 和绝对路径 */
    if (rel.includes('..') || path.isAbsolute(rel)) continue;
    const dest = path.join(target, rel);
    if (!dest.startsWith(target)) continue;
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, zip.read(entryName));
      extracted += 1;
    } catch { /* 单个文件失败不影响其它 */ }
  }

  const nbt = readLevelDat(target);
  return {
    ok: true,
    id: path.basename(target),
    dir: target,
    extracted,
    displayName: nbt?.levelName || path.basename(target),
    version: nbt?.versionName || '',
  };
}

/**
 * 删除世界
 * @param {{gameDir, id, toRecycleBin?:boolean}} params
 * 默认移到 <gameDir>/backups/deleted/，而不是直接删 —— 误删世界是最痛的
 */
async function deleteSave(params = {}) {
  const { gameDir, id } = params;
  if (!gameDir || !id) throw new Error('缺少 gameDir 或存档名');
  const located = locateWorld(gameDir, id);
  if (!located) throw new Error(`存档不存在：${id}`);
  const worldDir = located.worldDir;
  if (!fs.existsSync(worldDir)) throw new Error(`存档不存在：${id}`);

  /* 安全：只允许删 saves 下一层目录，防止传入 ../.. 删到别处 */
  const savesDir = path.resolve(located.savesDir);
  const resolved = path.resolve(worldDir);
  if (!resolved.startsWith(savesDir + path.sep) || resolved.slice(savesDir.length + 1).includes(path.sep)) {
    throw new Error('拒绝删除：路径不在 saves 目录内');
  }

  const trash = path.join(gameDir, 'backups', 'deleted');
  fs.mkdirSync(trash, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(trash, `${String(id).replace(/[^\w\u4e00-\u9fa5-]/g, '_')}-${stamp}`);
  try {
    fs.renameSync(worldDir, dest);
  } catch {
    /* 跨卷 rename 会失败，退回复制+删除 */
    fs.cpSync(worldDir, dest, { recursive: true });
    fs.rmSync(worldDir, { recursive: true, force: true });
  }

  return {
    ok: true,
    id: String(id),
    movedTo: dest,
    note: '已移到 backups/deleted，确认不需要后可手动清空该目录',
  };
}

module.exports = {
  listSaves,
  locateWorld,
  listBackups,
  backupSave,
  importSave,
  deleteSave,
  readLevelDat,
  parseNbt,
  backupsDir,
};
