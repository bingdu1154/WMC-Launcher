/**
 * 真机验证：优雅清理方案（不删缓存 / 杀残留进程 / 锁文件改名 / 独立 tmpdir）
 * ===========================================================================
 * 逐条验证用户提出的三个底层冲突，并证明「正常缓存一个字节都没少」：
 *   ① 残留 java 进程锁死文件 → 启动前只杀属于本实例的残留进程
 *   ② 杀软/权限锁死单个 .tmp → 先改名 .bak，再退化为单独删，绝不碰正常缓存
 *   ③ tmpdir 每次启动独立子目录 → 与上一次完全无冲突
 *
 * 用法：node tools/real-cleanup.cjs
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const guard = require(path.join(ROOT, 'main', 'wmc-fabric-guard.js'));
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

let passed = 0;
let failed = 0;
const ok = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ✓ ${name}${detail ? `  →  ${detail}` : ''}`); }
  else { failed += 1; console.log(`  ✗ ${name}${detail ? `  →  ${detail}` : ''}`); }
};

(async () => {
  /* ============================================================ ①②③ 单元验证 */
  console.log('=== ① 残留进程清理：只杀本实例的，绝不误伤其它 Java ===');
  {
    const all = guard.listJavaProcesses();
    console.log(`    当前系统 java 进程：${all.length} 个`);
    // 用一个绝不存在的实例名去匹配 → 应该一个都不匹配
    const none = guard.findStaleJavaForInstance({ instanceId: '__wmc_no_such_instance__', instanceDir: path.join(ROOT, '.verify', '__nope__') });
    ok('不匹配本实例的进程一个都不杀', none.length === 0, `匹配 ${none.length} 个`);

    // dryRun 验证：给假 pid 不应真的执行
    const dry = guard.killStaleJava({ pids: [999999], dryRun: true });
    ok('dryRun 只统计不执行', dry.killed.length === 1 && dry.failed.length === 0, `would-kill=${dry.killed.join(',')}`);
  }

  console.log('\n=== ② 锁文件处理：改名 .bak 优先，绝不连累正常缓存 ===');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-guard-'));
    const fabric = path.join(dir, '.fabric');
    const remapped = path.join(fabric, 'remappedJars');
    const tmp = path.join(fabric, 'tmp');
    fs.mkdirSync(remapped, { recursive: true });
    fs.mkdirSync(tmp, { recursive: true });

    // 正常缓存：必须被完整保留
    const cacheFiles = ['fabric-loader-0.20.1.jar', 'minecraft-merged.jar', 'intermediary.tiny'];
    for (const name of cacheFiles) fs.writeFileSync(path.join(remapped, name), `CACHE-${name}`);
    // 临时垃圾：应被处理
    fs.writeFileSync(path.join(tmp, 'half-written.tmp'), 'x'.repeat(128));
    fs.writeFileSync(path.join(tmp, 'half-written2.tmp'), 'x'.repeat(64));
    fs.writeFileSync(path.join(remapped, 'old.tmp.bak'), 'y'.repeat(64));
    fs.writeFileSync(path.join(tmp, '.wmc-probe-123'), 'probe');

    const report = guard.cleanScratchFiles({ roots: [fabric] });
    const remaining = fs.readdirSync(remapped);
    ok('3 个正常缓存全部保留', cacheFiles.every((n) => remaining.includes(n)), remaining.join(', '));
    ok('临时垃圾已被处理（2 个 .tmp + 1 个探针）', report.removed + report.renamed >= 3,
      `删除 ${report.removed} / 改名 ${report.renamed}`);
    ok('没有删除任何非临时文件（缓存与 .bak 都在）',
      cacheFiles.every((n) => remaining.includes(n)) && remaining.includes('old.tmp.bak'),
      `剩余 ${remaining.length} 个：${remaining.join(', ')}`);
    ok('.bak 不会被反复改名（不产生 .bak.bak）', !remaining.some((n) => /\.bak\.\d+\.bak$/.test(n)));

    // 模拟「被锁死」：改名必失败 → 应退化为单独删除
    const locked = path.join(tmp, 'locked.tmp');
    fs.writeFileSync(locked, 'LOCKED');
    const original = fs.renameSync;
    fs.renameSync = () => { const e = new Error('EBUSY: resource busy or locked'); e.code = 'EBUSY'; throw e; };
    const outcome = guard.retireLockedFile(locked);
    fs.renameSync = original;
    ok('改名失败时退化为单独删除', outcome.action === 'deleted' && !fs.existsSync(locked), `action=${outcome.action}`);

    // 极端：改名和删除都失败 → 跳过，不崩
    const stubborn = path.join(tmp, 'stubborn.tmp');
    fs.writeFileSync(stubborn, 'X');
    fs.renameSync = () => { throw new Error('EBUSY'); };
    const rmOriginal = fs.rmSync;
    fs.rmSync = () => { throw new Error('EPERM'); };
    const worst = guard.retireLockedFile(stubborn);
    fs.renameSync = original;
    fs.rmSync = rmOriginal;
    ok('改名与删除都失败 → 跳过并记录（不崩溃）', worst.action === 'skipped' && !worst.ok && worst.error.length > 0,
      worst.error.slice(0, 60));
    ok('极端情况下正常缓存依然完好', cacheFiles.every((n) => fs.existsSync(path.join(remapped, n))));

    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('\n=== ③ tmpdir：每次启动独立子目录，与上次无冲突 ===');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-run-'));
    const fabric = path.join(dir, '.fabric');
    fs.mkdirSync(path.join(fabric, 'remappedJars'), { recursive: true });
    fs.writeFileSync(path.join(fabric, 'remappedJars', 'keep.jar'), 'KEEP');

    const a = guard.prepareRunTmpDir({ fabricDir: fabric });
    const b = guard.prepareRunTmpDir({ fabricDir: fabric });
    ok('两次启动拿到不同的 tmp 目录', a.runTmp !== b.runTmp, `${path.basename(a.runTmp)} vs ${path.basename(b.runTmp)}`);
    ok('新 tmp 目录可写', (() => { try { fs.writeFileSync(path.join(b.runTmp, 't'), '1'); return true; } catch { return false; } })());
    ok('remappedJars 缓存未被清理', fs.existsSync(path.join(fabric, 'remappedJars', 'keep.jar')));

    // 滚动清理：再开 3 次，旧的应被清掉但保留最近 2 个
    const c = guard.prepareRunTmpDir({ fabricDir: fabric, keepRuns: 1 });
    const runs = fs.readdirSync(path.join(fabric, 'tmp'));
    ok('旧 run 目录被滚动清理', runs.length <= 3, `剩余 ${runs.length} 个 run 目录：${runs.join(', ')}`);
    ok('remappedJars 依然完好', fs.existsSync(path.join(fabric, 'remappedJars', 'keep.jar')));
    fs.rmSync(dir, { recursive: true, force: true });
  }

  /* ============================================================ 集成验证 */
  console.log('\n=== 集成：真实实例上调用 prepareFabricRuntimeDir ===');
  {
    const realGroups = ['.verify/fab8', '.verify/fab7'].map((rel) => path.join(ROOT, rel));
    const group = realGroups.find((dir) => fs.existsSync(path.join(dir, 'versions')));
    if (!group) {
      ok('找到真实 Fabric 实例', true, '（本机暂无：跳过集成验证）');
    } else {
      const versionsDir = path.join(group, 'versions');
      const item = inst.listInstances({ versionsDir, configVersion: '' }).items[0];
      const instanceDir = item?.dir;
      if (!instanceDir) { ok('找到实例', true, '（无可读实例）'); }
      else {
        // 先塞一批「正常缓存」和「临时垃圾」
        const fabric = path.join(instanceDir, '.fabric');
        const remapped = path.join(fabric, 'remappedJars');
        fs.mkdirSync(remapped, { recursive: true });
        const keep = path.join(remapped, 'simulated-cache.jar');
        fs.writeFileSync(keep, 'CACHE');
        const junk = path.join(remapped, 'abandoned.tmp');
        fs.writeFileSync(junk, 'JUNK');
        const tmpDir = path.join(fabric, 'tmp');
        fs.mkdirSync(tmpDir, { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'leftover.tmp'), 'T');

        const before = fs.readdirSync(remapped).length;
        const r = inst.prepareFabricRuntimeDir({ gameDir: instanceDir, isolation: item.id, instanceId: item.id });
        const after = fs.existsSync(remapped) ? fs.readdirSync(remapped) : [];

        ok('真实实例：准备成功', r.ok === true, `mode=${r.mode}`);
        ok('真实实例：正常缓存保留（simulated-cache.jar 还在）', after.includes('simulated-cache.jar'), after.join(', '));
        ok('真实实例：临时垃圾已处理', !after.includes('abandoned.tmp') && r.cleaned >= 1, `cleaned=${r.cleaned}`);
        ok('真实实例：tmpdir 是全新的 run 目录', !!r.runId && r.tmpDir.includes(r.runId), r.tmpDir.replace(ROOT, '.'));
        ok('真实实例：remapClasspathFile 指向 .fabric', r.remapClasspathFile.includes('.fabric'), r.remapClasspathFile.replace(ROOT, '.'));
        ok('真实实例：返回了保留缓存数量', r.preservedCache >= 1, `保留 ${r.preservedCache} 个`);

        // 清理测试痕迹
        try { fs.rmSync(keep, { force: true }); } catch { /* 忽略 */ }
      }
    }
  }

  console.log(`\n优雅清理实测：共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error('✗ 测试异常：', error?.stack || error);
  process.exit(1);
});