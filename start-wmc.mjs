#!/usr/bin/env node
/**
 * WMC 一键启动器（排查 + 兜底用，纯 Node，不需要任何依赖）
 * ===========================================================================
 * 它把「能让 Electron 在 Windows 上稳定出窗口」的坑一次性堵掉：
 *
 *   1) **清掉会改变 Electron 行为的继承变量**
 *      ELECTRON_RUN_AS_NODE（被父进程带进来时，Electron 会退化成纯 Node，
 *      于是 main.js 压根不执行、没有任何输出、窗口当然不会出现）
 *      另外清掉 ELECTRON_NO_ATTACH_CONSOLE / ELECTRON_ENABLE_STACK_DUMPING 等。
 *
 *   2) **强制使用项目内的配置目录**（--user-data-dir=<项目>/.wmc-profile）
 *      默认配置目录（%APPDATA%\wmc-launcher）一旦损坏或被占用，
 *      Electron 会在 crashpad 阶段秒退：exit 127、零输出。
 *
 *   3) **必带 --no-sandbox**（本机实测：沙箱初始化失败 = 零输出 + 无窗口 + exit 3）
 *
 *   4) **日志强制落盘**（Windows 上 Electron 是 GUI 子系统进程，
 *      stdout 不挂控制台；不给文件就永远看不到任何报错）
 *
 *   5) **子进程退出时有明确结论**：成功打印「窗口已启动」，
 *      失败打印退出码 + 日志尾部 + 逐条排查建议。绝不静默。
 *
 * 用法：
 *   node start-wmc.mjs                 启动正式界面
 *   node start-wmc.mjs --minimal       启动最小验证窗口（排查代码问题）
 *   node start-wmc.mjs --verify        隐藏窗口跑链路自检，打印 VERIFY_RESULT
 *   node start-wmc.mjs --shot=a.png    启动 → 截图 → 退出
 *   node start-wmc.mjs --dev           打开开发者工具
 *   node start-wmc.mjs --sandbox       保留沙箱（默认关闭）
 *   node start-wmc.mjs --print-only    只打印将要执行的命令，不启动
 */
import { spawn } from 'node:child_process';
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const valueOf = (prefix) => {
  const hit = argv.find((a) => a === prefix || a.startsWith(`${prefix}=`));
  if (!hit) return '';
  return hit.includes('=') ? hit.split('=').slice(1).join('=') : '';
};

const minimal = has('--minimal');
const sandbox = has('--sandbox');
const printOnly = has('--print-only');

/* ------------------------------------------------------------------ 1) 找 Electron */

function findElectron() {
  if (process.env.WMC_ELECTRON && existsSync(process.env.WMC_ELECTRON)) return process.env.WMC_ELECTRON;

  const pkgDir = join(ROOT, 'node_modules', 'electron');
  const candidates = [];
  // 官方包结构：path.txt 里是 exe 相对路径
  try {
    const rel = readFileSync(join(pkgDir, 'path.txt'), 'utf8').trim();
    if (rel) candidates.push(join(pkgDir, 'dist', rel));
  } catch { /* 没有 path.txt 就走下面的默认名 */ }
  candidates.push(join(pkgDir, 'dist', 'electron.exe'));
  candidates.push(join(pkgDir, 'dist', 'electron'));
  candidates.push(join(pkgDir, 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron'));

  return candidates.find((p) => existsSync(p)) || '';
}

const electronBin = findElectron();
if (!electronBin) {
  console.error('✗ 找不到 Electron 可执行文件。');
  console.error('  期望位置：node_modules/electron/dist/electron.exe');
  console.error('  修复：npm install   或   set WMC_ELECTRON=D:\\path\\to\\electron.exe');
  process.exit(2);
}

/* ------------------------------------------------------------------ 2) 环境与参数 */

const profileDir = join(ROOT, '.wmc-profile');
const logDir = join(ROOT, '.verify');
mkdirSync(profileDir, { recursive: true });
mkdirSync(logDir, { recursive: true });
const logFile = join(logDir, minimal ? 'launch-min.log' : 'launch.log');

// 清掉会改变 Electron 行为的继承变量（尤其是 ELECTRON_RUN_AS_NODE）
const env = { ...process.env };
const cleared = [];
for (const key of [
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_ENABLE_STACK_DUMPING',
  'ELECTRON_FORCE_IS_PACKAGED',
  'ELECTRON_DEFAULT_ERROR_MODE',
  'NODE_OPTIONS',
]) {
  if (env[key] !== undefined) {
    cleared.push(`${key}=${env[key]}`);
    delete env[key];
  }
}
if (!env.WMC_GAMEDIR) env.WMC_GAMEDIR = join(ROOT, '.wmc-game');

// 入口：最小模式用 main-min.js，否则用项目根（读 package.json 的 main）
const entry = minimal ? join(ROOT, 'main-min.js') : ROOT;

const flags = [
  `--user-data-dir=${profileDir}`,
  '--disable-crash-reporter',        // crashpad 连接失败会直接秒退，关掉更稳
  '--enable-logging',                // 让 Chromium 也往日志里写
  '--log-file=' + logFile,
  // 主进程自己的日志（main.js 的 --logfile）也收到同一个文件，便于排查
  '--logfile=' + logFile,
];
if (!sandbox) flags.unshift('--no-sandbox');
if (has('--dev')) flags.push('--dev');
if (has('--verify')) flags.push('--verify');
const shot = valueOf('--shot');
if (shot) flags.push(`--shot=${isAbsolute(shot) ? shot : join(ROOT, shot)}`);

/* 可选：--remote-debugging-port=<端口> 供自动化验收用 CDP 连接渲染进程。
   只在显式传入时启用（默认关闭，不影响正常使用）。 */
const debugPort = valueOf('--remote-debugging-port');
if (debugPort) {
  const already = flags.some((f) => f.startsWith('--remote-debugging-port='));
  if (!already) flags.push(`--remote-debugging-port=${debugPort}`);
}

for (const extra of argv.filter((a) => a.startsWith('--logfile=') && a.includes('='))) {
  // 用户显式指定时覆盖默认（去掉我们前面加的那个）
  const index = flags.findIndex((f) => f.startsWith('--logfile='));
  if (index >= 0) flags.splice(index, 1);
  flags.push(extra);
}

/* ------------------------------------------------------------------ 3) 启动 */

console.log('WMC 启动器');
console.log('  Electron :', electronBin);
console.log('  入口     :', minimal ? 'main-min.js（最小验证窗口）' : 'main.js（正式界面）');
console.log('  配置目录 :', profileDir);
console.log('  日志     :', logFile);
console.log('  沙箱     :', sandbox ? '保留（--sandbox）' : '已关闭（--no-sandbox）');
if (cleared.length) console.log('  已清除环境变量 :', cleared.join('，'));
else console.log('  已清除环境变量 : （无，环境干净）');
console.log('');

if (printOnly) {
  console.log('将要执行：');
  console.log(`  "${electronBin}" "${entry}" ${flags.join(' ')}`);
  process.exit(0);
}

// 清空本次日志，避免混着上次的记录
try {
  closeSync(openSync(logFile, 'w'));
} catch { /* 忽略 */ }

const fd = openSync(logFile, 'a');
/* detached: true —— 关键！
   Windows 上父进程退出时会把同作业对象的子进程一并带走；不 detach 的话，
   我们「确认启动成功 → 退出」的动作会顺手把刚起来的窗口杀掉
   （表现就是：命令行返回了、窗口一闪或干脆没出现）。 */
const child = spawn(electronBin, [entry, ...flags], {
  cwd: ROOT,
  env,
  detached: true,
  stdio: ['ignore', fd, fd],
  windowsHide: false,
});

let settled = false;
const timer = setTimeout(() => {
  if (settled) return;
  settled = true;
  console.log('✓ 已启动（进程还在运行 = 窗口应该已经出来了）');
  console.log('  如果屏幕上没看到窗口，请把这条日志发我：' + logFile);
  if (has('--verify') || shot) console.log('  （--verify / --shot 模式会在完成后自动退出）');
  child.unref();
  /* 注意：这里不能用 process.exit() —— 它会把管道里尚未 flush 的 stdout 丢掉
     （npm start 这类管道调用时表现为「完全没有输出」）。设 exitCode 让它自然退出即可。 */
  process.exitCode = 0;
}, 4000);

child.on('exit', (code, signal) => {
  if (settled) return;
  settled = true;
  clearTimeout(timer);

  const size = (() => { try { return statSync(logFile).size; } catch { return 0; } })();
  const tail = size ? readFileSync(logFile, 'utf8').trim().split('\n').slice(-14).join('\n') : '(日志为空)';

  const expectsExit = has('--verify') || !!shot;
  const head = (code === 0 && expectsExit) ? '✓ 运行完成' : '✗ 进程提前退出';
  console.log(`${head}：code=${code} signal=${signal || '-'} · 日志 ${size} 字节`);
  console.log('---- 日志尾部 ----');
  console.log(tail);
  console.log('------------------');

  if (code === 0 && expectsExit) {
    console.log('✓ 自检 / 截图流程已正常结束（退出码 0）。');
  } else if (code === 0) {
    console.log('提示：退出码 0 且没有窗口，通常是「单实例锁被占」或「窗口被其它进程关闭」。');
    console.log('      先执行：taskkill /F /IM electron.exe  （注意别误杀其它 Electron 应用）');
  } else if (size === 0) {
    console.log('提示：日志是空的 → 进程在 Chromium 初始化阶段就死了，属于环境问题，按顺序试：');
    console.log('      1) 直接跑最小验证窗口：node start-wmc.mjs --minimal');
    console.log('      2) 临时关闭杀毒软件的「实时防护」再试');
    console.log('      3) 删除配置目录后重试：' + profileDir);
    console.log('      4) 换一份完整 Electron：rm -rf node_modules/electron/dist && node node_modules/electron/install.js');
  } else {
    console.log('提示：日志里有信息，按上面最后几行的报错处理即可。');
  }
  // 同样不用 process.exit()：先设 exitCode，让 stdout 自然 flush 完
  process.exitCode = typeof code === 'number' ? code : 1;
});

child.on('error', (error) => {
  if (settled) return;
  settled = true;
  clearTimeout(timer);
  console.error('✗ 无法启动 Electron：', error.message);
  process.exit(1);
});