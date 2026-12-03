'use strict';
/**
 * 第 2 步：构造 4 个测试实例（幂等）
 * quick / crash / longrun / forge
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const GAME = path.join(ROOT, '.verify', 'ui-a', 'game');
const VERSIONS = path.join(GAME, 'versions');
const JAVA = ['D:', 'java21', 'bin', 'java.exe'].join(String.fromCharCode(92));
const JAVAC = JAVA.replace(/java\.exe$/, 'javac.exe');
const JARBIN = JAVA.replace(/java\.exe$/, 'jar.exe');
const NL = String.fromCharCode(10);
const H = (t) => { console.log(''); console.log('═'.repeat(72)); console.log(' ' + t); console.log('═'.repeat(72)); };

/* ── 三个最小实例 ── */
const CASES = [
  {
    id: '1.21.1-quick',
    className: 'QuickExit',
    src: [
      'public class QuickExit {',
      '    public static void main(String[] args) {',
      '        System.out.println("[QuickExit] exiting 0 within 5s");',
      '        System.out.flush();',
      '        System.exit(0);',
      '    }',
      '}',
    ].join(NL),
  },
  {
    id: '1.21.1-crash',
    className: 'Crash',
    src: [
      'public class Crash {',
      '    public static void main(String[] args) {',
      '        try {',
      '            try {',
      '                throw new IllegalStateException("WMC test inner exception");',
      '            } catch (Exception e) {',
      '                throw new RuntimeException("WMC test outer exception", e);',
      '            }',
      '        } catch (RuntimeException e) {',
      '            e.printStackTrace();',
      '            System.exit(1);',
      '        }',
      '    }',
      '}',
    ].join(NL),
  },
  {
    id: '1.21.1-longrun',
    className: 'LongRun',
    src: [
      'public class LongRun {',
      '    public static void main(String[] args) throws Exception {',
      '        System.out.println("[LongRun] started, sleeping 60s");',
      '        System.out.flush();',
      '        Thread.sleep(60000);',
      '        System.exit(0);',
      '    }',
      '}',
    ].join(NL),
  },
];

fs.mkdirSync(VERSIONS, { recursive: true });
const built = [];

for (const c of CASES) {
  H(`${c.id}`);
  const dir = path.join(VERSIONS, c.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const srcDir = path.join(dir, '__src');
  fs.mkdirSync(srcDir, { recursive: true });
  const srcFile = path.join(srcDir, `${c.className}.java`);
  fs.writeFileSync(srcFile, c.src, 'utf8');

  try {
    execFileSync(JAVAC, ['-d', srcDir, srcFile], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    console.log(`  javac : ✓ ${c.className}.class`);
  } catch (e) {
    console.log(`  javac : ✗ ${(e.stderr || e.message || '').slice(0, 150)}`);
    continue;
  }

  const jarOut = path.join(dir, `${c.id}.jar`);
  try {
    execFileSync(JARBIN, ['cf', jarOut, '-C', srcDir, `${c.className}.class`], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    console.log(`  jar   : ✓ ${path.basename(jarOut)}  ${fs.statSync(jarOut).size} 字节`);
  } catch (e) {
    console.log(`  jar   : ✗ ${(e.stderr || e.message || '').slice(0, 150)}`);
    continue;
  }

  fs.rmSync(srcDir, { recursive: true, force: true });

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
  fs.writeFileSync(path.join(dir, `${c.id}.json`), JSON.stringify(json, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'wmc-isolation.json'), JSON.stringify({
    isolated: true, name: c.id, gameDir: dir, createdAt: new Date().toISOString(),
  }, null, 2), 'utf8');
  console.log('  json  : ✓ ' + `${c.id}.json` + ' + wmc-isolation.json');

  /* unzip -l 等价：jar tf */
  try {
    const list = execFileSync(JARBIN, ['tf', jarOut], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    console.log('  unzip -l:');
    for (const l of list.split(/\r?\n/).filter(Boolean)) console.log('    ' + l);
  } catch (e) {
    console.log(`  jar tf : ✗ ${(e.message || '').slice(0, 100)}`);
  }
  built.push(c.id);
}

/* ── Forge 实例：从 step05 复制（含父版本） ── */
H('1.21.1-forge-52.1.20（从 step05 复制）');
{
  const SRC = path.join(ROOT, '.verify', 'step05', 'versions');
  const dstForge = path.join(VERSIONS, '1.21.1-forge-52.1.20');
  const dstParent = path.join(VERSIONS, '1.21.1');

  fs.rmSync(dstForge, { recursive: true, force: true });
  fs.rmSync(dstParent, { recursive: true, force: true });

  for (const [src, dst] of [
    [path.join(SRC, '1.21.1-forge-52.1.20'), dstForge],
    [path.join(SRC, '1.21.1'), dstParent],
  ]) {
    if (!fs.existsSync(src)) { console.log(`  ✗ 源不存在: ${src.replace(ROOT, '.')}`); continue; }
    fs.cpSync(src, dst, { recursive: true, force: true });
    const files = fs.readdirSync(dst);
    console.log(`  ✓ ${path.basename(dst)}  ← 复制 ${files.length} 项`);
    console.log(`    ${files.join(', ')}`);
  }

  /* Forge 实例补 wmc-isolation.json（如果复制过来的没有） */
  const isoFile = path.join(dstForge, 'wmc-isolation.json');
  if (!fs.existsSync(isoFile)) {
    fs.writeFileSync(isoFile, JSON.stringify({ isolated: true, name: '1.21.1-forge-52.1.20', gameDir: dstForge, createdAt: new Date().toISOString() }, null, 2), 'utf8');
    console.log('  ✓ 补写 wmc-isolation.json');
  }

  /* 父版本 JSON 必须在位 */
  const parentJson = path.join(dstParent, '1.21.1.json');
  console.log(`  父版本 JSON: ${fs.existsSync(parentJson) ? '✓ 在位 ' + parentJson.replace(ROOT, '.') : '✗ 缺失'}`);

  /* Forge 的 inheritsFrom 确认 */
  const forgeJson = path.join(dstForge, '1.21.1-forge-52.1.20.json');
  if (fs.existsSync(forgeJson)) {
    const j = JSON.parse(fs.readFileSync(forgeJson, 'utf8'));
    console.log(`  Forge inheritsFrom: ${JSON.stringify(j.inheritsFrom ?? null)}  mainClass: ${j.mainClass}`);
  }
}

/* ── 最终汇总 ── */
H('最终 versions/ 目录树');
for (const n of fs.readdirSync(VERSIONS).sort()) {
  const d = path.join(VERSIONS, n);
  if (!fs.statSync(d).isDirectory()) continue;
  const files = fs.readdirSync(d).filter((f) => !f.startsWith('__'));
  console.log(`  ${n}/`);
  for (const f of files) console.log(`    ${f}`);
}

/* ── assets/libraries junction 确认 ── */
H('junctor 确认');
for (const n of ['assets', 'libraries']) {
  const p = path.join(GAME, n);
  let info = '不存在';
  try {
    const st = fs.lstatSync(p);
    info = st.isSymbolicLink() ? '链接 → ' + fs.readlinkSync(p) : '真目录';
  } catch { /* 忽略 */ }
  console.log(`  ${n}: ${info}`);
}
console.log(`  assets/objects 存在: ${fs.existsSync(path.join(GAME, 'assets', 'objects'))}`);
