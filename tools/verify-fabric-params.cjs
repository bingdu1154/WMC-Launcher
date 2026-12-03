/**
 * 验证真实 Fabric 隔离实例：JSON 生效 + JVM 参数 + 物理 .fabric
 * 用法：node tools/verify-fabric-params.cjs [实例目录]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

const GAME_DIR = path.resolve(ROOT, process.argv[2] || '.verify/fabtest');
const VERSIONS = path.join(GAME_DIR, 'versions');

(async () => {
  const list = inst.listInstances({ versionsDir: VERSIONS, configVersion: '' });
  console.log(`实例目录：${GAME_DIR.replace(ROOT, '.')}`);
  console.log(`实例数：${list.total} · 幽灵：${list.ghostCount}\n`);
  if (!list.items.length) { console.error('✗ 没有实例'); process.exit(1); }

  const item = list.items[0];
  console.log('=== 实例信息 ===');
  console.log('  id        :', item.id);
  console.log('  loader    :', item.loader, item.loaderVersion);
  console.log('  isolated  :', item.isolated);
  console.log('  complete  :', item.complete, '| 缺:', JSON.stringify(item.missingParts));
  console.log('  玩家目录  :', (item.playerDirs || []).join(', '));

  const jsonPath = path.join(item.dir, `${item.id}.json`);
  const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  console.log('\n=== 版本 JSON ===');
  console.log('  mainClass :', json.mainClass);
  console.log('  libraries :', (json.libraries || []).length, '个');
  console.log('  含 fabricmc:', /net\.fabricmc/i.test(JSON.stringify(json.libraries || [])));
  console.log('  wmcLoader :', JSON.stringify(json.wmcLoader || null));

  console.log('\n=== 启动参数（dry-run） ===');
  const dry = await inst.launchInstance({
    versionsDir: VERSIONS, id: item.id, gameDir: GAME_DIR, launcherDir: ROOT, dryRun: true,
    account: { name: '冒险者', type: 'offline' },
  });
  const args = dry.args || [];
  const tmp = args.find((a) => a.startsWith('-Djava.io.tmpdir='));
  const remap = args.find((a) => a.startsWith('-Dfabric.remapClasspathFile='));
  const gd = args[args.indexOf('--gameDir') + 1];
  const expectFabric = path.join(item.dir, '.fabric');

  const checks = [
    ['-Djava.io.tmpdir 存在', !!tmp],
    ['tmpdir 指向实例内 .fabric/tmp', !!tmp && path.normalize(tmp.split('=')[1]).toLowerCase().startsWith(path.normalize(expectFabric).toLowerCase())],
    ['-Dfabric.remapClasspathFile 存在', !!remap],
    ['remap 指向实例内 .fabric', !!remap && path.normalize(remap.split('=')[1]).toLowerCase().startsWith(path.normalize(expectFabric).toLowerCase())],
    ['--gameDir 指向实例目录', path.normalize(gd || '').toLowerCase() === path.normalize(item.dir).toLowerCase()],
    ['.fabric 是物理真目录', (() => { try { const s = fs.lstatSync(expectFabric); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } })()],
    ['.fabric/tmp 与 remappedJars 都已创建', fs.existsSync(path.join(expectFabric, 'tmp')) && fs.existsSync(path.join(expectFabric, 'remappedJars'))],
  ];
  let failed = 0;
  for (const [name, pass] of checks) {
    console.log(`  ${pass ? '✓' : '✗'} ${name}`);
    if (!pass) failed += 1;
  }
  console.log('\n  tmpdir :', tmp || '(缺失)');
  console.log('  remap  :', remap || '(缺失)');
  console.log('  gameDir:', gd);
  console.log('  .fabric 内容:', (() => { try { return fs.readdirSync(expectFabric).join(', '); } catch { return '(不存在)'; } })());

  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error('✗ 异常：', error?.stack || error);
  process.exit(1);
});