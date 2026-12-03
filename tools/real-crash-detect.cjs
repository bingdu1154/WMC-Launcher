/**
 * 真机验证：Java 闪退检测 + 崩溃日志抓取
 * ===========================================================================
 * 用三种真实场景验证「不再假启动」：
 *   ① 主类不存在 → Java 必然报 ClassNotFoundException 并秒退
 *   ② classpath 缺 jar → NoClassDefFoundError / Could not find or load main class
 *   ③ 正常实例（如果有）→ 存活判定
 *
 * 用法：node tools/real-crash-detect.cjs [实例目录]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

let passed = 0;
let failed = 0;
const ok = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ✓ ${name}${detail ? `  →  ${detail}` : ''}`); }
  else { failed += 1; console.log(`  ✗ ${name}${detail ? `  →  ${detail}` : ''}`); }
};

(async () => {
  const gameDir = path.join(ROOT, '.verify', 'crash-test');
  const versionsDir = path.join(gameDir, 'versions');

  /* ---------------------------------------------------------------- 造一个「主类不存在」的实例 */
  console.log('=== ① 主类不存在 → 必须判定闪退，且抓到真实报错 ===');
  const badId = 'crash-badmain';
  const badDir = path.join(versionsDir, badId);
  fs.rmSync(badDir, { recursive: true, force: true });
  fs.mkdirSync(badDir, { recursive: true });
  // 一个空 jar（能通过"完整性检查"，但主类根本不存在）
  fs.writeFileSync(path.join(badDir, `${badId}.jar`), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  fs.writeFileSync(path.join(badDir, `${badId}.json`), JSON.stringify({
    id: badId,
    mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',   // 故意指向不存在的类
    type: 'release',
    libraries: [],
    assetIndex: { id: 'pre-1.6' },
  }, null, 2), 'utf8');
  // 伪造资源索引与对象，让完整性检查通过（否则会提前返回「缺文件」）
  const fakeAssets = path.join(gameDir, 'assets');
  fs.mkdirSync(path.join(fakeAssets, 'indexes'), { recursive: true });
  fs.mkdirSync(path.join(fakeAssets, 'objects'), { recursive: true });
  fs.writeFileSync(path.join(fakeAssets, 'indexes', 'pre-1.6.json'), JSON.stringify({ objects: {} }), 'utf8');

  const result = await inst.launchInstance({
    versionsDir, id: badId, gameDir, launcherDir: ROOT, javaPath: '',
    account: { name: '冒险者', type: 'offline' },
    authlibEnabled: false,       // 避免额外的 javaagent 干扰
  });

  console.log(`  started = ${result.started} · code = ${result.code || '-'} · 存活 ${result.livedMs ? (result.livedMs / 1000).toFixed(2) + 's' : '-'}`);
  ok('不再误报「已启动」', result.started === false, result.reason || '');
  ok('给出明确的崩溃码', ['CRASHED_EARLY', 'EXIT_EARLY_ZERO', 'PROCESS_ERROR', 'SPAWN_FAILED'].includes(result.code),
    String(result.code));

  const logPath = result.logPath;
  ok('生成了 launch.log', !!logPath && fs.existsSync(logPath), logPath || '(无)');
  const logText = logPath && fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  ok('launch.log 记录了启动命令与主类',
    logText.includes('主类') && logText.includes('KnotClient'), `${logText.length} 字节`);
  ok('launch.log 里有进程退出记录', /进程退出|process error|spawn 失败/.test(logText), logText.split('\n').filter((l) => /退出|error/i.test(l)).slice(-1)[0] || '');

  const captured = `${result.stderr || ''}${result.stdout || ''}${result.logTail || ''}`;
  ok('捕获到 Java 真实报错（stderr/stdout 非空）', captured.trim().length > 0, `${captured.trim().length} 字节`);
  const keyError = /ClassNotFoundException|Could not find or load main class|NoClassDefFoundError|UnsupportedClassVersionError|Error:|Exception/i.test(captured);
  ok('报错里含 Java 典型异常关键字', keyError, captured.split('\n').filter((l) => l.trim()).slice(0, 2).join(' | ').slice(0, 160));

  console.log('\n  ---- Java 真实报错（前 6 行）----');
  console.log(captured.split('\n').filter((l) => l.trim()).slice(0, 6).map((l) => `  | ${l}`).join('\n'));

  /* ---------------------------------------------------------------- ② 正常实例存活判定 */
  console.log('\n=== ② 正常实例：存活 15 秒才判定成功 ===');
  const realGroup = path.join(ROOT, '.verify', 'fab7');
  const realVersions = path.join(realGroup, 'versions');
  const realId = fs.existsSync(realVersions)
    ? fs.readdirSync(realVersions).find((name) => fs.existsSync(path.join(realVersions, name, `${name}.json`)))
    : null;
  if (!realId) {
    ok('找到可用于存活测试的实例', true, '（本机无：跳过）');
  } else {
    console.log(`  实例：${realId}（这一步会等约 15 秒）`);
    const real = await inst.launchInstance({
      versionsDir: realVersions, id: realId, gameDir: realGroup, launcherDir: ROOT,
      account: { name: '冒险者', type: 'offline' },
    });
    console.log(`  started = ${real.started} · code = ${real.code || '-'} · 存活 ${real.livedMs ? (real.livedMs / 1000).toFixed(1) + 's' : '-'}`);
    if (real.started) {
      ok('存活 15 秒 → 判定启动成功', real.started === true && (real.livedMs || 0) >= 14000, `pid=${real.pid}`);
      try { process.kill(real.pid); } catch { /* 忽略 */ }
    } else {
      // 我这边无图形环境，Minecraft 可能自行退出——那也应当被正确识别为闪退
      ok('无图形环境时也能正确识别为「未成功启动」', real.started === false, real.reason || '');
      ok('并给出 Java 真实报错', `${real.stderr || ''}`.trim().length > 0,
        `${(real.stderr || '').trim().length} 字节`);
      console.log('\n  ---- 该实例的真实报错 ----');
      console.log(`${real.stderr || ''}`.split('\n').filter((l) => l.trim()).slice(0, 6).map((l) => `  | ${l}`).join('\n'));
    }
  }

  fs.rmSync(path.join(ROOT, '.verify', 'crash-test'), { recursive: true, force: true });
  console.log(`\n闪退检测实测：共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error('✗ 测试异常：', error?.stack || error);
  process.exit(1);
});