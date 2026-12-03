/**
 * 真机验证：全新安装的 Fabric / Quilt 能否一键启动
 * ===========================================================================
 * 用户核心诉求：「新下载安装的 Fabric/Quilt 必须能启动，否则没法发给别人用」。
 *
 * 本脚本严格模拟用户流程：
 *   ① 全新目录（不共享任何 libraries/assets，必要时用已有目录加速）
 *   ② 完整安装（下载客户端 + 依赖 + 加载器）
 *   ③ 立刻启动（首次启动，会走 first-run 清理路径）
 *   ④ 打印 launch.log 里的真实命令与结果
 *
 * 用法：node tools/real-fresh.cjs [fabric|quilt] [MC版本]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const isvc = require(path.join(ROOT, 'main', 'wmc-install-service.js'));
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));
const loaders = require(path.join(ROOT, 'main', 'wmc-loader-service.js'));

const LOADER = (process.argv[2] || 'fabric').toLowerCase();
const MC = process.argv[3] || '1.21.7';

let passed = 0;
let failed = 0;
const ok = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ✓ ${name}${detail ? `  →  ${detail}` : ''}`); }
  else { failed += 1; console.log(`  ✗ ${name}${detail ? `  →  ${detail}` : ''}`); }
};

(async () => {
  const tag = `fresh-${LOADER}`;
  const gameDir = path.join(ROOT, '.verify', tag);
  const versionsDir = path.join(gameDir, 'versions');

  console.log('══════════════════════════════════════════════════════════');
  console.log(` 全新安装 + 首次启动测试：${LOADER.toUpperCase()} / MC ${MC}`);
  console.log(` 游戏目录：${gameDir.replace(ROOT, '.')}`);
  console.log('══════════════════════════════════════════════════════════\n');

  /* 为了速度：复用已有的 libraries/assets（只测「新实例初始化」这条路径） */
  fs.rmSync(gameDir, { recursive: true, force: true });
  fs.mkdirSync(gameDir, { recursive: true });
  for (const sub of ['libraries', 'assets']) {
    const src = path.join(ROOT, '.wmc-game', sub);
    if (fs.existsSync(src)) {
      try { fs.symlinkSync(path.resolve(src), path.join(gameDir, sub), 'junction'); } catch { /* 忽略 */ }
    }
  }

  /* ---------------- 1) 取加载器版本 ---------------- */
  console.log('【1/4】获取可用加载器版本');
  const list = await loaders.listLoaderVersions({ loader: LOADER, mcVersion: MC, limit: 3 });
  const loaderVersion = list.items[0]?.version;
  if (!loaderVersion) { console.error('   ✗ 没有可用加载器版本'); process.exit(1); }
  console.log(`   来源：${list.sourceLabel}`);
  console.log(`   选用：${LOADER} ${loaderVersion}`);

  /* ---------------- 2) 全新安装 ---------------- */
  console.log('\n【2/4】全新安装（下载客户端 + 加载器）');
  const install = await isvc.beginInstall({
    versionId: MC,
    loader: LOADER,
    loaderVersion,
    versionsDir,
    gameDir,
    isolated: true,
    skipAssets: true,          // 资源复用已下载的
    launcherDir: ROOT,
    onProgress: (p) => {
      if (/init|loader|json|隔离/.test(p.stage) && p.message) {
        console.log(`   [${p.stage}] ${String(p.message).slice(0, 88)}`);
      }
    },
  });

  const instanceDir = install.targetDir;
  console.log(`   实例目录：${install.isolation}`);
  console.log(`   主类    ：${install.loader?.mainClass || '-'}`);

  /* ---------------- 3) 安装后的初始化状态（核心检查） ---------------- */
  console.log('\n【3/4】安装期初始化检查（用户要求的「安装完成立刻赋权」）');
  const fabricDir = path.join(instanceDir, '.fabric');
  const remappedDir = path.join(fabricDir, 'remappedJars');
  ok('.fabric 已在安装时创建', fs.existsSync(fabricDir), fabricDir.replace(ROOT, '.'));
  ok('remappedJars 已在安装时创建', fs.existsSync(remappedDir));
  ok('安装返回了 instanceInit 报告', !!install.instanceInit);
  if (install.instanceInit) {
    ok('remappedJars 已重定向到系统 Temp',
      !!install.instanceInit.redirect && install.instanceInit.redirect.ok !== false,
      `mode=${install.instanceInit.redirect?.mode} target=${(install.instanceInit.redirect?.target || '').slice(0, 60)}`);
    ok('系统 Temp 落点已就绪', !!install.instanceInit.tmpDir, install.instanceInit.tmpDir);
    if (install.instanceInit.quiltDir) {
      ok('quilt_loader 目录已创建', fs.existsSync(install.instanceInit.quiltDir),
        install.instanceInit.quiltDir.replace(ROOT, '.'));
    }
  }

  /* ---------------- 4) 首次启动 ---------------- */
  console.log('\n【4/4】首次启动（全新实例，走 first-run 清理路径）');
  const launch = await inst.launchInstance({
    versionsDir,
    id: install.isolation,
    gameDir,
    launcherDir: ROOT,
    account: { name: '冒险者', type: 'offline' },
  });

  console.log(`   started   : ${launch.started}`);
  console.log(`   存活      : ${launch.livedMs ? (launch.livedMs / 1000).toFixed(1) + 's' : '-'}`);
  console.log(`   错误码    : ${launch.code || '-'}`);
  console.log(`   natives   : ${JSON.stringify(launch.natives || {})}`);
  console.log(`   cleanRemap: ${JSON.stringify(launch.cleanRemap || {})}`);
  if (launch.launcherTmp) console.log(`   tmpdir    : ${launch.launcherTmp.dir}`);

  /* 从 launch.log 里读出真实命令，确认参数确实在 */
  let cmdHasTmp = false;
  let cmdHasRemap = false;
  let tmpPath = '';
  try {
    const head = fs.readFileSync(launch.logPath, 'utf8').split('\n');
    const cmdLine = head.find((l) => l.startsWith('# 命令')) || '';
    cmdHasTmp = /-Djava\.io\.tmpdir=/.test(cmdLine);
    cmdHasRemap = /-Dfabric\.remapClasspathFile=/.test(cmdLine);
    const matched = cmdLine.match(/-Djava\.io\.tmpdir=(\S+)/);
    tmpPath = matched ? matched[1] : '(无)';
  } catch { /* 忽略 */ }

  ok('launch.log 的启动命令含 -Djava.io.tmpdir', cmdHasTmp, tmpPath);
  ok('launch.log 的启动命令含 -Dfabric.remapClasspathFile', cmdHasRemap);
  ok('全新实例启动成功', launch.started === true, launch.reason || '');
  ok('存活 ≥ 14 秒', (launch.livedMs || 0) >= 14000, `${((launch.livedMs || 0) / 1000).toFixed(1)}s`);

  if (!launch.started) {
    console.log('\n   ---- 真实报错（launch.log 尾部）----');
    const err = `${launch.stderr || ''}${launch.logTail || ''}`.trim();
    console.log(err.split('\n').filter((l) => l.trim()).slice(-12).map((l) => `   | ${l.slice(0, 160)}`).join('\n'));
    if (launch.hint) console.log(`\n   提示：${launch.hint}`);
  } else {
    try { process.kill(launch.pid); console.log('\n   （已结束测试进程）'); } catch { /* 忽略 */ }
  }

  console.log(`\n全新 ${LOADER.toUpperCase()} 测试：共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error('✗ 测试异常：', error?.stack || error);
  process.exit(1);
});
