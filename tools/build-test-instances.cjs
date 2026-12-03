'use strict';
/**
 * A 阶段测试实例构造（幂等）
 * ===========================================================================
 * 构造三个最小实例：
 *   1.21.1-crash    → RuntimeException 包 IllegalStateException，100ms 内崩，Caused by 链
 *   1.21.1-quick    → System.exit(0)，5 秒内正常退出
 *   1.21.1-longrun  → Thread.sleep(60s)，长跑测 detached
 *
 * 每个实例包含：
 *   <id>.json            （listInstances 必需，否则从列表剔除）
 *   <id>.jar             （listInstances 必需）
 *   wmc-isolation.json   （isolated=true，坏 mod/日志落实例内）
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const GAME = path.join(ROOT, '.verify', 'ui-a', 'game');
const VERSIONS = path.join(GAME, 'versions');
const JAVA = ['D:', 'java21', 'bin', 'java.exe'].join(String.fromCharCode(92));
const JAVAC = JAVA.replace(/java\.exe$/, 'javac.exe');
const JAR = JAVA.replace(/java\.exe$/, 'jar.exe');

const NL = String.fromCharCode(10);
const H = (t) => { console.log(''); console.log('═'.repeat(72)); console.log(' ' + t); console.log('═'.repeat(72)); };

/* ── 三个实例定义 ── */
const CASES = [
  {
    id: '1.21.1-crash',
    className: 'Crash',
    source: [
      'public class Crash {',
      '    public static void main(String[] args) {',
      '        try {',
      '            try {',
      '                throw new IllegalStateException("WMC 测试内层异常");',
      '            } catch (Exception e) {',
      '                throw new RuntimeException("WMC 测试外层异常", e);',
      '            }',
      '        } catch (RuntimeException e) {',
      '            e.printStackTrace();',
      '            System.exit(1);',
      '        }',
      '    }',
      '}',
    ].join(NL),
    expect: '崩溃（exit 1，含 Caused by 链）',
  },
  {
    id: '1.21.1-quick',
    className: 'QuickExit',
    source: [
      'public class QuickExit {',
      '    public static void main(String[] args) {',
      '        System.out.println("[QuickExit] deliberately exiting 0 within 5s");',
      '        System.out.flush();',
      '        System.exit(0);',
      '    }',
      '}',
    ].join(NL),
    expect: '5 秒内正常退出（exit 0）',
  },
  {
    id: '1.21.1-longrun',
    className: 'LongRun',
    source: [
      'public class LongRun {',
      '    public static void main(String[] args) throws Exception {',
      '        System.out.println("[LongRun] started, sleeping 60s");',
      '        System.out.flush();',
      '        Thread.sleep(60000);',
      '        System.exit(0);',
      '    }',
      '}',
    ].join(NL),
    expect: '长跑 60 秒',
  },
];

/* ── 构造 ── */
fs.mkdirSync(VERSIONS, { recursive: true });
const summary = [];

for (const c of CASES) {
  H(`${c.id}  —  ${c.expect}`);
  const dir = path.join(VERSIONS, c.id);

  /* 幂等：先整目录删掉 */
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  /* ① 编译 */
  const srcDir = path.join(dir, '__src');
  fs.mkdirSync(srcDir, { recursive: true });
  const srcFile = path.join(srcDir, `${c.className}.java`);
  fs.writeFileSync(srcFile, c.source, 'utf8');

  try {
    execFileSync(JAVAC, ['-d', srcDir, srcFile], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    console.log(`  javac       : ✓ ${c.className}.class 编译成功`);
  } catch (e) {
    console.log(`  javac       : ✗ ${(e.stderr || e.message || '').slice(0, 200)}`);
    continue;
  }

  /* ② 打包 jar */
  const jarFile = path.join(dir, `${c.id}.jar`);
  try {
    execFileSync(JAR, ['cf', jarFile, '-C', srcDir, `${c.className}.class`], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    console.log(`  jar         : ✓ ${path.basename(jarFile)}  ${fs.statSync(jarFile).size} 字节`);
  } catch (e) {
    console.log(`  jar         : ✗ ${(e.stderr || e.message || '').slice(0, 200)}`);
    continue;
  }

  /* ③ 删掉源码目录（jar 里不需要） */
  fs.rmSync(srcDir, { recursive: true, force: true });

  /* ④ 写 JSON */
  const json = {
    id: c.id,
    type: 'release',
    mainClass: c.className,
    libraries: [],
    arguments: { game: [], jvm: [] },
    assets: '',
    assetIndex: null,
    downloads: {},
    javaVersion: { majorVersion: 21 },
    wmcLoader: null,
  };
  const jsonPath = path.join(dir, `${c.id}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(json, null, 2), 'utf8');
  console.log(`  JSON        : ✓ ${path.basename(jsonPath)}`);

  /* ⑤ 写隔离标记（isolated=true） */
  fs.writeFileSync(path.join(dir, 'wmc-isolation.json'), JSON.stringify({
    isolated: true,
    name: c.id,
    gameDir: dir,
    createdAt: new Date().toISOString(),
  }, null, 2), 'utf8');
  console.log('  isolation   : ✓ wmc-isolation.json (isolated=true)');

  /* ⑥ 验证 jar 内文件列表 */
  try {
    const list = execFileSync(JAR, ['tf', jarFile], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const entries = list.split(/\r?\n/).filter(Boolean);
    console.log('  jar 内容    :');
    for (const e of entries) console.log('    ' + e);
  } catch (e) {
    console.log(`  jar 内容    : ✗ 读不到（${(e.message || '').slice(0, 80)}）`);
  }

  summary.push({ id: c.id, class: c.className, expect: c.expect, dir });
}

/* ── 汇总 ── */
H('构造汇总');
for (const s of summary) {
  const dir = s.dir;
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.startsWith('__')) : [];
  console.log(`  ${s.id.padEnd(18)}  ${s.expect}`);
  console.log(`    文件: ${files.join(', ')}`);
}
console.log('');
console.log('  versions 目录: ' + VERSIONS.replace(ROOT, '.'));
