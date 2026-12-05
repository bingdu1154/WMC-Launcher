/**
 * WMC 启动器 · 离线账号与皮肤系统
 * ===========================================================================
 * 需求（用户原话整理）：
 *   1. 正版和离线**随时可以切换**，不用退出正版（正版令牌继续留着）
 *   2. 离线可以存 **4 个名字**（多槽位，随时切换/改名/删除）
 *   3. 离线也能有皮肤：默认皮肤 → 同名正版玩家则自动用那个正版皮肤 → 也可导入自定义贴图
 *
 * 皮肤来源的优先级（后面的覆盖前面的）：
 *   ① 内置默认皮肤（Steve/Alex 纯色回退，不联网）
 *   ② 自定义导入的贴图（用户上传的 png，存本地）
 *   ③ 同名正版账号的皮肤（查 Mojang 官方 API，查到就用）
 *
 * 为什么「同名正版能拿到皮肤」：
 *   离线服务器按名字识别人，而正版皮肤是按 UUID 绑定的。所以只要知道名字，
 *   就能通过 Mojang 的 /users/profiles/minecraft/<name> 查到 UUID，
 *   再从 /session/minecraft/profile/<uuid> 拿到 skin/cape 的贴图 URL。
 *   这是公开只读接口，不需要登录。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');

/* 离线名字槽位上限（用户明确要求 4 个） */
const OFFLINE_SLOTS = 4;

const MOJANG = {
  profileByName: (name) => `https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`,
  sessionProfile: (uuid) => `https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`,
};

/* ------------------------------------------------------------------ HTTP */

function requestJson(url, { timeoutMs = 15000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs, headers: { Accept: 'application/json', ...headers } }, (res) => {
      /* Mojang 用 204 表示「查不到这个名字」，这不是错误，是正常结果 */
      if (res.statusCode === 204) { res.resume(); return resolve(null); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode !== 200 || !text) { res.statusCode = res.statusCode; return resolve(null); }
        try { resolve(JSON.parse(text)); } catch { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('请求超时')); });
    req.on('error', reject);
  });
}

function downloadBinary(url, dest, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'WMC-Launcher/1.0' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.part`;
      const ws = fs.createWriteStream(tmp);
      res.pipe(ws);
      ws.on('finish', () => {
        try { fs.renameSync(tmp, dest); resolve(dest); } catch (e) { reject(e); }
      });
      ws.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(new Error('下载超时')); });
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ 离线 UUID */

/** 离线 UUID：与离线服务器一致（MD5("OfflinePlayer:"+name) + v3 位） */
function offlineUuid(name) {
  const md5 = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30;
  md5[8] = (md5[8] & 0x3f) | 0x80;
  const hex = md5.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* ------------------------------------------------------------------ 皮肤解析 */

/**
 * 按名字查正版皮肤（离线同名 → 用正版的皮肤）
 * @returns {{uuid,name,skinUrl,capeUrl,skinVariant,source}|null}
 */
/* ==========================================================================
   第 105 轮：皮肤查询缓存（解决「打开账户中心会卡一下才识别状态」）
   --------------------------------------------------------------------------
   按名字查正版皮肤要 2 次 Mojang 请求（profileByName + sessionProfile），
   约 1-2 秒。每次 account.get 都等它 → 界面就"卡一下"。

   修法：进程内 + 磁盘双缓存（1 小时），命中就是 0 网络请求。
   ========================================================================== */
const skinCache = new Map();
const SKIN_TTL_MS = 60 * 60 * 1000;

function skinCacheFile(userDataDir) {
  return path.join(userDataDir || process.cwd(), 'wmc-skin-cache.json');
}

function readSkinCache(userDataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(skinCacheFile(userDataDir), 'utf8'));
    return (j && typeof j === 'object') ? j : {};
  } catch { return {}; }
}

function writeSkinCache(userDataDir, data) {
  try {
    fs.mkdirSync(path.dirname(skinCacheFile(userDataDir)), { recursive: true });
    fs.writeFileSync(skinCacheFile(userDataDir), JSON.stringify(data), 'utf8');
  } catch { /* 缓存写不了不影响主流程 */ }
}

function getCachedSkin(userDataDir, name) {
  const key = String(name || '').toLowerCase();
  if (!key) return null;
  const mem = skinCache.get(key);
  if (mem && Date.now() - mem.at < SKIN_TTL_MS) return mem.data;
  const disk = readSkinCache(userDataDir);
  const hit = disk[key];
  if (hit && hit.at && Date.now() - hit.at < SKIN_TTL_MS) {
    skinCache.set(key, { at: hit.at, data: hit.data });
    return hit.data;
  }
  return null;
}

function setCachedSkin(userDataDir, name, data) {
  const key = String(name || '').toLowerCase();
  if (!key) return;
  skinCache.set(key, { at: Date.now(), data });
  const disk = readSkinCache(userDataDir);
  disk[key] = { at: Date.now(), data };
  writeSkinCache(userDataDir, disk);
}

async function lookupPremiumSkin(name, userDataDir) {
  const clean = String(name || '').trim();
  /* Mojang 名字规则：3-16 个 [A-Za-z0-9_] */
  if (!/^[A-Za-z0-9_]{3,16}$/.test(clean)) return null;

  /* 先看缓存（命中就是 0 网络请求、0 延迟） */
  const cachedSkin = getCachedSkin(userDataDir, clean);
  if (cachedSkin !== null) return cachedSkin;

  try {
    const profile = await requestJson(MOJANG.profileByName(clean));
    if (!profile?.id) return null;
    const session = await requestJson(MOJANG.sessionProfile(profile.id));
    if (!session) return null;
    const textures = (session.properties || []).find((p) => p.name === 'textures');
    if (!textures?.value) return null;
    const decoded = JSON.parse(Buffer.from(textures.value, 'base64').toString('utf8'));
    const skin = decoded?.textures?.SKIN;
    const cape = decoded?.textures?.CAPE;
    const result = {
      uuid: String(profile.id || '').replace(/-/g, ''),
      name: String(profile.name || clean),
      skinUrl: skin?.url || null,
      skinVariant: skin?.metadata?.model === 'slim' ? 'slim' : 'classic',
      capeUrl: cape?.url || null,
      source: 'mojang',
    };
    setCachedSkin(userDataDir, clean, result);
    return result;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ 账号存储 */

function accountsFile(userDataDir) {
  return path.join(userDataDir || process.cwd(), 'wmc-accounts.json');
}

function offlineSkinDir(userDataDir) {
  return path.join(userDataDir || process.cwd(), 'skins');
}

function readStore(userDataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(accountsFile(userDataDir), 'utf8'));
    return {
      currentId: String(j.currentId || ''),
      accounts: Array.isArray(j.accounts) ? j.accounts : [],
      /* 离线槽位单独存：即使当前用正版，4 个离线名字也保留着 */
      offlineSlots: Array.isArray(j.offlineSlots) ? j.offlineSlots : [],
    };
  } catch {
    return { currentId: '', accounts: [], offlineSlots: [] };
  }
}

function writeStore(userDataDir, data) {
  const file = accountsFile(userDataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  return file;
}

/* ------------------------------------------------------------------ 离线槽位 */

/** 列出离线槽位（补齐到 4 个空位，便于前端直接渲染） */
function listOfflineSlots(userDataDir) {
  const store = readStore(userDataDir);
  const slots = [];
  for (let i = 0; i < OFFLINE_SLOTS; i += 1) {
    const found = store.offlineSlots.find((s) => s.slot === i);
    slots.push(found
      ? { ...found, index: i, empty: false }
      : { slot: i, index: i, name: '', empty: true, id: `offline-slot-${i}` });
  }
  return slots;
}

/**
 * 写入 / 修改一个离线槽位
 * @param {{slot:number, name:string, skinMode?:'auto'|'custom'|'default', skinPath?:string}} params
 */
async function saveOfflineSlot(userDataDir, params = {}) {
  const slot = Number(params.slot);
  if (!Number.isInteger(slot) || slot < 0 || slot >= OFFLINE_SLOTS) {
    throw new Error(`槽位号必须是 0-${OFFLINE_SLOTS - 1}`);
  }
  const name = String(params.name || '').trim();
  if (!name) throw new Error('名字不能为空');
  if (name.length > 16) throw new Error('名字不能超过 16 个字符');
  if (!/^[\w\u4e00-\u9fa5]+$/.test(name)) throw new Error('名字只能包含字母、数字、下划线或中文');

  const store = readStore(userDataDir);
  /* 同名的其它槽位不允许重复（否则 UUID 一样，无法区分） */
  const dup = store.offlineSlots.find((s) => s.slot !== slot && s.name.toLowerCase() === name.toLowerCase());
  if (dup) throw new Error(`槽位 ${dup.slot + 1} 已经用了「${dup.name}」`);

  const existing = store.offlineSlots.find((s) => s.slot === slot) || {};
  const record = {
    slot,
    id: `offline:${name}`,
    type: 'offline',
    typeLabel: '离线登录',
    online: false,
    name,
    uuid: offlineUuid(name).replace(/-/g, ''),
    uuidDashed: offlineUuid(name),
    skinMode: params.skinMode || existing.skinMode || 'auto',
    customSkinPath: params.customSkinPath !== undefined ? params.customSkinPath : (existing.customSkinPath || ''),
    updatedAt: new Date().toISOString(),
  };

  const idx = store.offlineSlots.findIndex((s) => s.slot === slot);
  if (idx >= 0) store.offlineSlots[idx] = record;
  else store.offlineSlots.push(record);
  writeStore(userDataDir, store);
  return record;
}

function removeOfflineSlot(userDataDir, slot) {
  const store = readStore(userDataDir);
  const index = Number(slot);
  const before = store.offlineSlots.length;
  store.offlineSlots = store.offlineSlots.filter((s) => s.slot !== index);
  if (store.currentId === `offline-slot-${index}`) store.currentId = '';
  writeStore(userDataDir, store);
  return { removed: before - store.offlineSlots.length, currentId: store.currentId };
}

/**
 * 解析一个离线槽位最终应该显示什么皮肤。
 * 优先级：custom（用户导入）> auto（同名正版）> default
 */
async function resolveOfflineSkin(userDataDir, slotRecord) {
  if (!slotRecord) return { skinUrl: null, capeUrl: null, source: 'none' };

  /* ① 自定义导入的贴图：转成 data URL 给渲染层（file:// 在 CSP 下不一定能加载） */
  if (slotRecord.skinMode === 'custom' && slotRecord.customSkinPath) {
    try {
      if (fs.existsSync(slotRecord.customSkinPath)) {
        const buf = fs.readFileSync(slotRecord.customSkinPath);
        const ext = path.extname(slotRecord.customSkinPath).toLowerCase();
        const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
        return {
          skinUrl: `data:${mime};base64,${buf.toString('base64')}`,
          capeUrl: null,
          source: 'custom',
        };
      }
    } catch { /* 读不到就走下一级 */ }
  }

  /* ② 同名正版玩家 */
  if (slotRecord.skinMode !== 'default') {
    const premium = await lookupPremiumSkin(slotRecord.name, userDataDir);
    if (premium?.skinUrl) {
      return {
        skinUrl: premium.skinUrl,
        /* [第 181 轮] 用户指出：离线账号不该有披风。
           披风是正版账号的资产，离线号即使名字撞上某个正版玩家，
           也不该把别人的披风贴到自己身上。这里只取皮肤，披风一律不给。 */
        capeUrl: null,
        skinVariant: premium.skinVariant,
        source: 'mojang',
      };
    }
  }

  /* ③ 默认 */
  return { skinUrl: null, capeUrl: null, source: 'default' };
}

/**
 * 导入一张自定义皮肤贴图（复制到 userData/skins/<name>.png）
 * @param {{sourcePath:string, name:string}} params
 */
function importSkinFile(userDataDir, params = {}) {
  const src = String(params.sourcePath || '');
  if (!src || !fs.existsSync(src)) throw new Error('皮肤文件不存在');
  const ext = path.extname(src).toLowerCase();
  if (!['.png', '.jpg', '.jpeg'].includes(ext)) throw new Error('只支持 PNG / JPG 格式的皮肤贴图');

  const stat = fs.statSync(src);
  if (stat.size > 1024 * 1024) throw new Error('皮肤文件不能超过 1 MB');

  /* 校验是否为合法皮肤尺寸（64x64 / 64x32 或其整数倍缩放）。不解析像素，
     只读 PNG 头里的宽高，避免为大图解码占内存。 */
  const size = readImageSize(src);
  if (size) {
    const { width, height } = size;
    const validRatio = (width === 64 && (height === 64 || height === 32))
      || (width % 64 === 0 && height % 64 === 0 && width === height);
    if (!validRatio) {
      throw new Error(`皮肤尺寸不对：${width}x${height}，应为 64x64 或 64x32`);
    }
  }

  const dir = offlineSkinDir(userDataDir);
  fs.mkdirSync(dir, { recursive: true });
  const safe = String(params.name || 'skin').replace(/[^\w-]/g, '_');
  const dest = path.join(dir, `${safe}${ext}`);
  fs.copyFileSync(src, dest);
  return { ok: true, path: dest, width: size?.width || 0, height: size?.height || 0 };
}

/** 只读 PNG / JPEG 的宽高（不完整解码） */
function readImageSize(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    /* PNG: \x89PNG\r\n\x1a\n 后第 16 字节起是 IHDR 的宽高 */
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    /* JPEG：扫 SOF 段 */
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 8) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
    return null;
  } catch {
    return null;
  }
}

module.exports = {
  OFFLINE_SLOTS,
  MOJANG,
  offlineUuid,
  lookupPremiumSkin,
  getCachedSkin,
  setCachedSkin,
  listOfflineSlots,
  saveOfflineSlot,
  removeOfflineSlot,
  resolveOfflineSkin,
  importSkinFile,
  readImageSize,
  accountsFile,
  offlineSkinDir,
  readStore,
  writeStore,
};
