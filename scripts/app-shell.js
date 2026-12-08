/**
 * WMC · 应用引导（app.html 用）
 * ---------------------------------------------------------------------------
 * 装配顺序：建桥 → 填图标 → 建外壳 → 注册页面 → 进入首页。
 * 真实项目里把这几步放进你的渲染层入口即可（Vue/React 也能照抄这段逻辑）。
 */
import { createBridge } from './wmc-bridge.js';
import { mountGlobalDrop } from './wmc-dragdrop.js';
import { hydrateIcons } from './wmc-dom.js';
import { mountGameDownload } from './wmc-game-download.js';
import { mountHome } from './wmc-home.js';
import { mountInstances } from './wmc-instances.js';
import { mountInstanceSettingsPage } from './wmc-instance-settings.js';
import { mountResourceCenter } from './wmc-resource-center.js';
import { mountSaves } from './wmc-saves.js';
import { mountTools } from './wmc-tools.js';
import { createShell, PAGE_META } from './wmc-shell.js';
import { initLocale } from './i18n.js';
import { mountSettingsPage, applyPrefs } from './wmc-settings-page.js';
import { mountMultiplayer } from './wmc-multiplayer.js';
import { mountRuntimePanel } from './wmc-runtime-panel.js';
import { mountAccountPage } from './wmc-account-page.js';
import { el } from './wmc-dom.js';
import { mountDownloadFloat } from './wmc-download-float.js';
import { mountUpdateProgressWatcher } from './wmc-update-watch.js';
import { maybeShowWelcome } from './wmc-welcome.js';
import { mountBackground } from './wmc-background.js';
import { mountBgm } from './wmc-bgm.js';
import { mountCustomTitle } from './wmc-custom-title.js';
import { mountEffects } from './wmc-effects.js';
import { mountEula } from './wmc-eula.js';
import { scheduleStartupUpdateCheck } from './wmc-update-startup.js';
import { mountDownloadRegistry } from './wmc-download-registry.js';
import { openUpdateDialog } from './wmc-update-dialog.js';
import { toastInfo } from './wmc-toast.js';

/* 1) 建桥：有 window.wmc 走主进程 IPC，没有就自动用模拟数据（方便离线预览） */
const bridge = createBridge({ onWarn: (msg) => console.warn(msg) });
console.info('[WMC] bridge.mode =', bridge.mode, '· namespace =', bridge.namespaceKey || '(无)');

/* 2) HTML 里只写 <span data-wmc-icon="gear">，图标由这里统一注入 */
const appRoot = document.querySelector('[data-wmc-app]');
const iconCount = hydrateIcons(appRoot);

/* 3) 外壳：导航 / 顶部栏 / 路由 */
/* ★ 第 110 轮：右下角常驻下载进度浮窗（关掉下载页也能看到进度） */
const downloadFloat = mountDownloadFloat({ bridge, applyPrefs });
window.__wmcDownloadFloat = downloadFloat;

/* ★ 第 147 轮：左下角「正在下载更新」浮卡 + 下载完成后弹更新日志。
   做成全局是因为：下载开始后用户可能切去别的页面，
   原来的进度只在设置页里，切走就看不见了。 */
/* ★ 第 151 轮：全局下载任务登记表（页面用它判断「这个条目正在下载几 %」） */
const disposeDownloadRegistry = mountDownloadRegistry({ bridge });
window.__wmcDownloadRegistry = { dispose: disposeDownloadRegistry };

const updateWatcher = mountUpdateProgressWatcher({
  bridge,
  float: downloadFloat,
  onDone: async (evt) => {
    /* 主进程在 done 事件里已经带上了弹窗需要的一切
       （版本号、更新说明、包路径、是否打包态、当前更新策略），不用再发请求。 */
    const info = evt && typeof evt === 'object' ? evt : {};
    const latest = String(info.version || '');
    const notes = String(info.notes || '');
    const pkgPath = String(info.packagePath || '');
    const assetKind = String(info.assetKind || '');
    const mode = String(info.mode || 'auto');
    if (!latest) return;

    /* [第 149 轮] 用户选择方案 A：
         auto   → 下载完不再问「要不要安装」，直接排入退出安装队列，只弹更新日志
         notify → 才弹带安装按钮的窗（用户自己决定） */
    const isAuto = mode === 'auto';

    if (isAuto && pkgPath) {
      try {
        await bridge.update.setPending({ packagePath: pkgPath, version: latest, assetKind });
      } catch (error) {
        console.warn('[WMC] 自动排队安装失败：', error?.message || error);
      }
    }

    openUpdateDialog({
      currentVersion: String(info.currentVersion || ''),
      latestVersion: latest,
      notes,
      packaged: info.packaged === true,
      autoQueued: isAuto,
      onInstallNow: async () => {
        try {
          const res = await bridge.update.apply({ packagePath: pkgPath, version: latest, assetKind });
          if (!res?.ok) console.warn('[WMC] 安装失败：', res?.reason);
        } catch (error) { console.warn('[WMC] 安装失败：', error?.message || error); }
      },
      onInstallLater: async () => {
        try {
          await bridge.update.setPending({ packagePath: pkgPath, version: latest, assetKind });
        } catch (error) { console.warn('[WMC] 排入队列失败：', error?.message || error); }
      },
    });
  },
});
window.__wmcUpdateWatcher = updateWatcher;

/* ★ 第 181 轮（用户要求）：启动就检测更新。
   · 「有新版本时显示提醒」→ 弹窗问要不要下载
   · 「有新版本时自动下载」→ 后台下载，下完弹更新日志 */
scheduleStartupUpdateCheck({ bridge, delayMs: 4000 });

/* ★ 第 115 轮：先初始化语言，再建外壳 —— 保证首次渲染就是正确语言 */
initLocale();
/* 应用上次保存的 UI 偏好（主题/密度/字号） */
setTimeout(() => applyPrefs(), 0);

const shell = createShell(appRoot, {
  bridge,
  // 顶部搜索回车时触发（任务 3 会跳转到模组下载页并带上关键词）
  onSearch: (keyword) => console.info('[WMC] 全局搜索:', keyword),
  // 左下角用户组件点击（任务 5 会换成账户中心弹窗）
  onUserClick: null,
});

/* 调试句柄：和 __wmcDownloadFloat / __wmcUpdateWatcher 一样，
   方便在开发者工具里直接验证页面跳转。 */
window.__wmcShell = shell;

/* 4) 注册页面：每个页面从自己的 <template> 克隆骨架，来回切页都是干净状态。 */
shell.addPage('home', (host, api) => {
  const template = document.querySelector('[data-wmc-template="home"]');
  if (!template) throw new Error('缺少首页模板 [data-wmc-template="home"]');
  host.replaceChildren(template.content.cloneNode(true));
  return mountHome(host, { bridge, shell: api });
});

// 游戏下载（原版版本）：数据全部来自主进程真实接口
shell.addPage('game', (host, api) => {
  const template = document.querySelector('[data-wmc-template="game"]');
  if (!template) throw new Error('缺少游戏下载页模板 [data-wmc-template="game"]');
  host.replaceChildren(template.content.cloneNode(true));
  return mountGameDownload(host, { bridge, shell: api });
});

// 实例管理：真实扫描本地 versions/ 目录（启动 / 重命名 / 打开目录）
shell.addPage('instances', (host, api) => {
  const template = document.querySelector('[data-wmc-template="instances"]');
  if (!template) throw new Error('缺少实例管理页模板 [data-wmc-template="instances"]');
  host.replaceChildren(template.content.cloneNode(true));
  return mountInstances(host, { bridge, shell: api });
});

/* 存档管理：真实读取 level.dat（NBT），支持备份 / 导入 / 删除 */
shell.addPage('saves', (host) => mountSaves(host, { bridge }));
shell.addPage('tools', (host) => mountTools(host, { bridge }));

/* ★ 第 110 轮：版本设置做成**页面内子页**（不是弹窗），
   结构照抄 PCL2 PageInstanceLeft.xaml：
     游戏本体：概览 / 设置 / 修改 / 导出
     游戏资源：存档 / 截图 / Mod / 资源包 / 光影包 */
/* ★ 第 137 轮：联机大厅（陶瓦联机 Terracotta，走本地 HTTP API） */
shell.addPage('multiplayer', (host, api) => mountMultiplayer(host, { bridge: api?.bridge || bridge }));

/* ★ 第 115 轮：启动器设置页（含语言切换与个性化） */
shell.addPage('settings', (host, api, params = {}) => mountSettingsPage(host, { ...api, bridge }, params));

/* 账户中心：账户弹窗（openAccountCenter）早就写好了，但导航点进来原来是占位卡。
   这一页把当前账号摊开，并给一个明确的入口去打开那个弹窗。 */
shell.addPage('account', (host) => mountAccountPage(host, { bridge }));

/* Java 与运行环境：面板本身早就写好了（scripts/wmc-runtime-panel.js），
   之前没接到路由上，点进来只有一张「待开发」占位卡。这里把它接上。
   骨架照 panels/runtime-panel.html，分组与每一行由 JS 生成。 */
shell.addPage('runtime', async (host) => {
  host.replaceChildren(el('section', { class: 'wmc-env', attrs: { 'data-wmc-env': '' } }, [
    el('div', { class: 'wmc-env__panel' }, [
      el('header', { class: 'wmc-env__hd' }, [
        el('div', {}, [
          el('div', { class: 'wmc-env__title', text: '运行环境' }),
          el('div', { class: 'wmc-env__subtitle', text: 'Java 运行时 · 物理内存 · 下载源 · 游戏目录' }),
        ]),
        el('div', { class: 'wmc-env__summary', attrs: { 'data-wmc-env-summary': '' } }),
      ]),
      el('div', { class: 'wmc-env__body', attrs: { 'data-wmc-env-body': '' } }),
      el('footer', { class: 'wmc-env__actions' }, [
        el('span', { class: 'wmc-env__actionsMeta', attrs: { 'data-wmc-env-meta': '' } }),
        el('span', { class: 'wmc-spacer' }),
        el('button', { class: 'wmc-btn wmc-btn--ghost', attrs: { type: 'button', 'data-wmc-env-reset': '' }, text: '恢复推荐值' }),
        el('button', { class: 'wmc-btn wmc-btn--primary', attrs: { type: 'button', 'data-wmc-env-apply': '' }, text: '保存并应用' }),
      ]),
    ]),
  ]));
  const panel = await mountRuntimePanel(host.firstElementChild, { bridge });
  return () => panel?.destroy?.();
});

shell.addPage('instance-settings', (host, api, params = {}) => {
  return mountInstanceSettingsPage(host, { ...api, bridge }, params);
});

/* 资源中心：七个页面共用同一套实现，只有 category 不同
   （模组 / 整合包 / 资源包 / 光影 / 地图 / 数据包 / 服务器插件）
   数据来自 Modrinth 官方 API，全部在主进程发起。

   ★ 第 100 轮（用户要求）：**不跟随实例**。
     版本和加载器由用户在页面顶栏自己选，不再自动套用"当前实例"。
     这样用户可以给别的版本准备模组，而不用先切实例。 */
for (const category of ['mod', 'modpack', 'resourcepack', 'shader', 'map', 'datapack', 'plugin']) {
  /* ★ 第 116 轮：把 params 透传进去，支持从版本设置页跳过来自动开详情 */
  shell.addPage(category, (host, api, params = {}) =>
    mountResourceCenter(host, { bridge, category, shell: api, params }));
}

// 任务 4：shell.addPage('settings', (host, api) => mountSettings(host, { bridge, shell: api }));

/* 5) 全局拖拽安装：挂在窗口上一份，所有页面都能拖入 .zip / .mrpack */
const dropzone = mountGlobalDrop({
  bridge,
  onInstalled: (result) => console.info('[WMC] 整合包已安装到', result.targetDir),
});

/* 5.1) 启动清理反馈：主进程清掉残留下载后会推事件过来，这里用国风 Toast 告知用户 */
bridge.onMaintenanceCleaned?.((cleaned) => {
  if (!cleaned || (!cleaned.removedFiles && !cleaned.removedDirs)) return;
  toastInfo(
    '已清理残留下载',
    `${cleaned.message}${cleaned.freedBytes ? ` · 释放 ${(cleaned.freedBytes / 1048576).toFixed(1)} MB` : ''}`,
  );
});

/* 6) 进入起始页：支持 ?page=game 这类深链（路由跳转、截图自动化都用得上） */
const requested = new URLSearchParams(location.search).get('page');
const initialPage = requested && PAGE_META[requested] ? requested : 'home';
await shell.navigate(initialPage);

/* 调试句柄：控制台里可看 wmcShell.bridge.provider（各能力由 IPC 还是 mock 提供） */
/* 6.5) 后台预取版本清单（第 191 轮）
   ---------------------------------------------------------------------------
   用户要求「所有页面打开不超过 1 秒」。实测游戏下载页骨架 5ms 就出来了，
   但**首次**内容要等 1.5 秒——因为要联网拉 Mojang 版本清单。
   这里在进入首页之后，后台悄悄拉一次，等用户点进游戏下载时命中缓存。 */
setTimeout(() => {
  try {
    const pre = bridge && bridge.versionsList;
    if (typeof pre === 'function') {
      pre({ source: 'official', category: 'release' }).catch(() => { /* 预取失败不影响任何事 */ });
    }
  } catch { /* 忽略 */ }
}, 200);

/* 6.6) 背景层：按偏好渲染（无 / MC 全景 / 图片 / 视频） */
mountBackground();

/* ★ 用户协议：最优先挂载，页面模块出错也要先弹出来 */
try { mountEula(); } catch { /* 忽略 */ }

/* 6.7) 背景音乐 + 自定义标题（第 209 轮） */
mountBgm();
mountCustomTitle();
mountEffects();

/* 启动时自动优化内存（设置里可关，不需要管理员） */
setTimeout(async () => {
  try {
    const prefs = await import('./wmc-prefs.js');
    if (prefs.readPrefs().memAutoOptimize === true) {
      await window.wmc.tools.memoryOptimize({ deep: false });
    }
  } catch { /* 忽略 */ }
}, 3000);

/* 7) 第一次启动：讲清楚这是什么、守着什么原则（只出现一次） */
maybeShowWelcome();

globalThis.wmcShell = { bridge, shell, iconCount, initialPage, dropzone };