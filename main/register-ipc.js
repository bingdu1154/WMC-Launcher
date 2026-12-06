/**
 * WMC 启动器 · 主进程 IPC 注册（生产实现）
 * ---------------------------------------------------------------------------
 * 架构底线：
 *   · 网络请求（版本清单 / 版本详情）只在主进程发起；
 *   · 文件读取与解压（ZIP / 整合包）只在主进程做；
 *   · 渲染进程一律通过 ipcRenderer.invoke 拿结构化结果，不接触 fs / http。
 *
 * 用法（主进程 app.whenReady() 之后调一次）：
 *   const { registerWmcIpc } = require('./register-ipc.js');
 *   registerWmcIpc({
 *     // 下面这些是可选的「你现有模块」注入点，不传就用内置默认实现
 *     configStore, catalog, javaDetector, downloader, sources, accounts, launcher,
 *     // 必需：游戏目录（用于 versions/ saves 的落盘位置）
 *     gameDir: path.join(app.getPath('userData'), '.minecraft'),
 *   });
 */
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { ipcMain, dialog, shell, app, BrowserWindow, clipboard, session } = require('electron');

const versions = require('./wmc-version-service.js');
const modpack = require('./wmc-modpack-service.js');
const loaderService = require('./wmc-loader-service.js');
const installService = require('./wmc-install-service.js');
const instances = require('./wmc-instance-service.js');
const javaService = require('./wmc-java-service.js');
const downloadService = require('./wmc-download-service.js');
const httpCore = require('./wmc-http.js');
const msAuth = require('./wmc-microsoft-auth.js');
const offlineAcc = require('./wmc-offline-account.js');
const catalogService = require('./wmc-catalog-service.js');
const saveService = require('./wmc-save-service.js');
const mrpackInstaller = require('./wmc-mrpack-installer.js');
const instanceSettings = require('./wmc-instance-settings.js');
const runningRegistry = require('./wmc-running-registry.js');
const instanceExport = require('./wmc-instance-export.js');
const launchScript = require('./wmc-launch-script.js');
const os = require('node:os');

/** 账号记录 → 渲染层可见的字段（**绝不**把 accessToken / refreshToken 发给页面） */
function toPublicAccount(account) {
  if (!account) return null;
  return {
    id: account.id,
    name: account.name,
    type: account.type || 'msa',
    typeLabel: account.typeLabel || (account.type === 'msa' ? '正版登录' : '离线登录'),
    online: account.type === 'msa',
    uuid: account.uuid || '',
    uuidDashed: account.uuidDashed || '',
    avatarGlyph: account.avatarGlyph || String(account.name || 'W').charAt(0).toUpperCase(),
    skinModel: String(account.skinVariant || 'CLASSIC').toLowerCase(),
    skinUrl: account.skinUrl || null,
    capeUrl: account.capeUrl || null,
    needsRelogin: !!account.needsRelogin,
    updatedAt: account.updatedAt || '',
  };
}

/** 通道名集中在这里，preload 侧保持一一对应（自检脚本会核对两边） */
const CHANNELS = {
  configGet: 'wmc:config:get',
  configPatch: 'wmc:config:patch',
  sourcesList: 'wmc:sources:list',
  sourcesTest: 'wmc:sources:test',
  javaList: 'wmc:java:list',
  systemInfo: 'wmc:system:info',
  /* [第 141 轮] 反馈：真实写盘 + 环境诊断 */
  feedbackInfo: 'wmc:feedback:info',
  feedbackSave: 'wmc:feedback:save',
  feedbackCopy: 'wmc:feedback:copy',
  feedbackSubmit: 'wmc:feedback:submit',
  feedbackIssues: 'wmc:feedback:issues',
  feedbackList: 'wmc:feedback:list',
  feedbackOpenDir: 'wmc:feedback:open-dir',
  catalogCategories: 'wmc:catalog:categories',
  catalogSearch: 'wmc:catalog:search',
  catalogVersions: 'wmc:catalog:versions',
  catalogDetail: 'wmc:catalog:detail',
  catalogSourceOptions: 'wmc:catalog:source-options',
  catalogInstall: 'wmc:catalog:install',
  catalogTarget: 'wmc:catalog:target',
  catalogDeps: 'wmc:catalog:deps',
  catalogFileDeps: 'wmc:catalog:file-deps',
  diagLog: 'wmc:diag:log',
  catalogProgress: 'wmc:catalog:progress',
  /* 存档管理 */
  savesList: 'wmc:saves:list',
  savesBackups: 'wmc:saves:backups',
  savesBackup: 'wmc:saves:backup',
  savesImport: 'wmc:saves:import',
  savesDelete: 'wmc:saves:delete',
  savesReveal: 'wmc:saves:reveal',
  backgroundPick: 'wmc:background:pick',
  backgroundPanorama: 'wmc:background:panorama',
  savesLaunch: 'wmc:saves:launch',
  pickDirectory: 'wmc:shell:pick-directory',
  openPath: 'wmc:shell:open',
  openUrl: 'wmc:shell:open-url',
  toolsPickDir: 'wmc:tools:pick-dir',
  toolsDownload: 'wmc:tools:download',
  toolsDownloadProgress: 'wmc:tools:download:progress',
  toolsFavicon: 'wmc:tools:favicon',
  memoryInfo: 'wmc:mem:info',
  memoryOptimize: 'wmc:mem:optimize',
  memoryOptimizeElevated: 'wmc:mem:optimize-elevated',
  memRelaunchAdmin: 'wmc:mem:relaunch-admin',
  memIsAdmin: 'wmc:mem:is-admin',
  downloadStart: 'wmc:download:start',
  downloadCancel: 'wmc:download:cancel',
  downloadProgress: 'wmc:download:progress',
  windowMinimize: 'wmc:window:minimize',
  windowMaximize: 'wmc:window:maximize',
  windowClose: 'wmc:window:close',
  windowPrefs: 'wmc:window:prefs',
  launchGame: 'wmc:game:launch',
  /* Step 2：Java 进程实时输出（主 → 渲染，单向推送） */
  javaLog: 'wmc:java-log',
  accountGet: 'wmc:account:get',
  /* 微软正版登录（设备代码流）：
     login-start → 拿 user_code 给前端显示
     login-poll  → 前端等用户授权，主进程轮询到令牌后跑完 Xbox 链
     login-cancel→ 用户放弃 */
  accountLoginStart: 'wmc:account:login-start',
  accountLoginPoll: 'wmc:account:login-poll',
  accountLoginCancel: 'wmc:account:login-cancel',
  accountList: 'wmc:account:list',
  accountSwitch: 'wmc:account:switch',
  accountLogout: 'wmc:account:logout',
  accountRefresh: 'wmc:account:refresh',
  /* 离线账号：4 个名字槽位，可增删改；正版离线随时切换 */
  accountOfflineSlots: 'wmc:account:offline-slots',
  accountOfflineSave: 'wmc:account:offline-save',
  accountOfflineRemove: 'wmc:account:offline-remove',
  accountOfflinePickSkin: 'wmc:account:offline-pick-skin',
  accountOfflineClearSkin: 'wmc:account:offline-clear-skin',
  /* 切换账号（正版 ↔ 离线槽位） */
  accountUseOffline: 'wmc:account:use-offline',
  accountUsePremium: 'wmc:account:use-premium',
  /* 正版账号资料操作（改名 / 修改密码 / 兑换 CDKEY / 保存皮肤） */
  accountProfileAction: 'wmc:account:profile-action',
  worldsRecent: 'wmc:worlds:recent',
  // ---- 本次新增：版本清单 与 整合包拖拽安装 ----
  versionsList: 'wmc:versions:list',
  versionsLatest: 'wmc:versions:latest',
  versionsDetail: 'wmc:versions:detail',
  versionsSources: 'wmc:versions:sources',
  modpackInspect: 'wmc:modpack:inspect',
  modpackInstall: 'wmc:modpack:install',
  modpackPick: 'wmc:modpack:pick',
  // ---- 本次新增：加载器清单/版本 + 版本安装 ----
  loadersCatalog: 'wmc:loaders:catalog',
  loadersVersions: 'wmc:loaders:versions',
  installBegin: 'wmc:install:begin',
  installProgress: 'wmc:install:progress',
  maintenanceClean: 'wmc:maintenance:clean',
  httpInfo: 'wmc:http:info',
  maintenanceCleaned: 'wmc:maintenance:cleaned',
  // ---- 本次新增：版本实例（列表 / 重命名 / 打开目录） ----
  instancesList: 'wmc:instances:list',
  instancesRename: 'wmc:instances:rename',
  instancesReveal: 'wmc:instances:reveal',
  instancesRemove: 'wmc:instances:remove',
  instancesRepair: 'wmc:instances:repair',
  instancesStop: 'wmc:instances:stop',
  instancesRunning: 'wmc:instances:running',
  /* 单个实例的独立设置（第 106 轮） */
  instanceSettingsGet: 'wmc:instance:settings-get',
  instanceSettingsPatch: 'wmc:instance:settings-patch',
  instanceResources: 'wmc:instance:resources',
  instanceOpenFolder: 'wmc:instance:open-folder',
  instanceExport: 'wmc:instance:export',
  instanceExportItems: 'wmc:instance:export-items',
  /* 第 111 轮新增 */
  instanceOptions: 'wmc:instance:options',
  instancePickIcon: 'wmc:instance:pick-icon',
  instanceExportLaunchScript: 'wmc:instance:export-launch-script',
  instanceRepair: 'wmc:instance:repair',
  instanceFiles: 'wmc:instance:files',
  instanceToggleFile: 'wmc:instance:toggle-file',
  instanceDeleteFiles: 'wmc:instance:delete-files',
  instanceCopyFiles: 'wmc:instance:copy-files',
  instanceRevealFile: 'wmc:instance:reveal-file',
  instanceModPage: 'wmc:instance:mod-page',
  instanceCheckUpdates: 'wmc:instance:check-updates',
  instanceUpdateMods: 'wmc:instance:update-mods',
  instanceInstallModFromFile: 'wmc:instance:install-mod-from-file',
  instanceSaveDetail: 'wmc:instance:save-detail',
  instanceModify: 'wmc:instance:modify',
  instanceLoaderVersions: 'wmc:instance:loader-versions',
  instanceExportPackOptions: 'wmc:instance:export-pack-options',
  instanceMcVersions: 'wmc:instance:mc-versions',
  trashList: 'wmc:trash:list',
  trashRestore: 'wmc:trash:restore',
  trashEmpty: 'wmc:trash:empty',
  // ---- Java（真实检测与下载到启动器 runtime） ----
  javaDownload: 'wmc:java:download',
  javaPick: 'wmc:java:pick',
  javaProgress: 'wmc:java:progress',

  /* ★ 第 133 轮：启动器自更新 */
  updateCheck: 'wmc:update:check',
  updateDownload: 'wmc:update:download',
  updateApply: 'wmc:update:apply',
  updateSourceGet: 'wmc:update:source-get',
  updateSourceSet: 'wmc:update:source-set',
  updateProgress: 'wmc:update:progress',
  updatePendingSet: 'wmc:update:pending-set',
  updatePendingClear: 'wmc:update:pending-clear',

  /* ★ 第 137 轮：陶瓦联机（Terracotta HTTP API） */
  terracottaEnsure: 'wmc:terracotta:ensure',
  terracottaState: 'wmc:terracotta:state',
  terracottaIde: 'wmc:terracotta:ide',
  terracottaHost: 'wmc:terracotta:host',
  terracottaJoin: 'wmc:terracotta:join',
  terracottaShutdown: 'wmc:terracotta:shutdown',
  terracottaLocate: 'wmc:terracotta:locate',
  terracottaSetPath: 'wmc:terracotta:set-path',
  terracottaProgress: 'wmc:terracotta:progress',
  terracottaPick: 'wmc:terracotta:pick',
  terracottaLatest: 'wmc:terracotta:latest',
  terracottaDownload: 'wmc:terracotta:download',
  terracottaRemoveCore: 'wmc:terracotta:remove-core',
};

const DEFAULT_SOURCES = [
  { value: 'auto', label: '智能选择', desc: '自动测速' },
  { value: 'bmclapi', label: 'BMCLAPI 镜像', desc: '国内推荐' },
  { value: 'official', label: '官方源', desc: 'Mojang' },
];

/* ══════════════════════════════════════════════════════════════════════════
   ★ 第 133 轮：启动器真实版本号
   -------------------------------------------------------------------------
   不能用 app.getVersion() 直接当启动器版本 —— 未打包运行时它返回的是
   **Electron 自己的版本**（45.2.1），界面上显示成「WMC v45.2.1」明显是假的。
   这里统一读 package.json 的 version 字段。
   ══════════════════════════════════════════════════════════════════════════ */
function launcherVersion() {
  try { return String(require('../package.json').version || '').trim(); } catch { /* 继续 */ }
  try { return String(app.getVersion() || '').trim(); } catch { return ''; }
}

function defaultConfig(extra = {}) {
  return {
    javaPath: '',
    maxMemoryMb: 4096,
    jvmPreset: 'balanced',   // none | balanced | performance
    minMemoryMb: 1024,
    downloadSource: 'auto',
    downloadThreads: 8,
    // 下载引擎：UA 档位（pcl2=对国内镜像友好 / browser=标准浏览器 UA），同域并发上限
    userAgentMode: 'pcl2',
    hostConcurrency: 4,
    // 离线账号解锁：挂载 authlib-injector（避免被降级成 Demo，恢复多人游戏）
    // 离线解锁：authServer 为空 = 不注入（指向 localhost 会让 authlib 连不上而报错）
    // 需要皮肤站时填真实地址，例如 https://littleskin.cn/api/yggdrasil
    authlibEnabled: true,
    authServer: '',
    gameDir: '',
    verifyDownloads: true,
    // 逻辑底线：没有检测到版本时保持空值，界面显示「没有版本」
    lastVersionId: '',
    versionIsolation: true,
    hideLauncherOnLaunch: false,
    theme: 'paper',
    /* 陶瓦联机的可执行文件路径（留空则在 terracotta/ 目录里自动找） */
    terracottaPath: '',
    /* 反馈站地址（留空 = 只保存本地，不联网提交） */
    /* GitHub 仓库（owner/repo）：反馈走 Issues，下载走 Releases。
       填了默认值，开箱即用；用户在「更新源」里填别的会覆盖它。 */
    githubRepo: 'bingdu1154/WMC-Launcher',
    ...extra,
  };
}

/* ============================================================================
   读写「某世界的 level.dat 时间」等小工具
   ========================================================================== */

function readSaves(gameDir, limit = 3) {
  const savesDir = path.join(gameDir, 'saves');
  if (!fs.existsSync(savesDir)) return [];
  return fs.readdirSync(savesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((dir) => {
      const full = path.join(savesDir, dir.name);
      let lastPlayedMs = 0;
      let sizeBytes = 0;
      try {
        const stat = fs.statSync(full);
        lastPlayedMs = stat.mtimeMs;
      } catch { /* 忽略 */ }
      try {
        // 粗略估算世界体积（level.dat + region）
        sizeBytes = dirSize(full);
      } catch { /* 忽略 */ }
      return {
        name: dir.name,
        dir: full,
        lastPlayed: new Date(lastPlayedMs).toLocaleString('zh-CN'),
        lastPlayedMs,
        sizeBytes,
        version: '',           // 真实版本号要读 level.dat（NBT），留给「存档管理」页做
      };
    })
    .sort((a, b) => b.lastPlayedMs - a.lastPlayedMs)
    .slice(0, limit);
}

function dirSize(dir, depth = 2) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) {
        if (depth > 0) total += dirSize(full, depth - 1);
      } else {
        total += fs.statSync(full).size;
      }
    } catch { /* 忽略不可读项 */ }
  }
  return total;
}

/* ============================================================================
   注册
   ========================================================================== */

function registerWmcIpc(deps = {}) {
  const logger = deps.logger || console;
  /* 启动器所在目录：runtime/（自带 Java）与实际运行时都放这里，绝不写系统目录。
     ★ 第 185 轮修复（用户实测 ENOTDIR）：
       打包后 app.getAppPath() 返回的是 **...esourcespp.asar 这个文件**，
       在它下面建 .wmc-cache 会被系统当「父级不是目录」直接拒绝，
       报错 ENOTDIR, not a directory。之前还把这个错怪到杀毒/C 盘上，误导用户。
       正确做法：打包运行时用 exe 所在目录（绿色版解压位置），开发态才用 app 目录。 */
  const isInsideAsar = (p) => /\.asar([\/]|$)/i.test(String(p || ''));
  const launcherDir = (() => {
    if (deps.launcherDir) return deps.launcherDir;
    const appPath = app.getAppPath();
    if (app.isPackaged || isInsideAsar(appPath)) return path.dirname(process.execPath);
    return appPath;
  })();
  /* ★ 第 95 轮：游戏目录兜底不再用 userData
     （旧写法 path.join(app.getPath('userData'), '.minecraft') 会让游戏数据
      落到 C:\Users\<user>\AppData\Roaming\WMC\.minecraft，
      绿色版语义应该是「全部在启动器文件夹里」） */
  const gameDir = deps.gameDir || path.join(launcherDir, '.wmc-game');
  const versionsDir = path.join(gameDir, 'versions');
  /* 账号文件落在用户数据目录。main.js 已把 userData 固定到 <ROOT>/.wmc-profile，
     所以这里拿到的就是启动器目录内的路径；万一没固定成功也只会落在启动器目录附近。 */
  const userDataDir = deps.userDataDir || (() => {
    try { return app.getPath('userData'); } catch { return path.join(launcherDir, '.wmc-profile'); }
  })();
  let config = defaultConfig({ gameDir, ...deps.initialConfig });
  // 把配置里的下载引擎参数应用到 HTTP 内核（UA 档位 / 同域并发）
  try {
    httpCore.setUserAgentMode(config.userAgentMode || 'pcl2');
    httpCore.setDefaultHostLimit(config.hostConcurrency || 4);
  } catch { /* 配置异常不影响启动 */ }

  const handle = (channel, fn) => {
    ipcMain.removeHandler(channel);            // 允许热重载时重复注册
    ipcMain.handle(channel, async (event, payload) => {
      try {
        return await fn(event, payload);
      } catch (error) {
        logger.error?.(`[wmc] ${channel} 失败：`, error);
        // 统一成可读错误，渲染层直接展示
        throw new Error(String(error?.message || error));
      }
    });
  };

  /* ------------------------------ 版本清单（真实网络） ------------------------------ */
  // 下拉框分类：release / snapshot / old / fools
  handle(CHANNELS.versionsList, (_event, params = {}) => versions.listVersions({
    source: params.source || 'official',
    category: params.category || 'release',
    query: params.query || '',
    limit: params.limit || 0,
    force: !!params.force,
  }));

  handle(CHANNELS.versionsLatest, (_event, params = {}) => versions.latestVersion({
    source: params.source || 'official',
    category: params.category || 'release',
  }));

  handle(CHANNELS.versionsDetail, (_event, params = {}) => versions.versionDetail(params.id, {
    source: params.source || 'official',
  }));

  handle(CHANNELS.versionsSources, () => versions.sources());

  /* ------------------------------ 加载器（安装面板第一步/第二步） ------------------------------ */
  handle(CHANNELS.loadersCatalog, () => loaderService.catalog());

  handle(CHANNELS.loadersVersions, (_event, params = {}) => loaderService.listLoaderVersions({
    loader: params.loader,
    mcVersion: params.mcVersion,
    limit: params.limit,
    force: !!params.force,
  }));

  /* ------------------------------ 版本安装（建隔离目录 + 计划 + 客户端本体） ------------------------------ */
  handle(CHANNELS.installBegin, async (event, params = {}) => {
    const sender = event.sender;
    const onProgress = (payload) => {
      if (!sender.isDestroyed()) sender.send(CHANNELS.installProgress, payload);
    };
    return installService.beginInstall({
      versionId: params.versionId,
      loader: params.loader || 'vanilla',
      loaderVersion: params.loaderVersion || '',
      overwrite: !!params.overwrite,
      // 版本隔离：默认按配置（config.versionIsolation，默认 true）
      isolated: params.isolated ?? (config.versionIsolation !== false),
      skipDownload: !!params.skipDownload,
      skipLibraries: !!params.skipLibraries,
      skipAssets: !!params.skipAssets,
      maxAssets: Number(params.maxAssets) || 0,
      source: params.source || 'official',
      // 选了 BMCLAPI/智能 就优先走镜像；官方源则先官方失败再回退镜像
      preferMirror: params.preferMirror ?? (config.downloadSource === 'bmclapi'),
      versionsDir: params.versionsDir || versionsDir,
      gameDir,
      launcherDir,
      javaPath: params.javaPath || config.javaPath || '',
      onProgress,
    });
  });

  /* ------------------------------ 维护：清理残留下载（.tmp / 残缺目录） ------------------------------ */
  const runCleanup = (extraRoots = []) => downloadService.cleanAbandonedDownloads({
    roots: [gameDir, versionsDir, path.join(launcherDir, 'runtime'), ...extraRoots],
  });

  handle(CHANNELS.maintenanceClean, () => runCleanup());

  /* ------------------------------ 下载内核状态（UA 档位 / 源熔断 / 并发） ------------------------------ */
  handle(CHANNELS.httpInfo, () => ({
    userAgentModes: httpCore.userAgentModes(),
    currentMode: httpCore.getUserAgentMode(),
    userAgent: httpCore.headersFor('https://example.invalid')['user-agent'],
    hostLimit: httpCore.getDefaultHostLimit(),
    sources: httpCore.sourceStats(),
    retryable: [...httpCore.RETRYABLE],
    breaker: { threshold: httpCore.BREAKER_THRESHOLD, cooldownMs: httpCore.BREAKER_COOLDOWN_MS },
  }));

  /* ------------------------------ 整合包拖拽安装 ------------------------------ */
  // 1) 识别（只读）
  handle(CHANNELS.modpackInspect, (_event, { filePath } = {}) => {
    if (!filePath) throw new Error('缺少文件路径');
    return modpack.inspectPack(filePath);
  });

  // 2) 安装：解压进 versions/<隔离名>/ 并写 wmc-pack.json
  handle(CHANNELS.modpackInstall, (_event, params = {}) => modpack.installPack({
    filePath: params.filePath,
    name: params.name,
    overwrite: !!params.overwrite,
    dryRun: !!params.dryRun,
    versionsDir: params.versionsDir || versionsDir,
  }));

  // 3) 兜底入口：从菜单选压缩包（拖拽之外的第二条路）
  handle(CHANNELS.modpackPick, async () => {
    const result = await dialog.showOpenDialog({
      title: '选择整合包',
      properties: ['openFile'],
      filters: [{ name: '整合包', extensions: ['zip', 'mrpack'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return { filePath: result.filePaths[0], report: modpack.inspectPack(result.filePaths[0]) };
  });

  /* ------------------------------ 存档 / 系统 / 账号等（沿用原有契约） ------------------------------ */
  handle(CHANNELS.worldsRecent, (_event, { limit = 3 } = {}) => {
    if (deps.worlds?.recent) return deps.worlds.recent({ limit });
    return readSaves(config.gameDir || gameDir, limit);
  });

  handle(CHANNELS.configGet, async () => {
    if (deps.configStore?.get) return deps.configStore.get();
    return config;
  });

  handle(CHANNELS.configPatch, async (_event, patch = {}) => {
    if (deps.configStore?.patch) return deps.configStore.patch(patch);
    config = { ...config, ...patch };
    // 运行期改 UA / 并发要立刻生效
    if (patch.userAgentMode) httpCore.setUserAgentMode(patch.userAgentMode);
    if (patch.hostConcurrency) httpCore.setDefaultHostLimit(patch.hostConcurrency);
    return config;
  });

  handle(CHANNELS.sourcesList, async () => (deps.sources?.list ? deps.sources.list() : DEFAULT_SOURCES));

  handle(CHANNELS.sourcesTest, async () => {
    if (deps.sources?.test) return deps.sources.test();
    // 真实测速：对两个官方镜像各发一次请求，量一下延迟
    const targets = [
      { value: 'bmclapi', label: 'BMCLAPI 镜像', url: 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json' },
      { value: 'official', label: '官方源', url: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json' },
    ];
    return Promise.all(targets.map(async (t) => {
      const started = Date.now();
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(t.url, { redirect: 'follow', signal: controller.signal, method: 'GET', headers: downloadService.HEADERS });
        clearTimeout(timer);
        return { value: t.value, label: t.label, latencyMs: res.ok ? Date.now() - started : -1 };
      } catch {
        return { value: t.value, label: t.label, latencyMs: -1 };
      }
    }));
  });

  handle(CHANNELS.javaList, async (_event, { refresh } = {}) => {
    if (deps.javaDetector?.list) return deps.javaDetector.list({ refresh: !!refresh });
    return javaService.listJava({
      launcherDir,
      configJavaPath: config.javaPath,
      needMajor: Number(deps.needJavaMajor) || 0,
    });
  });

  /* ------------------------------ Java：真实下载到启动器 runtime（不写系统） ------------------------------ */
  /* ══════════════════════════════════════════════════════════════════════════
     ★ 第 133 轮（用户要求）：「在关于里面加个检测更新，检测到新版本自动下载更新」
     -------------------------------------------------------------------------
     全部是真实实现：
       · 当前版本 = app.getVersion()（package.json 的 version）
       · 新版本信息来自真实清单（用户填的地址，或启动器目录的 update.json）
       · 没配置更新源时如实返回 configured:false，绝不伪造「已是最新」
       · 下载后校验 sha256 / 体积，校验失败就丢弃
     ══════════════════════════════════════════════════════════════════════════ */
  const updateService = require('./wmc-update-service.js');
  const updateCtx = (event) => ({
    launcherDir,
    userDataDir,
    currentVersion: launcherVersion(),
    /* 打包态决定更新方式：asar 锁定 → 只能跑安装器 */
    packaged: (() => { try { return app.isPackaged === true; } catch { return false; } })(),
    sender: event?.sender,
  });

  handle(CHANNELS.updateSourceGet, async () => {
    const src = updateService.getSource(userDataDir);
    return {
      ...src,
      modes: updateService.UPDATE_MODES,
      packaged: (() => { try { return app.isPackaged === true; } catch { return false; } })(),
      defaultLocalPath: path.join(launcherDir, 'update.json'),
      hasLocalManifest: fs.existsSync(path.join(launcherDir, 'update.json')),
      pending: updateService.getPending(userDataDir, launcherVersion()),
    };
  });

  handle(CHANNELS.updateSourceSet, async (_event, payload = {}) => {
    /* 兼容老调用：只传字符串时当作 url */
    const patch = typeof payload === 'string' ? { url: payload } : (payload || {});
    const r = updateService.setSource(userDataDir, patch);
    return { ...r };
  });

  handle(CHANNELS.updateCheck, async (event) => {
    const ctx = updateCtx(event);
    return updateService.check(ctx);
  });

  handle(CHANNELS.updateDownload, async (event) => {
    const ctx = updateCtx(event);
    const sender = ctx.sender;
    const onProgress = (payload) => {
      try { if (sender && !sender.isDestroyed()) sender.send(CHANNELS.updateProgress, payload); } catch { /* 忽略 */ }
    };
    return updateService.download({ ...ctx, onProgress });
  });

  handle(CHANNELS.updateApply, async (event, { packagePath, zipPath, version, assetKind } = {}) => {
    const ctx = updateCtx(event);
    const sender = ctx.sender;
    const onProgress = (payload) => {
      try { if (sender && !sender.isDestroyed()) sender.send(CHANNELS.updateProgress, payload); } catch { /* 忽略 */ }
    };
    const result = await updateService.apply({
      ...ctx,
      packagePath: packagePath || zipPath || '',
      version,
      assetKind,
      onProgress,
    });
    /* ★ 安装器已启动 → 本进程必须退出，文件锁才会释放（等价 PCL2 的 Environment.Exit） */
    if (result.ok && result.action === 'installer-launched') {
      setTimeout(() => { try { app.quit(); } catch { /* 忽略 */ } }, 400);
    }
    return result;
  });

  /* 标记「下次退出时安装」—— 对应 PCL2 的 IsUpdateWaitingRestart */
  handle(CHANNELS.updatePendingSet, async (_event, { packagePath, version, assetKind } = {}) => {
    const ok = updateService.setPending(userDataDir, { packagePath, version, assetKind });
    return { ok, pending: updateService.getPending(userDataDir, launcherVersion()) };
  });

  handle(CHANNELS.updatePendingClear, async () => {
    updateService.clearPending(userDataDir);
    return { ok: true };
  });

  /* ══════════════════════════════════════════════════════════════════════════
     ★ 第 137 轮：陶瓦联机（Terracotta）接入
     -------------------------------------------------------------------------
     严格按官方 HTTP API 文档实现（sites/docs/http-api.md）。
     许可：AGPL 例外条款第 2 条 —— 仅通过 HTTP API 交互、不打包其二进制，
     且在界面显著位置标明版权。UI 页脚有对应声明。
     ══════════════════════════════════════════════════════════════════════════ */
  const terracotta = require('./wmc-terracotta-service.js');
  const feedbackService = require('./wmc-feedback-service.js');
const terracottaDl = require('./wmc-terracotta-download');
  /* 记住端口：UI 轮询时复用，避免每次 ensure 都重新探测 */
  let terracottaPort = 0;

  const tcCtx = () => ({ launcherDir, userDataDir, exePath: String(config.terracottaPath || '') });

  /* [第 148 轮] 陶瓦联机的路径必须落盘。
     旧实现只写内存：config = { ...config, terracottaPath }，
     没有 configStore.patch —— 重启后 terracottaPath 变回空串，
     用户下次打开又提示「要下载核心」，实测就是这个原因。 */
  const saveConfigKey = async (patch) => {
    config = { ...config, ...patch };
    try {
      if (deps.configStore?.patch) await deps.configStore.patch(patch);
    } catch { /* 落盘失败不影响本次使用 */ }
  };

  handle(CHANNELS.terracottaLocate, async () => {
    const loc = terracotta.locateExecutable(tcCtx());
    return {
      found: loc.found,
      path: loc.path || String(config.terracottaPath || ''),
      searched: loc.searched,
      running: Boolean(terracottaPort),
      lockPort: terracotta.readLockPort(),
    };
  });

  handle(CHANNELS.terracottaSetPath, async (_event, { path: exePath } = {}) => {
    const clean = String(exePath || '').trim();
    await saveConfigKey({ terracottaPath: clean });
    const loc = terracotta.locateExecutable({ ...tcCtx(), exePath: clean });
    return { ok: true, found: loc.found, path: loc.path };
  });

  /** 选择 terracotta.exe（Windows 原生打开框） */
  handle(CHANNELS.terracottaPick, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    const picked = await dialog.showOpenDialog(win, {
      title: '选择陶瓦联机 terracotta.exe',
      buttonLabel: '使用这个程序',
      filters: [{ name: '可执行文件', extensions: ['exe'] }, { name: '所有文件', extensions: ['*'] }],
      properties: ['openFile'],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, cancelled: true };
    const chosen = picked.filePaths[0];
    await saveConfigKey({ terracottaPath: chosen });
    const loc = terracotta.locateExecutable({ ...tcCtx(), exePath: chosen });
    return { ok: true, found: loc.found, path: loc.path || chosen };
  });
  /** 查询陶瓦联机最新版本（不下载） */
  handle(CHANNELS.terracottaLatest, async () => {
    const r = await terracottaDl.fetchLatest();
    return {
      ok: r.ok,
      version: r.version,
      tag: r.tag,
      source: r.source,
      assetName: r.asset?.name || '',
      assetSize: r.asset?.size || 0,
      reason: r.reason,
      installed: Boolean(terracottaDl.installedExe(userDataDir)),
      installInfo: terracottaDl.readInstallInfo(userDataDir),
    };
  });

  /** 下载并自动配置陶瓦联机核心 */
  handle(CHANNELS.terracottaDownload, async (event) => {
    const sender = event?.sender;
    const onProgress = (x) => {
      try { if (sender && !sender.isDestroyed()) sender.send(CHANNELS.terracottaProgress, x); } catch { /* 忽略 */ }
    };
    const r = await terracottaDl.downloadCore({ userDataDir, onProgress });
    if (r.ok) {
      /* 装好就写进配置（并落盘），之后 locate 直接命中，重启也不会忘 */
      await saveConfigKey({ terracottaPath: r.path });
    }
    return r;
  });

  /** 删掉启动器下载的核心 */
  handle(CHANNELS.terracottaRemoveCore, async () => {
    const r = terracottaDl.removeCore(userDataDir);
    if (r.ok) await saveConfigKey({ terracottaPath: '' });
    return r;
  });
  handle(CHANNELS.terracottaEnsure, async (event) => {
    const sender = event?.sender;
    const onProgress = (x) => {
      try { if (sender && !sender.isDestroyed()) sender.send(CHANNELS.terracottaProgress, x); } catch { /* 忽略 */ }
    };
    const r = await terracotta.ensureRunning({ ...tcCtx(), onProgress });
    terracottaPort = r.port || 0;
    return r;
  });

  handle(CHANNELS.terracottaState, async () => {
    /* 端口丢了就再探测一次（用户可能在别处启动了陶瓦） */
    if (!terracottaPort) {
      const p = terracotta.readPortFile(userDataDir) || terracotta.readLockPort();
      if (p) terracottaPort = p;
    }
    if (!terracottaPort) return { ok: false, running: false, reason: '陶瓦联机没有在运行' };
    const r = await terracotta.getState(terracottaPort);
    if (!r.ok) {
      /* 连续失败视为进程已退出 */
      terracottaPort = 0;
      return { ok: false, running: false, reason: r.reason || '连接陶瓦联机失败' };
    }
    return { ok: true, running: true, port: terracottaPort, ...r.data };
  });

  handle(CHANNELS.terracottaIde, async () => {
    if (!terracottaPort) return { ok: false, reason: '陶瓦联机没有在运行' };
    return terracotta.resetToIdle(terracottaPort);
  });

  handle(CHANNELS.terracottaHost, async (_event, { player, room } = {}) => {
    if (!terracottaPort) return { ok: false, reason: '陶瓦联机没有在运行' };
    const name = String(player || '').trim() || undefined;
    return terracotta.startHosting(terracottaPort, { player: name, room });
  });

  handle(CHANNELS.terracottaJoin, async (_event, { room, player } = {}) => {
    if (!terracottaPort) return { ok: false, reason: '陶瓦联机没有在运行' };
    const name = String(player || '').trim() || undefined;
    return terracotta.joinRoom(terracottaPort, { room, player: name });
  });

  handle(CHANNELS.terracottaShutdown, async () => {
    if (!terracottaPort) return { ok: true, reason: '本来就没在运行' };
    const r = await terracotta.shutdown(terracottaPort);
    terracottaPort = 0;
    return r;
  });

  handle(CHANNELS.javaDownload, async (event, params = {}) => {
    const sender = event.sender;
    const onProgress = (payload) => { if (!sender.isDestroyed()) sender.send(CHANNELS.javaProgress, payload); };
    const result = await javaService.downloadJava({
      launcherDir,
      major: params.major || config.javaMajor || 21,
      force: !!params.force,
      onProgress,
    });
    // 下载成功就写进配置，之后启动直接用它
    if (result.javaPath) {
      config = { ...config, javaPath: result.javaPath };
      if (deps.configStore?.patch) await deps.configStore.patch({ javaPath: result.javaPath });
    }
    return result;
  });

  handle(CHANNELS.javaPick, async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择 java 可执行文件',
      properties: ['openFile'],
      filters: process.platform === 'win32'
        ? [{ name: 'Java 可执行文件', extensions: ['exe'] }]
        : [{ name: '所有文件', extensions: ['*'] }],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, canceled: true };
    const javaPath = picked.filePaths[0];
    const probe = javaService.probeJava(javaPath);
    if (!probe) return { ok: false, reason: `这不是可用的 Java：${javaPath}` };
    config = { ...config, javaPath };
    if (deps.configStore?.patch) await deps.configStore.patch({ javaPath });
    return { ok: true, javaPath, version: probe.version, major: probe.major, vendor: probe.vendor };
  });

  /* ══════════════════════════════════════════════════════════════════
     [第 141 轮] 反馈与建议
     ------------------------------------------------------------------
     没有后端服务、没有配置仓库地址，所以这里不做「假装提交到服务器」，
     而是把反馈**真实写成 markdown 文件**（带本机环境诊断），
     用户点「打开文件夹」就能拿到，粘到哪里都行。
     ══════════════════════════════════════════════════════════════════ */

  /** 采集诊断信息（不写盘、不联网） */
  const feedbackCtx = () => ({
    userDataDir,
    gameDir: config.gameDir || gameDir,
    versionsDir,
    launcherVersion: launcherVersion(),
    config,
    javaService,
  });

  handle(CHANNELS.feedbackInfo, async () => {
    const d = feedbackService.collectDiagnostics(feedbackCtx());
    return {
      ok: true,
      diagnostics: d,
      markdown: feedbackService.diagnosticsToMarkdown(d),
      types: Object.entries(feedbackService.KINDS).map(([id, label]) => ({ id, label })),
      saved: feedbackService.listFeedback(userDataDir).length,
      dir: feedbackService.feedbackDir(userDataDir),
      /* GitHub 仓库（没配就是空串，前端据此禁用「在 GitHub 上提交」） */
      githubRepo: (() => {
        if (config.githubRepo) return String(config.githubRepo);
        try {
          const src = updateService.getSource(userDataDir);
          if (src && src.type === 'github' && src.repo) return String(src.repo);
        } catch { /* 忽略 */ }
        return '';
      })(),
    };
  });

  handle(CHANNELS.feedbackSave, async (_event, payload = {}) => {
    const r = feedbackService.saveFeedback(feedbackCtx(), payload || {});
    logger.info?.('[反馈]', r.ok ? `已保存 ${r.path}（${r.bytes} 字节）` : `保存失败：${r.reason}`);
    return r;
  });

  handle(CHANNELS.feedbackList, async () => ({
    ok: true,
    dir: feedbackService.feedbackDir(userDataDir),
    items: feedbackService.listFeedback(userDataDir),
  }));

  handle(CHANNELS.feedbackOpenDir, async () => {
    const dir = feedbackService.feedbackDir(userDataDir);
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 忽略 */ }
    const err = await shell.openPath(dir);
    return { ok: !err, dir, reason: err || '' };
  });

  /* 复制到剪贴板：走主进程。
     Electron 45 的 clipboard.writeText 是**异步**的（返回 Promise），
     而且渲染层的 navigator.clipboard.writeText 在窗口没有焦点时会直接抛
     "Document is not focused"。走主进程 + await 才稳。 */
  handle(CHANNELS.feedbackCopy, async (_event, { text } = {}) => {
    const content = String(text || '');
    if (!content) return { ok: false, length: 0, reason: '内容为空' };
    try {
      await clipboard.writeText(content);
      return { ok: true, length: content.length, reason: '' };
    } catch (error) {
      return { ok: false, length: 0, reason: String(error?.message || error) };
    }
  });

  /* 生成 GitHub「新建 Issue」预填链接（不直接调 API，避免在客户端放 token） */
  handle(CHANNELS.feedbackSubmit, async (_event, payload = {}) => {
    /* 仓库来源优先级：显式传入 > 反馈专用配置 > 更新源里填的那个。
       最后这一条很关键 —— 用户在「更新源」填过 owner/repo 之后，
       反馈不用再配一次 GitHub。 */
    let repo = (payload && payload.repo) || String(config.githubRepo || '');
    if (!repo) {
      try {
        const src = updateService.getSource(userDataDir);
        if (src && src.type === 'github' && src.repo) repo = String(src.repo);
      } catch { /* 忽略 */ }
    }
    const r = feedbackService.buildIssueUrl(feedbackCtx(), { ...(payload || {}), repo });
    logger.info?.('[反馈]', r.ok ? '已生成 Issue 链接' : ('生成失败：' + r.reason));
    return r;
  });

  /* 已知问题列表页（GitHub Issues） */
  handle(CHANNELS.feedbackIssues, async () => {
    let repo = String(config.githubRepo || '');
    if (!repo) {
      try {
        const src = updateService.getSource(userDataDir);
        if (src && src.type === 'github' && src.repo) repo = String(src.repo);
      } catch { /* 忽略 */ }
    }
    return { ok: Boolean(repo), repo, url: feedbackService.issuesPageUrl(repo) };
  });
  handle(CHANNELS.systemInfo, async () => ({
    os: `${os.type()} ${os.release()} (${os.arch()})`,
    arch: os.arch(),
    cpuCount: os.cpus()?.length || 0,
    totalMemMb: Math.round(os.totalmem() / 1048576),
    freeMemMb: Math.round(os.freemem() / 1048576),
    launcherVersion: launcherVersion(),
    gameDir: config.gameDir || gameDir,
    gameDirWritable: (() => {
      try { fs.accessSync(path.dirname(config.gameDir || gameDir), fs.constants.W_OK); return true; } catch { return false; }
    })(),
    paths: {
      config: path.join(app.getPath('userData'), 'wmc.json'),
      versions: versionsDir,
      saves: path.join(config.gameDir || gameDir, 'saves'),
    },
  }));

  /* ══════════════════════════════════════════════════════════════════════
     资源中心（模组 / 整合包 / 资源包 / 光影 / 地图 / 数据包 / 插件）
     数据源 = Modrinth 官方 API（真实网络，全部在主进程发起）
     ══════════════════════════════════════════════════════════════════════ */
  handle(CHANNELS.catalogCategories, async () => catalogService.CATEGORIES);
  /* ★ 第 114 轮：支持「全部 / Modrinth / CurseForge」三种来源 */
  handle(CHANNELS.catalogSearch, async (_event, params = {}) => catalogService.searchAllSources(params));
  /* ★ 第 116 轮根因修复（用户反馈）：「打开 curseforge 这些的模组整合包之类的
     会显示请求失败 https://api.modrinth.com/v2/project/deceasedcraft/version → 404」
     -------------------------------------------------------------------------
     根因：catalogVersions / catalogDetail 没有接收 source 参数，
     一律走 Modrinth。CurseForge 的项目 slug 在 Modrinth 上当然查不到 → 404。

     修法：按 source 分发到对应的服务。
     ------------------------------------------------------------------------- */
  handle(CHANNELS.catalogVersions, async (_event, { id, gameVersion, loader, source } = {}) => {
    const src = String(source || 'modrinth').toLowerCase();
    if (src === 'curseforge') {
      const cf = require('./wmc-curseforge-service.js');
      return cf.versions({ id, gameVersion, loader });
    }
    return catalogService.projectVersions(id, { gameVersion, loader });
  });
  /* 来源选项（全部 / Modrinth / CurseForge） */
  handle(CHANNELS.catalogSourceOptions, async () => catalogService.SOURCE_OPTIONS);

  handle(CHANNELS.catalogDetail, async (_event, { id, source } = {}) => {
    /* 第 116 轮：按来源分发 */
    const src = String(source || 'modrinth').toLowerCase();
    if (src === 'curseforge') {
      const cf = require('./wmc-curseforge-service.js');
      return cf.detail({ id });
    }
    return catalogService.projectDetail(id);
  });

  /* 把资源下载进当前实例的对应子目录。
     不同资源类型落点不同（这是 Minecraft 的目录约定，放错游戏就看不到）：
       mod → mods/            modpack → 交给整合包安装流程
       resourcepack → resourcepacks/    shader → shaderpacks/
       datapack → <世界>/datapacks/     plugin → plugins/
       map → 解压到 saves/ */
  /* ══════════════════════════════════════════════════════════════════════
     ★ 第 102 轮（用户要求）：下载改成**系统保存对话框**，由用户选位置
     ---------------------------------------------------------------------
     之前的做法是"启动器自己决定装到哪个实例的哪个子目录"，
     用户点完「下载」根本不知道文件去哪了（截图里那条路径条就是补丁）。

     现在：弹出 Windows 原生「另存为」对话框（和浏览器/WMC 的下载行为一致），
     默认目录 = 当前选中实例的对应子目录（mods / resourcepacks / shaderpacks…），
     文件名 = 资源原始文件名。用户可以直接改路径、改名字，或取消。
     ══════════════════════════════════════════════════════════════════════ */
  handle(CHANNELS.catalogInstall, async (event, params = {}) => {

    /* ══════════════════════════════════════════════════════════════════════
       ★ 第 105 轮（用户要求）：整合包**自动安装成可直接启动的版本**
       ---------------------------------------------------------------------
       用户原话：「下载下来咋是 .mrpack 格式？应该自动安装成可以直接启动的版本」

       行为：
         · 整合包 → 下到临时目录 → 跑 mrpack 安装器（原版+加载器+全部模组+overrides）
           → 得到一个能直接启动的实例 → 删掉临时 .mrpack
         · 其他类型 → 弹系统保存对话框，用户自己选位置
       ══════════════════════════════════════════════════════════════════════ */
    if (String(params.category || '') === 'modpack') {
      const sender = event?.sender;
      const cast = (payload) => {
        try {
          /* ★ 第 118 轮：所有整合包进度都要带 name，
             否则下载浮窗只能显示「下载任务」这种占位文案 */
          sender?.send?.(CHANNELS.catalogProgress, {
            id: params.id || '',
            name: String(params.name || params.label || params.id || '整合包'),
            ...payload,
          });
        } catch { /* 忽略 */ }
      };
      const tmpDir = path.join(userDataDir, 'tmp-mrpack');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, String(params.fileName || 'pack.mrpack').replace(/[\/:*?"<>|]/g, '_'));

      cast({ progress: 0, message: '下载整合包清单…' });
      cast({ progress: 0, message: '下载整合包…' });
      /* ═══════════════════════════════════════════════════════════════════════
         ★ 第 120 轮根因修复（用户反馈）：「CurseForge 资源无法下载」
         -----------------------------------------------------------------------
         病情：CurseForge 的资源点了没反应/直接失败。

         根因：这里只用了**单个** params.url。CurseForge 的 CDN 前缀
               （edge / mediafilez / media）经常某个抽风，单地址必挂。

         修法（照抄 PCL2 的 ParseCurseForgeDownloadUrls）：
               把地址展开成多个 CDN 变体 + mcimirror 镜像，逐个尝试，成功即止。
         ═══════════════════════════════════════════════════════════════════════ */
      const cfUrlHelper = require('./wmc-cf-url.js');
      const candidates = cfUrlHelper.expandAll(
        [].concat(params.urls || [], params.url || []).filter(Boolean),
      );
      if (!candidates.length) throw new Error('没有可用的下载地址');

      let lastError = '';
      let ok = false;
      for (let ci = 0; ci < candidates.length; ci += 1) {
        const candidate = candidates[ci];
        try {
          cast({
            progress: 0,
            message: ci === 0 ? '下载整合包…' : `换源重试（${ci + 1}/${candidates.length}）…`,
          });
          await httpCore.downloadResilient(candidate, tmpFile, {
            sha512: params.sha512 || '', preferMirror: false,
            timeoutMs: 10 * 60 * 1000,
            onProgress: (p) => cast({ progress: (p.progress || 0) * 0.1, message: '下载整合包…' }),
          });
          ok = true;
          break;
        } catch (error) {
          lastError = String(error?.message || error).split(String.fromCharCode(10))[0];
          try { fs.rmSync(tmpFile, { force: true }); } catch { /* 忽略 */ }
        }
      }
      if (!ok) {
        throw new Error(`整合包下载失败（试了 ${candidates.length} 个源）：${lastError}`);
      }

      try {
        const result = await mrpackInstaller.installMrpack({
          mrpackPath: tmpFile,
          versionsDir,
          gameDir: currentGameDir(),
          javaPath: config.javaPath || '',
          onProgress: (p) => cast({ progress: 0.1 + (p.progress || 0) * 0.9, message: p.message }),
          beginInstall: (opts) => installService.beginInstall(opts),
        });
        return {
          ok: true, installed: true,
          isolation: result.isolation, targetDir: result.targetDir,
          label: result.label, downloaded: result.downloaded,
          skipped: result.skipped, failures: result.failures,
        };
      } finally {
        try { fs.rmSync(tmpFile, { force: true }); } catch { /* 忽略 */ }
      }
    }

    const target = resolveCatalogTargetDir(params);
    const fileName = String(params.fileName || 'download.jar').replace(/[\\/:*?"<>|]/g, '_').trim();

    /* 默认目录：有实例就用实例的子目录，没有就落到系统的"下载"文件夹 */
    let defaultDir = '';
    try {
      if (target.ok) {
        fs.mkdirSync(target.dir, { recursive: true });
        defaultDir = target.dir;
      }
    } catch { /* 建不了就用系统下载目录 */ }

    /* ═══════════════════════════════════════════════════════════════════════════
       ★ 第 121 轮根因修复（用户反馈）：「CurseForge 资源无法下载」
       ---------------------------------------------------------------------------
       病情：从资源中心点下载，弹一个 Windows「选择保存位置」框，
             选完才下；自动化/误点取消就什么都不发生 → 看起来像「无法下载」。

       根因：旧代码**无条件**弹 showSaveDialog，不判断有没有指定实例。
             即使 params.instanceId 明确说了「装进这个实例」，
             还是要用户手选一次位置 —— 完全多余。

       修法（对齐 PCL2 的行为）：
         · 指定了实例 → **直接下载进实例的对应子目录**，不弹框
         · 没指定实例 → 才弹框让用户选位置
       ═══════════════════════════════════════════════════════════════════════════ */
    /* ═══════════════════════════════════════════════════════════════════════════
       ★ 第 123 轮纠正（用户反馈）：「我下载模组没让我选择下载到哪，呵呵」
       ---------------------------------------------------------------------------
       我给上一版做错了。第 103 轮用户明确要求过：
         「去掉资源中心的实例下拉，下载走系统『另存为』对话框，用户自己选位置」
       我却在第 121 轮改成了「有实例就静默下载、不弹框」——
       等于把用户要的选择权又拿走了。

       现在的行为（两种都支持）：
         · params.pickDir === true  → 强制弹「另存为」框，用户自己选
         · params.instanceId 有值   → 默认填到该实例目录，但**仍然弹框**，
                                      用户可以在框里改到别处
         · 都没有                → 弹框，默认系统下载目录
       ---------------------------------------------------------------------------
       注意：这里不再「静默下载」。任何下载都必须让用户看到目标路径。 */
    const hasInstance = !!(params.instanceId && String(params.instanceId).trim()) && target.ok;

    let dest = '';
    {
      /* 默认值：有实例就指向实例子目录，没有就系统下载目录 */
      const defaultPath = hasInstance
        ? path.join(target.dir, fileName)
        : (defaultDir ? path.join(defaultDir, fileName) : fileName);
      if (hasInstance) {
        try { fs.mkdirSync(target.dir, { recursive: true }); } catch { /* 忽略 */ }
      }
      const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
      const picked = await dialog.showSaveDialog(win, {
        /* 默认路径用上面算好的 defaultPath：
           有实例 → 实例的 mods/resourcepacks 目录
           没实例 → 系统下载目录
           用户可以在框里改到任何地方 */
        title: `保存「${fileName}」到…`,
        defaultPath,
        buttonLabel: '下载到这里',
        filters: buildSaveFilters(fileName),
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (picked.canceled || !picked.filePath) {
        return { ok: false, cancelled: true };
      }
      dest = picked.filePath;
    }
    const sender = event?.sender;
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      /* 第 121 轮：多源回退（CurseForge 的 CDN 经常某个抽风） */
      const cfUrlHelper = require('./wmc-cf-url.js');
      const candidates = cfUrlHelper.expandAll(
        [].concat(params.urls || [], params.url || []).filter(Boolean),
      );
      if (!candidates.length) throw new Error('没有可用的下载地址');

      let lastErr = '';
      let done = false;
      for (let ci = 0; ci < candidates.length; ci += 1) {
        try {
          await httpCore.downloadResilient(candidates[ci], dest, {
            sha512: params.sha512 || '',
            preferMirror: false,
            timeoutMs: 10 * 60 * 1000,
            onProgress: (p) => {
              try {
                const total = Number(p.totalBytes || 0);
                const got = Number(p.receivedBytes || 0);
                const fb = total > 0 ? Math.min(0.99, got / total) : 0;
                const pct = Number(p.progress) > 0 ? Number(p.progress) : fb;
                const mb = (n) => (n / 1048576).toFixed(1);
                event.sender.send(CHANNELS.catalogProgress, {
                  id: params.id || '',
                  name: String(params.fileName || '资源'),
                  progress: pct,
                  receivedBytes: got,
                  totalBytes: total,
                  message: total > 0
                    ? `已下载 ${mb(got)} / ${mb(total)} MB`
                    : (got > 0 ? `已下载 ${mb(got)} MB` : '正在下载…'),
                });
              } catch { /* 忽略 */ }
            },
          });
          done = true;
          break;
        } catch (e) {
          lastErr = String(e?.message || e).split(String.fromCharCode(10))[0];
          try { fs.rmSync(dest, { force: true }); } catch { /* 忽略 */ }
        }
      }
      if (!done) throw new Error(`下载失败（试了 ${candidates.length} 个源）：${lastErr}`);
    } catch (error) {
      /* 下载失败时，把可能残留的半截文件删掉，不留垃圾 */
      try { fs.rmSync(dest, { force: true }); } catch { /* 忽略 */ }
      throw new Error(`下载失败：${String(error?.message || error).split('\n')[0]}`);
    }

    return { ok: true, path: dest, dir: path.dirname(dest), fileName: path.basename(dest), label: path.dirname(dest) };
  });

  /* ------------------------------ 存档管理 ------------------------------ */
  const currentGameDir = () => config.gameDir || gameDir;

  handle(CHANNELS.savesList, async (_event, { limit } = {}) =>
    saveService.listSaves({ gameDir: currentGameDir(), limit }));
  handle(CHANNELS.savesBackups, async () => saveService.listBackups(currentGameDir()));
  handle(CHANNELS.savesBackup, async (_event, { id } = {}) => {
    if (!id) throw new Error('缺少存档名');
    return saveService.backupSave({ gameDir: currentGameDir(), id });
  });
  handle(CHANNELS.savesImport, async (_event, { zipPath, name } = {}) => {
    let target = zipPath;
    if (!target) {
      const win = BrowserWindow.getFocusedWindow();
      const picked = await dialog.showOpenDialog(win, {
        title: '选择存档压缩包',
        properties: ['openFile'],
        filters: [{ name: '存档压缩包', extensions: ['zip'] }],
      });
      if (picked.canceled || !picked.filePaths?.length) return { ok: false, cancelled: true };
      target = picked.filePaths[0];
    }
    return saveService.importSave({ gameDir: currentGameDir(), zipPath: target, name });
  });
  handle(CHANNELS.savesDelete, async (_event, { id } = {}) => {
    if (!id) throw new Error('缺少存档名');
    return saveService.deleteSave({ gameDir: currentGameDir(), id });
  });

  /* ★ 第 196 轮（用户要求）：背景功能
     -----------------------------------------------------------------------
     pick：选一张图 / 一个视频，返回**绝对路径**（不读进内存）。
     视频原样播放，不转码 —— 用户明确要求「清晰度要和原本视频一样」。
     panorama：从已安装版本的 jar 里取 6 张全景图，返回 data URL。
     ------------------------------------------------------------------------ */
  handle(CHANNELS.backgroundPick, async (_event, { kind } = {}) => {
    const k = String(kind);
    const isVideo = k === 'video';
    const isAudio = k === 'audio';
    const win = BrowserWindow.getFocusedWindow();
    const picked = await dialog.showOpenDialog(win, {
      title: isAudio ? '选择背景音乐' : (isVideo ? '选择背景视频' : '选择背景图片'),
      properties: ['openFile'],
      filters: isAudio
        ? [{ name: '音频', extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'] }]
        : (isVideo
          ? [{ name: '视频', extensions: ['mp4', 'webm', 'mov', 'm4v'] }]
          : [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }]),
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, cancelled: true };
    const src = picked.filePaths[0];
    /* ★ 第 198 轮（用户实测）：直接引用原路径的话，用户把原文件删了背景就没了。
       正确做法：**复制到启动器目录**下（background/），之后只认副本。 */
    const ext = path.extname(src).toLowerCase() || (isVideo ? '.mp4' : (isAudio ? '.mp3' : '.png'));
    const baseName = (isAudio ? 'bg-audio' : (isVideo ? 'bg-video' : 'bg-image')) + ext;

    /* ★ 第 210 轮（用户实测：删掉原文件、重启后背景就没了）：
       优先复制到**启动器根目录**（绿色版语义，最符合用户预期）；
       但如果装在 Program Files 这类只读位置，写会失败 —— 这时退到用户数据目录，
       保证无论装在哪，文件都有一份自己的副本。 */
    const candidates = [
      path.join(launcherDir, 'background'),
      path.join(userDataDir, 'background'),
    ];
    let dest = '';
    let lastErr = null;
    for (const dir of candidates) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        const target = path.join(dir, baseName);
        fs.copyFileSync(src, target);
        /* 验证真的写进去了 */
        if (!fs.existsSync(target) || fs.statSync(target).size === 0) throw new Error('副本为空');
        dest = target;
        /* 清掉同目录下的旧副本 */
        try {
          for (const f of fs.readdirSync(dir)) {
            const full = path.join(dir, f);
            if (full !== dest && /^bg-(image|video|audio)\./i.test(f)) fs.rmSync(full, { force: true });
          }
        } catch { /* 忽略 */ }
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!dest) {
      throw new Error('无法保存背景文件（启动器目录和用户目录都不可写）：' + String(lastErr?.message || ''));
    }
    let size = 0;
    try { size = fs.statSync(dest).size; } catch { /* 忽略 */ }
    console.log(`[WMC] 背景文件已保存：${dest} (${size} bytes)`);
    return { ok: true, path: dest, name: path.basename(dest), source: src, size };
  });

  handle(CHANNELS.backgroundPanorama, async () => {
    /* 找最新安装的版本，从它的 jar 里抽出 panorama_0..5.png */
    const vdir = versionsDir;
    let versions = [];
    try {
      versions = fs.readdirSync(vdir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => {
          const jar = path.join(vdir, d.name, d.name + '.jar');
          let mtime = 0;
          try { mtime = fs.statSync(jar).mtimeMs; } catch { /* 没有 jar */ }
          return { name: d.name, jar, mtime };
        })
        .filter((v) => fs.existsSync(v.jar))
        .sort((a, b) => b.mtime - a.mtime);
    } catch { versions = []; }

    /* 用系统自带 unzip 能力：jar 就是 zip，用 7z/内建都行。
       这里走 Node 的 zlib + 手写 zip 目录读取太重，直接用 7-Zip 命令行（项目自带）。 */
    const unzip = path.join(__dirname, '..', 'node_modules', 'electron-winstaller', 'vendor', '7z.exe');
    for (const v of versions) {
      const tmp = path.join(userDataDir, '.pano-tmp');
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp, { recursive: true });
        const { execFileSync } = require('node:child_process');
        /* 按**文件名**匹配，不写死路径：
           原版是 assets/minecraft/textures/gui/title/background/panorama_0.png，
           但整合包/资源包可能把它放在别处。加 timeout 防止卡死主进程。 */
        execFileSync(unzip, ['e', v.jar, '-o' + tmp, '-y', 'panorama_*.png'],
          { stdio: 'ignore', timeout: 15000 });
        const faces = [];
        for (let i = 0; i < 6; i += 1) {
          const f = path.join(tmp, `panorama_${i}.png`);
          if (!fs.existsSync(f)) break;
          faces.push('data:image/png;base64,' + fs.readFileSync(f).toString('base64'));
        }
        fs.rmSync(tmp, { recursive: true, force: true });
        if (faces.length === 6) return { ok: true, version: v.name, faces };
      } catch { /* 这个版本没有全景，试下一个 */ }
    }
    return { ok: false, faces: [], reason: '没有在任何已安装版本里找到全景贴图' };
  });
  /* ★ 第 105 轮（用户要求）：启动对应版本并**直接进入该存档** */
  /* ★ 第 110 轮根因修复：存档「启动并进入」进不去世界
     -----------------------------------------------------------------------
     病情（用户实测）：能进版本，但游戏弹「无法进入指定世界」。

     根因：旧代码直接调 launchInstance，**没有读实例设置**，
       而且 isolation 用的是全局 config.versionIsolation。
       如果用户全局关了隔离，--gameDir 就指向公共 gameDir，
       而存档在 versions/<实例>/saves/ 下 —— 世界名相对错误目录解析 → 找不到。

     修法：
       ① 用实例自己的设置（isolation / 内存 / Java），和 launchGame 保持一致
       ② 世界名用存档的**目录名**（dirName），不是显示名
       ③ 明确传 isolation=true（存档在实例目录里，必须隔离才能找到）
     ═══════════════════════════════════════════════════════════════════════ */
  handle(CHANNELS.savesLaunch, async (event, { id, instanceId } = {}) => {
    if (!id) throw new Error('缺少存档名');

    /* 找出这个存档到底在哪个实例下 */
    const listed = saveService.listSaves({ gameDir: currentGameDir() });
    const hit = (listed.items || []).find((s) => s.id === String(id));

    let targetVersion = String(instanceId || '').trim();
    let worldDirName = String(id);
    if (hit) {
      targetVersion = targetVersion || hit.instanceId || '';
      worldDirName = hit.dirName || hit.id;      // 用真实目录名
    }
    if (!targetVersion) targetVersion = config.lastVersionId || '';
    if (!targetVersion) throw new Error('找不到这个存档属于哪个版本');

    /* 读实例自己的设置（和 launchGame 同一套逻辑） */
    let instSettings = null;
    try {
      const instDir = path.join(versionsDir, targetVersion);
      if (fs.existsSync(instDir)) {
        const st = instanceSettings.readSettings(instDir);
        instSettings = instanceSettings.resolveLaunchOptions({
          settings: st,
          globalConfig: config,
          systemMemoryMb: Math.round(os.totalmem() / 1048576),
        });
      }
    } catch { /* 读不到就用全局 */ }

    const result = await instances.launchInstance({
      versionsDir,
      id: targetVersion,
      gameDir,
      launcherDir,
      /* ★ 存档在 versions/<实例>/saves 下，必须隔离，否则 gameDir 指错 */
      isolation: true,
      authlibEnabled: config.authlibEnabled !== false,
      authServer: config.authServer || '',
      javaPath: instSettings?.javaPath || config.javaPath,
      memoryMb: instSettings?.memoryMb || config.maxMemoryMb,
      jvmPreset: String(instSettings?.jvmPreset || config.jvmPreset || 'balanced'),
      extraJvmArgs: instSettings?.extraJvmArgs || [],
      extraGameArgs: instSettings?.extraGameArgs || [],
      extraEnv: instSettings?.envVars || {},
      /* 关键：直接用存档目录名 */
      quickPlayWorld: worldDirName,
      /* ★ 第 193 轮：存档就在实例目录里，这条路径必须强制隔离，
         否则 wmc-isolation.json 的 isolated:false 会把 --gameDir 改到公共目录，
         MC 就报「无法找到具有指定标识符的世界」。 */
      forceIsolation: true,
      account: await (async () => {
        const store = offlineAcc.readStore(userDataDir);
        const m = String(store.currentId || '').match(/^offline-slot-(\d+)$/);
        if (m) {
          const slots = offlineAcc.listOfflineSlots(userDataDir);
          const slot = slots.find((x) => x.index === Number(m[1]) && !x.empty);
          if (slot) {
            return {
              name: slot.name,
              uuid: slot.uuid || offlineAcc.offlineUuid(slot.name).replace(/-/g, ''),
              accessToken: require('node:crypto').createHash('sha256').update(`WMC-offline:${slot.name}`).digest('hex'),
              type: 'offline', userType: 'msa', online: false,
            };
          }
        }
        const premium = msAuth.currentAccount(userDataDir);
        if (premium) {
          return {
            name: premium.name, uuid: premium.uuid,
            accessToken: premium.accessToken, type: 'msa', userType: 'msa', online: true,
          };
        }
        return undefined;
      })(),
      webContents: event?.sender || null,
    });
    return { ...result, quickPlayWorld: worldDirName, version: targetVersion };
  });

  handle(CHANNELS.savesReveal, async (_event, { id } = {}) => {
    const base = currentGameDir();
    const target = id ? path.join(base, 'saves', String(id)) : path.join(base, 'saves');
    fs.mkdirSync(target, { recursive: true });
    const error = await shell.openPath(target);
    return { ok: !error, dir: target, error: error || '' };
  });

  /** 按文件扩展名给出保存对话框的筛选器（和系统/浏览器的习惯一致） */
  function buildSaveFilters(fileName) {
    const ext = String(path.extname(fileName) || '').replace('.', '').toLowerCase();
    const map = {
      jar: { name: 'Mod 文件', ext: 'jar' },
      zip: { name: '压缩包', ext: 'zip' },
      mrpack: { name: '整合包', ext: 'mrpack' },
      mca: { name: '区域文件', ext: 'mca' },
      png: { name: '图片', ext: 'png' },
      json: { name: 'JSON', ext: 'json' },
      txt: { name: '文本', ext: 'txt' },
    };
    const hit = map[ext];
    return hit
      ? [{ name: hit.name, extensions: [hit.ext] }, { name: '所有文件', extensions: ['*'] }]
      : [{ name: '所有文件', extensions: ['*'] }];
  }

  /**
   * 决定资源装到哪个目录。
   * 优先用调用方显式传的 gameDir（实例隔离目录），
   * 否则用当前选中的实例，最后才用全局游戏目录。
   */
  /**
   * 决定资源装到哪个目录。
   * ---------------------------------------------------------------------------
   * ★ 第 101 轮（用户反馈「下载到哪去了？应该给玩家选择位置」）：
   *   优先级：
   *     ① params.instanceId      —— 界面显式指定的实例（用户在页面里选的）
   *     ② config.lastVersionId   —— 启动器当前选中的实例
   *     ③ params.gameDir         —— 调用方直接给的目录
   *     ④ 全局游戏目录
   *
   *   返回里带上 instance 信息，界面可以显示「将安装到：<实例> / mods」，
   *   让用户清楚知道文件去哪了。
   */
  function resolveCatalogTargetDir(params = {}) {
    let base = '';
    let instanceLabel = '';
    let instanceId = '';

    /* ① 显式指定实例 */
    if (params.instanceId) {
      const candidate = path.join(versionsDir, String(params.instanceId));
      if (fs.existsSync(candidate)) {
        base = candidate;
        instanceId = String(params.instanceId);
        instanceLabel = instanceId;
      }
    }
    /* ② 启动器当前选中的实例 */
    if (!base && config.lastVersionId) {
      const candidate = path.join(versionsDir, String(config.lastVersionId));
      if (fs.existsSync(candidate)) {
        base = candidate;
        instanceId = String(config.lastVersionId);
        instanceLabel = instanceId;
      }
    }
    /* ③ / ④ 兜底 */
    if (!base) base = params.gameDir || currentGameDir();
    if (!base) return { ok: false, reason: '找不到可安装的目录' };
    if (!instanceLabel) instanceLabel = path.basename(base);

    const kind = String(params.category || 'mod');

    /* 数据包：装进某个世界的 datapacks */
    if (kind === 'datapack') {
      const world = String(params.world || '').trim();
      if (world) {
        return {
          ok: true,
          dir: path.join(base, 'saves', world, 'datapacks'),
          label: `${instanceLabel} / ${world}/datapacks`,
          instanceId, instanceLabel, world,
          sub: `saves/${world}/datapacks`,
        };
      }
      return {
        ok: true,
        dir: path.join(base, 'datapacks'),
        label: `${instanceLabel} / datapacks（未指定世界，需手动移入）`,
        instanceId, instanceLabel, sub: 'datapacks',
        needWorld: true,
      };
    }

    /* 地图：直接进 saves，方便游戏里看到 */
    if (kind === 'map') {
      return {
        ok: true,
        dir: path.join(base, 'saves'),
        label: `${instanceLabel} / saves`,
        instanceId, instanceLabel, sub: 'saves',
      };
    }

    const dirMap = {
      mod: 'mods',
      modpack: 'modpacks',
      resourcepack: 'resourcepacks',
      shader: 'shaderpacks',
      plugin: 'plugins',
    };
    const sub = dirMap[kind] || 'mods';
    return {
      ok: true,
      dir: path.join(base, sub),
      label: `${instanceLabel} / ${sub}`,
      instanceId, instanceLabel, sub,
    };
  }

  /** 批量查项目简要信息（把依赖的 project_id 翻成名字+图标） */
  handle(CHANNELS.catalogDeps, async (_event, { ids, source } = {}) =>
    /* [第 160 轮] 带 source：CurseForge 的项目要走镜像接口，不能拿 id 去 Modrinth 查 */
    catalogService.projectsBrief(Array.isArray(ids) ? ids : [], String(source || '')));

  /** [第 160 轮] 取某个 CurseForge 项目的必需前置（cfwidget 没有依赖字段，走镜像） */
  /* [第 162 轮] 诊断日志：用户那边打不开开发者工具时，
     让渲染层把关键数据写进文件，我直接读文件定位问题。
     只在非打包环境写，发布版不产生这个文件。 */
  handle(CHANNELS.diagLog, async (_event, payload = {}) => {
    try {
      if (app.isPackaged) return { ok: false, reason: '打包版不写诊断日志' };
      const file = path.join(userDataDir, 'diag.log');
      const line = `${new Date().toISOString()} ${String(payload.tag || '')} ${JSON.stringify(payload.data ?? payload.msg ?? null)}\n`;
      fs.appendFileSync(file, line, 'utf8');
      return { ok: true, file };
    } catch (error) {
      return { ok: false, reason: String(error?.message || error) };
    }
  });

  handle(CHANNELS.catalogFileDeps, async (_event, { id, gameVersion } = {}) =>
    catalogService.curseforgeRequiredDeps(id, String(gameVersion || '')));

  /** 供界面查询：当前会用哪个实例、装到哪个子目录 */
  handle(CHANNELS.catalogTarget, async (_event, params = {}) => {
    const target = resolveCatalogTargetDir(params);
    return target.ok
      ? { ...target, exists: fs.existsSync(target.dir) }
      : { ok: false, reason: target.reason };
  });


  handle(CHANNELS.pickDirectory, async (event, { initial } = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: '选择游戏目录',
      defaultPath: initial || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  handle(CHANNELS.openPath, async (_event, { path: target } = {}) => {
    if (!target) return false;
    const error = await shell.openPath(target);
    return !error;
  });

  /* 打开外部链接（只允许 http/https） */
  handle(CHANNELS.openUrl, async (_event, { url } = {}) => {
    const target = String(url || '').trim();
    if (!/^https?:\/\//i.test(target)) return { ok: false, reason: '只支持 http/https 链接' };
    try {
      await shell.openExternal(target);
      return { ok: true, url: target };
    } catch (error) {
      return { ok: false, reason: String(error?.message || error) };
    }
  });

  handle(CHANNELS.downloadStart, async (event, item = {}) => {
    if (deps.downloader?.start) {
      const id = `dl-${Date.now().toString(36)}`;
      deps.downloader.start(item, (payload) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send(CHANNELS.downloadProgress, { id, itemId: item.id, title: item.title, ...payload });
        }
      });
      return { id };
    }
    return { id: '' };
  });

  handle(CHANNELS.downloadCancel, async (_event, { id } = {}) => (deps.downloader?.cancel ? deps.downloader.cancel(id) : false));

  handle(CHANNELS.windowMinimize, async (event) => { BrowserWindow.fromWebContents(event.sender)?.minimize(); return 'ok'; });
  handle(CHANNELS.windowMaximize, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return 'ok';
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return 'ok';
  });
  handle(CHANNELS.windowClose, async (event) => { BrowserWindow.fromWebContents(event.sender)?.close(); return 'ok'; });

  /* ★ 第 224 轮：工具箱「下载自定义文件」——
     选目录 + 用我们自己的多线程下载引擎（64 线程）拉任意 URL。
     参考 PCL2 的「高速多线程下载」与 Verse 的下载自定义文件面板。 */
  handle(CHANNELS.toolsPickDir, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(win, {
      title: '选择保存位置',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, cancelled: true };
    return { ok: true, dir: picked.filePaths[0] };
  });

  /* ★ 第 225 轮：内存优化（参考 PCL2 的内存显示 + Verse 的一键清理）
     · info：系统内存占用率 + 启动器自身占用
     · optimize：清理 Electron 缓存 / 会话缓存，并触发一次 GC（若可用） */
  const memSnapshot = () => {
    const os = require('node:os');
    const totalMb = Math.round(os.totalmem() / 1048576);
    const freeMb = Math.round(os.freemem() / 1048576);
    const usedMb = totalMb - freeMb;
    const mem = process.memoryUsage();
    return {
      totalMb,
      freeMb,
      usedMb,
      usedPct: totalMb ? Math.round((usedMb / totalMb) * 1000) / 10 : 0,
      appMb: Math.round((mem.heapUsed + mem.external) / 1048576),
      appRssMb: Math.round(mem.rss / 1048576),
    };
  };

  handle(CHANNELS.memoryInfo, async () => memSnapshot());

  /* 深度优化：对内存占用大的进程调用 EmptyWorkingSet（psapi.dll）
     —— 这就是 PCL2 那类"把占用从 60% 压到 25%"的原理：
        把进程工作集里可以换出的页交还系统，进程还能继续跑。
     ============================================================ */
  const deepTrim = async () => {
    const os = require('node:os');
    const fsx = require('node:fs');
    const { spawn } = require('node:child_process');
    const dir = (() => { try { return app.getPath('userData'); } catch { return process.cwd(); } })();
    const script = path.join(dir, '.wmc-memtrim.ps1');
    const ps = `$ErrorActionPreference='SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class Mem {
  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr h);
  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int a, bool i, int pid);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
}
"@
$freed = 0
Get-Process | Where-Object { $_.WorkingSet64 -gt 80MB -and $_.Id -ne $PID } | ForEach-Object {
  $before = $_.WorkingSet64
  $h = [Mem]::OpenProcess(0x0200 -bor 0x0400, $false, $_.Id)
  if ($h -ne [IntPtr]::Zero) {
    [void][Mem]::EmptyWorkingSet($h)
    [void][Mem]::CloseHandle($h)
    $_.Refresh()
    $after = $_.WorkingSet64
    if ($after -lt $before) { $freed += ($before - $after) }
  }
}
[Console]::WriteLine([int64]($freed / 1MB))
`;
    try { fsx.writeFileSync(script, ps, 'utf8'); } catch { return 0; }
    return await new Promise((resolve) => {
      let out = '';
      let child;
      try {
        child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
          windowsHide: true,
          timeout: 60000,
        });
      } catch { resolve(0); return; }
      child.stdout.on('data', (d) => { out += d.toString(); });
      child.on('error', () => resolve(0));
      child.on('close', () => {
        try { fsx.rmSync(script, { force: true }); } catch { /* 忽略 */ }
        const n = Number(String(out).trim().split(/\s+/).pop());
        resolve(Number.isFinite(n) ? n : 0);
      });
    });
  };

  /* 以管理员身份重启：比"提权跑脚本"可靠得多 ——
     整个进程有了管理员权限，之后所有全进程回收都能做，且状态可查询。 */
  handle(CHANNELS.memRelaunchAdmin, async () => {
    const { spawn } = require('node:child_process');
    try {
      const exe = process.execPath;
      const args = process.argv.slice(1).filter((a) => !a.startsWith('--elevated'));
      const argLine = args.map((a) => '"' + a + '"').join(' ');
      const cmd = 'Start-Process -FilePath "' + exe + '" -Verb RunAs -ArgumentList '
        + "'" + argLine + ' --elevated' + "'";
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, detached: true });
      await new Promise((r) => setTimeout(r, 700));
      setTimeout(() => { try { app.quit(); } catch { /* 忽略 */ } }, 300);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: String(e && e.message) };
    }
  });

  /* 当前是否管理员 */
  handle(CHANNELS.memIsAdmin, async () => {
    try {
      const { execFileSync } = require('node:child_process');
      const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'],
      { timeout: 8000, windowsHide: true }).toString().trim();
      return { ok: true, admin: /true/i.test(out) };
    } catch {
      return { ok: false, admin: false };
    }
  });

  /* 管理员深度优化：只在用户点击时弹 UAC */
  handle(CHANNELS.memoryOptimizeElevated, async () => {
    const before = memSnapshot();
    const fsx = require('node:fs');
    const { spawn } = require('node:child_process');
    const dir = (() => { try { return app.getPath('userData'); } catch { return process.cwd(); } })();
    const script = path.join(dir, 'wmc-memtrim-admin.ps1');
    const marker = path.join(dir, 'wmc-memtrim-result.txt');
    const lines = [
      "$ErrorActionPreference='SilentlyContinue'",
      'Add-Type -TypeDefinition @"',
      'using System;',
      'using System.Runtime.InteropServices;',
      'public class WmcMem {',
      '  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr h);',
      '  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int a, bool i, int pid);',
      '  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);',
      '}',
      '"@',
      '$freed = 0',
      'Get-Process | Where-Object { $_.WorkingSet64 -gt 30MB } | ForEach-Object {',
      '  $b = $_.WorkingSet64',
      '  $h = [WmcMem]::OpenProcess(0x0200 -bor 0x0400, $false, $_.Id)',
      '  if ($h -ne [IntPtr]::Zero) {',
      '    [void][WmcMem]::EmptyWorkingSet($h)',
      '    [void][WmcMem]::CloseHandle($h)',
      '    $_.Refresh()',
      '    if ($_.WorkingSet64 -lt $b) { $freed += ($b - $_.WorkingSet64) }',
      '  }',
      '}',
      "$mb = [int64]($freed / 1MB)",
      "Set-Content -Path '" + marker.split(String.fromCharCode(92)).join('/') + "' -Value $mb -Encoding utf8",
      '',
    ]
    try {
      fsx.writeFileSync(script, '\ufeff' + lines.join('\r\n'), 'utf8');
      fsx.rmSync(marker, { force: true });
    } catch { return { ok: false, reason: '无法写入脚本' }; }

    /* 启动提权进程，然后**轮询结果文件**。
       不再依赖子进程退出（Start-Process -Wait 在 RunAs 下常常立刻返回），
       提权后的 PowerShell 会独立把结果写进 marker，我们读它。 */
    const argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + script + '"';
    const cmd = 'Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Normal -ArgumentList '
      + "'" + argLine + "'";

    let launchErr = '';
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
        windowsHide: true,
      });
      child.on('error', (e) => { launchErr = String(e && e.message); });
      /* 只等它把命令递出去，不等提权进程结束 */
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 8000);
        child.on('close', () => { clearTimeout(t); resolve(); });
      });
    } catch (e) {
      launchErr = String(e && e.message);
    }

    /* 最多等 45 秒结果文件 */
    let trimmedMb = 0;
    let gotResult = false;
    for (let i = 0; i < 45; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        if (fsx.existsSync(marker)) {
          const txt = fsx.readFileSync(marker, 'utf8').replace(/^\uFEFF/, '').trim();
          trimmedMb = Number(String(txt).split(/\s+/).pop()) || 0;
          gotResult = true;
          fsx.rmSync(marker, { force: true });
          break;
        }
      } catch { /* 继续等 */ }
    }
    try { fsx.rmSync(script, { force: true }); } catch { /* 忽略 */ }

    if (!gotResult) {
      return {
        ok: false,
        reason: launchErr
          ? ('无法启动提权进程：' + launchErr)
          : '提权进程没有返回结果（可能被安全软件拦截，或 UAC 框被关闭）',
      };
    }

    await new Promise((r) => setTimeout(r, 500));
    const after = memSnapshot();
    return {
      ok: true,
      before,
      after,
      trimmedMb,
      freedSystemMb: Math.max(0, after.freeMb - before.freeMb),
    };
  });

  handle(CHANNELS.memoryOptimize, async (event, opts = {}) => {
    const before = memSnapshot();
    const win = BrowserWindow.fromWebContents(event.sender);
    let cacheFreed = 0;

    /* ① 缓存 */
    try {
      const ses = win ? win.webContents.session : session.defaultSession;
      const size = await ses.getCacheSize();
      await ses.clearCache();
      await ses.clearCodeCaches({});
      cacheFreed = Math.round(size / 1048576);
    } catch { /* 忽略 */ }

    /* ② 渲染进程丢图层缓存 + GC */
    try {
      if (win) await win.webContents.executeJavaScript('window.gc && window.gc(); true');
    } catch { /* 忽略 */ }
    if (typeof global.gc === 'function') { try { global.gc(); } catch { /* 忽略 */ } }

    /* ③ 深度：EmptyWorkingSet（默认开启，可在调用时传 deep:false 关闭） */
    let trimmedMb = 0;
    if (opts.deep !== false) {
      trimmedMb = await deepTrim();
    }

    await new Promise((r) => setTimeout(r, 600));
    const after = memSnapshot();
    return {
      ok: true,
      before,
      after,
      cacheFreedMb: cacheFreed,
      trimmedMb,
      freedAppMb: Math.max(0, before.appMb - after.appMb),
      freedSystemMb: Math.max(0, after.freeMb - before.freeMb),
    };
  });

  /* 工具箱图标：主进程抓 favicon 转 data URL（渲染层受 CSP 限制，直连常常失败） */
  const favCache = new Map();
  handle(CHANNELS.toolsFavicon, async (_event, { domain } = {}) => {
    const host = String(domain || '').split('/')[0].trim();
    if (!/^[a-z0-9.-]+$/i.test(host)) return { ok: false };
    if (favCache.has(host)) return favCache.get(host);

    const https = require('node:https');
    const fetch = (url) => new Promise((resolve) => {
      const req = https.get(url, { timeout: 6000, headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
        if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => { size += c.length; if (size > 256 * 1024) { req.destroy(); return; } chunks.push(c); });
        res.on('end', () => resolve({ buf: Buffer.concat(chunks), type: res.headers['content-type'] || 'image/x-icon' }));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });

    let hit = await fetch(`https://${host}/favicon.ico`);
    if (!hit) hit = await fetch(`https://icons.duckduckgo.com/ip3/${host}.ico`);
    if (!hit || !hit.buf.length) {
      const miss = { ok: false };
      favCache.set(host, miss);
      return miss;
    }
    const dataUrl = `data:${hit.type.split(';')[0]};base64,${hit.buf.toString('base64')}`;
    const ok = { ok: true, dataUrl };
    favCache.set(host, ok);
    return ok;
  });

  handle(CHANNELS.toolsDownload, async (event, opts = {}) => {
    const fastDl = require('./wmc-fast-download.js');
    const url = String(opts.url || '').trim();
    const dir = String(opts.dir || '').trim();
    const rawName = String(opts.filename || '').trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, reason: '地址必须以 http(s):// 开头' };
    if (!dir) return { ok: false, reason: '请选择保存位置' };
    let name = rawName || (() => {
      try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { return ''; }
    })();
    if (!name) return { ok: false, reason: '无法从地址推断文件名，请手动填写' };
    name = name.replace(/[\/:*?"<>|]/g, '_');
    const dest = path.join(dir, name);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const r = await fastDl.download(url, dest, {
        threads: 64,
        retries: 3,
        onProgress: (p) => {
          try {
            event.sender.send(CHANNELS.toolsDownloadProgress, {
              received: p.receivedBytes, total: p.totalBytes, progress: p.progress,
            });
          } catch { /* 忽略 */ }
        },
      });
      if (!r || r.ok === false) return { ok: false, reason: (r && r.reason) || '下载失败' };
      return { ok: true, path: dest, bytes: r.bytes || 0 };
    } catch (e) {
      return { ok: false, reason: String(e?.message || e) };
    }
  });


  /* ★ 第 214 轮：把「记住窗口大小 / 启动全屏」写进窗口状态文件，
     下次启动 main.js 读它决定初始尺寸与是否全屏。 */
  handle(CHANNELS.windowPrefs, async (event, patch = {}) => {
    let dir = launcherDir;
    try { dir = app.getPath('userData'); } catch { /* 忽略 */ }
    const file = path.join(dir, 'window-state.json');
    let cur = {};
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { cur = {}; }
    const next = { ...cur };
    if (typeof patch.remember === 'boolean') next.remember = patch.remember;
    if (typeof patch.startFullscreen === 'boolean') next.startFullscreen = patch.startFullscreen;
    next.updatedAt = new Date().toISOString();
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
    } catch (e) {
      return { ok: false, reason: String(e?.message || e) };
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    /* 立刻生效：勾了启动全屏就现在进入全屏（取消就退出） */
    if (win && typeof patch.startFullscreen === 'boolean') {
      try { win.setFullScreen(patch.startFullscreen); } catch { /* 忽略 */ }
    }
    return { ok: true, state: next };
  });

  handle(CHANNELS.launchGame, async (_event, opts = {}) => {
    if (deps.launcher?.launch) {
      const result = await deps.launcher.launch(opts);
      return { started: true, pid: result?.pid };
    }
    // 真实启动：解析所选版本 → 校验文件完整性 → 拼 java 命令行 → spawn
    // 注意：版本没下载完整时如实返回 missing 列表，不会假装启动成功
    const id = String(opts.version || opts.id || config.lastVersionId || '').trim();
    if (!id) return { started: false, reason: '还没有选择要启动的版本', missing: [] };

    /* ══════════════════════════════════════════════════════════════════════
       ★ 第 100 轮根因修复（用户反馈：离线名字进游戏提示"非法名字"、没皮肤、
         导航栏还显示"冒险者"）
       ---------------------------------------------------------------------
       病情：旧代码的账号解析**完全没看离线槽位**：
         ① 显式传账号 → 用
         ② deps.accounts.current() → 没有就跳过
         ③ msAuth.currentAccount() → 只查**正版**账号
         ④ 都没有 → account = undefined → launchInstance 回退默认「冒险者」

       于是用户「切到离线槽位填了某个名字」后：
         · currentId = "offline-slot-0"，正版账号查不到 → account = undefined
         · 游戏拿到的 --username 是「冒险者」，不是那个名字
         · 更没有 uuid / skin，所以没皮肤、单人世界名字非法

       正确顺序（离线槽位优先，因为它代表"用户当前选中"）：
         ① 显式传账号对象
         ② 当前选中的离线槽位（offline-slot-N）→ 用槽位名字 + 离线 UUID + 皮肤
         ③ 当前正版账号 → 用它的 name / uuid / accessToken
         ④ 都没有 → 默认离线档案
       ══════════════════════════════════════════════════════════════════════ */
    let account;
    if (opts.account && typeof opts.account === 'object') {
      account = opts.account;
    } else {
      const store = offlineAcc.readStore(userDataDir);
      const slotMatch = String(store.currentId || '').match(/^offline-slot-(\d+)$/);

      if (slotMatch) {
        /* ② 当前选中的是离线槽位 */
        const slotIndex = Number(slotMatch[1]);
        const slots = offlineAcc.listOfflineSlots(userDataDir);
        const slot = slots.find((s) => s.index === slotIndex && !s.empty);
        if (slot) {
          const skin = await offlineAcc.resolveOfflineSkin(userDataDir, slot);
          account = {
            name: slot.name,
            /* 离线 UUID 必须用「OfflinePlayer:名字」的 v3 算法，
               否则单人世界会提示"玩家名字非法"、多人服也认不出身份 */
            uuid: slot.uuid || offlineAcc.offlineUuid(slot.name).replace(/-/g, ''),
            /* 离线账号没有真令牌，但传空会让客户端降级成 Demo，
               所以给一个非空的稳定假令牌 */
            accessToken: require('node:crypto')
              .createHash('sha256').update(`WMC-offline:${slot.name}`).digest('hex'),
            type: 'offline',
            userType: 'msa',
            online: false,
            /* 皮肤信息一并带上（虽然原版客户端不读，留给 authlib / 未来扩展） */
            skinUrl: skin?.skinUrl || null,
            skinModel: skin?.skinVariant || 'classic',
            /* [第 181 轮] 离线账号不挂披风 */
            capeUrl: null,
          };
          console.log(`[WMC] 启动账号：离线槽位 ${slotIndex} → ${slot.name}`);
        }
      }

      /* ③ 没有可用离线槽位 → 尝试正版 */
      if (!account) {
        const stored = msAuth.currentAccount(userDataDir);
        if (stored) {
          let fresh = stored;
          try {
            fresh = await msAuth.ensureFreshAccount(userDataDir, stored) || stored;
          } catch { /* 续期失败用旧令牌继续，游戏自己会报 401 */ }
          account = {
            name: fresh.name,
            uuid: fresh.uuid,
            accessToken: fresh.accessToken,
            type: 'msa',
            userType: 'msa',
            online: true,
            skinUrl: fresh.skinUrl || null,
            capeUrl: fresh.capeUrl || null,
          };
          console.log(`[WMC] 启动账号：正版 → ${fresh.name}`);
        }
      }

      /* ④ 都没有 → 交给 launchInstance 回退默认离线档案 */
    }

    /* ★ 第 106 轮：把「实例独立设置」应用到启动参数
       （内存三档 / Java 手动指定 / 窗口标题 / 自动进服务器 / 追加参数 / 环境变量） */
    let instanceSettingsResolved = null;
    try {
      const instDir = path.join(versionsDir, id);
      if (fs.existsSync(instDir)) {
        const st = instanceSettings.readSettings(instDir);
        instanceSettingsResolved = instanceSettings.resolveLaunchOptions({
          settings: st,
          globalConfig: config,
          systemMemoryMb: Math.round(os.totalmem() / 1048576),
        });
      }
    } catch { /* 读不到就用全局配置 */ }

    const result = await instances.launchInstance({
      versionsDir,
      id,
      gameDir,
      launcherDir,
      // 启动时按配置决定隔离（有 wmc-isolation.json 标记的实例仍以标记为准）
      isolation: opts.isolation ?? (instanceSettingsResolved
        ? instanceSettingsResolved.isolation
        : (config.versionIsolation !== false)),
      authlibEnabled: opts.authlibEnabled ?? config.authlibEnabled !== false,
      authServer: opts.authServer || config.authServer || '',
      javaPath: opts.javaPath || instanceSettingsResolved?.javaPath || config.javaPath,
      memoryMb: opts.memoryMb || instanceSettingsResolved?.memoryMb || config.maxMemoryMb,
      jvmPreset: String(opts.jvmPreset || instanceSettingsResolved?.jvmPreset || config.jvmPreset || 'balanced'),
      /* 实例级额外参数 */
      extraJvmArgs: instanceSettingsResolved?.extraJvmArgs || [],
      extraGameArgs: instanceSettingsResolved?.extraGameArgs || [],
      extraEnv: instanceSettingsResolved?.envVars || {},
      windowTitle: instanceSettingsResolved?.windowTitle || '',
      customInfo: instanceSettingsResolved?.customInfo || '',
      autoJoinServer: instanceSettingsResolved?.autoJoinServer || '',
      account,
      /* Step 2：把发起调用的渲染进程传下去，用于实时 java-log IPC */
      webContents: _event?.sender || null,
    });
    return result;
  });

  /* ------------------------------ 版本实例（首页下拉 / 实例管理页） ------------------------------ */
  handle(CHANNELS.instancesList, async () => {
    const report = instances.listInstances({ versionsDir, configVersion: config.lastVersionId || '' });
    // 物理级扫描（痛点三）：配置指向的版本已不在磁盘 → 立刻清空，避免"幽灵当前版本"
    if (report.configVersionMissing) {
      config = { ...config, lastVersionId: '' };
      if (deps.configStore?.patch) { try { await deps.configStore.patch({ lastVersionId: '' }); } catch { /* 忽略 */ } }
      report.configCleared = true;
    }
    return report;
  });

  /* ══════════════════════════════════════════════════════════════════════
     第 106 轮：单个实例的独立设置（对照参考图 1-3 的功能）
     ══════════════════════════════════════════════════════════════════════ */
  /** 把一个实例 id 解析成真实目录，并校验它确实在 versions 下 */
  function instanceDirOf(id) {
    const name = String(id || '').trim();
    if (!name) throw new Error('缺少实例 id');
    if (name.includes('..') || name.includes('/') || name.includes('\\')) {
      throw new Error('实例 id 非法');
    }
    const dir = path.join(versionsDir, name);
    if (!fs.existsSync(dir)) throw new Error(`实例不存在：${name}`);
    return dir;
  }

  handle(CHANNELS.instanceSettingsGet, async (_event, { id } = {}) => {
    const dir = instanceDirOf(id);
    const settings = instanceSettings.readSettings(dir);
    const resources = instanceSettings.listInstanceResources(dir);
    /* 附带解析后的实际启动参数，界面可以显示「实际会用 6144 MB」 */
    const resolved = instanceSettings.resolveLaunchOptions({
      settings,
      globalConfig: config,
      systemMemoryMb: Math.round(os.totalmem() / 1048576),
    });
    return { id: String(id), dir, settings, resolved, resources };
  });

  handle(CHANNELS.instanceSettingsPatch, async (_event, { id, patch } = {}) => {
    const dir = instanceDirOf(id);
    const settings = instanceSettings.writeSettings(dir, patch || {});
    const resolved = instanceSettings.resolveLaunchOptions({
      settings,
      globalConfig: config,
      systemMemoryMb: Math.round(os.totalmem() / 1048576),
    });
    return { ok: true, settings, resolved };
  });

  handle(CHANNELS.instanceResources, async (_event, { id } = {}) => {
    const dir = instanceDirOf(id);
    return { id: String(id), items: instanceSettings.listInstanceResources(dir) };
  });

  handle(CHANNELS.instanceOpenFolder, async (_event, { id, kind } = {}) => {
    const dir = instanceDirOf(id);
    /* kind 支持：version（实例根）/ saves / screenshots / mods / resourcepacks / shaderpacks */
    const map = { version: '', saves: 'saves', screenshots: 'screenshots', mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks' };
    const sub = Object.prototype.hasOwnProperty.call(map, String(kind)) ? map[String(kind)] : '';
    const target = sub ? path.join(dir, sub) : dir;
    fs.mkdirSync(target, { recursive: true });
    const error = await shell.openPath(target);
    return { ok: !error, dir: target, error: error || '' };
  });

  /* ------------------------------ 运行中的实例（第 108 轮） ------------------------------ */
  handle(CHANNELS.instancesRunning, async () => ({ items: runningRegistry.listRunning() }));
  handle(CHANNELS.instancesStop, async (_event, { id } = {}) => {
    if (!id) throw new Error('缺少实例 id');
    return runningRegistry.stop(String(id));
  });

  /* ------------------------------ 实例导出（第 106 轮） ------------------------------ */
  handle(CHANNELS.instanceExportItems, async (_event, { id } = {}) => {
    const dir = instanceDirOf(id);
    /* 返回可选项 + 每项的实际体积，界面可以显示「12 个文件 · 3.4 MB」 */
    const items = instanceExport.EXPORT_ITEMS.map((it) => {
      const m = instanceExport.measureItem(dir, it);
      return {
        key: it.key, label: it.label, hint: it.hint,
        default: it.default, files: m.files, bytes: m.bytes,
        available: m.files > 0,
      };
    });
    return { id: String(id), items };
  });

  /* ★ 第 113 轮重写（用户反馈）：「你的导出好搞笑，自己导出的自己解析失败？」
     -------------------------------------------------------------------------
     旧实现导出的是「普通 zip + 自定义 json」，既不是 .mrpack 也没有
     modrinth.index.json，所以 WMC 自己、PCL2、Modrinth App 全都认不出来。

     新实现严格按 Modrinth 官方格式：
       pack.mrpack (zip)
       ├── modrinth.index.json   ← 必须有 game / formatVersion / dependencies
       └── overrides/            ← 所有文件（本地资源没有 CDN 地址，必须走这里）
     ------------------------------------------------------------------------- */
  handle(CHANNELS.instanceExport, async (event, { id, items = [], packName, packVersion, packSelection } = {}) => {
    const dir = instanceDirOf(id);
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    const safe = String(packName || id).replace(/[\\/:*?"<>|]/g, '_');
    const picked = await dialog.showSaveDialog(win, {
      title: '导出实例为 Modrinth 整合包',
      /* ★ 第 117 轮：PCL2 导出的就是 .zip（内含 modrinth.index.json），
         所以默认也用 .zip —— 双击能直接看到内容，拖进 PCL2 也能识别 */
      defaultPath: path.join(currentGameDir(), safe + '.zip'),
      buttonLabel: '导出',
      filters: [
        { name: '整合包压缩包', extensions: ['zip'] },
        { name: 'Modrinth 整合包', extensions: ['mrpack'] },
      ],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };

    /* 用户手输的文件名可能没有 .mrpack 后缀 —— 补上，否则 PCL2 不认 */
    let destPath = picked.filePath;
    /* 两种后缀都接受（内容一样，都是标准 mrpack） */
    if (!/\.(mrpack|zip)$/i.test(destPath)) destPath += '.zip';

    const sender = event?.sender;
    const onProgress = (p) => {
      try {
        if (sender && !sender.isDestroyed()) {
          sender.send(CHANNELS.catalogProgress, {
            id: String(id),
            progress: p.total ? Math.min(1, p.done / p.total) : 0.5,
            message: p.message || '',
          });
        }
      } catch { /* 忽略 */ }
    };

    try {
      const result = await instanceExport.exportMrpack({
        instanceDir: dir,
        id,
        items,
        destPath,
        packName,
        packVersion,
        packSelection,
        onProgress,
      });
      try {
        sender?.send?.(CHANNELS.catalogProgress, { id: String(id), progress: 1, message: '导出完成' });
      } catch { /* 忽略 */ }
      return result;
    } catch (error) {
      throw new Error('导出失败：' + (error?.message || error));
    }
  });

  /* ══════════════════════════════════════════════════════════════════════════
     第 111 轮：版本设置的完整功能
     ══════════════════════════════════════════════════════════════════════════ */

  /** 图标 / 分类 可选项 */
  handle(CHANNELS.instanceOptions, async () => ({
    icons: instanceSettings.ICON_PRESETS,
    categories: instanceSettings.CATEGORIES,
    system: instanceSettings.systemMemory(),
  }));

  /** 选择自定义图标（Windows 原生打开框） */
  handle(CHANNELS.instancePickIcon, async (event, { id } = {}) => {
    const dir = instanceDirOf(id);
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    const picked = await dialog.showOpenDialog(win, {
      title: '选择版本图标',
      buttonLabel: '使用这个图片',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'ico'] }],
      properties: ['openFile'],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, cancelled: true };

    const src = picked.filePaths[0];
    /* 复制进实例目录，避免原图被移走后图标丢失 */
    const ext = path.extname(src).toLowerCase();
    const dest = path.join(dir, 'wmc-icon' + ext);
    try { fs.copyFileSync(src, dest); } catch (e) { throw new Error('复制图标失败：' + e.message); }

    const settings = instanceSettings.writeSettings(dir, {
      iconType: 'custom',
      customIconPath: dest,
    });
    const bare = ext.replace('.', '');
    const mime = bare === 'jpg' || bare === 'jpeg' ? 'image/jpeg' : (bare === 'ico' ? 'image/x-icon' : 'image/' + bare);
    let dataUrl = '';
    try {
      if (bare !== 'ico') dataUrl = 'data:' + mime + ';base64,' + fs.readFileSync(dest).toString('base64');
    } catch { /* 忽略 */ }
    return { ok: true, settings, path: dest, dataUrl };
  });

  /** 导出启动脚本（.bat，双击直接启动游戏） */
  handle(CHANNELS.instanceExportLaunchScript, async (event, { id } = {}) => {
    const dir = instanceDirOf(id);
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();

    /* 先算真实启动参数（dryRun，不真的启动） */
    const plan = await instances.launchInstance({
      versionsDir, id, gameDir, launcherDir,
      javaPath: config.javaPath,
      memoryMb: config.maxMemoryMb,
      dryRun: true,
      account: { name: 'Player', uuid: '00000000000000000000000000000000', accessToken: 'x', type: 'offline' },
    });
    if (!plan?.args) {
      throw new Error('无法生成启动参数：' + (plan?.reason || '未知原因'));
    }

    const args = plan.args;
    const cpIdx = args.findIndex((a) => a === '-cp' || a === '-classpath');
    let javawPath = plan.javawPath || '';
    let jvmArgs = [];
    let classpath = '';
    let mainClass = '';
    let gameArgs = [];

    if (cpIdx >= 0) {
      jvmArgs = args.slice(0, cpIdx);
      classpath = args[cpIdx + 1] || '';
      mainClass = args[cpIdx + 2] || '';
      gameArgs = args.slice(cpIdx + 3);
    } else {
      const mi = args.findIndex((a) => !String(a).startsWith('-'));
      jvmArgs = args.slice(0, Math.max(0, mi));
      mainClass = args[mi] || '';
      gameArgs = args.slice(mi + 1);
    }

    /* javaw 优先（不弹黑框） */
    if (javawPath) javawPath = javawPath.replace(/java\.exe$/i, 'javaw.exe');

    const safeName = String(id).replace(/[\\/:*?"<>|]/g, '_');
    const picked = await dialog.showSaveDialog(win, {
      title: '导出启动脚本',
      defaultPath: path.join(currentGameDir(), safeName + '-启动.bat'),
      buttonLabel: '保存',
      filters: [{ name: 'Windows 批处理', extensions: ['bat'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };

    const result = launchScript.writeBat(picked.filePath, {
      javaPath: javawPath,
      jvmArgs, mainClass, gameArgs, classpath,
      workDir: dir,
      title: 'WMC · ' + id,
    });
    return { ok: true, path: result.path, bytes: result.bytes, hint: '双击这个 .bat 就能直接启动游戏' };
  });

  /** 补全文件（缺什么补什么） */
  handle(CHANNELS.instanceRepair, async (event, { id } = {}) => {
    const sender = event.sender;
    const onProgress = (payload) => {
      if (!sender.isDestroyed()) sender.send(CHANNELS.installProgress, payload);
    };
    return installService.repairInstance({
      versionsDir, gameDir, id,
      javaPath: config.javaPath || '',
      onProgress,
    });
  });

  /* ★ 第 116 轮（用户反馈）：「在实例管理里面的版本设置的模组那些，
     在里面没有图标」。
     -------------------------------------------------------------------------
     模组的图标就在 jar 里（icon.png），用标准 zip 中央目录解析即可取出，
     不需要第三方库。缓存进内存，避免每次列目录都读一遍 zip。 */
  const jarIconCache = new Map();

  /**
   * 从 jar/zip 里取出 icon.png，返回 data URL
   * @param {string} jarPath
   * @returns {string} '' 表示没有
   */
  function readJarIcon(jarPath) {
    /* [第 154 轮] 用户反馈「每次打开版本设置慢」。
       实测：200 个 1MB 模组，列 mods 目录要 293ms。
       根因是这里把**整个 jar 读进内存**（fs.readFileSync），
       200 个模组就是读 200MB，纯属浪费 —— 图标只有几 KB。
       现在改成按需读取：
         ① 只读文件尾部 66KB 找 EOCD
         ② 只读中央目录（一般几 KB）
         ③ 命中图标后再只读那一条数据
       每个文件从 ~1MB 降到 ~70KB。 */
    const key = jarPath;
    if (jarIconCache.has(key)) return jarIconCache.get(key);

    let result = '';
    let fd = -1;
    try {
      const st = fs.statSync(jarPath);
      if (st.size > 500 * 1024 * 1024) { jarIconCache.set(key, ''); return ''; }
      const size = st.size;
      if (size < 22) { jarIconCache.set(key, ''); return ''; }

      fd = fs.openSync(jarPath, 'r');

      /* ① 尾部找 EOCD */
      const tailLen = Math.min(size, 66000);
      const tail = Buffer.alloc(tailLen);
      fs.readSync(fd, tail, 0, tailLen, size - tailLen);

      let eocdInTail = -1;
      for (let i = tail.length - 22; i >= 0; i -= 1) {
        if (tail.readUInt32LE(i) === 0x06054b50) { eocdInTail = i; break; }
      }
      if (eocdInTail < 0) { jarIconCache.set(key, ''); return ''; }

      const count = tail.readUInt16LE(eocdInTail + 10);
      const cdOffset = tail.readUInt32LE(eocdInTail + 16);
      if (cdOffset <= 0 || cdOffset >= size) { jarIconCache.set(key, ''); return ''; }

      /* ② 只读中央目录（最多 128KB，够几千个条目） */
      const cdLen = Math.min(size - cdOffset, 128 * 1024);
      const cd = Buffer.alloc(cdLen);
      fs.readSync(fd, cd, 0, cdLen, cdOffset);

      const CANDIDATES = ['icon.png', 'logo.png', 'pack.png', 'assets/icon.png'];
      let p2 = 0;

      for (let n = 0; n < count; n += 1) {
        if (p2 + 46 > cd.length) break;
        if (cd.readUInt32LE(p2) !== 0x02014b50) break;

        const method = cd.readUInt16LE(p2 + 10);
        const compSize = cd.readUInt32LE(p2 + 20);
        const nameLen = cd.readUInt16LE(p2 + 28);
        const extraLen = cd.readUInt16LE(p2 + 30);
        const commentLen = cd.readUInt16LE(p2 + 32);
        const localOff = cd.readUInt32LE(p2 + 42);
        const name = cd.slice(p2 + 46, p2 + 46 + nameLen).toString('utf8');

        const hit = CANDIDATES.find((c) => name === c || name.endsWith('/' + c));
        if (hit) {
          /* ③ 只读这一条：先 30 字节 local header，再读数据 */
          if (localOff + 30 <= size && compSize > 0 && compSize < 4 * 1024 * 1024) {
            const lh = Buffer.alloc(30);
            fs.readSync(fd, lh, 0, 30, localOff);
            if (lh.readUInt32LE(0) === 0x04034b50) {
              const lNameLen = lh.readUInt16LE(26);
              const lExtraLen = lh.readUInt16LE(28);
              const dataStart = localOff + 30 + lNameLen + lExtraLen;
              if (dataStart + compSize <= size) {
                const rawData = Buffer.alloc(compSize);
                fs.readSync(fd, rawData, 0, compSize, dataStart);
                let png = rawData;
                if (method === 8) {
                  const zlib = require('node:zlib');
                  png = zlib.inflateRawSync(rawData);
                }
                if (png.length > 8 && png[0] === 0x89 && png[1] === 0x50) {
                  result = 'data:image/png;base64,' + png.toString('base64');
                }
              }
            }
          }
          break;
        }
        p2 += 46 + nameLen + extraLen + commentLen;
      }
    } catch { /* 解析失败就当没图标 */ }
    finally {
      if (fd >= 0) { try { fs.closeSync(fd); } catch { /* 忽略 */ } }
    }

    /* 缓存有上限，避免长跑内存无限涨 */
    if (jarIconCache.size > 1500) {
      const drop = [...jarIconCache.keys()].slice(0, 500);
      for (const k of drop) jarIconCache.delete(k);
    }
    jarIconCache.set(key, result);
    return result;
  }

  /** 列资源文件 */
  handle(CHANNELS.instanceFiles, async (_event, { id, kind } = {}) => {
    const dir = instanceDirOf(id);
    const map = { mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks', screenshots: 'screenshots' };
    const sub = map[String(kind)] || '';
    if (!sub) throw new Error('不支持的资源类型：' + kind);
    const full = path.join(dir, sub);
    const items = [];
    try {
      for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const abs = path.join(full, entry.name);
        let st; try { st = fs.statSync(abs); } catch { continue; }
        const disabled = /\.disabled$/i.test(entry.name);
        /* 第 116 轮：带上真实图标（从 jar 里取 icon.png） */
        const isArchive = /\.(jar|zip)$/i.test(entry.name) && !entry.isDirectory();
        const icon = isArchive ? readJarIcon(abs) : '';

        items.push({
          name: entry.name,
          icon,
          displayName: disabled ? entry.name.replace(/\.disabled$/i, '') : entry.name,
          path: abs, size: st.size, mtime: st.mtimeMs,
          enabled: !disabled, isDir: entry.isDirectory(),
        });
      }
    } catch { /* 目录不存在 = 空 */ }
    items.sort((a, b) => b.mtime - a.mtime);
    return { id, kind, dir: full, items, total: items.length };
  });

  /** 启用 / 禁用资源（加 .disabled 后缀） */
  handle(CHANNELS.instanceToggleFile, async (_event, { id, kind, name, enabled } = {}) => {
    const dir = instanceDirOf(id);
    const map = { mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks' };
    const sub = map[String(kind)];
    if (!sub) throw new Error('不支持的类型：' + kind);
    const base = path.join(dir, sub);
    const from = path.join(base, String(name));
    const isDisabled = /\.disabled$/i.test(String(name));
    const plain = isDisabled ? String(name).replace(/\.disabled$/i, '') : String(name);
    const target = enabled ? path.join(base, plain) : path.join(base, plain + '.disabled');
    const src = fs.existsSync(from) ? from : path.join(base, isDisabled ? plain : plain + '.disabled');
    if (!fs.existsSync(src)) throw new Error('文件不存在：' + name);
    if (path.normalize(src).toLowerCase() === path.normalize(target).toLowerCase()) {
      return { ok: true, name: path.basename(target), enabled: !!enabled, unchanged: true };
    }
    if (fs.existsSync(target)) throw new Error('目标文件已存在：' + path.basename(target));
    fs.renameSync(src, target);
    return { ok: true, name: path.basename(target), enabled: !!enabled };
  });

  /** 删除资源（移到回收目录） */
  handle(CHANNELS.instanceDeleteFiles, async (_event, { id, kind, names = [] } = {}) => {
    const dir = instanceDirOf(id);
    const map = { mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks', screenshots: 'screenshots' };
    const sub = map[String(kind)];
    if (!sub) throw new Error('不支持的类型：' + kind);
    const base = path.join(dir, sub);
    const recycle = path.join(currentGameDir(), 'backups', 'deleted-files');
    fs.mkdirSync(recycle, { recursive: true });
    const moved = [];
    const failed = [];
    for (const name of names) {
      const src = path.join(base, String(name));
      if (!fs.existsSync(src)) { failed.push(name + '：不存在'); continue; }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const dest = path.join(recycle, stamp + '_' + String(name));
      try { fs.renameSync(src, dest); moved.push({ name, movedTo: dest }); }
      catch (e) { failed.push(name + '：' + e.message); }
    }
    return { ok: failed.length === 0, moved, failed, recycle };
  });

  /** 复制资源到用户选的位置 */
  handle(CHANNELS.instanceCopyFiles, async (event, { id, kind, names = [] } = {}) => {
    const dir = instanceDirOf(id);
    const map = { mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks', screenshots: 'screenshots' };
    const sub = map[String(kind)];
    if (!sub) throw new Error('不支持的类型：' + kind);
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    const picked = await dialog.showOpenDialog(win, {
      title: '复制到…', buttonLabel: '复制到这里', properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, cancelled: true };
    const destDir = picked.filePaths[0];
    const base = path.join(dir, sub);
    const copied = [];
    const failed = [];
    for (const name of names) {
      const src = path.join(base, String(name));
      if (!fs.existsSync(src)) { failed.push(name + '：不存在'); continue; }
      try { fs.copyFileSync(src, path.join(destDir, String(name))); copied.push(name); }
      catch (e) { failed.push(name + '：' + e.message); }
    }
    return { ok: failed.length === 0, copied, failed, destDir };
  });

  /** 在资源管理器定位文件 */
  handle(CHANNELS.instanceRevealFile, async (_event, { id, kind, name } = {}) => {
    const dir = instanceDirOf(id);
    const map = { mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks', screenshots: 'screenshots', saves: 'saves' };
    const sub = map[String(kind)] || '';
    const target = name ? path.join(dir, sub, String(name)) : path.join(dir, sub);
    if (name && fs.existsSync(target)) shell.showItemInFolder(target);
    else { const e = await shell.openPath(path.dirname(target)); if (e) throw new Error(e); }
    return { ok: true, path: target };
  });
  /* ★ 第 113 轮（用户要求）：「在版本设置页面的 mod 页面，
     模组右键可以打开此模组的下载页面，资源包和光影包也是一样」
     -------------------------------------------------------------------------
     实现思路：Modrinth 提供 version_file 接口，
       拿本地文件的 sha1 反查它属于哪个项目 → 得到项目页面 URL。
     这样不需要解析 jar 里的 mods.toml，命中率最高，且对资源包/光影包同样有效。
     ------------------------------------------------------------------------- */
  /* ══════════════════════════════════════════════════════════════════════════
     ★ 第 129 轮根因修复（用户反馈）：「检测这个模组是不是此版本的最新模组是假的」
     -------------------------------------------------------------------------
     病情：「可更新」分类永远是 0，不管是真有没有更新。

     根因：前端 `if (state.filter === 'updatable') return false;`
           —— 这个分类**压根没实现**，只是占位。

     现在真正实现（参考 PCL2 的 LocalResourceLoaders 思路）：
       ① 对每个 jar 算 sha1
       ② 批量 POST /v2/version_files 反查它在 Modrinth 上的项目
       ③ 查该项目对「当前实例的 MC 版本 + 加载器」可用的最新版本
       ④ 比对：本地版本的 id ≠ 最新版本 id → 可更新

     为什么批量：50 个模组逐个查要 100 次请求，批量只要 1+N 次。
     ------------------------------------------------------------------------- */
  /* ══════════════════════════════════════════════════════════════════════
     [第 155 轮] 「检测可更新」加速（用户要求「像 PCL2 一秒检测好」）
     ----------------------------------------------------------------------
     原来每次检测都要：
       ① 读全部文件算 sha1
       ② 批量 POST /v2/version_files 反查项目
       ③ 逐个项目查最新版本（并发 6）
     200 个模组大概十几秒。

     现在加两层磁盘缓存（<userData>/mod-update-cache.json）：
       · sha1 → { projectId, versionId, versionNumber }
         sha1 对应的版本是**永不变化**的，所以这条永久缓存，查过就不再查。
       · "<projectId>|<mc>|<loader>" → { at, latestId, latestVersion, latestFile }
         最新版本会变，所以给 30 分钟 TTL。
     命中缓存后，重复检测只剩「读文件算 sha1」这一步（纯本地）。
     并发也从 6 提到 12（Modrinth 限流是每分钟 300 次，12 并发安全）。
     ══════════════════════════════════════════════════════════════════════ */
  const MOD_CACHE_FILE = () => path.join(userDataDir, 'mod-update-cache.json');
  const MOD_CACHE_TTL_MS = 30 * 60 * 1000;

  const readModCache = () => {
    try {
      const j = JSON.parse(fs.readFileSync(MOD_CACHE_FILE(), 'utf8'));
      return {
        sha1: (j && typeof j.sha1 === 'object' && j.sha1) || {},
        latest: (j && typeof j.latest === 'object' && j.latest) || {},
      };
    } catch {
      return { sha1: {}, latest: {} };
    }
  };

  const writeModCache = (cache) => {
    try {
      /* 防止无限增长：sha1 最多留 5000 条，latest 最多 2000 条 */
      const trim = (obj, max) => {
        const keys = Object.keys(obj);
        if (keys.length <= max) return obj;
        const out = {};
        for (const k of keys.slice(-max)) out[k] = obj[k];
        return out;
      };
      fs.mkdirSync(path.dirname(MOD_CACHE_FILE()), { recursive: true });
      fs.writeFileSync(MOD_CACHE_FILE(), JSON.stringify({
        sha1: trim(cache.sha1, 5000),
        latest: trim(cache.latest, 2000),
        updatedAt: new Date().toISOString(),
      }), 'utf8');
    } catch { /* 缓存写不进去不影响检测 */ }
  };

  handle(CHANNELS.instanceCheckUpdates, async (_event, { id, kind } = {}) => {
    const dir = instanceDirOf(id);
    const map = { mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks' };
    const sub = map[String(kind)];
    if (!sub) throw new Error('不支持的类型：' + kind);

    const baseDir = path.join(dir, sub);
    let names = [];
    try { names = fs.readdirSync(baseDir).filter((n) => !n.startsWith('.') && /\.(jar|zip)$/i.test(n)); }
    catch { names = []; }

    if (!names.length) return { items: [], checked: 0, upgradable: 0 };

    const plan = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'wmc-install.json'), 'utf8')); } catch { return {}; } })();
    const mcVersion = String(plan.mcVersion || '');
    const loader = String(plan.loader || '').toLowerCase();

    const crypto = require('node:crypto');
    const UA = { 'User-Agent': 'WMC-Launcher/1.0' };

    /* ① 算 sha1 */
    const sha1Of = new Map();
    for (const name of names) {
      try {
        const buf = fs.readFileSync(path.join(baseDir, name));
        sha1Of.set(crypto.createHash('sha1').update(buf).digest('hex'), name);
      } catch { /* 跳过 */ }
    }

    /* ② 批量反查（一次最多 100 个） */
    const paperMap = new Map();   // name → { projectId, versionId, versionNumber }
    const modCache = readModCache();
    let cacheHit = 0;

    /* 先用磁盘缓存填一遍：sha1 对应的版本永不变化，命中就不用再查 */
    for (const [sha1, name] of sha1Of.entries()) {
      const hit = modCache.sha1[sha1];
      if (hit && hit.projectId) {
        paperMap.set(name, hit);
        cacheHit += 1;
      }
    }

    /* 只把没命中的送去批量反查 */
    const sha1List = [...sha1Of.entries()]
      .filter(([sha1]) => !modCache.sha1[sha1])
      .map(([sha1]) => sha1);
    for (let i = 0; i < sha1List.length; i += 100) {
      const batch = sha1List.slice(i, i + 100);
      try {
        const res = await fetch('https://api.modrinth.com/v2/version_files?algorithm=sha1', {
          method: 'POST',
          headers: { ...UA, 'Content-Type': 'application/json' },
          body: JSON.stringify({ hashes: batch, algorithm: 'sha1' }),
        });
        if (!res.ok) continue;
        const json = await res.json();
        for (const [sha1, v] of Object.entries(json || {})) {
          const name = sha1Of.get(sha1);
          if (!name) continue;
          const rec = {
            projectId: String(v.project_id || ''),
            versionId: String(v.id || ''),
            versionNumber: String(v.version_number || ''),
          };
          paperMap.set(name, rec);
          modCache.sha1[sha1] = rec;   /* 永久缓存 */
        }
      } catch { /* 网络失败就认为查不到 */ }
    }

    /* ③ 逐个查最新版本（并发 6） */
    const items = [];
    const projects = [...paperMap.entries()];
    let cursor = 0;

    const worker = async () => {
      for (;;) {
        const idx = cursor;
        cursor += 1;
        if (idx >= projects.length) return;
        const [name, info] = projects[idx];
        try {
          const key = info.projectId + '|' + (mcVersion || '') + '|' + (loader || '');
          const cached = modCache.latest[key];
          let latestId = '';
          let latestVersion = '';
          let latestFile = '';

          if (cached && (Date.now() - Number(cached.at || 0)) < MOD_CACHE_TTL_MS) {
            latestId = String(cached.latestId || '');
            latestVersion = String(cached.latestVersion || '');
            latestFile = String(cached.latestFile || '');
          } else {
            const url = new URL(`https://api.modrinth.com/v2/project/${info.projectId}/version`);
            if (mcVersion) url.searchParams.append('game_versions', JSON.stringify([mcVersion]));
            if (loader && loader !== 'vanilla') url.searchParams.append('loaders', JSON.stringify([loader]));
            const res = await fetch(url.toString(), { headers: UA });
            if (!res.ok) continue;
            const versions = await res.json();
            const latest = Array.isArray(versions) ? versions[0] : null;
            if (!latest) continue;
            latestId = String(latest.id || '');
            latestVersion = String(latest.version_number || '');
            latestFile = (latest.files || []).find((f) => f.primary)?.filename || '';
            modCache.latest[key] = { at: Date.now(), latestId, latestVersion, latestFile };
          }

          if (!latestId) continue;
          if (latestId === info.versionId) continue;   // 已是最新
          items.push({
            name,
            projectId: info.projectId,
            currentVersion: info.versionNumber,
            latestVersion,
            latestFile,
          });
        } catch { /* 单个失败不影响其它 */ }
      }
    };

    await Promise.all(Array.from({ length: Math.min(12, projects.length || 1) }, worker));

    /* 把这一轮查到的结果落盘，下次检测直接命中 */
    writeModCache(modCache);

    return {
      items,
      checked: paperMap.size,
      upgradable: items.length,
      unknown: names.length - paperMap.size,
      cacheHit,
    };
  });

  handle(CHANNELS.instanceModPage, async (_event, { id, kind, name } = {}) => {
    const dir = instanceDirOf(id);
    const map = { mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks' };
    const sub = map[String(kind)];
    if (!sub) throw new Error('不支持的类型：' + kind);
    const abs = path.join(dir, sub, String(name));
    if (!fs.existsSync(abs)) throw new Error('文件不存在：' + name);

    /* 算 sha1 */
    const crypto = require('node:crypto');
    const sha1 = crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex');

    /* 查 Modrinth */
    try {
      const res = await fetch('https://api.modrinth.com/v2/version_file/' + sha1, {
        headers: { 'User-Agent': 'WMC-Launcher/1.0' },
      });
      if (res.ok) {
        const version = await res.json();
        const projectId = version?.project_id;
        const slug = version?.version_number || '';
        if (projectId) {
          /* 再取一次项目详情拿 slug（页面 URL 用 slug 更好看） */
          let pageSlug = projectId;
          try {
            const pr = await fetch('https://api.modrinth.com/v2/project/' + projectId, {
              headers: { 'User-Agent': 'WMC-Launcher/1.0' },
            });
            if (pr.ok) {
              const pj = await pr.json();
              if (pj?.slug) pageSlug = pj.slug;
            }
          } catch { /* 用 projectId 兜底 */ }
          return {
            ok: true,
            found: true,
            sha1,
            projectId,
            slug: pageSlug,          // 第 116 轮：前端要用它跳内置详情页
            versionNumber: slug,
            url: 'https://modrinth.com/mod/' + pageSlug,
          };
        }
      }
    } catch { /* 网络失败降级到搜索 */ }

    /* 兜底：用文件名去 Modrinth 搜 */
    const base = String(name).replace(/\.(jar|zip|disabled)$/i, '').replace(/[-_]v?\d+.*$/, '');
    return {
      ok: true,
      found: false,
      sha1,
      guessName: base,
      searchUrl: 'https://modrinth.com/mods?q=' + encodeURIComponent(base),
    };
  });
  /* ★ 第 116 轮（用户提问）：「你的模组更新是下载此版本可以使用的最新版本的模组
     然后把旧的删除嘛？」
     -----------------------------------------------------------------------
     是，就该这么做。之前只有一句「暂不支持批量更新」，现在真正实现：
       ① 用文件 sha1 反查 Modrinth，拿到项目 ID
       ② 查该项目对**当前实例的 MC 版本 + 加载器**可用的最新版本
       ③ 下载新文件到 mods/
       ④ 校验成功后删掉旧文件
       ⑤ 任一步失败就回滚（不删旧的）

     安全底线：新文件**下载并校验成功**之前，绝不删旧文件。
     ----------------------------------------------------------------------- */
  handle(CHANNELS.instanceUpdateMods, async (event, { id, kind, names = [] } = {}) => {
    /* [第 148 轮] 用户反馈：在版本设置里勾选模组批量更新，没有下载浮窗。
       根因：这个 handler 原来的参数是 _event（压根没接），
       于是整个更新过程无法回报任何进度，浮窗自然一片空白。
       现在接住 event，逐个文件推送 catalogProgress（浮窗订阅的就是它）。 */
    const emitProgress = (payload) => {
      try {
        if (event?.sender && !event.sender.isDestroyed()) {
          event.sender.send(CHANNELS.catalogProgress, payload);
        }
      } catch { /* 忽略 */ }
    };
    const dir = instanceDirOf(id);
    const map = { mods: 'mods', resourcepacks: 'resourcepacks', shaderpacks: 'shaderpacks' };
    const sub = map[String(kind)];
    if (!sub) throw new Error('不支持的类型：' + kind);

    const baseDir = path.join(dir, sub);
    const plan = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'wmc-install.json'), 'utf8')); } catch { return {}; } })();
    const mcVersion = String(plan.mcVersion || '');
    const loader = String(plan.loader || '').toLowerCase();

    const crypto = require('node:crypto');
    const results = [];

    /* [第 152 轮] 用户反馈「批量更新还是没有浮窗」。
       原因：有些模组不在 Modrinth 上，会被直接跳过，
       一条进度都不发，浮窗自然不出现。
       现在先发一条「批次任务」，每处理完一个就推进一次，
       无论成功失败用户都能看到在跑。 */
    const batchId = String(id) + '::__batch__';
    const total = Math.max(1, names.length);
    let batchDone = 0;
    const emitBatch = (doneCount, message, progress) => {
      emitProgress({
        id: batchId,
        name: '模组更新',
        progress: progress !== undefined ? progress : Math.min(0.99, doneCount / total),
        message,
      });
    };
    emitBatch(0, `正在更新 ${names.length} 个文件…`, 0);

    for (const name of names) {
      const abs = path.join(baseDir, String(name));
      if (!fs.existsSync(abs)) { results.push({ name, ok: false, reason: '文件不存在' }); continue; }

      try {
        /* ① 反查项目 */
        const sha1 = crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex');
        const vres = await fetch('https://api.modrinth.com/v2/version_file/' + sha1, {
          headers: { 'User-Agent': 'WMC-Launcher/1.0' },
        });
        if (!vres.ok) { results.push({ name, ok: false, reason: '不在 Modrinth 上' }); continue; }
        const cur = await vres.json();
        const projectId = cur?.project_id;
        if (!projectId) { results.push({ name, ok: false, reason: '查不到项目' }); continue; }

        /* ② 查该实例可用的最新版本 */
        const url = new URL('https://api.modrinth.com/v2/project/' + projectId + '/version');
        if (mcVersion) url.searchParams.append('game_versions', JSON.stringify([mcVersion]));
        if (loader && loader !== 'vanilla') url.searchParams.append('loaders', JSON.stringify([loader]));
        const fres = await fetch(url.toString(), { headers: { 'User-Agent': 'WMC-Launcher/1.0' } });
        if (!fres.ok) { results.push({ name, ok: false, reason: '查版本失败' }); continue; }
        const versions = await fres.json();
        const latest = Array.isArray(versions) ? versions[0] : null;
        if (!latest) { results.push({ name, ok: false, reason: '没有匹配的版本' }); continue; }

        /* 已经是这个版本就不用动 */
        if (String(latest.id) === String(cur.id)) {
          results.push({ name, ok: true, unchanged: true, reason: '已是最新' });
          continue;
        }

        const file = (latest.files || []).find((f) => f.primary) || (latest.files || [])[0];
        if (!file?.url) { results.push({ name, ok: false, reason: '没有下载地址' }); continue; }

        /* ③ 下载新文件 */
        const newName = String(file.filename || (name + '.new'));
        const tmpPath = path.join(baseDir, '.wmc-dl-' + Date.now() + '-' + newName);

        /* 带进度下载：浮窗靠这个动 */
        const mb = (v) => (v / 1048576).toFixed(1);
        emitProgress({
          id: String(id) + '::' + name, name: String(newName),
          progress: 0, message: '开始下载 ' + newName,
        });
        try {
          await httpCore.downloadResilient(file.url, tmpPath, {
            sha1: file.hashes?.sha1 || '',
            preferMirror: false,
            timeoutMs: 10 * 60 * 1000,
            onProgress: (pr) => {
              const total = Number(pr.totalBytes || 0);
              const got = Number(pr.receivedBytes || 0);
              const fb = total > 0 ? Math.min(0.99, got / total) : 0;
              const pct = Number(pr.progress) > 0 ? Number(pr.progress) : fb;
              emitProgress({
                id: String(id) + '::' + name, name: String(newName),
                progress: pct, receivedBytes: got, totalBytes: total,
                message: total > 0 ? `${newName}  ${mb(got)} / ${mb(total)} MB` : `${newName}  ${mb(got)} MB`,
              });
            },
          });
        } catch (dlErr) {
          try { fs.rmSync(tmpPath, { force: true }); } catch { /* 忽略 */ }
          emitProgress({ id: String(id) + '::' + name, name: String(newName), progress: 0, message: '下载失败：' + String(dlErr?.message || dlErr).slice(0, 60) });
          results.push({ name, ok: false, reason: '下载失败：' + String(dlErr?.message || dlErr).slice(0, 80) });
          continue;
        }

        /* ④ 再校一次 sha1（downloadResilient 已校过，这里兜底） */
        const newSha1 = crypto.createHash('sha1').update(fs.readFileSync(tmpPath)).digest('hex');
        if (file.hashes?.sha1 && newSha1 !== file.hashes.sha1) {
          try { fs.unlinkSync(tmpPath); } catch { /* 忽略 */ }
          results.push({ name, ok: false, reason: '校验失败，已回滚' });
          continue;
        }

        /* ⑤ 落位 + 删旧 */
        const finalPath = path.join(baseDir, newName);
        try { if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath); } catch { /* 忽略 */ }
        fs.renameSync(tmpPath, finalPath);
        if (path.normalize(abs) !== path.normalize(finalPath)) {
          try { fs.unlinkSync(abs); } catch { /* 删不掉就留着 */ }
        }

        results.push({
          name, ok: true, newName,
          from: String(cur.version_number || ''),
          to: String(latest.version_number || ''),
        });
        emitProgress({ id: String(id) + '::' + name, name: String(newName), progress: 1, message: '已完成 ' + newName });
      } catch (error) {
        results.push({ name, ok: false, reason: String(error?.message || error) });
      }

      /* 不管这一条成功还是失败，批次进度都往前走一格 */
      batchDone += 1;
      emitBatch(batchDone, `已处理 ${batchDone} / ${names.length} 个文件…`);
    }

    /* 批次结束：成功就 100%，全失败也要给个明确结果 */
    const okCount = results.filter((r) => r.ok).length;
    emitProgress({
      id: batchId,
      name: '模组更新',
      progress: 1,
      message: okCount > 0 ? `更新完成：${okCount} / ${names.length}` : '更新结束（没有可更新的）',
    });
    return { ok: okCount > 0, results, updated: okCount, total: names.length };
  });


  /** 从文件安装 mod */
  handle(CHANNELS.instanceInstallModFromFile, async (event, { id } = {}) => {
    const dir = instanceDirOf(id);
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    const picked = await dialog.showOpenDialog(win, {
      title: '选择要安装的 Mod',
      buttonLabel: '安装',
      filters: [{ name: 'Mod 文件', extensions: ['jar', 'zip'] }],
      properties: ['openFile', 'multiSelections'],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, cancelled: true };
    const modsDir = path.join(dir, 'mods');
    fs.mkdirSync(modsDir, { recursive: true });
    const installed = [];
    for (const src of picked.filePaths) {
      const name = path.basename(src);
      try { fs.copyFileSync(src, path.join(modsDir, name)); installed.push(name); }
      catch { /* 单个失败继续 */ }
    }
    return { ok: installed.length > 0, installed, count: installed.length, dir: modsDir };
  });

  /** 存档详情 */
  handle(CHANNELS.instanceSaveDetail, async (_event, { id, name } = {}) => {
    const dir = instanceDirOf(id);
    const worldDir = path.join(dir, 'saves', String(name));
    if (!fs.existsSync(worldDir)) throw new Error('存档不存在：' + name);
    const level = saveService.readLevelDat(path.join(worldDir, 'level.dat')) || {};
    let stat; try { stat = fs.statSync(worldDir); } catch { stat = null; }
    let dirSize = 0;
    const walk = (d) => {
      let list = [];
      try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        const full = path.join(d, e.name);
        try { const st = fs.statSync(full); if (st.isDirectory()) walk(full); else dirSize += st.size; } catch { /* 忽略 */ }
      }
    };
    walk(worldDir);
    return {
      ok: true, name: String(name),
      levelName: level.levelName || String(name),
      createdAt: level.createdAt || 0,
      lastPlayed: level.lastPlayed || 0,
      gameType: level.gameType ?? 0,
      hardcore: !!level.hardcore,
      versionName: level.versionName || '',
      playerCount: Array.isArray(level.players) ? level.players.length : 0,
      datapacks: level.datapacksCount || 0,
      sizeBytes: dirSize, dir: worldDir, mtime: stat?.mtimeMs || 0,
    };
  });

  /** 修改版本（换加载器 / MC 版本） */
  handle(CHANNELS.instanceModify, async (event, { id, mcVersion, loader, loaderVersion } = {}) => {
    const dir = instanceDirOf(id);
    const sender = event.sender;
    const onProgress = (payload) => { if (!sender.isDestroyed()) sender.send(CHANNELS.installProgress, payload); };
    const plan = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'wmc-install.json'), 'utf8')); } catch { return {}; } })();
    const nextMc = String(mcVersion || plan.mcVersion || '');
    const nextLoader = String(loader || plan.loader || 'vanilla');
    const nextLoaderVer = String(loaderVersion || plan.loaderVersion || '');
    if (!nextMc) throw new Error('缺少 Minecraft 版本');
    onProgress({ id, stage: 'modify', progress: 0.02, message: '准备修改版本…' });
    const result = await installService.beginInstall({
      versionId: nextMc, loader: nextLoader, loaderVersion: nextLoaderVer,
      versionsDir, gameDir, overwrite: true,
      isolationName: id, isolated: true,
      source: plan.source || 'official',
      javaPath: config.javaPath || '',
      onProgress: (payload) => onProgress({ ...payload, id }),
    });
    onProgress({ id, stage: 'modify', progress: 1, message: '修改完成' });
    return { ok: true, id, mcVersion: nextMc, loader: nextLoader, loaderVersion: nextLoaderVer, dir: result?.targetDir || dir };
  });

  /** 可切换的加载器版本清单 */
  handle(CHANNELS.instanceLoaderVersions, async (_event, { loader, mcVersion } = {}) => {
    const kind = String(loader || 'vanilla');
    const mc = String(mcVersion || '');
    if (kind === 'vanilla') return { loader: 'vanilla', items: [] };
    try {
      const list = await loaderService.listLoaderVersions({ loader: kind, mcVersion: mc });
      return { loader: kind, mcVersion: mc, items: list?.items || list || [] };
    } catch (error) {
      return { loader: kind, mcVersion: mc, items: [], error: String(error?.message || error) };
    }
  });

  /* ★ 第 112 轮（用户要求）：「删除后的东西都扔进回收站」
     已有的删除操作本来就会移到 backups/deleted（存档）和 backups/deleted-files（资源），
     这里补上「列出 / 恢复 / 清空」三个入口。 */
  handle(CHANNELS.trashList, async () => {
    const roots = [
      path.join(currentGameDir(), 'backups', 'deleted'),
      path.join(currentGameDir(), 'backups', 'deleted-files'),
    ];
    const items = [];
    for (const root of roots) {
      let entries = [];
      try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { entries = []; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const abs = path.join(root, e.name);
        let st; try { st = fs.statSync(abs); } catch { continue; }
        let size = 0;
        if (st.isDirectory()) {
          const walk = (d) => {
            let list = [];
            try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
            for (const x of list) {
              const f = path.join(d, x.name);
              try { const sx = fs.statSync(f); if (sx.isDirectory()) walk(f); else size += sx.size; } catch { /* 忽略 */ }
            }
          };
          walk(abs);
        } else size = st.size;
        items.push({
          name: e.name,
          kind: root.endsWith('deleted') ? 'save' : 'file',
          isDir: st.isDirectory(),
          size,
          mtime: st.mtimeMs,
          path: abs,
          root,
        });
      }
    }
    items.sort((a, b) => b.mtime - a.mtime);
    return { items, total: items.length, roots };
  });

  handle(CHANNELS.trashRestore, async (_event, { names = [], targets = {} } = {}) => {
    const restored = [];
    const failed = [];
    for (const name of names) {
      const roots = [
        path.join(currentGameDir(), 'backups', 'deleted', String(name)),
        path.join(currentGameDir(), 'backups', 'deleted-files', String(name)),
      ];
      let src = '';
      for (const r of roots) { if (fs.existsSync(r)) { src = r; break; } }
      if (!src) { failed.push(name + '：不存在'); continue; }

      /* 恢复目标：存档回该实例 saves，文件回该实例对应目录 */
      const t = targets[name] || '';
      let dest;
      if (t && t.includes('|')) {
        const [instId, sub] = t.split('|');
        dest = path.join(versionsDir, instId, sub, String(name).replace(/^[\w一-龥.-]+_\d{4}-\d{2}-\d{2}T[\d-]+_?/, ''));
      } else {
        /* 没给目标就放到 gameDir 根下，用户自己挪 */
        dest = path.join(currentGameDir(), 'restored', String(name));
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try { fs.renameSync(src, dest); restored.push({ name, to: dest }); }
      catch (e) { failed.push(name + '：' + e.message); }
    }
    return { ok: failed.length === 0, restored, failed };
  });

  handle(CHANNELS.trashEmpty, async () => {
    const roots = [
      path.join(currentGameDir(), 'backups', 'deleted'),
      path.join(currentGameDir(), 'backups', 'deleted-files'),
    ];
    let removed = 0;
    for (const root of roots) {
      let entries = [];
      try { entries = fs.readdirSync(root); } catch { entries = []; }
      for (const name of entries) {
        try { fs.rmSync(path.join(root, name), { recursive: true, force: true }); removed += 1; } catch { /* 忽略 */ }
      }
    }
    return { ok: true, removed };
  });

  /** 可选的 Minecraft 版本清单（修改页用） */
  handle(CHANNELS.instanceMcVersions, async () => {
    try {
      const list = await versions.listVersions({});
      const items = (list?.items || []).map((v) => ({
        id: v.id,
        type: v.type || 'release',
        releaseTime: v.releaseTime || '',
      }));
      return { items, total: items.length };
    } catch (error) {
      return { items: [], total: 0, error: String(error?.message || error) };
    }
  });

  /** 导出时可选的资源包 / 光影包清单 */
  handle(CHANNELS.instanceExportPackOptions, async (_event, { id, kind } = {}) => {
    const dir = instanceDirOf(id);
    const sub = String(kind) === 'shaderpacks' ? 'shaderpacks' : 'resourcepacks';
    const full = path.join(dir, sub);
    const items = [];
    try {
      for (const e of fs.readdirSync(full, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const abs = path.join(full, e.name);
        let st; try { st = fs.statSync(abs); } catch { continue; }
        items.push({ name: e.name, path: abs, size: st.size, checked: true });
      }
    } catch { /* 空 */ }
    return { kind: sub, items, total: items.length };
  });

  /* ------------------------------ 一键修复（只补缺失文件） ------------------------------ */
  handle(CHANNELS.instancesRepair, async (event, params = {}) => {
    const sender = event.sender;
    const onProgress = (payload) => { if (!sender.isDestroyed()) sender.send(CHANNELS.installProgress, payload); };
    return installService.repairInstance({
      versionsDir,
      gameDir,
      id: params.id,
      javaPath: params.javaPath || config.javaPath || '',
      onProgress,
    });
  });

  handle(CHANNELS.instancesRename, async (_event, params = {}) => {
    const result = instances.renameInstance({ versionsDir, from: params.from, to: params.to });
    // 改名后如果配置里指向的还是旧名字，同步改掉（否则首页会显示成「没有版本」）
    if (!result.noop && (config.lastVersionId === result.from)) {
      config = { ...config, lastVersionId: result.to };
      if (deps.configStore?.patch) await deps.configStore.patch({ lastVersionId: result.to });
      result.configUpdated = true;
    }
    return result;
  });

  handle(CHANNELS.instancesReveal, async (_event, params = {}) => {
    // 打开目录前先校验存在性，并把失败原因原样回给前端（前端用国风 Toast 提示，不弹系统框）
    const dir = params.id ? path.join(versionsDir, params.id) : versionsDir;
    try {
      if (!fs.existsSync(dir)) return { ok: false, dir, error: '路径不存在或无法访问' };
      const error = await shell.openPath(dir);
      return { ok: !error, dir, error: error || '' };
    } catch (error) {
      return { ok: false, dir, error: `无法打开：${error?.message || error}` };
    }
  });

  handle(CHANNELS.instancesRemove, async (_event, params = {}) => {
    const result = instances.removeInstance({ versionsDir, id: params.id });
    // 删掉的正好是当前版本 → 清空配置里的 lastVersionId（首页会回到「没有版本」）
    let configCleared = false;
    if (config.lastVersionId === params.id) {
      config = { ...config, lastVersionId: '' };
      if (deps.configStore?.patch) await deps.configStore.patch({ lastVersionId: '' });
      configCleared = true;
    }
    return { ...result, configCleared };
  });

  handle(CHANNELS.accountGet, async () => {
    if (deps.accounts?.current) return deps.accounts.current();
    /* 统一走 handleAccountGet：它会先看「当前是不是某个离线槽位」，
       再看「有没有正版账号」，最后才回退默认。
       旧代码这里直接查 msAuth.currentAccount，导致切到离线槽位后
       依然返回默认离线账号（槽位里填的名字和皮肤全丢了）。 */
    return handleAccountGet();
  });

  /* ------------------------------ 微软正版登录 ------------------------------ */

  /* 正在进行的登录会话（同一时刻只允许一个；重新开始会覆盖） */
  let loginSession = null;

  handle(CHANNELS.accountLoginStart, async (_event, params = {}) => {
    /* ═══════════════════════════════════════════════════════════════════
       ★ 第 105 轮：修 AADSTS70000「device_code 已经被使用」
       -----------------------------------------------------------------
       病情（用户实测：一边浏览器显示"大功告成"，启动器却报 AADSTS70000）：
         用户点了「登录」→ 在浏览器授权成功 → 但 poll 还没返回。
         这时用户又点了一次「登录」（或关掉面板重开）：
           · 旧 session 被标记 aborted，但它的 in-flight promise **还在跑**
           · 那个 promise 正拿着**旧的 device_code** 去兑换令牌
           · 同时新 session 生成新 device_code
           → 旧的那个已经用过了 → AADSTS70000

       修法：开新会话前，**先等旧会话的 in-flight 彻底结束**（最多等 3 秒），
       再把它置空。这样绝不会有两个兑换请求同时用不同 device_code 撞在一起。
       ═══════════════════════════════════════════════════════════════════ */
    if (loginSession) {
      loginSession.aborted = true;
      if (loginSession.inflight) {
        try {
          await Promise.race([
            loginSession.inflight.catch(() => {}),
            new Promise((r) => setTimeout(r, 3000)),
          ]);
        } catch { /* 旧会话失败无所谓 */ }
      }
      loginSession = null;
    }
    const device = await msAuth.startDeviceCode({ clientId: params.clientId });
    loginSession = {
      device,
      aborted: false,
      startedAt: Date.now(),
      completed: null,
    };
    return {
      ok: true,
      userCode: device.userCode,
      verificationUri: device.verificationUri,
      verificationUriComplete: device.verificationUriComplete,
      expiresIn: device.expiresIn,
      interval: device.interval,
      message: device.message,
    };
  });

  handle(CHANNELS.accountLoginPoll, async (_event, params = {}) => {
    const session = loginSession;
    if (!session) {
      const error = new Error('没有进行中的登录，请先点击「微软登录」');
      error.code = 'NO_SESSION';
      throw error;
    }
    if (params.userCode && String(params.userCode) !== session.device.userCode) {
      const error = new Error('设备码不匹配（可能又开了一次登录），请重新发起');
      error.code = 'SESSION_MISMATCH';
      throw error;
    }

    /* 已经有结果就直接返回（前端重复 poll 时不重复跑链路） */
    if (session.completed) return session.completed;

    /* ═══════════════════════════════════════════════════════════════════════
       ★ 关键修复：同一个 device_code 只能被兑换一次
       -----------------------------------------------------------------------
       病情：前端每 5 秒 poll 一次，每次 poll 都会进到 msAuth.pollDeviceToken
       内部**完整轮询**（它自己每 5 秒问一次微软）。于是两个 poll 并发：
         · 第一个请求兑换成功 → 拿到 token
         · 第二个请求拿同一个 device_code 再兑换一次
           → 微软回 AADSTS70000: 提供的输入参数 'device_code' 已经被使用
       用户看到的就是「明明登录成功了，却弹一个红色错误」。

       修法：poll 幂等化。第一次调用创建**唯一的 in-flight promise** 并缓存，
       后续调用直接 await 同一个 promise。这样无论前端多频繁 poll，
       都只会有一个兑换请求在跑。
       ═══════════════════════════════════════════════════════════════════════ */
    if (session.inflight) return session.inflight;

    session.inflight = (async () => {
      try {
        const token = await msAuth.pollDeviceToken({
          clientId: session.device.clientId,
          deviceCode: session.device.deviceCode,
          interval: session.device.interval,
          expiresIn: session.device.expiresIn,
          shouldAbort: () => session.aborted,
        });
        const result = await msAuth.completeChain(token.access_token);
        const stored = msAuth.saveAccount(userDataDir, {
          ...result,
          refreshToken: token.refresh_token || '',
          clientId: session.device.clientId,
        });
        session.completed = { ok: true, account: toPublicAccount(stored) };
        return session.completed;
      } catch (error) {
        session.aborted = true;
        loginSession = null;
        const wrapped = new Error(String(error?.message || error));
        wrapped.code = error?.code || 'LOGIN_FAILED';
        wrapped.hint = error?.hint || '';
        wrapped.aadsts = error?.aadsts || '';
        throw wrapped;
      } finally {
        session.inflight = null;
      }
    })();

    return session.inflight;
  });

  handle(CHANNELS.accountLoginCancel, async () => {
    if (loginSession) loginSession.aborted = true;
    loginSession = null;
    return { ok: true, cancelled: true };
  });

  handle(CHANNELS.accountList, async () => {
    const data = msAuth.readAccounts(userDataDir);
    return {
      currentId: data.currentId,
      accounts: data.accounts.map(toPublicAccount),
    };
  });

  handle(CHANNELS.accountSwitch, async (_event, { id } = {}) => {
    if (!id) throw new Error('缺少要切换的账号 id');
    /* 切到离线账号：清掉 currentId 即可 */
    if (String(id) === 'local-default' || String(id) === 'offline') {
      msAuth.writeAccounts(userDataDir, { ...msAuth.readAccounts(userDataDir), currentId: '' });
      return { ok: true, account: await handleAccountGet() };
    }
    const target = msAuth.setCurrentAccount(userDataDir, String(id));
    if (!target) throw new Error(`账号不存在：${id}`);
    return { ok: true, account: toPublicAccount(target) };
  });

  handle(CHANNELS.accountLogout, async (_event, { id } = {}) => {
    const data = msAuth.readAccounts(userDataDir);
    const targetId = id || data.currentId;
    if (!targetId) return { ok: true, removed: 0 };
    const result = msAuth.removeAccount(userDataDir, targetId);
    return { ok: true, ...result };
  });

  handle(CHANNELS.accountRefresh, async () => {
    const stored = msAuth.currentAccount(userDataDir);
    if (!stored) return { ok: false, reason: '当前没有正版账号' };
    const fresh = await msAuth.ensureFreshAccount(userDataDir, stored, (_s) => { /* 进度不推前端 */ });
    return { ok: true, account: fresh ? toPublicAccount(fresh) : null };
  });

  /* ══════════════════════════════════════════════════════════════════════
     离线账号（4 个名字槽位）与皮肤
     ----------------------------------------------------------------------
     设计要点（用户明确要求）：
       · 正版账号**一直保留**，切到离线只是换 currentId，正版令牌不删
       · 离线可存 4 个名字，随时切换 / 改名 / 删除
       · 离线皮肤优先级：自定义导入 > 同名正版玩家 > 默认
     ══════════════════════════════════════════════════════════════════════ */

  /** 当前正在使用的是哪个离线槽位（currentId = offline-slot-N） */
  function currentOfflineSlotIndex() {
    const store = offlineAcc.readStore(userDataDir);
    const m = String(store.currentId || '').match(/^offline-slot-(\d+)$/);
    return m ? Number(m[1]) : -1;
  }

  handle(CHANNELS.accountOfflineSlots, async () => {
    const slots = offlineAcc.listOfflineSlots(userDataDir);
    const currentIndex = currentOfflineSlotIndex();
    /* 给每个非空槽位解析出「最终皮肤」，前端可直接渲染 */
    const enriched = await Promise.all(slots.map(async (slot) => {
      if (slot.empty) return { ...slot, current: false };
      const skin = await offlineAcc.resolveOfflineSkin(userDataDir, slot);
      return {
        ...slot,
        ...skin,
        current: slot.index === currentIndex,
        uuidDashed: slot.uuidDashed || offlineAcc.offlineUuid(slot.name),
      };
    }));
    return { slots: enriched, currentIndex, total: offlineAcc.OFFLINE_SLOTS };
  });

  handle(CHANNELS.accountOfflineSave, async (_event, params = {}) => {
    const record = await offlineAcc.saveOfflineSlot(userDataDir, params);
    const skin = await offlineAcc.resolveOfflineSkin(userDataDir, record);
    return { ok: true, slot: { ...record, ...skin } };
  });

  handle(CHANNELS.accountOfflineRemove, async (_event, { slot } = {}) => {
    return { ok: true, ...offlineAcc.removeOfflineSlot(userDataDir, slot) };
  });

  /* 导入自定义皮肤贴图：弹系统文件框选 png，复制到 userData/skins/ */
  handle(CHANNELS.accountOfflinePickSkin, async (_event, { slot } = {}) => {
    const picked = await dialog.showOpenDialog({
      title: '选择皮肤贴图（64×64 或 64×32 的 PNG）',
      properties: ['openFile'],
      filters: [{ name: '皮肤贴图', extensions: ['png', 'jpg', 'jpeg'] }],
    });
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, cancelled: true };

    const slotIndex = Number(slot);
    const slots = offlineAcc.listOfflineSlots(userDataDir);
    const target = slots.find((s) => s.index === slotIndex);
    if (!target || target.empty) throw new Error('请先给这个槽位填一个名字，再导入皮肤');

    const imported = offlineAcc.importSkinFile(userDataDir, {
      sourcePath: picked.filePaths[0],
      name: `${target.name}-slot${slotIndex}`,
    });
    const record = await offlineAcc.saveOfflineSlot(userDataDir, {
      slot: slotIndex,
      name: target.name,
      skinMode: 'custom',
      customSkinPath: imported.path,
    });
    const skin = await offlineAcc.resolveOfflineSkin(userDataDir, record);
    return { ok: true, slot: { ...record, ...skin }, file: imported };
  });

  /* 清掉自定义皮肤，回到「自动（同名正版）」 */
  handle(CHANNELS.accountOfflineClearSkin, async (_event, { slot } = {}) => {
    const slotIndex = Number(slot);
    const slots = offlineAcc.listOfflineSlots(userDataDir);
    const target = slots.find((s) => s.index === slotIndex);
    if (!target || target.empty) throw new Error('槽位为空');
    const record = await offlineAcc.saveOfflineSlot(userDataDir, {
      slot: slotIndex,
      name: target.name,
      skinMode: 'auto',
      customSkinPath: '',
    });
    const skin = await offlineAcc.resolveOfflineSkin(userDataDir, record);
    return { ok: true, slot: { ...record, ...skin } };
  });

  /* 切到某个离线槽位（正版账号保留不动） */
  handle(CHANNELS.accountUseOffline, async (_event, { slot } = {}) => {
    const slotIndex = Number(slot);
    const slots = offlineAcc.listOfflineSlots(userDataDir);
    const target = slots.find((s) => s.index === slotIndex);
    if (!target || target.empty) throw new Error('这个槽位还没有名字');
    const store = offlineAcc.readStore(userDataDir);
    store.currentId = `offline-slot-${slotIndex}`;
    offlineAcc.writeStore(userDataDir, store);
    return { ok: true, account: await handleAccountGet() };
  });

  /* 切回正版账号 */
  handle(CHANNELS.accountUsePremium, async () => {
    const store = msAuth.readAccounts(userDataDir);
    const premium = store.accounts.find((a) => a.type === 'msa');
    if (!premium) throw new Error('还没有登录过正版账号，请先点「使用微软账号登录」');
    store.currentId = premium.id;
    msAuth.writeAccounts(userDataDir, store);
    return { ok: true, account: await handleAccountGet() };
  });

  /* ══════════════════════════════════════════════════════════════════════
     正版账号的资料操作
     ----------------------------------------------------------------------
     ⚠ 这里必须说实话：「修改皮肤 / 改名 / 改密码 / 兑换 CDKEY」都不是
     启动器能靠一个接口完成的。Minecraft 的档案修改走的是 Mojang 的
     profile 页面（需要浏览器会话 + 人机验证），微软账号的密码/CDKEY 走
     account.microsoft.com。启动器能做的是**用系统浏览器打开对应页面**，
     而不是假装自己改成功了。
     ══════════════════════════════════════════════════════════════════════ */
  handle(CHANNELS.accountProfileAction, async (_event, { action, uuid } = {}) => {
    const URLS = {
      /* 皮肤：官方皮肤编辑页（要登录，但会带上当前账号上下文） */
      changeSkin: 'https://www.minecraft.net/zh-hans/msaprofile/mygames/editskin',
      /* 披风：官方披风页 */
      changeCape: 'https://www.minecraft.net/zh-hans/msaprofile/mygames/editcape',
      /* 改玩家名（每 30 天一次） */
      changeName: 'https://www.minecraft.net/zh-hans/msaprofile/mygames/editprofile',
      /* 改密码 */
      changePassword: 'https://account.microsoft.com/security',
      /* 兑换 CDKEY */
      redeemCode: 'https://www.minecraft.net/zh-hans/redeem',
      /* 账号总览 */
      accountHome: 'https://www.minecraft.net/zh-hans/msaprofile/mygames',
    };
    const url = URLS[action];
    if (!url) throw new Error(`不认识的操作：${action}`);
    await shell.openExternal(url);
    return {
      ok: true,
      opened: url,
      note: '已在系统浏览器打开官方页面。这类操作需要你在官网上亲自确认（含人机验证），启动器无法代劳。',
    };
  });

  async function handleAccountGet() {
    const store = offlineAcc.readStore(userDataDir);
    const currentId = String(store.currentId || '');

    /* ① 当前是某个离线槽位 */
    const slotMatch = currentId.match(/^offline-slot-(\d+)$/);
    if (slotMatch) {
      const slots = offlineAcc.listOfflineSlots(userDataDir);
      const slot = slots.find((s) => s.index === Number(slotMatch[1]));
      if (slot && !slot.empty) {
        const skin = await offlineAcc.resolveOfflineSkin(userDataDir, slot);
        return {
          id: `offline-slot-${slot.slot}`,
          name: slot.name,
          type: 'offline',
          typeLabel: '离线登录',
          online: false,
          uuid: slot.uuid || '',
          uuidDashed: slot.uuidDashed || '',
          avatarGlyph: String(slot.name).charAt(0).toUpperCase(),
          skinModel: String(skin.skinVariant || 'classic').toLowerCase(),
          skinUrl: skin.skinUrl || null,
          capeUrl: skin.capeUrl || null,
          skinSource: skin.source || 'default',
          slot: slot.slot,
        };
      }
      /* 槽位被删了 → 回退 */
    }

    /* ② 当前是正版 */
    const stored = msAuth.currentAccount(userDataDir);
    if (stored) return toPublicAccount(stored);

    /* ③ 都没有 → 默认离线档案 */
    return {
      id: 'local-default', name: '冒险者', type: 'offline', typeLabel: '离线登录',
      online: false, uuid: '00000000000000000000000000000000', avatarGlyph: 'W',
      skinModel: 'classic', skinUrl: null, capeUrl: null, skinSource: 'default',
    };
  }

  logger.info?.('[wmc] 主进程 IPC 已注册（含版本清单与整合包安装）');
  return { channels: CHANNELS, gameDir, versionsDir, launcherDir, runCleanup };
}

module.exports = { registerWmcIpc, CHANNELS, readSaves, defaultConfig };