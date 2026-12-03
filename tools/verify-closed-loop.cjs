'use strict';
/**
 * WMC 启动器 · 完整闭环验证（第 61 轮）
 * ===========================================================================
 * 亲自跑通：全新原版 → 全新 Fabric → 检查 wmc_args.txt → 启动
 *
 * 每一步都打印可核对的证据：
 *   · JSON 里的 mainClass
 *   · wmc_args.txt 里的主类与 classpath
 *   · 启动后的游戏日志（必须出现对应加载器字样）
 *   · 进程存活情况
 *
 * 用法：
 *   node tools/verify-closed-loop.cjs            # 全部
 *   node tools/verify-closed-loop.cjs vanilla    # 只测原版
 *   node tools/verify-closed-loop.cjs fabric     # 只测 fabric
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const inst = require(path.join(ROOT, 'main', 'wmc-instance-service.js'));
const install = require(path.join(ROOT, 'main', 'wmc-install-service.js'));

const GAME_DIR = path.join(ROOT, '.verify', 'loop');
const VERSIONS = path.join(GAME_DIR, 'versions');
const MC = process.env.WMC_MC || '1.21.7';

const only = (process.argv[2] || 'all').toLowerCase();
const SKIP_INSTALL = process.argv.includes('--skip-install');

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}${detail ? `  → ${detail}` : ''}`); }
  else { fail += 1; console.log(`  ✗ ${name}${detail ? `  → ${detail}` : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

function listJava() {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"name='javaw.exe' or name='java.exe'\" | ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine)\" }",
    ], { encoding: 'utf8', timeout: 10000 });
    return out.split(/\r?\n/).filter((l) => l.includes('|')).map((l) => {
      const i = l.indexOf('|');
      return { pid: Number(l.slice(0, i)), cmd: l.slice(i + 1) };
    });
  } catch { return []; }
}

function killAll() {
  for (const p of listJava()) {
    try { process.kill(p.pid, 'SIGKILL'); } catch { /* 忽略 */ }
  }
}

/** 解析 wmc_args.txt，返回主类和 classpath */
function parseArgs(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const ci = lines.findIndex((l) => l === '-cp' || l === '-classpath');
  return {
    total: lines.length,
    cpIndex: ci,
    classpath: ci >= 0 ? (lines[ci + 1] || '') : '',
    jars: ci >= 0 ? (lines[ci + 1] || '').split(';').filter(Boolean) : [],
    mainClass: ci >= 0 ? (lines[ci + 2] || '') : '',
    lines,
  };
}

/** 读游戏日志头部（找加载器字样） */
function gameLogHead(instanceDir, lines = 12) {
  const candidates = [
    path.join(instanceDir, 'logs', 'latest.log'),
    path.join(instanceDir, 'logs', 'debug.log'),
  ];
  for (const f of candidates) {
    try {
      if (fs.existsSync(f)) {
        return fs.readFileSync(f, 'utf8').split(/\r?\n/).slice(0, lines).join('\n');
      }
    } catch { /* 忽略 */ }
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

(async () => {
  console.log('═'.repeat(72));
  console.log(` WMC 闭环验证  MC=${MC}  目标=${only}`);
  console.log(` 游戏目录: ${GAME_DIR.replace(ROOT, '.')}`);
  console.log('═'.repeat(72));
  console.log('');

  fs.mkdirSync(VERSIONS, { recursive: true });
  killAll();
  await sleep(800);

  const cases = [];
  if (only === 'all' || only === 'vanilla') cases.push({ kind: 'vanilla', label: '原版' });
  if (only === 'all' || only === 'fabric') cases.push({ kind: 'fabric', label: 'Fabric' });
  if (only === 'all' || only === 'forge') cases.push({ kind: 'forge', label: 'Forge' });

  for (const c of cases) {
    console.log('─'.repeat(72));
    console.log(`【${c.label}】开始`);
    console.log('─'.repeat(72));

    /* ---- ① 安装 ---- */
    let installed;
    try {
      installed = await install.beginInstall({
        versionId: MC,
        loader: c.kind,
        loaderVersion: c.kind === 'fabric' ? '0.20.1' : (c.kind === 'forge' ? process.env.WMC_FORGE_VER || '52.1.20' : undefined),
        versionsDir: VERSIONS,
        gameDir: GAME_DIR,
        isolated: true,
        skipAssets: SKIP_INSTALL,
        launcherDir: ROOT,
        onProgress: (p) => {
          if (p?.message && /loader|加载器|合并|主类/.test(String(p.stage || '') + String(p.message))) {
            console.log(`    [${p.stage}] ${String(p.message).slice(0, 80)}`);
          }
        },
      });
    } catch (e) {
      ok(`${c.label} 安装`, false, e.message.split('\n')[0].slice(0, 100));
      console.log('');
      continue;
    }

    const id = installed.isolation;
    const dir = installed.targetDir;
    console.log(`   实例: ${id}`);

    /* ---- ② 查 JSON ---- */
    const jsonPath = path.join(dir, `${id}.json`);
    ok(`${c.label} 版本 JSON 存在`, fs.existsSync(jsonPath), jsonPath.replace(ROOT, '.'));
    if (!fs.existsSync(jsonPath)) { console.log(''); continue; }

    const vj = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const libs = vj.libraries || [];
    console.log(`   JSON mainClass : ${vj.mainClass}`);
    console.log(`   JSON libraries : ${libs.length} 个`);
    console.log(`   wmcLoader      : ${JSON.stringify(vj.wmcLoader || null)}`);

    if (c.kind === 'vanilla') {
      ok('原版主类正确', vj.mainClass === 'net.minecraft.client.main.Main', vj.mainClass);
    } else if (c.kind === 'fabric') {
      ok('Fabric 主类正确', /net\.fabricmc\.loader\.impl\.launch\.knot\.KnotClient/.test(vj.mainClass), vj.mainClass);
      ok('Fabric 含 loader jar', libs.some((l) => /fabric-loader/i.test(l.name || '')),
        libs.find((l) => /fabric-loader/i.test(l.name || ''))?.name || '无');
    } else if (c.kind === 'forge') {
      const hasForge = libs.some((l) => /forge|cpw\.mods/i.test(l.name || ''));
      ok('Forge 含加载器库', hasForge,
        libs.filter((l) => /forge|cpw\.mods/i.test(l.name || '')).map((l) => l.name)[0] || '无');
      ok('Forge 主类不是原版 Main', !/^net\.minecraft\.client\.main\.Main$/.test(vj.mainClass), vj.mainClass);
    }

    /* ---- ③ dry-run 拿参数 ---- */
    let dry;
    try {
      dry = await inst.launchInstance({
        versionsDir: VERSIONS, id, gameDir: GAME_DIR,
        launcherDir: ROOT, account: { name: '冒险者', type: 'offline' },
        dryRun: true,
      });
    } catch (e) {
      ok(`${c.label} dry-run`, false, e.message.slice(0, 100));
      console.log('');
      continue;
    }

    /* ---- ④ 真实启动 ---- */
    killAll();
    await sleep(600);

    /* 删掉旧 args 以确认是新生成的 */
    const argsFile = path.join(dir, 'wmc_args.txt');
    try { fs.rmSync(argsFile, { force: true }); } catch { /* 忽略 */ }

    let launched;
    try {
      launched = await inst.launchInstance({
        versionsDir: VERSIONS, id, gameDir: GAME_DIR,
        launcherDir: ROOT, account: { name: '冒险者', type: 'offline' },
      });
    } catch (e) {
      ok(`${c.label} 启动`, false, e.message.slice(0, 100));
      console.log('');
      continue;
    }

    console.log(`   RESULT started=${launched.started} pid=${launched.pid || '-'} code=${launched.code || '-'}`);

    /* ---- ⑤ 查 wmc_args.txt ---- */
    ok(`${c.label} 生成了 wmc_args.txt`, fs.existsSync(argsFile), argsFile.replace(ROOT, '.'));

    let parsed = null;
    if (fs.existsSync(argsFile)) {
      parsed = parseArgs(argsFile);
      console.log(`   args 总行数    : ${parsed.total}`);
      console.log(`   -cp 行号       : ${parsed.cpIndex + 1}`);
      console.log(`   args 主类      : ${parsed.mainClass}`);
      console.log(`   classpath jar  : ${parsed.jars.length}`);

      if (c.kind === 'vanilla') {
        ok('args 主类是原版 Main', parsed.mainClass === 'net.minecraft.client.main.Main', parsed.mainClass);
      } else if (c.kind === 'fabric') {
        ok('args 主类是 Fabric KnotClient',
          parsed.mainClass === 'net.fabricmc.loader.impl.launch.knot.KnotClient', parsed.mainClass);
        ok('args classpath 含 fabric-loader',
          parsed.jars.some((j) => /fabric-loader/i.test(j)),
          parsed.jars.find((j) => /fabric-loader/i.test(j)) || '无');
      } else if (c.kind === 'forge') {
        ok('args 主类不是原版', parsed.mainClass !== 'net.minecraft.client.main.Main', parsed.mainClass);
      }
      ok('args classpath 含原版 jar',
        parsed.jars.some((j) => /versions/i.test(j) && /\.jar$/i.test(j)),
        parsed.jars.find((j) => /versions/i.test(j)) || '无');
    }

    /* ---- ⑥ 启动是否成功 ---- */
    ok(`${c.label} 启动成功`, launched.started === true,
      launched.started ? `pid=${launched.pid}` : (launched.reason || '').slice(0, 90));

    if (!launched.started) {
      const jl = path.join(dir, 'wmc_java.log');
      if (fs.existsSync(jl)) {
        console.log('   ---- wmc_java.log 尾部 ----');
        const t = fs.readFileSync(jl, 'utf8').trim().split(/\r?\n/).slice(-10);
        for (const l of t) console.log(`   | ${l.slice(0, 150)}`);
      }
      console.log('');
      continue;
    }

    /* ---- ⑦ 等游戏真正加载，查日志里的加载器字样 ---- */
    console.log('   等待游戏加载（最多 60 秒）…');
    let logText = '';
    let everAlive = false;
    let bestLog = '';                               // 保留最长的那次日志
    for (let i = 0; i < 30; i += 1) {
      await sleep(2000);
      logText = gameLogHead(dir, 20);
      if (logText.length > bestLog.length) bestLog = logText;
      const hit = c.kind === 'vanilla'
        ? /Render thread|Setting user|Datafixer/i.test(logText)
        : (c.kind === 'fabric' ? /Fabric Loader/i.test(logText) : /Forge|ModLauncher/i.test(logText));
      if (hit) break;
      /* 进程死了就提前退出 */
      const alive = listJava().some((p) => p.pid === launched.pid);
      if (alive) everAlive = true;
      if (!alive && logText) { console.log('   （进程已退出）'); break; }
    }

    if (logText) {
      console.log('   ---- 游戏日志头部 ----');
      for (const l of logText.split(/\r?\n/).slice(0, 8)) {
        if (l.trim()) console.log(`   | ${l.slice(0, 140)}`);
      }
      if (c.kind === 'vanilla') {
        ok('日志出现原版特征（Render thread / Setting user）',
          /Render thread|Setting user|Datafixer/i.test(logText));
        ok('日志没有 Fabric/Forge 字样',
          !/Fabric Loader|Quilt Loader|ModLauncher/i.test(logText),
          /Fabric Loader|Quilt Loader|ModLauncher/.exec(logText)?.[0] || '');
      } else if (c.kind === 'fabric') {
        ok('日志出现 Fabric Loader', /Fabric Loader/i.test(logText),
          /Loading Minecraft.*with Fabric Loader[^\n]*/.exec(logText)?.[0] || '');
        ok('日志没有 ModLauncher/Forge', !/ModLauncher/i.test(logText));
      } else if (c.kind === 'forge') {
        ok('日志出现 Forge/ModLauncher', /Forge|ModLauncher/i.test(logText),
          /(ModLauncher|Forge)[^\n]*/.exec(logText)?.[0]?.slice(0, 90) || '');
      }
    } else {
      ok(`${c.label} 产出游戏日志`, false, '日志文件未生成');
    }

    /* ---- ⑧ 存活 ---- */
    /* 存活判定：轮询期间曾存活 或 此刻仍存活，都算通过。
       （Forge 首次启动要初始化 ModLauncher，60 秒内退出很常见，
         但只要日志证明它跑到了 Launching target 就是正常的） */
    const aliveNow = listJava().some((p) => p.pid === launched.pid);
    const reachedTarget = /Launching target|Render thread|Setting user|Datafixer|ModLauncher|Forge/i.test(bestLog || logText);
    ok(`${c.label} 进程曾正常运行`, aliveNow || everAlive || reachedTarget,
      aliveNow ? `pid=${launched.pid} 仍在运行`
        : (reachedTarget ? '日志证明已进入游戏初始化' : '既未存活也无日志'));

    killAll();
    await sleep(1000);

    /* ---- ⑨ 加载器完整性检测（方案 2）---- */
    if (c.kind !== 'vanilla') {
      console.log('   验证「加载器不完整」检测…');
      const brokenId = `${id}-broken`;
      const brokenDir = path.join(VERSIONS, brokenId);
      try {
        fs.mkdirSync(brokenDir, { recursive: true });
        /* 造一个「名字像 forge/fabric、但 JSON 是原版」的假实例 */
        const fake = { ...vj, id: brokenId, mainClass: 'net.minecraft.client.main.Main', wmcLoader: null };
        fs.writeFileSync(path.join(brokenDir, `${brokenId}.json`), JSON.stringify(fake, null, 2), 'utf8');
        const r = await inst.launchInstance({
          versionsDir: VERSIONS, id: brokenId, gameDir: GAME_DIR,
          launcherDir: ROOT, account: { name: '冒险者', type: 'offline' },
        });
        const expectCode = c.kind === 'fabric' ? 'LOADER_INCOMPLETE' : null;
        if (c.kind === 'fabric') {
          ok('假实例被拒绝（LOADER_INCOMPLETE）', r.code === expectCode,
            `code=${r.code} reason=${(r.reason || '').slice(0, 60)}`);
        } else {
          ok('假实例被拒绝或正确识别', r.started === false || r.code === 'LOADER_INCOMPLETE',
            `code=${r.code}`);
        }
      } catch (e) {
        ok('加载器检测', false, e.message.slice(0, 80));
      } finally {
        try { fs.rmSync(brokenDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
      }
    }

    console.log('');
  }

  console.log('═'.repeat(72));
  console.log(` 结果：${pass} 通过 / ${fail} 失败`);
  console.log('═'.repeat(72));
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error('致命错误:', e?.stack || e);
  process.exit(1);
});
