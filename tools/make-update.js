#!/usr/bin/env node
/**
 * WMC 启动器 · 更新包生成工具
 * ===========================================================================
 * 用法：
 *   node tools/make-update.js --version 1.0.1
 *   node tools/make-update.js --version 1.0.1 --url https://example.com/wmc-1.0.1.zip
 *   node tools/make-update.js --version 1.0.1 --notes "修复了 XXX"
 *
 * 产出（默认在 dist-update/ 下）：
 *   wmc-<version>.zip   ← 更新包（整份启动器源码，含真实 sha256）
 *   update.json         ← 更新清单（version / url / sha256 / size / notes）
 *
 * 两种用法：
 *   ① 本地测试：把 update.json 的绝对路径填进「关于 → 更新源」，点检测更新即可
 *   ② 正式发布：把 zip 和 update.json 传到 GitHub Release / 自己的服务器，
 *      地址填进更新源（GitHub 也可以直接填 owner/repo，不需要 update.json）
 *
 * 排除的目录与文件（不会打进更新包）：
 *   .wmc-game / .wmc-profile / node_modules / runtime / cache / libraries /
 *   .git / .verify / dist* / 各种测试产物
 * ===========================================================================
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

/* ------------------------------------------------------------------ 参数 */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i += 1; }
    else out[key] = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const ROOT = path.resolve(__dirname, '..');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = String(args.version || pkg.version || '1.0.0').replace(/^v/i, '');

/* ★ 版本号必须和 package.json 一致
   ----------------------------------------------------------------------------
   踩过的坑：清单写 1.0.1，但包里的 package.json 还是 1.0.0。
   装完之后启动器仍自报 1.0.0 → 下次检测又说有新版本 → 无限更新循环。
   所以这里默认把 package.json 的 version 同步成目标版本（--no-bump 可关闭）。 */
if (!args['no-bump'] && String(pkg.version) !== version) {
  const updated = { ...pkg, version };
  fs.writeFileSync(path.join(ROOT, 'package.json'), JSON.stringify(updated, null, 2) + String.fromCharCode(10), 'utf8');
  console.log(`[版本同步] package.json: ${pkg.version} → ${version}`);
}
const outDir = path.resolve(ROOT, String(args.out || 'dist-update'));
const zipName = `wmc-${version}.zip`;
const zipPath = path.join(outDir, zipName);
const notes = String(args.notes || `WMC v${version}`);

/* -------------------------------------------------------------- 排除规则 */

const EXCLUDE_DIRS = new Set([
  '.git', '.wmc-game', '.wmc-profile', 'node_modules', 'runtime',
  'cache', 'libraries', '.verify', 'dist-update', 'out', 'dist', 'release',
]);

const EXCLUDE_FILES = new Set([
  'update.json', 'update-source.json', 'update-pending.json',
  'package-lock.json',
]);

const EXCLUDE_EXT = new Set(['.log', '.tmp']);

function shouldSkipDir(name) {
  return EXCLUDE_DIRS.has(name) || name.startsWith('out-');
}

function shouldSkipFile(name) {
  if (EXCLUDE_FILES.has(name)) return true;
  if (EXCLUDE_EXT.has(path.extname(name).toLowerCase())) return true;
  if (name.startsWith('.wmc-')) return true;
  return false;
}

/* 收集文件（相对路径，正斜杠） */
function collect(dir, prefix = '', out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (shouldSkipDir(e.name)) continue;
      collect(path.join(dir, e.name), rel, out);
    } else if (e.isFile()) {
      if (shouldSkipFile(e.name)) continue;
      out.push(rel);
    }
  }
  return out;
}

/* ---------------------------------------------------------- 极简 zip 写入 */
/* 只依赖 Node 自带 zlib，不引入第三方包 */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xFF];
  return (c ^ -1) >>> 0;
}

function writeZip(files, dest) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    let data;
    try { data = fs.readFileSync(abs); } catch { continue; }

    const nameBuf = Buffer.from(rel, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);          // UTF-8 文件名
    local.writeUInt16LE(8, 8);               // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, deflated);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(deflated.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(0, 38);
    cen.writeUInt32LE(offset, 42);

    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + deflated.length;
  }

  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12);
  end.writeUInt32LE(offset, 16);

  fs.writeFileSync(dest, Buffer.concat([...chunks, cenBuf, end]));
}

/* ------------------------------------------------------------------ 执行 */

(function main() {
  const files = collect(ROOT);
  if (!files.length) {
    console.error('没有收集到任何文件，检查目录是否正确');
    process.exit(1);
  }

  /* 必须含启动器入口，否则更新包结构校验会拒绝 */
  for (const need of ['main.js', 'app.html', 'package.json']) {
    if (!files.includes(need)) {
      console.error(`更新包缺少必要文件：${need}`);
      process.exit(1);
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  console.log(`打包 ${files.length} 个文件 → ${zipPath}`);
  writeZip(files, zipPath);

  const buf = fs.readFileSync(zipPath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  /* url 默认用文件名（相对清单位置）。
     换成 https 地址就改成 --url；填 GitHub 仓库则不需要 update.json */
  const url = String(args.url || zipName);

  const manifest = {
    version,
    pubDate: new Date().toISOString(),
    notes,
    url,
    sha256,
    size: buf.length,
  };

  const manifestPath = path.join(outDir, 'update.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  const mb = (n) => (n / 1048576).toFixed(2);
  console.log('');
  console.log('══════════════════════════════════════════════');
  console.log('  版本    v' + version);
  console.log('  文件数  ' + files.length);
  console.log('  体积    ' + mb(buf.length) + ' MB');
  console.log('  sha256  ' + sha256);
  console.log('══════════════════════════════════════════════');
  console.log('');
  console.log('生成：');
  console.log('  ' + zipPath);
  console.log('  ' + manifestPath);
  console.log('');
  console.log('怎么用：');
  console.log('  ① 本机测试');
  console.log('     启动器 → 设置 → 关于 → 更新源填下面这个路径：');
  console.log('     ' + manifestPath);
  console.log('     然后点「检测更新」');
  console.log('');
  console.log('  ② 正式发布到 GitHub');
  console.log('     新建 Release，Tag 写 v' + version + '，上传 ' + zipName);
  console.log('     启动器更新源填 owner/repo 即可（不用 update.json）');
  console.log('');
  console.log('  ③ 自建服务器');
  console.log('     把 zip 和 update.json 传到同一目录，用 --url 指定 zip 的完整地址重新生成一次');
})();
