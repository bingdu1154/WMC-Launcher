'use strict';
/**
 * 第 3 步：启动 WMC（隔离 userData + CDP 端口），打印完整 target 列表
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const UI_A = path.join(ROOT, '.verify', 'ui-a');
const USERDATA = path.join(UI_A, 'userdata-probe');
const GAME = path.join(UI_A, 'game');
const SHOTS = path.join(UI_A, 'shots');
const PORT = 9222;
const NL = String.fromCharCode(10);

fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(USERDATA, { recursive: true, force: true });
fs.mkdirSync(USERDATA, { recursive: true });

const H = (t) => { console.log(''); console.log('═'.repeat(72)); console.log(' ' + t); console.log('═'.repeat(72)); };

(async () => {
  H('启动 WMC（隔离 userData + CDP）');
  console.log(`  WMC_GAMEDIR : ${GAME.replace(ROOT, '.')}`);
  console.log(`  userData    : ${USERDATA.replace(ROOT, '.')}`);
  console.log(`  CDP port    : ${PORT}`);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.WMC_GAMEDIR = GAME;

  const child = spawn('node', ['start-wmc.mjs',
    '--no-sandbox',
    `--remote-debugging-port=${PORT}`,
    '--print-only',
  ], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  /* start-wmc.mjs --print-only 只打印不启动，改用不带 print-only 的模式 */
  child.kill();
  await new Promise((r) => setTimeout(r, 300));

  /* 真实启动：直接调用 electron 二进制（start-wmc 会 detach 导致 Node 侧拿不到进程） */
  const electronBin = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const logFile = path.join(UI_A, 'probe-launch.log');

  const wmc = spawn(electronBin, [
    '.',
    '--no-sandbox',
    `--user-data-dir=${USERDATA}`,
    '--disable-crash-reporter',
    '--enable-logging',
    `--log-file=${logFile}`,
    `--remote-debugging-port=${PORT}`,
  ], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });

  wmc.stdout.on('data', (c) => { fs.appendFileSync(logFile, c); });
  wmc.stderr.on('data', (c) => { fs.appendFileSync(logFile, c); });

  console.log(`  electron PID: ${wmc.pid}`);

  /* 等 CDP 端口就绪 */
  H('等待 CDP 端口就绪');
  let targets = null;
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`);
      targets = await res.json();
      if (Array.isArray(targets) && targets.length) { console.log(`  第 ${i + 1} 次尝试：✓ 拿到 ${targets.length} 个 target`); break; }
    } catch { /* 端口还没起来 */ }
  }

  H('完整 target 列表（原始 JSON）');
  if (!targets || !targets.length) {
    console.log('  ✗ 拿不到 target 列表');
  } else {
    console.log(JSON.stringify(targets, null, 2));

    H('逐条摘要');
    for (const t of targets) {
      console.log(`  type: ${t.type}`);
      console.log(`    url  : ${t.url}`);
      console.log(`    title: ${t.title}`);
      console.log(`    ws   : ${t.webSocketDebuggerUrl || '(无)'}`);
      console.log('');
    }

    /* 过滤规则验证 */
    H('过滤规则 /app\\.html|index\\.html/i');
    const picked = targets.filter((t) => t.type === 'page' && /app\.html|index\.html/i.test(t.url));
    console.log(`  匹配数: ${picked.length}`);
    for (const p of picked) console.log(`    ${p.url}`);
    if (picked.some((p) => /index\.html/i.test(p.url))) {
      const warn = path.join(SHOTS, 'target-warning.txt');
      fs.writeFileSync(warn, `[WARN] index.html 被加载，app.html 可能缺失或加载失败。${NL}URL: ${picked.find((p) => /index\.html/i.test(p.url)).url}${NL}`, 'utf8');
      console.log(`  ⚠ 检测到 index.html，已写入 ${warn.replace(ROOT, '.')}`);
    }
  }

  H('清理');
  try { wmc.kill(); console.log('  已 kill electron'); } catch { /* 忽略 */ }
  await new Promise((r) => setTimeout(r, 1500));
  console.log(`  userData 目录保留: ${USERDATA.replace(ROOT, '.')}`);
  console.log(`  启动日志: ${logFile.replace(ROOT, '.')}`);
})().catch((e) => console.error('ERR', e?.stack || e));
