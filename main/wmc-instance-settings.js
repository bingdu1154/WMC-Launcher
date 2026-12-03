/**
 * WMC 启动器 · 单个实例的独立设置
 * ===========================================================================
 * 第 111 轮全面重构，对照 PCL2 的 PageInstanceOverall / PageInstanceSetup：
 *
 *   PCL2 的 McInstanceCardType 枚举（ModMinecraft.vb:1348）：
 *     Star(-1) 收藏 / Auto(0) 自动 / Hidden(1) 从版本列表中隐藏
 *     API(2) 可安装 Mod 的版本 / OriginalLike(3) 常规版本
 *     Rubbish(4) 不常用版本 / Fool(5) 愚人节版本 / Error(6) 错误
 *
 *   分类清单直接照抄这套，界面上就是图 7 的那几项。
 *
 * 设置项：
 *   个性化    icon（方块图标 / 自定义图片）、category、notes
 *   启动选项  windowTitle、customInfo、javaMode/javaPath（含自动检测列表）
 *   游戏内存  memoryMode（跟随全局 / 自动配置 / 自定义）+ 内存条显示
 *   服务器    loginMode（4 种）、autoJoinServer + 服务器名称
 *   高级选项  jvmHead / gameTail / preCommand / ignoreJavaWarn / skipFileCheck / noJavaw
 *
 * 注意：用户明确要求删除「版本隔离」选项 —— 实例目录本身就是游戏目录。
 * ===========================================================================
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SETTINGS_FILE = 'wmc-settings.json';

/* 分类（对齐 PCL2 的 McInstanceCardType）—— 图 7 的清单 */
const CATEGORIES = [
  { value: 'auto', label: '自动' },
  { value: 'hidden', label: '从版本列表中隐藏' },
  { value: 'api', label: '可安装 Mod 的版本' },
  { value: 'original', label: '常规版本' },
  { value: 'rubbish', label: '不常用版本' },
  { value: 'fool', label: '愚人节版本' },
];

/* 图标：Minecraft 方块（图 3-5 的清单），用色块 + 文字表示，不依赖外部图片 */
/* 图标：直接复用 PCL2 的方块贴图（Plain Craft Launcher 2/Images/Blocks/）
   ---------------------------------------------------------------------------
   用户要求（第 112 轮）：「你那些图标你糊弄我呢？你那啥图标不能参考 PCL2 的嘛？」
   之前我用色块 + 字母拼，确实难看。现在复制了 PCL2 的 13 张真实方块 png，
   路径相对 assets/icons/blocks/，前端直接用 <img> 显示。
   对应关系见 README 里的文件名。 */
const ICON_PRESETS = [
  { value: 'auto', label: '自动', file: '' },
  { value: 'grass', label: '草方块', file: 'Grass.png' },
  { value: 'stone', label: '圆石', file: 'CobbleStone.png' },
  { value: 'dirt', label: '土径', file: 'GrassPath.png' },
  { value: 'anvil', label: '铁砧', file: 'Anvil.png' },
  { value: 'redstone', label: '红石块', file: 'RedstoneBlock.png' },
  { value: 'redstone_on', label: '红石灯（开）', file: 'RedstoneLampOn.png' },
  { value: 'redstone_off', label: '红石灯（关）', file: 'RedstoneLampOff.png' },
  { value: 'egg', label: '鸡蛋', file: 'Egg.png' },
  { value: 'command', label: '命令方块', file: 'CommandBlock.png' },
  { value: 'gold', label: '金块', file: 'GoldBlock.png' },
  { value: 'fabric', label: '布料 (Fabric)', file: 'Fabric.png' },
  { value: 'optifabric', label: 'OptiFabric', file: 'OptiFabric.png' },
  { value: 'neoforge', label: '狐狸 (NeoForge)', file: 'NeoForge.png' },
];

const DEFAULTS = {
  /* 个性化 */
  icon: 'auto',
  iconType: 'auto',          // auto | preset | custom
  customIconPath: '',
  category: 'auto',
  notes: '',

  /* 启动选项 */
  windowTitle: '',
  customInfo: '',

  /* Java：follow=跟随全局 auto=自动选合适版本 manual=手动指定 */
  javaMode: 'follow',
  javaPath: '',

  /* 内存 */
  memoryMode: 'global',
  memoryMb: 0,

  /* 服务器 */
  loginMode: 'auto',         // auto | online | offline | authlib
  authServer: '',
  autoJoinServer: '',
  serverName: '',

  /* 高级启动选项（图 14） */
  jvmHead: '',
  gameTail: '',
  preCommand: '',
  ignoreJavaWarn: false,
  skipFileCheck: false,
  noJavaw: false,
};

function settingsPath(instanceDir) {
  return path.join(instanceDir, SETTINGS_FILE);
}

function readSettings(instanceDir) {
  if (!instanceDir) return { ...DEFAULTS };

  /* ★ 第 129 轮：整合包自带的图标（安装时从 .mrpack 里提取的 wmc-icon.png）
     用户没手动指定图标时，自动用它。 */
  const autoIcon = (() => {
    /* [第 148 轮] 整合包封面不一定是 PNG（JPEG / WebP 很多），
       所以这里按扩展名依次找，不再只认 wmc-icon.png。 */
    for (const ext of ['png', 'jpg', 'jpeg', 'webp', 'gif']) {
      const f = path.join(instanceDir, 'wmc-icon.' + ext);
      try { if (fs.existsSync(f)) return f; } catch { /* 继续 */ }
    }
    return '';
  })();

  let settings;
  try {
    const j = JSON.parse(fs.readFileSync(settingsPath(instanceDir), 'utf8'));
    settings = { ...DEFAULTS, ...(j && typeof j === 'object' ? j : {}) };
  } catch {
    settings = { ...DEFAULTS };
  }

  /* 没设过自定义图标 + 包里有图标 → 把这个图标当作 custom 用 */
  if (autoIcon && !settings.customIconPath) {
    settings.customIconPath = autoIcon;
    if (settings.iconType !== 'custom') settings.iconType = 'custom';
  }
  return settings;
}

function writeSettings(instanceDir, patch = {}) {
  if (!instanceDir) throw new Error('缺少实例目录');
  if (!fs.existsSync(instanceDir)) throw new Error(`实例目录不存在：${instanceDir}`);

  const next = { ...readSettings(instanceDir) };
  for (const key of Object.keys(DEFAULTS)) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
  }

  if (next.memoryMb) {
    const n = Number(next.memoryMb);
    if (!Number.isFinite(n) || n < 512 || n > 65536) throw new Error('内存必须在 512 - 65536 MB 之间');
    next.memoryMb = n;
  }
  /* auto 档位已删除；历史数据（memoryMode === 'auto'）迁移到 global */
  if (next.memoryMode === 'auto') next.memoryMode = 'global';
  if (!['global', 'custom'].includes(next.memoryMode)) next.memoryMode = 'global';
  if (!['follow', 'auto', 'manual'].includes(next.javaMode)) next.javaMode = 'follow';
  if (!['auto', 'online', 'offline', 'authlib'].includes(next.loginMode)) next.loginMode = 'auto';
  if (!CATEGORIES.some((c) => c.value === next.category)) next.category = 'auto';
  if (!ICON_PRESETS.some((i) => i.value === next.icon)) next.icon = 'auto';

  fs.writeFileSync(settingsPath(instanceDir), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/* ------------------------------------------------------------------ 内存 */

function systemMemory() {
  const totalMb = Math.round(os.totalmem() / 1048576);
  const freeMb = Math.round(os.freemem() / 1048576);
  return {
    totalMb,
    freeMb,
    usedMb: totalMb - freeMb,
    suggestMb: Math.min(8192, Math.max(2048, Math.floor(totalMb / 2))),
  };
}

/**
 * 解析实例最终会用多少内存
 *   跟随全局 → 用全局配置
 *   自动配置 → 按系统内存自动算
 *   自定义   → 用用户填的值
 */
function resolveMemory(settings, globalConfig, sysMem) {
  const s = { ...DEFAULTS, ...(settings || {}) };
  const g = globalConfig || {};
  const sys = sysMem || systemMemory();
  /* ★ 第 124 轮（用户要求）：删除「自动配置」档位。
     只有两档：
       custom → 用户填的值
       global → 跟随全局配置
     旧的 memoryMode === 'auto' 数据在 writeSettings 里会被规范化成 global。 */
  let mb;
  let source;
  if (s.memoryMode === 'custom' && Number(s.memoryMb) > 0) {
    mb = Number(s.memoryMb);
    source = 'custom';
  } else {
    mb = Number(g.maxMemoryMb || 4096);
    source = 'global';
  }
  return { memoryMb: mb, memorySource: source, system: sys };
}

/* ------------------------------------------------------------------ 参数 */

function splitArgs(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|([^\s,，]+)/g;
  let m;
  while ((m = re.exec(s)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function parseEnvVars(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

function resolveLaunchOptions(ctx = {}) {
  const s = { ...DEFAULTS, ...(ctx.settings || {}) };
  const g = ctx.globalConfig || {};
  const sysMem = systemMemory();
  const mem = resolveMemory(s, g, sysMem);

  let javaPath = g.javaPath || '';
  if (s.javaMode === 'manual' && s.javaPath) javaPath = s.javaPath;

  return {
    memoryMb: mem.memoryMb,
    memorySource: mem.memorySource,
    system: sysMem,
    javaPath,
    javaMode: s.javaMode,
    /* 版本隔离选项已按用户要求删除；实例目录本身就是游戏目录 */
    isolation: true,
    windowTitle: s.windowTitle || '',
    customInfo: s.customInfo || '',
    autoJoinServer: String(s.autoJoinServer || '').trim(),
    serverName: String(s.serverName || '').trim(),
    loginMode: s.loginMode,
    authServer: String(s.authServer || '').trim(),
    extraJvmArgs: splitArgs(s.jvmHead),
    extraGameArgs: splitArgs(s.gameTail),
    preCommand: String(s.preCommand || '').trim(),
    ignoreJavaWarn: s.ignoreJavaWarn === true,
    skipFileCheck: s.skipFileCheck === true,
    noJavaw: s.noJavaw === true,
    envVars: {},
  };
}

/* ------------------------------------------------------------------ 资源 */

const RESOURCE_KINDS = [
  { key: 'saves', label: '存档', dir: 'saves', icon: '▤' },
  { key: 'screenshots', label: '截图', dir: 'screenshots', icon: '▣' },
  { key: 'mods', label: 'Mod', dir: 'mods', icon: '◈' },
  { key: 'resourcepacks', label: '资源包', dir: 'resourcepacks', icon: '◫' },
  { key: 'shaderpacks', label: '光影包', dir: 'shaderpacks', icon: '◐' },
];

function listInstanceResources(instanceDir) {
  return RESOURCE_KINDS.map((k) => {
    const full = path.join(instanceDir, k.dir);
    let count = 0;
    try {
      count = fs.readdirSync(full, { withFileTypes: true })
        .filter((e) => !e.name.startsWith('.')).length;
    } catch { count = 0; }
    return { ...k, path: full, count, exists: fs.existsSync(full) };
  });
}

module.exports = {
  SETTINGS_FILE,
  DEFAULTS,
  CATEGORIES,
  ICON_PRESETS,
  RESOURCE_KINDS,
  settingsPath,
  readSettings,
  writeSettings,
  systemMemory,
  resolveMemory,
  resolveLaunchOptions,
  splitArgs,
  parseEnvVars,
  listInstanceResources,
};
