'use strict';
/**
 * 实例构造后的冒烟验证（不启动 UI，只验证 launchInstance 能正确执行这三个实例）
 * 目的：在写 CDP harness 前，确认语义正确（crash 崩、quick 正常退出、longrun 长跑）
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

const GAME = path.join(ROOT, '.verify', 'ui-a', 'game');
const VERSIONS = path.join(GAME, 'versions');
const NL = String.fromCharCode(10);

const H = (t) => { console.log(''); console.log('═'.repeat(72)); console.log(' ' + t); console.log('═'.repeat(72)); };

(async () => {
  /* ── 先确认 listInstances 能列出这三个 ── */
  H('① listInstances 是否能列出三个测试实例');
  const list = inst.listInstances({ versionsDir: VERSIONS, configVersion: '' });
  console.log(`  total: ${list.total}`);
  for (const item of list.items) {
    console.log(`  - ${item.id}`);
    console.log(`      hasVersionJson: ${item.hasVersionJson}  hasJar: ${item.hasJar}  complete: ${item.complete}`);
    console.log(`      isolated: ${item.isolated}  libraries: ${item.libraries}  mainClass? (JSON 内)`);
  }

  /* ── crash 实例 ── */
  H('② crash 实例：必须 exit 1 + Caused by 链');
  {
    const t0 = Date.now();
    const r = await inst.launchInstance({
      versionsDir: VERSIONS,
      id: '1.21.1-crash',
      gameDir: GAME,
      launcherDir: ROOT,
      account: { name: '冒险者', type: 'offline' },
    });
    console.log(`  耗时     : ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    console.log(`  started  : ${r.started}`);
    console.log(`  code     : ${r.code || '-'}`);
    console.log(`  exitCode : ${r.exitCode}`);
    console.log(`  livedMs  : ${r.livedMs}`);
    console.log(`  reason   : ${String(r.reason || '').slice(0, 150)}`);
    console.log('');
    console.log('  ── javaStack ──');
    for (const l of (r.javaStack || '(空)').split(NL).slice(0, 12)) {
      console.log('  | ' + l.slice(0, 150));
    }
    console.log('');
    console.log('  ── logTail（前 8 行）──');
    for (const l of (r.logTail || '(空)').split(NL).slice(0, 8)) {
      console.log('  | ' + l.slice(0, 150));
    }
    console.log('');
    const pass = r.started === false
      && /Caused by:/.test(r.javaStack || '')
      && /IllegalStateException/.test(r.javaStack || '');
    console.log(`  判定: ${pass ? '✓ 符合预期（崩溃 + Caused by 链）' : '✗ 不符合预期'}`);
  }

  /* ── quick 实例 ── */
  H('③ quick 实例：5 秒内 exit 0，不应报错');
  {
    const r = await inst.launchInstance({
      versionsDir: VERSIONS,
      id: '1.21.1-quick',
      gameDir: GAME,
      launcherDir: ROOT,
      account: { name: '冒险者', type: 'offline' },
    });
    console.log(`  started  : ${r.started}`);
    console.log(`  code     : ${r.code || '-'}`);
    console.log(`  exitCode : ${r.exitCode}`);
    console.log(`  livedMs  : ${r.livedMs}`);
    const pass = r.code === '' || r.code === undefined || r.code === null || r.started === true;
    console.log(`  判定: ${pass ? '✓ 未报 EARLY_EXIT（quick 正常退出）' : '✗ 误报：' + r.code}`);
  }

  /* ── longrun 实例 ── */
  H('④ longrun 实例：应 started=true，PID 存活');
  {
    const r = await inst.launchInstance({
      versionsDir: VERSIONS,
      id: '1.21.1-longrun',
      gameDir: GAME,
      launcherDir: ROOT,
      account: { name: '冒险者', type: 'offline' },
    });
    console.log(`  started  : ${r.started}`);
    console.log(`  pid      : ${r.pid || '-'}`);
    console.log(`  livedMs  : ${r.livedMs}`);
    if (r.pid) {
      try {
        process.kill(r.pid, 0);
        console.log('  PID 存活 : ✓');
      } catch {
        console.log('  PID 存活 : ✗ 已退出');
      }
      try { process.kill(r.pid, 'SIGKILL'); console.log('  (已清理测试进程)'); } catch { /* 忽略 */ }
    }
    const pass = r.started === true && Boolean(r.pid);
    console.log(`  判定: ${pass ? '✓ 符合预期（长跑存活）' : '✗ 不符合预期'}`);
  }
})().catch((e) => console.error('ERR', e?.stack || e));
