/**
 * 真机验证：authlib-injector 下载与挂载 + 启动参数清洁性（无 quickPlay / 无 demo）
 * 用法：node tools/real-authlib.cjs [MC版本] [加载器]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));
const authlib = require(path.join(ROOT, 'main', 'wmc-authlib.js'));

const MC = process.argv[2] || '1.21.7';
const LOADER = process.argv[3] || 'fabric';

(async () => {
  /* 找到已安装的实例（优先带加载器的） */
  const gameDir = path.join(ROOT, '.verify', `real-${MC}`);
  const versionsDir = path.join(gameDir, 'versions');
  const listed = inst.listInstances({ versionsDir, configVersion: '' });
  const target = listed.items.find((i) => LOADER === 'vanilla' ? !i.loader : String(i.loader).includes(LOADER))
    || listed.items[0];
  if (!target) { console.error('✗ 没有找到已安装实例，请先跑 tools/real-install.cjs / real-fabric.cjs'); process.exit(1); }
  console.log(`实例: ${target.id}（${target.loader || 'vanilla'}）\n`);

  console.log('=== 1) authlib-injector 下载（官方 artifact + sha256 校验） ===');
  const started = Date.now();
  const info = await authlib.ensureAuthlib({
    launcherDir: ROOT,
    force: process.argv.includes('--force'),
    onProgress: (p) => { if (p.message) console.log(`   [${p.stage}] ${p.message}`); },
  });
  console.log('  来源  :', info.source, '| 版本', info.version, '| build', info.build);
  console.log('  路径  :', info.jarPath);
  console.log('  体积  :', (fs.statSync(info.jarPath).size / 1024).toFixed(0), 'KB | sha256 前缀', String(info.sha256).slice(0, 16));
  console.log('  已跳过:', info.skipped, '| 耗时', ((Date.now() - started) / 1000).toFixed(1) + 's');

  console.log('\n=== 2) 启动参数（dry-run，不真启动） ===');
  const dry = await inst.launchInstance({
    versionsDir, id: target.id, gameDir, launcherDir: ROOT, dryRun: true,
    account: { name: '冒险者', type: 'offline' },
    authServer: 'http://localhost',
  });
  const args = dry.args || [];
  const bad = args.filter((a) => /^--quickPlay/.test(a) || a === '--demo' || /\$\{[\w_]+\}/.test(a));
  const agent = args.find((a) => a.startsWith('-javaagent:'));
  const token = args[args.indexOf('--accessToken') + 1];
  const uuid = args[args.indexOf('--uuid') + 1];
  const userType = args[args.indexOf('--userType') + 1];

  console.log('  ✗ 违规参数（quickPlay/demo/未解析占位符）:', bad.length ? bad.join(' ') : '无 ✓');
  console.log('  ✓ -javaagent:', agent ? agent.slice(0, 96) + '…' : '（缺失）');
  console.log('  ✓ --accessToken:', token ? `${String(token).slice(0, 12)}…（长度 ${String(token).length}）` : '（缺失）');
  console.log('  ✓ --uuid      :', uuid || '（缺失）');
  console.log('  ✓ --userType  :', userType || '（缺失）');
  console.log('  ✓ 主类        :', dry.mainClass, '| 依赖库', dry.libraries, '个');
  console.log('  ✓ authlib 状态:', dry.authlib?.ok ? `ok（${dry.authlib.version}）` : `未挂载（${dry.authlib?.reason || '-'}）`);

  console.log('\n=== 3) 真实启动（拉进程） ===');
  const launch = await inst.launchInstance({
    versionsDir, id: target.id, gameDir, launcherDir: ROOT,
    account: { name: '冒险者', type: 'offline' }, authServer: 'http://localhost',
  });
  if (launch.started) {
    console.log(`  ✓ 进程已拉起 pid=${launch.pid} · java=${launch.java} · 依赖库 ${launch.libraries} 个`);
    console.log(`  ✓ 会话: ${launch.session?.name} · uuid=${launch.session?.uuid} · userType=${launch.session?.userType}`);
    console.log('  （我这边没有图形环境，Minecraft 拉起后会自行退出）');
    try { process.kill(launch.pid); } catch { /* 忽略 */ }
  } else {
    console.log('  ✗', launch.code || '', launch.reason);
    if (launch.command) console.log('     命令:', launch.command.slice(0, 140), '…');
  }

  console.log('\n=== 4) 结论 ===');
  const ok = !bad.length && !!agent && !!token && token !== '0' && !!uuid && userType === 'msa';
  console.log(ok ? '  ✓ 参数清洁 + authlib 已挂载（应能看到完整主菜单，含多人游戏）' : '  ✗ 还有问题，见上');
  process.exit(ok ? 0 : 1);
})().catch((error) => {
  console.error('✗ 失败：', error?.message || error);
  if (error?.failures) console.error('  ', error.failures.join('\n   '));
  process.exit(1);
});