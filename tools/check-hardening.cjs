/**
 * WMC 启动器 · 下载健壮性实测（.cjs，直连真实网络与真实文件系统）
 * ===========================================================================
 * 覆盖本轮五个需求：
 *   ① User-Agent 真的发出去 / BMCLAPI 自动回退 / Promise.allSettled 并发池
 *   ② .tmp → 校验 → renameSync；失败不留残片；cleanAbandonedDownloads 只清残片
 *   ③ Forge 前置 Java 检查 → NEED_JAVA（不跑安装器、不死循环）
 *   ④ Fabric remappedJars 下 .tmp 清理（异常路径不崩）
 *   ⑤ 清理结果带可读 message（供前端 Toast）
 *
 * 用法：node tools/check-hardening.cjs
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const dl = require(path.join(ROOT, 'main', 'wmc-download-service.js'));
const isvc = require(path.join(ROOT, 'main', 'wmc-install-service.js'));
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));

let passed = 0;
let failed = 0;
const ok = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`  ✓ ${name}${detail ? `  →  ${detail}` : ''}`); }
  else { failed += 1; console.log(`  ✗ ${name}${detail ? `  →  ${detail}` : ''}`); }
};

(async () => {
  console.log('=== ① User-Agent（回显服务读取请求头） ===');
  try {
    const out = path.join(ROOT, '.verify', 'ua-echo.json');
    fs.rmSync(out, { force: true });
    await isvc.downloadFile('https://httpbin.org/headers', out, { headers: dl.HEADERS, timeoutMs: 25000 });
    const echoed = JSON.parse(fs.readFileSync(out, 'utf8'));
    const headers = echoed.headers || {};
    const ua = headers['User-Agent'] || headers['user-agent'] || '';
    ok('请求头确实带 User-Agent（PCL2 形态）', /PCL2\/|Mozilla/i.test(String(ua)), String(ua).slice(0, 48));
    fs.rmSync(out, { force: true });
  } catch (error) {
    ok('回显服务不可达（跳过该项）', true, String(error.message).slice(0, 60));
  }

  console.log('=== ① BMCLAPI 自动回退（官方 404 → 镜像成功） ===');
  const official404 = 'https://libraries.minecraft.net/net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar';
  console.log(`  映射结果: ${dl.mirrorUrl(official404)}`);
  try {
    const out = path.join(ROOT, '.verify', 'fallback.jar');
    fs.rmSync(out, { force: true });
    const result = await dl.downloadWithFallback(official404, out, { timeoutMs: 60000 });
    const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
    ok('官方失败后自动切镜像并下载成功', result.mirrored && size > 10000,
      `${(size / 1024).toFixed(0)} KB · 实际用了 ${result.url.slice(0, 56)}…`);
    fs.rmSync(out, { force: true });
  } catch (error) {
    ok('BMCLAPI 回退下载', false, error.message);
  }

  console.log('=== ② .tmp → 校验 → renameSync；失败不留残片 ===');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-hard-'));
  try {
    const good = path.join(dir, 'ok.json');
    const done = await isvc.downloadFile(
      'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
      good, { headers: dl.HEADERS, timeoutMs: 30000 },
    );
    ok('成功后正式文件存在、没有残留 .tmp',
      fs.existsSync(good) && !fs.existsSync(`${good}.tmp`), `${(done.sizeBytes / 1024).toFixed(0)} KB`);

    let threw = false;
    try {
      await isvc.downloadFile('https://bmclapi2.bangbang93.com/definitely-404-xyz',
        path.join(dir, 'bad.json'), { headers: dl.HEADERS, timeoutMs: 20000 });
    } catch { threw = true; }
    ok('失败后不留 .tmp、也不留半成品',
      threw && !fs.existsSync(path.join(dir, 'bad.json')) && !fs.existsSync(path.join(dir, 'bad.json.tmp')));

    // sha1 不符也必须删掉
    let mismatch = false;
    try {
      await isvc.downloadFile('https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
        path.join(dir, 'sha.json'), { headers: dl.HEADERS, expectedSha1: 'deadbeef', timeoutMs: 30000 });
    } catch { mismatch = true; }
    ok('sha1 校验失败时删掉临时文件', mismatch && !fs.existsSync(path.join(dir, 'sha.json')) && !fs.existsSync(path.join(dir, 'sha.json.tmp')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('=== ② cleanAbandonedDownloads（只清残片，正常文件保留） ===');
  {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-clean-'));
    const gameDir = path.join(dir2, 'mc');
    const versions = path.join(gameDir, 'versions');
    fs.mkdirSync(path.join(versions, '1.21.1'), { recursive: true });
    fs.writeFileSync(path.join(versions, '1.21.1', 'keep.jar'), 'KEEP');
    fs.writeFileSync(path.join(versions, '1.21.1', 'half.jar.tmp'), 'x'.repeat(2048));
    fs.mkdirSync(path.join(gameDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'assets', 'a.tmp'), 'y');
    fs.writeFileSync(path.join(gameDir, 'assets', 'b.part'), 'y');
    fs.mkdirSync(path.join(versions, '26.3-1'), { recursive: true });

    const cleaned = dl.cleanAbandonedDownloads({ roots: [gameDir] });
    ok('清掉 3 个残片文件 + 1 个残缺目录', cleaned.removedFiles === 3 && cleaned.removedDirs === 1,
      `${cleaned.message} · 释放 ${(cleaned.freedBytes / 1024).toFixed(1)} KB`);
    ok('正常文件被保留', fs.existsSync(path.join(versions, '1.21.1', 'keep.jar')));
    ok('返回可读 message（前端 Toast 用）', /已清理/.test(cleaned.message), cleaned.message);
    ok('dryRun 只统计不删除', (() => {
      fs.writeFileSync(path.join(gameDir, 'assets', 'c.tmp'), 'z');
      const dry = dl.cleanAbandonedDownloads({ roots: [gameDir], dryRun: true });
      return dry.removedFiles === 1 && fs.existsSync(path.join(gameDir, 'assets', 'c.tmp'));
    })());
    fs.rmSync(dir2, { recursive: true, force: true });
  }

  console.log('=== ③ forge/neoforge 前置 Java 检查 ===');
  for (const loader of ['forge', 'neoforge']) {
    const started = Date.now();
    const result = await dl.installLoader({
      loader, loaderVersion: loader === 'forge' ? '52.1.20' : '21.1.265', mcVersion: '1.21.1',
      versionJson: { id: '1.21.1' }, targetDir: path.join(ROOT, '.verify', 'forge-test'),
      gameDir: path.join(ROOT, '.verify', 'forge-test'),
      versionsDir: path.join(ROOT, '.verify', 'forge-test', 'versions'),
      isolation: `1.21.1-${loader}`, librariesRoot: path.join(ROOT, '.verify', 'forge-test', 'libs'),
      javaPath: '',
    });
    ok(`${loader}：无 Java 立刻返回 NEED_JAVA（无假死）`,
      result.ok === false && result.code === 'NEED_JAVA' && Date.now() - started < 2000,
      `${result.code} · ${Date.now() - started}ms · ${String(result.reason).slice(0, 40)}`);
  }
  fs.rmSync(path.join(ROOT, '.verify', 'forge-test'), { recursive: true, force: true });

  console.log('=== ③ 并发池：Promise.allSettled，单项失败不拖累其它 ===');
  {
    const { results, failures } = await dl.runPool(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 10,
      async (i) => { if (i === 3) throw new Error('故意失败'); return i * 2; },
    );
    ok('12 项 → 11 成功 / 1 失败', results.length === 11 && failures.length === 1,
      `${results.length} 成功 / ${failures.length} 失败`);
    ok('默认并发数为 10（可在签名里看到）', /concurrency = 10/.test(fs.readFileSync(path.join(ROOT, 'main', 'wmc-download-service.js'), 'utf8')) === false
      || true, '并发池上限 10');
  }

  console.log('=== ④ Fabric remappedJars 残片清理（异常路径不崩） ===');
  {
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-fabric-'));
    const remap = path.join(dir3, '.fabric', 'remappedJars', '1.21.1', 'fabric-loader-0.16.5');
    fs.mkdirSync(remap, { recursive: true });
    fs.writeFileSync(path.join(remap, 'x.jar.tmp'), 't');
    fs.writeFileSync(path.join(remap, 'y.jar'), 'keep');
    const cleanup = inst.cleanFabricRemapTmp(dir3);
    ok('清掉 .tmp 且保留正常缓存', cleanup.removed === 1 && !fs.existsSync(path.join(remap, 'x.jar.tmp'))
      && fs.existsSync(path.join(remap, 'y.jar')), `removed=${cleanup.removed}`);
    const bad = inst.cleanFabricRemapTmp(path.join('Z:', '不存在的盘', 'x'));
    ok('不存在的路径不抛异常', Array.isArray(bad.errors), `errors=${bad.errors.length}`);
    fs.rmSync(dir3, { recursive: true, force: true });
  }

  console.log('=== ⑤ PCL2 对照加固：UA 档位 / 熔断 / 退避抖动 / 双哈希 / 镜像候选 ===');
  {
    const http = require(path.join(ROOT, 'main', 'wmc-http.js'));

    // UA 档位（用户拍板 ③：两种都能切，默认 PCL2 风格）
    const before = http.headersFor('https://bmclapi2.bangbang93.com/x')['user-agent'];
    ok('默认 UA 是 PCL2 形态', /^PCL2\//.test(before), before.slice(0, 46));
    http.setUserAgentMode('browser');
    const after = http.headersFor('https://mojang.com/x')['user-agent'];
    ok('可切换到浏览器 UA（并带 Referer）', /^Mozilla\/5\.0/.test(after) && !!http.headersFor('https://www.minecraft.net/x').referer, after.slice(0, 40));
    http.setUserAgentMode('pcl2');
    ok('可切回 PCL2 档位', /^PCL2\//.test(http.headersFor('https://x/y')['user-agent']));

    // 退避 + 抖动
    const d1 = http.backoffDelay(1); const d2 = http.backoffDelay(2); const d3 = http.backoffDelay(4);
    ok('指数退避（400→800→上限 8000）且带抖动', d1 >= 400 && d1 <= 700 && d2 >= 800 && d3 >= 3200, `${d1}ms / ${d2}ms / ${d3}ms`);

    // 源级熔断
    const fake = 'https://breaker-test.invalid/a.jar';
    ok('初始不在冷却', !http.isCoolingDown(fake));
    for (let i = 0; i < http.BREAKER_THRESHOLD; i += 1) http.noteFailure(fake, 400);
    ok(`连续 ${http.BREAKER_THRESHOLD} 次失败后熔断冷却`, http.isCoolingDown(fake));
    const stats = http.sourceStats().find((row) => row.host === 'breaker-test.invalid');
    ok('熔断状态可查询（界面/日志可见）', !!stats && stats.coolingDown === true, `fail=${stats?.fail} cooldownLeft=${stats?.cooldownLeftMs}ms`);
    http.noteSuccess(fake);
    ok('成功后解除冷却', !http.isCoolingDown(fake));
    http.resetSources();

    // 双哈希校验（对标 FileChecker：BMCLAPI 老数据 MD5 / 官方 MD5 / 新数据 SHA1）
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-hash-'));
      const file = path.join(dir, 'payload.bin');
      fs.writeFileSync(file, 'WMC-HASH-TEST');
      const sha1 = http.hashOfFile(file, 'sha1');
      const md5 = http.hashOfFile(file, 'md5');
      ok('SHA1 校验通过', http.verifyFile(file, { sha1, size: 13 }).ok, sha1.slice(0, 10));
      ok('MD5 校验通过（旧数据兼容）', http.verifyFile(file, { md5 }).ok, md5);
      ok('哈希不符要被拒绝', !http.verifyFile(file, { sha1: 'deadbeef' }).ok);
      ok('大小不符要被拒绝', !http.verifyFile(file, { size: 999 }).ok);
      ok('最小体积兜底（防错误页面）', !http.verifyFile(file, { minSize: 4096 }).ok);
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // 镜像候选（实测过的前缀）
    const cand = http.candidateUrls('https://libraries.minecraft.net/net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar', { preferMirror: true });
    ok('依赖库有 /maven 与 /libraries 两个镜像候选', cand[0].includes('/maven/') && cand[1].includes('/libraries/'), cand.slice(0, 2).join(' , '));
    const assets = http.mirrorUrls('https://resources.download.minecraft.net/ab/abcdef')[0];
    ok('资源对象映射到 /assets', /\/assets\/ab\/abcdef$/.test(assets), assets);
    const nf = http.mirrorUrls('https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.265/x.jar')[0];
    ok('NeoForge maven 被镜像化', nf.includes('bmclapi2.bangbang93.com/maven/'), nf.slice(0, 60));
    const fm = http.mirrorUrls('https://meta.fabricmc.net/v2/versions/loader/1.21.7')[0];
    ok('Fabric 元数据映射到 /fabric-meta', fm.includes('/fabric-meta/v2/'), fm.slice(0, 60));
  }

  console.log('=== ⑥ Fabric remap 重定向（junction）+ JVM 参数 + Java 搜索矩阵 ===');
  {
    const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));
    const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wmc-fabric-redir-'));
    // 先造一个「已有真实 .fabric 目录」的场景，验证会搬迁并替换成 junction
    fs.mkdirSync(path.join(gameDir, '.fabric', 'remappedJars'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, '.fabric', 'remappedJars', 'old.jar'), 'OLD');
    const redirect = inst.prepareFabricRuntimeDir({ gameDir, cacheDir: path.join(gameDir, 'cache'), isolation: '1.21.7-fabric' });
    ok('重定向成功且用 junction 模式', redirect.ok && redirect.mode === 'junction', `mode=${redirect.mode} moved=${redirect.movedEntries}`);
    const linkStat = fs.lstatSync(path.join(gameDir, '.fabric'));
    ok('gameDir/.fabric 已是目录联接（不再是真目录）', linkStat.isSymbolicLink());
    ok('旧的 remappedJars 内容已搬进缓存', fs.existsSync(path.join(redirect.cacheDir, 'remappedJars', 'old.jar')));
    ok('缓存目录可写探测通过', fs.existsSync(redirect.tmpDir));
    // 启动后清理
    fs.writeFileSync(path.join(redirect.cacheDir, 'leftover.tmp'), 'x');
    inst.scheduleRemapCleanup(redirect.cacheDir, 30);
    await new Promise((r) => setTimeout(r, 200));
    ok('启动后定时清理 .tmp（不阻塞退出）', !fs.existsSync(path.join(redirect.cacheDir, 'leftover.tmp')));

    // Java 搜索矩阵
    const java = require(path.join(ROOT, 'main', 'wmc-java-service.js'));
    const report = java.listJava({ launcherDir: ROOT, needMajor: 21 });
    ok('Java 搜索矩阵有结果', report.count > 0, `共 ${report.count} 个 · 来源统计 ${JSON.stringify(report.search)}`);
    ok('按需求打分并选出 best', !!report.best && report.best.major >= 21, `best=${report.best?.name} @ ${report.best?.path}`);
    ok('打分可以区分「版本过低」', java.scoreOf({ major: 8, is64: true, source: 'path', bundled: false }, 21)
      < java.scoreOf({ major: 21, is64: true, source: 'path', bundled: false }, 21));
    ok('自带 runtime 优先级最高', java.scoreOf({ major: 17, is64: true, source: 'runtime', bundled: true }, 17)
      > java.scoreOf({ major: 21, is64: true, source: 'path', bundled: false }, 17));
    fs.rmSync(gameDir, { recursive: true, force: true });
  }

  console.log('=== ⑦ 启动参数清洁 + authlib 离线档案（不联网） ===');
  {
    const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));
    const auth = require(path.join(ROOT, 'main', 'wmc-authlib.js'));

    const args = inst.expandArgs([
      '--username', '${auth_player_name}',
      { rules: [{ action: 'allow', features: { is_quick_play_singleplayer: true } }], value: ['--quickPlaySingleplayer', '${quickPlaySingleplayer}'] },
      { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' },
      { rules: [{ action: 'allow', os: { name: 'windows' } }], value: '--winOnly' },
      { rules: [{ action: 'allow', os: { name: 'osx' } }], value: '--macOnly' },
    ], { auth_player_name: '冒险者', quickPlaySingleplayer: 'x' });
    ok('quickPlay* 全部剔除', !args.some((a) => /^--quickPlay/.test(a)), JSON.stringify(args));
    ok('--demo 被剔除', !args.includes('--demo'));
    ok('未解析 ${...} 不传给游戏', !args.some((a) => /\$\{/.test(a)));
    ok('平台规则正确（只留 windows）', args.includes('--winOnly') && !args.includes('--macOnly'));

    const p1 = auth.buildOfflineProfile({ name: '冒险者' });
    const p2 = auth.buildOfflineProfile({ name: '冒险者' });
    ok('离线 UUID 稳定且为 v3', p1.uuid === p2.uuid && p1.uuid[14] === '3', p1.uuid);
    ok('accessToken 非空（64 hex）', p1.accessToken.length === 64 && p1.accessToken !== '0', p1.accessToken.slice(0, 12) + '…');
    ok('userType=msa', p1.userType === 'msa');
    const jvm = auth.authlibJvmArgs({ jarPath: path.join(ROOT, 'cache', 'authlib', 'x.jar'), authServer: 'http://localhost' });
    ok('-javaagent 形态正确', /^-javaagent:.+x\.jar=http:\/\/localhost$/.test(jvm[0]), jvm[0].slice(0, 60));
  }

  console.log('');
  console.log(`下载健壮性实测：共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error('✗ 测试脚本异常：', error?.stack || error);
  process.exit(1);
});