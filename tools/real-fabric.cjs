/**
 * 真机 Fabric 安装 + 启动测试（1.21.7 + Fabric，复用已装好的原版文件）
 * 用法：node tools/real-fabric.cjs [MC版本]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const isvc = require(path.join(ROOT, 'main', 'wmc-install-service.js'));
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));
const loaders = require(path.join(ROOT, 'main', 'wmc-loader-service.js'));
const http = require(path.join(ROOT, 'main', 'wmc-http.js'));

const MC = process.argv[2] || '1.21.7';

(async () => {
  const gameDir = path.join(ROOT, '.verify', `real-${MC}`);
  const versionsDir = path.join(gameDir, 'versions');

  console.log('=== 0) 取该版本的 Fabric 版本列表（BMCLAPI 优先） ===');
  const list = await loaders.listLoaderVersions({ loader: 'fabric', mcVersion: MC, limit: 3 });
  console.log('   来源:', list.sourceLabel, '| 可用:', list.items.map((i) => i.version).join(', ') || '(无)');
  const loaderVersion = list.items[0]?.version;
  if (!loaderVersion) { console.log('   ✗ 没有可用的 Fabric 版本'); process.exit(1); }

  console.log(`\n=== 1) 安装 ${MC} + Fabric ${loaderVersion}（镜像优先） ===`);
  const started = Date.now();
  let last = '';
  const result = await isvc.beginInstall({
    versionId: MC,
    loader: 'fabric',
    loaderVersion,
    versionsDir,
    gameDir,
    preferMirror: true,
    onProgress: (p) => { if (p.message && p.message !== last) { last = p.message; console.log(`   [${p.stage}] ${p.message}`); } },
  });

  console.log('\n---------------- 安装结果 ----------------');
  console.log('隔离目录  :', result.isolation);
  console.log('版本 JSON :', fs.existsSync(path.join(result.targetDir, `${result.isolation}.json`)) ? '✓' : '✗');
  console.log('客户端    :', result.clientJar ? `✓ ${(result.clientJar.sizeBytes / 1048576).toFixed(1)} MB` : '已跳过');
  console.log('依赖库    :', result.libraries ? `下载 ${result.libraries.downloaded} / 已存在 ${result.libraries.skipped} / 失败 ${result.libraries.failures.length}` : '-');
  console.log('资源      :', result.assets ? `下载 ${result.assets.downloaded} / 已存在 ${result.assets.skipped} / 失败 ${result.assets.failures.length}` : '-');
  console.log('加载器    :', result.loader.id, result.loader.version, '| ok=' + result.loader.ok, '| 来源', result.loader.source);
  console.log('主类      :', result.loader.mainClass);
  console.log('耗时      :', ((Date.now() - started) / 1000).toFixed(1) + 's');

  console.log('\n=== 2) 启动前检查：Fabric remap 重定向 ===');
  const dry = await inst.launchInstance({
    versionsDir, id: result.isolation, gameDir, launcherDir: ROOT, dryRun: true,
  });
  const args = dry.args || [];
  const hasTmp = args.some((a) => a.startsWith('-Djava.io.tmpdir='));
  const hasRemap = args.some((a) => a.startsWith('-Dfabric.remapClasspathFile='));
  console.log('  junction 模式   :', dry.fabricRedirect?.mode, '| ok=' + dry.fabricRedirect?.ok, '| 搬迁', dry.fabricRedirect?.movedEntries, '项');
  console.log('  .fabric 是联接 :', (() => { try { return fs.lstatSync(path.join(gameDir, '.fabric')).isSymbolicLink(); } catch { return false; } })());
  console.log('  缓存目录        :', dry.fabricRedirect?.cacheDir);
  console.log('  -Djava.io.tmpdir:', hasTmp ? '✓ ' + args.find((a) => a.startsWith('-Djava.io.tmpdir=')).slice(0, 70) : '✗ 缺失');
  console.log('  -Dfabric.remap..:', hasRemap ? '✓' : '✗ 缺失');
  console.log('  主类            :', dry.mainClass, '| 依赖库', dry.libraries, '个');

  console.log('\n=== 3) 真实启动（拉进程） ===');
  const launch = await inst.launchInstance({ versionsDir, id: result.isolation, gameDir, launcherDir: ROOT });
  if (launch.started) {
    console.log('  ✓ 进程已拉起 pid=' + launch.pid, '| java=' + launch.java, '| 依赖库', launch.libraries, '个');
    console.log('  （我这边没有图形环境，Minecraft 会自行退出；进程确实被拉起 = 链路通）');
    try { process.kill(launch.pid); } catch { /* 忽略 */ }
  } else {
    console.log('  ✗ ' + (launch.code || '') + ' ' + launch.reason);
    if (launch.command) console.log('     命令: ' + launch.command.slice(0, 120) + '…');
  }

  console.log('\n=== 4) HTTP 内核状态（熔断 / 并发 / UA） ===');
  console.log('  UA:', http.headersFor('https://example.invalid')['user-agent']);
  console.log('  同域并发上限:', http.getDefaultHostLimit());
  console.log('  源统计:', JSON.stringify(http.sourceStats()));
})().catch((error) => {
  console.error('✗ 失败：', error?.message || error);
  if (error?.failures) console.error('  ', error.failures.join('\n   '));
  process.exit(1);
});