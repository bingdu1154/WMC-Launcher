/**
 * WMC 启动器 · Java 服务（主进程）—— 对标 PCL2 `PCLCS/Java.cs` + 增强
 * ===========================================================================
 * 搜索矩阵（按优先级，全部先做存在性校验再探测）：
 *   ① 启动器自带 `runtime/`（自带最优先，不动系统）
 *   ② 配置里指定的 javaPath
 *   ③ 环境变量 JAVA_HOME / JDK_HOME（支持 `;` 多值）与 PATH（where java）
 *   ④ **Windows 注册表**（PCL2 没做这一步，这是我们的增强）：
 *        HKLM\SOFTWARE\JavaSoft\Java Development Kit|Java Runtime Environment（含 WOW6432Node）
 *        HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*（DisplayName 含 JDK/JRE/OpenJDK）
 *   ⑤ 常见安装目录（PCL2 `Java.cs` L148-157 的清单 + IDEA JBR / .jdks / %LOCALAPPDATA%\Programs）
 *
 * 打分选择（不是"取最高版本"）：自带 +100 / 与需求大版本一致 +50 / 高于需求 +20 / 低于需求 -100，
 * 因为 1.21 需要 Java 21、老版本只能用 Java 8，用错版本会直接起不来。
 *
 * 自动下载：按版本需求（`javaVersion.majorVersion`）从 Adoptium 官方 API 下载，
 * 解压到 `<启动器>/runtime/jdk-<major>` —— 绝不写 Program Files、不改系统环境变量。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const http = require('./wmc-http.js');
const javaMirror = require('./wmc-java-mirror.js');

const EXE = process.platform === 'win32' ? 'java.exe' : 'java';

function runtimeRoot(launcherDir) {
  return path.join(launcherDir || process.cwd(), 'runtime');
}

/* ============================================================================
   探测
   ========================================================================== */

function probeJava(javaPath, timeoutMs = 6000) {
  try {
    if (javaPath && path.isAbsolute(javaPath) && !fs.existsSync(javaPath)) return null;
    const result = spawnSync(javaPath, ['-version'], { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' });
    const text = `${result.stderr || ''}${result.stdout || ''}`;
    if (result.error || result.status === null) return null;
    const version = (text.match(/version "([^"]+)"/) || [])[1] || '';
    const major = Number((version.match(/^(\d+)/) || [])[1]) || 0;
    const vendor = (text.match(/^(.*?)\s+(Runtime Environment|Virtual Machine|SE Runtime)/m) || [])[1]
      || (text.match(/OpenJDK|Java\(TM\)|GraalVM|Zulu|Temurin|Corretto|Microsoft/i) || [''])[0];
    const is64 = /64-Bit|64-bit|amd64|x86_64/i.test(text) || process.arch !== 'ia32';
    return { version, major, vendor: String(vendor).trim(), is64, raw: text.split('\n')[0] || '' };
  } catch {
    return null;
  }
}

function javaOnPath() {
  try {
    const result = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['java'], {
      timeout: 5000, windowsHide: true, encoding: 'utf8',
    });
    const first = String(result.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    return first && fs.existsSync(first) ? first : '';
  } catch {
    return '';
  }
}

/** 读注册表：解析 `名称    REG_SZ    值` 形式 */
function regQuery(key, valueName = '') {
  if (process.platform !== 'win32') return [];
  try {
    const args = valueName ? ['query', key, '/v', valueName] : ['query', key, '/s'];
    const result = spawnSync('reg', args, { timeout: 6000, windowsHide: true, encoding: 'utf8' });
    if (result.status !== 0) return [];
    const values = [];
    for (const line of String(result.stdout || '').split(/\r?\n/)) {
      const matched = line.match(/^\s{4}(\S[^\s]*)\s+REG_SZ\s+(.+?)\s*$/);
      if (matched) values.push({ name: matched[1], value: matched[2] });
    }
    return values;
  } catch {
    return [];
  }
}

/** ④ 注册表搜索（Windows 增强；PCL2 未做） */
function javaFromRegistry() {
  const found = [];
  if (process.platform !== 'win32') return found;

  const roots = [
    'HKLM\\SOFTWARE\\JavaSoft\\Java Development Kit',
    'HKLM\\SOFTWARE\\JavaSoft\\Java Runtime Environment',
    'HKLM\\SOFTWARE\\WOW6432Node\\JavaSoft\\Java Development Kit',
    'HKLM\\SOFTWARE\\WOW6432Node\\JavaSoft\\Java Runtime Environment',
    'HKCU\\SOFTWARE\\JavaSoft\\Java Development Kit',
    'HKCU\\SOFTWARE\\JavaSoft\\Java Runtime Environment',
  ];
  for (const root of roots) {
    const list = spawnSync('reg', ['query', root], { timeout: 6000, windowsHide: true, encoding: 'utf8' });
    const keys = String(list.stdout || '').split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith(`${root}\\`));
    for (const key of keys) {
      for (const row of regQuery(key, 'JavaHome')) {
        found.push({ path: path.join(row.value, 'bin', EXE), source: 'registry', sourceLabel: `注册表（${path.basename(key)}）` });
      }
    }
  }

  const uninstallRoots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  for (const root of uninstallRoots) {
    const list = spawnSync('reg', ['query', root, '/s'], { timeout: 8000, windowsHide: true, encoding: 'utf8' });
    for (const block of String(list.stdout || '').split(/\r?\n\r?\n/)) {
      if (!/DisplayName\s+REG_SZ\s+.*(JDK|JRE|OpenJDK|Temurin|Corretto|Zulu|GraalVM)/i.test(block)) continue;
      const location = (block.match(/InstallLocation\s+REG_SZ\s+(.+?)\s*$/m) || [])[1];
      if (!location) continue;
      found.push({
        path: path.join(location.replace(/^"|"$/g, '').trim(), 'bin', EXE),
        source: 'registry-uninstall', sourceLabel: '注册表（安装记录）',
      });
    }
  }
  return found;
}

/** ⑤ 常见目录（对标 PCL2 Java.cs L148-157 + 增强） */
function javaFromCommonDirs() {
  const found = [];
  const push = (dir, label) => { if (dir) found.push({ path: path.join(dir, 'bin', EXE), source: 'common', sourceLabel: label }); };
  const env = process.env;

  if (process.platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || '';
    const userProfile = env.USERPROFILE || '';

    push(path.join(pf86, 'Minecraft Launcher', 'runtime'), 'Minecraft 官方启动器运行时');
    for (const name of ['java', 'Eclipse Adoptium', 'Amazon Corretto', 'Zulu', 'Microsoft']) {
      const root = path.join(pf, name);
      try {
        if (!fs.existsSync(root)) continue;
        for (const sub of fs.readdirSync(root)) {
          push(path.join(root, sub), `常见目录（${name}）`);
          try {
            for (const sub2 of fs.readdirSync(path.join(root, sub))) push(path.join(root, sub, sub2), `常见目录（${name}）`);
          } catch { /* 非目录 */ }
        }
      } catch { /* 忽略 */ }
    }
    for (const root of [
      local ? path.join(local, 'Programs') : '',
      userProfile ? path.join(userProfile, '.jdks') : '',
      userProfile ? path.join(userProfile, 'scoop', 'apps') : '',
      'C:\\Program Files\\JetBrains',
    ].filter(Boolean)) {
      try {
        for (const sub of fs.readdirSync(root)) {
          push(path.join(root, sub), `常见目录（${path.basename(root)}）`);
          push(path.join(root, sub, 'jbr'), 'JetBrains 自带 JBR');
          try { for (const sub2 of fs.readdirSync(path.join(root, sub))) push(path.join(root, sub, sub2), '用户级安装'); } catch { /* 忽略 */ }
        }
      } catch { /* 忽略 */ }
    }
  } else {
    for (const root of ['/usr/lib/jvm', '/Library/Java/JavaVirtualMachines', '/opt/java']) {
      try {
        for (const sub of fs.readdirSync(root)) {
          push(path.join(root, sub), '系统目录');
          push(path.join(root, sub, 'Contents', 'Home'), '系统目录（macOS）');
        }
      } catch { /* 忽略 */ }
    }
  }
  return found;
}

/* ============================================================================
   搜索 + 打分
   ========================================================================== */

function scoreOf(item, needMajor) {
  let score = 0;
  if (item.bundled) score += 100;
  if (needMajor && item.major === needMajor) score += 50;
  else if (needMajor && item.major > needMajor) score += 20;
  else if (needMajor && item.major < needMajor) score -= 100;
  if (item.is64) score += 5;
  if (item.source === 'config') score += 30;
  if (item.source === 'runtime') score += 20;
  score += Math.min(item.major || 0, 30);
  return score;
}

/**
 * 列出可用 Java（可按需求大版本排序）
 * @param {{launcherDir:string, configJavaPath?:string, needMajor?:number, refresh?:boolean}} params
 */
function listJava(params = {}) {
  const launcherDir = params.launcherDir || process.cwd();
  const needMajor = Number(params.needMajor) || 0;
  const candidates = [];
  const seen = new Set();
  const push = (p, source, sourceLabel) => {
    if (!p) return;
    const normalized = path.normalize(String(p));
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ path: normalized, source, sourceLabel });
  };

  const runtimeDir = runtimeRoot(launcherDir);
  try {
    for (const name of fs.readdirSync(runtimeDir)) {
      push(path.join(runtimeDir, name, 'bin', EXE), 'runtime', '启动器自带运行时');
      push(path.join(runtimeDir, name, 'Contents', 'Home', 'bin', EXE), 'runtime', '启动器自带运行时');
    }
  } catch { /* 目录不存在 */ }

  push(params.configJavaPath, 'config', '启动器配置');
  for (const key of ['JAVA_HOME', 'JDK_HOME']) {
    const value = process.env[key];
    if (!value) continue;
    for (const part of String(value).split(';').map((s) => s.trim()).filter(Boolean)) {
      push(path.join(part, 'bin', EXE), 'env', key);
    }
  }
  push(javaOnPath(), 'path', '系统 PATH');
  for (const row of javaFromRegistry()) push(row.path, row.source, row.sourceLabel);
  for (const row of javaFromCommonDirs()) push(row.path, row.source, row.sourceLabel);

  const items = [];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate.path)) continue;
    const probe = probeJava(candidate.path);
    if (!probe) continue;
    const item = {
      name: `Java ${probe.major || probe.version}`,
      path: candidate.path,
      version: probe.version,
      major: probe.major,
      vendor: probe.vendor || '未知',
      is64: probe.is64,
      source: candidate.source,
      sourceLabel: candidate.sourceLabel,
      usable: probe.major >= 8,
      bundled: candidate.source === 'runtime',
    };
    item.score = scoreOf(item, needMajor);
    item.match = !needMajor ? 'unknown' : (item.major === needMajor ? 'exact' : (item.major > needMajor ? 'newer' : 'older'));
    items.push(item);
  }
  items.sort((a, b) => b.score - a.score);

  return {
    items,
    count: items.length,
    runtimeDir,
    bundled: items.filter((i) => i.bundled).length,
    needMajor,
    best: items[0] || null,
    search: {
      candidates: candidates.length,
      runtime: items.filter((i) => i.source === 'runtime').length,
      config: items.filter((i) => i.source === 'config').length,
      env: items.filter((i) => i.source === 'env' || i.source === 'path').length,
      registry: items.filter((i) => String(i.source).startsWith('registry')).length,
      common: items.filter((i) => i.source === 'common').length,
    },
    note: items.length
      ? (needMajor && !items.some((i) => i.major >= needMajor)
        ? `没有找到满足 Java ${needMajor} 的运行时（当前最高 Java ${Math.max(...items.map((i) => i.major))}）`
        : '')
      : '没有检测到 Java。可以自动下载到启动器的 runtime 目录（不会写入系统目录）',
  };
}

/** 按需求挑一个可用的 Java（找不到返回 null，调用方据此弹「自动下载」） */
function resolveJava(params = {}) {
  const report = listJava(params);
  const needMajor = Number(params.needMajor) || 0;
  const usable = needMajor ? report.items.filter((i) => i.major >= needMajor) : report.items;
  return { java: usable[0] || null, report };
}

/* ============================================================================
   下载（Adoptium → 解压到 <启动器>/runtime/jdk-<major>）
   ========================================================================== */

function adoptiumPlatform() {
  const arch = process.arch === 'x64' ? 'x64' : (process.arch === 'arm64' ? 'aarch64' : 'x86');
  if (process.platform === 'win32') return { os: 'windows', arch, archive: 'zip', exe: 'java.exe' };
  if (process.platform === 'darwin') return { os: 'mac', arch, archive: 'tar.gz', exe: 'java' };
  return { os: 'linux', arch, archive: 'tar.gz', exe: 'java' };
}

function extractArchive(archivePath, targetDir, onProgress) {
  fs.mkdirSync(targetDir, { recursive: true });
  const lower = archivePath.toLowerCase();
  if (lower.endsWith('.zip')) {
    const tar = spawnSync('tar', ['-xf', archivePath, '-C', targetDir], { windowsHide: true, encoding: 'utf8' });
    if (tar.status === 0) return { method: 'tar', ok: true };
    const { ZipReader } = require('./wmc-zip.js');
    const zip = ZipReader.open(archivePath);
    return { method: 'wmc-zip', ok: true, ...zip.extractTo(targetDir, { onProgress }) };
  }
  const tar = spawnSync('tar', ['-xzf', archivePath, '-C', targetDir], { windowsHide: true, encoding: 'utf8' });
  if (tar.status === 0) return { method: 'tar', ok: true };
  throw new Error('解压失败：系统 tar 不可用，且该格式没有备用解压器');
}

/**
 * 下载 JDK 到启动器 runtime（按版本需求）
 * @param {{major?:number, launcherDir:string, onProgress?:Function, force?:boolean}} params
 */
async function downloadJava(params = {}) {
  const launcherDir = params.launcherDir || process.cwd();
  const major = Number(params.major) || 21;
  const platform = adoptiumPlatform();
  const runtimeDir = runtimeRoot(launcherDir);
  const targetName = `jdk-${major}`;
  const targetDir = path.join(runtimeDir, targetName);
  const exePath = path.join(targetDir, 'bin', platform.exe);
  const macExePath = path.join(targetDir, 'Contents', 'Home', 'bin', platform.exe);
  const notify = (payload) => params.onProgress?.(payload);

  if (!params.force && (fs.existsSync(exePath) || fs.existsSync(macExePath))) {
    const exists = fs.existsSync(exePath) ? exePath : macExePath;
    const probe = probeJava(exists);
    return {
      ok: true, skipped: true, javaPath: exists, major: probe?.major || major,
      version: probe?.version || '', vendor: probe?.vendor || '', dir: targetDir,
      note: '启动器 runtime 里已经有这个版本了',
    };
  }

  /* ★ 第 139 轮：改用国内镜像（清华 / 华为云），官方 GitHub 垫底
     原来直连 GitHub 实测 40 KB/s，205 MB 要 85 分钟；
     走清华实测 37 MB/s，几秒就完。详见 main/wmc-java-mirror.js 顶部。 */
  notify({ stage: 'resolve', progress: 0, message: `正在查询 Java ${major} 的下载信息…` });

  const pkg = await javaMirror.resolvePackage(major, platform);
  if (!pkg.ok) throw new Error(`查不到 Java ${major} 的下载信息：${pkg.reason}`);

  const downloadDir = path.join(runtimeDir, '.download');
  fs.mkdirSync(downloadDir, { recursive: true });
  const archivePath = path.join(downloadDir, `jdk-${major}.${platform.archive === 'zip' ? 'zip' : 'tar.gz'}`);

  /* 候选源：镜像在前，官方垫底。逐个试，下完用官方 sha256 校验 */
  const sources = javaMirror.candidateUrls(major, platform, pkg.name, pkg.officialUrl);
  const sizeMb = pkg.size ? (pkg.size / 1048576).toFixed(0) : '?';

  let downloaded = null;
  const tried = [];
  for (const src of sources) {
    notify({
      stage: 'download', progress: 0, source: src.id, sourceLabel: src.label,
      message: `正在从 ${src.label} 下载 Java ${major}（${sizeMb} MB）…`,
    });
    let lastPct = 0;
    try {
      const got = await http.downloadResilient(src.url, archivePath, {
        timeoutMs: 15 * 60 * 1000,
        preferMirror: false,          /* 这里已经在用我们自己的候选列表 */
        singleSource: true,           /* 别让它再去改写 URL */
        retries: 1,                   /* 换源比同源重试划算 */
        minSize: 10 * 1024 * 1024,
        /* ★ 镜像站要「老实」的 UA：清华的反代会把带 AppleWebKit/Chrome 的
           浏览器 UA 当盗链，直接 403。官方 GitHub 用默认 UA 即可。 */
        headers: src.id === 'official' ? undefined : { 'user-agent': 'WMC-Launcher/1.0' },
        onProgress: (payload) => {
          const pct = Number(payload?.progress || 0);
          /* 每 2% 才推一次，避免刷屏 */
          if (pct - lastPct >= 0.02 || pct >= 1) {
            lastPct = pct;
            notify({
              stage: 'download', progress: pct,
              receivedBytes: payload.receivedBytes, totalBytes: payload.totalBytes,
              source: src.id, sourceLabel: src.label,
              message: `正在从 ${src.label} 下载 Java ${major}（${sizeMb} MB）… ${(pct * 100).toFixed(0)}%`,
            });
          }
        },
      });

      /* 有官方 sha256 就验，确保镜像给的是同一个文件 */
      if (pkg.sha256) {
        notify({ stage: 'verify', progress: 0.96, message: '正在校验文件完整性…' });
        const v = http.verifyFile(archivePath, { sha256: pkg.sha256, size: pkg.size || undefined });
        if (!v.ok) {
          tried.push(`${src.label} 校验失败`);
          try { fs.rmSync(archivePath, { force: true }); } catch { /* 忽略 */ }
          continue;
        }
      }
      downloaded = got;
      downloaded.source = src.label;
      break;
    } catch (error) {
      tried.push(`${src.label}: ${String(error?.message || error).slice(0, 60)}`);
      try { fs.rmSync(archivePath, { force: true }); } catch { /* 忽略 */ }
    }
  }

  if (!downloaded) {
    throw new Error(`Java ${major} 下载失败，所有源都试过了（${tried.join('；')}）`);
  }

  notify({ stage: 'extract', progress: 0.98, message: '正在解压到启动器 runtime 目录…' });
  fs.rmSync(targetDir, { recursive: true, force: true });
  const extracted = extractArchive(archivePath, targetDir, (payload) => notify({
    stage: 'extract', progress: 0.98, message: `解压中 ${payload?.name || ''}`.trim(),
  }));
  fs.rmSync(archivePath, { force: true });

  // 有些发行版会多套一层目录，把内层提上来
  let finalExe = fs.existsSync(exePath) ? exePath : macExePath;
  if (!fs.existsSync(finalExe)) {
    try {
      const inner = fs.readdirSync(targetDir).map((n) => path.join(targetDir, n)).find((p) => fs.statSync(p).isDirectory());
      if (inner && fs.existsSync(path.join(inner, 'bin', platform.exe))) {
        for (const entry of fs.readdirSync(inner)) fs.renameSync(path.join(inner, entry), path.join(targetDir, entry));
        fs.rmSync(inner, { recursive: true, force: true });
        finalExe = path.join(targetDir, 'bin', platform.exe);
      }
    } catch { /* 忽略 */ }
  }
  if (!fs.existsSync(finalExe)) throw new Error('解压完成但没找到 java 可执行文件（压缩包结构可能变了）');

  const probe = probeJava(finalExe);
  notify({ stage: 'done', progress: 1, message: `Java ${probe?.major || major} 已就绪（启动器自带，未写入系统）` });
  return {
    ok: true, skipped: false, javaPath: finalExe, major: probe?.major || major,
    version: probe?.version || '', vendor: probe?.vendor || '', dir: targetDir,
    sizeBytes: downloaded.sizeBytes, extracted,
    note: '已下载到启动器目录下的 runtime/，不写 Program Files、不改系统环境变量',
  };
}

module.exports = {
  listJava, resolveJava, downloadJava, probeJava, javaOnPath, javaFromRegistry, javaFromCommonDirs,
  runtimeRoot, adoptiumPlatform, extractArchive, scoreOf,
};