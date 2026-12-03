/**
 * WMC 启动器 · javaw.exe 直启（第 60 轮）
 * ===========================================================================
 * 启动链路里**没有** cmd.exe，**没有** .bat。
 *
 * 参考 LPCL（E:\LPCL\resources\app\server\installer.mjs:638）：
 *   spawn(java.path, [...jvmArgs, mainClass, ...gameArgs], {
 *     cwd, detached: true, windowsHide: false, stdio: ['ignore', fd, fd] })
 *   child.unref();
 *   await sleep(1800); if (child.exitCode !== null) throw ...
 *
 * WMC 的做法（更进一步）：
 *   ① 全部参数写进 wmc_args.txt（一行一个，Java 9+ 的 @argfile）
 *   ② spawn(javaw.exe, ['@' + 参数文件], { cwd, detached, windowsHide, stdio:'ignore' })
 *   ③ javaw.exe 是无控制台子系统程序 → 物理上不可能弹黑框
 *   ④ 等 1800ms 后查 child.exitCode，非 null 说明秒退
 *
 * 为什么不把参数直接放命令行：
 *   Minecraft 1.21 的 classpath 有 98 个 jar、约 11000 字符，
 *   cmd.exe 上限 8191 字符（用 cmd 时会被静默截断）。
 *   即使不用 cmd，Windows 单个命令行也有 32767 上限，@argfile 一劳永逸。
 */
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

/* ═══════════════════════════════════════════════════════════════════════
   Step 2 补充 B：活跃子进程登记表
   -----------------------------------------------------------------------
   detached + pipe 组合下，启动器退出时 pipe 会断开。
   为避免用户关启动器瞬间的竞态（子进程往已断开的 pipe 写），
   这里维护一份「仍是本进程拉起的」child 列表，
   主进程 before-quit 时统一 unpipe（不 kill，detached 语义是游戏继续跑）。
   ═══════════════════════════════════════════════════════════════════════ */
const liveChildren = new Set();

/** 主动 unpipe 所有活跃子进程的 stdout/stderr（before-quit 时调用） */
function detachAllStreams() {
  for (const child of liveChildren) {
    try { child.stdout?.unpipe(); } catch { /* 忽略 */ }
    try { child.stderr?.unpipe(); } catch { /* 忽略 */ }
  }
}

/* ============================================================================
   ① 路径处理
   ========================================================================== */

/** 把 java(.exe) 换成 javaw(.exe) —— 无控制台版本，绝无黑框 */
/**
 * 选可执行文件。
 *
 * 正常：javaw.exe（无控制台，绝无黑框）
 * 调试：java.exe（带控制台）+ 额外写 launch_real_error.log
 *   为什么调试要用 java.exe：某些 JVM 致命错误（如 UnsatisfiedLinkError、
 *   ClassNotFoundException 的 native 部分）在 javaw 下会被吞掉，
 *   java.exe 会把完整栈打到 stderr。用户明确要求调试期能看到真实异常。
 *
 * 开关：环境变量 WMC_DEBUG_LAUNCH=1 或 params.debugLaunch
 */
function pickJavaExe(javaPath, debug = false) {
  const text = String(javaPath || '');
  if (debug) {
    /* 调试模式强制用 java.exe（带控制台） */
    if (/javaw\.exe$/i.test(text)) return text.replace(/javaw\.exe$/i, 'java.exe');
    return text;
  }
  if (/javaw\.exe$/i.test(text)) return text;
  if (/java\.exe$/i.test(text)) return text.replace(/java\.exe$/i, 'javaw.exe');
  return text;
}

/** 兼容旧名 */
function toJavaw(javaPath) {
  return pickJavaExe(javaPath, false);
}

/**
 * 给 @argfile 里的一行做引号处理。
 *
 * Java 的 @argfile 解析规则与命令行类似：
 *   · 含空白 → 用 " 包起来
 *   · 内部 " 用 \" 转义
 *   · 反斜杠在引号内要按规则处理
 */
function quoteArg(arg) {
  const text = String(arg);
  if (text === '') return '""';
  if (!/[\s"]/.test(text)) return text;
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/* ============================================================================
   ② 写参数文件
   ========================================================================== */

/**
 * 生成 wmc_args.txt。
 *
 * @returns {Promise<{ok:boolean, file:string, lines:number, bytes:number, error:string}>}
 */
async function writeArgFile({ argFile, args }) {
  const result = { ok: false, file: argFile, lines: 0, bytes: 0, error: '' };
  try {
    const safe = (args || []).map((a) => String(a));
    /* 参数里不能有换行 —— @argfile 是一行一个参数，有换行会把参数拆开 */
    const bad = safe.filter((a) => /[\r\n]/.test(a));
    if (bad.length) {
      result.error = `有 ${bad.length} 个参数包含换行符，无法写入参数文件`;
      return result;
    }
    const content = `${safe.map(quoteArg).join('\r\n')}\r\n`;
    await fsp.mkdir(path.dirname(argFile), { recursive: true });
    await fsp.writeFile(argFile, content, 'utf8');
    result.ok = true;
    result.lines = safe.length;
    result.bytes = Buffer.byteLength(content, 'utf8');
    return result;
  } catch (error) {
    result.error = String(error?.message || error);
    return result;
  }
}

/* ============================================================================
   ③ 拉起进程（核心）
   ========================================================================== */
/**
 * 简单版：不接管日志、不检测秒退（保留给需要 fire-and-forget 的场景）。
 * 主流程请用 launchJava（它会把 Java 输出写进日志，秒退时能拿到原因）。
 */
async function launchSilent(params = {}) {
  const result = { ok: false, pid: null, javawPath: '', argFile: '', error: '', child: null };
  try {
    const javaw = toJavaw(params.javaPath);
    const argFile = path.resolve(params.argFile);
    const workDir = path.resolve(params.workDir);
    if (!javaw) { result.error = '缺少 java 路径'; return result; }
    result.javawPath = javaw;
    result.argFile = argFile;
    const child = spawn(javaw, [`@${argFile}`], {
      cwd: workDir,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.unref();
    result.ok = true;
    result.pid = child.pid || null;
    result.child = child;
    return result;
  } catch (error) {
    result.error = String(error?.message || error);
    return result;
  }
}
/**
 * 拉起 Java（LPCL 同款 + 调试模式）。
 *
 * 正常模式：
 *   spawn(javaw.exe, [@argfile], { detached, windowsHide, stdio:["ignore", fd, fd] })
 *   Java 的 stdout/stderr 直接写进 wmc_java.log
 *
 * 调试模式（WMC_DEBUG_LAUNCH=1 或 params.debugLaunch）：
 *   · 改用 java.exe（带控制台版本）
 *   · **额外**把同样的输出写进 launch_real_error.log
 *   · 返回 realErrorTail（最后 20 行真实 Java 输出）给弹窗展示
 *
 * @returns {Promise<{ok, pid, javawPath, argFile, logPath, realErrorLog, error, child,
 *                    exitCode, earlyExit, logTail, realErrorTail, debug}>}
 */
async function launchJava(params = {}) {
  const debug = params.debugLaunch === true || process.env.WMC_DEBUG_LAUNCH === '1';
  const result = {
    ok: false, pid: null, javawPath: '', argFile: '', logPath: '', realErrorLog: '',
    error: '', child: null, exitCode: null, earlyExit: false,
    logTail: '', realErrorTail: '', debug,
  };

  const argFile = path.resolve(params.argFile || path.join(params.workDir, 'wmc_args.txt'));
  const workDir = path.resolve(params.workDir || '.');
  const exe = pickJavaExe(params.javaPath, debug);
  const logPath = path.resolve(params.logPath || path.join(workDir, 'wmc_java.log'));
  /* 调试模式额外记录真实报错（与 wmc_java.log 内容相同，但独立文件便于定位） */
  const realErrorLog = path.join(workDir, 'launch_real_error.log');

  result.argFile = argFile;
  result.javawPath = exe;
  result.logPath = logPath;
  result.realErrorLog = realErrorLog;

  /* ① 写参数文件 */
  const written = await writeArgFile({ argFile, args: params.args });
  if (!written.ok) {
    result.error = `写参数文件失败：${written.error}`;
    return result;
  }
  /* ═══════════════════════════════════════════════════════════════════════
     Step 2（第 73 轮）：日志双写（文件 + IPC）+ close 事件驱动
     -----------------------------------------------------------------------
     为什么不再用 fd 直写 / 1800ms 轮询：
       · fd 直写：Java 的 stderr 直接进文件，Node 拿不到内容，
         Forge 崩溃时只能事后读文件，且 1800ms 太短抓不到慢启动的崩溃。
       · pipe + close 事件：每个 chunk 先落盘再发 IPC，
         前端能实时看到输出，close 时能拿到真实 exitCode。

     EPIPE 防护（必须）：
       detached + pipe 时，启动器关闭 → pipe 断开 → 子进程写 stdout 报 EPIPE。
       Node 侧若不处理 stdout 的 'error' 事件，会 uncaughtException 让 Electron 崩。
       ️ 这是预期行为（启动器关了 pipe 断开很正常），静默吞掉，不写日志不弹窗。
     ═══════════════════════════════════════════════════════════════════════ */

  /* ② 日志流（append 模式，close 时统一 end） */
  let logStream = null;
  try {
    await fsp.mkdir(path.dirname(logPath), { recursive: true });

    /* 可选：文件超过 10MB 时截断一次（保留最近一次启动） */
    try {
      const st = fs.statSync(logPath);
      if (st.size > 10 * 1024 * 1024) fs.writeFileSync(logPath, '', 'utf8');
    } catch { /* 文件不存在，忽略 */ }

    logStream = fs.createWriteStream(logPath, { flags: 'a' });
    const NL = String.fromCharCode(10);
    const header = [
      '############################################################',
      '# WMC 启动 ' + new Date().toISOString() + (debug ? '（调试模式：java.exe）' : ''),
      '# 可执行文件: ' + exe,
      '# 参数文件: ' + argFile,
      '# 工作目录: ' + workDir,
      '############################################################',
      '',
    ].join(NL) + NL;
    logStream.write(header);
    /* 只有两个路径不同才单独写 realErrorLog 的 header */
    if (debug && path.resolve(logPath).toLowerCase() !== path.resolve(realErrorLog).toLowerCase()) {
      try { fs.writeFileSync(realErrorLog, header, 'utf8'); } catch { /* 忽略 */ }
    }
  } catch (error) {
    result.error = '无法打开日志文件：' + (error?.message || error);
    return result;
  }

  /* ④ spawn：pipe 收流，不再是 fd 直写 */
  const IPC_CHANNEL = 'wmc:java-log';       // 与前端监听对齐
  const sendChunk = (text) => {
    if (!params.webContents) return;
    try { params.webContents.send(IPC_CHANNEL, text); } catch { /* 窗口已关，忽略 */ }
  };
  /* ⚠ 去重：logPath 和 realErrorLog 可能是同一个文件（调试模式调用方常这么传），
     那样 logStream + appendFileSync 会写两遍 → 日志里同一行出现两次。
     这里判断一下：只有两者不同才额外写 realErrorLog。 */
  const sameLogFile = path.resolve(logPath).toLowerCase() === path.resolve(realErrorLog).toLowerCase();

  const appendLog = (chunk) => {
    const text = chunk.toString('utf8');
    /* 先落盘，再 IPC（顺序不能反） */
    try { logStream.write(chunk); } catch { /* 流已关，忽略 */ }
    if (debug && !sameLogFile) {
      try { fs.appendFileSync(realErrorLog, chunk); } catch { /* 忽略 */ }
    }
    sendChunk(text);
  };

  /* ═══════════════════════════════════════════════════════════════════════
     实例专属临时目录（解决 Fabric/Quilt remap 写入 AccessDenied）
     -----------------------------------------------------------------------
     为什么改环境变量而不是加 -Djava.io.tmpdir：
       · -Djava.io.tmpdir 只是 JVM 层的「临时文件目录」提示，
         而 JDK 的 zipfs / tinyremapper / 部分 native 库读的是**系统环境变量**
         TEMP / TMP。两者不一致时写入会落到系统 TEMP（可能无权限）。
       · 直接覆写子进程的 TEMP/TMP 是 OS 层可信做法，
         Java 的 Files.createTempFile、zipfs、JNA 都读它。
       · 目录放在实例目录内（与 .fabric 平级），同卷同树，无跨盘问题。
     ═══════════════════════════════════════════════════════════════════════ */
  const instanceTmpDir = path.join(workDir, '.wmc-tmp');
  let tmpDirReady = false;
  let tmpDirError = '';
  try {
    fs.mkdirSync(instanceTmpDir, { recursive: true });
    /* 真写一个探针文件，确认不只是"目录存在"而是"能写" */
    const probe = path.join(instanceTmpDir, `.probe-${Date.now()}.tmp`);
    fs.writeFileSync(probe, 'wmc', 'utf8');
    fs.rmSync(probe, { force: true });
    tmpDirReady = true;
    console.log(`[WMC] 实例临时目录（TEMP/TMP）= ${instanceTmpDir} ✓可写`);
  } catch (error) {
    tmpDirError = String(error?.message || error);
    console.warn(`[WMC] 实例临时目录不可用：${tmpDirError}（回退系统 TEMP）`);
  }
  result.instanceTmpDir = instanceTmpDir;
  result.instanceTmpReady = tmpDirReady;

  /* 子进程环境：覆写 TEMP/TMP 到实例内目录（不加任何 -D 参数） */
  const childEnv = { ...process.env };
  if (tmpDirReady) {
    childEnv.TEMP = instanceTmpDir;
    childEnv.TMP = instanceTmpDir;
    childEnv.TMPDIR = instanceTmpDir;   // 非 Windows 也照顾到
  }

  let child = null;
  try {
    child = spawn(exe, ['@' + argFile], {
      cwd: workDir,
      detached: true,                    // 保留：启动器关闭后游戏继续跑
      windowsHide: !debug,
      stdio: ['ignore', 'pipe', 'pipe'], // 常模式也用 pipe（不占终端，能收流）
      env: childEnv,                     // ★ 覆写 TEMP/TMP
    });
    child.unref();
  } catch (error) {
    try { logStream.end(); } catch { /* 忽略 */ }
    result.error = 'spawn 失败：' + (error?.message || error);
    return result;
  }

  result.pid = child.pid || null;
  result.child = child;

  /* 登记到活跃列表（before-quit 时统一 unpipe） */
  liveChildren.add(child);
  const retire = () => { try { liveChildren.delete(child); } catch { /* 忽略 */ } };
  child.on('close', retire);
  child.on('error', retire);

  /* stdout / stderr 数据流 */
  if (child.stdout) {
    child.stdout.on('data', appendLog);
    /* EPIPE 防护：启动器关闭时 pipe 断开是预期行为，静默吞掉 */
    child.stdout.on('error', () => { /* 静默：不写日志、不弹窗、不 throw */ });
  }
  if (child.stderr) {
    child.stderr.on('data', appendLog);
    child.stderr.on('error', () => { /* 静默 */ });
  }

  /* ═══════════════════════════════════════════════════════════════════════
     spawn error 事件（Java 路径不存在等）：
       · 只写日志，不弹 error.message 给用户
       · reason 用固定文案
     ═══════════════════════════════════════════════════════════════════════ */
  let spawnError = null;
  child.on('error', (err) => {
    spawnError = err;
    try {
      logStream.write(String.fromCharCode(10) + '# [spawn error] ' + (err?.code || '') + ' ' + (err?.message || err) + String.fromCharCode(10));
    } catch { /* 忽略 */ }
    try { logStream.end(); } catch { /* 忽略 */ }
  });

  /* 读日志尾部，过滤 WMC 自己的 # 注释行 */
  const readTail = (file, n) => {
    try {
      const t = fs.readFileSync(file, 'utf8');
      const ls = t.split(String.fromCharCode(13)).join('').split(String.fromCharCode(10))
        .filter((l) => l.trim() && !l.trimStart().startsWith('#'))
        .map((l) => l.replace(/^\[WMC\]\s*/, ''));
      return ls.slice(-n).join(String.fromCharCode(10));
    } catch { return ''; }
  };

  /* ═══════════════════════════════════════════════════════════════════════
     5 秒兜底 timer 的四种情况（用户明确要求）：
       A) 5 秒内 close + code !== 0 → EARLY_EXIT + 日志尾部 20 行
       B) 5 秒内 close + code === 0 → 正常退出，不报错
       C) 5 秒后 timer 触发、close 未触发 → 启动成功，清 timer，继续等 close
       D) 5 秒后 close → 运行后退出，解析异常（若有），不强制报错
     ═══════════════════════════════════════════════════════════════════════ */
  const EARLY_WINDOW_MS = 5000;
  const spawnedAt = Date.now();

  const settled = await new Promise((resolve) => {
    let done = false;
    const finish = (payload) => {
      if (done) return;
      done = true;
      try { clearTimeout(timer); } catch { /* 忽略 */ }
      resolve(payload);
    };

    /* 情况 C：5 秒后既没 close 也没 error → 视为启动成功 */
    const timer = setTimeout(() => {
      finish({
        phase: 'running',
        ok: true,
        pid: child.pid || null,
      });
    }, EARLY_WINDOW_MS);
    /* ⚠ 绝不能 unref！child.unref() 已解除子进程对事件循环的引用，
       若这里再 unref timer，事件循环会因无活跃句柄而退出，
       await 的 Promise 永远不 resolve（表现为启动器卡住）。
       timer 必须保持引用直到 finish() 里 clearTimeout。 */

    child.on('close', (code, signal) => {
      const livedMs = Date.now() - spawnedAt;
      try { logStream.end(); } catch { /* 忽略 */ }

      /* spawn error 优先 */
      if (spawnError) {
        finish({
          phase: 'spawn-error',
          ok: false,
          code: spawnError.code || '',
          errorText: 'Java 进程未能启动，详见日志',
          livedMs,
        });
        return;
      }

      /* 情况 A / B：5 秒内退出 */
      if (livedMs <= EARLY_WINDOW_MS + 500) {      // 留 500ms 余量
        if (code === 0) {
          /* B：正常退出，不报错 */
          finish({ phase: 'early-zero', ok: true, exitCode: 0, livedMs });
        } else {
          /* A：秒退，带日志尾部 */
          finish({
            phase: 'early-exit',
            ok: false,
            exitCode: code,
            signal: signal || '',
            livedMs,
          });
        }
        return;
      }

      /* 情况 D：运行后退出 */
      finish({
        phase: 'late-close',
        ok: true,
        exitCode: code,
        signal: signal || '',
        livedMs,
      });
    });

    child.on('error', () => {
      /* error 事件已在上面记录，这里只负责 settle */
      const livedMs = Date.now() - spawnedAt;
      try { logStream.end(); } catch { /* 忽略 */ }
      finish({
        phase: 'spawn-error',
        ok: false,
        code: spawnError?.code || '',
        errorText: 'Java 进程未能启动，详见日志',
        livedMs,
      });
    });
  });

  /* ═══════════════════════════════════════════════════════════════════════
     根据 phase 组装返回值
     ═══════════════════════════════════════════════════════════════════════ */
  result.phase = settled.phase;
  result.livedMs = settled.livedMs || 0;

  if (settled.phase === 'running') {
    /* 情况 C：启动成功，继续等 close（后台） */
    child.on('close', (code) => {
      try { logStream.end(); } catch { /* 忽略 */ }
      sendChunk(String.fromCharCode(10) + '[游戏进程已退出，退出码 ' + code + ']' + String.fromCharCode(10));
    });
    result.ok = true;
    return result;
  }

  if (settled.ok) {
    /* 情况 B / D：正常退出 */
    result.ok = true;
    result.exitCode = settled.exitCode ?? null;
    return result;
  }

  /* 情况 A / spawn-error：失败 */
  result.ok = false;
  result.earlyExit = settled.phase === 'early-exit';
  result.exitCode = settled.exitCode ?? null;

  const tailN = 20;
  result.logTail = readTail(logPath, tailN);
  result.realErrorTail = readTail(debug ? realErrorLog : logPath, tailN);
  const source = result.realErrorTail || result.logTail;

  /* 补充 D：只解析 Java 异常，不拼 Node 信息 */
  result.javaStack = extractJavaStack(source);

  if (settled.phase === 'spawn-error') {
    result.error = settled.errorText || 'Java 进程未能启动，详见日志';
  } else {
    const stackHead = (result.javaStack || '').split(String.fromCharCode(10))[0] || '';
    result.error = '游戏进程启动后立即退出（退出码 ' + settled.exitCode
      + (stackHead ? '）：' + stackHead : '）');
  }
  return result;
}

/**
 * 从日志里抽出 Java 异常栈（只针对 Java 异常，不碰 Node 日志）
 *
 * 补充 D 的优先级：
 *   ① 有 Caused by → 只展示 Caused by 链（含 at 行）
 *   ② 无 Caused by 但有 Exception/Error 行 → 展示这些行 + 后续 at 行
 *   ③ 都没有 → 返回空串（上层用日志尾部兜底）
 */
function extractJavaStack(text) {
  if (!text) return '';
  const NL = String.fromCharCode(10);
  const ls = String(text).split(/\r?\n/);

  /* ① Caused by 链（可能有多个，取第一个完整的） */
  const causedIdx = ls.findIndex((l) => /Caused by:/.test(l));
  if (causedIdx >= 0) {
    const out = [];
    for (let i = causedIdx; i < ls.length && out.length < 40; i += 1) {
      const line = ls[i];
      if (!line.trim()) continue;
      /* 遇到"下一个 Caused by"就停（只取第一段） */
      if (i > causedIdx && /Caused by:/.test(line)) break;
      /* 遇到明显的非栈行（如 [WMC]、时间戳开头的日志行）就停 */
      if (i > causedIdx && /^\s*\[/.test(line)) break;
      out.push(line);
      /* 连续 at 行之后遇到非 at 行，再收 1 行就停 */
      if (out.length > 2 && !/^\s+at\s|^\s*\.\.\.\s*\d+\s*more|Caused by:/.test(line)) break;
    }
    if (out.length) return out.join(NL);
  }

  /* ② Exception / Error 行 */
  const start = ls.findIndex((l) => /^((java|javax|net|org|com|io|cpw)\.[\w.$]+)?\s*[\w.$]*(Exception|Error)\b/.test(l.trim())
    || /\b(Exception|Error) in thread\b/.test(l));
  if (start >= 0) {
    const out = [];
    for (let i = start; i < ls.length && out.length < 30; i += 1) {
      const line = ls[i];
      if (!line.trim()) continue;
      if (i > start && /^\s*\[/.test(line)) break;
      out.push(line);
      if (out.length > 2 && !/^\s+at\s|^\s*\.\.\.\s*\d+\s*more|Caused by:/.test(line)) break;
    }
    if (out.length) return out.join(NL);
  }

  return '';
}

/* ============================================================================
   ④ 存活判定
   ========================================================================== */

/**
 * 查 javaw.exe / java.exe 里，命令行含本实例目录的进程。
 * 用 @argfile 时命令行里不会有实例路径（只有 @文件路径），
 * 所以要同时匹配「@参数文件路径」和实例目录。
 *
 * @returns {Promise<{alive:boolean, pids:number[], error:string}>}
 */
function findGameProcess(params = {}) {
  return new Promise((resolve) => {
    const out = { alive: false, pids: [], error: '' };
    try {
      const workDir = String(params.workDir || '').toLowerCase().replace(/\\/g, '/');
      const argFile = String(params.argFile || '').toLowerCase().replace(/\\/g, '/');
      if (!workDir && !argFile) { resolve(out); return; }

      const query = "Get-CimInstance Win32_Process -Filter \"name='javaw.exe' or name='java.exe'\" "
        + '| ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }';
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], {
        encoding: 'utf8', windowsHide: true, timeout: 8000,
      }, (error, stdout) => {
        if (error) { out.error = String(error.message || error); resolve(out); return; }
        for (const line of String(stdout || '').split(/\r?\n/)) {
          const index = line.indexOf('|');
          if (index <= 0) continue;
          const pid = Number(line.slice(0, index));
          const cmd = line.slice(index + 1).toLowerCase().replace(/\\/g, '/');
          if (!Number.isFinite(pid) || pid <= 0) continue;
          if ((workDir && cmd.includes(workDir)) || (argFile && cmd.includes(argFile))) {
            out.pids.push(pid);
          }
        }
        out.alive = out.pids.length > 0;
        resolve(out);
      });
    } catch (error) {
      out.error = String(error?.message || error);
      resolve(out);
    }
  });
}

module.exports = {
  detachAllStreams,
  pickJavaExe,
  extractJavaStack,
  toJavaw,
  quoteArg,
  writeArgFile,
  launchSilent,
  launchJava,
  findGameProcess,
};
