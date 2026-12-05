/**
 * WMC 启动器 · 版本实例服务（主进程，真实文件与进程）
 * ===========================================================================
 * 提供三件事：
 *   1) listInstances   扫描 versions/ 下的所有版本实例（含整合包安装出来的）
 *   2) renameInstance  重命名实例：目录 / jar / 版本 JSON 的 id / 安装标记 同步改
 *   3) launchInstance  真正拉起游戏进程：校验文件完整性 → 拼 java 命令行 → spawn
 *
 * 设计原则：**不编造状态**。
 *   · 实例列表只反映磁盘上真实存在的东西；
 *   · 启动时缺什么就报什么（missing 列表），不会假装启动成功。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const authlib = require('./wmc-authlib.js');
const runningRegistry = require('./wmc-running-registry.js');

/* ============================================================================
   工具
   ========================================================================== */

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function dirSizeBytes(dir, limit = 4000) {
  let total = 0;
  let seen = 0;
  const walk = (current) => {
    if (seen > limit) return;
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      seen += 1;
      if (seen > limit) return;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        try { total += fs.statSync(full).size; } catch { /* 忽略 */ }
      }
    }
  };
  walk(dir);
  return total;
}

/** 实例名合法性：非空、不含路径分隔符与 Windows 非法字符、不与已有重名 */
function validateInstanceName(name, { versionsDir, currentName = '' } = {}) {
  const value = String(name || '').trim();
  if (!value) return { ok: false, reason: '名字不能为空' };
  if (value.length > 64) return { ok: false, reason: '名字太长（最多 64 个字符）' };
  if (/[\\/:*?"<>|]/.test(value)) return { ok: false, reason: '不能包含 \\ / : * ? " < > | 这些字符' };
  if (value === '.' || value === '..') return { ok: false, reason: '名字不合法' };
  if (value !== currentName && versionsDir) {
    try {
      if (fs.existsSync(path.join(versionsDir, value))) return { ok: false, reason: '已存在同名实例' };
    } catch { /* 目录不可读时跳过这一项检查 */ }
  }
  return { ok: true, value };
}

/* ============================================================================
   1) 实例列表
   ========================================================================== */

/**
 * 扫描 versions 目录，列出真实存在的实例。
 * @param {{versionsDir:string, configVersion?:string}} params
 */
function listInstances(params = {}) {
  const versionsDir = params.versionsDir;
  const configVersion = String(params.configVersion || '');
  if (!versionsDir) throw new Error('缺少 versionsDir');
  if (!fs.existsSync(versionsDir)) {
    return { versionsDir, total: 0, items: [], configVersion, configVersionInstalled: false, note: '还没有任何版本实例' };
  }

  const items = [];
  for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    const dir = path.join(versionsDir, id);

    // 版本 JSON：整合包安装出来的目录可能叫别的名字，所以两种都找
    const candidates = [`${id}.json`, 'version.json'];
    let versionJson = null;
    let versionJsonName = '';
    for (const name of candidates) {
      const found = readJsonSafe(path.join(dir, name));
      if (found) { versionJson = found; versionJsonName = name; break; }
    }
    if (!versionJson) {
      const jsonFile = fs.readdirSync(dir).find((f) => f.endsWith('.json') && f !== 'wmc-install.json' && f !== 'wmc-pack.json');
      if (jsonFile) { versionJson = readJsonSafe(path.join(dir, jsonFile)); versionJsonName = jsonFile; }
    }

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 129 轮根因修复（用户反馈）：「下载还没下载好，实例管理里面就有版本了」
       -----------------------------------------------------------------------
       病情：整合包还在下载/安装中，实例列表里就已经出现一条，
             点启动报「找不到版本 JSON」。

       根因：listInstances 只扫描目录，**不判断安装是否完成**。
             安装流程第一步就建了目录，于是立刻出现在列表里。

       修法：
         ① 安装开始时写 .wmc-installing 标记
         ② 安装结束（无论成功失败）删掉标记
         ③ 列表里带 .wmc-installing 的直接跳过 —— 用户看不到半成品
         ④ 万一进程崩溃留下标记，超过 30 分钟视为残留，自动清理
       ═══════════════════════════════════════════════════════════════════════ */
    const installingMarker = path.join(dir, '.wmc-installing');
    if (fs.existsSync(installingMarker)) {
      let stale = false;
      try {
        const st = fs.statSync(installingMarker);
        stale = (Date.now() - st.mtimeMs) > 30 * 60 * 1000;
      } catch { stale = true; }

      if (!stale) {
        /* 正在装 —— 不入列表 */
        continue;
      }
      /* 残留标记（超过 30 分钟）→ 清掉，继续正常判断 */
      try { fs.rmSync(installingMarker, { force: true }); } catch { /* 忽略 */ }
    }

    const installPlan = readJsonSafe(path.join(dir, 'wmc-install.json'));
    const packMarker = readJsonSafe(path.join(dir, 'wmc-pack.json'));
    const isoMarker = readJsonSafe(path.join(dir, 'wmc-isolation.json'));
    const isolated = isoMarker ? isoMarker.isolated !== false : (installPlan?.isolated === true);
    const PLAYER_DIR_NAMES = ['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config', 'logs', 'crash-reports', 'screenshots'];
    const playerDirs = isolated
      ? PLAYER_DIR_NAMES.filter((sub) => { try { return fs.existsSync(path.join(dir, sub)); } catch { return false; } })
      : [];

    // 客户端 jar：优先同名，其次目录里任意 .jar（排除 installer）
    let jarPath = path.join(dir, `${id}.jar`);
    if (!fs.existsSync(jarPath)) {
      const jarFile = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.jar'));
      if (jarFile) jarPath = path.join(dir, jarFile);
    }
    const hasJar = fs.existsSync(jarPath);
    const jarBytes = hasJar ? (() => { try { return fs.statSync(jarPath).size; } catch { return 0; } })() : 0;

    const libraries = Array.isArray(versionJson?.libraries) ? versionJson.libraries.length : 0;
    // 兼容早期写坏的安装计划：loader 可能是对象（{kind, version, source}）而不是字符串
    const rawLoader = installPlan?.loader;
    const loader = typeof rawLoader === 'string'
      ? rawLoader
      : String(rawLoader?.kind || rawLoader?.id || packMarker?.packKind || '');
    const loaderVersion = installPlan?.loaderVersion
      || (typeof rawLoader === 'object' ? String(rawLoader?.version || '') : '');

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 101 轮修复：mcVersion 不能用 versionJson.id
       -----------------------------------------------------------------------
       病情（用户反馈：图片上「版本支持」里显示的版本号不对）：
         versionJson.id 是**实例隔离名**（1.21.1-fabric-0.20.1），
         不是真正的 Minecraft 版本（1.21.1）。
         用它去筛资源，会把 1.21.1 的模组全过滤掉。

       正确来源（按优先级）：
         ① installPlan.mcVersion     ← 安装时记录的，最准
         ② versionJson.inheritsFrom  ← 加载器实例都继承自原版版本名
         ③ 从隔离名里提取前导版本号   ← 1.21.1-fabric-0.20.1 → 1.21.1
         ④ versionJson.id            ← 纯原版实例（id 就是版本号）
       ═══════════════════════════════════════════════════════════════════════ */
    const mcVersion = (() => {
      const fromPlan = String(installPlan?.mcVersion || '').trim();
      if (fromPlan) return fromPlan;
      const inherit = String(versionJson?.inheritsFrom || '').trim();
      if (inherit) return inherit;
      /* 从隔离名里抠出版本号：1.21.1-fabric-0.20.1 → 1.21.1 */
      const m = String(id).match(/^(\d+\.\d+(?:\.\d+)?)/);
      if (m) return m[1];
      return String(versionJson?.id || id);
    })();

    /* 查这个实例是否在运行（未登记就是 null） */
    const runningInfo = runningRegistry.isRunning(id);

    items.push({
      id,
      dir,
      displayName: installPlan?.displayName || packMarker?.meta?.name || id,
      mcVersion,
      loader,
      loaderVersion,
      releaseTime: versionJson?.releaseTime || installPlan?.createdAt || '',
      installedAt: installPlan?.createdAt || '',
      versionJson: versionJsonName,
      hasVersionJson: !!versionJson,
      hasJar,
      jarBytes,
      jarName: hasJar ? path.basename(jarPath) : '',
      libraries,
      javaVersion: versionJson?.javaVersion?.majorVersion || null,
      /** 是否已下载完整（客户端本体 + 版本 JSON + 依赖清单）*/
      complete: !!versionJson && hasJar,
      kind: packMarker ? 'pack' : (installPlan ? 'installed' : 'unknown'),
      /** 版本隔离：实例目录自己就是游戏目录（存档/模组/配置都在里面） */
      isolated,
      gameDir: isolated ? dir : '',
      playerDirs,
      packKind: packMarker?.packKind || '',
      sizeBytes: dirSizeBytes(dir),
      isCurrent: id === configVersion,
      /* ★ 第 108 轮：运行状态（pid 探活，游戏 detached 启动也能追踪） */
      running: !!runningInfo,
      runningPid: runningInfo?.pid || 0,
      runningMs: runningInfo?.elapsedMs || 0,
      /** 一键修复需要的信息：还缺什么 */
      missingParts: [
        ...(versionJson ? [] : ['版本 JSON']),
        ...(hasJar ? [] : ['客户端 jar']),
      ],
      canRepair: !versionJson || !hasJar,
    });
  }

  /* ---- 物理级扫描（痛点三）：没有 json **且** 没有 jar 的目录 = 幽灵，直接从列表剔除 ---- */
  const ghostItems = items.filter((item) => !item.hasVersionJson && !item.hasJar);
  const liveItems = items.filter((item) => !(!item.hasVersionJson && !item.hasJar));

  liveItems.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    const at = String(a.installedAt || a.releaseTime || '');
    const bt = String(b.installedAt || b.releaseTime || '');
    if (at !== bt) return bt.localeCompare(at);
    return a.id.localeCompare(b.id);
  });

  return {
    versionsDir,
    total: liveItems.length,
    items: liveItems,
    /** 被剔除的幽灵目录（供界面提示 / 可选清理） */
    ghosts: ghostItems.map((item) => ({ id: item.id, dir: item.dir })),
    ghostCount: ghostItems.length,
    configVersion,
    configVersionInstalled: liveItems.some((item) => item.id === configVersion),
    /** 配置里指向的版本已经不在磁盘上 → 调用方应当清空它 */
    configVersionMissing: !!configVersion && !liveItems.some((item) => item.id === configVersion),
    note: liveItems.length ? '' : '还没有任何版本实例，去「游戏下载」装一个吧',
  };
}

/* ============================================================================
   2) 重命名
   ========================================================================== */

/**
 * 重命名版本实例：目录、jar、版本 JSON 的 id、安装标记里的 isolation 同步更新。
 * @param {{versionsDir:string, from:string, to:string}} params
 */
function renameInstance(params = {}) {
  const { versionsDir, from } = params;
  if (!versionsDir) throw new Error('缺少 versionsDir');
  if (!from) throw new Error('缺少原实例名');

  const check = validateInstanceName(params.to, { versionsDir, currentName: from });
  if (!check.ok) {
    const error = new Error(check.reason);
    error.code = 'INVALID_NAME';
    throw error;
  }
  const to = check.value;

  const fromDir = path.join(versionsDir, from);
  const toDir = path.join(versionsDir, to);
  if (!fs.existsSync(fromDir)) throw new Error(`实例不存在：${from}`);
  if (from === to) return { ok: true, from, to, changed: [], noop: true };

  const changed = [];
  fs.renameSync(fromDir, toDir);
  changed.push({ what: '目录', from: fromDir, to: toDir });

  // 同名 jar 跟着改名
  const oldJar = path.join(toDir, `${from}.jar`);
  if (fs.existsSync(oldJar)) {
    const newJar = path.join(toDir, `${to}.jar`);
    fs.renameSync(oldJar, newJar);
    changed.push({ what: '客户端 jar', from: path.basename(oldJar), to: path.basename(newJar) });
  }

  // 版本 JSON：文件名与内部 id
  const oldJson = path.join(toDir, `${from}.json`);
  const jsonPath = fs.existsSync(oldJson) ? oldJson : null;
  if (jsonPath) {
    const data = readJsonSafe(jsonPath) || {};
    data.id = to;
    const newJson = path.join(toDir, `${to}.json`);
    fs.writeFileSync(newJson, JSON.stringify(data, null, 2), 'utf8');
    if (newJson !== jsonPath) fs.rmSync(jsonPath, { force: true });
    changed.push({ what: '版本 JSON', from: path.basename(jsonPath), to: path.basename(newJson) });
  }

  // 安装标记 / 整合包标记 / 隔离标记
  for (const marker of ['wmc-install.json', 'wmc-pack.json', 'wmc-isolation.json']) {
    const file = path.join(toDir, marker);
    const data = readJsonSafe(file);
    if (!data) continue;
    data.isolation = to;
    if (data.targetDir) data.targetDir = toDir;
    if (marker === 'wmc-install.json' && data.plan) data.plan.isolation = to;
    if (marker === 'wmc-isolation.json') { data.name = to; data.gameDir = toDir; }
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    changed.push({ what: marker, from: from, to: to });
  }

  return { ok: true, from, to, dir: toDir, changed };
}

/* ============================================================================
   3) 启动
   ========================================================================== */

/** 展开版本 JSON 里的参数模板（${...} 占位） */
/**
 * Mojang 参数规则判定（这一版是 bug 修复的关键）
 * ---------------------------------------------------------------------------
 * 旧实现只看 rules[].os，把带有 `features: { is_quick_play_singleplayer: true }`
 * 的规则也当成"通过"，于是把 --quickPlaySingleplayer ${quickPlaySingleplayer} 拼进了
 * 命令行 → 游戏启动后弹「无法快速进入游戏，无法找到具有指定标识符的世界」。
 *
 * 正确语义（与官方 launcher 一致）：
 *   · 规则默认「不允许」，命中 action=allow 才允许，命中 disallow 立即排除；
 *   · features 里声明的特性，只有我们真的启用（默认全不启用）时才匹配。
 */
function osMatches(rule) {
  const os = rule?.os;
  if (!os) return true;
  const name = process.platform === 'win32' ? 'windows' : (process.platform === 'darwin' ? 'osx' : 'linux');
  if (os.name && String(os.name) !== name) return false;
  if (os.arch && String(os.arch) !== process.arch) return false;
  if (os.version) {
    try { if (!new RegExp(os.version).test(os.release())) return false; } catch { return false; }
  }
  return true;
}

function featuresMatch(rule, enabled = {}) {
  const features = rule?.features;
  if (!features) return true;
  return Object.entries(features).every(([key, want]) => Boolean(enabled[key]) === Boolean(want));
}

/** 是否允许这条参数（默认不允许 = 官方语义） */
function ruleAllows(entry, enabled) {
  const rules = entry?.rules;
  if (!rules || !rules.length) return true;
  let allowed = false;
  for (const rule of rules) {
    if (!osMatches(rule) || !featuresMatch(rule, enabled)) continue;
    if (rule.action === 'disallow') return false;
    allowed = rule.action === 'allow';
  }
  return allowed;
}

/**
 * 明确要丢掉的参数
 * ★ 第 105 轮：`--quickPlay*` 不再无条件丢掉。
 *   旧逻辑是为了避免把未展开的 `${quickPlaySingleplayer}` 占位符传给 Java，
 *   但用户要求「存档管理里能直接启动对应版本并进入存档」，
 *   这就必须用 `--quickPlaySingleplayer <世界目录名>`（MC 1.20+ 官方特性）。
 *
 *   新规则：
 *     · 占位符没被替换（值里还有 ${}）→ 丢弃
 *     · 占位符被替换成真实世界名 → 保留
 *   具体判断在 expandArgs 里做（那里才知道展开后的实际值）。
 */
const DROPPED_ARG_PREFIXES = [];
const DROPPED_ARGS = new Set(['--demo']);

/**
 * 展开版本 JSON 的参数模板
 * @param {Array} list arguments.game / arguments.jvm
 * @param {object} vars 占位符变量
 * @param {{features?:object}} opts 我们启用的特性（默认空 = 快速游玩/自定义分辨率等全部不启用）
 */
function expandArgs(list, vars, opts = {}) {
  const enabled = opts.features || {};
  const out = [];
  for (const entry of list || []) {
    if (typeof entry === 'string') {
      pushChecked(out, subst(entry, vars));
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    if (!ruleAllows(entry, enabled)) continue;
    const value = entry.value;
    if (Array.isArray(value)) for (const item of value) pushChecked(out, subst(item, vars));
    else if (typeof value === 'string') pushChecked(out, subst(value, vars));
  }
  return out;
}

/** 过滤：快速游玩 / Demo / 未解析占位符 */
function pushChecked(out, value) {
  if (typeof value !== 'string' || !value) return;
  if (DROPPED_ARGS.has(value)) return;
  if (DROPPED_ARG_PREFIXES.some((prefix) => value.startsWith(prefix))) return;
  if (/\$\{[\w_]+\}/.test(value)) return;      // 还有没替换掉的 ${...} → 绝不传给游戏
  out.push(value);
}

function subst(text, vars) {
  return String(text).replace(/\$\{([\w_]+)\}/g, (all, key) => (key in vars ? String(vars[key]) : all));
}

/** 找出可用 java：按「版本需求大版本」打分搜索（自带 runtime 优先），逐级放宽，最后兜底 */
function findJava(preferred, launcherDir, needMajor) {
  const exists = (p) => { try { return !!p && fs.existsSync(p); } catch { return false; } };
  try {
    const javaService = require('./wmc-java-service.js');
    // ① 配置里指定的（用户明确选择，最高优先）
    if (exists(preferred)) return preferred;
    // ② 按需求搜索（内部含 runtime / 环境变量 / 注册表 / 常见目录 + 打分）
    const resolved = javaService.resolveJava({
      launcherDir: launcherDir || process.cwd(),
      needMajor: Number(needMajor) || 0,
    });
    if (resolved.java?.path) return resolved.java.path;

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 131 轮根因修复（用户实测）：
         「整合包要求 Java 25，启动器却拿 Java 21 去跑，Fabric 直接崩：
          模组 'Fabric API' 需要 java 25 及以上版本，但已安装的版本 21 不对」

       根因：这里原来有个「放宽大版本限制」的降级分支 ——
         找不到满足 needMajor 的 Java 时，直接拿任意一个能用的（比如 21）去启动。
         结果游戏能启动，但 Fabric 立刻报「Java 版本不对」一大串红的。

       修法：需求版本明确时**绝不降级**。
         找不到就返回空字符串，让调用方拦截并提示用户下载/指定 Java
         （错误信息里带上需要的版本号，用户才知道该装什么）。
       ═══════════════════════════════════════════════════════════════════════ */
    if (Number(needMajor) >= 9) {
      /* 明确要求某个大版本 → 找不到就不降级 */
      return '';
    }

    /* 只有「没声明需求」时，才退而求其次拿任意可用的 Java */
    const relaxed = javaService.resolveJava({ launcherDir: launcherDir || process.cwd() });
    if (relaxed.java?.path) return relaxed.java.path;
  } catch (error) {
    console.warn('[WMC] Java 搜索异常，回退旧逻辑：', error?.message || error);
  }
  // ④ 兜底
  const javaHome = process.env.JAVA_HOME;
  if (javaHome) {
    const candidate = path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (exists(candidate)) return candidate;
  }
  try {
    const onPath = require('./wmc-java-service.js').javaOnPath();
    if (exists(onPath)) return onPath;
  } catch { /* 忽略 */ }
  return '';   // 明确返回空：调用方据此拦截启动，绝不拿裸命令名去 spawn
}

/**
 * 启动前清理 Fabric 的 remap 缓存残片（.fabric/remappedJars 下的 .tmp）。
 * Fabric 上次崩在写一半时会留下 .tmp，再启动会报 "…tmp can't be written"，所以先清掉。
 * 全程 try/catch，个别文件被占用也不影响启动。
 */
function cleanFabricRemapTmp(gameDir) {
  const result = { dir: '', removed: 0, errors: [] };
  try {
    const root = path.join(gameDir, '.fabric', 'remappedJars');
    result.dir = root;
    if (!fs.existsSync(root)) return result;
    const walk = (dir, depth = 0) => {
      if (depth > 5) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) {
        result.errors.push(String(error?.message || error));
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        try {
          if (entry.isDirectory()) { walk(full, depth + 1); continue; }
          if (/\.tmp$/i.test(entry.name)) { fs.rmSync(full, { force: true }); result.removed += 1; }
        } catch (error) {
          result.errors.push(String(error?.message || error));
        }
      }
    };
    walk(root);
  } catch (error) {
    result.errors.push(String(error?.message || error));
  }
  return result;
}

/**
 * Fabric 运行目录准备（优雅方案，绝不 rm -rf 缓存）
 * ---------------------------------------------------------------------------
 * 三步「外科手术」，对应三个真实的冲突源：
 *   ① **残留 Java 进程锁死文件** → 启动前只杀「属于本实例」的残留 java，
 *      绝不误伤其它 Java 程序（见 wmc-fabric-guard.killStaleJava）
 *   ② **杀软/系统权限锁死单个 .tmp** → 先改名 .bak，再退化为单独删那一个文件；
 *      两个都失败就跳过并记录，**绝不连累正常缓存 jar**
 *   ③ **tmpdir 与上次冲突** → 每次启动用全新子目录 `<.fabric>/tmp/<runId>`，
 *      旧的 run 目录按数量滚动清理（只清 tmp 下，remappedJars 永远不动）
 *
 * 对比旧实现：以前只是遍历删 .tmp，遇到被锁定的文件会静默失败；
 * 现在有改名兜底、进程清理与独立 tmpdir，且**从不删除 remappedJars**。
 */
async function prepareFabricRuntimeDir(params = {}) {
  const { gameDir, isolation = 'default', instanceId = '' } = params;
  const safeName = String(isolation || 'default').replace(/[\/:*?"<>|]/g, '_');
  const guard = require('./wmc-fabric-guard.js');
  const fsp = fs.promises;

  const result = {
    ok: false, mode: 'physical', root: '', cacheDir: '', tmpDir: '', remapClasspathFile: '',
    remappedDir: '', writable: false, errors: [], fallback: false,
    cleaned: 0, renamed: 0, skipped: 0, killedProcesses: [], runId: '', preservedCache: 0,
  };

  /* 全异步：不再有任何 fs.xxxSync / execFileSync，主线程永不被阻塞 */
  const prepareUnder = async (baseDir, label) => {
    const fabricDir = path.join(baseDir, '.fabric');
    const tmpBase = path.join(fabricDir, 'tmp');
    const remappedDir = path.join(fabricDir, 'remappedJars');
    await fsp.mkdir(remappedDir, { recursive: true });        // 缓存目录：只创建，绝不清理

    /* ① 残留进程：只杀属于本实例的（异步 powershell） */
    const killed = await guard.killStaleJava({
      instanceDir: baseDir,
      instanceId: instanceId || isolation,
    });

    /* ② 只清临时垃圾（.tmp / 探针），被锁的先改名再删 */
    const cleaned = await guard.cleanScratchFiles({ roots: [tmpBase, remappedDir] });

    /* ③ 本次启动用全新的 tmp 子目录
       用户第 50 轮要求：java.io.tmpdir 指到 **系统 Temp**（<TEMP>/wmc-<实例>/<runId>） */
    const runTmpInfo = await guard.prepareRunTmpDir({ fabricDir, keepRuns: 2 });
    /* 第 54 轮：系统 Temp 被 AccessDenied 拒，全部改到启动器目录内 */
    const projectCache = guard.ensureProjectCacheSync({
      launcherRoot: params.launcherDir || process.cwd(),
      instanceId: instanceId || isolation,
      runId: runTmpInfo.runId,
    });
    const sysTmp = { dir: projectCache.tmpDir, writable: projectCache.writable };

    let preserved = 0;
    try { preserved = (await fsp.readdir(remappedDir)).length; } catch { /* 忽略 */ }

    return {
      mode: 'physical', root: baseDir, cacheDir: fabricDir, label,
      tmpDir: runTmpInfo.runTmp,
      tmpBase,
      remappedDir,
      remapClasspathFile: path.join(fabricDir, 'remapClasspath.txt'),
      writable: true,
      runId: runTmpInfo.runId,
      systemTmpDir: sysTmp.dir,
      systemTmpWritable: sysTmp.writable,
      cleaned: cleaned.removed + cleaned.renamed,
      renamed: cleaned.renamed,
      skipped: cleaned.skipped,
      killedProcesses: killed.killed,
      removedRuns: runTmpInfo.removedRuns,
      preservedCache: preserved,
      cleanReport: cleaned,
    };
  };

  try {
    Object.assign(result, await prepareUnder(gameDir, '实例目录'), { ok: true, fallback: false });
    return result;
  } catch (error) {
    result.errors.push(`实例目录不可写：${error?.message || error}`);
  }

  try {
    const fallbackRoot = path.join(require('node:os').tmpdir(), 'wmc-fabric', safeName);
    await fsp.mkdir(fallbackRoot, { recursive: true });
    Object.assign(result, await prepareUnder(fallbackRoot, '系统临时目录（降级）'), { ok: true, fallback: true });
    return result;
  } catch (error) {
    result.errors.push(`降级目录也不可写：${error?.message || error}`);
    return result;
  }
}


/** 启动后清理重映射临时文件（不阻塞启动，定时器 unref） */
function scheduleRemapCleanup(cacheDir, delayMs = 30000) {
  if (!cacheDir) return null;
  const timer = setTimeout(() => {
    try {
      let removed = 0;
      const walk = (dir, depth = 0) => {
        if (depth > 5) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          try {
            if (entry.isDirectory()) { walk(full, depth + 1); continue; }
            if (/\.tmp$/i.test(entry.name)) { fs.rmSync(full, { force: true }); removed += 1; }
          } catch { /* 占用中就算了 */ }
        }
      };
      walk(cacheDir);
      if (removed) console.log(`[WMC] 启动后清理 Fabric 重映射临时文件 ${removed} 个（${cacheDir}）`);
    } catch { /* 忽略 */ }
  }, delayMs);
  timer.unref?.();
  return timer;
}

/**
 * 启动一个版本实例。
 * @param {{versionsDir:string, id:string, gameDir:string, javaPath?:string, memoryMb?:number, account?:object}} params
 * @returns {Promise<{started:boolean, pid?:number, reason?:string, missing?:string[], command?:string}>}
 */
async function launchInstance(params = {}) {
  const guard = require('./wmc-fabric-guard.js');
  const fsp = fs.promises;
  const { versionsDir, id, gameDir } = params;
  if (!versionsDir) throw new Error('缺少 versionsDir');
  if (!id) throw new Error('缺少版本名（id）');

  const dir = path.join(versionsDir, id);
  if (!await guard.pathExists(dir)) return { started: false, reason: `版本不存在：${id}`, missing: [dir] };

  /* ---- 版本隔离：实例目录就是该版本的游戏目录 ----
     wmc-isolation.json 存在 → 以标记为准；没有标记则看调用方传的 isolation。
     隔离后：saves / mods / config / options.txt / servers.dat / logs / crash-reports
     以及 Fabric/Forge 缓存全部落在实例目录内，公共 .minecraft 零污染。 */
  const isoMarker = readJsonSafe(path.join(dir, 'wmc-isolation.json'));
  /* ★ 第 193 轮（用户实测：从存档管理直接启动，游戏报「无法找到具有指定标识符的世界」）
     -----------------------------------------------------------------------
     原来标记优先：wmc-isolation.json 写 isolated:false 时，就算调用方传
     isolation:true 也会被忽略 → --gameDir 指到公共目录，而存档在
     versions/<实例>/saves/ 下 → MC 找不到世界。

     「从某个存档启动」这个场景下，世界的位置是**确定的**：
     它就在 versions/<实例>/saves/<目录名>。所以这条路径允许强制隔离，
     优先级高于标记文件。普通启动仍然以标记为准，行为不变。 */
  const isolated = params.forceIsolation === true
    ? true
    : (isoMarker ? isoMarker.isolated !== false : params.isolation === true);
  const instanceGameDir = isolated ? dir : gameDir;
  const PLAYER_DIRS = ['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config', 'logs', 'crash-reports', 'screenshots'];
  if (isolated) {
    for (const sub of PLAYER_DIRS) {
      await fsp.mkdir(path.join(dir, sub), { recursive: true }).catch(() => {});
    }
    // 没有标记就补一个，之后卸载/启动都按隔离处理
    if (!isoMarker) {
      try {
        await fsp.writeFile(path.join(dir, 'wmc-isolation.json'), JSON.stringify({
          isolated: true, name: id, gameDir: dir, createdAt: new Date().toISOString(),
        }, null, 2), 'utf8');
      } catch { /* 忽略 */ }
    }
  }

  /* ═══════════════════════════════════════════════════════════════════════
     第 62 轮：版本继承链（照抄 LPCL installer.mjs:440 loadVersionChain）
     -----------------------------------------------------------------------
     Forge / NeoForge 的 JSON 只有 2 个 game 参数 + 1 个 jvm 参数，
     真正的游戏参数全在它 inheritsFrom 指向的父版本里：
       1.21.1-forge-52.1.20.json  inheritsFrom: "1.21.1"
       1.21.1.json  → game 28 项 / jvm 11 项 / libraries 97 个

     只读子 JSON 就会得到残缺参数 → 启动必崩。
     所以这里在**启动时**沿 inheritsFrom 往上合并（LPCL 的做法），
     而不是依赖安装时写死的一份 JSON。
     ═══════════════════════════════════════════════════════════════════════ */
  const versionChain = require('./wmc-version-chain.js');
  const chainResult = versionChain.loadVersionChain(versionsDir, id);

  /* ═══════════════════════════════════════════════════════════════════════
     Step 0.5-c（第 65 轮）：版本链残缺拦截
     -----------------------------------------------------------------------
     为什么必须加这一层：
       loadVersionChain 在「父版本 JSON 找不到 / 继承循环 / JSON 损坏」时
       会把原因塞进 errors，但**仍然返回 ok:true + 残缺 detail**（只解析了
       已找到的那几层）。如果只看 !ok || !detail，守卫挡不住，
       启动器会拿残缺参数（Forge 只有 2 个 game 参数）去启动 → 静默崩。

       errors 数组的 3 个生成点全部是致命错误（wmc-version-chain.js:67/74/79），
       没有 warning 混入，所以 errors.length > 0 即可安全拦截。

     用独立错误码 VERSION_CHAIN_BROKEN（不复用 VERSION_JSON_MISSING）：
       循环 / 父 JSON 找不到 / 解析失败 三种都覆盖，语义更准，
       前端可针对性给「版本链不完整，请重新安装该实例」的文案。
     ═══════════════════════════════════════════════════════════════════════ */
  if (!chainResult.ok || !chainResult.detail || chainResult.errors.length > 0) {
    const detailText = chainResult.errors.length
      ? chainResult.errors.join('；')
      : '版本链解析失败（未知原因）';
    console.warn(`[WMC] 版本链校验失败：${detailText}`);
    return {
      started: false,
      code: 'VERSION_CHAIN_BROKEN',
      reason: `版本链不完整：${detailText}`,
      hint: '该实例的版本继承关系不完整（父版本 JSON 缺失或损坏），'
        + '继续启动只会得到残缺参数。请到「版本管理」里卸载它，然后重新下载安装。',
      chain: chainResult.chain,
      missing: [`${id}.json`],
      logPath: '',
    };
  }

  const versionJson = chainResult.detail;
  /* 库去重（父子里有 60+ 同名库，全拼会 duplicate class） */
  versionJson.libraries = versionChain.dedupeLibraries(versionJson.libraries);
  if (chainResult.chain.length > 1) {
    console.log(`[WMC] 版本继承链：${chainResult.chain.join(' → ')}（合并后 ${(versionJson.libraries || []).length} 个库）`);
  }
  /* ═══════════════════════════════════════════════════════════════════════
     第 61 轮：加载器完整性兜底检测（用户明确要求，方案 2）
     -----------------------------------------------------------------------
     问题：早期装的 Forge/NeoForge/OptiFine 实例，JSON 里 mainClass 是原版
           net.minecraft.client.main.Main，且 libraries 里**没有任何加载器 jar**。
           启动时就会静默拉起原版 —— 这是欺骗玩家。

     规则：实例名含 forge / neoforge / optifine / fabric / quilt，
           但 JSON 里找不到对应的加载器 jar 或主类不是加载器主类
           → **拒绝启动**，明确返回错误让前端弹窗。

     宁可报错，也绝不静默当原版启动。
     ═══════════════════════════════════════════════════════════════════════ */
  const loaderExpectations = [
    { key: 'fabric', name: /fabric/i, jar: /fabric-loader/i, main: /net\.fabricmc\.loader\.impl\.launch\.knot\.KnotClient/i, label: 'Fabric' },
    { key: 'quilt', name: /quilt/i, jar: /quilt-loader/i, main: /org\.quiltmc\.loader\.impl\.launch\.knot\.KnotClient/i, label: 'Quilt' },
    { key: 'neoforge', name: /neoforge/i, jar: /neoforge/i, main: /cpw\.mods|net\.neoforged/i, label: 'NeoForge' },
    { key: 'forge', name: /forge/i, jar: /forge/i, main: /cpw\.mods|net\.minecraftforge|forge/i, label: 'Forge' },
    { key: 'optifine', name: /optifine/i, jar: /optifine/i, main: /optifine/i, label: 'OptiFine' },
  ];
  const libsOf = versionJson.libraries || [];
  const declaredLoader = versionJson.wmcLoader?.kind || '';
  for (const exp of loaderExpectations) {
    /* 只在「实例名声明了该加载器」时才检查（原版实例名不含这些词，不受影响） */
    if (!exp.name.test(id)) continue;
    /* neoforge 的名字里也含 "forge"，跳过重复检查 */
    if (exp.key === 'forge' && /neoforge/i.test(id)) continue;

    const hasJar = libsOf.some((l) => exp.jar.test(String(l?.name || '')));
    const mainOk = exp.main.test(String(versionJson.mainClass || ''));

    if (!hasJar || !mainOk) {
      const missingLoader = [];
      if (!hasJar) missingLoader.push(`${exp.label} 加载器 jar`);
      if (!mainOk) missingLoader.push(`加载器主类（当前是 ${versionJson.mainClass || '未知'}）`);
      return {
        started: false,
        code: 'LOADER_INCOMPLETE',
        reason: `加载器未安装完整，请卸载后重新下载（缺少：${missingLoader.join('、')}）`,
        hint: `这个实例名叫「${id}」，但版本 JSON 里没有 ${exp.label} 的加载器文件。`
          + '继续启动只会出来原版，所以这里直接拒绝。'
          + `请到「版本管理」里卸载它，然后重新下载安装 ${exp.label} 版本。`,
        loader: {
          expected: exp.label,
          hasJar,
          mainClass: versionJson.mainClass || '',
          declared: declaredLoader,
        },
        logPath: '',
        missing: missingLoader,
      };
    }
  }



  /* ═══════════════════════════════════════════════════════════════════════
     第 92 轮照抄 LPCL installer.mjs:558：classpath 首位必须是**原版 jar**
     -----------------------------------------------------------------------
     LPCL:
       const classpath = [path.join(dataDir,'versions',baseVersionId,
                                    `${baseVersionId}.jar`)];
     其中 baseVersionId 是继承链最底层（原版），不是加载器实例名。

     为什么要这样：NeoForge 的 BootstrapLauncher 靠 classpath 首位定位游戏 jar，
     而 `-DignoreList=${version_name}.jar` 会把**实例自己**的 jar 排除。
     所以首位必须是原版 1.21.1.jar，不能是 neoforge-21.1.248.jar。
     ═══════════════════════════════════════════════════════════════════════ */
  let jarPath = path.join(dir, `${id}.jar`);
  if (!await guard.pathExists(jarPath)) {
    const names = await fsp.readdir(dir).catch(() => []);
    const jarFile = names.find((f) => f.toLowerCase().endsWith('.jar'));
    if (jarFile) jarPath = path.join(dir, jarFile);
  }
  let hasJar = await guard.pathExists(jarPath);

  /* ═══════════════════════════════════════════════════════════════════════
     若实例是「加载器实例」，原版 jar 取继承链**最底层**的（LPCL 的 baseVersionId）
     -----------------------------------------------------------------------
     ⚠ 不能用 versionJson.inheritsFrom —— loadVersionChain 合并后该字段是 undefined。
     必须用 chainResult.chain 的最后一个元素（最底层 = 原版）。
     ═══════════════════════════════════════════════════════════════════════ */
  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 93 轮（实测推翻旧结论）：模块化加载器**绝不能**把原版 jar 放进 classpath
     -----------------------------------------------------------------------
     旧代码（第 92 轮）以为「classpath 首位必须是原版 jar」，于是把
     versions/1.21.1/1.21.1.jar 塞进去。实测这是 12 种失败方案的共同根因之一。

     实测证据（2026-11-20，Java 21.0.8，NeoForge 21.1.248）：
       · classpath 含原版 jar →
           java.lang.module.ResolutionException:
             Module minecraft contains package net.minecraft.server,
             module _1._21._1 exports package net.minecraft.server to minecraft
         `_1._21._1` 就是 1.21.1.jar 自动推导出的自动模块名。
         原版 jar 和 installer 产出的 client.jar（模块名 minecraft）
         含有同一批 package，两个都作为自动模块进 module path → JPMS 直接拒绝解析。
       · classpath **不含**原版 jar → 直接进主菜单，无 LoadingOverlay、无 NoClassDefFoundError。

     为什么之前「补库 + 双 jar」能往前走一步：
       那些改动只是把崩溃从「缺类」推进到「模块冲突」，从来不是正解。

     正确的游戏来源：installer 用 jarsplitter + AutoRenamingTool + binarypatcher
     在本地生成的 <loader>-<ver>-client.jar（模块名 minecraft），
     通过 -DlibraryDirectory 让 NeoForge 的 production client provider 找到它。
     classpath 只负责给 BootstrapLauncher 的 legacy classpath 提供库。
     ═══════════════════════════════════════════════════════════════════════ */
  const mainClassText = String(versionJson.mainClass || '');
  /* BootstrapLauncher = 走 JPMS 模块化的新式加载器（NeoForge 全系、Forge 1.17+）。
     老式 Forge（LaunchWrapper / ModLauncher 非 bootstrap）不受这条影响。 */
  const isModularBootstrap = /cpw\.mods\.bootstraplauncher\.BootstrapLauncher/i.test(mainClassText);

  /* 库根目录提前定义：下面找补丁 client.jar 要用，
     不能在依赖库循环那里才定义（否则这里拿到 undefined） */
  const librariesRoot = path.join(gameDir, 'libraries');

  /* 找 installer 生成的「补丁客户端 jar」——它才是模块化的真正游戏本体 */
  const findPatchedClientJar = async () => {
    const chainIds = Array.isArray(chainResult?.chain) ? chainResult.chain : [];
    const baseId = chainIds.length ? String(chainIds[chainIds.length - 1]) : '';
    const candidates = [];

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 97 轮修复：实例名带 mc 前缀，正则却只认裸名
       -----------------------------------------------------------------------
       实测踩到的坑：
         实例 id = "1.21.1-neoforge-21.1.267"
         旧正则 /^neoforge-(.+)$/ 要求**开头**就是 neoforge → 匹配失败 → nfVer=''
         → 一个候选路径都没生成 → 启动时报「找不到 installer 生成的 -client.jar」，
           但那个文件其实好好地躺在
           libraries/net/neoforged/neoforge/21.1.267/neoforge-21.1.267-client.jar

       修法：从实例名里**提取**加载器版本（允许前面带 mc 前缀），
       并额外用「扫 libraries 目录」兜底，不依赖名字推导。
       ═══════════════════════════════════════════════════════════════════════ */

    /* NeoForge 版本号：允许 "neoforge-21.1.267" 或 "1.21.1-neoforge-21.1.267" */
    const nfMatch = String(id).match(/neoforge-(\d[0-9A-Za-z.\-+]*)$/i);
    const nfVer = nfMatch ? nfMatch[1] : '';
    if (nfVer) {
      candidates.push(path.join(librariesRoot, 'net', 'neoforged', 'neoforge', nfVer, `neoforge-${nfVer}-client.jar`));
    }

    /* Forge 版本号：允许 "forge-52.1.20" 或 "1.21.1-forge-52.1.20" */
    const fgMatch = String(id).match(/forge-(\d[0-9A-Za-z.\-+]*)$/i);
    const fgVer = fgMatch ? fgMatch[1] : '';
    if (fgVer) {
      const short = fgVer.includes('-') ? fgVer.split('-').slice(1).join('-') : fgVer;
      for (const v of [fgVer, short]) {
        candidates.push(path.join(librariesRoot, 'net', 'minecraftforge', 'forge', v, `forge-${v}-client.jar`));
        if (baseId) {
          candidates.push(path.join(librariesRoot, 'net', 'minecraftforge', 'forge', `${baseId}-${v}`, `forge-${baseId}-${v}-client.jar`));
        }
      }
    }

    /* ── 兜底：直接扫 libraries 里的 *-client.jar ──
       名字推导会因命名规则变化而失效（上面的 bug 就是），
       所以再加一层「按文件找」：只认 net/neoforged/neoforge 和
       net/minecraftforge/forge 两个目录下的 *-client.jar，
       且要求版本号能在实例名里找到。 */
    const scanFor = async (groupPath) => {
      const root = path.join(librariesRoot, ...groupPath);
      let entries = [];
      try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const verDir = entry.name;
        /* 版本目录名要能在实例 id 里找到（避免拿错版本） */
        if (!String(id).includes(verDir)) continue;
        const dir = path.join(root, verDir);
        let files = [];
        try { files = await fsp.readdir(dir); } catch { continue; }
        for (const f of files) {
          if (!/-client\.jar$/i.test(f)) continue;
          candidates.push(path.join(dir, f));
        }
      }
    };
    await scanFor(['net', 'neoforged', 'neoforge']);
    await scanFor(['net', 'minecraftforge', 'forge']);

    for (const candidate of candidates) {
      if (await guard.pathExists(candidate)) return candidate;
    }
    return '';
  };

  let baseJarPath = '';
  let patchedClientJar = '';
  try {
    const chainIds = Array.isArray(chainResult?.chain) ? chainResult.chain : [];
    const baseId = chainIds.length ? String(chainIds[chainIds.length - 1]) : '';
    if (isModularBootstrap) {
      patchedClientJar = await findPatchedClientJar();
      if (patchedClientJar) {
        hasJar = true;
        console.log(`[WMC] 模块化加载器：游戏本体 = ${path.relative(librariesRoot, patchedClientJar)}`);
        console.log('[WMC] 模块化加载器：原版 jar 不进 classpath（否则 JPMS 报 package 冲突）');
      } else {
        /* ═══════════════════════════════════════════════════════════
           Forge 1.21 的 installer **不产出 -client.jar**（实测只有
           shim.jar + universal.jar），它复用原版 jar 作为游戏本体。
           所以这里不能一律报错，要按加载器区分：
             · NeoForge → 必须有 -client.jar，没有就是装坏了
             · Forge    → 没有是正常的，退回原版 jar 进 classpath
           ═══════════════════════════════════════════════════════════ */
        if (/neoforge/i.test(id)) {
          console.warn('[WMC] NeoForge：找不到 installer 生成的 -client.jar，安装不完整');
        } else if (baseId && baseId !== id) {
          /* Forge：用原版 jar 当游戏本体 */
          const parentJar = path.join(versionsDir, baseId, `${baseId}.jar`);
          if (await guard.pathExists(parentJar)) {
            baseJarPath = parentJar;
            hasJar = true;
            console.log(`[WMC] Forge（无 -client.jar）：游戏本体 = 原版 ${baseId}.jar`);
          }
        }
      }
    } else if (baseId && baseId !== id) {
      const parentJar = path.join(versionsDir, baseId, `${baseId}.jar`);
      if (await guard.pathExists(parentJar)) {
        baseJarPath = parentJar;
        hasJar = true;
        console.log(`[WMC] 非模块化加载器：classpath 追加原版 ${baseId}.jar`);
      }
    }
  } catch { /* ignore */ }

  // 依赖库：逐个检查磁盘上是否存在（Mojang 的路径规则）
  const missingLibraries = [];
  const classpath = [];
  for (const lib of versionJson.libraries || []) {
    const artifact = lib?.downloads?.artifact;
    const rel = artifact?.path || (lib.name ? mavenToPath(lib.name) : '');
    if (!rel) continue;
    const full = path.join(librariesRoot, rel);
    if (await guard.pathExists(full)) {
      classpath.push(full);
    } else if (isInstallerProducedArtifact(lib)) {
      /* ═══════════════════════════════════════════════════════════════════
         ★ 第 97 轮：跳过 installer 的「产物占位」条目，不要报缺库
         -------------------------------------------------------------------
         实测 Forge 1.21.1-52.1.20 的 JSON 里有这么一条：
           {
             "name": "net.minecraftforge:forge:1.21.1-52.1.20:client",
             "downloads": { "artifact": {
                "path": "net/minecraftforge/forge/1.21.1-52.1.20/forge-1.21.1-52.1.20-client.jar",
                "url": "",                          ← 空字符串！
                "sha1": "28f7acaa...",
                "size": 28056385
             }}
           }

         注意 url 是**空字符串**：它不可下载，是 installer 的处理器声明
         「我会产出这个文件」用的占位。而 Forge 1.21 实际并不产出 -client.jar
         （它复用原版 jar），所以这个文件永远不存在。

         旧代码把它当普通库检查 → 报「缺少依赖库 36 个」→ 拒绝启动。
         用户看到的就是「Forge 下载写成功、启动写失败」。

         判据：**url 为空字符串的库条目 = installer 产物，不下也不校验**。
         （url 为 undefined 的旧格式条目仍按 maven 规则推导，不在此列）
         ═══════════════════════════════════════════════════════════════════ */
      continue;
    } else {
      missingLibraries.push(rel);
    }
  }
  // 新版本 JSON 的 libraries 里可能没有 downloads（旧格式），这里按 maven 路径再兜一次
  if (!classpath.length && (versionJson.libraries || []).length) {
    for (const lib of versionJson.libraries) {
      const rel = mavenToPath(lib.name);
      if (!rel) continue;
      const full = path.join(librariesRoot, rel);
      if (await guard.pathExists(full)) classpath.push(full);
      else if (!missingLibraries.includes(rel)) missingLibraries.push(rel);
    }
  }

  // 资源索引
  const assetsRoot = path.join(gameDir, 'assets');
  const assetIndex = versionJson.assetIndex?.id || versionJson.assets || '';
  const assetsOk = !assetIndex || await guard.pathExists(path.join(assetsRoot, 'indexes', `${assetIndex}.json`));
  const assetsObjects = await guard.pathExists(path.join(assetsRoot, 'objects'));

  // 缺什么就如实报什么（这是启动前最有用的一条信息）
  const missing = [];
  if (!hasJar) missing.push('客户端本体（client.jar）');
  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 97 轮修正：只有 **NeoForge** 依赖 installer 现场生成的 -client.jar
     -----------------------------------------------------------------------
     实测（2026-11-21）两种加载器的 installer 产物完全不同：

       NeoForge 21.1.267：
         libraries/net/neoforged/neoforge/21.1.267/
           neoforge-21.1.267-client.jar      ← 反混淆后的完整游戏本体（5.7MB）
           neoforge-21.1.267-universal.jar

       Forge 1.21.1-52.1.20：
         libraries/net/minecraftforge/forge/1.21.1-52.1.20/
           forge-1.21.1-52.1.20-shim.jar     ← 只是个启动壳（15KB）
           forge-1.21.1-52.1.20-universal.jar
         **没有** -client.jar —— Forge 1.21 走的是另一套注入方式，
         它直接复用原版 jar，不需要预先打补丁的客户端。

     所以「找不到 -client.jar 就拒绝启动」这条守卫**只能对 NeoForge 生效**。
     对 Forge 误判的后果就是用户看到的「Forge 下载写成功、启动写失败」。
     ═══════════════════════════════════════════════════════════════════════ */
  const needsPatchedClient = isModularBootstrap && /neoforge/i.test(id);
  if (needsPatchedClient && !patchedClientJar) {
    return {
      started: false,
      code: 'MODULAR_CLIENT_JAR_MISSING',
      reason: 'NeoForge 没有生成补丁客户端（installer 的处理器没跑完）',
      hint: 'NeoForge 的客户端由 installer 在本地反混淆生成，'
        + '不是从网上下载的现成文件。最常见原因是安装时访问 maven.neoforged.net 超时、'
        + '中途失败但留下了半份 JSON。请到「版本管理」卸载该实例后重新安装；'
        + '如果反复失败，请检查网络能否访问 maven.neoforged.net。',
      missing: ['installer 生成的 -client.jar（处理器未完成）'],
      detail: {
        mainClass: mainClassText,
        expectedGlob: 'libraries/net/neoforged/neoforge/<ver>/neoforge-<ver>-client.jar',
        missingLibraries: missingLibraries.slice(0, 20),
      },
      logPath: '',
    };
  }
  if (missingLibraries.length) missing.push(`依赖库 ${missingLibraries.length} 个（如 ${missingLibraries.slice(0, 3).join(', ')}）`);
  if (!assetsOk) missing.push(`资源索引 ${assetIndex || 'assets'}`);
  if (!assetsObjects) missing.push('资源素材（assets/objects）');
  if (versionJson.javaVersion?.majorVersion) {
    // 只提示，不阻断（用户可能用更高版本 Java）
    // Java 25 之类的需求由界面展示
  }
  if (missing.length) {
    return {
      started: false,
      reason: '这个版本还没下载完整，缺少：' + missing.join('；'),
      missing,
      detail: { hasJar, missingLibraries: missingLibraries.slice(0, 20), assetsOk, assetsObjects },
    };
  }

  // 拼命令行
  /* ④ 启动前环境体检（优雅清理，绝不删缓存目录）
     · 先杀「属于本实例」的残留 java 进程（上一个崩溃的实例会锁住 .tmp / .jar）
     · 再只清临时垃圾（.tmp / .tmp.bak），被锁的先改名再删，绝不连累正常缓存
     · remappedJars 等正常缓存**完整保留** —— 这是 PCL2 的做法，启动才不会变慢 */
  /* ---- 启动前硬防御（第 50 轮：全异步，无 icacls / attrib） ----
     ① 杀掉占用文件的残留 java（异步 powershell）
     ② 强行删除 .fabric / .cache 里所有 .tmp（删不掉就重命名绕过句柄）
     ③ 写探测：不可写就明确报给界面，绝不让 Java 崩在深处 */
  /* ★ 第 57 轮（用户明确要求）：**强行清理所有 java.exe / javaw.exe**。
     上次崩溃的 Java 可能还活着并持有 remappedJars 里文件的句柄，
     新进程写同一个文件就报 can't be written。用户手测目录可写，
     证明问题就在进程锁文件，不在权限。 */
  const staleProbe = await guard.killStaleJava({ instanceDir: dir, instanceId: id });
  if (staleProbe.killed.length) {
    console.log(`[WMC] 清理本实例残留 Java ${staleProbe.killed.length} 个：${staleProbe.killed.join(', ')}`);
  }
  /* ★ 第 106 轮（用户反馈「启动 A 再启动 B，A 就被关了」）：
     旧代码这里调用 guard.killAllJava() 把**机器上所有 java.exe** 强杀，
     导致已开着的其它实例被一并干掉。
     那个顾虑（残留 Java 占 remappedJars 句柄）只对**同一个实例**成立，
     上面 killStaleJava({instanceDir}) 已按实例路径精确处理，不需要全局强杀。 */

  const fabricRoot = path.join(instanceGameDir, '.fabric');
  const cacheRoot = path.join(instanceGameDir, '.wmc-cache');
  const hardClean = await guard.forceRemoveTmp({ roots: [fabricRoot, cacheRoot, dir] });
  if (hardClean.removed) console.log(`[WMC] ${hardClean.message}`);
  if (hardClean.failed.length) {
    // 删不掉就跳过 —— 不再试图用 icacls 提权（外部命令会卡主线程）
    console.warn(`[WMC] ${hardClean.failed.length} 个 .tmp 仍被占用，已跳过：${hardClean.failed.slice(0, 3).map((f) => path.basename(f.file)).join(', ')}`);
  }

  // 目录写探测：不可写就明确报给界面（而不是让 Java 崩在深处）
  const dirProbe = await guard.probeWritable(instanceGameDir);
  if (!dirProbe.ok) {
    const antivirus = await guard.looksLikeAntivirus(instanceGameDir, dirProbe.error);
    return {
      started: false,
      code: 'DIR_NOT_WRITABLE',
      reason: `实例目录不可写：${dirProbe.error}`,
      hint: antivirus.hint || '请把启动器与游戏目录加入杀毒软件白名单后重试。',
      dirWriteProbe: dirProbe,
      logPath: '',
      missing: [],
    };
  }

  const scratchCleanup = await guard.cleanScratchFiles({
    roots: [
      path.join(instanceGameDir, '.fabric', 'tmp'),
      path.join(instanceGameDir, '.fabric', 'remappedJars'),
      dir,
    ],
  });
  if (scratchCleanup.removed || scratchCleanup.renamed || scratchCleanup.skipped) {
    console.log(`[WMC] 临时文件清理：删除 ${scratchCleanup.removed} · 改名 ${scratchCleanup.renamed} · 跳过 ${scratchCleanup.skipped}`);
  }
  const remapCleanup = { removed: scratchCleanup.removed, renamed: scratchCleanup.renamed, skipped: scratchCleanup.skipped, dir: path.join(instanceGameDir, '.fabric') };

  const needJavaMajor = Number(versionJson.javaVersion?.majorVersion) || 0;

  // 先确认 Java 可用：找不到就**不 spawn**（Windows 会弹出「无法访问指定设备」原生错误框，非常吓人）
  const java = findJava(params.javaPath, params.launcherDir, versionJson.javaVersion?.majorVersion);
  if (!java) {
    return {
      started: false,
      code: 'NO_JAVA',
      /* ★ 第 131 轮：错误信息带上需要的版本号，用户才知道该装什么 */
      reason: needJavaMajor
        ? `这个版本需要 Java ${needJavaMajor} 或更高，本机没找到`
        : '未检测到 Java 环境',
      missing: [needJavaMajor
        ? `Java ${needJavaMajor}+ 运行环境`
        : 'Java 运行环境（可以自动下载到启动器目录）'],
      detail: { needJavaMajor, javaHint: '可从启动器自动下载，不会写入系统目录' },
    };
  }
  /* 账号与会话：离线账号必须用「非空 token + 稳定离线 UUID + userType=msa」，
     否则 Mojang 客户端会把游戏降级成 Demo（没有多人游戏）。 */
  const rawAccount = params.account || {};
  const needInject = authlib.shouldInject(rawAccount);
  let session = {
    name: String(rawAccount.name || '冒险者').trim() || '冒险者',
    uuid: String(rawAccount.uuid || '').trim(),
    accessToken: String(rawAccount.accessToken || '').trim(),
    userType: rawAccount.type === 'msa' ? 'msa' : 'msa',
  };
  if (needInject || !session.accessToken || !session.uuid) {
    const profile = authlib.buildOfflineProfile({ name: session.name });
    session = { ...session, uuid: session.uuid || profile.uuid, accessToken: session.accessToken || profile.accessToken, offline: true, uuidSource: session.uuid ? 'account' : 'offline-v3' };
  }

  /* authlib-injector：离线账号挂 -javaagent 骗过客户端，恢复完整主菜单（含多人游戏） */
  let authlibInfo = null;
  let authlibArgs = [];
  if (params.authlibEnabled !== false && needInject) {
    try {
      authlibInfo = await authlib.ensureAuthlib({
        launcherDir: params.launcherDir,
        force: !!params.authlibForce,
        onProgress: params.onProgress,
      });
      authlibArgs = authlib.authlibJvmArgs({
        jarPath: authlibInfo.jarPath,
        authServer: params.authServer || 'http://localhost',
      });
    } catch (error) {
      authlibInfo = { ok: false, reason: String(error?.message || error) };
      console.warn('[WMC] authlib-injector 准备失败（继续离线启动）：', authlibInfo.reason);
    }
  }
  const memoryMb = Math.max(1024, Number(params.memoryMb) || 4096);
  const nativesDir = path.join(dir, 'natives');
  await fsp.mkdir(nativesDir, { recursive: true });

  /* 解压 natives（原生 DLL）——这是启动能否真正跑起来的关键
     ------------------------------------------------------------------
     现代版本 JSON 的 libraries 里，natives 有两种表示：
       ① downloads.classifiers["natives-windows"]  → 直接给 jar 的 url/path
       ② name 带 classifier（xxx:1.0:natives-windows）
     以前只建了空目录、从没解压，于是 Java 报 "Failed to locate library: lwjgl.dll"。
     这里按平台挑出需要的 native jar，解压其中的 *.dll / *.so / *.dylib 到 natives/。
     · 已存在且体积一致的文件跳过（不重复解压，启动更快）
     · 任何异常都只记录，不阻断启动 */
  const nativesReport = await (async () => {
    const report = { extracted: 0, skipped: 0, jars: 0, errors: [] };
    try {
      const wantOs = process.platform === 'win32' ? 'windows' : (process.platform === 'darwin' ? 'macos' : 'linux');
      /* ═══════════════════════════════════════════════════════════════════
         ★ 第 93 轮修正：架构筛选必须**严格白名单**，不能模糊匹配
         -------------------------------------------------------------------
         旧代码的 `wantArch = x64 ? '64' : '32'` 配 `if (/64|arm64/.test(key)
         && wantArch !== '64') continue`：x64 机器上 wantArch 恒等于 '64'，
         这个条件永远为 false → **arm64 的 natives 也会被解压**。
         而 name 带 classifier 的那条分支（998 行附近）更是只看 os 不看架构。

         实测后果（2026-11-20）：
           java.lang.UnsatisfiedLinkError: ...\natives\lwjgl.dll:
           Can't load ARM 64-bit .dll on a AMD 64-bit platform
         因为 arm64 的 jar 在解压顺序里排在 x64 后面，把正确的 DLL 覆盖掉了。

         现在只认三种精确后缀，其它一律跳过。
         ═══════════════════════════════════════════════════════════════════ */
      const archSuffix = (() => {
        if (process.platform === 'win32') {
          return process.arch === 'arm64' ? 'natives-windows-arm64'
            : (process.arch === 'ia32' ? 'natives-windows-x86' : 'natives-windows');
        }
        if (process.platform === 'darwin') {
          return process.arch === 'arm64' ? 'natives-macos-arm64' : 'natives-macos';
        }
        return process.arch === 'arm64' ? 'natives-linux-arm64' : 'natives-linux';
      })();
      const jarPaths = [];

      for (const lib of versionJson.libraries || []) {
        const classifiers = lib?.downloads?.classifiers || null;
        if (classifiers) {
          for (const [key, artifact] of Object.entries(classifiers)) {
            /* 严格等于本机架构后缀才算数（natives-windows 不能吃掉 natives-windows-arm64） */
            if (key !== archSuffix) continue;
            const full = artifact?.path ? path.join(librariesRoot, artifact.path) : '';
            if (full && await guard.pathExists(full)) jarPaths.push(full);
          }
          continue;
        }
        // 旧格式：name 里带 :natives-xxx
        const name = String(lib?.name || '');
        const nativeClassifier = name.split(':')[3] || '';
        if (nativeClassifier === archSuffix) {
          const rel = mavenToPath(name);
          const full = rel ? path.join(librariesRoot, rel) : '';
          if (full && await guard.pathExists(full)) jarPaths.push(full);
        }
      }

      // 现代版本（1.19+）LWJGL natives 往往直接打进普通 library jar，需要一并扫描
      const extraJars = [];
      for (const lib of versionJson.libraries || []) {
        const name = String(lib?.name || '');
        if (!/lwjgl|jna|jopt|text2speech/i.test(name)) continue;
        const artifact = lib?.downloads?.artifact;
        const full = artifact?.path ? path.join(librariesRoot, artifact.path) : '';
        if (full && await guard.pathExists(full)) extraJars.push(full);
      }
      jarPaths.push(...extraJars);

      /* 关键补充：Minecraft 1.19+ 的版本 JSON 里**没有** natives 条目，
         natives 是通过 classifiers 单独下载成 `xxx-natives-windows.jar` 这类文件的。
         这些 jar 不在 libraries[] 数组里，所以必须直接扫目录把它们找出来。 */
      const wantSuffix = archSuffix;

      /* 关键（真机踩过的坑）：libraries 目录往往会累积多个 lwjgl 版本
         （3.2.1/3.3.1/3.3.3/3.4.3…），如果不加限制地把所有 natives jar 都解出来，
         不同版本的 DLL 会互相覆盖 → LWJGL 报 "version mismatch" / "Could not
         initialize class RenderSystem"。所以只接受**本版本 JSON 里声明的 lwjgl 版本**。 */
      const declaredLwjglVersions = new Set();
      for (const lib of versionJson.libraries || []) {
        const m = String(lib?.name || '').match(/^org\.lwjgl:([\w-]+):([^:]+)/);
        if (m) declaredLwjglVersions.add(`${m[1]}:${m[2]}`);
      }
      const scanNativesJars = async (dir, depth = 0) => {
        if (depth > 8) return;
        let entries;
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) { await scanNativesJars(full, depth + 1); continue; }
          if (!/\.jar$/i.test(entry.name)) continue;
          // 只取与当前平台匹配的 natives jar（避免把 macos/linux 的 DLL 也解出来）
          if (!/natives-/i.test(entry.name)) continue;
          if (!entry.name.includes(wantSuffix)) continue;
          // 只接受本版本声明的 lwjgl 版本（防止多版本 DLL 混用）
          if (declaredLwjglVersions.size) {
            const verMatch = entry.name.match(/^(lwjgl[\w-]*)-(\d[\d.]*)-natives-/i);
            if (verMatch) {
              const artifact = verMatch[1].toLowerCase();
              const version = verMatch[2];
              const declared = [...declaredLwjglVersions].some((key) => {
                const [name, ver] = key.split(':');
                return name.toLowerCase() === artifact && ver === version;
              });
              if (!declared) continue;      // 非本版本 → 跳过
            }
          }
          /* 架构匹配（关键）：
             同一个 lwjgl 版本会同时提供 natives-windows / -windows-x86 / -windows-arm64。
             如果不排除 x86，就会解压出 32 位 DLL，Java 报
               "Can't load IA 32-bit .dll on a AMD 64-bit platform"
             规则：x64 只要「无架构后缀」或显式 x64；arm64 只要 arm64；x86 只要 x86。 */
          const isX86 = /-x86\.jar$/i.test(entry.name);
          const isArm = /arm64/i.test(entry.name);
          const arch = process.arch;
          if (arch === 'x64' && (isX86 || isArm)) continue;
          if (arch === 'arm64' && !isArm) continue;
          if (arch === 'ia32' && !isX86) continue;
          if (!jarPaths.includes(full)) jarPaths.push(full);
        }
      };
      try { await scanNativesJars(librariesRoot); } catch (error) { report.errors.push(`扫描 natives jar 失败：${error?.message || error}`); }

      report.jars = jarPaths.length;
      if (!jarPaths.length) return report;

      /* 解压前先清掉 natives 里的旧 DLL：
         libraries 可能堆积多个 lwjgl 版本，上一次解压的 DLL 若留着，
         会和本次的混在一起 → LWJGL 报版本不匹配。
         只清 .dll/.so/.dylib，不动其它文件。 */
      try {
        for (const name of await fsp.readdir(nativesDir)) {
          if (!/\.(dll|so|dylib)$/i.test(name)) continue;
          await guard.removeQuiet(path.join(nativesDir, name));
        }
      } catch { /* 忽略 */ }

      const { ZipReader } = require('./wmc-zip.js');
      for (const jarPath of jarPaths) {
        let zip;
        try { zip = ZipReader.open(jarPath); } catch (error) { report.errors.push(`${path.basename(jarPath)}: ${error?.message || error}`); continue; }
        for (const entryName of zip.names()) {
          if (!/\.(dll|so|dylib)$/i.test(entryName)) continue;
          const baseName = path.basename(entryName);
          const target = path.join(nativesDir, baseName);
          try {
            try {
              if ((await fsp.stat(target)).size > 0) { report.skipped += 1; continue; }
            } catch { /* 不存在，继续写 */ }
            const buffer = zip.read(entryName);
            await fsp.writeFile(target, buffer);
            report.extracted += 1;
          } catch (error) {
            report.errors.push(`${baseName}: ${error?.message || error}`);
          }
        }
      }
    } catch (error) {
      report.errors.push(String(error?.message || error));
    }
    return report;
  })();
  if (nativesReport.extracted) {
    console.log(`[WMC] 已解压 natives ${nativesReport.extracted} 个（跳过 ${nativesReport.skipped}）`);
  }

  // ④' Fabric/Quilt：在**实例目录内**物理创建 .fabric（不用 junction），
  //     再用 JVM 参数把 tmpdir 与 remapClasspathFile 指进去
  const looksFabricLike = /net\.fabricmc|org\.quiltmc/i.test(JSON.stringify(versionJson.libraries || []));
  const fabricRedirect = looksFabricLike
    ? await prepareFabricRuntimeDir({ gameDir: instanceGameDir, isolation: id })
    : { ok: false, mode: 'none', skipped: true, errors: [] };

  /* **无条件**在启动器根目录下准备 .wmc-tmp（全异步，不再 icacls）。
     之前 tmpdir 没出现在命令行，就是被 `looksFabricLike && fabricRedirect.ok`
     这个条件挡住了 —— 现在不做任何条件判断。 */
  const launcherTmp = await guard.prepareLauncherTmpDir({
    launcherRoot: params.launcherDir || process.cwd(),
    instanceId: id,
    runId: fabricRedirect.runId || '',
    keepRuns: 3,
  });
  if (!launcherTmp.writable) {
    console.warn('[WMC] .wmc-tmp 不可写：' + launcherTmp.error);
  }

  /* 用户实测：**新装的 Fabric/Quilt 必崩，老实例正常**。
     差异在 remappedJars 的初始化 —— 新实例第一次启动时 Fabric 要新建
     client-intermediary.jar.tmp；如果目录里已有半成品，或 remapClasspath.txt
     指向失效路径，就会报 "can't be written"。
     这里在每次启动前：清 .tmp / 首次启动额外清空壳 jar / 生成**全新的**
     remapClasspathFile / remappedJars 重定向到系统 Temp / 真写探测。 */
  const isFirstRun = await (async () => {
    try {
      const marker = path.join(dir, '.wmc-first-run-done');
      await fsp.access(marker);
      return false;                       // 存在 → 不是首次
    } catch {
      try { await fsp.writeFile(path.join(dir, '.wmc-first-run-done'), new Date().toISOString(), 'utf8'); } catch { /* 忽略 */ }
      return true;
    }
  })();
  const cleanRemap = looksFabricLike
    ? await guard.prepareCleanRemapEnv({ instanceDir: instanceGameDir, instanceId: id, versionId: id, isFirstRun })
    : { ok: false, skipped: true, remapClasspathFile: '', writable: false, errors: [] };
  if (!cleanRemap.skipped) {
    if (cleanRemap.removedTmp || cleanRemap.removedBrokenJars) {
      console.log(`[WMC] remap 清理：.tmp ${cleanRemap.removedTmp} 个 · 空壳 jar ${cleanRemap.removedBrokenJars} 个`);
    }
    if (!cleanRemap.writable) {
      console.warn(`[WMC] remappedJars 不可写：${cleanRemap.errors.slice(0, 2).join('；')}`);
    }
  }

  const vars = {
    auth_player_name: session.name,
    version_name: id,
    game_directory: path.resolve(instanceGameDir),
    assets_root: path.resolve(assetsRoot),
    assets_index_name: assetIndex,
    auth_uuid: session.uuid,
    auth_access_token: session.accessToken,
    clientid: '', auth_xuid: '',
    user_type: 'msa',
    version_type: versionJson.type || 'release',
    natives_directory: path.resolve(nativesDir),
    launcher_name: 'WMC',
    launcher_version: '1.0.0',
    // 关键：Java 的 cwd 是实例目录，classpath 必须全部是绝对路径，否则找不到 jar
    /* ═══════════════════════════════════════════════════════════════════════
       第 92 轮：classpath 顺序必须**原版 jar 在第 0 位**（照抄 LPCL installer.mjs:558）
       -----------------------------------------------------------------------
       LPCL：const classpath = [path.join(dataDir,'versions',baseVersionId,'<base>.jar')];
             for (library of libraries) classpath.push(file);
       WMC 原来把原版 jar 放在**最后**，导致 NeoForge 的 BootstrapLauncher
       从 classpath 首位找不到游戏 jar：
         Caused by: java.util.NoSuchElementException: No value present
         at DisplayWindow.updateModuleReads(DisplayWindow.java:603)
       ═══════════════════════════════════════════════════════════════════════ */
    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 93 轮修正（实测推翻第 92 轮）：模块化加载器的 classpath **不含原版 jar**
       -----------------------------------------------------------------------
       旧的「原版 jar + 补丁 jar 都放」被实测证伪，见上方 700 行处的大段证据：
         Module minecraft contains package net.minecraft.server,
         module _1._21_1 exports package net.minecraft.server to minecraft
       原版 1.21.1.jar 作为自动模块和 client.jar 的 package 直接撞车。

       现在的规则：
         · 模块化（BootstrapLauncher）：classpath = libraries + 实例 jar（若存在）
           **绝不**包含 versions/<原版>/<原版>.jar
         · 非模块化（老 Forge / Fabric / Quilt / 原版）：维持原样
       ═══════════════════════════════════════════════════════════════════════ */
    classpath: [
      ...(baseJarPath ? [baseJarPath] : []),
      jarPath,
      ...classpath,
    ].map((p) => path.resolve(p)).join(path.delimiter),
    classpath_separator: path.delimiter,
    library_directory: path.resolve(librariesRoot),
  };

  const jvmArgs = expandArgs(versionJson.arguments?.jvm, vars);

  /* ★ 第 206 轮（用户问「能不能优化启动的游戏」）：
     JVM 性能预设 —— 把 Aikar's flags 这类经过社区验证的 GC 参数加上。
     默认 'balanced'；用户可关。重复的不会重复加（buildJvmArgs 内部判重）。 */
  try {
    const jvmPresets = require('./wmc-jvm-presets.js');
    const preset = String(params.jvmPreset || 'balanced');
    const extraFlags = jvmPresets.buildJvmArgs({
      preset,
      memoryMb: Number(params.memoryMb) || 0,
      existing: jvmArgs,
    });
    if (extraFlags.length) {
      jvmArgs.push(...extraFlags);
      console.log(`[WMC] JVM 性能预设 = ${preset}（+${extraFlags.length} 个参数）`);
    }
  } catch (e) {
    console.warn('[WMC] JVM 预设加载失败：', e && e.message);
  }

  /* ★ 第 106 轮：实例设置里的「追加 JVM 参数」 */
  for (const extra of (Array.isArray(params.extraJvmArgs) ? params.extraJvmArgs : [])) {
    const a = String(extra || '').trim();
    if (a && !jvmArgs.includes(a)) jvmArgs.push(a);
  }

  /* ═══════════════════════════════════════════════════════════════════════
     Step 1（第 65 轮）：删除全部 A 类 -D 参数
     -----------------------------------------------------------------------
     这些是历史上手工 jvmArgs.push 加的「Hack」，LPCL 一条都没有：
       -Djava.library.path / -Djna.tmpdir /
       -Dorg.lwjgl.system.SharedLibraryExtractPath
         → 原版 JSON 的 arguments.jvm 里本来就有（B 类），
           expandArgs 已把 ${natives_directory} 正确展开成
           <实例>/natives 绝对路径（实测与新装实例完全一致）。
           这里重复加只是覆盖，删掉后 B 类接管。
       -Dorg.lwjgl.librarypath
         → B 类没有，但 B 类的 -Djava.library.path 已足够；
           LPCL 也没有这条。删除（列为第一回退候选：
           若出现 "Failed to locate library: lwjgl.dll"，先只回退这一条）。
       -Djava.io.tmpdir / -Dfabric.remapClasspathFile /
        -Dfabric.gameJarPath / -Dfabric.gameJarPath.client
         → 纯 Hack，B 类没有。让 Java 用系统默认 tmpdir，
           Fabric 用自己的默认 remap 路径。
     ═══════════════════════════════════════════════════════════════════════ */

  if (authlibArgs.length) jvmArgs.unshift(...authlibArgs);        // -javaagent:authlib-injector.jar=<authServer>

  /* ★★★ 第 54 轮：彻底放弃 junction / 系统 Temp / icacls ★★★
     用户实测结论：PCL2 能行是因为它是原生 C#、权限干净；Electron 去强写
     C 盘 Temp 连 imageio.tmp 都会被 AccessDenied 拒绝，mklink /J 也不生效。
     所以改成：**全部缓存放启动器自己目录内**，靠 Node 的 mkdirSync 建，
     再用 -Djava.io.tmpdir + 环境变量三件套强行指过去。 */

  /* ① 建缓存目录（同步 + 验证，拿不到就明确报错）
     ★★★ 第 57 轮关键修正 ★★★
     对比成功案例（.verify/fabB 的 1.21.7，30MB jar 成功）与失败案例：
         成功：-Djava.io.tmpdir=<实例>/.fabric/tmp/<runId>   ← 与输出目录同卷同树
         失败：-Djava.io.tmpdir=<启动器>/.wmc-cache/...      ← 跨目录树
     根因：tinyremapper 的 OutputConsumerPath 在 tmpdir 与输出目录不共享
           父路径时，会走 NIO 的跨路径判定，Files.isWritable 返回 false →
           报 "client-intermediary.jar.tmp can't be written"。
     所以：**java.io.tmpdir 必须放实例自己的 .fabric/tmp 下**。 */
  /* ═══════════════════════════════════════════════════════════════════════
     实例专属临时目录（第 88 轮：改为 .wmc-tmp，与 .fabric 平级）
     -----------------------------------------------------------------------
     之前放 <实例>/.fabric/tmp/<runId>，与 remappedJars 同树 → JDK zipfs
     路径规范化时自引用 → "client-intermediary.jar.tmp can't be written"。
     现在放在 <实例>/.wmc-tmp，与 .fabric 平级，彻底隔离。
     ═══════════════════════════════════════════════════════════════════════ */
  const instanceTmpDir = path.join(instanceGameDir, '.wmc-tmp');
  try {
    fs.mkdirSync(instanceTmpDir, { recursive: true });
    const probe = path.join(instanceTmpDir, '.probe');
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    console.log(`[WMC] 实例临时目录 = ${instanceTmpDir} ✓可写`);
  } catch (error) {
    console.warn(`[WMC] 实例 tmp 不可写，回退项目缓存：${error?.message || error}`);
  }
  const cacheEnsure = guard.ensureProjectCacheSync({
    launcherRoot: params.launcherDir || process.cwd(),
    instanceId: id,
  });
  if (!cacheEnsure.ok) {
    /* ★ 第 185 轮：这里以前不管什么错都劝人「移出 C 盘 / 关杀毒」。
       用户实测的 ENOTDIR 根本不是权限问题 —— 是缓存路径被算进了
       resourcespp.asar（一个文件），根本建不了目录。
       现在按错误类型分开说，别再指错方向。 */
    const errText = String(cacheEnsure.error || '');
    const isPathBug = /ENOTDIR|ENOENT|app\.asar|\.asar/i.test(errText);
    return {
      started: false,
      code: isPathBug ? 'CACHE_PATH_INVALID' : 'CACHE_NOT_WRITABLE',
      reason: `无法在启动器目录内创建缓存文件夹：${cacheEnsure.error}`,
      hint: isPathBug
        ? '这不是权限问题，也不是杀毒拦截：启动器把缓存目录算到了 app.asar 里面，'
          + '而 asar 是个文件，不是文件夹。这是启动器自身的 bug，请把这段报错反馈给作者；'
          + '临时绕过办法：把启动器放到 D 盘或 E 盘再试一次。'
        : '请把启动器文件夹移出 C 盘系统目录（Program Files / Windows / 用户目录根部），'
          + '或关闭杀毒软件的实时保护后重试。建议放在 D 盘或 E 盘的普通文件夹里。',
      cacheDir: cacheEnsure.root,
      logPath: '',
      missing: [],
    };
  }
  /* 优先实例内 .fabric/tmp（同卷同树，remap 才写得进去）；不可写才回退项目缓存 */
  const tmpDirForJava = (() => {
    try {
      fs.accessSync(instanceTmpDir, fs.constants.W_OK);
      return instanceTmpDir;
    } catch {
      return cacheEnsure.tmpDir;
    }
  })();
  console.log(`[WMC] java.io.tmpdir = ${tmpDirForJava}`);


  /* ③ Fabric / Quilt 的 remap 缓存：每次启动清空重建 + 写探测
        （不用 junction，remappedJars 就是实例目录里的普通文件夹） */
  let remapReset = { ok: false, dirs: [], error: '未执行' };
  if (looksFabricLike) {
    remapReset = guard.resetRemapDirsSync({ instanceDir: instanceGameDir });
    for (const item of remapReset.dirs) {
      const verb = item.reused ? `复用已有缓存（${((item.sizeBytes || 0) / 1048576).toFixed(0)}MB，不重新 remap）` : '清空重建';
      console.log(`[WMC] remap 缓存 [${item.kind}] ${verb} → ${item.path}`
        + `${item.writable ? ' ✓可写' : ` ✗ ${item.error}`}`);
    }
    if (!remapReset.ok) {
      console.warn(`[WMC] remap 缓存不可写：${remapReset.error}`);
    }

    /* ★ 第 57 轮（用户明确要求）：再遍历一遍，把任何残留 .tmp 全删掉。
       用户手测目录可写 → 报 can't be written 的真凶是残留 .tmp
       （尤其是我上一版误写的 22 字节空 zip 占位文件）。 */
    const purged = guard.purgeAllTmpSync({ instanceDir: instanceGameDir });
    if (purged.scanned) {
      console.log(`[WMC] 强删残留 .tmp：扫描 ${purged.dirs.length} 个目录，找到 ${purged.scanned} 个，删除 ${purged.removed} 个`
        + `${purged.failed.length ? `（${purged.failed.length} 个删不掉）` : ''}`);
    }
  }


  /* ═══════════════════════════════════════════════════════════════════════
     Fabric / Quilt 的 JVM 参数（第 57 轮：加入「跳过 remap」终极开关）
     -----------------------------------------------------------------------
     参数名全部来自 fabric-loader-0.20.1.jar 的真实字节码
     （net/fabricmc/loader/impl/util/SystemProperties.class），不是猜的：
        fabric.remapClasspathFile / fabric.gameJarPath / fabric.skipMcProvider
        fabric.modsFolder / fabric.gameJarPath.client     等 34 个

     ⚠ 关键机制（FabricLoaderImpl 里的原文）：
        "Runtime mod remapping disabled due to no fabric.remapClasspathFile
         being specified"
        → **只要不传 -Dfabric.remapClasspathFile，mod remap 就被禁用**。
     这就是"跳过 remap"的正规做法。**没有** fabric.disableRemap 这个属性。
     ═══════════════════════════════════════════════════════════════════════ */
  if (looksFabricLike) {
    /* 原始 client jar：给 gameJarPath 用，减少 Fabric 对 .fabric 的探测 */
    const originalJar = await (async () => {
      const candidates = [
        path.join(versionsDir, id, `${id}.jar`),
        path.join(dir, `${id}.jar`),
      ];
      for (const candidate of candidates) {
        try { await fsp.access(candidate); return candidate; } catch { /* 忽略 */ }
      }
      return '';
    })();

    /* ═══════════════════════════════════════════════════════════════════════
       Step 1（第 65 轮）：Fabric/Quilt 不再注入任何 -D 参数
       -----------------------------------------------------------------------
       全部删除（A 类 Hack，LPCL 一条都没有）：
         -Dfabric.remapClasspathFile   ← 让 Fabric 用它自己的默认路径
         -Dfabric.gameJarPath          ← 让 Fabric 自己找 client jar
         -Dfabric.gameJarPath.client   ← 同上
         bypass 参数组（skipRemap 那条路）也一并停用

       理由：
         · LPCL 的 jvmArgs 只有 -Xmx / -Xms / -Djava.library.path /
           -Dminecraft.launcher.brand / -Dminecraft.launcher.version
           （installer.mjs:610-620），其余全部来自原版 JSON 继承。
         · -Dfabric.remapClasspathFile 指向 .fabric/ 内的文件，
           与 remappedJars 同树，是 can't be written 的嫌疑源之一。
         · originalJar / skipRemap 相关变量保留但不再用于注入参数
           （remapReset 仍用于启动前清理缓存目录）。
       ═══════════════════════════════════════════════════════════════════════ */
  }
  if (!jvmArgs.length) jvmArgs.push(`-Xmx${memoryMb}M`, '-Djava.library.path=' + path.resolve(nativesDir));
  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 105 轮（用户要求）：参数里带上「直接进某个存档」
     -----------------------------------------------------------------------
     Minecraft 1.20+ 官方支持两个启动参数：
       --quickPlaySingleplayer <世界目录名>   直接进单人存档
       --quickPlayMultiplayer  <服务器地址>   直接进服务器
     存档管理页点「启动并进入」时，把世界目录名传进来即可。

     注意：这两个参数不能靠版本 JSON 里的占位符（那里没有），
     必须我们自己拼在 game 参数末尾。
     ═══════════════════════════════════════════════════════════════════════ */
  const quickWorld = String(params.quickPlayWorld || '').trim();

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 107 轮根因修复：quickPlay 参数「有名字、没值」
     -----------------------------------------------------------------------
     实测（dryRun 抓到的命令行）：
       --quickPlaySingleplayer 存在: true
         世界名 = undefined

     两层根因：
       ① 官方版本 JSON 里这条参数是
            ["--quickPlaySingleplayer", "${quickPlaySingleplayer}"]
          但我们从没往 vars 里放过 quickPlaySingleplayer，
          展开后仍是 ${...} → pushChecked 判定「未解析占位符」丢弃；
       ② 于是只剩参数名，值没了。接着下面的补丁看到参数名已存在就跳过，
          最终变成「有参数、无值」。

     修法：世界名放进 vars 让占位符正常展开；展开后再检查一次，
     确保 --quickPlaySingleplayer 后面一定跟着世界名（成对出现）。
     ═══════════════════════════════════════════════════════════════════════ */
  if (quickWorld) vars.quickPlaySingleplayer = quickWorld;

  const gameArgs = expandArgs(versionJson.arguments?.game, vars, quickWorld
    ? { features: { is_quick_play_singleplayer: true } }
    : {});

  if (quickWorld) {
    const qi = gameArgs.indexOf('--quickPlaySingleplayer');
    if (qi >= 0) {
      const next = gameArgs[qi + 1];
      if (!next || String(next).startsWith('--')) gameArgs.splice(qi + 1, 0, quickWorld);
      else gameArgs[qi + 1] = quickWorld;
    } else {
      gameArgs.push('--quickPlaySingleplayer', quickWorld);
    }
    console.log(`[WMC] 直接进入存档：${quickWorld}`);
  }

  /* ★ 第 106 轮：实例设置里的「自动进入服务器」 */
  const autoServer = String(params.autoJoinServer || '').trim();
  if (autoServer && !quickWorld) {
    gameArgs.push('--server', ...autoServer.split(':').slice(0, 2));
    if (autoServer.includes(':')) {
      const port = autoServer.split(':')[1];
      if (port && !gameArgs.includes('--port')) gameArgs.push('--port', port);
    }
    console.log(`[WMC] 自动进入服务器：${autoServer}`);
  }

  /* ★ 第 106 轮：实例设置里的「追加游戏参数」 */
  for (const extra of (Array.isArray(params.extraGameArgs) ? params.extraGameArgs : [])) {
    const a = String(extra || '').trim();
    if (a) gameArgs.push(a);
  }
  if (!gameArgs.length) {
    // 老版本（1.12 及以前）没有 arguments，用经典模板
    gameArgs.push(
      '--username', vars.auth_player_name,
      '--version', id,
      '--gameDir', path.resolve(instanceGameDir),
      '--assetsDir', path.resolve(assetsRoot),
      '--assetIndex', assetIndex,
      '--uuid', vars.auth_uuid,
      '--accessToken', vars.auth_access_token,
      '--userType', vars.user_type,
      '--versionType', vars.version_type,
    );
  }

  const mainClass = versionJson.mainClass || 'net.minecraft.client.main.Main';

  /* Step 1：不再硬塞 -Djava.io.tmpdir 到第一位（A 类 Hack 已删）。
     jvmArgs 全部来自原版 JSON 继承 + authlib，直接用即可。 */
  const finalJvmArgs = jvmArgs.filter((a) => !String(a).startsWith('-Djava.io.tmpdir='));

  /* ⚠ 关键：versionJson.arguments.jvm 里**已经包含** -cp <classpath> 和主类。
     如果这里再拼一次，命令行就变成
        ... -cp A Main -cp A Main
     java 会直接把后半段当参数、打印用法后退出（实测踩过）。
     所以只有在 jvmArgs 里**没有** -cp 时才自己补。 */
  /* 逐项判断，绝不一刀切：
       -cp 在 jvmArgs 里已有时 → 不再补
       主类在 jvmArgs 里没有（原版 JSON 就是这样，主类在 game 段之前独立给出）
         → 必须在 gameArgs 之前插进去 */
  const hasCp = finalJvmArgs.includes('-cp') || finalJvmArgs.includes('-classpath');
  const hasMainClass = finalJvmArgs.some((a) => String(a) === mainClass || String(a) === subst(mainClass, vars));
  const head = [];
  if (!hasCp) head.push('-cp', vars.classpath);
  if (!hasMainClass) head.push(subst(mainClass, vars));
  const args = [...finalJvmArgs, ...head, ...gameArgs];

  // dry-run：只把「真正会执行的命令」回给调用方（自检/排查用，不 spawn 进程）
  if (params.dryRun) {
    return {
      started: false,
      dryRun: true,
      java,
      command: `${java} ${args.join(' ')}`,
      args,
      mainClass,
      libraries: classpath.length,
      nativesDir,
      assetsIndex: assetIndex,
      fabricRedirect,
      authlib: authlibInfo,
      session,
      isolation: { isolated, gameDir: instanceGameDir, dir, playerDirs: PLAYER_DIRS },
      reason: '（dry-run）未真正启动进程',
    };
  }

  /* ------------------------------------------------------------------
     启动 + 真实监听（关键修复）
     ------------------------------------------------------------------
     旧实现用 stdio:'ignore' + unref()：Java 崩溃时启动器完全看不到，
     于是"假启动"——前端弹"游戏已启动"，任务管理器里却没有进程。

     现在：
       ① stdout/stderr 全部落盘到 <实例>/launch.log（同时留 64KB 在内存）
       ② 监听 error / exit 事件
       ③ 启动后 15 秒内退出 = 闪退 → started:false + 真实报错日志
       ④ 存活超过 15 秒才算真正启动成功（之后 unref，启动器退出不影响游戏）
     ------------------------------------------------------------------ */
  const logPath = path.join(dir, 'launch.log');
  let logStream = null;
  try {
    logStream = fs.createWriteStream(logPath, { flags: 'w' });
    logStream.write([
      `# WMC 启动日志 ${new Date().toISOString()}`,
      `# 实例    : ${id}`,
      `# Java    : ${java}`,
      `# 主类    : ${mainClass}`,
      `# 依赖库  : ${classpath.length} 个`,
      `# 游戏目录: ${instanceGameDir}`,
      `# 命令    : ${java} ${args.join(' ')}`,
      '',
    ].join('\n'));
  } catch (error) {
    console.warn('[WMC] 无法创建 launch.log：', error?.message || error);
    logStream = null;
  }

  /* 关键：日志流必须**在 spawn 前就确保能被关闭**。
     旧实现里「存活 15 秒判定成功」的路径从不 end()，于是 Node 一直持有
     launch.log 的句柄（它就在实例目录里）—— 下次启动时 Fabric 要写同一个目录就会卡。
     这里统一成一个 closeLog()，所有分支都调用。 */
  let logClosed = false;
  const closeLog = (tailText = '') => {
    if (logClosed || !logStream) return;
    logClosed = true;
    try {
      if (tailText) logStream.write(tailText);
      logStream.end();          // 异步 end，但要确保调用
    } catch { /* 忽略 */ }
  };

  const CHUNK_LIMIT = 64 * 1024;
  const collected = { stdout: '', stderr: '' };
  const appendLog = (which, chunk) => {
    const text = chunk.toString('utf8');
    collected[which] = (collected[which] + text).slice(-CHUNK_LIMIT);
    if (logStream) { try { logStream.write(text); } catch { /* 忽略 */ } }
  };

  /* spawn 之前：确保 Node **自身**没有打开实例目录里的任何文件句柄。
     （下载/解压阶段的流都应已关闭；这里再做一次显式确认，避免自锁） */
  try {
    if (logStream) { logStream.write('[spawn 前：Node 侧句柄已就绪]' + String.fromCharCode(10)); }
  } catch { /* 忽略 */ }

  /* ═══════════════════════════════════════════════════════════════════════
     第 60 轮：javaw.exe 直启（启动链路里**没有** cmd.exe，**没有** .bat）
     -----------------------------------------------------------------------
     参考 LPCL（E:\LPCL\resources\app\server\installer.mjs:638）：
       spawn(java, args, { cwd, detached: true, stdio: [...] })
     它连 windowsHide 都不设，靠的就是 javaw + detached + unref。

     WMC 更进一步（同时解决 cmd 8191 字符上限）：
       · 全部参数写进 wmc_args.txt
       · spawn(javaw.exe, ['@' + 参数文件], { cwd, detached, windowsHide, stdio:'ignore' })
       · javaw.exe 是无控制台子系统程序，物理上不可能弹黑框
     ═══════════════════════════════════════════════════════════════════════ */
  const launcher = require('./wmc-javaw-launch.js');
  const argsPath = path.join(dir, 'wmc_args.txt');
  const debugLaunch = Boolean(params.debugLaunch) || process.env.WMC_DEBUG_LAUNCH === '1';
  const launchRun = await launcher.launchJava({
    argFile: argsPath,
    workDir: dir,
    javaPath: java,
    args,
    tmpDir: tmpDirForJava,
    logPath,
    debugLaunch,
    /* Step 2：把渲染进程的 webContents 传下去，用于实时 java-log IPC */
    webContents: params.webContents || global.__wmcWebContents || null,
  });

  if (!launchRun.ok) {
    closeLog(`[启动失败] ${launchRun.error}` + String.fromCharCode(10));
    /* 秒退时明确区分两种原因，绝不含糊 */
    const denied = /AccessDeniedException|Can't create cache file|can't be written|拒绝访问/i
      .test(`${launchRun.logTail || ''}${launchRun.error || ''}`);
    return {
      started: false,
      code: launchRun.earlyExit ? 'EARLY_EXIT' : 'LAUNCH_FAILED',
      reason: launchRun.error,
      hint: denied
        ? '写入被系统拒绝（AccessDenied）。请把启动器目录、游戏目录和 javaw.exe 加入杀毒软件白名单。'
        : (launchRun.logTail
          ? '请查看实例目录下的 wmc_java.log 了解详细原因。'
          : '请查看实例目录下的 wmc_java.log。'),
      argFile: launchRun.argFile,
      javaLogPath: launchRun.logPath,
      realErrorLog: launchRun.realErrorLog || '',
      exitCode: launchRun.exitCode,
      /* 弹窗要显示**真实 Java 输出**，不是 Node 的日志 */
      logTail: launchRun.realErrorTail || launchRun.logTail || '',
      javaStack: launchRun.javaStack || '',
      debug: Boolean(launchRun.debug),
      logPath,
      missing: [],
    };
  }

  /* ═══════════════════════════════════════════════════════════════════════
     技术债 1 修复（第 87 轮）：launchJava 成功后**直接 return**
     -----------------------------------------------------------------------
     修复的真 bug（A 阶段实测暴露）：
       Step 2 让 launchJava 自己判定成败（phase = early-zero / running / early-exit），
       但 launchInstance 下游还保留着 Step 1 之前的「20 秒轮询 findGameProcess 判存活」逻辑。
       launchJava 成功后 if(!launchRun.ok) 不成立，代码**继续往下走**进入轮询：

       · quick 实例（5 秒内 exit 0，这是**正确**行为）
         → 20 秒轮询结束时进程早已退出 → alive=false
         → 误报 code='SILENT_EARLY_EXIT'
         → 前端 20.9 秒后弹出「启动失败」崩溃框 + 假的「写入被系统拦截」提示
         → 真实用户场景：玩家关了游戏，启动器 20 秒后弹崩溃窗（极为丢人）
       · longrun 实例恰好还活着 → 误打误撞通过，掩盖了这个 bug
       · crash 实例走 !ok 分支提前 return，也绕过了这个坑

     正确的分层：
       launchJava 已经完整负责「拉起 + 判秒退 + 抓异常栈」，
       它的结论（ok / phase / exitCode / javaStack / logTail）就是最终结论。
       下游只负责组装返回值，**绝不能再自己判一次存活**。
     ═══════════════════════════════════════════════════════════════════════ */
  console.log(`[WMC] 已用 javaw.exe 拉起（@argfile）：${launchRun.argFile}`);
  console.log(`[WMC] 启动判定：phase=${launchRun.phase} ok=${launchRun.ok}` + (launchRun.exitCode !== null && launchRun.exitCode !== undefined ? ` exitCode=${launchRun.exitCode}` : ''));
  if (logStream) {
    logStream.write(`[静默启动] 参数文件：${launchRun.argFile}` + String.fromCharCode(10));
    logStream.write(`[静默启动] javaw：${launchRun.javawPath}` + String.fromCharCode(10));
    logStream.write(`[静默启动] phase=${launchRun.phase} exitCode=${launchRun.exitCode}` + String.fromCharCode(10));
  }

  /* launchJava 的结论即最终结论，直接组装返回。
     SILENT_EARLY_EXIT 已彻底移除 —— 退出码 0 的正常退出绝不报错。 */
  /* ★ 第 108 轮：启动成功后登记「正在运行」，实例列表据此显示「运行中」。
     为什么用 pid 而不是 child：游戏是 detached + unref 启动的，
     启动器退出后游戏还要继续跑，我们不一定持有 child。pid 探活最可靠。 */
  if (launchRun.pid) {
    if (launchRun.ok === true) runningRegistry.track(id, launchRun.pid, { mainClass });
    else runningRegistry.untrack(id);
  }

  return {
    started: launchRun.ok === true,
    code: launchRun.ok ? '' : (launchRun.earlyExit ? 'EARLY_EXIT' : 'LAUNCH_FAILED'),
    reason: launchRun.error || '',
    hint: launchRun.earlyExit
      ? '请查看实例目录下的 launch_real_error.log。如果日志里出现 AccessDenied 或写入失败，'
        + '说明系统策略仍在拦截写入。'
      : '',
    phase: launchRun.phase || '',
    argFile: launchRun.argFile,
    javawPath: launchRun.javawPath,
    pid: launchRun.pid || null,
    silent: true,
    livedMs: launchRun.livedMs || 0,
    exitCode: launchRun.exitCode,
    logPath,
    javaLogPath: launchRun.logPath,
    realErrorLog: launchRun.realErrorLog || '',
    javaStack: launchRun.javaStack || '',
    /* 弹窗只展示真实 Java 输出（realErrorTail 已过滤 WMC 的 # 注释行） */
    logTail: launchRun.realErrorTail || launchRun.logTail || '',
    stdout: '',
    stderr: '',
    missing: [],
    command: `${launchRun.javawPath} ${args.join(' ')}`,
    natives: nativesReport,
    authlib: authlibInfo,
    session,
    isolation: { isolated, gameDir: instanceGameDir, dir, playerDirs: PLAYER_DIRS },
    launcherTmp: { dir: launcherTmp.dir, writable: launcherTmp.writable, error: launcherTmp.error },
    cleanRemap: { writable: cleanRemap.writable, remapClasspathFile: cleanRemap.remapClasspathFile },
    remapCleanup,
  };
}


/**
 * 判断这条 library 是不是「installer 的产物占位」——即不该下载、也不该报缺。
 * ---------------------------------------------------------------------------
 * 判据：downloads.artifact.url === '' （空字符串）。
 *
 * 实测样本（Forge 1.21.1-52.1.20 的 JSON）：
 *   { "name": "net.minecraftforge:forge:1.21.1-52.1.20:client",
 *     "downloads": { "artifact": { "path": ".../forge-1.21.1-52.1.20-client.jar",
 *                                  "url": "",  ← 空字符串
 *                                  "sha1": "...", "size": 28056385 } } }
 *
 * 这类条目的共同点：installer 声明「处理器会产出它」，但 url 为空 = 不可下载。
 * 有的加载器（NeoForge）真会产出，有的（Forge 1.21）不会产出而是复用原版 jar。
 * 两种情况都不该拿去和「缺库」混为一谈。
 */
function isInstallerProducedArtifact(lib) {
  const art = lib?.downloads?.artifact;
  if (!art) return false;
  return Object.prototype.hasOwnProperty.call(art, 'url') && String(art.url) === '';
}

/** net.fabricmc:fabric-loader:0.16.5 → net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar */
function mavenToPath(name) {
  const parts = String(name || '').split(':');
  if (parts.length < 3) return '';
  const [group, artifact, version, classifier] = parts;
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.jar`;
  return `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`;
}

/* ============================================================================
   4) 卸载（真实删除）
   ========================================================================== */

/**
 * 删除一个版本实例：先做安全检查，再真删目录。
 * @param {{versionsDir:string, id:string, expectedRoot?:string}} params
 */
function removeInstance(params = {}) {
  const { versionsDir, id } = params;
  if (!versionsDir) throw new Error('缺少 versionsDir');
  if (!id) throw new Error('缺少实例名');

  const target = path.normalize(path.join(versionsDir, id));
  const root = path.normalize(versionsDir);
  // 安全底线：只允许删 versions 目录的直接子目录，绝不越界
  if (!target.startsWith(root + path.sep) || path.dirname(target) !== root) {
    const error = new Error('拒绝删除：目标不在 versions 目录内');
    error.code = 'UNSAFE_PATH';
    throw error;
  }
  if (!fs.existsSync(target)) throw new Error(`实例不存在：${id}`);

  const isoMarker = readJsonSafe(path.join(target, 'wmc-isolation.json'));
  const installPlan = readJsonSafe(path.join(target, 'wmc-install.json'));
  const isolated = isoMarker ? isoMarker.isolated !== false : (installPlan?.isolated === true);
  const PLAYER_DIR_NAMES = ['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config', 'logs', 'crash-reports', 'screenshots'];
  const KEEP_ALWAYS = new Set(['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config']);

  let freedBytes = 0;
  let keptDirs = [];
  let mode = 'isolated-wipe';

  if (isolated) {
    // 隔离版本：整个文件夹暴力删除（连同存档、模组、配置、缓存）——斩草除根
    freedBytes = dirSizeBytes(target);
    fs.rmSync(target, { recursive: true, force: true });
    if (fs.existsSync(target)) throw new Error(`删除失败（文件可能被占用）：${id}`);
  } else {
    // 非隔离版本：**只删核心文件**，绝不碰公共/玩家目录
    mode = 'core-only';
    const entries = (() => { try { return fs.readdirSync(target, { withFileTypes: true }); } catch { return []; } })();
    for (const entry of entries) {
      const full = path.join(target, entry.name);
      if (entry.isDirectory()) {
        if (KEEP_ALWAYS.has(entry.name)) { keptDirs.push(entry.name); continue; }
        // natives / .wmc-cache / 其它加载器残留目录都可以删
        try { freedBytes += dirSizeBytes(full); fs.rmSync(full, { recursive: true, force: true }); } catch { /* 忽略 */ }
        continue;
      }
      // 核心文件：jar / json / 标记 / 文本配置
      try {
        freedBytes += Math.max(0, (() => { try { return fs.statSync(full).size; } catch { return 0; } })());
        fs.rmSync(full, { force: true });
      } catch { /* 忽略 */ }
    }
    // 核心删完如果整个目录空了就一并移除
    try {
      if (!fs.readdirSync(target).length) fs.rmdirSync(target);
    } catch { /* 忽略 */ }
  }

  return { ok: true, id, dir: target, freedBytes, isolated, mode, keptDirs };
}

module.exports = {
  listInstances,
  renameInstance,
  removeInstance,
  launchInstance,
  cleanFabricRemapTmp,
  prepareFabricRuntimeDir,
  scheduleRemapCleanup,
  validateInstanceName,
  mavenToPath,
  expandArgs,
  findJava,
};