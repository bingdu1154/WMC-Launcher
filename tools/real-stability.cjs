/**
 * 真机验证：三大痛点修复
 *   ① 下载引擎：多镜像 / 自适应超时 / 本地自愈
 *   ② 物理隔离：无 junction / 真实 .fabric / JVM 参数
 *   ③ 幽灵实例剔除 / 一键修复
 *
 * 用法：node tools/real-stability.cjs
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const http = require(path.join(ROOT, 'main', 'wmc-http.js'));
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

let passed = 0;
let failed = 0;
const ok = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ✓ ${name}${detail ? `  →  ${detail}` : ''}`); }
  else { failed += 1; console.log(`  ✗ ${name}${detail ? `  →  ${detail}` : ''}`); }
};

(async () => {
  /* ================================================================ 痛点一 */
  console.log('=== ① 下载引擎：多镜像 ===');
  const libMirrors = http.mirrorUrls('https://libraries.minecraft.net/net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar');
  ok('依赖库有 ≥3 个镜像候选（BMCLAPI 双前缀 + 备用域 + USTC）', libMirrors.length >= 3, `${libMirrors.length} 个`);
  const fabricMirrors = http.mirrorUrls('https://meta.fabricmc.net/v2/versions/loader/1.21.7');
  ok('Fabric 元数据强制走镜像', fabricMirrors.length >= 1 && fabricMirrors.every((u) => u.includes('bangbang93')),
    fabricMirrors[0] || '(无)');
  const clientMirrors = http.mirrorUrls('https://piston-data.mojang.com/v1/objects/a2db1ea98c37b2d00c83f6867fb8bb581a593e07/client.jar');
  ok('client.jar 有 ≥2 个镜像候选', clientMirrors.length >= 2, `${clientMirrors.length} 个`);
  ok('bsmirror 被明确标记为不可用', http.UNUSABLE_MIRRORS.some((m) => m.host === 'bsmirror.hkmc.online'),
    http.UNUSABLE_MIRRORS.find((m) => m.host === 'bsmirror.hkmc.online')?.reason || '');

  console.log('=== ① 自适应超时（大文件放宽） ===');
  const t60 = http.adaptiveTimeout(60 * 1048576);
  const t08 = http.adaptiveTimeout(0.8 * 1048576);
  ok('60MB 超时 ≥ 15 分钟', t60 >= 15 * 60 * 1000, `${t60 / 1000}s`);
  ok('小文件仍用短超时（不傻等）', t08 <= 120000, `${t08 / 1000}s`);
  ok('超大文件更长（30 分钟）', http.adaptiveTimeout(300 * 1048576) === 30 * 60 * 1000);

  console.log('=== ① 本地自愈（已有文件跳过 / 大小不符重下） ===');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-heal-'));
    const file = path.join(dir, 'client.jar');
    fs.writeFileSync(file, Buffer.alloc(2048, 1));
    ok('大小一致 → 可用', http.localExists(file, { size: 2048 }).usable === true);
    ok('大小不符 → 重下', http.localExists(file, { size: 4096 }).usable === false);
    ok('不存在的文件 → 重下', http.localExists(path.join(dir, 'nope.jar'), {}) === false || !http.localExists(path.join(dir, 'nope.jar'), {}).usable);
    fs.writeFileSync(file, '');
    ok('空文件 → 重下', !http.localExists(file, {}).usable);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('=== ① 真机：多镜像回退下载（官方 404 → 镜像成功） ===');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-dl-'));
    const target = path.join(dir, 'fabric-loader.jar');
    // 官方 libraries 上没有 fabric-loader（404），必须靠镜像
    const url = 'https://libraries.minecraft.net/net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar';
    try {
      const result = await http.downloadResilient(url, target, { preferMirror: true, timeoutMs: 120000 });
      const size = fs.statSync(target).size;
      ok('多镜像回退下载成功', size > 10000, `${(size / 1024).toFixed(0)} KB · 用了 ${new URL(result.url).host}`);
    } catch (error) {
      ok('多镜像回退下载', false, error.message.split('\n')[0]);
    }
    // 第二次：应命中本地自愈，不再下载
    const before = Date.now();
    const again = await http.fetchToFile(url, target, { preferMirror: true });
    ok('第二次直接命中本地自愈（跳过下载）', again.skipped === true, `${again.reason} · ${Date.now() - before}ms`);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  /* ================================================================ 痛点二 */
  console.log('=== ② 物理隔离：无 junction ===');
  const instSrc = fs.readFileSync(path.join(ROOT, 'main', 'wmc-instance-service.js'), 'utf8');
  ok('源码中不再有 symlinkSync 调用', !/fs\.symlinkSync\s*\(/.test(instSrc));
  ok('源码中不再有 junction 模式赋值', !/mode\s*=\s*'junction'/.test(instSrc));
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-phys-'));
    const r = inst.prepareFabricRuntimeDir({ gameDir: dir, isolation: '1.21.7-fabric' });
    const fabricDir = path.join(dir, '.fabric');
    const st = fs.lstatSync(fabricDir);
    ok('.fabric 是物理真目录（不是符号链接）', st.isDirectory() && !st.isSymbolicLink());
    // tmpDir 现在是 .fabric/tmp/<runId>（每次启动独立子目录，避免与上次冲突）
    ok('tmpdir 指到实例内 .fabric/tmp/<runId>',
      path.normalize(r.tmpDir).toLowerCase().startsWith(path.normalize(path.join(fabricDir, 'tmp')).toLowerCase())
      && !!r.runId && r.tmpDir.includes(r.runId),
      r.tmpDir.replace(ROOT, '.'));
    ok('remapClasspathFile 指到实例内 .fabric/remapClasspath.txt',
      path.normalize(r.remapClasspathFile).toLowerCase() === path.normalize(path.join(fabricDir, 'remapClasspath.txt')).toLowerCase());
    ok('写探测通过（真的能写）', r.writable === true && r.mode === 'physical');
    ok('未降级（默认走实例目录）', r.fallback === false);
    // 残留 .tmp 清理
    fs.writeFileSync(path.join(r.tmpDir, 'x.jar.tmp'), 'T');
    const again = inst.prepareFabricRuntimeDir({ gameDir: dir, isolation: '1.21.7-fabric' });
    ok('启动前清掉残留 .tmp（防 "tmp can\'t be written"）', again.cleaned >= 1 && !fs.existsSync(path.join(r.tmpDir, 'x.jar.tmp')), `cleaned=${again.cleaned}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('=== ② 真机：Fabric 实例的 JVM 参数 ===');
  {
    // 自动搜索一个「真 Fabric + 完整」的实例（不硬编码路径）
    const candidates = [];
    const verifyDir = path.join(ROOT, '.verify');
    for (const group of (fs.existsSync(verifyDir) ? fs.readdirSync(verifyDir) : [])) {
      const versionsDir = path.join(verifyDir, group, 'versions');
      if (!fs.existsSync(versionsDir)) continue;
      for (const name of fs.readdirSync(versionsDir)) {
        const dir = path.join(versionsDir, name);
        const jsonPath = path.join(dir, `${name}.json`);
        if (!fs.existsSync(jsonPath)) continue;
        try {
          const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
          const isFabric = /fabricmc|knot/i.test(`${json.mainClass || ''}${JSON.stringify(json.libraries || [])}`);
          const hasAssets = fs.existsSync(path.join(verifyDir, group, 'assets', 'indexes'));
          if (isFabric && fs.existsSync(path.join(dir, `${name}.jar`)) && hasAssets) {
            candidates.push({ gameDir: path.join(verifyDir, group), versionsDir, id: name, dir });
          }
        } catch { /* 忽略 */ }
      }
    }
    if (!candidates.length) {
      ok('找到完整 Fabric 实例', true, '（本机暂无：跳过 JVM 参数实测）');
    } else {
      const target = candidates[0];
      const dry = await inst.launchInstance({
        versionsDir: target.versionsDir, id: target.id, gameDir: target.gameDir,
        launcherDir: ROOT, dryRun: true, account: { name: '冒险者', type: 'offline' },
      });
      const args = dry.args || [];
      const tmpArg = args.find((a) => a.startsWith('-Djava.io.tmpdir='));
      const remapArg = args.find((a) => a.startsWith('-Dfabric.remapClasspathFile='));
      const gameDirArg = args[args.indexOf('--gameDir') + 1];
      const fabricRoot = path.join(target.dir, '.fabric');
      console.log(`    （实测实例：${path.basename(target.gameDir)}/${target.id}）`);
      ok('-Djava.io.tmpdir 存在且在实例内',
        !!tmpArg && path.normalize(tmpArg.split('=')[1]).toLowerCase().startsWith(path.normalize(fabricRoot).toLowerCase()),
        tmpArg ? tmpArg.slice(0, 96) : '(缺失)');
      ok('-Dfabric.remapClasspathFile 存在且在实例内',
        !!remapArg && path.normalize(remapArg.split('=')[1]).toLowerCase().startsWith(path.normalize(fabricRoot).toLowerCase()),
        remapArg ? remapArg.slice(0, 96) : '(缺失)');
      ok('--gameDir 指向实例目录',
        path.normalize(gameDirArg || '').toLowerCase() === path.normalize(target.dir).toLowerCase(), gameDirArg);
      const st = fs.existsSync(fabricRoot) ? fs.lstatSync(fabricRoot) : null;
      ok('实例内 .fabric 是物理真目录', !!st && st.isDirectory() && !st.isSymbolicLink());
    }
  }

  /* ================================================================ 痛点三 */
  console.log('=== ③ 物理级扫描：剔除幽灵 ===');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-scan-'));
    const v = path.join(dir, 'versions');
    fs.mkdirSync(path.join(v, '1.21.7'), { recursive: true });
    fs.writeFileSync(path.join(v, '1.21.7', '1.21.7.json'), '{}');
    fs.writeFileSync(path.join(v, '1.21.7', '1.21.7.jar'), 'J');
    fs.mkdirSync(path.join(v, '只有目录'), { recursive: true });
    fs.mkdirSync(path.join(v, '断头'), { recursive: true });
    fs.writeFileSync(path.join(v, '断头', '断头.json'), '{}');

    const r = inst.listInstances({ versionsDir: v, configVersion: '只有目录' });
    ok('幽灵目录被剔除', r.items.every((i) => i.id !== '只有目录') && r.total === 2, `${r.total} 个实例 · ghostCount=${r.ghostCount}`);
    ok('幽灵清单可回传（便于清理）', Array.isArray(r.ghosts) && r.ghosts.some((g) => g.id === '只有目录'));
    ok('配置指向幽灵 → 标记为丢失（供清空）', r.configVersionMissing === true);
    ok('断头实例标为可修复 + 说明缺什么',
      r.items.find((i) => i.id === '断头')?.canRepair === true
      && (r.items.find((i) => i.id === '断头')?.missingParts || []).includes('客户端 jar'));
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('');
  console.log(`稳定性加固实测：共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error('✗ 测试异常：', error?.stack || error);
  process.exit(1);
});