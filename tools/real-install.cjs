/**
 * 真机全量安装 1.21.7（vanilla，走 BMCLAPI 镜像优先）——验证 JSON 落盘 + 依赖库 + 资源
 * 用法：node tools/real-install.cjs [版本号] [maxAssets]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const isvc = require(path.join(ROOT, 'main', 'wmc-install-service.js'));
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

const VERSION = process.argv[2] || '1.21.7';
const MAX_ASSETS = Number(process.argv[3]) || 0;

(async () => {
  const gameDir = path.join(ROOT, '.verify', `real-${VERSION}`);
  const versionsDir = path.join(gameDir, 'versions');
  const started = Date.now();
  let lastMessage = '';

  console.log(`开始安装 ${VERSION}（maxAssets=${MAX_ASSETS || '全量'}，镜像优先）…`);
  const result = await isvc.beginInstall({
    versionId: VERSION,
    loader: 'vanilla',
    versionsDir,
    gameDir,
    preferMirror: true,
    maxAssets: MAX_ASSETS,
    onProgress: (payload) => {
      if (payload.message && payload.message !== lastMessage) {
        lastMessage = payload.message;
        console.log(`   [${payload.stage}] ${payload.message}`);
      }
    },
  });

  const dir = result.targetDir;
  console.log('\n---------------- 安装结果 ----------------');
  console.log('隔离目录   :', result.isolation);
  console.log('版本 JSON  :', fs.existsSync(path.join(dir, `${result.isolation}.json`)) ? `✓ ${result.isolation}.json` : '✗ 缺失');
  console.log('客户端本体 :', result.clientJar ? `✓ ${(result.clientJar.sizeBytes / 1048576).toFixed(1)} MB sha1=${result.clientJar.verified}` : '✗');
  console.log('依赖库     :', result.libraries ? `下载 ${result.libraries.downloaded} / 已存在 ${result.libraries.skipped} / 失败 ${result.libraries.failures.length}` : '-');
  console.log('资源       :', result.assets ? `索引 ${result.assets.index} · 共 ${result.assets.total} · 下载 ${result.assets.downloaded} / 已存在 ${result.assets.skipped} / 失败 ${result.assets.failures.length}` : '-');
  console.log('实例文件   :', fs.readdirSync(dir).join(', '));
  console.log('耗时       :', ((Date.now() - started) / 1000).toFixed(1) + 's');

  const listed = inst.listInstances({ versionsDir, configVersion: result.isolation });
  const item = listed.items[0];
  console.log('实例判定   :', item ? `complete=${item.complete} · hasVersionJson=${item.hasVersionJson} · hasJar=${item.hasJar} · 依赖 ${item.libraries} 个` : '未扫到');

  // 尝试真实启动（Java 需求由版本 JSON 决定；缺文件会如实返回 missing）
  console.log('\n---------------- 尝试启动 ----------------');
  const launch = await inst.launchInstance({
    versionsDir, id: result.isolation, gameDir, launcherDir: ROOT,
  });
  console.log('启动结果   :', launch.started ? `✓ started pid=${launch.pid} · java=${launch.java} · 依赖库 ${launch.libraries} 个` : `✗ ${launch.reason}`);
  if (launch.missing?.length) console.log('缺少       :', launch.missing.join('；'));
  if (launch.remapCleanup) console.log('remap 清理 :', `removed=${launch.remapCleanup.removed} errors=${launch.remapCleanup.errors.length}`);

  // 启动起来的进程不要留着（测试用），3 秒后结束
  if (launch.started && launch.pid) {
    setTimeout(() => {
      try { process.kill(launch.pid); console.log('（已结束测试进程）'); } catch { /* 忽略 */ }
      process.exit(0);
    }, 3000);
  }
})().catch((error) => {
  console.error('✗ 安装失败：', error?.message || error);
  if (error?.failures) console.error('  明细：\n   ', error.failures.join('\n    '));
  process.exit(1);
});