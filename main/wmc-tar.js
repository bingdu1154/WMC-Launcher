/**
 * WMC · 最小 tar.gz 解包器
 * ===========================================================================
 * ★ 第 138 轮：陶瓦联机（Terracotta）远程下载需要解 tar.gz
 *
 * 为什么不装 tar 依赖：
 *   项目一直是「手写 HTML/CSS/JS，不引框架不引打包器」的风格，
 *   package.json 里 dependencies 是空的。为了一个 tar.gz 引入依赖不划算，
 *   而 tar 的格式本身非常简单（512 字节块头 + 数据，无压缩层），
 *   gzip 用 Node 内置的 zlib 就够。
 *
 * 只实现本场景需要的子集：
 *   - 普通文件（typeflag '0' / '\0'）与目录（'5'）
 *   - ustar 前缀字段（长文件名）
 *   - GNU 长文件名（typeflag 'L'）
 * 不支持：符号链接、硬链接、稀疏文件、pax 扩展头（陶瓦的包里都没有）。
 *
 * 用法：
 *   const { listTarEntries, extractTarGz } = require('./wmc-tar');
 *   const names = listTarEntries(gzBuffer);
 *   extractTarGz(gzBuffer, destDir);
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BLOCK = 512;

/** 从 512 字节块头里读一个字符串字段（到 NUL 或字段末尾为止） */
function readString(block, offset, length) {
  let end = offset;
  while (end < offset + length && block[end] !== 0) end += 1;
  return block.toString('utf8', offset, end);
}

/** 读八进制数字字段（tar 惯例，可能带空格/前导零） */
function readOctal(block, offset, length) {
  const raw = readString(block, offset, length).trim();
  if (!raw) return 0;
  const value = parseInt(raw, 8);
  return Number.isFinite(value) ? value : 0;
}

/** 判断是不是全零块（tar 结尾是两个零块） */
function isZeroBlock(block) {
  for (let i = 0; i < BLOCK; i += 1) if (block[i] !== 0) return false;
  return true;
}

/**
 * 解出 gzip → tar，逐条目回调
 * @param {Buffer} gzBuffer
 * @returns {Array<{name:string, size:number, type:string, data:Buffer}>}
 */
function parseTarGz(gzBuffer) {
  const tar = zlib.gunzipSync(gzBuffer);
  const entries = [];
  let offset = 0;
  let pendingLongName = '';

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) break;

    const nameRaw = readString(header, 0, 100);
    const mode = readOctal(header, 100, 8);
    const size = readOctal(header, 124, 12);
    const typeflag = String.fromCharCode(header[156] || 48);
    const prefix = readString(header, 345, 155);

    let name = prefix ? `${prefix}/${nameRaw}` : nameRaw;
    if (pendingLongName) { name = pendingLongName; pendingLongName = ''; }

    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;

    /* GNU 长文件名：内容是名字，真正的文件在下一个块头 */
    if (typeflag === 'L') {
      pendingLongName = tar.toString('utf8', dataStart, dataEnd).replace(/\0+$/, '');
      offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }

    entries.push({
      name,
      size,
      mode,
      type: typeflag,
      data: typeflag === '0' || typeflag === '\0' || typeflag === '0'
        ? tar.subarray(dataStart, dataEnd)
        : Buffer.alloc(0),
    });

    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }

  return entries;
}

/** 只要文件名清单 */
function listTarEntries(gzBuffer) {
  return parseTarGz(gzBuffer).map((e) => ({ name: e.name, size: e.size, type: e.type }));
}

/** 防路径穿越：任何绝对路径或 .. 都拒绝（和 wmc-zip.js 的 isUnsafeName 同一套思路） */
function isUnsafeName(name) {
  if (!name) return true;
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return true;
  const parts = name.split(/[\\/]+/);
  return parts.some((p) => p === '..');
}

/**
 * 解到目录
 * @param {Buffer} gzBuffer
 * @param {string} destDir
 * @param {{filter?:(entry)=>boolean}} [options]
 * @returns {string[]} 解出来的文件相对路径
 */
function extractTarGz(gzBuffer, destDir, options = {}) {
  const entries = parseTarGz(gzBuffer);
  const written = [];

  for (const entry of entries) {
    if (isUnsafeName(entry.name)) continue;
    if (options.filter && !options.filter(entry)) continue;

    const target = path.join(destDir, entry.name);

    if (entry.type === '5') {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data);
    /* 恢复可执行位（Windows 上无效，但跨平台时有用） */
    try { if (entry.mode & 0o100) fs.chmodSync(target, 0o755); } catch { /* 忽略 */ }
    written.push(entry.name);
  }

  return written;
}

module.exports = { parseTarGz, listTarEntries, extractTarGz, isUnsafeName };
