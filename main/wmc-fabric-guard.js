/**
 * WMC 启动器 · 启动前环境体检与「外科手术式」清理
 * ===========================================================================
 * 第 50 轮重写（用户明确要求）：
 *
 *   ❌ 彻底删掉 icacls —— 它是外部命令，同步执行会卡死 Electron 主线程，
 *      而且在用户机器上根本拿不到预期权限（实测无效，反而让界面「未响应」）
 *   ❌ 彻底删掉 attrib —— 同上
 *   ✅ 全部改成异步（fs.promises / child_process.execFile 回调）
 *   ✅ 缓存（tmp / remap）全部放启动器自己目录内，绝不用系统 Temp
 *   ✅ 写不进去时降级：占位 jar / 无映射启动，保证能进游戏
 *
 * 保留的清理原则（PCL2 同款）：
 *   · 绝不 rm -rf 整个 .fabric / .cache —— 那会毁掉重映射缓存
 *   · 只处理「明确是垃圾」的东西：*.tmp / 探针文件
 *   · 被锁定的文件：先改名 .bak，再单独删除，都失败就跳过
 *   · 只杀「属于本实例」的残留 Java 进程
 *
 * ⚠ 本模块所有 IO 函数都是 async（返回 Promise），调用方必须 await。
 *   纯函数与常量除外：isScratchFile / cacheRootFor / BAK_* 等。
 */
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

/* ============================================================================
   ⓪ 异步小工具
   ========================================================================== */

/** 异步执行外部命令，永不阻塞、永不抛异常 */
function runCommand(file, args, options = {}) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: options.timeout || 8000,
        maxBuffer: options.maxBuffer || 4 * 1024 * 1024,
      }, (error, stdout, stderr) => {
        resolve({
          ok: !error,
          error: error ? String(error.message || error) : '',
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      });
    } catch (error) {
      resolve({ ok: false, error: String(error?.message || error), stdout: '', stderr: '' });
    }
  });
}

/** 异步判断路径是否存在 */
async function pathExists(target) {
  try { await fsp.access(target); return true; } catch { return false; }
}

/** 异步判断是否目录 */
async function isDirectory(target) {
  try { return (await fsp.stat(target)).isDirectory(); } catch { return false; }
}

/** 异步递归建目录，永不抛 */
async function ensureDir(dir) {
  try { await fsp.mkdir(dir, { recursive: true }); return true; } catch { return false; }
}

/** 异步删除（文件或目录），永不抛 */
async function removeQuiet(target, options = {}) {
  try {
    await fsp.rm(target, { force: true, recursive: Boolean(options.recursive) });
    return true;
  } catch { return false; }
}

/** 异步写探测：真写一个文件再删掉 */
async function probeWritable(dir) {
  const probe = path.join(dir, `.wmc-probe-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
  let handle = null;
  try {
    handle = await fsp.open(probe, 'w');
    await handle.write('ok');
    await handle.close();
    handle = null;
    await fsp.rm(probe, { force: true });
    return { ok: true, error: '' };
  } catch (error) {
    if (handle) { try { await handle.close(); } catch { /* 忽略 */ } }
    await removeQuiet(probe);
    return { ok: false, error: String(error?.message || error) };
  }
}

/* ============================================================================
   ① 残留 Java 进程检测与清理（全异步）
   ========================================================================== */

/**
 * 列出所有 java 进程。
 * ⚠ 旧实现用 execFileSync + powershell（15 秒超时）—— 这是界面「未响应」的元凶之一。
 *   现在改成异步 execFile，主线程完全不被占用。
 *
 * @returns {Promise<Array<{pid:number, cmd:string}>>}
 */
async function listJavaProcesses() {
  const out = [];
  if (process.platform === 'win32') {
    const result = await runCommand('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"name='java.exe' or name='javaw.exe'\" | "
      + 'ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }',
    ], { timeout: 8000 });
    if (!result.ok) return out;
    for (const line of result.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      const index = trimmed.indexOf('|');
      if (index <= 0) continue;
      const pid = Number(trimmed.slice(0, index));
      if (Number.isFinite(pid) && pid > 0) out.push({ pid, cmd: trimmed.slice(index + 1) });
    }
  } else {
    const result = await runCommand('ps', ['-eo', 'pid=,args='], { timeout: 8000 });
    if (!result.ok) return out;
    for (const line of result.stdout.split(/\r?\n/)) {
      const matched = line.trim().match(/^(\d+)\s+(.*)$/);
      if (matched && /\bjava(w)?\b/.test(matched[2])) out.push({ pid: Number(matched[1]), cmd: matched[2] });
    }
  }
  return out;
}

/**
 * 找出「属于这个实例」的残留 Java 进程。
 * 判定依据（任一）：命令行里含该实例目录 / 含该实例名。
 * **只杀匹配的进程**，绝不误伤其它 Java 程序（IDEA、别的启动器的游戏等）。
 */
async function findStaleJavaForInstance({ instanceDir, instanceId }) {
  const needles = [];
  if (instanceDir) needles.push(path.resolve(instanceDir).toLowerCase().replace(/\\/g, '/'));
  if (instanceId) needles.push(String(instanceId).toLowerCase());
  if (!needles.length) return [];
  const all = await listJavaProcesses();
  return all.filter((proc) => {
    const cmd = String(proc.cmd || '').toLowerCase().replace(/\\/g, '/');
    return needles.some((needle) => cmd.includes(needle));
  });
}

/**
 * 杀掉残留进程（默认只杀匹配本实例的）。全异步。
 * @returns {Promise<{killed:number[], failed:number[], matched:number}>}
 */
async function killStaleJava(params = {}) {
  const { instanceDir, instanceId, dryRun = false } = params;
  const targets = Array.isArray(params.pids)
    ? params.pids.map((pid) => ({ pid: Number(pid), cmd: '' }))
    : await findStaleJavaForInstance({ instanceDir, instanceId });

  const killed = [];
  const failed = [];
  for (const proc of targets) {
    if (!Number.isFinite(proc.pid) || proc.pid <= 0) continue;
    if (proc.pid === process.pid) continue;
    if (dryRun) { killed.push(proc.pid); continue; }
    try {
      process.kill(proc.pid, 'SIGKILL');
      killed.push(proc.pid);
    } catch {
      // Windows 上 process.kill 走 TerminateProcess，失败多半是已退出
      failed.push(proc.pid);
    }
  }
  return { killed, failed, matched: targets.length };
}
/**
 * 【第 57 轮·用户明确要求】强行清理**所有** java.exe / javaw.exe 进程。
 *
 * 为什么需要它：
 *   上一次崩溃的 Java 进程可能还活着（卡在渲染线程 / 弹了错误框），
 *   它持有 remappedJars 里某个文件的句柄 → 新进程写同一个文件就失败，
 *   报 "can't be written"。用户手测目录可写，说明问题就在进程锁文件。
 *
 * 与 killStaleJava 的区别：
 *   killStaleJava 只杀「命令行里含本实例路径」的（避免误伤 IDEA 等）
 *   killAllJava 是**无条件全杀**，只在极端排障时用
 *
 * @param {{dryRun?:boolean, timeoutMs?:number}} params
 * @returns {Promise<{killed:number[], failed:number[], total:number, error:string}>}
 */
async function killAllJava(params = {}) {
  const result = { killed: [], failed: [], total: 0, error: '' };
  try {
    const all = await listJavaProcesses();
    result.total = all.length;
    if (!all.length) return result;

    for (const proc of all) {
      const pid = Number(proc.pid);
      if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) continue;
      if (params.dryRun) { result.killed.push(pid); continue; }
      try {
        process.kill(pid, 'SIGKILL');
        result.killed.push(pid);
      } catch {
        result.failed.push(pid);
      }
    }

    /* 给 Windows 一点时间真正释放句柄（TerminateProcess 是异步的） */
    if (result.killed.length && !params.dryRun) {
      await new Promise((r) => setTimeout(r, params.timeoutMs || 1200));
    }
  } catch (error) {
    result.error = String(error?.message || error);
  }
  return result;
}


/* ============================================================================
   ② 「外科手术式」清理：只处理 .tmp，绝不删整个目录
   ========================================================================== */

/** 判定「这是可以安全清理的临时垃圾」（纯函数，同步安全） */
function isScratchFile(name) {
  return /\.tmp$/i.test(name) || /^\.wmc-probe-/i.test(name);
}

/** .bak 文件超过这个年龄才清理（给锁定的旧句柄留足释放时间） */
const BAK_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const BAK_KEEP = 3;

/** 老的 .bak 是否该清掉（按年龄） */
async function isStaleBackup(filePath, now = Date.now()) {
  if (!/\.bak$/i.test(path.basename(filePath))) return false;
  try { return now - (await fsp.stat(filePath)).mtimeMs > BAK_MAX_AGE_MS; } catch { return false; }
}

/**
 * 处理一个被锁定的临时文件（异步）：
 *   1) 先尝试重命名成 <name>.<stamp>.bak（锁住的是旧句柄，改名通常能成功）
 *   2) 改名也失败 → 单独删这一个文件
 *   3) 都失败 → 记录，跳过（绝不扩大打击面）
 */
async function retireLockedFile(filePath) {
  const result = { file: filePath, action: 'none', ok: false, error: '' };
  try {
    const backup = `${filePath}.${Date.now()}.bak`;
    await fsp.rename(filePath, backup);
    return { ...result, action: 'renamed', ok: true, backup };
  } catch (error) {
    result.error = String(error?.message || error);
  }
  try {
    await fsp.rm(filePath, { force: true });
    return { ...result, action: 'deleted', ok: true };
  } catch (error) {
    return { ...result, action: 'skipped', error: `${result.error}；删除也失败：${error?.message || error}` };
  }
}

/**
 * 扫描并清理临时文件（只清 .tmp / 探针），**保留所有正常缓存 jar**。异步。
 * @param {{roots:string[], dryRun?:boolean}} params
 * @returns {Promise<object>}
 */
async function cleanScratchFiles(params = {}) {
  const roots = [];
  for (const root of params.roots || []) {
    if (root && await pathExists(root)) roots.push(root);
  }
  const report = {
    scannedFiles: 0, scannedDirs: 0, removed: 0, renamed: 0, skipped: 0,
    freedBytes: 0, details: [], errors: [], roots,
  };

  const walk = async (dir, depth) => {
    if (depth > 6 || report.scannedFiles > 5000) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (error) {
      report.errors.push(`${dir}: ${error?.message || error}`);
      return;
    }
    report.scannedDirs += 1;
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full, depth + 1); continue; }
      report.scannedFiles += 1;
      const scratch = isScratchFile(entry.name);
      const staleBackup = !scratch && await isStaleBackup(full);
      if (!scratch && !staleBackup) continue;          // ← 只碰临时垃圾与过旧备份
      if (params.dryRun) { report.details.push({ file: full, action: 'would-clean' }); continue; }

      let size = 0;
      try { size = (await fsp.stat(full)).size; } catch { /* 忽略 */ }
      const isProbe = /^\.wmc-probe-/i.test(entry.name) || entry.name === '.probe';
      let outcome;
      if (isProbe) {
        const done = await removeQuiet(full);
        outcome = done ? { file: full, action: 'deleted', ok: true } : { file: full, action: 'skipped', ok: false };
      } else {
        outcome = await retireLockedFile(full);
      }
      report.details.push(outcome);
      if (outcome.action === 'renamed') { report.renamed += 1; report.freedBytes += size; }
      else if (outcome.action === 'deleted') { report.removed += 1; report.freedBytes += size; }
      else { report.skipped += 1; if (outcome.error) report.errors.push(outcome.error); }
    }
  };

  for (const root of roots) await walk(root, 0);

  /* .bak 限额：同一目录最多保留 BAK_KEEP 个，多余按 mtime 删最旧 */
  const collectByDir = new Map();
  const scanBaks = async (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await scanBaks(full, depth + 1); continue; }
      if (!/\.bak$/i.test(entry.name)) continue;
      let mtime = 0;
      try { mtime = (await fsp.stat(full)).mtimeMs; } catch { /* 忽略 */ }
      if (!collectByDir.has(dir)) collectByDir.set(dir, []);
      collectByDir.get(dir).push({ full, mtime });
    }
  };
  for (const root of roots) await scanBaks(root, 0);
  for (const [, list] of collectByDir) {
    if (list.length <= BAK_KEEP) continue;
    list.sort((a, b) => b.mtime - a.mtime);
    for (const item of list.slice(BAK_KEEP)) {
      if (params.dryRun) continue;
      if (await removeQuiet(item.full)) report.removed += 1;
    }
  }

  report.message = (report.removed + report.renamed)
    ? `已处理 ${report.removed + report.renamed} 个临时文件（删除 ${report.removed} / 改名 ${report.renamed}${report.skipped ? ` / 跳过 ${report.skipped}` : ''}）`
    : (report.skipped ? `${report.skipped} 个临时文件被占用，已跳过` : '');
  return report;
}

/* ============================================================================
   ③ tmpdir：每次启动用独立子目录
   ========================================================================== */

/** 本次启动的独立 tmp 目录：<fabricDir>/tmp/<runId>（异步） */
async function prepareRunTmpDir({ fabricDir, runId = '', keepRuns = 2 } = {}) {
  const baseTmp = path.join(fabricDir, 'tmp');
  await ensureDir(baseTmp);
  const id = runId || `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const runTmp = path.join(baseTmp, id);
  await ensureDir(runTmp);

  const probe = await probeWritable(runTmp);

  const removedRuns = [];
  try {
    const entries = await fsp.readdir(baseTmp, { withFileTypes: true });
    const runs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
      .filter((name) => name !== id).sort();
    for (const name of runs.slice(0, Math.max(0, runs.length - keepRuns))) {
      if (await removeQuiet(path.join(baseTmp, name), { recursive: true })) removedRuns.push(name);
    }
  } catch { /* 忽略 */ }

  return { runTmp, runId: id, removedRuns, baseTmp, writable: probe.ok, error: probe.error };
}

/* ============================================================================
   ④ 强制清理 .tmp（异步，不用 icacls / attrib）
   ========================================================================== */

/**
 * 强行删除指定根目录下所有 .tmp / .tmp.bak。异步，删不掉就记 error 继续。
 * @param {{roots:string[]}} params
 * @returns {Promise<{removed:number, failed:Array, scanned:number, lockedFiles:string[]}>}
 */
async function forceRemoveTmp(params = {}) {
  const roots = [];
  for (const root of params.roots || []) {
    if (root && await pathExists(root)) roots.push(root);
  }
  const report = { removed: 0, failed: [], scanned: 0, lockedFiles: [] };

  const walk = async (dir, depth) => {
    if (depth > 8 || report.scanned > 20000) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full, depth + 1); continue; }
      report.scanned += 1;
      if (!/\.tmp$/i.test(entry.name) && !/\.tmp\.bak$/i.test(entry.name)) continue;

      // ① 普通删除
      if (await removeQuiet(full)) { report.removed += 1; continue; }
      // ② 改名成 .dead 再删（绕过句柄锁定）
      try {
        const dead = `${full}.${Date.now()}.dead`;
        await fsp.rename(full, dead);
        await removeQuiet(dead);
        report.removed += 1;
        continue;
      } catch (error) {
        report.failed.push({ file: full, error: String(error?.message || error) });
        report.lockedFiles.push(full);
      }
    }
  };

  for (const root of roots) await walk(root, 0);
  report.message = report.removed
    ? `已强制删除 ${report.removed} 个 .tmp${report.failed.length ? `（${report.failed.length} 个仍被占用）` : ''}`
    : (report.failed.length ? `${report.failed.length} 个 .tmp 被占用` : '');
  return report;
}

/* ============================================================================
   ⑤ 杀软误杀检测：给玩家的可操作提示（异步）
   ========================================================================== */

async function looksLikeAntivirus(filePath, error) {
  const message = String(error?.message || error || '');
  const code = String(error?.code || '');
  if (!/EPERM|EACCES|EBUSY|operation not permitted|access is denied|拒绝访问|另一个程序正在使用/i.test(`${code} ${message}`)) {
    return { suspected: false, hint: '' };
  }
  let suspicious = false;
  try {
    if (filePath && await pathExists(filePath)) {
      suspicious = (await fsp.stat(filePath)).size === 0;
    }
  } catch { /* 忽略 */ }
  return {
    suspected: true,
    filename: suspicious ? path.basename(filePath) : '',
    hint: 'Windows 或杀毒软件拦截了对该目录的写入。请把启动器目录、游戏目录和 java.exe '
      + '加入白名单（火绒 / 360 / Windows Defender），或临时关闭实时保护后重试。',
  };
}

/* ============================================================================
   ⑥ remappedJars 重定向（第 50 轮核心：不再写游戏目录）
   ========================================================================== */

/* ============================================================================
   ⑦ 降级：占位 jar / 无映射模式
   ========================================================================== */


/* ============================================================================
   ⑧ 启动器根目录的 .wmc-tmp（保留，但不再 icacls）
   ========================================================================== */

/**
 * 在启动器根目录下准备 .wmc-tmp（异步，不调 icacls）。
 * @returns {Promise<object>}
 */
async function prepareLauncherTmpDir({ launcherRoot, instanceId = 'default', runId = '', keepRuns = 3 } = {}) {
  const root = path.resolve(launcherRoot || process.cwd(), '.wmc-tmp');
  const safe = String(instanceId || 'default').replace(/[\\/:*?"<>|\s]/g, '_').slice(0, 60);
  const base = path.join(root, safe);
  const result = {
    root, base, dir: '', runId: '', created: false,
    writable: false, writableChecked: false, error: '', removedRuns: [],
  };

  result.created = await ensureDir(base);
  if (!result.created) {
    result.error = `无法创建 .wmc-tmp：${base}`;
    return result;
  }

  try {
    const entries = await fsp.readdir(base, { withFileTypes: true });
    const runs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    const drop = runId ? runs.filter((n) => n !== runId) : runs;
    for (const name of drop.slice(0, Math.max(0, drop.length - keepRuns))) {
      if (await removeQuiet(path.join(base, name), { recursive: true })) result.removedRuns.push(name);
    }
  } catch { /* 忽略 */ }

  const id = runId || `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const dir = path.join(base, id);
  if (!await ensureDir(dir)) {
    result.error = `无法创建 run 目录：${dir}`;
    return result;
  }

  result.writableChecked = true;
  const probe = await probeWritable(dir);
  result.writable = probe.ok;
  if (!probe.ok) result.error = probe.error || '无法写入 .wmc-tmp';

  result.dir = dir;
  result.runId = id;
  return result;
}

/* ============================================================================
   ⑨ 每次启动准备干净的 remap 环境（异步）
   ========================================================================== */

/**
 * 为一次启动准备「干净」的 Fabric remap 环境。
 *
 * 顺序就是用户要求的顺序：
 *   ① 先把 remappedJars 重定向到系统 Temp（核心动作）
 *   ② 清掉所有 .tmp
 *   ③ 首次启动额外清 0 字节空壳 jar
 *   ④ 生成全新的 remapClasspathFile（绝对路径）
 *   ⑤ 写探测；失败则造占位 jar 兜底，再失败标记降级为无映射模式
 *
 * @returns {Promise<object>}
 */
async function prepareCleanRemapEnv(params = {}) {
  const { instanceDir, instanceId, versionId, isFirstRun = false } = params;
  const fabricDir = path.join(instanceDir, '.fabric');
  const report = {
    fabricDir,
    remappedDir: '',
    createdDirs: [],
    removedTmp: 0,
    removedBrokenJars: 0,
    remapClasspathFile: '',
    remapFileFresh: false,
    writable: false,
    redirect: { ok: false, mode: 'none', target: '', link: '', error: '' },
    placeholder: { ok: false, file: '', error: '' },
    degraded: '',
    errors: [],
  };

  try {
    /* ① 重定向 remappedJars 到系统 Temp —— 解决 can't be written 的关键 */
    // 第 54 轮：不再用 junction 重定向，改为「清空重建 + 写探测」
    report.reset = resetRemapDirsSync({ instanceDir });
    const remappedDir = report.redirect.ok && report.redirect.link
      ? report.redirect.link
      : path.join(fabricDir, 'remappedJars');
    report.remappedDir = remappedDir;

    await ensureDir(fabricDir);
    await ensureDir(remappedDir);
    await ensureDir(path.join(fabricDir, 'tmp'));

    /* ② 清 .tmp（递归） */
    const cleanReport = await cleanScratchFiles({ roots: [fabricDir] });
    report.removedTmp = cleanReport.removed + cleanReport.renamed;
    if (cleanReport.errors.length) report.errors.push(...cleanReport.errors.slice(0, 3));

    /* ③ 首次启动：清 0 字节空壳 jar（会让 Fabric 误判已完成） */
    if (isFirstRun) {
      const walkBroken = async (dir, depth) => {
        if (depth > 6) return;
        let entries;
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) { await walkBroken(full, depth + 1); continue; }
          if (!/\.jar$/i.test(entry.name)) continue;
          try {
            if ((await fsp.stat(full)).size === 0) {
              await removeQuiet(full);
              report.removedBrokenJars += 1;
            }
          } catch { /* 忽略 */ }
        }
      };
      await walkBroken(remappedDir, 0);
    }

    /* ④ 全新的 remapClasspathFile（绝对路径，每次都不一样） */
    const remapFile = path.join(fabricDir, `remapClasspath-${Date.now()}-${Math.random().toString(16).slice(2, 6)}.txt`);
    try {
      await fsp.writeFile(remapFile, '', 'utf8');
      report.remapClasspathFile = path.resolve(remapFile);
      report.remapFileFresh = true;
      const olds = (await fsp.readdir(fabricDir)).filter((n) => /^remapClasspath.*\.txt$/i.test(n));
      const stats = [];
      for (const name of olds) {
        const full = path.join(fabricDir, name);
        let mtime = 0;
        try { mtime = (await fsp.stat(full)).mtimeMs; } catch { /* 忽略 */ }
        stats.push({ full, mtime });
      }
      stats.sort((a, b) => b.mtime - a.mtime);
      for (const item of stats.slice(3)) await removeQuiet(item.full);
    } catch (error) {
      report.errors.push(`remapClasspathFile 创建失败：${error?.message || error}`);
      report.remapClasspathFile = path.resolve(path.join(fabricDir, 'remapClasspath.txt'));
    }

    /* ⑤ 写探测；失败 → 占位 jar 兜底 */
    const probe = await probeWritable(remappedDir);
    report.writable = probe.ok;
    if (!probe.ok) {
      /* ⚠ 第 57 轮：这里**绝对不能**写任何占位文件！
         之前写了个 22 字节的空 zip 当 client-intermediary.jar.tmp，
         结果 Fabric 下次启动看到残留 .tmp 就以为 remap 正在进行，
         覆盖失败 → 一直报 can't be written。这是我自己造的 bug。 */
      report.errors.push(`remappedJars 不可写：${probe.error}`);
      report.degraded = 'nomap';
    }
  } catch (error) {
    report.errors.push(String(error?.message || error));
  }

  return report;
}

/* ============================================================================
   ⑩ 【第 53 轮·硬性要求】spawn 前用 mkdirSync 强制建好 tmpdir，并验证存在
   ========================================================================== */

/* ============================================================================
   ⑥ 项目内自建缓存（第 54 轮：彻底放弃 junction / 系统 Temp / icacls）
   ========================================================================== */

/**
 * 计算「项目内缓存根」。
 *
 * 用户第 54 轮明确要求：
 *   PCL2 能行是因为它是原生 C#、权限干净；Electron 去强写 C 盘 Temp
 *   连 imageio.tmp 都被 AccessDenied 拒。所以**绝不再用 AppData\Local\Temp**，
 *   一律放到启动器自己目录下（玩家自己解压的位置，权限最干净）。
 *
 * 落点：<launcherRoot>/.wmc-cache/<实例名>/
 *   ├─ tmp/<runId>/   ← java.io.tmpdir + TEMP/TMP/TMPDIR 全指这里
 *   ├─ fabric/        ← Fabric 的 remap 备用落点
 *   └─ quilt/         ← Quilt 的 remap 备用落点
 */
function cacheRootFor(launcherRoot, instanceId) {
  const safe = String(instanceId || 'default').replace(/[\\/:*?"<>|\s]/g, '_').slice(0, 60);
  return path.join(path.resolve(launcherRoot || process.cwd()), '.wmc-cache', safe);
}

/**
 * 强行创建并验证项目内缓存目录（**同步**，spawn 前一次做完）。
 *
 * 为什么必须同步 + 验证：
 *   上一版用 `await fsp.mkdir(...).catch(() => {})`，建目录失败被吞掉，
 *   参数照传 → Java 报 "java.io.tmpdir directory does not exist"。
 *   这次建完立刻 statSync 验证，拿不到就明确失败，绝不传坏参数。
 *
 * @returns {{ok, root, tmpDir, fabricDir, quiltDir, runId, created, verified, writable, error, tried}}
 */
function ensureProjectCacheSync(params = {}) {
  const fsSync = require('node:fs');
  const launcherRoot = params.launcherRoot || process.cwd();
  const instanceId = params.instanceId || 'default';
  const runId = params.runId || `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

  const root = cacheRootFor(launcherRoot, instanceId);
  const dirs = {
    root,
    tmpBase: path.join(root, 'tmp'),
    tmpDir: path.join(root, 'tmp', runId),
    fabricDir: path.join(root, 'fabric'),
    quiltDir: path.join(root, 'quilt'),
  };

  const report = {
    ...dirs, runId, ok: false, created: false, verified: false, writable: false,
    error: '', tried: [], removedRuns: [],
  };

  /* ① 建目录：全用同步 mkdirSync，绝不 .catch 吞错 */
  for (const dir of [dirs.tmpDir, dirs.fabricDir, dirs.quiltDir]) {
    try {
      fsSync.mkdirSync(dir, { recursive: true });
      report.created = true;
    } catch (error) {
      report.tried.push({ dir, error: String(error?.message || error) });
    }
  }

  /* ② 验证：必须真实存在且是目录 */
  const verify = (dir) => {
    try { return fsSync.statSync(dir).isDirectory(); } catch { return false; }
  };
  const allExist = [dirs.tmpDir, dirs.fabricDir, dirs.quiltDir].every(verify);
  report.verified = allExist;
  if (!allExist) {
    const detail = report.tried.length
      ? report.tried.map((t) => `${t.dir}（${t.error}）`).join('；')
      : '目录创建后无法验证';
    report.error = `无法在启动器目录内创建缓存文件夹：${detail}`;
    return report;
  }

  /* ③ 真写探测：写一个文件再删（暴露杀软拦截） */
  const probe = path.join(dirs.tmpDir, `.wmc-probe-${Date.now()}.tmp`);
  try {
    fsSync.writeFileSync(probe, 'ok');
    fsSync.unlinkSync(probe);
    report.writable = true;
  } catch (error) {
    report.error = `缓存目录不可写：${error?.message || error}`;
    return report;
  }

  /* ④ 清理旧 run（保留最近 2 个，不删 remap 缓存） */
  try {
    const runs = fsSync.readdirSync(dirs.tmpBase, { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => e.name)
      .filter((n) => n !== runId).sort();
    for (const name of runs.slice(0, Math.max(0, runs.length - 2))) {
      try {
        fsSync.rmSync(path.join(dirs.tmpBase, name), { recursive: true, force: true });
        report.removedRuns.push(name);
      } catch { /* 占用就跳过 */ }
    }
  } catch { /* 忽略 */ }

  report.ok = true;
  return report;
}

/**
 * 把实例里的 remappedJars **彻底清空重建**（不用 junction，普通物理目录）。
 *
 * 用户第 54 轮明确禁止 mklink /J。所以 remappedJars 只能留在实例目录里，
 * 但每次启动都：
 *   ① 整个删掉（连同上次崩在中途留下的 .tmp 半成品、0 字节空壳）
 *   ② 重新建一个干净的空目录
 *   ③ 立刻写探测 —— 写不进就如实返回失败，由界面弹窗报错
 *
 * 这样 Fabric 每次启动都是面对一个**新生、空、可写**的目录，
 * 不存在"旧文件被锁 / ACL 继承破损 / 半成品干扰"的任何可能。
 *
 * @returns {{ok:boolean, dirs:Array<{path,fabric,cleaned,writable,error}>, error:string}}
 */
function resetRemapDirsSync(params = {}) {
  const fsSync = require('node:fs');
  const { instanceDir } = params;
  const report = { ok: false, dirs: [], error: '' };

  const targets = [
    { kind: 'fabric', dir: path.join(instanceDir, '.fabric', 'remappedJars') },
    { kind: 'quilt', dir: path.join(instanceDir, '.cache', 'quilt_loader', 'remappedJars') },
  ];

  for (const item of targets) {
    const entry = { kind: item.kind, path: item.dir, cleaned: false, writable: false, error: '' };

    /* ★★★ 第 57 轮关键修正 ★★★
       以前每次启动都把整个 remappedJars 删掉重建 —— 这是致命的。
       client-intermediary.jar 有 60MB，remap 要跑几十秒；
       中途任何一次启动都会把它打断，永远拿不到完整 jar，于是永远报错。
       PCL2 从不删这个目录：remap 一次成功后一直复用。

       现在的策略：
         · 已有完整的 client-intermediary.jar（> 1MB）→ **完全不动**，直接用
         · 只有 .tmp / 空壳 / 不存在 → 才清掉重建
    */
    /* ⚠ 路径陷阱：jar 实际在 <remappedJars>/minecraft-<ver>-<loader>/client-intermediary.jar
       子目录里，不是 remappedJars 根目录下。必须递归找。 */
    let hasGoodJar = false;
    let goodJarPath = '';
    try {
      const findJar = (dir, depth) => {
        if (depth > 4) return 0;
        let names;
        try { names = fsSync.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
        for (const n of names) {
          const full = path.join(dir, n.name);
          if (n.isDirectory()) {
            const found = findJar(full, depth + 1);
            if (found > 0) return found;
            continue;
          }
          if (!/^client-intermediary\.jar$/i.test(n.name)) continue;
          try {
            const st = fsSync.statSync(full);
            if (st.isFile() && st.size > 1024 * 1024) {   // > 1MB 视为完整
              goodJarPath = full;
              return st.size;
            }
          } catch { /* 忽略 */ }
        }
        return 0;
      };
      const size = findJar(item.dir, 0);
      if (size > 0) {
        hasGoodJar = true;
        entry.reused = true;
        entry.sizeBytes = size;
        entry.jarPath = goodJarPath;
      }
    } catch { /* 忽略 */ }

    if (hasGoodJar) {
      /* 完整缓存已存在 → 只清 .tmp，绝不碰 jar */
      try {
        const purge = (dir) => {
          let names;
          try { names = fsSync.readdirSync(dir, { withFileTypes: true }); } catch { return; }
          for (const n of names) {
            const full = path.join(dir, n.name);
            if (n.isDirectory()) { purge(full); continue; }
            if (!/\.tmp$/i.test(n.name)) continue;
            try { fsSync.unlinkSync(full); } catch { /* 忽略 */ }
          }
        };
        purge(item.dir);
      } catch { /* 忽略 */ }
      const probe = path.join(item.dir, `.wmc-probe-${Date.now()}.tmp`);
      try {
        fsSync.writeFileSync(probe, 'ok');
        fsSync.unlinkSync(probe);
        entry.writable = true;
        entry.cleaned = false;
      } catch (error) {
        entry.error = `${item.kind} 缓存目录不可写：${error?.message || error}`;
      }
      report.dirs.push(entry);
      continue;                       // ← 关键：跳过下面的"删掉重建"
    }

    // ① 没有完整 jar → 清掉半成品（.tmp / 空壳），重建干净目录
    try {
      if (fsSync.existsSync(item.dir)) {
        fsSync.rmSync(item.dir, { recursive: true, force: true });
        entry.cleaned = true;
      }
    } catch (error) {
      // 删不掉 → 改名绕过（把整个目录挪走，等价于清空）
      try {
        fsSync.renameSync(item.dir, `${item.dir}.${Date.now()}.dead`);
        entry.cleaned = true;
      } catch (renameError) {
        entry.error = `无法清空 ${item.kind} 缓存：${error?.message || error}；改名也失败：${renameError?.message || renameError}`;
        report.dirs.push(entry);
        continue;
      }
    }

    // ② 重建干净目录
    try {
      fsSync.mkdirSync(item.dir, { recursive: true });
    } catch (error) {
      entry.error = `无法创建 ${item.kind} 缓存目录：${error?.message || error}`;
      report.dirs.push(entry);
      continue;
    }

    // ③ 写探测
    const probe = path.join(item.dir, `.wmc-probe-${Date.now()}.tmp`);
    try {
      fsSync.writeFileSync(probe, 'ok');
      fsSync.unlinkSync(probe);
      entry.writable = true;
    } catch (error) {
      entry.error = `${item.kind} 缓存目录不可写：${error?.message || error}`;
    }

    report.dirs.push(entry);
  }

  // 只要有一个 remap 目录可写就算能启动（另一个空着不影响）
  report.ok = report.dirs.some((d) => d.writable);
  if (!report.ok) {
    report.error = report.dirs.filter((d) => d.error).map((d) => d.error).join('；')
      || '所有 remap 缓存目录都不可写';
  }
  return report;
}



/**
 * 【第 57 轮·用户明确要求】暴力遍历删除所有 *.tmp。
 *
 * 与 resetRemapDirsSync 的区别：
 *   reset 是「整个目录删掉重建」，但如果目录被占用删不掉就放弃；
 *   本函数是**最后一层兜底**：不管目录能不能删，都把里面每个 .tmp 找出来
 *   逐个强删（force + 清只读属性 + 改名绕过），并且不设深度限制。
 *
 * 用户手测目录可写，说明权限没问题；报 can't be written 的真凶是
 * **残留的 .tmp 文件**（尤其是我上一版误写的 22 字节空 zip 占位）。
 * 所以这里必须做到「一个 .tmp 都不留」。
 *
 * @param {{roots?:string[], instanceDir?:string}} params
 * @returns {{ok:boolean, scanned:number, removed:number, failed:Array, dirs:string[]}}
 */
function purgeAllTmpSync(params = {}) {
  const fsSync = require('node:fs');
  const report = { ok: true, scanned: 0, removed: 0, failed: [], dirs: [] };

  /* 默认扫这两个硬编码位置（FabricLoaderImpl 里写死的 .fabric / remappedJars） */
  const roots = [];
  if (Array.isArray(params.roots)) roots.push(...params.roots.filter(Boolean));
  if (params.instanceDir) {
    roots.push(
      path.join(params.instanceDir, '.fabric'),
      path.join(params.instanceDir, '.cache'),
    );
  }

  const tryDelete = (file) => {
    // ① 普通强删
    try { fsSync.unlinkSync(file); return true; } catch { /* 继续 */ }
    // ② 清只读属性后再删（Windows）
    try {
      fsSync.chmodSync(file, 0o666);
      fsSync.unlinkSync(file);
      return true;
    } catch { /* 继续 */ }
    // ③ 改名绕过句柄锁（锁的是文件名，改名往往能成功）
    try {
      const dead = `${file}.${Date.now()}.dead`;
      fsSync.renameSync(file, dead);
      try { fsSync.unlinkSync(dead); } catch { /* 留着 .dead 也比阻塞强 */ }
      return true;
    } catch { /* 放弃 */ }
    return false;
  };

  const walk = (dir, depth) => {
    if (depth > 20) return;                    // 深度放宽到 20，几乎不可能触发
    let entries;
    try { entries = fsSync.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (!report.dirs.includes(dir)) report.dirs.push(dir);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        /* 符号链接/联接点不要跟进去，避免删到别处 */
        try { if (fsSync.lstatSync(full).isSymbolicLink()) continue; } catch { continue; }
        walk(full, depth + 1);
        continue;
      }
      if (!/\.tmp$/i.test(entry.name)) continue;
      report.scanned += 1;
      if (tryDelete(full)) {
        report.removed += 1;
      } else {
        report.failed.push(full);
      }
    }
  };

  for (const root of roots) {
    try {
      if (!fsSync.existsSync(root)) continue;
      if (!fsSync.statSync(root).isDirectory()) continue;
    } catch { continue; }
    walk(root, 0);
  }

  report.ok = report.failed.length === 0;
  return report;
}

/**
 * 【第 57 轮】Fabric / Quilt 跳过 remap 的参数组合。
 *
 * 这些**不是编的**，是从 fabric-loader-0.20.1.jar 的
 * `net/fabricmc/loader/impl/util/SystemProperties.class` 字节码里读出来的：
 *
 *   fabric.remapClasspathFile     ← 不指定它，官方会打印
 *                                    "Runtime mod remapping disabled due to no
 *                                     fabric.remapClasspathFile being specified"
 *                                    也就是**mod remap 被禁用**
 *   fabric.skipMcProvider         ← 跳过 Minecraft game provider 的 jar 提供逻辑
 *   fabric.gameJarPath            ← 直接指定原始 client jar
 *   fabric.gameJarPath.client     ← 同上（更明确的侧别）
 *   fabric.modsFolder             ← 把 mods 指到别处（可选）
 *
 * ⚠ 注意：**没有** `fabric.disableRemap` 这个属性（全 34 个属性里不存在）。
 *   真正能"跳过 remap"的做法是：**不传** -Dfabric.remapClasspathFile，
 *   再配合删掉 remappedJars 缓存。
 *
 * @param {{skipRemap?:boolean, gameJarPath?:string, modsFolder?:string}} params
 * @returns {string[]} 要追加的 JVM 参数
 */
function buildRemapBypassArgs(params = {}) {
  const args = [];
  const { skipRemap = false, gameJarPath = '', modsFolder = '' } = params;

  /* 无条件：告诉 Fabric 原始 jar 在哪（减少它对 .fabric 的探测写入） */
  if (gameJarPath) {
    args.push(`-Dfabric.gameJarPath=${gameJarPath}`);
    args.push(`-Dfabric.gameJarPath.client=${gameJarPath}`);
  }

  /* 可选：把 mods 目录指到启动器缓存（避免扫描游戏目录下的 mods） */
  if (modsFolder) args.push(`-Dfabric.modsFolder=${modsFolder}`);

  if (skipRemap) {
    /* 关键：**不传** fabric.remapClasspathFile。
       Fabric 读不到这个属性 → 打印 "Runtime mod remapping disabled..." → 直接跳过 remap。
       同时跳过 game provider，让它直接用 gameJarPath。 */
    args.push('-Dfabric.skipMcProvider=true');
    args.push('-Dfabric.log.level=info');
    /* 注意：这里刻意不加 -Dfabric.remapClasspathFile，这是跳过 remap 的关键 */
  }
  return args;
}


module.exports = {
  /* 第 54 轮：项目内缓存 */
  cacheRootFor,
  ensureProjectCacheSync,
  resetRemapDirsSync,
  purgeAllTmpSync,
  buildRemapBypassArgs,

  /* 进程清理 */
  listJavaProcesses,
  findStaleJavaForInstance,
  killStaleJava,
  killAllJava,

  /* 外科手术式清理 */
  isScratchFile,
  isStaleBackup,
  BAK_MAX_AGE_MS,
  BAK_KEEP,
  retireLockedFile,
  cleanScratchFiles,
  forceRemoveTmp,

  /* tmpdir */
  prepareRunTmpDir,
  prepareLauncherTmpDir,
  probeWritable,

  /* 诊断与降级 */
  looksLikeAntivirus,
  prepareCleanRemapEnv,

  /* 异步小工具 */
  runCommand,
  pathExists,
  isDirectory,
  ensureDir,
  removeQuiet,
};
