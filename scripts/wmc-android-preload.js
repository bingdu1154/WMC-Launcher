(function () {
'use strict';
/* 只在安卓 WebView 生效：桌面端 window.wmc 由 preload 提供且只读，再赋值会抛错 */
if (typeof WMCAndroid === 'undefined' || !WMCAndroid.invoke) return;
/* WMC Android · 把 Electron preload 原样搬到 WebView：
   window.wmc 的每个方法都转成异步调用原生 Java 桥。 */
var __pending = new Map();
var __seq = 0;
var __listeners = Object.create(null);

window.__wmcResolve = function (id, ok, json) {
  var p = __pending.get(id);
  if (!p) return;
  __pending.delete(id);
  if (ok) {
    try { p.resolve(json ? JSON.parse(json) : null); }
    catch (e) { p.reject(new Error('返回数据解析失败')); }
  } else {
    var msg = json || '调用失败';
    try { msg = JSON.parse(json); } catch (e) {}
    var err = new Error(String(msg || '调用失败'));
    p.reject(err);
  }
};

window.__wmcEmit = function (channel, payload) {
  var arr = __listeners[channel];
  if (!arr) return;
  for (var i = 0; i < arr.length; i++) {
    try { arr[i](payload); } catch (e) { console.warn('[WMC] listener error', e); }
  }
};

function __invoke(channel, payload) {
  return new Promise(function (resolve, reject) {
    if (typeof WMCAndroid === 'undefined' || !WMCAndroid.invoke) {
      reject(new Error('安卓桥未就绪'));
      return;
    }
    var id = ++__seq;
    __pending.set(id, { resolve: resolve, reject: reject });
    try {
      WMCAndroid.invoke(id, channel, JSON.stringify(payload === undefined ? null : payload));
    } catch (e) {
      __pending.delete(id);
      reject(e);
    }
  });
}

var ipcRenderer = {
  invoke: __invoke,
  on: function (channel, fn) {
    (__listeners[channel] = __listeners[channel] || []).push(fn);
  },
  removeListener: function (channel, fn) {
    var arr = __listeners[channel];
    if (!arr) return;
    var i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  },
};
var contextBridge = {
  exposeInMainWorld: function (key, api) { window[key] = api; },
};
var webUtils = { getPathForFile: function () { return ''; } };
var process = { platform: 'android' };
window.__WMC_ANDROID__ = true;
/**
 * WMC 启动器 · preload（contextBridge 白名单）
 * ===========================================================================
 * 渲染层与主进程之间唯一的桥梁。要点：
 *   · contextIsolation: true + nodeIntegration: false 时，页面拿不到 Node，
 *     只能调用这里显式暴露的方法 —— 这是 Electron 的安全底线；
 *   · 暴露的命名空间必须是 window.wmc（wmc-bridge.js 的 IPC_MAP.namespace 第一个就是它）；
 *   · 方法名与层级要和 wmc-bridge.js 里的调用一一对应，
 *     例如前端调 bridge.versionsList({...}) → 实际走 window.wmc.versions.list({...})；
 *   · 所有网络请求与文件操作都在主进程（main/ 目录），这里只做转发，
 *     所以不存在跨域问题，页面也从不接触 fs / http。
 *
 * 拖拽取路径特别注意：Electron 32 起 File.path 已被移除，
 * 必须用 webUtils.getPathForFile(file)，而 webUtils 只在 preload 里可用。
 */
'use strict';



/**
 * 统一 invoke 包装：把主进程抛出的错误整理成可直接展示的一句话
 *
 * [第 140 轮] 启动速度优化后窗口先出、IPC 后注册，
 * 页面可能在 handler 还没挂好时就调用 → "No handler registered"。
 * 这里做一次短重试（最多 3 秒），页面侧无感。
 */
const NO_HANDLER = /No handler registered/i;

const invokeWithRetry = async (channel, payload) => {
  const deadline = Date.now() + 3000;
  for (;;) {
    try {
      return await ipcRenderer.invoke(channel, payload);
    } catch (error) {
      const text = String(error && error.message);
      if (NO_HANDLER.test(text) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 60));
        continue;
      }
      throw error;
    }
  }
};

const invoke = async (channel, payload) => {
  try {
    return await invokeWithRetry(channel, payload);
  } catch (error) {
    const message = String(error?.message || error)
      .replace(/^Error invoking remote method '[^']+':\s*/, '')
      .replace(/^Error:\s*/, '');
    const wrapped = new Error(message || '主进程调用失败');
    wrapped.channel = channel;
    throw wrapped;
  }
};

/** 订阅主进程事件，返回取消订阅函数 */
const subscribe = (channel, callback) => {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/* ★ 第 109 轮：统一参数归一化
   bridge 层（resolveMethod）只会传**一个参数**，
   而这里的签名可能是 (id) 或 (id, kind)。
   所以统一用一个 normalizer：既接受裸值，也接受 { id } / { id, kind }。
   踩过 5 次的坑：bridge 传 { id } + preload 包 { id } = { id: { id } } */
const normId = (arg) => {
  if (arg === null || arg === undefined) return '';
  if (typeof arg === 'object') return String(arg.id ?? '');
  return String(arg);
};
const normIdKind = (arg, kindArg) => {
  if (arg && typeof arg === 'object') {
    return { id: String(arg.id ?? ''), kind: String(arg.kind ?? '') };
  }
  return { id: String(arg ?? ''), kind: String(kindArg ?? '') };
};
;

/** File → 磁盘路径（Electron 32+ 走 webUtils；老版本回退 File.path） */
const pathOf = (file) => {
  try {
    if (file && typeof webUtils?.getPathForFile === 'function') return webUtils.getPathForFile(file);
  } catch { /* 回退 */ }
  return (file && typeof file.path === 'string') ? file.path : '';
};

contextBridge.exposeInMainWorld('wmc', {
  /** 写死一个标记，方便渲染层判断「我在 Electron 里」 */
  isElectron: true,
  platform: process.platform,

  /* ---------------------------------------------------------------- 配置 */
  config: {
    /** 返回：{ javaPath, maxMemoryMb, minMemoryMb, downloadSource, downloadThreads, gameDir, lastVersionId, ... } */
    get: () => invoke('wmc:config:get'),
    /** 入参：部分配置；返回：合并后的完整配置（改 lastVersionId 即可切换目标版本） */
    patch: (patch) => invoke('wmc:config:patch', patch || {}),
  },

  /* ---------------------------------------------------------------- 下载源 */
  sources: {
    /** 返回：[{ value, label, desc }] */
    list: () => invoke('wmc:sources:list'),
    /** 真实测速：返回 [{ value, label, latencyMs }]（-1 表示不可达） */
    test: () => invoke('wmc:sources:test'),
  },

  /* ------------------------------------------- 内置 Java 运行时（安卓专有）
     java:download 在安卓上会抛「不支持安装 Java」，正确入口是下面这两个。 */
  runtime: {
    status: () => invoke('wmc:game:runtime-status'),
    install: () => invoke('wmc:game:runtime-install'),
  },

  /* 启动游戏（安卓：交给 FCL 内核的 GameActivity） */
  gameAndroid: {
    launch: (opts) => invoke('wmc:game:launch-android', opts || {}),
  },

  /* ---------------------------------------------------------------- Java（检测 / 下载到启动器 runtime / 手动选择） */
  java: {
    /** 入参：{ refresh?: boolean, needMajor?: number } → { items, count, best, search, note } */
    list: (opts) => invoke('wmc:java:list', opts || {}),
    /** 自动下载：{ major?: number, force?: boolean } → { ok, javaPath, major, version, dir } */
    download: (opts) => invoke('wmc:java:download', opts || {}),
    /** 手动选择 java 可执行文件 → { ok, javaPath, version, major } */
    pick: () => invoke('wmc:java:pick'),
    /** 订阅下载进度：{ stage, progress, message, receivedBytes?, totalBytes? } */
    onProgress: (callback) => subscribe('wmc:java:progress', callback),
  },

  /* -------------------------------------------------------------- 启动器更新 */
  update: {
    /** 读更新源配置 → { url, defaultLocalPath, hasLocalManifest } */
    getSource: () => invoke('wmc:update:source-get'),
    /** 设置更新清单地址（空字符串 = 清除）→ { ok, url } */
    setSource: (patch) => invoke('wmc:update:source-set', typeof patch === 'string' ? { url: patch } : (patch || {})),
    /** 标记「下次退出时安装」→ { ok, pending } */
    setPending: (opts) => invoke('wmc:update:pending-set', opts || {}),
    /** 取消待安装 → { ok } */
    clearPending: () => invoke('wmc:update:pending-clear'),
    /** 检测更新 → { ok, configured, currentVersion, latestVersion?, hasUpdate, reason, ... } */
    check: () => invoke('wmc:update:check'),
    /** 下载更新包 → { ok, path?, skipped?, reason?, latestVersion? } */
    download: () => invoke('wmc:update:download'),
    /** 应用更新 → { ok, copied, skipped, restartRequired } */
    apply: (opts) => invoke('wmc:update:apply', opts || {}),
    /** 订阅进度：{ stage, progress, message, receivedBytes?, totalBytes? } */
    onProgress: (callback) => subscribe('wmc:update:progress', callback),
  },

  /* ------------------------------------------------------- 陶瓦联机（Terracotta） */
  /* ★ 第 137 轮：仅通过其本地 HTTP API 交互，不打包、不链接其二进制。
     许可依据见 main/wmc-terracotta-service.js 顶部说明。 */
  terracotta: {
    /** 定位可执行文件 → { found, path, searched, running, lockPort } */
    locate: () => invoke('wmc:terracotta:locate'),
    /** 手动指定 terracotta.exe 路径 → { ok, found, path } */
    setPath: (path) => invoke('wmc:terracotta:set-path', { path }),
    /** 打开系统对话框选 terracotta.exe → { ok, found, path } */
    pick: () => invoke('wmc:terracotta:pick'),
    /** 查最新版本（不下载）→ { ok, version, source, assetName, installed } */
    latest: () => invoke('wmc:terracotta:latest'),
    /** 下载并自动配置核心 → { ok, path, version, reason } */
    download: () => invoke('wmc:terracotta:download'),
    /** 删掉下载的核心 → { ok } */
    removeCore: () => invoke('wmc:terracotta:remove-core'),
    /** 确保在运行（必要时启动）→ { ok, port, started, reason, meta } */
    ensure: () => invoke('wmc:terracotta:ensure'),
    /** 轮询状态 → { ok, running, state, index, room, profiles, url, type, ... } */
    state: () => invoke('wmc:terracotta:state'),
    /** 回到大厅 → { ok } */
    idle: () => invoke('wmc:terracotta:ide'),
    /** 创建房间 → { ok, reason } */
    host: (opts) => invoke('wmc:terracotta:host', opts || {}),
    /** 加入房间 → { ok, reason } */
    join: (opts) => invoke('wmc:terracotta:join', opts || {}),
    /** 退出陶瓦联机 → { ok } */
    shutdown: () => invoke('wmc:terracotta:shutdown'),
    /** 启动进度：{ stage, message } */
    onProgress: (callback) => subscribe('wmc:terracotta:progress', callback),
  },

  /* ---------------------------------------------------------------- 系统 */
  system: {
    info: () => invoke('wmc:system:info'),
  },

  /* ---------------------------------------------------------------- 资源中心（模组 / 整合包 / 资源包 / 光影 / 地图 / 数据包 / 插件） */
  catalog: {
    /** 七类资源的元信息：[{key, projectType, label, en, icon, defaultSort}] */
    categories: () => invoke('wmc:catalog:categories'),
    /**
     * 搜索：{ category, query?, gameVersion?, loader?, sort?, page?, pageSize?, force? }
     * → { category, label, total, totalPages, page, pageSize, items:[…], fromCache }
     */
    search: (params) => invoke('wmc:catalog:search', params || {}),
    /** 某项目的可用版本：{ id, gameVersion?, loader? } */
    versions: (opts) => invoke('wmc:catalog:versions', opts || {}),
    /** 项目详情（图库/正文/依赖） */
    detail: (id) => invoke('wmc:catalog:detail', { id }),
    /** 来源选项（全部 / Modrinth / CurseForge） */
    sourceOptions: () => invoke('wmc:catalog:source-options'),
    /**
     * 下载并装进实例对应目录：
     * { id, category, url, fileName, sha512?, gameDir?, world? }
     * → { ok, path, dir, label }
     */
    install: (opts) => invoke('wmc:catalog:install', opts || {}),
    /** 查询「会装到哪」：{ category, instanceId? } → { ok, dir, label, instanceLabel, sub } */
    target: (opts) => invoke('wmc:catalog:target', opts || {}),
    /** 批量查项目信息（依赖展示用）：ids[] → [{id,title,iconUrl,...}] */
    /* [第 160 轮] source：CurseForge 的 id 是数字，必须走镜像接口查 */
    deps: (ids, source) => invoke('wmc:catalog:deps', { ids: ids || [], source: source || '' }),
    /* [第 160 轮] CurseForge 的必需前置（cfwidget 没有依赖字段） */
    fileDeps: (opts) => invoke('wmc:catalog:file-deps', opts || {}),
    /* [第 162 轮] 诊断日志（非打包环境才写） */
    diag: (tag, data) => invoke('wmc:diag:log', { tag, data }),
    /** 订阅下载进度：{ id, progress, receivedBytes, totalBytes } */
    onProgress: (callback) => subscribe('wmc:catalog:progress', callback),
  },

  /* ---------------------------------------------------------------- 存档管理 */
  saves: {
    /** { limit? } → { savesDir, exists, total, totalBytes, items:[…] } */
    list: (opts) => invoke('wmc:saves:list', opts || {}),
    /** 已有备份列表 */
    backups: () => invoke('wmc:saves:backups'),
    /** 备份某个世界为 zip：{ id } */
    backup: (arg) => invoke('wmc:saves:backup', { id: normId(arg) }),
    /** 导入 zip：{ zipPath?, name? }（不传 zipPath 会弹文件框） */
    import: (opts) => invoke('wmc:saves:import', opts || {}),
    /** 删除（移到 backups/deleted，不直接删）：{ id } */
    remove: (arg) => invoke('wmc:saves:delete', { id: normId(arg) }),
    /** 在文件管理器里打开世界目录 */
    reveal: (arg) => invoke('wmc:saves:reveal', { id: normId(arg) }),
    /** 启动对应版本并直接进入该存档：{ id, instanceId? } */
    launch: (opts) => invoke('wmc:saves:launch', opts || {}),
  },

  /* ---------------------------------------------------------------- 系统交互 */
  shell: {
    pickDirectory: (opts) => invoke('wmc:shell:pick-directory', opts || {}),
    openPath: (opts) => invoke('wmc:shell:open', opts || {}),
    openUrl: (url) => invoke('wmc:shell:open-url', { url }),
  },

  /* ---------------------------------------------------------------- 下载队列 */
  /* --------------------------------------------------- 反馈与建议（141） */
  feedback: {
    /** 采集诊断信息（不写盘、不联网）→ { ok, diagnostics, markdown, types, saved, dir } */
    info: () => invoke('wmc:feedback:info'),
    /** 保存反馈 → { ok, path, dir, bytes, reason } */
    save: (payload) => invoke('wmc:feedback:save', payload || {}),
    /** 已保存的反馈列表 → { ok, dir, items } */
    list: () => invoke('wmc:feedback:list'),
    /** 打开反馈文件夹 → { ok, dir, reason } */
    openDir: () => invoke('wmc:feedback:open-dir'),
    /** 复制到剪贴板（走主进程，不受窗口焦点影响）→ { ok, length, reason } */
    copy: (text) => invoke('wmc:feedback:copy', { text }),
    /** 生成 GitHub 新建 Issue 的预填链接 → { ok, url, title, body, reason } */
    submit: (payload) => invoke('wmc:feedback:submit', payload || {}),
    /** 已知问题列表页 → { ok, repo, url } */
    issues: () => invoke('wmc:feedback:issues'),
  },

  download: {
    start: (item) => invoke('wmc:download:start', item || {}),
    cancel: (opts) => invoke('wmc:download:cancel', opts || {}),
    /** 订阅进度：payload = { id, itemId, title, progress, receivedBytes, totalBytes, state } */
    onProgress: (callback) => subscribe('wmc:download:progress', callback),
  },

  /* ---------------------------------------------------------------- 窗口控制（无边框窗口的自绘按钮） */
  window: {
    minimize: () => invoke('wmc:window:minimize'),
    maximize: () => invoke('wmc:window:maximize'),
    close: () => invoke('wmc:window:close'),
  },

  /* ---------------------------------------------------------------- 启动游戏 */
  game: {
    /** 入参：{ version?, account? }；返回：{ started, pid?, reason? } */
    launch: (opts) => invoke('wmc:game:launch', opts || {}),
  },

  /* ---------------------------------------------------------------- 账号 */
  account: {
    /** 当前账号（正版或离线）→ { id, name, type, online, uuid, skinUrl, ... } */
    get: () => invoke('wmc:account:get'),
    /**
     * 微软正版登录 · 第 1 步：申请设备码
     * 返回 { userCode, verificationUri, expiresIn, interval, message }
     */
    loginStart: (opts) => invoke('wmc:account:login-start', opts || {}),
    /**
     * 微软正版登录 · 第 2 步：等用户授权（内部每 5 秒轮询微软）
     * 成功返回 { ok, account }；失败抛出带 code / hint 的错误
     */
    loginPoll: (opts) => invoke('wmc:account:login-poll', opts || {}),
    loginCancel: () => invoke('wmc:account:login-cancel'),
    /** 已保存的账号列表 { currentId, accounts:[…] } */
    list: () => invoke('wmc:account:list'),
    switch: (id) => invoke('wmc:account:switch', { id }),
    logout: (id) => invoke('wmc:account:logout', { id }),
    /** 强制用 refresh_token 续期 */
    refresh: () => invoke('wmc:account:refresh'),

    /* ---- 离线账号：4 个名字槽位 ---- */
    /** 列出 4 个离线槽位（含解析好的皮肤 URL / 当前选中标记） */
    offlineSlots: () => invoke('wmc:account:offline-slots'),
    /** 保存槽位：{ slot, name, skinMode? } */
    offlineSave: (opts) => invoke('wmc:account:offline-save', opts || {}),
    offlineRemove: (slot) => invoke('wmc:account:offline-remove', { slot }),
    /** 弹文件框导入自定义皮肤贴图 */
    offlinePickSkin: (slot) => invoke('wmc:account:offline-pick-skin', { slot }),
    /** 清掉自定义皮肤，回到「同名正版」自动匹配 */
    offlineClearSkin: (slot) => invoke('wmc:account:offline-clear-skin', { slot }),

    /* ---- 正版 ↔ 离线 随时切换（正版令牌保留） ---- */
    useOffline: (slot) => invoke('wmc:account:use-offline', { slot }),
    usePremium: () => invoke('wmc:account:use-premium'),

    /** 正版资料操作：会用系统浏览器打开官方页面 */
    profileAction: (action) => invoke('wmc:account:profile-action', { action }),
  },

  /* ---------------------------------------------------------------- 存档 */
  worlds: {
    /** 入参：{ limit? }；返回最近游玩的世界（主进程读 .minecraft/saves） */
    recent: (opts) => invoke('wmc:worlds:recent', opts || {}),
  },

  /* ---------------------------------------------------------------- 版本清单（真实网络，主进程发起） */
  versions: {
    /**
     * 入参：{ source?: 'official'|'bmclapi', category?: 'release'|'snapshot'|'old'|'fools',
     *        query?: string, limit?: number, force?: boolean }
     * 返回：{ source, sourceLabel, fromCache, fallback, latest:{release,snapshot}, counts, total, items:[…] }
     */
    list: (opts) => invoke('wmc:versions:list', opts || {}),
    /** 顶部大卡片：最新正式版（category 可传 snapshot） */
    latest: (opts) => invoke('wmc:versions:latest', opts || {}),
    /** 某个版本的详情：{ id, mainClass, assets, javaVersion, libraries, client } */
    detail: (opts) => invoke('wmc:versions:detail', opts || {}),
    /** 可用下载源：[{ value, label }] */
    sources: () => invoke('wmc:versions:sources'),
  },

  /* ---------------------------------------------------------------- 整合包（拖拽安装） */
  modpack: {
    /** 站内识别：入参 { filePath } → { ok, kind, label, evidence, meta, file, hasOverrides } */
    inspect: (filePath) => invoke('wmc:modpack:inspect', { filePath }),
    /** 安装：入参 { filePath, name?, overwrite?, dryRun? } → { isolation, targetDir, extracted, skipped, marker } */
    install: (opts) => invoke('wmc:modpack:install', opts || {}),
    /** 兜底入口：弹系统文件框挑 .zip / .mrpack */
    pick: () => invoke('wmc:modpack:pick'),
    /** 把拖拽的 File 转成磁盘路径（Electron 32+ 必须走 webUtils） */
    pathOf: (file) => pathOf(file),
  },

  /* ---------------------------------------------------------------- 加载器（安装面板第一/第二步） */
  loaders: {
    /** 返回：{ loaders:[{id,label,en,desc,needsVersion,badge,hasVersionList}], note } */
    catalog: () => invoke('wmc:loaders:catalog'),
    /**
     * 入参：{ loader:'fabric'|'forge'|'neoforge'|'quilt'|'optifine', mcVersion:string, limit?:number, force?:boolean }
     * 返回：{ loader, mcVersion, source, sourceLabel, items:[{version,stable,note}], reason? }
     * 真实来源：Fabric/Quilt 官方 meta；Forge 官方 promotions + BMCLAPI；NeoForge/OptiFine 走 BMCLAPI。
     */
    versions: (opts) => invoke('wmc:loaders:versions', opts || {}),
  },

  /* ---------------------------------------------------------------- 运行中的实例（第 108 轮） */
  instancesRunning: () => invoke('wmc:instances:running'),

  /* ★ 第 112 轮：回收站（删除的东西都进这里，可恢复） */
  trash: {
  /** 列出回收站内容 */
    list: () => invoke('wmc:trash:list'),
  /** 恢复：{ names:[], targets:{} } */
    restore: (opts) => invoke('wmc:trash:restore', opts || {}),
  /** 清空回收站 */
    empty: () => invoke('wmc:trash:empty'),
  },
  /** 停止某个正在运行的实例：{ id } */
  instancesStop: (arg) => {
    const isObj = arg && typeof arg === 'object';
    return invoke('wmc:instances:stop', { id: normId(arg) });
  },

  /* ---------------------------------------------------------------- 单个实例的独立设置（第 106 轮） */
  instanceSettings: {
    /** { id } → { id, dir, settings, resolved, resources } */
    get: (id) => invoke('wmc:instance:settings-get', { id }),
    /** { id, patch } → { ok, settings, resolved } */
    patch: (idOrObj, patchArg) => {
      const isObj = idOrObj && typeof idOrObj === 'object';
      const body = isObj
        ? { id: idOrObj.id, patch: idOrObj.patch || {} }
        : { id: idOrObj, patch: patchArg || {} };
      return invoke('wmc:instance:settings-patch', body);
    },
    /** { id } → { id, items:[{key,label,dir,count,exists}] } */
    resources: (id) => invoke('wmc:instance:resources', { id }),
    /** 打开子目录：kind = version|saves|screenshots|mods|resourcepacks|shaderpacks */
    /* 注意：bridge 层只能传一个参数，所以这里接受 { id, kind } 或 id */
    openFolder: (arg, kindArg) => {
      const isObj = arg && typeof arg === 'object';
      return invoke('wmc:instance:open-folder', isObj ? { id: arg.id, kind: arg.kind } : { id: arg, kind: kindArg });
    },
    /** 导出选项列表（含每项体积）：{ id } */
    exportItems: (id) => invoke('wmc:instance:export-items', { id }),
    /** 执行导出：{ id, items, packName, packVersion } */
    export: (opts) => invoke('wmc:instance:export', opts || {}),

    /* ───────────── 第 111 轮新增 ───────────── */
    /** 图标 / 分类 的可选项清单 */
    options: () => invoke('wmc:instance:options'),
    /** 选自定义图标（弹 Windows 原生打开框）：{ id } */
    pickIcon: (id) => invoke('wmc:instance:pick-icon', { id }),
    /** 导出启动脚本（.bat，双击直接启动）：{ id } */
    exportLaunchScript: (id) => invoke('wmc:instance:export-launch-script', { id }),
    /** 补全文件（缺什么补什么；alreadyComplete=true 表示无缺失）：{ id } */
    repair: (id) => invoke('wmc:instance:repair', { id }),
    /** 列资源文件：{ id, kind } → { items[] } */
    files: (arg) => {
      const isObj = arg && typeof arg === 'object';
      return invoke('wmc:instance:files', isObj ? { id: arg.id, kind: arg.kind } : { id: arg, kind: '' });
    },
    /** 启用/禁用资源：{ id, kind, name, enabled } */
    toggleFile: (opts) => invoke('wmc:instance:toggle-file', opts || {}),
    /** 删除资源：{ id, kind, names:[] } */
    deleteFiles: (opts) => invoke('wmc:instance:delete-files', opts || {}),
    /** 复制资源：{ id, kind, names:[] } */
    copyFiles: (opts) => invoke('wmc:instance:copy-files', opts || {}),
    /** 在资源管理器定位文件：{ id, kind, name } */
    revealFile: (opts) => invoke('wmc:instance:reveal-file', opts || {}),
    /** 查模组/资源包的下载页面（按 sha1 反查 Modrinth）：{ id, kind, name } */
    modPage: (opts) => invoke('wmc:instance:mod-page', opts || {}),
    /** 真正检测哪些资源有更新（联网查 Modrinth）：{ id, kind } */
    checkUpdates: (opts) => invoke('wmc:instance:check-updates', opts || {}),
    /** 更新模组到该实例可用的最新版（下载新版并删除旧版）：{ id, kind, names } */
    updateMods: (opts) => invoke('wmc:instance:update-mods', opts || {}),
    /** 从文件安装 mod：{ id } */
    installModFromFile: (id) => invoke('wmc:instance:install-mod-from-file', { id }),
    /** 存档详情：{ id, name } */
    saveDetail: (opts) => invoke('wmc:instance:save-detail', opts || {}),
    /** 修改版本（换加载器 / 换 MC 版本）：{ id, mcVersion, loader, loaderVersion } */
    modify: (opts) => invoke('wmc:instance:modify', opts || {}),
    /** 可切换的加载器版本清单：{ id, loader, mcVersion } */
    loaderVersions: (opts) => invoke('wmc:instance:loader-versions', opts || {}),
    /** 导出的资源包/光影包可选清单：{ id, kind } */
    exportPackOptions: (opts) => invoke('wmc:instance:export-pack-options', opts || {}),
    /** 可选的 MC 版本清单（修改页用）：{ } */
    mcVersions: () => invoke('wmc:instance:mc-versions'),

  },

  /* ---------------------------------------------------------------- 版本安装（隔离目录 + 计划 + 客户端本体） */
  install: {
    /** 入参：{ versionId, loader?, loaderVersion?, overwrite?, skipDownload?, skipLibraries?, skipAssets?, maxAssets? }
     *  返回：{ ok, isolation, targetDir, planPath, plan, detail, clientJar, libraries, assets, loader } */
    begin: (opts) => invoke('wmc:install:begin', opts || {}),
    /** 订阅安装进度：payload = { stage, versionId, progress, message, receivedBytes?, totalBytes? } */
    onProgress: (callback) => subscribe('wmc:install:progress', callback),
  },

  /* ---------------------------------------------------------------- 版本实例（首页下拉 / 实例管理） */
  instances: {
    /** 返回：{ versionsDir, total, items:[...], configVersion } */
    list: () => invoke('wmc:instances:list'),
    /** 重命名：{ from, to } */
    rename: (opts) => invoke('wmc:instances:rename', opts || {}),
    /** 在资源管理器里打开实例目录：{ id? }（失败返回 {ok:false,error}，不弹系统框） */
    reveal: (opts) => invoke('wmc:instances:reveal', opts || {}),
    /** 卸载（真实删除目录）：{ id } → { ok, freedBytes, configCleared } */
    remove: (opts) => invoke('wmc:instances:remove', opts || {}),
    /** 一键修复：只补缺失的依赖库与素材（不重建目录） */
    repair: (opts) => invoke('wmc:instances:repair', opts || {}),
    /**
     * 订阅 Java 进程实时输出（Step 2）
     * 返回取消订阅函数。
     * @param {(text:string)=>void} callback 每个 stdout/stderr chunk 的文本
     */
    onJavaLog: (callback) => subscribe('wmc:java-log', (text) => {
      try { callback(String(text ?? '')); } catch { /* 回调异常不影响主进程 */ }
    }),
  },

  /* ---------------------------------------------------------------- 下载内核状态（UA 档位 / 源熔断 / 并发） */
  http: {
    /** 返回：{ userAgentModes, currentMode, userAgent, hostLimit, sources, retryable, breaker } */
    info: () => invoke('wmc:http:info'),
  },

  /* ---------------------------------------------------------------- 维护（残留下载清理） */
  maintenance: {
    /** 手动触发清理：返回 { removedFiles, removedDirs, freedBytes, message } */
    clean: () => invoke('wmc:maintenance:clean'),
    /** 订阅「启动时清理过残留」事件（前端据此弹 Toast） */
    onCleaned: (callback) => subscribe('wmc:maintenance:cleaned', callback),
  },

  /* ---------------------------------------------------------------- 调试 */
  ping: () => invoke('wmc:ping'),
});
})();
