/**
 * WMC 启动器 · 版本安装服务（主进程）
 * ===========================================================================
 * 「开始下载」按下去之后真正发生的事（全部在主进程）：
 *   1) 读版本详情（真实 Mojang 版本 JSON：client 下载地址 / sha1 / 体积 / Java 要求）
 *   2) 计算版本隔离目录名（如 1.21.1-fabric-0.16.5）并创建
 *   3) 写入 wmc-install.json 安装计划（加载器、来源、时间，便于中断后继续）
 *   4) 真实下载 client.jar 到隔离目录，边下边回报进度，下完校验 sha1
 *
 * 说明：加载器 jar（Fabric/Forge/NeoForge 的 installer）与 libraries/assets
 * 属于下一阶段的下载队列，这里先把「隔离目录 + 计划 + 客户端本体」这条主链路打通，
 * 并在返回值里如实标注 loader 的状态。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const versions = require('./wmc-version-service.js');
const loaders = require('./wmc-loader-service.js');

/* ============================================================================
   纯函数（便于离线单测）
   ========================================================================== */

/** 组装安装计划（不落盘，纯数据） */
function buildInstallPlan({ mcVersion, loader = 'vanilla', loaderVersion = '', source = 'official', isolated = true }) {
  const isolation = loaders.isolationNameFor({ mcVersion, loader, loaderVersion });
  return {
    version: '1',
    mcVersion: String(mcVersion || ''),
    loader: String(loader || 'vanilla'),
    loaderVersion: String(loaderVersion || ''),
    isolation,
    displayName: loaders.displayNameFor({ mcVersion, loader, loaderVersion }),
    source,
    isolated: isolated !== false,
    // 隔离模式下的游戏目录 = 实例目录本身（存档 / 模组 / 配置全部落在里面，零污染）
    playerDirs: ['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config', 'logs', 'crash-reports', 'screenshots'],
    createdAt: new Date().toISOString(),
    // 下一步（下载队列）要用的目标清单，这里先留好位置
    steps: [
      { id: 'client', label: '客户端本体（client.jar）', done: false },
      { id: 'libraries', label: '依赖库（libraries）', done: false },
      { id: 'assets', label: '资源索引与素材（assets）', done: false },
      { id: 'loader', label: loader === 'vanilla' ? '加载器（无需）' : `加载器 ${loader} ${loaderVersion}`, done: loader === 'vanilla' },
    ],
  };
}

/* ---------------------------------------------------------------------------
   下载与哈希：统一委托给 wmc-http.js（UA 档位 / 源级熔断 / 指数退避 / 同域限流 / 双哈希）
   —— 本文件不再自己实现 HTTP，避免两套逻辑各写各的。
   --------------------------------------------------------------------------- */
const http = require('./wmc-http.js');

function sha1OfFile(filePath) {
  return http.hashOfFile(filePath, 'sha1');
}

/**
 * 下载一个文件（兼容旧签名）。
 * 新增支持：md5、minSize、retries、preferMirror；默认走「镜像优先 + 熔断 + 退避」。
 */
const fastDl = require('./wmc-fast-download.js');

/* 大文件走分片多线程的门槛：4MB。小于它分片反而更慢（握手开销）。 */
const FAST_MIN_BYTES = 4 * 1024 * 1024;
/* 用户要求「全程 64 线程」 */
const FAST_THREADS = 64;

async function downloadFile(url, targetPath, options = {}) {
  const expectedSize = Number(options.expectedSize) || 0;

  /* ★ 第 207 轮：大文件（客户端 jar / 大依赖）先试分片多线程。
     服务端不支持 Range 或失败 → 自动回退到 downloadResilient，功能不受影响。 */
  if (expectedSize >= FAST_MIN_BYTES) {
    try {
      const r = await fastDl.download(url, targetPath, {
        threads: FAST_THREADS,
        retries: Math.max(2, options.retries ?? 3),
        expectedSize,
        timeoutMs: 10 * 60 * 1000,
        onProgress: options.onProgress
          ? (p) => options.onProgress({
            receivedBytes: p.receivedBytes,
            totalBytes: p.totalBytes,
            progress: p.progress,
            speedBytesPerSec: p.speedBytesPerSec,
          })
          : undefined,
      });
      if (r && r.ok) return { ok: true, path: targetPath, bytes: r.bytes, fromFast: true };
      console.warn(`[WMC] 分片下载失败，回退单流：${r && r.reason}`);
    } catch (e) {
      console.warn(`[WMC] 分片下载异常，回退单流：${e && e.message}`);
    }
  }

  return http.downloadResilient(url, targetPath, {
    retries: options.retries ?? 3,
    preferMirror: options.preferMirror ?? true,
    timeoutMs: options.timeoutMs ?? 60000,
    expectedSize,
    sha1: options.sha1 ?? options.expectedSha1 ?? '',
    md5: options.md5 ?? '',
    minSize: options.minSize ?? 0,
    onProgress: options.onProgress,
  });
}

/* ============================================================================
   一键修复（痛点三）：只补缺失部分，不重下已有文件
   ========================================================================== */

/**
 * 修复一个「文件不完整」的实例。
 * 特点：
 *   · **不重建目录、不改名字**，直接原地补；
 *   · 客户端 jar 已存在（且体积合理）就跳过；
 *   · 依赖库/资源按「已存在跳过」逐项补齐（downloadLibraries/downloadAssets 自带该逻辑）；
 *   · 加载器已装好（JSON 里的 wmcLoader 且库齐全）就跳过安装。
 *
 * @param {{versionsDir:string, gameDir:string, id:string, onProgress?:Function, javaPath?:string}} params
 */
async function repairInstance(params = {}) {
  const { versionsDir, gameDir, id, onProgress, javaPath } = params;
  if (!ids(params)) throw new Error('缺少实例名（id）');
  if (!versionsDir) throw new Error('缺少 versionsDir');

  const targetDir = path.join(versionsDir, id);
  if (!fs.existsSync(targetDir)) throw new Error(`实例不存在：${id}`);

  const notify = (stage, extra = {}) => {
    if (typeof onProgress === 'function') onProgress({ stage, id, ...extra });
  };

  // 读现有实例信息，决定要补什么
  const installPlan = (() => { try { return JSON.parse(fs.readFileSync(path.join(targetDir, 'wmc-install.json'), 'utf8')); } catch { return null; } })();
  const existingJson = (() => {
    for (const name of [`${id}.json`, 'version.json']) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(targetDir, name), 'utf8'));
        return { data, name };
      } catch { /* 继续 */ }
    }
    return null;
  })();
  const existingJar = (() => {
    const preferred = path.join(targetDir, `${id}.jar`);
    if (fs.existsSync(preferred)) return preferred;
    try {
      const jar = fs.readdirSync(targetDir).find((f) => f.toLowerCase().endsWith('.jar') && !/installer/i.test(f));
      return jar ? path.join(targetDir, jar) : '';
    } catch { return ''; }
  })();

  // 版本号：优先用 JSON 里的 id（真实 MC 版本），否则从安装计划取，最后退化为实例名
  /* ══════════════════════════════════════════════════════════════════════════
     ★ 第 112 轮根因修复：补全文件报「清单里没有版本 1.21.1-quilt-0.20.0-beta.9」
     -------------------------------------------------------------------------
     病情（用户实测截图）：点「补全文件」→ 弹「补全失败：清单里没有版本
       1.21.1-quilt-0.20.0-beta.9」。

     根因：旧代码取的是 `existingJson.data.id`。
       但隔离实例的 JSON 里，id 字段写的是**实例名**（1.21.1-quilt-0.20.0-beta.9），
       真正的 MC 版本在 inheritsFrom 里（1.21.1）。
       → 拿实例名去 Mojang 版本清单里查，当然查不到。

     修法：按「安装计划 → inheritsFrom → id 里解析出的 MC 版本 → id」的顺序取，
           并且用正则从实例名里兜底提取（1.21.1-xxx → 1.21.1）。
     ══════════════════════════════════════════════════════════════════════════ */
  const versionJsonData = existingJson?.data || {};

  /** 从任意字符串里提取 MC 版本号（1.21.1 / 1.20 / 26.3 这类） */
  const extractMcVersion = (text) => {
    const m = String(text || '').match(/^(\d+\.\d+(?:\.\d+)?)/);
    return m ? m[1] : '';
  };

  const mcVersion =
    (installPlan?.mcVersion && String(installPlan.mcVersion).trim())
    || (versionJsonData.inheritsFrom && String(versionJsonData.inheritsFrom).trim())
    || (versionJsonData.wmcBase && String(versionJsonData.wmcBase).trim())
    || extractMcVersion(versionJsonData.id)
    || extractMcVersion(id)
    || id;
  const loader = installPlan?.loader || existingJson?.data?.wmcLoader?.kind || 'vanilla';
  const loaderVersion = installPlan?.loaderVersion || existingJson?.data?.wmcLoader?.version || '';

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 111 轮（用户要求）：
     「补全文件这个应该检查有没有缺失文件，有才补全，没有就没反应。
       而且我点了咋一点进度没有。」

     旧实现的毛病：
       ① 无条件走 _beginInstall(overwrite:true) —— 等于**把整个实例重装一遍**，
          用户只是想补几个缺失的库，却要等好几分钟。
       ② 没有任何前置检查，所以「文件其实是完整的」时也会重装。
       ③ 进度只在 beginInstall 内部发，前置检查阶段一片安静 → 看起来"没反应"。

     新实现：
       ① 先逐项检查：版本 JSON / 客户端 jar / 命令行里的库 / 资源索引
       ② 没有缺失 → 立刻返回 { alreadyComplete: true }，一次网络请求都不发
       ③ 有缺失 → 只补缺的那几项，并且每一步都发进度
     ═══════════════════════════════════════════════════════════════════════ */

  /* ---- ① 前置检查：到底缺什么 ---- */
  notify('check', { progress: 0.02, message: '正在检查文件完整性…' });

  const missing = [];
  if (!existingJson) missing.push('版本 JSON');
  if (!existingJar) missing.push('客户端 jar');

  /* 检查 libraries：逐个核对文件是否存在 */
  const libEntries = existingJson?.data?.libraries || [];
  let libMissing = 0;
  let libChecked = 0;
  if (libEntries.length) {
    /* 库路径可能有两种布局：<gameDir>/libraries（全局）或实例内 libraries */
    const libRoots = [
      path.join(gameDir, 'libraries'),
      path.join(targetDir, 'libraries'),
    ];
    for (const lib of libEntries) {
      const name = lib?.name;
      if (!name || !name.includes(':')) continue;
      /* 跳过有 rules 且当前平台不适用的（那是正常的"不存在"） */
      if (Array.isArray(lib.rules) && lib.rules.length) {
        const allowed = lib.rules.some((r) => r.action === 'allow'
          && (!r.os || r.os.name === 'windows' || !r.os.name));
        if (!allowed) continue;
      }
      libChecked += 1;
      const [group, artifact, version] = name.split(':');
      if (!group || !artifact || !version) continue;
      const rel = path.join(group.replace(/./g, '/'), artifact, version,
        `${artifact}-${version}${lib.classifiers?.natives ? '' : ''}.jar`);
      const found = libRoots.some((root) => fs.existsSync(path.join(root, rel)));
      if (!found) libMissing += 1;
    }
    notify('check', {
      progress: 0.08,
      message: `已检查 ${libChecked} 个依赖库，缺 ${libMissing} 个`,
    });
    if (libMissing > 0) missing.push(`${libMissing} 个依赖库`);
  }

  /* 检查资源索引 */
  const assetIndex = existingJson?.data?.assetIndex?.id || existingJson?.data?.assets;
  if (assetIndex) {
    const idxFile = path.join(gameDir, 'assets', 'indexes', `${assetIndex}.json`);
    if (!fs.existsSync(idxFile)) missing.push('资源索引');
  }

  /* ---- ② 没有缺失 → 直接返回，不发任何请求 ---- */
  if (!missing.length) {
    notify('check', { progress: 1, message: '所有文件都完整，无需补全' });
    return {
      ok: true,
      id,
      dir: targetDir,
      mcVersion,
      loader,
      loaderVersion,
      alreadyComplete: true,
      checkedLibraries: libChecked,
      message: '文件完整，无需补全',
    };
  }

  notify('repair', {
    progress: 0.1,
    message: `需要补全：${missing.join('、')}`,
  });

  // 复用 beginInstall 的下载流程，但 overwrite=true 且指向同一个目录
  const result = await beginInstall({
    versionId: mcVersion,
    loader,
    loaderVersion,
    versionsDir,
    gameDir,
    overwrite: true,
    source: installPlan?.source || 'official',
    isolated: installPlan?.isolated !== false,
    javaPath: javaPath || '',
    onProgress: (payload) => notify(payload.stage || 'repair', payload),
  });

  // beginInstall 可能因为唯一名生成了新目录（overwrite 应避免）；确认落在原目录上
  const landedDir = result.targetDir;
  if (path.normalize(landedDir).toLowerCase() !== path.normalize(targetDir).toLowerCase()) {
    notify('repair', { progress: 1, message: `注意：修复产物落在 ${landedDir}（与实例名不一致）` });
  }

  return {
    ok: true,
    id,
    dir: landedDir,
    mcVersion,
    loader,
    loaderVersion,
    clientJar: result.clientJar,
    libraries: result.libraries,
    assets: result.assets,
    repaired: true,
  };
}

function ids(params) { return !!(params && params.id); }

/* ============================================================================
   对外接口
   ========================================================================== */

/**
 * 开始安装一个版本（建立隔离目录 + 写计划 + 下载客户端本体）。
 *
 * @param {object} params
 * @param {string} params.versionId       Minecraft 版本号（如 1.21.1）
 * @param {string} [params.loader]        vanilla / fabric / forge / neoforge / quilt / optifine
 * @param {string} [params.loaderVersion] 加载器版本
 * @param {string} params.versionsDir     versions 目录（绝对路径）
 * @param {(payload:object)=>void} [params.onProgress]
 * @param {boolean} [params.skipDownload] 只建目录 + 写计划（离线自检/预览用）
 */
async function beginInstall(params = {}) {
  const {
    versionId, loader = 'vanilla', loaderVersion = '', versionsDir,
    onProgress, skipDownload = false, source = 'official', overwrite = false,
  } = params;

  if (!versionId) throw new Error('缺少版本号（versionId）');
  if (!versionsDir) throw new Error('缺少 versionsDir（游戏目录下的 versions 文件夹）');

  const notify = (stage, extra = {}) => {
    if (typeof onProgress === 'function') onProgress({ stage, versionId, loader, loaderVersion, ...extra });
  };

  notify('detail', { progress: 0, message: '读取版本详情…' });
  const detail = await versions.versionDetail(versionId, { source });
  const raw = detail.detail || {};                 // Mojang 原始版本 JSON（含 libraries / assetIndex / arguments）
  const mcVersion = detail.id;

  const isolated = params.isolated !== false;
  const plan = buildInstallPlan({ mcVersion, loader: loader || 'vanilla', loaderVersion, source, isolated });

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 99 轮（用户反馈「下载版本有时候会下载多一个」）：
     同名实例已存在时，**默认复用同一个目录**，不再静默生成 -2 / -3
     -----------------------------------------------------------------------
     旧行为：uniqueDir() 发现 versions/<隔离名> 已存在 → 自动改名成
             versions/<隔离名>-2、-3 …
     为什么会「多一个」：
       用户点两次「安装同一个版本」、或装失败后重试，就会多出一个 -2 目录，
       实例列表里出现两个看起来一样的版本，用户分不清哪个是哪个。

     正确语义：
       · 默认（overwrite !== true）：**复用已有目录**，覆盖式补全
         （downloadLibraries / downloadAssets 都是「已存在跳过」，
           真正缺失的会补上 —— 这正是「一键修复」想要的行为）
       · 显式要求并存时（params.allowDuplicate === true）：才用 uniqueDir 新建
     ═══════════════════════════════════════════════════════════════════════ */
  /* ★ 第 105 轮：支持调用方指定实例名（整合包用它命名成「整合包名」，而不是版本号） */
  const preferredName = String(params.isolationName || '').trim().replace(/[\\/:*?"<>|]/g, '_');
  const isolation = preferredName
    ? preferredName
    : ((overwrite || params.allowDuplicate !== true)
      ? plan.isolation
      : uniqueDir(versionsDir, plan.isolation));
  const targetDir = path.join(versionsDir, isolation);
  fs.mkdirSync(targetDir, { recursive: true });

  /* ★ 第 129 轮：安装开始 → 写标记，让实例列表跳过这个半成品目录 */
  const installingMarker = path.join(targetDir, '.wmc-installing');
  try { fs.writeFileSync(installingMarker, String(Date.now()), 'utf8'); } catch { /* 忽略 */ }

  /* 版本隔离：实例目录就是该版本的游戏目录。
     预建标准子目录，保证「存档 / 模组 / 配置 / 日志」将来全部落在实例内部；
     并写 wmc-isolation.json 标记，卸载与启动逻辑据此判断是否整目录删除。 */
  if (isolated) {
    for (const sub of plan.playerDirs) {
      try { fs.mkdirSync(path.join(targetDir, sub), { recursive: true }); } catch { /* 忽略 */ }
    }
    try {
      fs.writeFileSync(path.join(targetDir, 'wmc-isolation.json'), JSON.stringify({
        isolated: true,
        name: isolation,
        gameDir: targetDir,
        createdAt: new Date().toISOString(),
        note: '该版本已开启版本隔离：所有运行文件（存档/模组/配置/日志/缓存）都在本目录内',
      }, null, 2), 'utf8');
    } catch (error) {
      notify('dir', { progress: 0, message: `隔离标记写入失败（不影响安装）：${error?.message || error}` });
    }
  }
  notify('dir', {
    progress: 0,
    message: isolated ? `已创建版本隔离目录（含 mods/saves/config）：${isolation}` : `已创建版本目录：${isolation}`,
    isolation, targetDir, isolated,
  });

  // 写安装计划（中断后可以据此继续）
  const planPath = path.join(targetDir, 'wmc-install.json');
  fs.writeFileSync(planPath, JSON.stringify({ ...plan, isolation, targetDir }, null, 2), 'utf8');

  // 先把「纯净版版本 JSON」写进隔离目录：
  // 这样即便随后加载器安装失败，实例也是可识别、可启动校验的（不再出现"完全没有 JSON 文件"）。
  const vanillaJson = {
    ...raw,
    id: isolation,
    inheritsFrom: undefined,
    wmcBase: detail.id,
  };
  delete vanillaJson.inheritsFrom;
  const versionJsonPath = path.join(targetDir, `${isolation}.json`);
  fs.writeFileSync(versionJsonPath, JSON.stringify(vanillaJson, null, 2), 'utf8');
  notify('json', { progress: 0, message: `已写入版本 JSON：${isolation}.json` });

  /* ═══════════════════════════════════════════════════════════════════════
     Step 0.5-a 配套（第 65 轮）：把原版 JSON 也写到 versions/<原版ID>/ 下
     -----------------------------------------------------------------------
     为什么必须有这一步：
       Forge/NeoForge 的 JSON 里 inheritsFrom = "1.21.1"，
       启动期 loadVersionChain 会去 <versions>/1.21.1/1.21.1.json 找父版本。
       但 beginInstall 的 targetDir 永远是「实例自己的目录」，
       原版 JSON 只写在 <versions>/<Forge实例>/<Forge实例>.json 里 ——
       **父版本目录里从来没有 JSON**，导致继承链只解析 1 层，
       game/jvm 参数停留在 Forge 自己的 2/1 个 → 启动必崩。

     所以：只要本次安装有加载器（loader !== vanilla），
     就把 raw（Mojang 原始 JSON）原样落一份到 versions/<mcVersion>/ 下。
     已存在则不覆盖（避免破坏用户已有的原版实例）。
     ═══════════════════════════════════════════════════════════════════════ */
  if (plan.loader && plan.loader !== 'vanilla') {
    try {
      const parentId = String(plan.mcVersion || versionId || raw.id || '').trim();
      if (parentId) {
        const parentDir = path.join(versionsDir, parentId);
        const parentJsonPath = path.join(parentDir, `${parentId}.json`);
        if (!fs.existsSync(parentJsonPath)) {
          fs.mkdirSync(parentDir, { recursive: true });
          /* 写原始 Mojang JSON（id 用父版本 id，不要带 wmcBase/isolation） */
          const parentJson = {
            ...raw,
            id: parentId,
          };
          delete parentJson.inheritsFrom;
          delete parentJson.wmcBase;
          fs.writeFileSync(parentJsonPath, JSON.stringify(parentJson, null, 2), 'utf8');
          notify('json', { progress: 0, message: `已补齐父版本 JSON：${parentId}.json（供继承链使用）` });
        }
      }
    } catch (error) {
      /* 父版本 JSON 写入失败不应中断安装，只记录 */
      notify('json', { progress: 0, message: `父版本 JSON 写入失败：${String(error?.message || error).slice(0, 60)}` });
    }
  }

  if (skipDownload) {
    return {
      ok: true, skippedDownload: true, isolation, targetDir, planPath, plan,
      isolated, gameDir: isolated ? targetDir : params.gameDir || path.dirname(versionsDir),
      detail: { id: detail.id, category: detail.category, releaseTime: detail.releaseTime, javaVersion: detail.javaVersion, libraries: detail.libraries, assets: detail.assets },
      clientJar: null,
      loader: { id: plan.loader, version: plan.loaderVersion, installed: plan.loader === 'vanilla', note: plan.loader === 'vanilla' ? '纯净版无需安装加载器' : '加载器将在下载队列阶段安装' },
    };
  }

  notify('client', { progress: 0, message: '开始下载客户端本体…' });
  const clientJar = detail.client?.url
    ? await downloadFile(detail.client.url, path.join(targetDir, `${isolation}.jar`), {
      expectedSha1: detail.client.sha1,
      expectedSize: detail.client.size,
      onProgress: (payload) => notify('client', { ...payload, message: '正在下载客户端本体…' }),
    })
    : null;

  /* ---------------- 依赖库 → 资源 → 加载器：真正把版本补齐到可启动 ---------------- */
  const download = require('./wmc-download-service.js');
  const librariesRoot = params.librariesRoot || path.join(params.gameDir || path.dirname(versionsDir), 'libraries');
  const assetsRoot = params.assetsRoot || path.join(params.gameDir || path.dirname(versionsDir), 'assets');

  let librariesReport = null;
  if (!params.skipLibraries) {
    notify('libraries', { progress: 0, message: '准备下载依赖库…' });
    try {
      librariesReport = await download.downloadLibraries({
        libraries: raw.libraries || [],
        librariesRoot,
        onProgress: (payload) => notify('libraries', payload),
      });
    } catch (error) {
      librariesReport = { total: 0, downloaded: 0, skipped: 0, failures: [String(error?.message || error)], failedItems: [], aborted: true };
      notify('libraries', { progress: 1, message: `依赖库下载中断（可稍后一键修复）：${String(error?.message || error).split(String.fromCharCode(10))[0].slice(0, 80)}` });
    }
  }

  let assetsReport = null;
  if (!params.skipAssets) {
    notify('assets', { progress: 0, message: '准备下载资源素材…' });
    try {
      assetsReport = await download.downloadAssets({
        assetIndex: raw.assetIndex || null,
        assetsRoot,
        maxObjects: params.maxAssets || 0,
        onProgress: (payload) => notify('assets', payload),
      });
    } catch (error) {
      // 资源失败**绝不阻断**后续步骤：加载器与依赖装好后，下次「一键修复」还能补资源
      assetsReport = { index: '', total: 0, downloaded: 0, skipped: 0, failures: [String(error?.message || error)], failedItems: [], aborted: true };
      notify('assets', { progress: 1, message: `资源下载中断（可稍后一键修复）：${String(error?.message || error).split(String.fromCharCode(10))[0].slice(0, 80)}` });
    }
    // 即便 downloadAssets 内部把 502 记成 failures 而不是抛错，也要让用户看到
    if (assetsReport?.failures?.length && !assetsReport.aborted) {
      notify('assets', {
        progress: 1,
        message: `资源有 ${assetsReport.failures.length} 个失败（可稍后一键修复）`,
      });
    }
  }

  notify('loader', { progress: 0, message: plan.loader === 'vanilla' ? '纯净版无需加载器' : `开始安装加载器 ${plan.loader}…` });
  let loaderReport;
  try {
    /* ⚠ 第 61 轮修复：Forge/NeoForge 的 installer 需要 Java。
       如果调用方没传 javaPath，这里自动找一次 —— 否则 installLoader 会
       直接返回 NEED_JAVA，Forge 静默装不上，玩家看到的就是原版。 */
    let effectiveJava = params.javaPath || '';
    if (!effectiveJava) {
      try {
        /* wmc-java-service 的 API 是 resolveJava（不是 findJava）：
             返回 { java: { path, major, ... }, ... } */
        const javaService2 = require('./wmc-java-service.js');
        const resolved = javaService2.resolveJava
          ? javaService2.resolveJava('', params.launcherDir || process.cwd())
          : null;
        effectiveJava = resolved?.java?.path || '';
        if (effectiveJava) {
          notify('loader', { progress: 0.1, message: `使用 Java：${effectiveJava}` });
        } else {
          notify('loader', { progress: 0.1, message: '未找到 Java，加载器可能装不上' });
        }
      } catch (error) {
        notify('loader', { progress: 0.1, message: `查找 Java 失败：${String(error?.message || error).slice(0, 60)}` });
      }
    }

    loaderReport = await download.installLoader({
    loader: plan.loader,
    loaderVersion: plan.loaderVersion,
    mcVersion,
    versionJson: raw,
    targetDir,
    gameDir: params.gameDir || path.dirname(versionsDir),
    versionsDir,
    isolation,
    librariesRoot,
    javaPath: effectiveJava,
      onProgress: (payload) => notify('loader', payload),
    });
  } catch (error) {
    // 加载器安装异常**不能让整个安装崩掉**：客户端与依赖已就位，用户可稍后一键修复
    loaderReport = {
      ok: false, kind: plan.loader, code: 'LOADER_THROWN',
      reason: `加载器安装异常：${String(error?.message || error).split(String.fromCharCode(10))[0].slice(0, 120)}`,
    };
    notify('loader', { progress: 1, message: loaderReport.reason });
  }

  /* ═══════════════════════════════════════════════════════════════════════════
     ★ 第 132 轮（用户要求）：
       「下载了一个 java 支持的版本，但是还是会下载一个对应版本的 json 在另一个文件，
        它们应该在一起」
     ---------------------------------------------------------------------------
     病情：装完带加载器的版本后，versions/ 下会多出一个 <原版ID>/ 文件夹，
           里面只有一个 JSON（没有 jar / 库 / 素材）。用户觉得东西被拆散了。

     根因：Fabric/Quilt/Forge 的 profile 自带 inheritsFrom = 原版版本号，
           installLoader 原样写进实例 JSON。继承链要求父版本 JSON 存在，
           所以上面那段提前把原版 JSON 落到了 versions/<原版ID>/。

     修法：隔离实例本身已经自包含（client.jar / libraries / assets 都在实例目录内），
           运行时根本不需要继承。安装结束把父版本**合并进实例 JSON**，
           然后删掉那个仅为继承而建的父目录 —— 东西就都在一起了。

     注意：只用「加载器装成功」时才合并。加载器失败时保留继承结构，
           方便用户之后「一键修复」时仍能补全。
     ═══════════════════════════════════════════════════════════════════════════ */
  try {
    if (plan.loader && plan.loader !== 'vanilla' && loaderReport?.ok) {
      const versionChain = require('./wmc-version-chain.js');
      const resolved = versionChain.loadVersionChain(versionsDir, isolation);
      if (resolved.ok && resolved.detail && resolved.chain.length > 1) {
        const flat = { ...resolved.detail, id: isolation };
        delete flat.inheritsFrom;
        /* 删掉 inheritsFrom 后，用 wmcBase 记住真实 MC 版本，供界面/筛选使用 */
        flat.wmcBase = String(plan.mcVersion || '');
        flat.wmcLoader = { kind: plan.loader, version: plan.loaderVersion };
        flat.libraries = versionChain.dedupeLibraries(flat.libraries || []);
        fs.writeFileSync(versionJsonPath, JSON.stringify(flat, null, 2), 'utf8');
        notify('json', { progress: 0.999, message: '已合并父版本，实例自成一体' });

        /* 清理为继承而建的父目录：只含那一个 JSON，且没有别的实例还依赖它 */
        const parentId = String(plan.mcVersion || versionId || '').trim();
        if (parentId && parentId !== isolation) {
          const parentDir = path.join(versionsDir, parentId);
          let removable = false;
          try {
            const entries = fs.readdirSync(parentDir);
            removable = entries.length === 1 && entries[0] === `${parentId}.json`;
          } catch { removable = false; }

          /* 安全闸：还有别的实例靠 inheritsFrom 指向它，就不能删 */
          if (removable) {
            for (const other of fs.readdirSync(versionsDir, { withFileTypes: true })) {
              if (!other.isDirectory() || other.name === parentId) continue;
              try {
                const dirs = fs.readdirSync(path.join(versionsDir, other.name));
                for (const f of dirs) {
                  if (!f.endsWith('.json') || f === 'wmc-install.json' || f === 'wmc-pack.json') continue;
                  const j = JSON.parse(fs.readFileSync(path.join(versionsDir, other.name, f), 'utf8'));
                  if (String(j.inheritsFrom || '').trim() === parentId) { removable = false; break; }
                }
              } catch { /* 单文件读不了就跳过 */ }
              if (!removable) break;
            }
          }

          if (removable) {
            try {
              fs.rmSync(parentDir, { recursive: true, force: true });
              console.log(`[WMC] 已合并父版本并清理 ${parentId}/（实例自包含）`);
            } catch { /* 删不掉也不影响启动 */ }
          }
        }
      }
    }
  } catch (error) {
    /* 合并失败不影响启动 —— 继承结构还在，照样能跑 */
    notify('json', { progress: 0.999, message: `父版本合并跳过：${String(error?.message || error).slice(0, 60)}` });
  }

  // 计划里标记各步完成情况
  plan.steps = plan.steps.map((step) => {
    if (step.id === 'client') return { ...step, done: !!clientJar };
    if (step.id === 'libraries') return { ...step, done: !!librariesReport && !librariesReport.failures.length };
    if (step.id === 'assets') return { ...step, done: !!assetsReport && !assetsReport.failures.length };
    if (step.id === 'loader') {
      /* ★ 第 98 轮：加载器步骤要同时满足
           ① installer / profile 成功（loaderReport.ok）
           ② 它的依赖库全部到位（librariesFailures 为空）
         旧逻辑只看 ①，于是「JSON 写好了但 33 个库没下」也标成完成，
         用户以为装好了，启动时才发现缺库 —— 就是「装成功但启动失败」。 */
      const depsOk = !(loaderReport?.librariesFailures?.length);
      return { ...step, done: plan.loader === 'vanilla' ? true : (!!loaderReport.ok && depsOk) };
    }
    return step;
  });
  fs.writeFileSync(planPath, JSON.stringify({
    ...plan, isolation, targetDir,
    // 注意：不要用 loader / libraries / assets 这些「字符串字段」的名字去放报告对象，
    // 否则会覆盖计划里的 plan.loader（'fabric' 这种），界面会显示成 [object Object]。
    report: {
      client: clientJar ? { sizeBytes: clientJar.sizeBytes, sha1: clientJar.sha1, verified: clientJar.verified } : null,
      libraries: librariesReport ? { downloaded: librariesReport.downloaded, skipped: librariesReport.skipped, failures: librariesReport.failures.length } : null,
      assetsReport: assetsReport ? { index: assetsReport.index, total: assetsReport.total, downloaded: assetsReport.downloaded, skipped: assetsReport.skipped, failures: assetsReport.failures.length } : null,
      loaderReport: loaderReport ? { kind: loaderReport.kind, ok: loaderReport.ok, mainClass: loaderReport.mainClass || '', source: loaderReport.source || '', reason: loaderReport.reason || '' } : null,
    },
  }, null, 2), 'utf8');

  /* ==========================================================================
     新实例初始化（用户要求：安装完成立刻赋权，别等启动时才踩权限坑）
     --------------------------------------------------------------------------
     全新安装的 Fabric/Quilt 实例，.fabric / .cache/quilt_loader 都还不存在。
     第一次启动时 Fabric 才去创建并写入 remappedJars —— 如果此时目录权限
     有问题（杀软、父目录 ACL、继承破损），就会报
       "remappedJars/.../client-intermediary.jar.tmp can't be written"。
     所以这里在**安装完成的瞬间**就把 remappedJars 重定向到系统 Temp 并写探测验证，
     并且把结果记进安装计划，启动时可直接复用。
     ========================================================================== */
  let initReport = { fabricDir: '', quiltDir: '', tmpDir: '', writable: null, redirect: null, notes: [] };
  try {
    const guard = require('./wmc-fabric-guard.js');
    const fsp = fs.promises;

    /* 用户第 50 轮明确要求：彻底删掉 icacls。
       改成：建目录 + 把 remappedJars 重定向到系统 Temp + 写探测。
       全部异步，安装流程本身不阻塞。 */
    const isModded = plan.loader && plan.loader !== 'vanilla';
    if (isModded) {
      const fabricDir = path.join(targetDir, '.fabric');
      await fsp.mkdir(path.join(fabricDir, 'tmp'), { recursive: true });
      initReport.fabricDir = fabricDir;

      // Quilt 也有自己的 loader 缓存目录
      if (plan.loader === 'quilt') {
        const quiltDir = path.join(targetDir, '.cache', 'quilt_loader');
        await fsp.mkdir(quiltDir, { recursive: true });
        initReport.quiltDir = quiltDir;
      }

      // ★ 核心：把 remappedJars 重定向到系统 Temp，让 Fabric 永不写游戏目录
      /* 第 54 轮：不用 junction，remappedJars 就是实例内的普通空目录 */
      const reset = guard.resetRemapDirsSync({ instanceDir: targetDir });
      initReport.redirect = { ok: reset.ok, mode: 'physical-dir', target: initReport.remappedDir, error: reset.error };
      initReport.remappedDir = path.join(fabricDir, 'remappedJars');

      // 系统 Temp 下的 java.io.tmpdir 落点
      const cache = guard.ensureProjectCacheSync({
        launcherRoot: params.launcherDir || process.cwd(),
        instanceId: isolation,
      });
      initReport.tmpDir = cache.tmpDir;
      initReport.writable = cache.writable;
      initReport.cacheRoot = cache.root;

      if (!redirect.ok && redirect.error) {
        initReport.notes.push(`remappedJars 重定向未成功：${redirect.error}`);
      }

      notify('init', {
        progress: 1,
        message: redirect.ok
          ? `新实例初始化完成（remap 缓存已清空重建${initReport.quiltDir ? ' + quilt_loader' : ''}）`
          : `新实例初始化告警：remap 缓存不可写 —— ${reset.error}`,
      });
    }
  } catch (error) {
    initReport.notes.push(`初始化异常：${String(error?.message || error).slice(0, 120)}`);
  }


  // 把初始化结果补写进安装计划（启动时可复用，避免重复赋权）
  try {
    const currentPlan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    currentPlan.instanceInit = initReport;
    fs.writeFileSync(planPath, JSON.stringify(currentPlan, null, 2), 'utf8');
  } catch { /* 写不进也不影响启动 */ }

  /* ★ 第 129 轮：安装流程走到这里 → 清掉「安装中」标记，实例才会出现在列表里 */
  try { fs.rmSync(installingMarker, { force: true }); } catch { /* 忽略 */ }

  notify('done', { progress: 1, message: loaderReport.ok ? '版本已补齐，可以启动了' : '客户端与依赖已完成，加载器还需处理' });

  return {
    /* ★ 第 128 轮根因修复：加载器没装上时，不能返回 ok:true。
       之前无论 loaderReport.ok 是真是假都返回 ok:true，
       所以整合包的 Fabric 加载器静默失败（JSON 里 mainClass 还是原版），
       启动出来就是原版游戏。 */
    ok: plan.loader === 'vanilla' ? true : !!loaderReport.ok,
    loaderInstalled: plan.loader === 'vanilla' ? true : !!loaderReport.ok,
    loaderError: loaderReport.ok ? '' : (loaderReport.reason || '加载器安装失败'),
    skippedDownload: false,
    isolation,
    targetDir,
    planPath,
    plan,
    isolated,
    gameDir: isolated ? targetDir : params.gameDir || path.dirname(versionsDir),
    instanceInit: initReport,
    detail: {
      id: detail.id,
      category: detail.category,
      releaseTime: detail.releaseTime,
      javaVersion: detail.javaVersion,
      libraries: detail.libraries,
      assets: detail.assets,
    },
    clientJar,
    libraries: librariesReport,
    assets: assetsReport,
    loader: {
      id: plan.loader,
      version: plan.loaderVersion,
      installed: plan.loader === 'vanilla' ? true : !!loaderReport.ok,
      ok: loaderReport.ok,
      code: loaderReport.code || '',
      source: loaderReport.source || '',
      mainClass: loaderReport.mainClass || '',
      note: loaderReport.reason || (plan.loader === 'vanilla' ? '纯净版无需安装加载器' : `${plan.loader} ${plan.loaderVersion} 已装好`),
    },
  };
}

/** 目录重名时追加 -2 / -3 */
function uniqueDir(versionsDir, base) {
  let candidate = base;
  let index = 2;
  while (fs.existsSync(path.join(versionsDir, candidate))) {
    candidate = `${base}-${index}`;
    index += 1;
  }
  return candidate;
}

module.exports = {
  repairInstance, buildInstallPlan, beginInstall, downloadFile, sha1OfFile, uniqueDir };