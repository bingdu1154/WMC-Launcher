/**
 * WMC 启动器 · 陶瓦联机（Terracotta）接入
 * ===========================================================================
 * ★ 第 137 轮（用户要求）：做联机页面
 *
 * ── 许可说明（重要）──────────────────────────────────────────────────────────
 * Terracotta 采用 AGPL-3.0-or-later，但带例外条款：
 *
 *   2. 您的程序通过本作品提供的进程间通信接口（如 HTTP API）与未经修改的
 *      本作品应用程序进行交互，且在您的程序用户界面明显处标识了本作品的
 *      版权信息。
 *
 * 本模块正是第二种用法：
 *   · 只通过 127.0.0.1 上的 HTTP API 与 Terracotta 交互
 *   · 不链接、不修改、不打包它的二进制
 *   · UI 上显著标注版权（见 wmc-multiplayer.js 的页脚）
 * 因此本项目不会被 AGPL 涵盖。
 *
 * ── 协议来源（逐条对照源码，不是猜的）───────────────────────────────────────
 *   sites/docs/http-api.md              官方接入文档
 *   src/server/states.rs:8-26           路由定义
 *   src/controller/api.rs:11-80         /state 的完整 JSON 结构
 *   src/lock_windows.rs:32-66           锁文件格式（2 字节大端端口）
 *   src/main.rs:95-110, 240-253         --hmcl 引导逻辑与 FILE_ROOT
 *
 * ── 运行模型 ────────────────────────────────────────────────────────────────
 *   · Terracotta 只监听 127.0.0.1，端口由系统随机分配
 *   · 端口发现两种方式：
 *       ① 用 `--hmcl <文件>` 启动 → 它把 {"port":N} 原子写入该文件
 *       ② 已经在运行 → 读 <TEMP>/terracotta/terracotta.lock（2 字节大端）
 *   · Windows 上 `--hmcl` 是引导进程：fork 出 `--hmcl2` 子进程后自己退出，
 *     所以父进程退出不代表失败，只看端口文件有没有出现（源码 main.rs:241-253）
 * ===========================================================================
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

/* ------------------------------------------------------------------ 常量 */

/** Terracotta 的数据目录（源码 main.rs:96-110）：非 macOS 都在系统临时目录下 */
function dataRoot() {
  if (process.platform === 'darwin') {
    const home = process.env.HOME || os.homedir();
    return path.join(home, 'terracotta');
  }
  return path.join(os.tmpdir(), 'terracotta');
}

function lockFilePath() {
  return path.join(dataRoot(), 'terracotta.lock');
}

/** 我们让 Terracotta 写端口用的文件（可自定义，放在启动器数据目录里） */
function portFile(userDataDir) {
  return path.join(userDataDir, 'terracotta-port.json');
}

/* ------------------------------------------------------------- 可执行文件 */

/**
 * 找 terracotta 可执行文件
 * @returns {{ found:boolean, path:string, searched:string[] }}
 */
function locateExecutable({ launcherDir, explicitPath, userDataDir } = {}) {
  const exeName = process.platform === 'win32' ? 'terracotta.exe' : 'terracotta';
  const searched = [];

  /* ★ 第 138 轮：启动器自己下载的放在 userData/terracotta/，优先级最高
     （用户手动指定的 explicitPath 仍然排第一） */
  const autoDir = userDataDir ? path.join(userDataDir, 'terracotta') : '';

  const candidates = [
    explicitPath,
    autoDir ? path.join(autoDir, exeName) : '',
    path.join(launcherDir || process.cwd(), 'terracotta', exeName),
    path.join(launcherDir || process.cwd(), 'terracotta.exe'),
    path.join(launcherDir || process.cwd(), 'tools', 'terracotta', exeName),
    path.join(process.cwd(), 'terracotta', exeName),
  ].filter(Boolean);

  for (const c of candidates) {
    searched.push(c);
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return { found: true, path: c, searched };
    } catch { /* 继续 */ }
  }
  return { found: false, path: '', searched };
}

/* ------------------------------------------------------------- 端口发现 */

/** 读锁文件里的端口（2 字节大端，源码 lock_windows.rs:47） */
function readLockPort() {
  try {
    const file = lockFilePath();
    if (!fs.existsSync(file)) return 0;
    const buf = fs.readFileSync(file);
    if (buf.length < 2) return 0;
    const port = (buf[0] << 8) + buf[1];
    return port > 0 && port < 65536 ? port : 0;
  } catch { return 0; }
}

/** 写锁文件外的端口文件由 Terracotta 负责，这里只读 */
function readPortFile(userDataDir) {
  try {
    const file = portFile(userDataDir);
    if (!fs.existsSync(file)) return 0;
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const port = Number(j?.port || 0);
    return port > 0 && port < 65536 ? port : 0;
  } catch { return 0; }
}

/* ---------------------------------------------------------------- HTTP */

/** 对 127.0.0.1:{port} 发一个 GET，返回解析后的 JSON 或文本 */
function api(port, pathname, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    if (!port) return resolve({ ok: false, reason: '端口未知' });

    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method: 'GET',
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch { data = null; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text, data });
      });
    });

    req.on('timeout', () => { try { req.destroy(); } catch { /* 忽略 */ } resolve({ ok: false, reason: '请求超时' }); });
    req.on('error', (err) => resolve({ ok: false, reason: String(err?.message || err) }));
    req.end();
  });
}

/** 探活：/meta 能通就说明进程在跑 */
async function probe(port) {
  if (!port) return false;
  const r = await api(port, '/meta', { timeoutMs: 1500 });
  return Boolean(r.ok && r.data && r.data.version);
}

/* ------------------------------------------------------------ 启动进程 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 确保 Terracotta 在运行，返回可用端口
 * @returns {Promise<{ok:boolean, port:number, started:boolean, exePath:string, reason:string, meta?:object}>}
 */
async function ensureRunning(opts = {}) {
  const userDataDir = opts.userDataDir || process.cwd();
  const launcherDir = opts.launcherDir || process.cwd();
  const notify = (x) => { try { opts.onProgress?.(x); } catch { /* 忽略 */ } };

  /* ① 已经在跑？先看端口文件，再看锁文件 */
  for (const p of [readPortFile(userDataDir), readLockPort()]) {
    if (p && await probe(p)) {
      const meta = await api(p, '/meta', { timeoutMs: 2000 });
      return { ok: true, port: p, started: false, exePath: '', reason: '', meta: meta.data || null };
    }
  }

  /* ② 没在跑 → 启动 */
  const loc = locateExecutable({ launcherDir, explicitPath: opts.exePath });
  if (!loc.found) {
    return {
      ok: false, port: 0, started: false, exePath: '',
      reason: '没找到 Terracotta 可执行文件（terracotta.exe）',
      searched: loc.searched,
    };
  }

  const pf = portFile(userDataDir);
  try { fs.rmSync(pf, { force: true }); } catch { /* 忽略 */ }

  notify({ stage: 'launch', message: '正在启动陶瓦联机…' });

  let child = null;
  try {
    /* detached：启动器关了联机也别断；stdio ignore：不占用管道 */
    child = spawn(loc.path, ['--hmcl', pf], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch (error) {
    return { ok: false, port: 0, started: false, exePath: loc.path, reason: `启动失败：${String(error?.message || error).slice(0, 140)}` };
  }

  /* ③ 等端口文件出现（官方说最长 8 秒；这里给 15 秒余量） */
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const p = readPortFile(userDataDir) || readLockPort();
    if (p && await probe(p)) {
      const meta = await api(p, '/meta', { timeoutMs: 2000 });
      notify({ stage: 'ready', message: '陶瓦联机已就绪' });
      return { ok: true, port: p, started: true, exePath: loc.path, reason: '', meta: meta.data || null };
    }
    await sleep(400);
  }

  return {
    ok: false, port: 0, started: true, exePath: loc.path,
    reason: '陶瓦联机启动超时（15 秒内没拿到端口）。可能被安全软件拦截，或该文件不是有效程序。',
  };
}

/* ---------------------------------------------------------------- 接口 */

async function getMeta(port) {
  const r = await api(port, '/meta');
  return { ok: r.ok, data: r.data, reason: r.ok ? '' : (r.reason || `HTTP ${r.status}`) };
}

async function getState(port) {
  const r = await api(port, '/state');
  if (!r.ok || !r.data) return { ok: false, reason: r.reason || `HTTP ${r.status}`, state: '' , lastIndex: 0 };
  return { ok: true, data: r.data, state: String(r.data.state || ''), lastIndex: Number(r.data.index || 0) };
}

async function resetToIdle(port) {
  const r = await api(port, '/state/ide');
  return { ok: r.ok, status: r.status, reason: r.ok ? '' : (r.reason || `HTTP ${r.status}`) };
}

/**
 * 以房主身份开房
 * @param {{room?:string, player?:string, publicNodes?:string[]}} opts
 */
async function startHosting(port, opts = {}) {
  const q = new URLSearchParams();
  if (opts.room) q.set('room', String(opts.room));
  if (opts.player) q.set('player', String(opts.player));
  for (const node of (opts.publicNodes || [])) q.append('public_nodes', String(node));
  const qs = q.toString();
  const r = await api(port, '/state/scanning' + (qs ? `?${qs}` : ''));
  return { ok: r.ok, status: r.status, reason: r.ok ? '' : (r.reason || `HTTP ${r.status}`) };
}

/**
 * 规范化房间码
 * 官方 parse（rooms/scaffolding/room.rs:59）会在整串里扫描第一段
 * "U/" + 19 个字符，所以用户连着一堆废话一起粘贴也能认。
 * 这里做同样的宽容处理：截出 U/ 开头的那一段并转大写。
 */
function normalizeRoomCode(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const up = raw.toUpperCase();
  const at = up.indexOf('U/');
  if (at < 0) return up;
  const seg = up.slice(at, at + 21); /* "U/" + 4-4-4-4 = 21 字符 */
  /* 官方 lookup_char（room.rs:25）把 I 当 1、O 当 0，这里跟着做 */
  return seg.replace(/I/g, '1').replace(/O/g, '0');
}

/** 以加入方身份进房 */
async function joinRoom(port, { room, player, publicNodes } = {}) {
  const code = normalizeRoomCode(room);
  if (!code) return { ok: false, reason: '请填写房间邀请码' };

  /* 房间码：U/XXXX-XXXX-XXXX-XXXX，字符集 0-9 + A-Z（不含 I、O）
     真正的校验（能否解析、是否 %7==0）在对方进程里做，这里只挡明显不对的 */
  if (!/^U\/[0-9A-HJ-NP-Z]{4}-[0-9A-HJ-NP-Z]{4}-[0-9A-HJ-NP-Z]{4}-[0-9A-HJ-NP-Z]{4}$/.test(code)) {
    return { ok: false, reason: '邀请码格式不对，形如 U/ABCD-1234-EFGH-5678（共 4 段，每段 4 位）' };
  }

  const q = new URLSearchParams();
  q.set('room', code);
  if (player) q.set('player', String(player));
  for (const node of (publicNodes || [])) q.append('public_nodes', String(node));

  const r = await api(port, `/state/guesting?${q.toString()}`);
  if (r.status === 400) {
    return { ok: false, reason: '邀请码无效，或当前状态不允许加入（请先点「返回大厅」）' };
  }
  return { ok: r.ok, status: r.status, reason: r.ok ? '' : (r.reason || `HTTP ${r.status}`) };
}

/** 优雅退出 Terracotta */
async function shutdown(port) {
  const r = await api(port, '/panic?peaceful=true', { timeoutMs: 4000 });
  /* 进程退出时连接可能被重置，这不算失败 */
  return { ok: true, status: r.status };
}

/* ------------------------------------------------------- 状态语义解释 */

/** 异常类型 → 中文说明（源码 api.rs:71-78） */
const EXCEPTION_TEXT = {
  0: '无法连接房主（房间已关闭，或网络不稳定）',
  1: '和房主的连接中断了',
  2: '加入方的联机组件崩溃了',
  3: '房主的联机组件崩溃了',
  4: '房主的游戏服务器失联（可能退出了存档，房间已关闭）',
  5: '联机协议出错（可以向陶瓦反馈这个问题）',
};

module.exports = {
  dataRoot,
  lockFilePath,
  locateExecutable,
  readLockPort,
  readPortFile,
  ensureRunning,
  getMeta,
  getState,
  resetToIdle,
  startHosting,
  joinRoom,
  normalizeRoomCode,
  shutdown,
  EXCEPTION_TEXT,
};
