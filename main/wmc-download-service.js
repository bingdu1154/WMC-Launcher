'use strict';
/**
 * WMC 下载内核（重建头部，第 88 轮）
 * ---------------------------------------------------------------------------
 * 本文件此前因一次错误的整块替换丢失了头部约 229 行
 * （require / 常量 / fetchFirstJson / artifactOf / runPool / mapLimit /
 *  downloadLibraries / downloadAssets），仅剩 installLoader 之后的部分。
 * 这里按调用方实际契约重建，签名与返回结构与原实现保持一致：
 *
 *   契约（由 wmc-install-service.js:317-341 与 installLoader:145-165 使用）
 *   · downloadLibraries({ libraries, librariesRoot, concurrency, preferMirror, onProgress })
 *       → { total, downloaded, skipped, failures: string[], failedItems: [] }
 *   · downloadAssets({ assetIndex, assetsRoot, maxObjects, onProgress })
 *       → { index, total, downloaded, skipped, failures: string[], failedItems: [] }
 *   · artifactOf(lib) → { name, path, url, sha1, size } | null
 *   · fetchFirstJson(urls) → { json, url }
 *   · runPool / mapLimit → 并发控制
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');   // Forge/NeoForge 无头安装器
/* ★ 第 97 轮：installer 必须用异步 spawn ——
   spawnSync 会阻塞 Electron 主进程，installer 跑十几分钟时窗口直接「未响应」。 */
const http = require('./wmc-http.js');
const loaders = require('./wmc-loader-service.js');   // 统一的加载器版本清单

/* ============================================================================
   ① 基础工具：并发控制
   ========================================================================== */

/**
 * 把 items 按 limit 个一组并发执行 worker。
 * worker(item, index) 可以是 async 函数。
 * items 中任一项抛错不会中断其他项，错误收集到 errors。
 */
async function runPool(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  const n = Math.max(1, Number(limit) || 4);
  const results = [];
  const errors = [];
  let cursor = 0;

  async function lane() {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= list.length) return;
      try {
        results[index] = await worker(list[index], index);
      } catch (error) {
        errors.push({ index, item: list[index], error: String(error?.message || error) });
        results[index] = null;
      }
    }
  }

  const lanes = Array.from({ length: Math.min(n, list.length || 1) }, () => lane());
  await Promise.all(lanes);
  return { results, errors };
}

/** 同 runPool，但直接返回处理后的数组（丢弃失败项） */
async function mapLimit(items, limit, worker) {
  const { results } = await runPool(items, limit, worker);
  return results.filter((v) => v !== null && v !== undefined);
}

/* ============================================================================
   ② Maven 坐标 → 下载信息
   ========================================================================== */

/**
 * 把版本 JSON 里的 library 转成可下载的 artifact。
 *
 * 输入示例：
 *   { name: 'net.fabricmc:fabric-loader:0.16.9',
 *     downloads: { artifact: { path, url, sha1, size } } }
 *   { name: 'org.lwjgl:lwjgl:3.3.3:natives-windows',
 *     natives: { windows: 'natives-windows' } }   ← 旧格式，无 downloads
 *
 * 返回：{ name, path, url, sha1, size } 或 null（无法推导时不下载）
 */
function artifactOf(lib) {
  if (!lib || !lib.name) return null;
  const name = String(lib.name);

  const art = lib.downloads?.artifact;

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 98 轮：url 为**空字符串** = installer 的产物占位，不下载
     -----------------------------------------------------------------------
     实测 Forge 1.21.1-52.1.20 的 JSON：
       { "name": "net.minecraftforge:forge:1.21.1-52.1.20:client",
         "downloads": { "artifact": {
            "path": "net/minecraftforge/forge/1.21.1-52.1.20/forge-...-client.jar",
            "url": "",            ← 空字符串
            "sha1": "28f7acaa...", "size": 28056385 } } }

     旧逻辑 `art.url || art.path` 里的空字符串是 falsy，但 art.path 有值 →
     仍然走进 ① 分支 → url 回退成 mavenUrlOf(...) → 去 BMCLAPI / USTC /
     libraries.minecraft.net 挨个撞 404（日志里那三行 404 就是它）。
     最后计入 failures，让整个加载器安装「看起来失败」。

     正确语义：**url 存在但为空字符串 = 不可下载**，直接跳过（返回 null）。
     注意区分 `url: undefined`（旧格式，按 maven 规则推导，要下载）。
     ═══════════════════════════════════════════════════════════════════════ */
  if (art && Object.prototype.hasOwnProperty.call(art, 'url') && String(art.url) === '') {
    return null;
  }

  /* ① 新格式：downloads.artifact 全都有 */
  if (art && (art.url || art.path)) {
    return {
      name,
      path: art.path || mavenPathOf(name),
      url: art.url || mavenUrlOf(name, lib.url),
      sha1: art.sha1 || '',
      size: art.size || 0,
    };
  }

  /* ② 带 classifier 且指向 natives 的，跳过（natives 由启动器自己解压，
        不需要下载单独的 jar —— 它们已经在原版 libraries 里） */
  const parts = name.split(':');
  if (parts.length >= 4) {
    /* group:artifact:version:classifier */
    const classifier = parts[3].toLowerCase();
    if (classifier.includes('natives') || (lib.natives && Object.values(lib.natives).includes(parts[3]))) {
      return {
        name,
        path: mavenPathOf(name),
        url: mavenUrlOf(name, lib.url),
        sha1: '',
        size: 0,
        isNative: true,
      };
    }
  }

  /* ③ 旧格式：没有 downloads，按 maven 规则推导
        ★ 必须把 lib.url 当仓库基地址传进去 —— Quilt/maven.quiltmc.org 这类
        非 Mojang 仓库全靠这个字段，否则会拼到 libraries.minecraft.net 上 404 */
  return {
    name,
    path: mavenPathOf(name),
    url: mavenUrlOf(name, lib.url),
    sha1: '',
    size: 0,
  };
}

/** group:artifact:version[:classifier] → maven 相对路径 */
function mavenPathOf(name) {
  const parts = String(name).split(':');
  if (parts.length < 3) return String(name).replace(/[:/]/g, '_');
  const [group, artifact, version, classifier] = parts;
  const groupPath = group.split('.').join('/');
  const file = classifier
    ? `${artifact}-${version}-${classifier}.jar`
    : `${artifact}-${version}.jar`;
  return `${groupPath}/${artifact}/${version}/${file}`;
}

/** group:artifact:version → maven central / libraries URL（带镜像由 http 层处理） */
/**
 * 按 maven 规则拼下载地址。
 * ★ 第 97 轮修复：必须尊重 lib.url（repository 基地址）
 * ---------------------------------------------------------------------------
 * 病情（用户反馈「Quilt 下载失败：org/quiltmc/hashed/1.21.1/hashed-1.21.1.jar 下载失败」）：
 *   Quilt 的 profile JSON 里，依赖是这样写的：
 *     { "name": "org.quiltmc:hashed:1.21.1",
 *       "url":  "https://maven.quiltmc.org/repository/release/" }
 *   注意：**没有** downloads.artifact，版本号里也**没有** classifier，
 *   只有一个 url 字段指明仓库地址。
 *
 *   旧代码 mavenUrlOf 把它硬拼成：
 *     https://libraries.minecraft.net/org/quiltmc/hashed/1.21.1/hashed-1.21.1.jar
 *   → 这个包在 Mojang 的库里根本不存在 → 404 → 重试 4 次后报失败。
 *
 *   实测：https://maven.quiltmc.org/repository/release/org/quiltmc/hashed/1.21.1/hashed-1.21.1.jar
 *         → HTTP 200，913310 字节，2.4 秒
 *
 * 修法：有 lib.url 就用它当基地址（规范化为以 / 结尾），否则才回退
 *       libraries.minecraft.net。
 */
function mavenUrlOf(name, baseUrl = '') {
  const parts = String(name).split(':');
  if (parts.length < 3) return '';
  const [group, artifact, version, classifier] = parts;
  const groupPath = group.split('.').join('/');
  const file = classifier
    ? `${artifact}-${version}-${classifier}.jar`
    : `${artifact}-${version}.jar`;

  /* 优先用库自己声明的仓库地址 */
  const base = String(baseUrl || '').trim();
  if (base) {
    const normalized = base.endsWith('/') ? base : `${base}/`;
    return `${normalized}${groupPath}/${artifact}/${version}/${file}`;
  }
  return `https://libraries.minecraft.net/${groupPath}/${artifact}/${version}/${file}`;
}

/* ============================================================================
   ③ 多源 JSON 获取
   ========================================================================== */

/** 依次尝试多个 URL，返回第一个成功的 JSON */
async function fetchFirstJson(urls) {
  const list = Array.isArray(urls) ? urls : [urls];
  const failures = [];
  for (const url of list) {
    try {
      const result = await http.fetchJsonResilient(url, { preferMirror: true, retries: 2 });
      return { json: result.json, url: result.url };
    } catch (error) {
      /* ★ 第 128 轮根因修复：这里原本用了未定义的 NL，导致
         「加载器元数据获取失败：NL is not defined」——
         真实的网络错误被吞掉，整合包安装时 Fabric 加载器静默失败。 */
      failures.push(`${url} → ${error.message.split(String.fromCharCode(10))[0]}`);
    }
  }
  const error = new Error('全部来源都失败：' + String.fromCharCode(10) + '  ' + failures.join(String.fromCharCode(10) + '  '));
  error.failures = failures;
  throw error;
}

/* ============================================================================
   ③b 加载器元数据源（第 88 轮重建）
   ========================================================================== */

const LOADER_META = {
  fabric: {
    profile: (mc, loader) => [
      `https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/loader/${mc}/${loader}/profile/json`,
      `https://meta.fabricmc.net/v2/versions/loader/${mc}/${loader}/profile/json`,
    ],
    /* loaderVersion 为空时查最新 → [{loader:{version}}, ...] */
    list: (mc) => [`https://meta.fabricmc.net/v2/versions/loader/${mc}`],
    label: 'Fabric meta（BMCLAPI 优先）',
  },
  quilt: {
    profile: (mc, loader) => [
      `https://meta.quiltmc.org/v3/versions/loader/${mc}/${loader}/profile/json`,
    ],
    list: (mc) => [`https://meta.quiltmc.org/v3/versions/loader/${mc}`],
    label: 'Quilt 官方 meta',
  },
};

const INSTALLER_URL = {
  forge: (mc, loader) => `https://maven.minecraftforge.net/net/minecraftforge/forge/${mc}-${loader}/forge-${mc}-${loader}-installer.jar`,
  neoforge: (loader) => `https://maven.neoforged.net/releases/net/neoforged/neoforge/${loader}/neoforge-${loader}-installer.jar`,
};

/* NeoForge 版本清单（官方源国内常直连失败，BMCLAPI 镜像优先） */
const NEOFORGE_META_URLS = [
  'https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/maven-metadata.xml',
  'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml',
];

/* ============================================================================
   ④ 依赖库下载
   ========================================================================== */

/**
 * 下载版本 JSON 里 libraries 指定的所有 jar。
 * 已存在且校验通过的跳过（这是「一键修复」的基础）。
 */
async function downloadLibraries(params = {}) {
  const {
    libraries = [],
    librariesRoot,
    concurrency = 64,   /* 第 207 轮：用户要求全程 64 线程 */
    preferMirror = true,
    onProgress,
  } = params;

  if (!librariesRoot) throw new Error('加载器依赖下载缺少 librariesRoot');
  fs.mkdirSync(librariesRoot, { recursive: true });

  const skippedItems = [];
  const todo = [];
  const total = libraries.length;

  for (const lib of libraries) {
    const artifact = artifactOf(lib);
    if (!artifact || !artifact.url) continue;

    const target = path.join(librariesRoot, artifact.path);

    /* natives jar 也要下载（启动器会从里面解压 dll） */
    if (http.isFileUsable(target, artifact)) {
      skippedItems.push(artifact.path);
      continue;
    }
    todo.push({ artifact, target });
  }

  let downloaded = 0;
  const failures = [];
  const failedItems = [];

  if (todo.length) {
    await runPool(todo, concurrency, async (job) => {
      try {
        fs.mkdirSync(path.dirname(job.target), { recursive: true });
        await http.downloadResilient(job.artifact.url, job.target, {
          sha1: job.artifact.sha1,
          size: job.artifact.size,
          preferMirror,
        });
        downloaded += 1;
      } catch (error) {
        failures.push(`${job.artifact.path} → ${String(error?.message || error).split('\n')[0]}`);
        failedItems.push({ path: job.artifact.path, url: job.artifact.url, error: String(error?.message || error) });
      }
    });
  }

  onProgress?.({
    progress: 1,
    message: `依赖库 ${downloaded} 下载 · ${skippedItems.length} 已存在${failures.length ? ` · ${failures.length} 失败` : ''}`,
  });

  return {
    total: total + 0,
    downloaded,
    skipped: skippedItems.length,
    failures,
    failedItems,
  };
}

/* ============================================================================
   ⑤ 资源素材下载
   ========================================================================== */

/**
 * 按 assetIndex 下载 objects（每个文件按 sha1 前两位分目录）。
 * 资源失败不要阻断安装流程，由调用方决定是否提示。
 */
async function downloadAssets(params = {}) {
  const {
    assetIndex,
    assetsRoot,
    maxObjects = 0,
    concurrency = 64,   /* 第 207 轮：素材是小文件，并发越高越吃满带宽 */
    preferMirror = true,
    onProgress,
  } = params;

  if (!assetsRoot) throw new Error('资源下载缺少 assetsRoot');
  if (!assetIndex) {
    return { index: '', total: 0, downloaded: 0, skipped: 0, failures: [], failedItems: [] };
  }

  fs.mkdirSync(assetsRoot, { recursive: true });

  /* ① 下载 asset index 本身 */
  const indexId = String(assetIndex.id || assetIndex.assetIndex?.id || '').trim();
  const indexUrl = assetIndex.url
    || `https://piston-meta.mojang.com/v1/packages/${assetIndex.sha1 || indexId}/${indexId}.json`;
  const indexPath = path.join(assetsRoot, 'indexes', `${indexId}.json`);

  let indexJson = null;
  if (indexId) {
    try {
      if (!fs.existsSync(indexPath)) {
        fs.mkdirSync(path.dirname(indexPath), { recursive: true });
        const fetched = await http.fetchTextResilient(indexUrl, { preferMirror, timeoutMs: 30000 });
        const text = typeof fetched === 'string' ? fetched : String(fetched?.text || '');
        fs.writeFileSync(indexPath, text, 'utf8');
      }
      indexJson = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    } catch (error) {
      return {
        index: indexId, total: 0, downloaded: 0, skipped: 0,
        failures: [`索引 ${indexId} 下载失败：${String(error?.message || error).split('\n')[0]}`],
        failedItems: [],
        aborted: true,
      };
    }
  }

  const objects = indexJson?.objects || {};
  const keys = Object.keys(objects);
  const limit = maxObjects > 0 ? Math.min(maxObjects, keys.length) : keys.length;

  const todo = [];
  let skipped = 0;
  for (const key of keys.slice(0, limit)) {
    const hash = String(objects[key]?.hash || '');
    if (!hash) continue;
    const rel = path.join(hash.slice(0, 2), hash);
    const target = path.join(assetsRoot, 'objects', rel);
    if (fs.existsSync(target)) { skipped += 1; continue; }
    todo.push({ hash, target });
  }

  let downloaded = 0;
  const failures = [];
  const failedItems = [];

  if (todo.length) {
    /* ★ 第 96 轮：资源下载必须有实时进度
       -------------------------------------------------------------------
       病情（用户反馈「下载卡在 0% 不动」）：
         旧代码在 runPool 里跑完全部对象后，才在末尾 onProgress 报一次
         { progress: 1 }。Minecraft 1.21 的资源对象有 3000+ 个、共 800MB，
         实测 8 并发下 40 个要 17 秒 → 把 3000 个跑完要 20 分钟以上。
         这 20 分钟里界面上只有「准备下载资源素材… 0%」，看起来完全卡死。

       修法：每完成一个对象就累加并回报进度（节流到最多 10 次/秒，
       避免 3000 次 IPC 刷屏）。同时带上 completed/total 让界面能显示「1234/3210」。
       =================================================================== */
    const totalTodo = todo.length;
    let finished = 0;
    let lastEmit = 0;
    const emitProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 100) return;
      lastEmit = now;
      const done = finished + skipped;
      const all = totalTodo + skipped;
      onProgress?.({
        progress: all > 0 ? Math.min(0.99, done / all) : 0,
        completed: done,
        total: all,
        downloaded,
        skipped,
        failures: failures.length,
        message: `资源素材 ${done}/${all}${failures.length ? ` · ${failures.length} 个失败` : ''}`,
      });
    };

    emitProgress(true);
    await runPool(todo, concurrency, async (job) => {
      try {
        fs.mkdirSync(path.dirname(job.target), { recursive: true });
        await http.downloadResilient(
          `https://resources.download.minecraft.net/${job.hash.slice(0, 2)}/${job.hash}`,
          job.target,
          { sha1: job.hash, preferMirror },
        );
        downloaded += 1;
      } catch (error) {
        failures.push(`${job.hash.slice(0, 8)}… → ${String(error?.message || error).split('\n')[0]}`);
        failedItems.push({ hash: job.hash, error: String(error?.message || error) });
      } finally {
        finished += 1;
        emitProgress();
      }
    });
    emitProgress(true);
  }

  onProgress?.({
    progress: 1,
    message: `资源 ${downloaded} 下载 · ${skipped} 已存在${failures.length ? ` · ${failures.length} 失败` : ''}`,
  });

  return {
    index: indexId,
    total: limit,
    downloaded,
    skipped,
    failures,
    failedItems,
  };
}

/* ============================================================================
   ⑥ 合并 / 安装加载器 / 清理残留
   ========================================================================== */

/* ═══════════════════════════════════════════════════════════════════════════
   ★ 第 97 轮：异步跑 installer（替代阻塞的 spawnSync）
   ---------------------------------------------------------------------------
   为什么必须异步：
     spawnSync 是同步阻塞调用。Forge / NeoForge installer 要跑 1-15 分钟
     （jar splitter + AutoRenamingTool + binarypatcher 三个处理器），
     这期间 Electron 主进程完全停摆 → 窗口「未响应」→ 用户以为下载挂了。

   行为保证：
     · 输出全量收集（installer 会打上万行，这里只保留尾部 20 万字符用于报错）
     · 超时到点强杀，返回 timeout:true
     · 每 3 秒回调一次 onTick，让界面能显示「已用 N 秒」而不是干等
     · 返回结构与 spawnSync 的 { status, stdout, stderr, error } 兼容
   ═══════════════════════════════════════════════════════════════════════════ */
function runInstallerAsync(javaPath, args, { cwd, timeoutMs = 20 * 60 * 1000, onTick } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(javaPath, args, { cwd, windowsHide: true });
    } catch (error) {
      resolve({ status: null, stdout: '', stderr: '', error: String(error?.message || error) });
      return;
    }

    const stdout = [];
    const stderr = [];
    let outBytes = 0;
    const KEEP = 200 * 1024;      // 只保留尾部 200KB，防止 Node 堆爆
    const push = (arr, chunk) => {
      arr.push(chunk);
      outBytes += chunk.length;
      while (outBytes > KEEP && arr.length > 1) outBytes -= arr.shift().length;
    };

    child.stdout?.on('data', (d) => push(stdout, d.toString('utf8')));
    child.stderr?.on('data', (d) => push(stderr, d.toString('utf8')));

    const startedAt = Date.now();
    const ticker = setInterval(() => {
      try { onTick?.(Date.now() - startedAt); } catch { /* 进度回调异常不影响安装 */ }
    }, 3000);

    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearInterval(ticker);
      resolve(payload);
    };

    const killTimer = setTimeout(() => {
      try { child.kill(); } catch { /* 忽略 */ }
      finish({
        status: null, timeout: true,
        stdout: stdout.join(''), stderr: stderr.join(''),
        error: `安装器超时（${Math.round(timeoutMs / 60000)} 分钟）已终止`,
      });
    }, timeoutMs);

    child.on('error', (error) => {
      clearTimeout(killTimer);
      finish({ status: null, stdout: stdout.join(''), stderr: stderr.join(''), error: String(error?.message || error) });
    });

    child.on('close', (code) => {
      clearTimeout(killTimer);
      finish({ status: code, stdout: stdout.join(''), stderr: stderr.join(''), error: null });
    });
  });
}

/** 依次尝试多个 URL，返回第一个成功的文本（用于 maven-metadata.xml 这类 XML） */
async function fetchFirstText(urls) {
  const failures = [];
  for (const url of urls) {
    try {
      const result = await http.fetchTextResilient(url, { preferMirror: true, retries: 2, timeoutMs: 25000 });
      /* fetchTextResilient 返回 { text, url, mirrored }，不是纯字符串 */
      return typeof result === 'string' ? result : String(result?.text || '');
    } catch (error) {
      failures.push(url + ' → ' + (error?.message || error).split('\n')[0]);
    }
  }
  const err = new Error('全部来源都失败：\n  ' + failures.join('\n  '));
  err.failures = failures;
  throw err;
}

/**
 * 合并依赖库并去重（关键修复）
 * ---------------------------------------------------------------------------
 * Fabric/Quilt 的 profile 会自带较新版本的库（例如 asm 9.10.1），
 * 而原版版本 JSON 里也有旧版本（asm 9.6）。直接拼接会出现
 *   "duplicate ASM classes found on classpath"
 * Fabric 会拒绝启动。所以必须按 maven 坐标（group:artifact）去重，
 * 且**加载器提供的版本优先**（它才是 Fabric 真正需要的版本）。
 */
function mergeLibraries(loaderLibs = [], vanillaLibs = []) {
  const keyOf = (lib) => {
    const name = String(lib?.name || '');
    const parts = name.split(':');
    if (parts.length >= 2) return `${parts[0]}:${parts[1]}`;   // group:artifact
    return name || JSON.stringify(lib);
  };
  const merged = new Map();
  // 先放加载器的（优先）
  for (const lib of loaderLibs) {
    if (!lib) continue;
    const key = keyOf(lib);
    if (!merged.has(key)) merged.set(key, lib);
  }
  // 再补原版的（已存在的跳过 = 加载器版本胜出）
  let replaced = 0;
  for (const lib of vanillaLibs) {
    if (!lib) continue;
    const key = keyOf(lib);
    if (merged.has(key)) { replaced += 1; continue; }
    merged.set(key, lib);
  }
  return { libraries: [...merged.values()], replaced };
}

async function installLoader(params = {}) {
  const {
    loader, loaderVersion, mcVersion, versionJson, targetDir,
    gameDir, versionsDir, isolation, librariesRoot, javaPath, onProgress,
  } = params;
  const notify = (payload) => onProgress?.(payload);
  const finalJsonPath = path.join(targetDir, `${isolation || versionJson?.id || mcVersion}.json`);
  const jsonExists = () => fs.existsSync(finalJsonPath);

  if (!loader || loader === 'vanilla') return { ok: true, kind: 'vanilla', reason: '纯净版无需安装加载器' };

  /* ---------- Fabric / Quilt：profile/json（BMCLAPI 优先） ---------- */
  if (LOADER_META[loader]) {
    const meta = LOADER_META[loader];

    /* ═══════════════════════════════════════════════════════════════════════
       第 88 轮：loaderVersion 为空时必须先查最新版本
       -----------------------------------------------------------------------
       旧代码直接把空 loaderVersion 拼进 URL：
         https://meta.quiltmc.org/v3/versions/loader/1.21.1//profile/json
       双斜杠 → 404 → LOADER_META_FAILED → 上层却当成"安装完成"，
       实例 JSON 还是原版 mainClass（Main），wmcLoader 为 null。
       这就是「quilt / neoforge 下载一直不成功」的根因之一。
       ═══════════════════════════════════════════════════════════════════════ */
    let resolvedLoaderVersion = String(loaderVersion || '').trim();
    if (!resolvedLoaderVersion) {
      /* 第 88 轮统一：版本清单只从 wmc-loader-service.js 取（带缓存 / 多源 / 熔断） */
      notify({ stage: 'loader', progress: 0.1, message: `查询 ${loader} 可用版本…` });
      try {
        const listed = await loaders.listLoaderVersions({ loader, mcVersion, limit: 40 });
        const items = Array.isArray(listed?.items) ? listed.items : [];
        const first = items[0] || {};
        resolvedLoaderVersion = String(first.version || '').trim();
        if (resolvedLoaderVersion) {
          notify({
            stage: 'loader', progress: 0.15,
            message: `${loader} 最新版本：${resolvedLoaderVersion}（${listed.sourceLabel || '清单'}）`,
          });
        }
      } catch (error) {
        notify({ stage: 'loader', progress: 0.15, message: `查询最新版本失败：${String(error?.message || error).slice(0, 60)}` });
      }
    }
    if (!resolvedLoaderVersion) {
      return {
        ok: false, kind: loader, code: 'LOADER_VERSION_MISSING',
        reason: `无法确定 ${loader} 的版本号（清单查询失败且未手动指定），请重试或手动选择版本`,
      };
    }

    notify({ stage: 'loader', progress: 0.18, message: `读取 ${loader} ${resolvedLoaderVersion} 的元数据…` });
    let profile;
    try {
      const result = await fetchFirstJson(meta.profile(mcVersion, resolvedLoaderVersion));
      profile = result.json;
      notify({ stage: 'loader', progress: 0.2, message: `${meta.label} 已取到（${http.hostOf(result.url)}）` });
    } catch (error) {
      return { ok: false, kind: loader, code: 'LOADER_META_FAILED', reason: `加载器元数据获取失败：${error.message.split('\n')[0]}` };
    }

    /* ═══════════════════════════════════════════════════════════════════════
       第 92 轮：**原封不动**写官方 profile（照抄 LPCL modpack.mjs:116-127）
       -----------------------------------------------------------------------
       LPCL 的做法极简：
         const profile = await fetchJson(url);
         profile.id = instanceName;
         profile.inheritsFrom = gameVersion;
         fs.writeFileSync(..., JSON.stringify(profile, null, 2));
       它**不做任何裁剪**：官方 profile 自带的 libraries 原样保留，
       父版本的库和参数交给启动期 loadVersionChain 合并。

       WMC 之前「只写本层」是自作聪明：
         · 删掉了 profile 里可能存在的额外字段
         · 手动重置 arguments 为 profile 自己的，丢失父版本意图
       现在完全按 LPCL：spread profile 全部字段，只覆盖 id / inheritsFrom / wmcLoader。
       ═══════════════════════════════════════════════════════════════════════ */
    const profileInherits = String(profile.inheritsFrom || profile.inheritedFrom || mcVersion || '').trim();

    const merged = {
      ...profile,                                  // ★ 官方 profile 全部字段原样保留
      id: isolation || versionJson.id,
      inheritsFrom: profileInherits || mcVersion,  // ★ 保留继承关系
      /* 资源索引 / assets / client 下载信息：profile 里通常没有，从父版本带 */
      assetIndex: profile.assetIndex || versionJson.assetIndex,
      assets: profile.assets || versionJson.assets,
      downloads: profile.downloads || versionJson.downloads,
      javaVersion: profile.javaVersion || versionJson.javaVersion,
      /* 启动器自己的标记 */
      wmcLoader: {
        kind: loader,
        version: resolvedLoaderVersion,
        source: meta.label,
        inheritsFrom: profileInherits || '(无)',
      },
    };

    notify({ stage: 'loader', progress: 0.3, message: `下载 ${loader} 依赖（maven 已镜像化）…` });
    const libs = await downloadLibraries({
      libraries: profile.libraries || [],
      librariesRoot,
      concurrency: 64,
      preferMirror: true,
      onProgress: (payload) => notify({
        stage: 'loader', progress: 0.3 + (payload.progress || 0) * 0.6, message: `加载器依赖 ${payload.message || ''}`,
      }),
    });
    if (libs.failures.length) {
      return {
        ok: false, kind: loader, code: 'LOADER_LIBS_FAILED',
        reason: `加载器依赖下载失败 ${libs.failures.length} 个：${libs.failures.slice(0, 2).join('；')}`,
      };
    }
    fs.writeFileSync(finalJsonPath, JSON.stringify(merged, null, 2), 'utf8');
    notify({
      stage: 'loader', progress: 0.95,
      message: `${loader} ${resolvedLoaderVersion} 安装完成（本层 ${(profile.libraries || []).length} 个库，继承自 ${profileInherits || '(无)'}）`,
    });
    return {
      ok: true, kind: loader, loaderVersion: resolvedLoaderVersion,
      mainClass: merged.mainClass, libraries: libs.downloaded + libs.skipped,
      source: meta.label, inheritsFrom: profileInherits,
    };
  }

  /* ---------- Forge / NeoForge：installer 无头安装 ---------- */
  if (INSTALLER_URL[loader]) {
    if (!javaPath || !fs.existsSync(javaPath)) {
      return {
        ok: false, kind: loader, code: 'NEED_JAVA',
        reason: `${loader} 的安装器需要 Java（未检测到），请先自动下载或手动选择 Java`,
      };
    }

    /* ═══════════════════════════════════════════════════════════════════════
       第 88 轮：NeoForge 的 loaderVersion 为空时必须解析最新版本
       -----------------------------------------------------------------------
       旧代码直接拼 https://.../neoforge//neoforge--installer.jar → 404
       → 上层把失败当"完成"，实例 JSON 还是原版 → "neoforge 下载一直不成功"
       NeoForge 版本号格式为 <mcMinor>.<mcPatch>.<build>（如 21.1.72 对应 1.21.1）
       ═══════════════════════════════════════════════════════════════════════ */
    let effectiveLoaderVersion = String(loaderVersion || '').trim();
    if (!effectiveLoaderVersion) {
      /* ═══════════════════════════════════════════════════════════════════════
         第 88 轮统一：版本清单只从 wmc-loader-service.js 取
         -----------------------------------------------------------------------
         以前的坑：installLoader 自己维护一套 URL，和 loader-service 各写一份，
         两边规则不同步（例如 neoforge 的版本号格式、镜像路径）。
         现在统一走 loaders.listLoaderVersions，它内部已带缓存、多源、熔断。
         ═══════════════════════════════════════════════════════════════════════ */
      notify({ stage: 'loader', progress: 0.03, message: `查询 ${loader} 可用版本…` });
      try {
        const listed = await loaders.listLoaderVersions({ loader, mcVersion, limit: 60 });
        const items = Array.isArray(listed?.items) ? listed.items : [];
        const versions = items.map((x) => String(x.version || '')).filter(Boolean);

        if (!versions.length) {
          notify({ stage: 'loader', progress: 0.04, message: `${loader} 版本清单为空（来源：${listed?.sourceLabel || '未知'}）` });
        } else if (loader === 'neoforge') {
          /* NeoForge 需要探测可用性：镜像同步滞后（实测最新几个版本 404，
             要退到 21.1.248 才可用）。从新到旧探测，取第一个真能下载的。 */
          effectiveLoaderVersion = '';
          for (const candidate of versions.slice(0, 40)) {
            try {
              const probeUrl = INSTALLER_URL.neoforge(candidate);
              let found = false;
              for (const c of http.candidateUrls(probeUrl)) {
                try {
                  const r = await fetch(c, { method: 'HEAD', signal: AbortSignal.timeout(12000) });
                  if (r.ok) { found = true; break; }
                } catch { /* 换下一个源 */ }
              }
              if (found) {
                effectiveLoaderVersion = candidate;
                notify({ stage: 'loader', progress: 0.04, message: `NeoForge 选用 ${candidate}（已确认可下载）` });
                break;
              }
            } catch { /* 继续探测 */ }
          }
          if (!effectiveLoaderVersion) {
            effectiveLoaderVersion = versions[0];
            notify({ stage: 'loader', progress: 0.04, message: `NeoForge 选用 ${effectiveLoaderVersion}（未探测到可用源）` });
          }
        } else {
          /* Fabric / Quilt：取最新 */
          effectiveLoaderVersion = versions[0];
          notify({ stage: 'loader', progress: 0.04, message: `${loader} 选用 ${effectiveLoaderVersion}（${listed.sourceLabel || '清单'}）` });
        }
      } catch (error) {
        notify({ stage: 'loader', progress: 0.04, message: `${loader} 版本查询失败：${String(error?.message || error).slice(0, 70)}` });
      }
    }

    if (!effectiveLoaderVersion) {
      return {
        ok: false, kind: loader, code: 'LOADER_VERSION_MISSING',
        reason: `无法确定 ${loader} 的版本号（清单查询失败且未手动指定），请手动选择版本后重试`,
      };
    }

    /* ⚠ 参数顺序坑：forge 签名是 (mc, loaderVersion)，neoforge 是 (loaderVersion)
       旧代码统一传 (mcVersion, effectiveLoaderVersion)，neoforge 会把 mcVersion
       当成版本号 → URL 变成 neoforge/1.21.1/neoforge-1.21.1-installer.jar → 404。
       这里按 loader 类型分派。 */
    const url = (loader === 'neoforge')
      ? INSTALLER_URL.neoforge(effectiveLoaderVersion)
      : INSTALLER_URL[loader](mcVersion, effectiveLoaderVersion);
    const installerPath = path.join(targetDir, `${loader}-${effectiveLoaderVersion}-installer.jar`);
    notify({ stage: 'loader', progress: 0.05, message: `下载 ${loader} ${effectiveLoaderVersion} 安装器（含镜像兜底）…` });
    try {
      await http.downloadResilient(url, installerPath, {
        timeoutMs: 5 * 60 * 1000, preferMirror: true, minSize: 100 * 1024,
        onProgress: (payload) => notify({
          stage: 'loader', progress: 0.05 + (payload.progress || 0) * 0.45,
          message: `${loader} 安装器 ${Math.round((payload.progress || 0) * 100)}%`,
        }),
      });
    } catch (error) {
      return { ok: false, kind: loader, code: 'INSTALLER_DOWNLOAD_FAILED', reason: `安装器下载失败：${error.message.split('\n')[0]}` };
    }

    /* ⚠ 第 61 轮关键修复：
       jsonExists() 检查的是 finalJsonPath，而原版 JSON **在调用 installLoader 之前
       就已经写好了**。所以用 !jsonExists() 当循环条件 → 一次都不跑 →
       Forge 安装被整个跳过，却报告 ok:true（欺骗）。
       改成检查「官方 installer 是否生成了带 loader 的版本目录」。 */
    const hasLoaderJson = () => {
      try {
        const obj = JSON.parse(fs.readFileSync(finalJsonPath, 'utf8'));
        if (obj.wmcLoader != null) return true;
        /* 也可能 installer 直接往实例目录写了带 loader 特征的 JSON */
        const mc = String(obj.mainClass || '');
        if (/forge|neoforge|modlauncher|bootstrap/i.test(mc)) return true;
        return (obj.libraries || []).some((l) => /forge|cpw\.mods|modlauncher|bootstraplauncher/i.test(l.name || ''));
      } catch { return false; }
    };

    /* ═══════════════════════════════════════════════════════════════════
       ★★★ 第 61 轮根因（Forge/NeoForge 装不上的真凶）★★★

       Forge installer 会检查目标目录里有没有 `launcher_profiles.json`
       （官方启动器的配置文件）。没有就直接拒绝：
         "There is no Minecraft launcher profile in "...",
          you need to run the launcher first!
          There was an error during installation"

       WMC 之前从来没写过这个文件，所以 installer 每次都以退出码 1 失败，
       而我们的代码又把「实例自己的原版 JSON 存在」误判成安装成功，
       于是出现"报告已装、实际是原版"的欺骗。

       修复：安装前补一个最小可用的 launcher_profiles.json。
       ═══════════════════════════════════════════════════════════════════ */
    try {
      const profilesPath = path.join(gameDir, 'launcher_profiles.json');
      if (!fs.existsSync(profilesPath)) {
        const now = new Date().toISOString();
        fs.writeFileSync(profilesPath, JSON.stringify({
          profiles: {
            WMC: {
              name: 'WMC',
              type: 'custom',
              created: now,
              lastUsed: now,
              icon: 'Grass',
              lastVersionId: mcVersion,
            },
          },
          settings: { enableSnapshots: false, keepLauncherOpen: false },
          version: 3,
        }, null, 2), 'utf8');
        notify({ stage: 'loader', progress: 0.5, message: '已补齐 launcher_profiles.json（installer 必需）' });
        /* ⚠ installer 检查的是 gameDir 下的 launcher_profiles.json，不是 targetDir */
        const gameDirProfile = path.join(path.resolve(gameDir), 'launcher_profiles.json');
        if (!fs.existsSync(gameDirProfile)) {
          try {
            fs.mkdirSync(path.dirname(gameDirProfile), { recursive: true });
            fs.writeFileSync(gameDirProfile, JSON.stringify({ profiles: {}, settings: {}, version: 3 }, null, 2), 'utf8');
            notify({ stage: 'loader', progress: 0.5, message: '已补齐 gameDir 的 launcher_profiles.json' });
          } catch (error) {
            notify({ stage: 'loader', progress: 0.5, message: `写 gameDir profile 失败：${String(error?.message || error).slice(0, 50)}` });
          }
        }
      }
    } catch (error) {
      notify({ stage: 'loader', progress: 0.5, message: `写 launcher_profiles.json 失败：${error.message.slice(0, 60)}` });
    }

    /* ═══════════════════════════════════════════════════════════════════════
       第 92 轮照抄 LPCL loader.mjs:119 downloadFailedLibraries + PRELOAD_LIBS
       -----------------------------------------------------------------------
       问题：installer 直连 maven.neoforged.net 在国内常 SocketTimeout，
       67 个库下载失败 → installer 提前结束 → 没生成 neoforge 模块 jar
       → 启动时 ModuleLayer.findModule("neoforge") 抛 NoValuePresent。
       解决：先预置 4 个常用库，再从 installer 输出解析失败坐标，
       用 BMCLAPI / repo1.maven.org 补下，然后重跑 installer。
       ═══════════════════════════════════════════════════════════════════════ */
    const PRELOAD_LIBS = [
      ['com/google/code/findbugs/jsr305/3.0.2/jsr305-3.0.2.jar', 'com.google.code.findbugs:jsr305:3.0.2'],
      ['commons-io/commons-io/2.4/commons-io-2.4.jar', 'commons-io:commons-io:2.4'],
      ['commons-logging/commons-logging/1.2/commons-logging-1.2.jar', 'commons-logging:commons-logging:1.2'],
      ['net/sf/jopt-simple/jopt-simple/5.0.4/jopt-simple-5.0.4.jar', 'net.sf.jopt-simple:jopt-simple:5.0.4'],
    ];
    const mavenPathOfCoord = (coordinate) => {
      const parts = String(coordinate).split(':');
      const [group, artifact, version, classifier] = parts;
      if (parts.length < 3) return '';
      const file = classifier ? `${artifact}-${version}-${classifier}.jar` : `${artifact}-${version}.jar`;
      return `${group.split('.').join('/')}/${artifact}/${version}/${file}`;
    };

    try {
      for (const [relative, coordinate] of PRELOAD_LIBS) {
        const dest = path.join(librariesRoot, relative);
        if (fs.existsSync(dest)) continue;
        const rel = mavenPathOfCoord(coordinate);
        for (const src of [
          `https://bmclapi2.bangbang93.com/maven/${rel}`,
          `https://repo1.maven.org/maven2/${rel}`,
        ]) {
          try {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            await http.downloadResilient(src, dest, { retries: 1, timeoutMs: 60000 });
            notify({ stage: 'loader', progress: 0.5, message: `预置依赖 ${coordinate}` });
            break;
          } catch { /* 换下一个源 / installer 会自己再试 */ }
        }
      }
    } catch { /* ignore */ }

    /** 从 installer 输出里解析「These libraries failed to download」段，补下后再试 */
    const downloadFailedLibraries = async (output) => {
      const lines = String(output || '').split(/\r?\n/);
      let collecting = false;
      const coords = [];
      for (const line of lines) {
        if (/These libraries failed to download/i.test(line)) { collecting = true; continue; }
        if (!collecting) continue;
        if (/There was an error|You can delete/i.test(line)) break;
        const m = line.trim().match(/^([\w.\-]+):([\w.\-]+):([\w.\-]+)(?::([\w.\-]+))?$/);
        if (m) coords.push(line.trim());
      }
      const unique = [...new Set(coords)];
      let ok = 0;
      for (const coordinate of unique) {
        const rel = mavenPathOfCoord(coordinate);
        if (!rel) continue;
        const dest = path.join(librariesRoot, rel);
        if (fs.existsSync(dest)) { ok += 1; continue; }
        /* ═══════════════════════════════════════════════════════════════════
           多源补库：repo1 只有中央仓库才有的包，NeoForge 自建的
           net.neoforged:installertools / binarypatcher / neoforge-universal
           只在 maven.neoforged.net（国内直连常超时）和 BMCLAPI 镜像上。
           实测这 5 个包：BMCLAPI 200 / repo1 404 / 官方 ERR。
           ═══════════════════════════════════════════════════════════════════ */
        const sources = [
          `https://bmclapi2.bangbang93.com/maven/${rel}`,
          `https://maven.neoforged.net/releases/${rel}`,
          `https://repo1.maven.org/maven2/${rel}`,
        ];
        let done = false;
        for (const src of sources) {
          try {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            /* 用最朴素的 fetch 下载：避免 http 层的 mirrorUrls 把
               maven.neoforged.net 路径改写成不存在的镜像路径 */
            const resp = await fetch(src, { signal: AbortSignal.timeout(90000), redirect: 'follow' });
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length < 1000) throw new Error('文件过小 ' + buf.length);
            fs.writeFileSync(dest, buf);
            done = true;
            break;
          } catch { /* 换下一个源 */ }
        }
        if (done) {
          ok += 1;
          if (ok <= 3) notify({ stage: 'loader', progress: 0.55, message: `补齐失败依赖 ${coordinate}` });
        }
      }
      return { total: unique.length, ok };
    };

    const maxAttempts = 3;    // LPCL 是 2 次（首跑 + 补库后重跑），这里给 3 次更稳
    /* ★ 第 98 轮：加载器依赖库的下载结果要在循环外可见，
       否则「while 块内 let 声明、块外引用」会抛 ReferenceError: loaderLibs is not defined */
    let loaderLibs = { downloaded: 0, skipped: 0, failures: [] };
    let attempt = 0;
    let lastOutput = '';

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 93 轮（实测）：installer 跑之前**先预置它自己的全部依赖**
       -----------------------------------------------------------------------
       实测（2026-11-20，本机 maven.neoforged.net 完全不可达，curl 超时 28s）：
         · 直接跑 installer → 十几条 SocketTimeoutException
           → "These libraries failed to download. Try again."
           → "There was an error during installation"，退出码非 0
         · 加 --mirror https://bmclapi2.bangbang93.com/maven **也无效**
           （installer 的 mirror 只覆盖部分路径，仍会去撞官方 maven）
         · 先把 install_profile.json 里声明的 **全部 70 个库**从 BMCLAPI 预置好，
           再 `--offline` 跑 installer → "Successfully installed client into launcher."，exit=0

       为什么不能只靠原来的 downloadFailedLibraries：
         它从 installer 的**失败输出**里解析坐标，但 NeoForge installer
         在网络失败时很快退出，输出里的坐标并不完整（尤其是 processor 阶段
         才需要的 installertools / binarypatcher / neoform@zip），补不齐。

       所以改成：安装前直接读 installer 里的 install_profile.json（jar 内条目），
       按它声明的 libraries 全量预置。这是纯 Node.js HTTPS 下载 + 标准 spawn 跑 installer，
       没有 UAC、没有 bat、没有 C 程序。
       ═══════════════════════════════════════════════════════════════════════ */
    const seedInstallerLibraries = async () => {
      let profile = null;
      try {
        const { ZipReader } = require('./wmc-zip.js');
        const zip = ZipReader.open(installerPath);
        const raw = zip.read('install_profile.json');
        if (raw) profile = JSON.parse(raw.toString('utf8'));
      } catch (error) {
        notify({ stage: 'loader', progress: 0.5, message: `读取 installer 清单失败（继续尝试联网安装）：${String(error?.message || error).slice(0, 60)}` });
        return { total: 0, ok: 0 };
      }
      const libs = profile?.libraries || [];
      if (!libs.length) return { total: 0, ok: 0 };

      let ok = 0;
      /* ★ 第 98 轮：processor 还需要**带分类器的 fatjar 变体**
         实测：install_profile.libraries 里只有 binarypatcher-1.2.0.jar（27514 字节），
         但 installer 跑 processor 时要的是 binarypatcher-1.2.0-**fatjar**.jar。
         fatjar 不在 libraries 数组里，必须按 processors[].jar 坐标另外拼。
         缺它的后果：processor 报 "There was an error during installation"，
         -client.jar 不生成 → Forge 启动报 Could not find Minecraft.class。 */
      const extraCoords = new Set();
      for (const proc of profile?.processors || []) {
        if (proc.jar) extraCoords.add(String(proc.jar));
        for (const c of proc.classpath || []) extraCoords.add(String(c));
      }
      const libNames = new Set(libs.map((l) => l.name));
      const fatjarCoords = [...extraCoords]
        .filter((coord) => libNames.has(coord))
        .map((coord) => {
          const parts = coord.split(':');
          if (parts.length < 3) return null;
          const g = parts[0]; const a = parts[1]; const v = parts[2];
          return { rel: g.split('.').join('/') + '/' + a + '/' + v + '/' + a + '-' + v + '-fatjar.jar', coord };
        })
        .filter(Boolean);

      const failed = [];
      for (const lib of libs) {
        const art = lib?.downloads?.artifact;
        if (!art?.path) continue;
        const dest = path.join(librariesRoot, art.path);
        if (fs.existsSync(dest) && (!art.size || fs.statSync(dest).size === art.size)) { ok += 1; continue; }
        const rel = String(art.path).replace(/\\/g, '/');
        /* NeoForge / Forge 的依赖集中在 BMCLAPI，中央仓库只有通用的那几个 */
        const sources = [
          `https://bmclapi2.bangbang93.com/maven/${rel}`,
          `https://repo1.maven.org/maven2/${rel}`,
          `https://maven.neoforged.net/releases/${rel}`,
        ];
        let done = false;
        for (const src of sources) {
          try {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            const resp = await fetch(src, {
              signal: AbortSignal.timeout(60000),
              redirect: 'follow',
              headers: { 'User-Agent': 'WMC-Launcher/1.0' },
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length < 100) throw new Error(`文件过小 ${buf.length}`);
            fs.writeFileSync(dest, buf);
            done = true;
            ok += 1;
            break;
          } catch { /* 换下一个源 */ }
        }
        if (!done) failed.push(rel);
      }
      /* ② 补 processor 需要的 fatjar 变体。
         404 不算错误（有些坐标本来就没有 fatjar），所以单独 catch。 */
      let fatOk = 0;
      for (const item of fatjarCoords) {
        const dest = path.join(librariesRoot, item.rel);
        if (fs.existsSync(dest)) { fatOk += 1; continue; }
        for (const src of [
          'https://bmclapi2.bangbang93.com/maven/' + item.rel,
          'https://maven.neoforged.net/releases/' + item.rel,
          'https://maven.minecraftforge.net/' + item.rel,
        ]) {
          try {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            const resp = await fetch(src, {
              signal: AbortSignal.timeout(60000),
              redirect: 'follow',
              headers: { 'User-Agent': 'WMC-Launcher/1.0' },
            });
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length < 100) throw new Error('文件过小');
            fs.writeFileSync(dest, buf);
            fatOk += 1;
            break;
          } catch { /* 该坐标可能本来就没有 fatjar，跳过 */ }
        }
      }

      notify({
        stage: 'loader', progress: 0.55,
        message: `预置 installer 依赖 ${ok}/${libs.length}`
          + (fatjarCoords.length ? ` · 处理器包 ${fatOk}/${fatjarCoords.length}` : '')
          + (failed.length ? `（${failed.length} 个失败）` : ''),
      });
      return { total: libs.length, ok, failed, fatjarTotal: fatjarCoords.length, fatjarOk: fatOk };
    };

    const seedResult = await seedInstallerLibraries();

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 98 轮关键修正：**不要用 --offline 跑 Forge installer**
       -----------------------------------------------------------------------
       实测（2026-11-21，同一份 installer、同一个目录）：

         加 --offline：
           Considering library net.minecraftforge:forge:1.21.1-52.1.20:client
             Invalid library, missing url            ← 它判定 client 条目无效
           Offline Mode: Not downloading: ...（对每个库都这样）
           Processor 执行次数 = 0
           → forge-...-client.jar **不生成**（28 MB 的反混淆本体）
           → Forge 启动报 Could not find net/minecraft/client/Minecraft.class

         不加 --offline（联网）：
           Patching net/minecraft/world/... 1/1
           Output: .../forge-1.21.1-52.1.20-client.jar Checksum Validated: 28f7acaa...
           Successfully installed client into launcher.
           → client.jar 28,056,385 字节，sha1 校验通过

       原因：Forge 的 install_profile 里 PATCHED 指向
         [net.minecraftforge:forge:1.21.1-52.1.20:client]，这个条目的 url 本来就是空的
         （它是 processor 的**输出**，不是下载项）。installer 在 offline 模式下
         会把它当成「无效库」直接跳过整条处理链，于是既不下载也不生成。

       所以：预置依赖能省掉大部分下载，但**最终必须让 installer 联网跑一次**，
       它才会真正执行 binarypatcher 产出 client.jar。
       ═══════════════════════════════════════════════════════════════════════ */
    const canGoOffline = false;   // 见上方说明：Forge/NeoForge 都必须联网跑 processor

    while (attempt < maxAttempts && !hasLoaderJson()) {
      attempt += 1;
      notify({ stage: 'loader', progress: 0.55, message: `无头安装 ${loader}（第 ${attempt}/${maxAttempts} 次，--installClient）…` });
      /* ⚠ Forge installer 会打印上万行（每个 class 一行），
         默认 1MB 的 maxBuffer 直接 ENOBUFS → 整个安装失败。
         这里放大到 64MB，并且只取尾部用于报错。 */
      /* ═══════════════════════════════════════════════════════════════════
         第 92 轮照抄 LPCL loader.mjs:66：installer 需要 -Djava.io.tmpdir
         （installer 解压临时文件用），游戏启动时**不用**这个参数。
         ═══════════════════════════════════════════════════════════════════ */
      const installerTmp = path.resolve(targetDir, '.installer-tmp');
      try { fs.mkdirSync(installerTmp, { recursive: true }); } catch { /* ignore */ }

      const installerArgs = [
        `-Djava.io.tmpdir=${installerTmp}`,
        '-jar', installerPath,
        '--installClient', gameDir,
      ];
      /* 依赖已全量预置 → 让 installer 别联网（实测这是唯一能稳跑通的方式） */
      if (canGoOffline && attempt === 1) installerArgs.push('--offline');

      /* ═══════════════════════════════════════════════════════════════════
         ★ 第 97 轮：installer 改用**异步 spawn**，不再阻塞主进程
         -------------------------------------------------------------------
         病情（用户反馈「下载 NeoForge 的时候启动器未响应」）：
           旧代码用 spawnSync 跑 installer，超时给了 20 分钟。
           spawnSync 是**同步阻塞**调用 —— 这 20 分钟里 Electron 主进程
           完全不动：窗口不能拖动、按钮点不动、进度条不刷新，
           Windows 直接判定「未响应」并给窗口标题加「(无响应)」。

         ⚠ 注意拆包：wmc-download-service.js 顶部目前只 require 了 spawnSync。
         修法：改成 spawn + 手动收集输出 + Promise 化，
         并在等待期间用 notify 推「仍在安装」的进度，让界面知道它还活着。
         ═══════════════════════════════════════════════════════════════════ */
      const result = await runInstallerAsync(javaPath, installerArgs, {
        cwd: targetDir,
        timeoutMs: 20 * 60 * 1000,
        onTick: (elapsedMs) => {
          const sec = Math.round(elapsedMs / 1000);
          notify({
            stage: 'loader',
            progress: 0.55 + Math.min(0.3, sec / 1200),
            message: `正在安装 ${loader}（已用 ${sec} 秒，installer 在生成补丁客户端）…`,
          });
        },
      });
      const fullOut = `${result.stdout || ''}${result.stderr || ''}`;
      lastOutput = fullOut.length > 20000 ? fullOut.slice(-20000) : fullOut;
      if (result.error) return { ok: false, kind: loader, code: 'INSTALLER_SPAWN_FAILED', reason: `无法运行安装器：${result.error}` };

      /* ═══════════════════════════════════════════════════════════════════
         installer 失败 → 解析输出里的失败库坐标 → 从 maven 补下 → 重跑
         （照抄 LPCL loader.mjs:172-183）
         ═══════════════════════════════════════════════════════════════════ */
      if (result.status !== 0 && hasLoaderJson() === false) {
        const retry = await downloadFailedLibraries(fullOut);
        if (retry.total > 0) {
          notify({
            stage: 'loader', progress: 0.58,
            message: `安装器报告 ${retry.total} 个库失败，已补齐 ${retry.ok} 个，准备重试…`,
          });
        }
      }

      /* ⚠ 第 61 轮关键修复（第二个坑）：
         原来只按「名字含 loader + 含 mcVersion」匹配，
         结果匹配到了**实例自己**（1.21.1-forge-52.1.20 这个名字两条都满足）！
         于是读到的就是自己的原版 JSON，导致 mainClass 永远覆盖不上。

         修法：
           · 排除实例自己的目录（isolation 名）
           · 排除 currentName 同名目录
           · 优先选「本次安装之后新创建」的目录（mtime 判断） */
      /* ⚠ 第 61 轮修正（第三版）：不要排除实例自己！
         Forge installer 生成的目录名，可能**正好等于**我们的 isolation 名
         （都是 1.21.1-forge-52.1.20）。如果把它排除掉，就永远找不到官方 JSON，
         合并逻辑不执行，wmcLoader 永远是 null。

         正确做法：只看「这个 JSON 现在是不是已经带加载器特征」，
         带就合并，不带就继续等下一次。 */
      /* ═══════════════════════════════════════════════════════════════════════
         ★ 第 97 轮根因修复（Forge / NeoForge / Quilt「装成功但启动失败」的真凶）
         -----------------------------------------------------------------------
         实测（2026-11-21，NeoForge 21.1.248 / 21.1.267 两次复现）：

           installer 生成的版本目录名 **不带 mc 前缀**：
             versions/neoforge-21.1.248/neoforge-21.1.248.json
           而 WMC 的实例隔离目录叫：
             versions/1.21.1-neoforge-21.1.248/

           旧过滤条件：
             name.toLowerCase().includes(loader) && name.includes(mcVersion)
           `neoforge-21.1.248` 里没有 "1.21.1" 这个子串
           （它有 "21.1"，但 "1.21.1" 匹配不上）→ 永远匹配不到 →
           generatedDir = undefined → 合并逻辑整段跳过 →
           实例 JSON 保持原版内容（mainClass = net.minecraft.client.main.Main、
           inheritsFrom 丢失、wmcLoader 为 null）→ 启动时判定「加载器未安装」并拒绝。

         为什么 installer 明明写了 "Successfully installed client into launcher"：
           它写的是自己的目录，我们没去读，属于**我们找错地方**，不是 installer 的锅。

         修法：
           ① 去掉「名字必须包含 mcVersion」这个错误条件
           ② 用「JSON 内容是否带加载器特征」做唯一判据（looksLikeLoaderJson）
           ③ 排除掉完全无关的目录（原版版本目录本身）
         ═══════════════════════════════════════════════════════════════════════ */
      const looksLikeLoaderJson = (jsonPath) => {
        try {
          const obj = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
          const mc = String(obj.mainClass || '');
          if (/forge|neoforge|modlauncher|bootstrap|quilt|fabric/i.test(mc)) return true;
          return (obj.libraries || []).some((l) => /forge|cpw\.mods|modlauncher|bootstraplauncher|neoforged|quilt/i.test(l.name || ''));
        } catch { return false; }
      };

      const candidates = (() => { try { return fs.readdirSync(versionsDir); } catch { return []; } })();
      const loaderKey = String(loader).toLowerCase();
      const generatedDir = candidates
        /* 名字里要能看出是目标加载器（neoforge-21.1.248 / 1.21.1-forge-52.1.20 都满足） */
        .filter((name) => name.toLowerCase().includes(loaderKey))
        /* 排除纯原版版本目录（例如 "1.21.1" 不含 loader 名，这里已被上一条挡住，
           但多一道保险，避免误判） */
        .filter((name) => name.toLowerCase() !== String(mcVersion).toLowerCase())
        .map((name) => path.join(versionsDir, name))
        .filter((dir) => fs.existsSync(path.join(dir, `${path.basename(dir)}.json`)))
        .filter((dir) => looksLikeLoaderJson(path.join(dir, `${path.basename(dir)}.json`)))
        /* 有多个时，优先取「名字里带 mcVersion」的那个（更可能是刚生成的） */
        .sort((a, b) => {
          const aHas = path.basename(a).includes(mcVersion) ? 0 : 1;
          const bHas = path.basename(b).includes(mcVersion) ? 0 : 1;
          return aHas - bHas;
        })[0];

      if (generatedDir) {
        const name = path.basename(generatedDir);
        const official = JSON.parse(fs.readFileSync(path.join(generatedDir, `${name}.json`), 'utf8'));

        /* ═══════════════════════════════════════════════════════════════
           Step 0.5-a（第 65 轮）：installLoader 保持「本层只写本层」
           ───────────────────────────────────────────────────────────────
           对齐 LPCL 的做法（installer.mjs:440 loadVersionChain）：
           安装期**不合并父版本参数**，只写本层 JSON 并保留 inheritsFrom，
           真正的合并交给启动期 loadVersionChain。

           旧代码的两个致命错误：
             ① 没带 inheritsFrom → 被抹成 null → 启动期只解析 1 层
             ② 把父版本 97 个库硬拼进本层 → 启动期再合并一次 → 库重复

           改后：
             · inheritsFrom 取 installer 原值（official.inheritsFrom）
             · libraries 只保留 Forge 自己的 49 个
             · arguments 只保留 Forge 自己的（2 game / 1 jvm）
           ═══════════════════════════════════════════════════════════════ */
        const inheritsFrom = official.inheritsFrom || '';

        const merged = {
          /* 本层身份：用隔离名，便于实例目录/JSON 自洽 */
          ...versionJson,
          id: isolation || versionJson.id,

          /* ★ 保留继承关系 —— 这是启动期合并的唯一依据 */
          ...(inheritsFrom ? { inheritsFrom } : {}),

          /* 本层主类（Forge 的 ForgeBootstrap） */
          mainClass: official.mainClass || versionJson.mainClass,

          /* ★ 只保留本层库，父库交给启动期按 inheritsFrom 查回来 */
          libraries: (official.libraries || []),

          /* ★ 只保留本层参数 */
          arguments: official.arguments || { game: [], jvm: [] },

          /* 资源索引 / 资源版本从父版本继承（本层 JSON 里通常没有） */
          assetIndex: official.assetIndex || versionJson.assetIndex,
          assets: official.assets || versionJson.assets,

          /* client jar 下载信息也从父版本带（本层没有） */
          downloads: official.downloads || versionJson.downloads,

          javaVersion: official.javaVersion || versionJson.javaVersion,

          wmcLoader: {
            kind: loader,
            version: loaderVersion,
            source: '官方 installer',
            generatedFrom: name,
            inheritsFrom: inheritsFrom || '(无)',
          },
        };

        fs.writeFileSync(finalJsonPath, JSON.stringify(merged, null, 2), 'utf8');

        /* ═══════════════════════════════════════════════════════════════════
           ★ 第 98 轮根因修复：installer 只写 JSON，**不下载 Forge 自己的库**
           -------------------------------------------------------------------
           病情（用户反馈「forge 端有问题，启动时缺 33 个依赖库」）：
             Forge / NeoForge 走的是 installer 分支，而 installer 只负责
             「生成版本 JSON + 打补丁产出 client.jar」，
             它**不会**把 JSON 里声明的 49 个库下载到 libraries/。
             （installer 自己跑的时候会连 maven 下，但我们用 --offline 跑，
               它就不再联网了 —— 依赖必须由我们补。）

           对比：Fabric / Quilt 分支在写 JSON 前就调用了 downloadLibraries，
                 所以它们从来不出这个问题。Forge/NeoForge 分支漏了这一步。

           后果：JSON 里 mainClass 是对的，但 33-42 个库不存在 →
                 启动期如实报「缺少依赖库 N 个」→ 用户看到「装成功但启动失败」。

           修法：写完 JSON 后，把 merged.libraries 全量下载一遍
                 （downloadLibraries 自带「已存在跳过」，重复调用无副作用）。
           注：url 为空字符串的「installer 产物占位」条目会被自动跳过，
               不会因为 forge-*-client.jar 不存在而报错。
           ═══════════════════════════════════════════════════════════════════ */
        notify({
          stage: 'loader', progress: 0.92,
          message: `下载 ${loader} 依赖库（${(merged.libraries || []).length} 个）…`,
        });
        loaderLibs = { downloaded: 0, skipped: 0, failures: [] };
        try {
          loaderLibs = await downloadLibraries({
            libraries: merged.libraries || [],
            librariesRoot,
            concurrency: 64,
            preferMirror: true,
            onProgress: (payload) => notify({
              stage: 'loader',
              progress: 0.92 + (payload.progress || 0) * 0.06,
              message: `${loader} 依赖库 ${payload.message || ''}`,
            }),
          });
        } catch (error) {
          /* 依赖下载异常不算安装失败：JSON 已落盘，用户可「一键修复」补齐 */
          loaderLibs = { downloaded: 0, skipped: 0, failures: [`依赖下载异常：${String(error?.message || error).slice(0, 100)}`] };
        }

        notify({
          stage: 'loader',
          progress: 0.99,
          message: inheritsFrom
            ? `${loader} 安装完成（本层 ${(merged.libraries || []).length} 个库，继承自 ${inheritsFrom}；依赖下载 ${loaderLibs.downloaded} / 已存在 ${loaderLibs.skipped}${loaderLibs.failures.length ? ` / 失败 ${loaderLibs.failures.length}` : ''}）`
            : `${loader} 安装完成（警告：installer 未给出 inheritsFrom；依赖下载 ${loaderLibs.downloaded}）`,
        });
        break;
      }
    }

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 99 轮（用户反馈「下载版本有时候会下载多一个」）：
       清掉 installer 在 versions/ 下留下的原始目录
       -----------------------------------------------------------------------
       installer 的行为：它把官方版本 JSON 写进
         versions/<它自己的命名>/<命名>.json
       例如：
         Forge    → versions/1.21.1-forge-52.1.20/  （正好等于我们的隔离名）
         NeoForge → versions/neoforge-21.1.267/     （**没有 mc 前缀**，和我们的不同名）
       我们把内容合并进自己的隔离目录后，这个原始目录就成了垃圾：
       实例列表里会多出一个「neoforge-21.1.267」，看着像重复安装。

       清理规则（保守，只删确认是 installer 产物的）：
         · 目录名 ≠ 我们的隔离名
         · 目录里只有 <名字>.json（以及可能的 installer 日志），
           没有 wmc-isolation.json / wmc-install.json（那是我们的实例标记）
         · 目录里没有 .jar（有 jar 说明可能是用户手动放的，不碰）
       ═══════════════════════════════════════════════════════════════════════ */
    const cleanupInstallerLeftovers = () => {
      const removed = [];
      const keepIsolation = String(isolation || '');
      let names = [];
      try { names = fs.readdirSync(versionsDir); } catch { return removed; }
      for (const name of names) {
        if (name === keepIsolation) continue;              // 我们自己的目录，保留
        if (!new RegExp(`^(${loader}-|${mcVersion}-${loader}-)`, 'i').test(name)) continue;
        const dir = path.join(versionsDir, name);
        let entries = [];
        try {
          if (!fs.statSync(dir).isDirectory()) continue;
          entries = fs.readdirSync(dir);
        } catch { continue; }

        /* 有我们自己的标记 = 是正式实例，绝不能删 */
        if (entries.some((e) => e === 'wmc-isolation.json' || e === 'wmc-install.json')) continue;
        /* 有 jar = 不确定是啥，保守跳过 */
        if (entries.some((e) => /\.jar$/i.test(e))) continue;

        /* 只删「除 JSON / 日志外没别的东西」的目录 */
        const meaningful = entries.filter((e) => !/\.json$/i.test(e) && !/\.log$/i.test(e)
          && !/^\.wmc-/.test(e) && e !== 'natives' && e !== 'logs');
        if (meaningful.length) continue;

        try {
          fs.rmSync(dir, { recursive: true, force: true });
          removed.push(name);
        } catch { /* 删不掉就算了，不影响安装 */ }
      }
      return removed;
    };
    const leftovers = cleanupInstallerLeftovers();
    if (leftovers.length) {
      notify({
        stage: 'loader', progress: 0.99,
        message: `已清理安装器留下的临时版本目录：${leftovers.join(', ')}`,
      });
    }

    fs.rmSync(installerPath, { force: true });
    if (!jsonExists()) {
      return {
        ok: false, kind: loader, code: 'INSTALLER_NO_JSON',
        reason: `安装器跑了 ${attempt} 次仍未生成版本 JSON：${lastOutput.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 160)}`,
      };
    }
    const mergedNow = JSON.parse(fs.readFileSync(finalJsonPath, 'utf8'));

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 93 轮：真正校验「installer 的 processor 跑完了」
       -----------------------------------------------------------------------
       旧代码只要 JSON 里有 cpw.mods 字样就当装好了。实测这不够：
       JSON 是 installer **很早就写**的（"Injecting profile" 在 processor 之前），
       网络超时导致 processor 中途失败时，JSON 照样在，但
       libraries/net/neoforged/neoforge/<ver>/neoforge-<ver>-client.jar 根本没生成
       → 启动时要么 No value present，要么 module resolution 崩。

       判据（实测有效）：NeoForge 看 -client.jar；Forge 1.17+ 看 -client.jar。
       这两个文件只可能由 processor 现场产出，maven 上没有（实测 404）。
       ═══════════════════════════════════════════════════════════════════════ */
    /* ═══════════════════════════════════════════════════════════════════════
       ★ 第 98 轮修正：这条检查只能对 **NeoForge** 生效
       -----------------------------------------------------------------------
       实测（2026-11-21）installer 产物对比：

         NeoForge 21.1.267 → neoforge-21.1.267-client.jar（5.7 MB，完整反混淆游戏本体）
         Forge 52.1.20     → forge-...-shim.jar(15 KB) + -universal.jar(3 MB)
                             **没有 -client.jar**（Forge 1.21 复用原版 jar）

       旧代码对 Forge 也要求 -client.jar 存在，size>1MB，于是：
         · 明明 installer 输出了 "Successfully installed client into launcher"
         · 却被判定成 INSTALLER_PROCESSORS_INCOMPLETE → 报「安装失败」
       这就是「Forge 下载写成功、启动写失败」的另一半原因。

       为什么不能简单放宽成「存在任意 jar 就行」：
         Forge 的 -shim.jar 只有 15KB，它只是个启动壳，不代表打补丁成功。
         Forge 1.21 真正的成功标志是 **-universal.jar 存在**（由 processor 产出）。
       ═══════════════════════════════════════════════════════════════════════ */
    let modularOk = { needed: false, ok: true, path: '' };
    if (/cpw\.mods\.bootstraplauncher\.BootstrapLauncher/i.test(String(mergedNow.mainClass || ''))) {
      const rawVer = String(loaderVersion || '');

      if (loader === 'neoforge') {
        /* NeoForge：必须有 -client.jar（≥1MB） */
        const candidates = [path.join(librariesRoot, 'net', 'neoforged', 'neoforge', rawVer, `neoforge-${rawVer}-client.jar`)];
        const found = candidates.find((p) => { try { return fs.existsSync(p) && fs.statSync(p).size > 1024 * 1024; } catch { return false; } });
        modularOk = { needed: true, ok: !!found, path: found || '', candidates, expect: 'client.jar' };
      } else if (loader === 'forge') {
        /* Forge：-universal.jar 才是 processor 跑完的凭证（-client.jar 本来就不存在） */
        const candidates = [
          path.join(librariesRoot, 'net', 'minecraftforge', 'forge', `${mcVersion}-${rawVer}`, `forge-${mcVersion}-${rawVer}-universal.jar`),
          path.join(librariesRoot, 'net', 'minecraftforge', 'forge', rawVer, `forge-${rawVer}-universal.jar`),
        ];
        const found = candidates.find((p) => { try { return fs.existsSync(p) && fs.statSync(p).size > 1024 * 1024; } catch { return false; } });
        modularOk = { needed: true, ok: !!found, path: found || '', candidates, expect: 'universal.jar' };
      }
    }

    if (!modularOk.ok) {
      return {
        ok: false,
        kind: loader,
        code: 'INSTALLER_PROCESSORS_INCOMPLETE',
        reason: `${loader} 的版本 JSON 已写入，但 installer 的处理器没有跑完`
          + `（缺少 ${modularOk.expect || '产物 jar'}）`,
        hint: '这些文件由 installer 在本地解压/反混淆/打补丁生成，maven 上没有现成的。'
          + '最常见原因是安装时访问 maven.neoforged.net 超时。'
          + '启动器已尝试从 BMCLAPI 预置依赖；如果仍失败，请检查网络后重新安装。',
        attempts: attempt,
        seeded: seedResult,
        missingFile: modularOk.candidates[0] || '',
        /* ★ 第 98 轮：把依赖库下载结果也带上去，安装计划据此判断「真的装好了」 */
        librariesFailures: loaderLibs?.failures || [],
        librariesDownloaded: loaderLibs?.downloaded || 0,
        librariesSkipped: loaderLibs?.skipped || 0,
      };
    }

    return {
      ok: true,
      kind: loader,
      mainClass: mergedNow.mainClass,
      source: '官方 installer',
      attempts: attempt,
      libraries: (mergedNow.libraries || []).length,
      /* ★ 第 98 轮：把依赖库下载结果一起返回 */
      librariesFailures: loaderLibs?.failures || [],
      librariesDownloaded: loaderLibs?.downloaded || 0,
      librariesSkipped: loaderLibs?.skipped || 0,
    };
  }

  /* ---------- OptiFine：下载 jar（需搭配 Forge） ---------- */
  if (loader === 'optifine') {
    const [type, patch] = String(loaderVersion || '').split('_');
    const url = `https://bmclapi2.bangbang93.com/optifine/${mcVersion}/${type || 'HD_U'}/${patch || ''}`;
    notify({ stage: 'loader', progress: 0.2, message: `下载 OptiFine ${loaderVersion}…` });
    try {
      const jarPath = path.join(targetDir, `OptiFine_${mcVersion}_${loaderVersion}.jar`);
      await http.downloadResilient(url, jarPath, { timeoutMs: 3 * 60 * 1000, preferMirror: true, minSize: 100 * 1024 });
      return {
        ok: true, kind: 'optifine', jarPath,
        reason: 'OptiFine 已下载到实例目录。它是画质补丁而不是加载器：如需装模组，请再选一次 Forge/NeoForge 安装。',
      };
    } catch (error) {
      return { ok: false, kind: 'optifine', code: 'OPTIFINE_FAILED', reason: `OptiFine 下载失败：${error.message.split('\n')[0]}` };
    }
  }

  return { ok: false, kind: loader, code: 'UNSUPPORTED_LOADER', reason: `暂不支持自动安装加载器：${loader}` };
}

/* ============================================================================
   ④ 残留下载清理（.tmp / 残缺目录）
   ========================================================================== */

function cleanAbandonedDownloads(params = {}) {
  const roots = (params.roots || []).filter(Boolean).filter((root) => {
    try { return fs.existsSync(root); } catch { return false; }
  });
  const removedFiles = [];
  const removedDirs = [];
  let freedBytes = 0;
  let scanned = 0;

  const drop = (fullPath, isDir) => {
    if (params.dryRun) return;
    try {
      if (isDir) fs.rmSync(fullPath, { recursive: true, force: true });
      else {
        freedBytes += Math.max(0, sizeOf(fullPath));
        fs.rmSync(fullPath, { force: true });
      }
    } catch { /* 被占用就跳过 */ }
  };

  const walk = (dir, depth = 0) => {
    if (depth > 6 || scanned > 20000) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      scanned += 1;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (/-(1|2|3)$/.test(entry.name) && /versions$/i.test(dir)) { removedDirs.push(full); drop(full, true); continue; }
        walk(full, depth + 1);
        continue;
      }
      if (/\.(tmp|part)$/i.test(entry.name)) { removedFiles.push(full); drop(full, false); }
    }
  };
  for (const root of roots) walk(root);

  return {
    roots, scanned,
    removedFiles: removedFiles.length, removedDirs: removedDirs.length, freedBytes,
    samples: [...removedFiles.slice(0, 3), ...removedDirs.slice(0, 2)],
    message: (removedFiles.length + removedDirs.length)
      ? `已清理 ${removedFiles.length} 个残留下载文件${removedDirs.length ? ` 与 ${removedDirs.length} 个残缺目录` : ''}`
      : '',
  };
}

module.exports = {
  downloadLibraries,
  downloadAssets,
  installLoader,
  cleanAbandonedDownloads,
  artifactOf,
  runPool,
  mapLimit,
  fetchFirstJson,
  mergeLibraries,
  // 兼容旧调用点：全部转发到 http 层
  downloadFile: (url, target, options = {}) => http.fetchToFile(url, target, options),
  sha1OfFile: (file) => http.hashOfFile(file, 'sha1'),
  downloadWithFallback: http.downloadResilient,
  mirrorUrl: (url) => http.mirrorUrls(url)[0] || '',
  candidateUrls: http.candidateUrls,
  isUpToDate: http.isFileUsable,
  HEADERS: http.headersFor('https://example.invalid'),
  http,
};
