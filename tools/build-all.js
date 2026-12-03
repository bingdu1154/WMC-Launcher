/**
 * WMC 双版本打包脚本
 * ===========================================================================
 * [第 140 轮] 用户要求两个版本：
 *   1. 便携版：解压即用，在自己目录里生成必要文件
 *   2. 安装版：双击 -> 选目录安装 -> 桌面快捷方式（electron-builder + NSIS）
 *
 * 用法：
 *   node tools/build-all.js              两个都打
 *   node tools/build-all.js --portable   只打便携版
 *   node tools/build-all.js --installer  只打安装版
 * ===========================================================================
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const DIST = path.join(ROOT, 'dist');

const ENV = Object.assign({}, process.env, {
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
});

const args = process.argv.slice(2);
const onlyPortable = args.indexOf('--portable') >= 0;
const onlyInstaller = args.indexOf('--installer') >= 0;
const wantPortable = onlyPortable || !onlyInstaller;
const wantInstaller = onlyInstaller || !onlyPortable;

const NPM = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function run(cmd, cmdArgs, label) {
  console.log('\n>>> ' + label);
  try {
    execFileSync(cmd, cmdArgs, { cwd: ROOT, env: ENV, stdio: 'inherit', shell: process.platform === 'win32' });
    return true;
  } catch (error) {
    console.error('!!! ' + label + ' 失败：' + (error ? error.message : error));
    return false;
  }
}

function find7z() {
  const list = [
    path.join(ROOT, 'node_modules', 'electron-winstaller', 'vendor', '7z.exe'),
    path.join(ROOT, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe'),
    'C:\Program Files\7-Zip\7z.exe',
  ];
  for (const f of list) {
    try { if (fs.existsSync(f)) return f; } catch (e) { /* 继续 */ }
  }
  return '';
}

function buildPortable() {
  console.log('\n================ 便携版 ================');

  if (!run(NPM, ['electron-forge', 'package', '--platform=win32', '--arch=x64'], '打包 app 目录')) return false;

  const appDir = path.join(ROOT, 'out', 'WMC-win32-x64');
  if (!fs.existsSync(appDir)) {
    console.error('!!! 找不到 app 目录：' + appDir);
    return false;
  }

  const junkList = ['.wmc-profile', '.wmc-game', '.wmc-cache', '.wmc-tmp', 'update-pending.json'];
  for (const junk of junkList) {
    const target = path.join(appDir, junk);
    try {
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        console.log('  已清除开发机残留：' + junk);
      }
    } catch (e) {
      console.warn('  清除失败（忽略）：' + junk);
    }
  }

  const readmeLines = [
    'WMC 启动器 ' + VERSION + ' 便携版',
    '==========================================',
    '',
    '用法：',
    '  1. 把整个文件夹解压到任意位置（U 盘也行）',
    '  2. 双击 wmc.exe 启动',
    '',
    '数据位置：',
    '  .wmc-profile   启动器设置、账号、缓存',
    '  .wmc-game      游戏文件、实例、存档',
    '  这两个目录会在 wmc.exe 旁边自动生成，',
    '  整个文件夹拷走就是完整迁移，不写注册表、不碰 AppData。',
    '',
    '卸载：',
    '  直接删掉整个文件夹即可，不留残留。',
    '',
    '联机功能：',
    '  由 Terracotta 陶瓦联机 提供（AGPL-3.0-or-later）。',
    '  首次使用会提示下载其官方二进制，不打包进本程序。',
    '',
  ];
  try {
    fs.writeFileSync(path.join(appDir, 'README-Portable.txt'), readmeLines.join('\r\n'), 'utf8');
    console.log('  已写入 README-Portable.txt');
  } catch (e) {
    console.warn('  写说明失败（忽略）');
  }

  const zipName = 'WMC-Portable-' + VERSION + '.zip';
  const zipPath = path.join(DIST, zipName);
  try { fs.rmSync(zipPath, { force: true }); } catch (e) { /* 忽略 */ }

  const sevenZip = find7z();
  console.log('\n>>> 压缩 ' + zipName);

  if (sevenZip) {
    console.log('    使用 7z: ' + sevenZip);
    try {
      execFileSync(sevenZip, ['a', '-tzip', '-mx=5', zipPath, path.join(appDir, '*'), '-r'], { stdio: 'inherit' });
    } catch (e) {
      console.warn('    7z 返回非 0（多半有文件被占用），继续检查产物');
    }
  } else {
    console.warn('    没找到 7z，退回 PowerShell（兼容性差）');
    try {
      execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "Compress-Archive -Path '" + appDir + "\*' -DestinationPath '" + zipPath + "' -CompressionLevel Optimal -Force",
      ], { stdio: 'inherit' });
    } catch (e) {
      console.error('!!! 压缩失败');
      return false;
    }
  }

  if (!fs.existsSync(zipPath)) {
    console.error('!!! 压缩后没找到 ' + zipName);
    return false;
  }
  const mb = (fs.statSync(zipPath).size / 1048576).toFixed(1);
  console.log('\n便携版完成：' + zipPath + '  (' + mb + ' MB)');
  return true;
}

function buildInstaller() {
  console.log('\n================ 安装版 ================');
  if (!run(NPM, ['electron-builder', '--win', '--x64', '--config', 'electron-builder.config.js'], '生成安装包')) {
    return false;
  }

  const expected = path.join(DIST, 'WMC Setup ' + VERSION + '.exe');
  let source = expected;
  if (!fs.existsSync(source)) {
    try {
      const names = fs.readdirSync(DIST);
      for (const n of names) {
        if (/^WMC Setup .*\.exe$/i.test(n)) { source = path.join(DIST, n); break; }
      }
    } catch (e) { /* 忽略 */ }
  }
  if (!fs.existsSync(source)) {
    console.error('!!! 找不到安装包产物：' + DIST);
    return false;
  }

  const dest = path.join(DIST, 'WMC-Setup-' + VERSION + '.exe');
  if (source !== dest) {
    try { fs.rmSync(dest, { force: true }); } catch (e) { /* 忽略 */ }
    fs.copyFileSync(source, dest);
    try { fs.rmSync(source, { force: true }); } catch (e) { /* 忽略 */ }
  }
  const mb = (fs.statSync(dest).size / 1048576).toFixed(1);
  console.log('\n安装版完成：' + dest + '  (' + mb + ' MB)');
  return true;
}

console.log('WMC ' + VERSION + ' 打包');
console.log('  便携版：' + (wantPortable ? '要' : '不要'));
console.log('  安装版：' + (wantInstaller ? '要' : '不要'));

try { fs.mkdirSync(DIST, { recursive: true }); } catch (e) { /* 忽略 */ }

const results = [];
if (wantPortable) results.push(['便携版', buildPortable()]);
if (wantInstaller) results.push(['安装版', buildInstaller()]);

console.log('\n================ 结果 ================');
let allOk = true;
for (const item of results) {
  if (!item[1]) allOk = false;
  console.log('  ' + (item[1] ? 'OK ' : 'X  ') + item[0]);
}

console.log('\n产物目录：' + DIST);
try {
  for (const f of fs.readdirSync(DIST).sort()) {
    const p = path.join(DIST, f);
    if (fs.statSync(p).isFile()) {
      console.log('  ' + f + '  (' + (fs.statSync(p).size / 1048576).toFixed(1) + ' MB)');
    }
  }
} catch (e) { /* 忽略 */ }

process.exit(allOk ? 0 : 1);
