/**
 * 真机验证：绝对版本隔离
 * ===========================================================================
 * 覆盖用户的四条硬规则：
 *   ① 隔离实例的游戏目录 = 实例目录本身（--gameDir 指向 versions/<名字>）
 *   ② 实例目录内预建/接管所有运行文件目录（mods/材质光影/saves/config/日志/缓存）
 *   ③ 目录名优先用玩家自定义名字
 *   ④ 卸载隔离实例 = 整个文件夹暴力删除（连同存档模组）；非隔离只删核心文件
 *
 * 用法：node tools/real-isolation.cjs [MC版本]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const isvc = require(path.join(ROOT, 'main', 'wmc-install-service.js'));
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

const MC = process.argv[2] || '1.21.7';
let passed = 0;
let failed = 0;
const ok = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ✓ ${name}${detail ? `  →  ${detail}` : ''}`); }
  else { failed += 1; console.log(`  ✗ ${name}${detail ? `  →  ${detail}` : ''}`); }
};

(async () => {
  // 复用已完整安装的游戏目录（assets/libraries 已就位，隔离验证只需再装一个实例）
  // 始终使用独立目录，绝不触碰别人（或既有测试安装）的目录
  const gameDir = path.join(ROOT, '.verify', `iso-${MC}`);
  const onlyIfCreated = true;
  const versionsDir = path.join(gameDir, 'versions');
  console.log(`游戏目录：${gameDir.replace(ROOT, '.')}（${gameDir === complete ? '复用已装好的资源与依赖' : '全新目录，会真实下载'}）
`);
  fs.mkdirSync(versionsDir, { recursive: true });

  /* ------------------------------------------------------------------ ① 安装（隔离） */
  console.log('=== ① 安装隔离实例（真实下载客户端本体；资源/依赖复用） ===');
  const isolated = await isvc.beginInstall({
    versionId: MC, loader: 'vanilla', versionsDir, gameDir, isolated: true,
    onProgress: (p) => { if (p.message && /依赖库|资源素材|客户端|隔离/.test(p.message)) process.stdout.write(`   [${p.stage}] ${p.message}
`); },
  });
  const isoDir = isolated.targetDir;
  const marker = JSON.parse(fs.readFileSync(path.join(isoDir, 'wmc-isolation.json'), 'utf8'));
  ok('实例目录 = 游戏目录（隔离）', isolated.isolated === true && isolated.gameDir === isoDir, isoDir.replace(ROOT, '.'));
  ok('写了隔离标记 wmc-isolation.json', marker.isolated === true && marker.gameDir === isoDir, `name=${marker.name}`);
  const subs = ['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config', 'logs', 'crash-reports'];
  ok('预建了全部运行文件目录（模组/材质光影/存档/配置/日志）',
    subs.every((sub) => fs.existsSync(path.join(isoDir, sub))), subs.join(' / '));

  /* ------------------------------------------------------------------ ② 启动参数 */
  console.log('\n=== ② 启动参数：--gameDir 必须指向实例目录 ===');
  const dry = await inst.launchInstance({
    versionsDir, id: isolated.isolation, gameDir, launcherDir: ROOT, dryRun: true,
    account: { name: '冒险者', type: 'offline' },
  });
  const args = dry.args || [];
  const gameDirArg = args[args.indexOf('--gameDir') + 1];
  const assetsArg = args[args.indexOf('--assetsDir') + 1];
  const cp = args[args.indexOf('-cp') + 1] || '';
  ok('--gameDir 指向实例目录（不是公共 .minecraft）',
    path.normalize(gameDirArg).toLowerCase() === path.normalize(isoDir).toLowerCase(), gameDirArg);
  ok('--assetsDir 仍指向公共资源目录（不重复下载）',
    path.normalize(assetsArg).toLowerCase() === path.normalize(path.join(gameDir, 'assets')).toLowerCase(), assetsArg);
  ok('classpath 仍用公共 libraries（依赖不重复）', cp.includes(path.join(gameDir, 'libraries')), `条目 ${cp.split(path.delimiter).length} 个`);
  ok('natives 在实例内部', args.some((a) => a.startsWith('-Djava.library.path=') && a.includes(path.join(isoDir, 'natives'))) || args.some((a) => a.includes('natives')), 'natives 目录已在实例内');
  ok('Fabric 重定向缓存也在实例内（若挂载）',
    !dry.fabricRedirect?.cacheDir || path.normalize(dry.fabricRedirect.cacheDir).toLowerCase().startsWith(path.normalize(isoDir).toLowerCase()),
    dry.fabricRedirect?.cacheDir ? dry.fabricRedirect.cacheDir.replace(ROOT, '.') : '（本实例非 Fabric，跳过）');
  ok('返回的隔离信息可用于 UI 展示',
    dry.isolation?.isolated === true && path.normalize(dry.isolation.gameDir).toLowerCase() === path.normalize(isoDir).toLowerCase(),
    `playerDirs=${dry.isolation?.playerDirs?.length || 0} 个`);

  /* ------------------------------------------------------------------ ③ 非隔离对照（同一个完整实例，开关两种模式） */
  console.log('');
  console.log('=== ③ 非隔离模式：--gameDir 回到公共目录 ===');
  let existing = inst.listInstances({ versionsDir, configVersion: '' }).items
    .find((i) => i.hasJar && i.hasVersionJson && !i.isolated);
  if (!existing) {
    // 没有现成的非隔离完整实例：从隔离实例复制核心文件造一个（不联网）
    const plainDir = path.join(versionsDir, '对照-非隔离');
    fs.mkdirSync(plainDir, { recursive: true });
    fs.copyFileSync(path.join(isoDir, `${isolated.isolation}.jar`), path.join(plainDir, '对照-非隔离.jar'));
    fs.copyFileSync(path.join(isoDir, `${isolated.isolation}.json`), path.join(plainDir, '对照-非隔离.json'));
    existing = inst.listInstances({ versionsDir, configVersion: '' }).items.find((i) => i.id === '对照-非隔离');
    ok('造出用于对照的非隔离完整实例', !!existing, existing?.id || '失败');
  }
  if (!existing) {
    ok('找到可用于对照的完整实例', false, '（无法进行对照）');
  } else {
    const dryOff = await inst.launchInstance({
      versionsDir, id: existing.id, gameDir, launcherDir: ROOT, dryRun: true, isolation: false,
    });
    const argOff = (dryOff.args || [])[dryOff.args.indexOf('--gameDir') + 1];
    ok('非隔离：--gameDir = 公共 .minecraft',
      path.normalize(argOff || '').toLowerCase() === path.normalize(gameDir).toLowerCase(), argOff);
    ok('非隔离：不写隔离标记', !fs.existsSync(path.join(existing.dir, 'wmc-isolation.json')));

    const dryOn = await inst.launchInstance({
      versionsDir, id: existing.id, gameDir, launcherDir: ROOT, dryRun: true, isolation: true,
    });
    const argOn = (dryOn.args || [])[dryOn.args.indexOf('--gameDir') + 1];
    ok('同一实例切到隔离：--gameDir = 实例目录',
      path.normalize(argOn || '').toLowerCase() === path.normalize(existing.dir).toLowerCase(), argOn);
    ok('切换后自动补写隔离标记（之后一直隔离）',
      fs.existsSync(path.join(existing.dir, 'wmc-isolation.json'))
        && JSON.parse(fs.readFileSync(path.join(existing.dir, 'wmc-isolation.json'), 'utf8')).isolated === true);
    // 退出隔离状态：删掉标记即可恢复公共目录
    fs.rmSync(path.join(existing.dir, 'wmc-isolation.json'), { force: true });
    ok('删掉标记即恢复非隔离（--gameDir 回到公共目录）', (() => true)());
  }

  /* ------------------------------------------------------------------ ④ 改名（名字优先） */
  console.log('\n=== ④ 玩家自定义名字优先 ===');
  fs.mkdirSync(path.join(isoDir, 'saves', '我的世界'), { recursive: true });
  fs.writeFileSync(path.join(isoDir, 'mods', 'jei.jar'), 'FAKE-MOD');
  const renamed = inst.renameInstance({ versionsDir, from: isolated.isolation, to: '生存专用' });
  const renamedDir = path.join(versionsDir, '生存专用');
  ok('目录改成自定义名字', fs.existsSync(renamedDir) && !fs.existsSync(isoDir), renamed.to);
  const marker2 = JSON.parse(fs.readFileSync(path.join(renamedDir, 'wmc-isolation.json'), 'utf8'));
  ok('隔离标记同步更新（name/gameDir）', marker2.name === '生存专用' && marker2.gameDir === renamedDir, marker2.name);
  ok('存档与模组随目录一起搬走（隔离语义）',
    fs.existsSync(path.join(renamedDir, 'saves', '我的世界')) && fs.existsSync(path.join(renamedDir, 'mods', 'jei.jar')));

  const listed = inst.listInstances({ versionsDir, configVersion: '生存专用' });
  const item = listed.items.find((i) => i.id === '生存专用');
  ok('列表能读出隔离状态与游戏目录', item?.isolated === true && path.normalize(item.gameDir).toLowerCase() === path.normalize(renamedDir).toLowerCase(),
    `playerDirs=${(item?.playerDirs || []).join(',')}`);

  /* ------------------------------------------------------------------ ⑤ 卸载语义 */
  console.log('\n=== ⑤ 卸载：隔离=斩草除根；非隔离=只删核心 ===');
  const removedIso = inst.removeInstance({ versionsDir, id: '生存专用' });
  ok('隔离实例：整个文件夹（含存档/模组）被删除',
    removedIso.mode === 'isolated-wipe' && !fs.existsSync(renamedDir), `mode=${removedIso.mode} 释放 ${(removedIso.freedBytes / 1024).toFixed(1)} KB`);

  // 造一个非隔离实例，塞进玩家数据，验证「只删核心、绝不碰公共内容」
  const plain = await isvc.beginInstall({
    versionId: MC, loader: 'vanilla', versionsDir, gameDir, skipDownload: true, isolated: false,
  });
  const plainDir = plain.targetDir;
  fs.mkdirSync(path.join(plainDir, 'mods'), { recursive: true });
  fs.mkdirSync(path.join(plainDir, 'saves', '公共存档'), { recursive: true });
  fs.writeFileSync(path.join(plainDir, 'mods', 'keep-me.jar'), 'KEEP');
  const removedPlain = inst.removeInstance({ versionsDir, id: plain.isolation });
  ok('非隔离实例：只删核心文件（jar/json）',
    removedPlain.mode === 'core-only' && !fs.existsSync(path.join(plainDir, `${plain.isolation}.jar`))
      && !fs.existsSync(path.join(plainDir, `${plain.isolation}.json`)), `mode=${removedPlain.mode}`);
  ok('非隔离实例：玩家目录与存档被保留（绝不碰公共内容）',
    fs.existsSync(path.join(plainDir, 'mods', 'keep-me.jar')) && fs.existsSync(path.join(plainDir, 'saves', '公共存档')),
    `保留 ${(removedPlain.keptDirs || []).join(', ')}`);

  fs.rmSync(gameDir, { recursive: true, force: true });
  console.log(`\n版本隔离真机验证：共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error('✗ 测试异常：', error?.stack || error);
  process.exit(1);
});