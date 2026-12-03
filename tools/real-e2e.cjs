/**
 * 真机全流程验证（最接近用户环境）：全新目录 → 完整下载 → Fabric 启动
 * ===========================================================================
 * 目标（用户要求）：看到 started: true 且存活 ≥ 15 秒的真实证据。
 *
 * 用法：node tools/real-e2e.cjs [MC版本] [加载器] [加载器版本]
 *   node tools/real-e2e.cjs 1.21.7 fabric 0.20.1
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const isvc = require(path.join(ROOT, 'main', 'wmc-install-service.js'));
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

const MC = process.argv[2] || '1.21.7';
const LOADER = process.argv[3] || 'fabric';
const LOADER_VERSION = process.argv[4] || '';

(async () => {
  const gameDir = path.join(ROOT, '.wmc-game-e2e');
  const versionsDir = path.join(gameDir, 'versions');

  console.log('══════════════════════════════════════════════════════════');
  console.log(` 真机全流程：${MC} + ${LOADER} ${LOADER_VERSION || '(最新)'}`);
  console.log(` 游戏目录：${gameDir.replace(ROOT, '.')}`);
  console.log('══════════════════════════════════════════════════════════\n');

  /* ---------------- 1) 安装（完整下载，不跳过任何步骤） ---------------- */
  console.log('【1/3】安装（完整下载客户端 + 依赖库 + 资源 + 加载器）');
  const t0 = Date.now();
  let lastStage = '';
  const result = await isvc.beginInstall({
    versionId: MC,
    loader: LOADER,
    loaderVersion: LOADER_VERSION,
    versionsDir,
    gameDir,
    isolated: true,
    onProgress: (p) => {
      if (p.stage !== lastStage || /完成|失败|中断/.test(p.message || '')) {
        lastStage = p.stage;
        if (p.message) console.log(`   [${p.stage}] ${String(p.message).slice(0, 90)}`);
      }
    },
  });

  const jsonPath = path.join(result.targetDir, `${result.isolation}.json`);
  const versionJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  console.log(`   耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  console.log(`   主类        : ${versionJson.mainClass}`);
  console.log(`   依赖库      : ${(versionJson.libraries || []).length} 个`);
  console.log(`   客户端 jar  : ${result.clientJar ? (result.clientJar.sizeBytes / 1048576).toFixed(1) + ' MB' : '无'}`);
  console.log(`   资源        : ${result.assets ? `${result.assets.downloaded + result.assets.skipped}/${result.assets.total}` : '-'}`);
  console.log(`   加载器      : ${result.loader?.id} ${result.loader?.version} ok=${result.loader?.ok}`);

  /* ---------------- 2) 启动（真实 spawn，等 15 秒判定） ---------------- */
  console.log('\n【2/3】启动（真实 spawn，观察 15 秒）');
  const launch = await inst.launchInstance({
    versionsDir,
    id: result.isolation,
    gameDir,
    launcherDir: ROOT,
    account: { name: '冒险者', type: 'offline' },
  });

  console.log(`   started     : ${launch.started}`);
  console.log(`   存活        : ${launch.livedMs ? (launch.livedMs / 1000).toFixed(1) + ' 秒' : '-'}`);
  console.log(`   pid         : ${launch.pid || '-'}`);
  console.log(`   依赖库      : ${launch.libraries || '-'}`);
  console.log(`   natives     : ${JSON.stringify(launch.natives || {})}`);
  console.log(`   日志        : ${launch.logPath || '-'}`);
  if (launch.code) console.log(`   错误码      : ${launch.code}`);
  if (launch.reason) console.log(`   原因        : ${launch.reason}`);

  /* ---------------- 3) 判定 ---------------- */
  console.log('\n【3/3】结果');
  let exitCode = 1;
  if (launch.started && (launch.livedMs || 0) >= 14000) {
    console.log(`   ✅ 成功：started=true，存活 ${(launch.livedMs / 1000).toFixed(1)} 秒（≥15s 判定线）`);
    exitCode = 0;
    try { process.kill(launch.pid); console.log('   （已结束测试进程）'); } catch { /* 忽略 */ }
  } else if (launch.started) {
    console.log(`   ⚠️  启动了但存活 ${(launch.livedMs / 1000).toFixed(1)}s，未达 15s`);
  } else {
    console.log('   ❌ 未启动成功，下面是 Java 真实报错：');
    const err = `${launch.stderr || ''}${launch.logTail || ''}`.trim();
    const lines = err.split('\n').filter((l) => l.trim());
    console.log(lines.slice(-14).map((l) => `   | ${l.slice(0, 160)}`).join('\n'));
    if (launch.hint) console.log(`\n   提示：${launch.hint}`);
  }

  /* ---------------- 附：环境体检结果 ---------------- */
  console.log('\n【附】启动前防御状态');
  const fabricDir = path.join(result.targetDir, '.fabric');
  const tmpLeft = (() => {
    try { return fs.readdirSync(path.join(fabricDir, 'tmp')).length; } catch { return 0; }
  })();
  console.log(`   .fabric 存在     : ${fs.existsSync(fabricDir)}`);
  console.log(`   remappedJars 保留: ${(() => { try { return fs.readdirSync(path.join(fabricDir, 'remappedJars')).length; } catch { return 0; } })()} 项`);
  console.log(`   tmp 子目录       : ${tmpLeft} 个`);
  console.log(`   natives DLL      : ${(() => { try { return fs.readdirSync(path.join(result.targetDir, 'natives')).filter((f) => /\.dll$/i.test(f)).length; } catch { return 0; } })()} 个`);
  if (launch.fabricRedirect) {
    console.log(`   java.io.tmpdir   : ${launch.fabricRedirect.systemTmpDir || launch.fabricRedirect.tmpDir}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  process.exit(exitCode);
})().catch((error) => {
  console.error('\n✗ 异常：', error?.stack || error);
  process.exit(1);
});
