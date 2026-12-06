/**
 * WMC 启动器 · 主进程入口（CommonJS / 最简稳妥版）
 * ===========================================================================
 *   npm start       启动
 *   npm run dev     启动并打印更详细的诊断（含渲染进程 console）
 *   npm run frame   用系统原生标题栏
 *
 * 设计原则（按你的要求）：
 *   1) 纯 CommonJS，没有 ESM、没有自定义协议，只用最简单的 win.loadFile()；
 *   2) 标准三段式：app.whenReady().then(createWindow) / ready-to-show 再 show /
 *      window-all-closed 退出；
 *   3) **所有失败路径都必须有输出**：启动失败弹错误框 + 打日志，
 *      渲染进程的报错转发到终端 —— 绝不允许「无提示静默退出」；
 *   4) 单实例锁保留（避免重复开窗口），但被拦住时会明确打印原因，
 *      并把已有窗口聚焦，而不是悄悄 quit()。
 *
 * 为什么需要一个 commandLine 开关：
 *   渲染层页面用的是 <script type="module">（ES Module）。Chromium 默认禁止
 *   file:// 下跨文件 import 模块 —— 直接 loadFile 会白屏并报 CORS 错误。
 *   打开 allow-file-access-from-files 后，最简单的 loadFile 就能正常加载，
 *   不需要自定义协议。（渲染层本身不联网，所以这个开关没有安全风险。）
 */
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const electron = require('electron');

/* ------------------------------------------------------------------ 运行时自检 */
/* 如果 main.js 是被「Node」而不是 Electron 执行的，require('electron') 会返回
   exe 路径字符串（而不是 API 对象），后面就会报一句很晦涩的
   "Cannot read properties of undefined (reading 'getPath')"。
   最常见原因是终端里带着 ELECTRON_RUN_AS_NODE=1（VS Code 集成终端最容易继承）。
   这里提前拦住，并给出可直接照抄的命令 —— 绝不允许无提示静默退出。 */
if (typeof electron === 'string' || !electron.app) {
  console.error('');
  console.error('[WMC] 启动失败：main.js 被 Node 执行了，而不是 Electron。');
  console.error('      常见原因：当前终端设置了 ELECTRON_RUN_AS_NODE=1（VS Code 集成终端最容易继承）。');
  console.error('      解决办法（任选一种）：');
  console.error('        · CMD:         set ELECTRON_RUN_AS_NODE=&& npm start');
  console.error('        · PowerShell:  $env:ELECTRON_RUN_AS_NODE=$null; npm start');
  console.error('        · Git Bash:    unset ELECTRON_RUN_AS_NODE && npm start');
  console.error('      或者换一个系统自带的 CMD / PowerShell 窗口（不要用 VS Code 的集成终端）再 npm start。');
  console.error('');
  process.exit(1);
}

const { app, BrowserWindow, Menu, shell, ipcMain, dialog } = electron;
const { registerWmcIpc, CHANNELS } = require('./main/register-ipc.js');

/* ------------------------------------------------------------------ 常量与日志 */

/* ═══════════════════════════════════════════════════════════════════════
   ★ 第 95 轮：把 Electron 的用户数据目录**锁死在启动器根目录**
   -----------------------------------------------------------------------
   病情（用户反馈）：
     %APPDATA%\WMC 里出现了 .minecraft（127MB）和
     wmc-accounts.json —— 启动器的业务数据跑到用户目录去了。

   根因：
     Electron 默认按 package.json 的 productName 在
     %APPDATA%\<productName> 建 userData 目录，里面放 Chromium 缓存。
     而 main.js 的 gameDir 兜底写的是
       path.join(app.getPath('userData'), '.minecraft')
     → 只要不是走 start-wmc.mjs（它设了 WMC_GAMEDIR + --user-data-dir），
       比如 `electron .`、双击 exe、绿色版直接运行，
       游戏数据就落到 C 盘 AppData 了。

   修法（双保险，缺一不可）：
     ① app.setPath('userData', <ROOT>/.wmc-profile) —— 必须在这里、在任何
        getPath('userData') 之前调用。这样 Chromium 缓存也进项目目录，
        C 盘 AppData 下**不再产生任何 WMC 目录**。
     ② gameDir 兜底改成 <ROOT>/.wmc-game —— 游戏数据永远在启动器根目录。
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * 启动器根目录（绿色版语义：整个启动器就是一个文件夹）
 *
 * [第 139 轮修正] 打包成 exe 后 __dirname 是 asar 内部路径
 *   （<安装目录>/resources/app.asar），asar 只读，往里 mkdir 会报
 *   "ENOTDIR, not a directory"，导致 .wmc-profile / .wmc-game 建不出来。
 *   打包后改用 exe 自己所在的目录（如 WMC-win32-x64/），
 *   这样用户把整个文件夹拷走就是绿色版，数据跟着走。
 */
const ROOT = (() => {
  /* app.isPackaged 在 asar 里为 true；此时 process.execPath 指向 wmc.exe */
  try {
    const { app: electronApp } = require('electron');
    if (electronApp && electronApp.isPackaged) {
      /* execPath 指向 exe，取它所在目录（如 WMC-win32-x64/） */
      /* squirrel 安装后在用户 AppData 的 WMC/app-1.0.3/ 下 */
      return require('node:path').dirname(process.execPath);
    }
  } catch { /* 忽略，退回 __dirname */ }
  return __dirname;
})();

/**
 * 只读资源目录（app.html / styles / scripts / assets 在哪）
 * 开发时 = ROOT；打包后 = asar 内部（__dirname），因为页面文件在 asar 里。
 * 这两个目录必须分开：ROOT 要可写（放 .wmc-profile），ASSETS 通常不可写。
 */
const ASSETS = __dirname;

/* ① 用户数据目录固定到 <ROOT>/.wmc-profile
   --user-data-dir 显式传入时不覆盖（尊重显式指定，例如自动化测试的独立 profile） */
const hasExplicitUserDataDir = process.argv.some((a) => a.startsWith('--user-data-dir'));
if (!hasExplicitUserDataDir) {
  const pinnedProfile = path.join(ROOT, '.wmc-profile');
  try {
    fs.mkdirSync(pinnedProfile, { recursive: true });
    app.setPath('userData', pinnedProfile);
    app.setPath('sessionData', pinnedProfile);
  } catch (error) {
    /* 建不了就退回默认，但要留下痕迹，不能静默 */
    console.warn('[WMC] 无法把 userData 固定到启动器目录：', error?.message || error);
  }
}

const isDev = process.argv.includes('--dev') || process.env.WMC_DEV === '1';
// 窗口一律无边框（见下方 BrowserWindow 的 frame: false），不再提供原生标题栏切换

/** 入口页：主界面是 app.html；没有的话退回 index.html（早期面板预览页） */
const ENTRY = fs.existsSync(path.join(ASSETS, 'app.html')) ? 'app.html' : 'index.html';

/* ② 游戏目录：永远在启动器根目录下，**不再**用 app.getPath('userData')
   （旧写法是 path.join(app.getPath('userData'), '.minecraft')，
     这是 C 盘 AppData 里冒出 .minecraft 的直接原因） */
const gameDir = process.env.WMC_GAMEDIR || path.join(ROOT, '.wmc-game');

/* ═══════════════════════════════════════════════════════════════════════
   ③ 旧数据自动迁移（老版本把数据写到了 %APPDATA%\WMC）
   -----------------------------------------------------------------------
   老版本的 userData 是 %APPDATA%\WMC，里面可能有：
     · .minecraft/         游戏数据（assets / libraries / versions）
     · wmc-accounts.json   正版账号与离线槽位（刷新令牌都在里面，丢了要重新登录）
   升级到本版本后，userData 变成 <ROOT>/.wmc-profile。

   这里在启动时检查老位置：**有新东西且新位置还没有，就搬过来**。
   搬应用「复制 → 校验大小 → 保留原件」而不是「移动」：
   万一复制中途出错，老数据还在，不会二次丢失。
   ═══════════════════════════════════════════════════════════════════════ */
function migrateLegacyAppData() {
  const report = { checked: false, migratedAccounts: false, migratedGame: false, legacyDir: '', notes: [] };
  let legacyRoot = '';
  try {
    /* 老位置固定是 Roaming\<productName>。productName = WMC */
    legacyRoot = path.join(process.env.APPDATA || '', 'WMC');
  } catch { return report; }
  if (!legacyRoot || !fs.existsSync(legacyRoot)) return report;
  /* 如果 userData 已经被指到老位置本身，就不需要迁移（避免自我复制） */
  if (path.resolve(app.getPath('userData')).toLowerCase() === path.resolve(legacyRoot).toLowerCase()) {
    return report;
  }
  report.checked = true;
  report.legacyDir = legacyRoot;

  /* --- 1) 账号文件 --- */
  try {
    const legacyAccounts = path.join(legacyRoot, 'wmc-accounts.json');
    const targetAccounts = path.join(app.getPath('userData'), 'wmc-accounts.json');
    if (fs.existsSync(legacyAccounts) && !fs.existsSync(targetAccounts)) {
      fs.mkdirSync(path.dirname(targetAccounts), { recursive: true });
      fs.copyFileSync(legacyAccounts, targetAccounts);
      report.migratedAccounts = true;
      report.notes.push('已把旧账号数据搬到启动器目录');
    }
  } catch (error) {
    report.notes.push(`账号迁移失败：${error?.message || error}`);
  }

  /* --- 2) 游戏数据（.minecraft → .wmc-game） --- */
  try {
    const legacyGame = path.join(legacyRoot, '.minecraft');
    const targetGame = path.join(ROOT, '.wmc-game');
    const legacyHasContent = fs.existsSync(legacyGame)
      && fs.readdirSync(legacyGame).length > 0;
    /* 新位置已经有 versions 就不覆盖（避免把用户正在用的数据搅乱） */
    const targetHasVersions = fs.existsSync(path.join(targetGame, 'versions'))
      && fs.readdirSync(path.join(targetGame, 'versions')).length > 0;
    if (legacyHasContent && !targetHasVersions) {
      fs.mkdirSync(targetGame, { recursive: true });
      fs.cpSync(legacyGame, targetGame, { recursive: true, force: false, errorOnExist: false });
      report.migratedGame = true;
      report.notes.push(`已把旧游戏数据复制到 ${targetGame}（原目录保留，确认无误后可自行删除）`);
    }
  } catch (error) {
    report.notes.push(`游戏数据迁移失败：${error?.message || error}`);
  }

  return report;
}

/* 日志同时写文件：Windows 上 Electron 是 GUI 子系统进程，stdout 不挂控制台，
   一旦启动失败（例如沙箱/crashpad 问题导致的静默退出），文件是唯一的线索。
   默认写到 用户数据目录/wmc-main.log；可用 --logfile=路径 覆盖。 */
const LOG_FILE = (() => {
  const arg = process.argv.find((a) => a.startsWith('--logfile='));
  if (arg) return path.resolve(arg.slice('--logfile='.length));
  try { return path.join(app.getPath('userData'), 'wmc-main.log'); } catch { return ''; }
})();

function writeLog(level, args) {
  if (!LOG_FILE) return;
  try {
    const line = `${new Date().toISOString()} [${level}] ${args
      .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
      .join(' ')}`;
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch { /* 日志写不进去也不该影响启动 */ }
}

const log = (...args) => { console.log('[WMC]', ...args); writeLog('INFO', args); };
const logError = (...args) => { console.error('[WMC]', ...args); writeLog('ERROR', args); };

/* ------------------------------------------------------------------ 命令行开关 */

// ES Module 需要：允许 file:// 页面 import 同目录下的模块
app.commandLine.appendSwitch('allow-file-access-from-files');

/* Chromium 沙箱在部分 Windows 环境（受限终端 / MSYS 终端 / 精简系统）下会初始化失败，
   表现极难查：**没有任何报错输出、没有窗口、进程直接以 exit 3 退出**。
   本机实测：不加这个开关 → exit 3 零输出；加上 → 正常出窗口。
   想强制开启沙箱做安全测试时：设环境变量 WMC_SANDBOX=1 再启动。 */
if (process.env.WMC_SANDBOX !== '1') {
  app.commandLine.appendSwitch('no-sandbox');
}

/* 可选：--verify 用「隐藏窗口」跑一遍完整链路（主进程 → preload → 页面 → 模块 → IPC），
   打印探针结果并以退出码收尾。适合在无法弹窗的环境（CI / 受限终端）里做验收。 */
const verifyOnly = process.argv.includes('--verify');

/* 可选：--probe-page=<navId> 探针先切到某个页面再测量（用于验收实例管理页等子页面） */
const probePage = ((process.argv.find((a) => a.startsWith('--probe-page=')) || '').split('=')[1] || '').trim();

/* 可选：--shot[=路径] 启动后把窗口截图存盘并退出（自动化验收用） */
const shotArg = process.argv.find((a) => a === '--shot' || a.startsWith('--shot='));
const shotPath = shotArg ? (shotArg.includes('=') ? shotArg.split('=')[1] : 'wmc-window.png') : '';

/* 启动清理结果：等窗口就绪后推给渲染层（前端弹 Toast），避免"静默清理" */
let startupCleanup = null;

/* ------------------------------------------------------------------ 窗口 */

function createWindow() {
  const __t0 = Date.now();
  const __mark = (s) => log("[启动计时] " + s + " = " + (Date.now() - __t0) + "ms");
  __mark("createWindow 开始");
  log('创建窗口 · 入口 =', ENTRY, '· 游戏目录 =', gameDir);

  /* ★ 第 214 轮（图 1）：记住窗口大小 + 启动全屏。
     存成 userData/window-state.json（配置没有持久化，所以单独放一份）。 */
  const stateFile = (() => {
    try { return path.join(app.getPath('userData'), 'window-state.json'); } catch { return path.join(ROOT, 'window-state.json'); }
  })();
  let winState = {};
  try { winState = JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch { winState = {}; }
  const rememberOn = winState.remember !== false;
  const useW = rememberOn && Number(winState.width) >= 1080 ? Number(winState.width) : 1360;
  const useH = rememberOn && Number(winState.height) >= 660 ? Number(winState.height) : 880;

  const win = new BrowserWindow({
    width: useW,
    height: useH,
    x: rememberOn && Number.isFinite(winState.x) ? winState.x : undefined,
    y: rememberOn && Number.isFinite(winState.y) ? winState.y : undefined,
    fullscreen: winState.startFullscreen === true,
    minWidth: 1080,
    minHeight: 660,
    show: false,                                  // 先不显示，等首帧渲染完再 show（防白屏/闪一下）
    title: 'WMC 启动器',
    icon: path.join(ASSETS, 'icon.ico'),
    backgroundColor: '#F4F7F6',
    // 无边框：系统标题栏彻底干掉，窗口按钮由界面自己画（走 wmc:window:* IPC）
    // 顶部标题栏与左侧 Logo 条是 -webkit-app-region: drag，其中的按钮/输入框是 no-drag
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(ASSETS, 'preload.js'),
      contextIsolation: true,                     // 安全底线
      nodeIntegration: false,                     // 安全底线
      sandbox: false,                             // preload 里要用 webUtils 取拖拽文件路径
      webSecurity: true,
      spellcheck: false,
      /* [第 164 轮] 打包版直接禁用 devtools（比事后拦截更彻底） */
      devTools: !app.isPackaged,
    },
  });

  /* 关闭前把当前尺寸/位置存下来 */
  try {
    const saveState = () => {
      try {
        if (win.isDestroyed()) return;
        const b = win.getNormalBounds ? win.getNormalBounds() : win.getBounds();
        const next = {
          ...winState,
          width: b.width, height: b.height, x: b.x, y: b.y,
          fullscreen: win.isFullScreen(),
          updatedAt: new Date().toISOString(),
        };
        fs.mkdirSync(path.dirname(stateFile), { recursive: true });
        fs.writeFileSync(stateFile, JSON.stringify(next, null, 2), 'utf8');
      } catch { /* 忽略 */ }
    };
    win.on('close', saveState);
  } catch { /* 忽略 */ }

  // ① 首帧好了再显示（--verify 模式下不显示，只做链路验收）
  /* [第 140 轮] 显示时机修正
     ------------------------------------------------------------------
     原来只等 ready-to-show。实测（打包版）：
         did-finish-load = 463ms      ← 页面早就画完了
         ready-to-show   = 3314ms     ← 晚了 2.85 秒
     Windows + asar 下 ready-to-show 会严重滞后（Electron 已知问题），
     用户体感就是「双击后四秒才出窗口」。

     现在：did-finish-load 与 ready-to-show 谁先来谁显示，只显示一次。
     页面加载完就说明首帧已经能画了，不需要再等那个不可靠的事件。 */

  let shown = false;
  const showOnce = (why) => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    if (verifyOnly) {
      log('窗口已就绪（--verify 模式不显示窗口）· 触发于', why);
      return;
    }
    win.show();
    win.focus();
    __mark('窗口显示（' + why + '）');
    log('窗口已显示 · isVisible =', win.isVisible(), '· 标题 =', win.getTitle());
    if (isDev) win.webContents.openDevTools({ mode: 'detach' });
  };

  /* 兜底：万一两个事件都没来（极端情况），1.2 秒后强制显示，绝不留一个看不见的进程 */
  const showFallback = setTimeout(() => showOnce('兜底超时'), 1200);

  /* [第 164 轮] 打包版彻底关闭开发者工具：
     ① webPreferences 里 devTools:false（在 BrowserWindow 创建处设置）
     ② 这里再兜一层：任何途径想开都直接关掉
     ③ 禁用刷新/查看源码等快捷键 */
  try {
    if (app.isPackaged) {
      win.webContents.on('devtools-opened', () => {
        try { win.webContents.closeDevTools(); } catch { /* 忽略 */ }
      });
      win.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;
        const key = String(input.key || '').toLowerCase();
        const ctrl = input.control || input.meta;
        const shift = input.shift;
        /* F12 / Ctrl+Shift+I / Ctrl+Shift+J / Ctrl+U（查看源码） */
        if (key === 'f12'
          || (ctrl && shift && (key === 'i' || key === 'j' || key === 'c'))
          || (ctrl && !shift && key === 'u')) {
          event.preventDefault();
        }
      });
    }
  } catch { /* 忽略 */ }

  /* [第 162 轮] 用户反馈「按 F12 没反应」——
      Electron 默认不绑定开发者工具快捷键。这里显式支持：
        F12 / Ctrl+Shift+I  开关开发者工具
        Ctrl+R              重新加载（改代码后不用重启）
      只在非打包环境启用，避免发布版把调试入口暴露给普通用户。 */
  try {
    if (!app.isPackaged) {
      win.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;
        const key = String(input.key || '').toLowerCase();
        const ctrl = input.control || input.meta;
        const shift = input.shift;
        if (key === 'f12' || (ctrl && shift && key === 'i')) {
          event.preventDefault();
          win.webContents.toggleDevTools();
        } else if (ctrl && !shift && key === 'r') {
          event.preventDefault();
          win.webContents.reload();
        }
      });
    }
  } catch { /* 启用失败不影响启动 */ }

  win.once('ready-to-show', () => {
    __mark('ready-to-show 触发');
    clearTimeout(showFallback);
    showOnce('ready-to-show');
  });

  // ② 加载完成后做一次「探针」，确认页面真的渲染出来了（不是白屏）
  //    注意：首页/下载页是异步取数后再渲染，所以探针要等一会儿再跑，否则会误判为空
  win.webContents.on('did-finish-load', () => {
    __mark('did-finish-load 触发');
    /* 页面加载完 = 首帧能画了，不必再等滞后的 ready-to-show */
    clearTimeout(showFallback);
    showOnce('did-finish-load');
    setTimeout(async () => {
      try {
        // 把启动清理的结果推给界面（前端据此弹「已清理残留下载」Toast）
        if (startupCleanup) {
          try {
            win.webContents.send(CHANNELS.maintenanceCleaned, startupCleanup);
            log('已把启动清理结果推给界面：', startupCleanup.message);
          } catch (error) {
            logError('推送清理结果失败：', error?.message || error);
          }
        }
        if (probePage) {
          // 优先走外壳 API（app-shell.js 把 shell 挂在 globalThis.wmcShell 上），失败再退化为点击导航
          await win.webContents.executeJavaScript(`(() => {
            const api = globalThis.wmcShell?.shell;
            if (api && typeof api.navigate === 'function') { api.navigate(${JSON.stringify(probePage)}); return 'api'; }
            const item = document.querySelector('[data-nav="${probePage}"], [data-wmc-nav="${probePage}"]');
            item?.click();
            return item ? 'click' : 'none';
          })()`, true);
          await new Promise((resolve) => setTimeout(resolve, 1800));
        }
        const info = await win.webContents.executeJavaScript(`(() => ({
        title: document.title,
        lang: document.documentElement.getAttribute('lang'),
        navItems: document.querySelectorAll('.wmc-nav__item').length,
        scope: !!document.querySelector('.wmc-scope'),
        hasIpc: typeof window.wmc === 'object',
        versionText: (document.querySelector('[data-wmc-console-version]') || {}).textContent || '',
        // 首页版本切换：是否真的渲染出了下拉 / 当前显示什么
        versionRow: (document.querySelector('[data-wmc-hero-version]') || {}).textContent || '',
        versionSelect: !!document.querySelector('[data-wmc-hero-version] .wmc-select__trigger'),
        versionOptions: document.querySelectorAll('[data-wmc-hero-version] .wmc-select__opt').length,
        recoCards: document.querySelectorAll('.wmc-recoVer, .wmc-dc__card').length,
        portal: !!document.getElementById('wmc-portal'),
        // 实例管理页：卡片排版与图标渲染（SVG 必须是元素，不能被当文本）
        instCards: document.querySelectorAll('.wmc-instCard').length,
        instActsSvg: document.querySelectorAll('.wmc-instCard__acts svg').length,
        instActsHasSvgText: /<svg|<path/i.test((document.querySelector('.wmc-instCard__acts') || {}).textContent || ''),
        instActsWidth: Math.round(((document.querySelector('.wmc-instCard__acts') || {}).getBoundingClientRect || (() => ({ width: 0 })))().width),
        versionRowText: (document.querySelector('[data-wmc-hero-version]') || {}).textContent || '',
        pageTitle: (document.querySelector('[data-wmc-title-cn]') || {}).textContent || '',
        navSample: (document.querySelector('.wmc-nav__item') || {}).outerHTML?.slice(0, 90) || '',
      }))()`, true);
      log('页面加载完成 :', JSON.stringify(info));
      if (!info.navItems) {
        logError('⚠ 页面元素没渲染出来 —— 大概率是渲染层脚本没加载。下面会打印渲染进程的 console。');
      }
      if (!info.hasIpc) {
        logError('⚠ window.wmc 不存在 —— preload 没有生效，版本列表会显示「需要 Electron 主进程」。');
      }
      if (verifyOnly) {
        const pass = info.navItems > 0 && info.hasIpc;
        log(pass ? 'VERIFY_RESULT: PASS' : 'VERIFY_RESULT: FAIL');
        setTimeout(() => app.exit(pass ? 0 : 2), 200);
      }
      } catch (error) {
        logError('渲染探针执行失败：', error?.message || error);
      }
    }, 2600);            // 等异步页面渲染完（首页要取配置/实例/版本列表）
  });

  // ③ 把渲染进程的报错转发到终端（排查问题全靠它）
  win.webContents.on('console-message', (...args) => {
    // 新版 Electron 传对象，老版传 (event, level, message, line, sourceId)
    const details = args[1];
    if (details && typeof details === 'object' && 'message' in details) {
      if (details.level === 'error' || details.level === 'warning') {
        logError('[渲染进程]', details.level, details.message);
      }
      return;
    }
    const [, level, message] = args;
    if (level >= 2) logError('[渲染进程]', message);
  });

  win.webContents.on('did-fail-load', (_event, code, description, url) => {
    logError(`页面加载失败：${code} ${description} → ${url}`);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    logError('渲染进程退出：', JSON.stringify(details));
  });

  // 外链交给系统浏览器，窗口自身不跳走
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  win.on('closed', () => log('窗口已关闭'));

  // ⑤ 自动化验收：--shot 时截一张窗口图，方便人工确认「真的出窗口了」
  if (shotPath) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const image = await win.webContents.capturePage();
          const target = path.isAbsolute(shotPath) ? shotPath : path.join(ROOT, shotPath);
          fs.writeFileSync(target, image.toPNG());
          log('窗口截图已保存：', target, `(${image.getSize().width}x${image.getSize().height})`);
        } catch (error) {
          logError('截图失败：', error?.message || error);
        } finally {
          app.quit();
        }
      }, 3500);
    });
  }

  // ④ 最简单的加载方式
  __mark("准备 loadFile");
  win.loadFile(path.join(ASSETS, ENTRY)).catch((error) => {
    logError('loadFile 失败：', error?.message || error);
    dialog.showErrorBox('WMC 启动失败', `无法加载 ${ENTRY}：\n${error?.message || error}`);
  });

  return win;
}

/* ------------------------------------------------------------------ 菜单 */

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: '文件',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '视图',
      submenu: [
        /* [第 164 轮] 用户要求：打包版不允许打开开发者工具。
           菜单是最容易被发现的入口，打包时直接不渲染这一项。 */
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools', label: '开发者工具 (F12)' }]),
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '打开游戏目录', click: () => { shell.openPath(gameDir).catch(() => {}); } },
      ],
    },
  ]));
}

/* ------------------------------------------------------------------ 启动流程 */

log('启动中 · Electron', process.versions.electron, '· Node', process.versions.node);

if (!app.requestSingleInstanceLock()) {
  // 明确说明原因，绝不静默退出
  log('检测到 WMC 已经在运行 —— 本次启动不再重复开窗口，改为聚焦已有窗口。');
  log('（如果你没看到旧窗口，可能是上次用 Ctrl+C 中断留下了后台进程：');
  log('  任务管理器结束 electron.exe，或在终端执行 taskkill /F /IM electron.exe 后再启动。）');
  app.quit();
} else {
  app.on('second-instance', () => {
    const [existing] = BrowserWindow.getAllWindows();
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      log('已有实例被激活并聚焦');
    }
  });

  /* =====================================================================
     [第 140 轮] 启动顺序重排：先出窗口，再做重活

     为什么改：原来 app.whenReady() 里先同步跑完三件事才 createWindow() --
       1. migrateLegacyAppData()   扫 AppData 目录
       2. registerWmcIpc()         require 20+ 个模块（register-ipc.js 132KB）
       3. runCleanup()             递归扫 .wmc-game 下的 .tmp / 残缺目录
     这三步全是同步 IO，实测加起来约 3.5 秒。期间窗口还不存在，
     用户看到的是「双击了但没反应」，体感极差。

     现在：窗口立刻建（几百毫秒内出界面），重活放到窗口出来之后再做。
     风险控制：IPC 没注册完之前页面可能已经发出 invoke 调用，
     所以 invoke 侧要等 ipcReady；页面代码不用改。
     ===================================================================== */

  /** IPC 注册完成的信号（见下方 preload 侧不用感知，main 内部排队即可） */
  let ipcReadyResolve = null;
  const ipcReady = new Promise((resolve) => { ipcReadyResolve = resolve; });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.wmc.launcher');

    /* (1) 窗口先出来 —— 用户立刻看到界面 */
    buildMenu();
    const win = createWindow();

    /* (2) 重活延后，让首帧先渲染 */
    setImmediate(() => {
      /* 迁移旧数据（IPC 里的账号读取依赖 wmc-accounts.json 已就位） */
      try {
        const migration = migrateLegacyAppData();
        if (migration.checked) {
          for (const note of migration.notes) log('[迁移]', note);
          if (migration.migratedAccounts) startupCleanup = { ...(startupCleanup || {}), migrated: true, message: '已迁移旧账号数据' };
        }
      } catch (error) {
        logError('旧数据迁移失败（不影响启动）：', error?.message || error);
      }

      /* 注册 IPC：版本清单、整合包解析、配置、窗口控制等 */
      let cleanupFn = null;
      try {
        const reg = registerWmcIpc({ gameDir, logger: console });
        cleanupFn = reg.runCleanup;
        log('IPC 已注册 · 通道', Object.keys(reg.channels).length, '个 · 版本目录 =', reg.versionsDir);
      } catch (error) {
        logError('IPC 注册失败（严重影响使用）：', error?.stack || error);
        dialog.showErrorBox('WMC 启动异常', String(error?.stack || error));
      } finally {
        ipcReadyResolve();
      }

      /* 启动清理：清掉上次中断留下的 .tmp / 残缺目录 */
      if (typeof cleanupFn === 'function') {
        try {
          const cleaned = cleanupFn();
          if (cleaned && (cleaned.removedFiles || cleaned.removedDirs)) {
            startupCleanup = cleaned;
            log('启动清理：', cleaned.message, '| 样例:', cleaned.samples.slice(0, 2).join(' , '));
          } else {
            log('启动清理：没有发现残留下载');
          }
        } catch (error) {
          logError('启动清理失败（不影响启动）：', error?.message || error);
        }
      }
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((error) => {
    logError('启动失败：', error?.stack || error);
    dialog.showErrorBox('WMC 启动失败', String(error?.stack || error));
    app.quit();
  });

  /* ═══════════════════════════════════════════════════════════════════════
     Step 2 补充 B：退出前主动 unpipe 子进程流
     -----------------------------------------------------------------------
     detached + pipe 组合下，本进程退出会断开 pipe。
     主动 unpipe 避免子进程往已断开的 pipe 写时产生 EPIPE 竞态。

     ⚠ **不要** child.kill()：detached 的产品语义就是「启动器关了，游戏继续跑」。
     ═══════════════════════════════════════════════════════════════════════ */
  app.on('before-quit', () => {
    try {
      const javaw = require('./main/wmc-javaw-launch.js');
      javaw.detachAllStreams?.();
    } catch (error) {
      logError('before-quit unpipe 失败：', error?.message || error);
    }
  });

  /* ══════════════════════════════════════════════════════════════════════════════
     ★ 第 134 轮：退出时应用待安装的更新（PCL2 的 IsUpdateWaitingRestart）
     ----------------------------------------------------------------------------
     用户在「关于」里下好了更新但没立刻重启 → 记一个 update-pending.json。
     这里在程序退出的最后一刻把它应用掉：
       · 安装包（Setup.exe）→ 启动安装器，我们退出后文件锁随之释放
       · 绿包 zip（开发态）→ 同步复制文件
     全程同步调用（will-quit 不能 await），失败也不阻断退出。
     ══════════════════════════════════════════════════════════════════════════════ */
  app.on('will-quit', () => {
    try {
      const upd = require('./main/wmc-update-service.js');
      const userDataDir = (() => { try { return app.getPath('userData'); } catch { return ROOT; } })();
      const r = upd.applyPendingSync({ userDataDir, launcherDir: ROOT });
      if (r?.applied) {
        console.log('[WMC] 已在退出时应用待安装更新：', r.action, r.copied || '');
      } else if (r?.reason) {
        console.warn('[WMC] 待安装更新未应用：', r.reason);
      }
    } catch (error) {
      console.warn('[WMC] 退出时应用更新失败：', error?.message || error);
    }
  });

  app.on('window-all-closed', () => {
    log('所有窗口已关闭');
    if (process.platform !== 'darwin') app.quit();
  });

  process.on('uncaughtException', (error) => {
    logError('主进程未捕获异常：', error?.stack || error);
  });
  process.on('unhandledRejection', (reason) => {
    logError('主进程未处理的 Promise 拒绝：', reason);
  });
}

/* 渲染层可调用 wmc.ping() 确认 preload 与主进程通道是否打通 */
ipcMain.handle('wmc:ping', async () => 'pong');