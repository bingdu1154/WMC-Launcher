/**
 * WMC 面板 · 渲染层 ↔ Electron 主进程 适配层
 * ---------------------------------------------------------------------------
 * 设计目标：**面板代码不关心你的 IPC 叫什么名字**。
 *   - 若渲染层存在 window.wmc / window.electronAPI / window.api（按 IPC_MAP.namespace 顺序探测），
 *     优先走真实 IPC；
 *   - 任何一个能力在 IPC 上缺失或报错，就自动降级到内置 mock，并在 console 记录，
 *     因此「面板能跑起来」永远优先于「接口必须齐全」；
 *   - 所有差异集中在下面的 IPC_MAP，你只需要改这一处。

 * 需要的接口（名字随便，改 IPC_MAP 即可）：
 *   config.get / config.patch
 *   sources.list / sources.test
 *   java.list
 *   system.info
 *   catalog.categories / catalog.search
 *   shell.pickDirectory / shell.openPath
 *   download.start / download.cancel  +  事件 download:progress
 */
import {
  mockAccount, mockCategories, mockConfig, mockFortune, mockJavaList, mockQuickEntries,
  mockRecommended, mockRecentWorlds, mockSearch, mockSorts, mockSourceLatency, mockSources, mockSystemInfo,
} from './wmc-mock-data.js';
import { sleep } from './wmc-dom.js';

export const IPC_MAP = {
  /** 依次探测的全局对象名（preload 里 contextBridge.exposeInMainWorld 的名字） */
  namespace: ['wmc', 'WMC', 'electronAPI', 'api'],

  /** 方法路径：既支持嵌套（wmc.config.get），也支持扁平（wmc.configGet） */
  methods: {
    configGet: ['config.get', 'getConfig', 'configGet'],
    configPatch: ['config.patch', 'setConfig', 'configPatch'],
    sources: ['sources.list', 'getSources', 'listSources'],
    sourceTest: ['sources.test', 'testSources', 'speedTest'],
    javaList: ['java.list', 'listJava', 'detectJava'],
    systemInfo: ['system.info', 'getSystemInfo', 'systemInfo'],
    categories: ['catalog.categories', 'getCategories'],
    search: ['catalog.search', 'searchResources'],
    catalogVersions: ['catalog.versions'],
    catalogDetail: ['catalog.detail'],
    catalogSourceOptions: ['catalog.sourceOptions'],
    catalogInstall: ['catalog.install'],
    catalogTarget: ['catalog.target'],
    catalogDeps: ['catalog.deps'],
    catalogFileDeps: ['catalog.fileDeps'],
    catalogOnProgress: ['catalog.onProgress'],
    savesList: ['saves.list'],
    savesBackups: ['saves.backups'],
    savesBackup: ['saves.backup'],
    savesImport: ['saves.import'],
    savesRemove: ['saves.remove'],
    savesReveal: ['saves.reveal'],
    savesLaunch: ['saves.launch'],
    pickDirectory: ['shell.pickDirectory', 'selectDirectory', 'chooseDirectory'],
    openPath: ['shell.openPath', 'openPath', 'revealPath'],
    downloadStart: ['download.start', 'startDownload'],
    downloadCancel: ['download.cancel', 'cancelDownload'],
    windowMinimize: ['window.minimize', 'minimize'],
    windowMaximize: ['window.maximize', 'toggleMaximize'],
    windowClose: ['window.close', 'closeWindow'],
    launchGame: ['game.launch', 'launchGame'],
    accountGet: ['account.get', 'getAccount'],
    /* preload 里账号登录这几个是挂在 window.wmc.account 对象上的，
       路径必须写成 account.loginStart（对应 wmc.account.loginStart），
       不能写成顶层 accountLoginStart（那个名字在 preload 里不存在）。 */
    accountLoginStart: ['account.loginStart'],
    accountLoginPoll: ['account.loginPoll'],
    accountLoginCancel: ['account.loginCancel'],
    accountList: ['account.list'],
    accountSwitch: ['account.switch'],
    accountLogout: ['account.logout'],
    accountRefresh: ['account.refresh'],
    /* 离线槽位与切换（preload 挂在 wmc.account 上，路径写 account.xxx） */
    accountOfflineSlots: ['account.offlineSlots'],
    accountOfflineSave: ['account.offlineSave'],
    accountOfflineRemove: ['account.offlineRemove'],
    accountOfflinePickSkin: ['account.offlinePickSkin'],
    accountOfflineClearSkin: ['account.offlineClearSkin'],
    accountUseOffline: ['account.useOffline'],
    accountUsePremium: ['account.usePremium'],
    accountProfileAction: ['account.profileAction'],
    recentWorlds: ['worlds.recent', 'getRecentWorlds'],
    // ---- 版本清单（真实网络，只在主进程发起）----
    versionsList: ['versions.list', 'listVersions'],
    versionsLatest: ['versions.latest', 'latestVersion'],
    versionsDetail: ['versions.detail', 'versionDetail'],
    versionsSources: ['versions.sources', 'getVersionSources'],
    // ---- 整合包（主进程读文件 / 解压）----
    modpackInspect: ['modpack.inspect', 'inspectModpack', 'inspectPack'],
    modpackInstall: ['modpack.install', 'installModpack', 'installPack'],
    modpackPick: ['modpack.pick', 'pickModpack'],
    modpackPathOf: ['modpack.pathOf', 'pathOf', 'getPathForFile'],
    // ---- 加载器 + 版本安装 ----
    loadersCatalog: ['loaders.catalog', 'getLoaders'],
    loadersVersions: ['loaders.versions', 'listLoaderVersions'],
    installBegin: ['install.begin', 'beginInstall'],
    installOnProgress: ['install.onProgress', 'onInstallProgress'],
    // ---- 版本实例 ----
    instancesList: ['instances.list', 'listInstances'],
    instancesRename: ['instances.rename', 'renameInstance'],
    instancesReveal: ['instances.reveal', 'revealInstance'],
    instancesRemove: ['instances.remove', 'removeInstance', 'uninstallInstance'],
    instancesRepair: ['instances.repair', 'repairInstance'],
    instancesRunning: ['instances.running'],
    instancesStop: ['instances.stop'],
    /* 实例独立设置 */
    instanceSettingsGet: ['instanceSettings.get'],
    instanceSettingsPatch: ['instanceSettings.patch'],
    instanceResources: ['instanceSettings.resources'],
    instanceOpenFolder: ['instanceSettings.openFolder'],
    instanceExportItems: ['instanceSettings.exportItems'],
    instanceExport: ['instanceSettings.export'],
    /* 第 111 轮新增 */
    instanceOptions: ['instanceSettings.options'],
    instancePickIcon: ['instanceSettings.pickIcon'],
    instanceExportLaunchScript: ['instanceSettings.exportLaunchScript'],
    instanceRepair: ['instanceSettings.repair'],
    instanceFiles: ['instanceSettings.files'],
    instanceToggleFile: ['instanceSettings.toggleFile'],
    instanceDeleteFiles: ['instanceSettings.deleteFiles'],
    instanceCopyFiles: ['instanceSettings.copyFiles'],
    instanceRevealFile: ['instanceSettings.revealFile'],
    instanceModPage: ['instanceSettings.modPage'],
    instanceCheckUpdates: ['instanceSettings.checkUpdates'],
    instanceUpdateMods: ['instanceSettings.updateMods'],
    instanceInstallModFromFile: ['instanceSettings.installModFromFile'],
    instanceSaveDetail: ['instanceSettings.saveDetail'],
    instanceModify: ['instanceSettings.modify'],
    instanceLoaderVersions: ['instanceSettings.loaderVersions'],
    instanceExportPackOptions: ['instanceSettings.exportPackOptions'],
    instanceMcVersions: ['instanceSettings.mcVersions'],
    trashList: ['trash.list'],
    trashRestore: ['trash.restore'],
    trashEmpty: ['trash.empty'],
    javaDownload: ['java.download', 'downloadJava'],
    javaPick: ['java.pick', 'pickJava'],
    javaOnProgress: ['java.onProgress', 'onJavaProgress'],
    maintenanceClean: ['maintenance.clean', 'cleanMaintenance'],
    httpInfo: ['http.info', 'getHttpInfo', 'getDownloadInfo'],
    maintenanceOnCleaned: ['maintenance.onCleaned', 'onMaintenanceCleaned'],
  },

  /** 若 preload 只暴露了 ipcRenderer.invoke，用这些 channel 名兜底 */
  channels: {
    configGet: 'wmc:config:get',
    configPatch: 'wmc:config:patch',
    sources: 'wmc:sources:list',
    sourceTest: 'wmc:sources:test',
    javaList: 'wmc:java:list',
    systemInfo: 'wmc:system:info',
    categories: 'wmc:catalog:categories',
    search: 'wmc:catalog:search',
    catalogVersions: 'wmc:catalog:versions',
    catalogDetail: 'wmc:catalog:detail',
    catalogSourceOptions: 'wmc:catalog:source-options',
    catalogInstall: 'wmc:catalog:install',
    catalogTarget: 'wmc:catalog:target',
    catalogDeps: 'wmc:catalog:deps',
    catalogFileDeps: 'wmc:catalog:file-deps',
    savesList: 'wmc:saves:list',
    savesBackups: 'wmc:saves:backups',
    savesBackup: 'wmc:saves:backup',
    savesImport: 'wmc:saves:import',
    savesRemove: 'wmc:saves:delete',
    savesReveal: 'wmc:saves:reveal',
    savesLaunch: 'wmc:saves:launch',
    pickDirectory: 'wmc:shell:pick-directory',
    openPath: 'wmc:shell:open',
    downloadStart: 'wmc:download:start',
    downloadCancel: 'wmc:download:cancel',
    windowMinimize: 'wmc:window:minimize',
    windowMaximize: 'wmc:window:maximize',
    windowClose: 'wmc:window:close',
    launchGame: 'wmc:game:launch',
    accountGet: 'wmc:account:get',
    accountLoginStart: 'wmc:account:login-start',
    accountLoginPoll: 'wmc:account:login-poll',
    accountLoginCancel: 'wmc:account:login-cancel',
    accountList: 'wmc:account:list',
    accountSwitch: 'wmc:account:switch',
    accountLogout: 'wmc:account:logout',
    accountRefresh: 'wmc:account:refresh',
    accountOfflineSlots: 'wmc:account:offline-slots',
    accountOfflineSave: 'wmc:account:offline-save',
    accountOfflineRemove: 'wmc:account:offline-remove',
    accountOfflinePickSkin: 'wmc:account:offline-pick-skin',
    accountOfflineClearSkin: 'wmc:account:offline-clear-skin',
    accountUseOffline: 'wmc:account:use-offline',
    accountUsePremium: 'wmc:account:use-premium',
    accountProfileAction: 'wmc:account:profile-action',
    recentWorlds: 'wmc:worlds:recent',
    versionsList: 'wmc:versions:list',
    versionsLatest: 'wmc:versions:latest',
    versionsDetail: 'wmc:versions:detail',
    versionsSources: 'wmc:versions:sources',
    modpackInspect: 'wmc:modpack:inspect',
    modpackInstall: 'wmc:modpack:install',
    modpackPick: 'wmc:modpack:pick',
    loadersCatalog: 'wmc:loaders:catalog',
    loadersVersions: 'wmc:loaders:versions',
    installBegin: 'wmc:install:begin',
    instancesList: 'wmc:instances:list',
    instancesRename: 'wmc:instances:rename',
    instancesReveal: 'wmc:instances:reveal',
    instancesRemove: 'wmc:instances:remove',
    instancesRepair: 'wmc:instances:repair',
    instancesRunning: 'wmc:instances:running',
    instancesStop: 'wmc:instances:stop',
    instanceSettingsGet: 'wmc:instance:settings-get',
    instanceSettingsPatch: 'wmc:instance:settings-patch',
    instanceResources: 'wmc:instance:resources',
    instanceOpenFolder: 'wmc:instance:open-folder',
    instanceExportItems: 'wmc:instance:export-items',
    instanceExport: 'wmc:instance:export',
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
    javaDownload: 'wmc:java:download',
    javaPick: 'wmc:java:pick',
    maintenanceClean: 'wmc:maintenance:clean',
    httpInfo: 'wmc:http:info',
  },

  /** 事件通道 */
  events: {
    downloadProgress: ['download:progress', 'wmc:download:progress'],
  },

  /** mock 时模拟的网络延迟区间（毫秒），让骨架屏与加载态真的能被看到 */
  mockLatency: { search: [280, 700], small: [90, 260], download: [40, 160] },
};

/* ------------------------------------------------------------------ 工具 */

const randBetween = ([min, max]) => min + Math.random() * (max - min);

function findNamespace() {
  for (const key of IPC_MAP.namespace) {
    const ns = globalThis[key];
    if (ns && typeof ns === 'object') return { ns, key };
  }
  return { ns: null, key: null };
}

function resolveMethod(ns, paths) {
  for (const path of [].concat(paths)) {
    let cur = ns;
    let ok = true;
    for (const part of path.split('.')) {
      if (cur == null || typeof cur !== 'object') { ok = false; break; }
      cur = cur[part];
    }
    if (ok && typeof cur === 'function') return cur.bind(ns);
  }
  return null;
}

/* ------------------------------------------------------------------ 桥接主体 */

/**
 * @param {object} [opts]
 * @param {boolean} [opts.forceMock] 强制走 mock（预览页/单测用）
 * @param {(msg:string)=>void} [opts.onWarn] 降级时的回调（默认 console.warn）
 */
export function createBridge(opts = {}) {
  const warned = new Set();
  const warn = (msg) => {
    if (warned.has(msg)) return;
    warned.add(msg);
    (opts.onWarn || console.warn)(`[WMC 面板] ${msg}`);
  };

  const { ns, key } = opts.forceMock ? { ns: null, key: null } : findNamespace();
  const hasIpc = !!ns;
  const invoke = ns && typeof ns.invoke === 'function' ? ns.invoke.bind(ns) : null;

  /** 记录每个能力最终由谁提供，便于调试与「接口自检」 */
  const provider = {};
  const latency = IPC_MAP.mockLatency;

  /**
   * 统一的调用封装：IPC 优先 → 失败/缺失则 mock 兜底。
   * @param {string} capability IPC_MAP.methods 的键
   * @param {any} payload
   * @param {() => any} mockFactory
   */
  async function call(capability, payload, mockFactory) {
    if (ns) {
      const method = resolveMethod(ns, IPC_MAP.methods[capability] || []);
      try {
        if (method) {
          const result = await method(payload);
          provider[capability] = 'ipc';
          return result;
        }
        if (invoke && IPC_MAP.channels[capability]) {
          const result = await invoke(IPC_MAP.channels[capability], payload);
          provider[capability] = 'ipc';
          return result;
        }
      } catch (error) {
        warn(`IPC 调用 ${capability} 失败，已降级到模拟数据：${error?.message || error}`);
        provider[capability] = 'mock(fallback)';
        await sleep(randBetween(latency.small));
        return mockFactory();
      }
    }
    provider[capability] = 'mock';
    await sleep(randBetween(capability === 'search' ? latency.search : latency.small));
    return mockFactory();
  }

  /**
   * 严格调用：**只走主进程，绝不回退到假数据**。
   *
   * 「游戏下载」的版本清单与「整合包拖拽安装」必须使用真实网络与真实文件操作，
   * 因此这两类能力在缺少 IPC（浏览器预览 / preload 没暴露）时直接抛错，
   * 由页面显示红色的「需要 Electron 主进程」提示。
   */
  async function strictCall(capability, payload) {
    if (!ns) {
      provider[capability] = 'unavailable';
      const error = new Error('需要 Electron 主进程：版本清单与整合包安装不提供离线数据');
      error.code = 'NO_IPC';
      throw error;
    }
    const method = resolveMethod(ns, IPC_MAP.methods[capability] || []);
    if (method) {
      const result = await method(payload);
      provider[capability] = 'ipc';
      return result;
    }
    if (invoke && IPC_MAP.channels[capability]) {
      const result = await invoke(IPC_MAP.channels[capability], payload);
      provider[capability] = 'ipc';
      return result;
    }
    provider[capability] = 'unavailable';
    const error = new Error(`preload 未暴露 ${capability}（请更新 preload.js）`);
    error.code = 'NO_METHOD';
    throw error;
  }

  /** 把拖拽的 File 转成磁盘路径：优先 preload 的 webUtils 版本 */
  function filePathOf(file) {
    const method = ns ? resolveMethod(ns, IPC_MAP.methods.modpackPathOf || []) : null;
    if (method) {
      try {
        const result = method(file);
        if (result) return result;
      } catch { /* 回退 */ }
    }
    return (file && typeof file.path === 'string') ? file.path : '';
  }

  /* ---------------------------------------------------------------- 事件 */

  const progressListeners = new Set();
  let ipcProgressBound = false;

  function bindIpcProgress() {
    if (ipcProgressBound || !ns) return;
    ipcProgressBound = true;
    const channels = IPC_MAP.events.downloadProgress;
    // 依次尝试四种常见暴露方式（取第一个可用的）：
    //   1) wmc.on(channel, cb)
    //   2) wmc.events.on(channel, cb)
    //   3) wmc.download.onProgress(cb)   ← preload 里最常见、最省事的一种
    //   4) wmc.addEventListener(channel, cb)
    const subscribe = (typeof ns.on === 'function' ? ns.on.bind(ns) : null)
      || (ns.events && typeof ns.events.on === 'function' ? ns.events.on.bind(ns.events) : null)
      || (ns.download && typeof ns.download.onProgress === 'function'
        ? (_channel, cb) => ns.download.onProgress(cb) : null)
      || (typeof ns.addEventListener === 'function' ? ns.addEventListener.bind(ns) : null);
    if (!subscribe) return;
    for (const channel of channels) {
      try {
        subscribe(channel, (payload) => {
          for (const fn of progressListeners) fn(payload);
        });
      } catch {
        /* 该通道不存在就忽略 */
      }
    }
  }

  /* ---------------------------------------------------------------- 模拟下载 */

  const mockDownloads = new Map();
  let mockDownloadSeq = 0;

  function startMockDownload(item) {
    const id = `mock-dl-${(mockDownloadSeq += 1)}`;
    const total = item?.sizeBytes || 42_000_000;
    const state = { id, progress: 0, cancelled: false };
    mockDownloads.set(id, state);

    const tick = async () => {
      while (state.progress < 1 && !state.cancelled) {
        await sleep(randBetween(latency.download) + 90);
        state.progress = Math.min(1, state.progress + 0.04 + Math.random() * 0.08);
        const payload = {
          id, itemId: item?.id, title: item?.title,
          progress: state.progress,
          receivedBytes: Math.round(total * state.progress),
          totalBytes: total,
          speedBytesPerSec: Math.round(1_600_000 + Math.random() * 2_400_000),
          state: state.progress >= 1 ? 'done' : 'downloading',
        };
        for (const fn of progressListeners) fn(payload);
      }
      mockDownloads.delete(id);
    };
    tick();
    return { id };
  }

  /* ---------------------------------------------------------------- API */

  const api = {
    /** 'ipc' | 'mock' */
    get mode() {
      return hasIpc ? 'ipc' : 'mock';
    },
    /** 探测到的命名空间名（调试用） */
    get namespaceKey() {
      return key;
    },
    /** 每个能力实际由谁提供 */
    get provider() {
      return { ...provider };
    },

    /* ---------------- 目录/搜索 ---------------- */
    categories: () => call('categories', undefined, mockCategories),

    search: (params) => call('search', params, () => mockSearch(params)),
    /* 资源中心用这个名字（与 preload 的 catalog.search 对应）；
       注意资源中心必须走真实网络，所以用 strictCall 而不是 call（不回退假数据）。 */
    catalogSearch: (params = {}) => strictCall('search', params),

    /* 资源中心：真实网络，无 IPC 直接报错（不塞假数据） */
    catalogVersions: (opts = {}) => strictCall('catalogVersions', opts),
    catalogDetail: (id) => strictCall('catalogDetail', { id }),
    catalogSourceOptions: () => strictCall('catalogSourceOptions', {}),
    catalogInstall: (opts = {}) => strictCall('catalogInstall', opts),
    catalogTarget: (opts = {}) => strictCall('catalogTarget', opts),
    /* ★ preload 的签名是 deps: (ids) => invoke(..., { ids })
       即 preload **自己会**把数组包成 { ids }。这里若再传 { ids } 就变成
       { ids: { ids: [...] } } → 主进程拿到非数组 → 返回空。
       （和第 100 轮 useOffline 那个坑是同一类问题：双层包裹）
       所以这里必须传裸数组。 */
    /* [第 160 轮] source 用于区分 Modrinth / CurseForge（CF 的数字 id 不能拿到 Modrinth 查） */
    catalogDeps: (ids, source) => strictCall('catalogDeps', { ids: ids || [], source: source || '' }),
    catalogFileDeps: (opts) => strictCall('catalogFileDeps', opts || {}),
    catalogOnProgress: (callback) => (typeof window !== 'undefined' && window.wmc?.catalog?.onProgress
      ? window.wmc.catalog.onProgress(callback)
      : () => {}),

    /* 存档管理：真实文件操作，无 IPC 直接报错 */
    savesList: (opts = {}) => strictCall('savesList', opts),
    savesBackups: () => strictCall('savesBackups', {}),
    savesBackup: (id) => strictCall('savesBackup', id),
    savesImport: (opts = {}) => strictCall('savesImport', opts),
    savesRemove: (id) => strictCall('savesRemove', id),
    savesReveal: (id) => strictCall('savesReveal', id),
    savesLaunch: (opts = {}) => strictCall('savesLaunch', opts),

    sorts: async () => mockSorts(),

    /* ---------------- 下载源 ---------------- */
    sources: () => call('sources', undefined, mockSources),

    testSources: () => call('sourceTest', undefined, mockSourceLatency),

    /* ---------------- 环境 ---------------- */
    /* ★ 主进程的 java.list 返回的是**报告对象** { items, count, best, note, … }，
       而渲染层好几个地方（首页 / 运行环境面板）当它是数组直接用。
       这里统一成数组，顺便把报告挂在 .report 上，需要 note / count 的地方还能拿到。
       两类数据都要认：mock 返回数组，IPC 返回对象。 */
    javaList: async (refresh = false) => {
      const raw = await call('javaList', { refresh }, () => mockJavaList(refresh));
      if (Array.isArray(raw)) return raw;
      const items = Array.isArray(raw?.items) ? raw.items : [];
      return Object.assign(items, { report: raw || null });
    },

    systemInfo: () => call('systemInfo', undefined, mockSystemInfo),

    configGet: () => call('configGet', undefined, mockConfig),

    configPatch: (partial) => call('configPatch', partial, () => ({ ...mockConfig(), ...partial })),

    /* ---------------- 系统交互 ---------------- */
    pickDirectory: (initial) => call('pickDirectory', { initial }, () => mockPickDirectory(initial)),

    openPath: (target) => call('openPath', { path: target }, () => true),

    /* ---------------- 账号（导航用户组件 / 账户中心） ---------------- */
    account: () => call('accountGet', undefined, mockAccount),

    /* ---------------- 微软正版登录（设备代码流） ----------------
       这里全部走 strictCall：预览模式（没有 IPC）不能假装登录成功，
       否则用户以为登上了、真机却什么都没有 —— 那是欺骗。 */
    accountLoginStart: () => strictCall('accountLoginStart', {}),
    accountLoginPoll: (options = {}) => strictCall('accountLoginPoll', options),
    accountLoginCancel: () => strictCall('accountLoginCancel', {}),
    accountList: () => strictCall('accountList', {}),
    accountSwitch: (id) => strictCall('accountSwitch', { id }),
    accountLogout: (id) => strictCall('accountLogout', { id }),
    accountRefresh: () => strictCall('accountRefresh', {}),

    /* 离线槽位（4 个名字）与皮肤 */
    accountOfflineSlots: () => strictCall('accountOfflineSlots', {}),
    accountOfflineSave: (options = {}) => strictCall('accountOfflineSave', options),
    /* ★ 第 100 轮修复：这三个方法在 preload 里的签名是 `(slot) => invoke(..., { slot })`，
       即 preload **自己会**把数字包成 { slot }。
       如果这里再传 { slot }，就变成 { slot: { slot: 0 } }，
       主进程 Number({slot:0}) = NaN → 永远匹配不到槽位 →
       报「这个槽位还没有名字」。（实测就是这个坑：点「使用」毫无反应）
       所以这里必须传**裸数字**。 */
    accountOfflineRemove: (slot) => strictCall('accountOfflineRemove', slot),
    accountOfflinePickSkin: (slot) => strictCall('accountOfflinePickSkin', slot),
    accountOfflineClearSkin: (slot) => strictCall('accountOfflineClearSkin', slot),

    /* 正版 ↔ 离线切换（正版令牌保留） */
    accountUseOffline: (slot) => strictCall('accountUseOffline', slot),   // 同上：preload 会自己包 { slot }
    accountUsePremium: () => strictCall('accountUsePremium', {}),

    /* 正版资料操作（打开官方页面） */
    accountProfileAction: (action) => strictCall('accountProfileAction', { action }),

    /* ---------------- 首页数据 ---------------- */
    quickEntries: async () => mockQuickEntries(),
    recommended: (count = 4) => call('search', { category: 'mod', sort: 'popular', page: 1, pageSize: count },
      () => mockRecommended(count)),
    fortune: async () => mockFortune(),
    /** 存档速览：最近玩过的世界（主进程读 saves 目录，无则回退示例数据） */
    recentWorlds: (limit = 3) => call('recentWorlds', { limit }, () => mockRecentWorlds().slice(0, limit)),

    /* ---------------- 窗口控制（无边框窗口用） ---------------- */
    windowControls: {
      minimize: () => call('windowMinimize', undefined, () => 'mock'),
      maximize: () => call('windowMaximize', undefined, () => 'mock'),
      close: () => call('windowClose', undefined, () => 'mock'),
    },

    /* ---------------- 启动游戏 ---------------- */
    /** 有主进程就交给它启动；预览模式返回「缺文件」的真实形状，便于验证缺文件弹窗 */
    launchGame: (options) => call('launchGame', options, () => ({
      started: false,
      reason: '（预览模式）没有真实主进程，这里不会启动游戏进程',
      missing: ['客户端本体（client.jar）', '依赖库 97 个（如 net.fabricmc:fabric-loader:0.16.5）', '资源素材（assets/objects）'],
    })),

    /* ---------------- 版本实例（本地真实扫描；预览模式给出真实形状的样例） ---------------- */
    instancesList: () => call('instancesList', undefined, () => ({
      versionsDir: '(预览模式) .minecraft/versions',
      total: 2,
      configVersion: '1.21.1-fabric-0.16.5',
      configVersionInstalled: true,
      items: [
        {
          id: '1.21.1-fabric-0.16.5', dir: '(预览模式)/versions/1.21.1-fabric-0.16.5',
          displayName: '1.21.1 · Fabric 0.16.5', mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.5',
          releaseTime: '2024-08-08T00:00:00+00:00', installedAt: '2026-11-01T06:30:00.000Z',
          versionJson: '1.21.1.json', hasVersionJson: true, hasJar: true, jarBytes: 26843546,
          jarName: '1.21.1-fabric-0.16.5.jar', libraries: 97, javaVersion: 21,
          complete: true, kind: 'installed', packKind: '', sizeBytes: 31457280, isCurrent: true,
        },
        {
          id: '26.3', dir: '(预览模式)/versions/26.3',
          displayName: '26.3', mcVersion: '26.3', loader: 'vanilla', loaderVersion: '',
          releaseTime: '2026-09-15T11:23:02+00:00', installedAt: '',
          versionJson: '26.3.json', hasVersionJson: true, hasJar: false, jarBytes: 0,
          jarName: '', libraries: 114, javaVersion: 25,
          complete: false, kind: 'installed', packKind: '', sizeBytes: 4096, isCurrent: false,
        },
      ],
    })),
    instancesRename: (options = {}) => call('instancesRename', options, () => ({
      ok: true, from: options.from, to: options.to, dir: `(预览模式)/versions/${options.to}`, changed: [], noop: options.from === options.to,
    })),
    instancesReveal: (options = {}) => call('instancesReveal', options, () => ({ ok: true, dir: '(预览模式)/versions', error: '' })),

    /* ---------------- 版本清单（真实网络，主进程发起；无 IPC 直接报错） ---------------- */
    versionsList: (options = {}) => strictCall('versionsList', options),
    versionsLatest: (options = {}) => strictCall('versionsLatest', options),
    versionsDetail: (options = {}) => strictCall('versionsDetail', options),
    versionsSources: () => strictCall('versionsSources', undefined),

    /* ---------------- 整合包（主进程读文件 / 解压；无 IPC 直接报错） ---------------- */
    modpackInspect: (filePath) => strictCall('modpackInspect', { filePath }),
    modpackInstall: (options = {}) => strictCall('modpackInstall', options),
    modpackPick: () => strictCall('modpackPick', undefined),
    /** 拖拽 File → 磁盘路径（Electron 32+ 走 webUtils.getPathForFile） */
    filePathOf,

    /* ---------------- 版本实例（列表 / 重命名 / 打开目录） ---------------- */
    instancesList: () => strictCall('instancesList', undefined),
    instancesRename: (options = {}) => strictCall('instancesRename', options),
    instancesReveal: (options = {}) => strictCall('instancesReveal', options),
    instancesRemove: (options = {}) => strictCall('instancesRemove', options),
    instancesRepair: (options = {}) => strictCall('instancesRepair', options),
    instancesRunning: () => strictCall('instancesRunning', {}),
    instancesStop: (id) => strictCall('instancesStop', id),
    /* 实例独立设置（第 106 轮） */
    /* ★ 第 106 轮：这几个方法的 preload 签名是 `(id) => invoke(ch, { id })`，
       即 preload **自己会**把参数包成对象。这里若再传 { id }，
       就变成 { id: { id: 'xxx' } } → 主进程拿到 [object Object]。
       （第 100 轮 useOffline、第 102 轮 catalogDeps 都踩过同一个坑）
       所以：settingsGet / resources / openFolder / exportItems 必须传**裸值**；
       patch / export 因为 preload 接收的是对象本身，传对象。 */
    instanceSettingsGet: (id) => strictCall('instanceSettingsGet', id),
    instanceSettingsPatch: (id, patch) => strictCall('instanceSettingsPatch', { id, patch: patch || {} }),
    instanceResources: (id) => strictCall('instanceResources', id),
    /* openFolder 的 preload 是 (id, kind) => ...，但 resolveMethod 只传一个参数，
       所以这里传对象，preload 内部按属性取 —— 改 preload 更干脆，见下方说明。
       实际传 { id, kind } 会被 preload 当成 id（对象），所以改用 export 走同一套。 */
    instanceOpenFolder: (id, kind) => strictCall('instanceOpenFolder', { id, kind }),
    instanceExportItems: (id) => strictCall('instanceExportItems', id),
    instanceExport: (opts = {}) => strictCall('instanceExport', opts),
    /* 第 111 轮：注意 preload 的参数形状 ——
       options/exportItems/repair 的 preload 签名是 (id) => invoke(ch, {id})，
       所以要传**裸值**；其余是 (opts) => invoke(ch, opts)，传对象。 */
    instanceOptions: () => strictCall('instanceOptions', {}),
    instancePickIcon: (id) => strictCall('instancePickIcon', id),
    instanceExportLaunchScript: (id) => strictCall('instanceExportLaunchScript', id),
    instanceRepair: (id) => strictCall('instanceRepair', id),
    instanceFiles: (opts = {}) => strictCall('instanceFiles', opts),
    instanceToggleFile: (opts = {}) => strictCall('instanceToggleFile', opts),
    instanceDeleteFiles: (opts = {}) => strictCall('instanceDeleteFiles', opts),
    instanceCopyFiles: (opts = {}) => strictCall('instanceCopyFiles', opts),
    instanceRevealFile: (opts = {}) => strictCall('instanceRevealFile', opts),
    instanceModPage: (opts = {}) => strictCall('instanceModPage', opts),
    instanceCheckUpdates: (opts = {}) => strictCall('instanceCheckUpdates', opts),
    instanceUpdateMods: (opts = {}) => strictCall('instanceUpdateMods', opts),
    instanceInstallModFromFile: (id) => strictCall('instanceInstallModFromFile', id),
    instanceSaveDetail: (opts = {}) => strictCall('instanceSaveDetail', opts),
    instanceModify: (opts = {}) => strictCall('instanceModify', opts),
    instanceLoaderVersions: (opts = {}) => strictCall('instanceLoaderVersions', opts),
    instanceExportPackOptions: (opts = {}) => strictCall('instanceExportPackOptions', opts),
    instanceMcVersions: () => strictCall('instanceMcVersions', {}),
    trashList: () => strictCall('trashList', {}),
    trashRestore: (opts = {}) => strictCall('trashRestore', opts),
    trashEmpty: () => strictCall('trashEmpty', {}),
    /* ★ 第 112 轮：同时提供嵌套命名空间，调用更自然（window.wmc.trash.list） */
    trash: {
      list: () => strictCall('trashList', {}),
      restore: (opts = {}) => strictCall('trashRestore', opts),
      empty: () => strictCall('trashEmpty', {}),
    },

    /* ---------------- Java（检测 / 自动下载到启动器 runtime / 手动选择） ---------------- */
    javaDownload: (options = {}) => strictCall('javaDownload', options),
    javaPick: () => strictCall('javaPick', undefined),
    onJavaProgress(callback) {
      if (!ns) return () => {};
      const method = resolveMethod(ns, IPC_MAP.methods.javaOnProgress || []);
      if (method) {
        try {
          const off = method(callback);
          return typeof off === 'function' ? off : () => {};
        } catch { /* 继续尝试下面的写法 */ }
      }
      if (ns.java && typeof ns.java.onProgress === 'function') {
        const off = ns.java.onProgress(callback);
        return typeof off === 'function' ? off : () => {};
      }
      return () => {};
    },

    /* ---------------- 加载器与版本安装（真实网络，主进程发起） ---------------- */
    loadersCatalog: () => strictCall('loadersCatalog', undefined),
    loadersVersions: (options = {}) => strictCall('loadersVersions', options),
    installBegin: (options = {}) => strictCall('installBegin', options),
    /** 订阅安装进度（主进程 wmc:install:progress） */
    onInstallProgress(callback) {
      if (!ns) return () => {};
      const method = resolveMethod(ns, IPC_MAP.methods.installOnProgress || []);
      if (method) {
        try {
          const off = method(callback);
          return typeof off === 'function' ? off : () => {};
        } catch { /* 继续尝试下面的写法 */ }
      }
      if (ns.install && typeof ns.install.onProgress === 'function') {
        const off = ns.install.onProgress(callback);
        return typeof off === 'function' ? off : () => {};
      }
      return () => {};
    },

    /* ---------------- 下载内核状态（UA 档位 / 熔断 / 并发） ---------------- */
    httpInfo: () => strictCall('httpInfo', undefined),

    /* ---------------- 维护：残留下载清理 ---------------- */
    maintenanceClean: () => strictCall('maintenanceClean', undefined),
    onMaintenanceCleaned(callback) {
      if (!ns) return () => {};
      const method = resolveMethod(ns, IPC_MAP.methods.maintenanceOnCleaned || []);
      if (method) {
        try {
          const off = method(callback);
          return typeof off === 'function' ? off : () => {};
        } catch { /* 继续 */ }
      }
      if (ns.maintenance && typeof ns.maintenance.onCleaned === 'function') {
        const off = ns.maintenance.onCleaned(callback);
        return typeof off === 'function' ? off : () => {};
      }
      return () => {};
    },
    startDownload: (item) => call('downloadStart', item, () => startMockDownload(item)),

    cancelDownload: (id) => call('downloadCancel', { id }, () => {
      const state = mockDownloads.get(id);
      if (state) state.cancelled = true;
      return true;
    }),

    /** 订阅下载进度，返回解绑函数 */
    onProgress(fn) {
      progressListeners.add(fn);
      bindIpcProgress();
      return () => progressListeners.delete(fn);
    },
  };

  return api;
}

/** 预览页里「选择目录」：不需要真的弹系统对话框 */
function mockPickDirectory(initial) {
  const base = initial || 'C:\\Users\\Public\\Documents\\WMC\\.minecraft';
  return `${base}${base.endsWith('\\') ? '' : '\\'}versions`;
}

export default createBridge;