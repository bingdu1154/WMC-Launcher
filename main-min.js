/**
 * WMC · 最小主进程（排查专用）
 * ===========================================================================
 * 这是「零依赖」版本：没有 preload、没有 IPC、没有自定义协议、没有业务代码，
 * 只做一件事 —— 创建一个窗口并加载 hello.html。
 *
 * 用途：当正式界面打不开时，先用这个确认「Electron 本身能不能出窗口」：
 *     node start-wmc.mjs --minimal            # 出窗口
 *     node start-wmc.mjs --minimal --verify   # 隐藏窗口跑链路自检
 *     node start-wmc.mjs --minimal --shot=.verify/hello.png   # 截图后自动退出
 *
 * 如果这个窗口能出来，但正式界面出不来 → 问题在业务代码；
 * 如果这个也出不来 → 问题在 Electron/系统环境（沙箱、配置目录、杀软）。
 */
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');

const ROOT = __dirname;
const LOG_FILE = path.join(ROOT, '.verify', 'min.log');
const shotArg = process.argv.find((a) => a === '--shot' || a.startsWith('--shot='));
const shotPath = shotArg ? (shotArg.includes('=') ? shotArg.split('=')[1] : path.join(ROOT, '.verify', 'hello.png')) : '';
const verifyOnly = process.argv.includes('--verify');

const log = (...args) => {
  console.log('[WMC-min]', ...args);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${args.join(' ')}\n`);
  } catch { /* 忽略 */ }
};

// 命令行已带 --no-sandbox；这里再兜一层（某些启动方式不会传参）
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('allow-file-access-from-files');

log('最小主进程启动 · Electron', process.versions.electron, '· Node', process.versions.node);
log('userData =', app.getPath('userData'));

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 920,
    height: 620,
    show: false,
    title: 'WMC 最小验证窗口',
    backgroundColor: '#F4F7F6',
  });

  win.once('ready-to-show', () => {
    if (verifyOnly) {
      log('窗口已就绪（--verify 不显示）');
    } else {
      win.show();
      win.focus();
      log('窗口已显示 · isVisible =', win.isVisible());
    }
  });

  win.webContents.on('did-finish-load', async () => {
    try {
      const info = await win.webContents.executeJavaScript(
        '({ title: document.title, text: document.body.innerText.trim().slice(0, 60) })', true,
      );
      log('页面加载完成 :', JSON.stringify(info));
      if (verifyOnly) {
        log(info.title ? 'VERIFY_RESULT: PASS' : 'VERIFY_RESULT: FAIL');
        setTimeout(() => app.exit(info.title ? 0 : 2), 200);
      }
    } catch (error) {
      log('探针失败：', error?.message || error);
    }
  });

  win.webContents.on('did-fail-load', (_e, code, desc, url) => log('加载失败：', code, desc, url));

  if (shotPath) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const image = await win.webContents.capturePage();
          const target = path.isAbsolute(shotPath) ? shotPath : path.join(ROOT, shotPath);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, image.toPNG());
          log('截图已保存：', target, `(${image.getSize().width}x${image.getSize().height})`);
        } catch (error) {
          log('截图失败：', error?.message || error);
        } finally {
          app.quit();
        }
      }, 2500);
    });
  }

  win.loadFile(path.join(ROOT, 'hello.html')).catch((error) => log('loadFile 失败：', error?.message || error));
}).catch((error) => {
  log('启动失败：', error?.stack || error);
  app.quit();
});

app.on('window-all-closed', () => {
  log('所有窗口已关闭');
  if (process.platform !== 'darwin') app.quit();
});