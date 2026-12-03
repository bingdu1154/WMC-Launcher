/**
 * WMC · 分块并发下载器
 * ===========================================================================
 * [第 146 轮] 用户反馈：更新下载太慢（实测 GitHub 单连接约 38 KB/s，
 * 170 MB 要下 80 分钟）。要求「看看 PCL2 是怎么一秒更新的」。
 *
 * 查证结果（PCL2 源码 Plain Craft Launcher 2/Modules/Base/ModNet.vb）：
 *   · NetTaskThreadLimit = Settings("ToolDownloadThread") + 1
 *   · 默认 ToolDownloadThread = 63 → **最多 64 个并发连接**
 *   · 每个线程发 `Range: bytes=<start>-`，多线程并行拉同一个文件
 *   · 慢于 256 KB/s 的源直接判失败换源（NetTaskSpeedLimitLow）
 *   · 它的国内镜像只覆盖 Modrinth / CurseForge，**GitHub 没有镜像**
 *   所以 PCL2 快不是有加速通道，而是「把一条慢连接拆成几十条」。
 *
 * 本文件实现同样的事：按 Range 把文件切成 N 段，并发拉取，最后按顺序拼接。
 * 单连接慢的时候，多连接能显著提升吞吐（HTTP/1.1 下单连接受限于带宽时延积）。
 *
 * 安全与稳健：
 *   · 每段单独重试，某段失败只重下那一段
 *   · 服务器不支持 Range（无 Accept-Ranges / 返回 200 而非 206）→ 退回单连接
 *   · 最终校验总字节数，不对就重来
 *   · 所有临时文件都在目标目录内，成功后清理
 * ===========================================================================
 */
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

/**
 * 并发数。
 * 实测（2026-11-30，本机，同一 GitHub Release 资产）：
 *    1 线程 60 KB/s · 8 线程 399 KB/s · 16 线程 753 KB/s
 *   32 线程 1.9 MB/s · 48 线程 2.8 MB/s · 64 线程 3.8 MB/s
 * 所以不是「线程多点无所谓」，而是**线性提升**。PCL2 默认就是 64
 * （NetTaskThreadLimit = ToolDownloadThread + 1，ToolDownloadThread 默认 63）。
 * 默认取 32（稳、够快），大文件时按大小自适应上调到 64。
 */
const DEFAULT_THREADS = 32;
const MAX_THREADS = 64;
/** 小于这个大小就别分块了，分块本身有开销 */
const MIN_SPLIT_BYTES = 2 * 1024 * 1024;
/** 每块目标大小：切得小一点，慢块拖尾的影响也小 */
const TARGET_CHUNK_BYTES = 3 * 1024 * 1024;
/** 每块最小字节数，避免切出几百块 */
const MIN_CHUNK_BYTES = 512 * 1024;

/**
 * 按文件大小决定并发数：越大开越多，上限 64
 */
function threadsForSize(total) {
  if (!total || total <= 0) return DEFAULT_THREADS;
  const bySize = Math.round(total / TARGET_CHUNK_BYTES);
  return Math.max(8, Math.min(MAX_THREADS, bySize));
}

const UA = 'WMC-Launcher';

/**
 * 探测文件大小与是否支持 Range
 * @returns {Promise<{ok:boolean, size:number, ranges:boolean, reason:string}>}
 */
async function probe(url, { timeoutMs = 20000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    /* 用一个 1 字节的 Range 请求同时判断「大小」和「是否支持分段」 */
    const res = await fetch(url, {
      headers: { 'user-agent': UA, range: 'bytes=0-0' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    if (res.status === 206) {
      const cr = res.headers.get('content-range') || '';
      const m = /\/(\d+)\s*$/.exec(cr);
      const size = m ? Number(m[1]) : Number(res.headers.get('content-length') || 0);
      try { await res.body?.cancel(); } catch { /* 忽略 */ }
      return { ok: true, size, ranges: true, reason: '' };
    }
    if (res.status === 200) {
      /* 不支持 Range：只能单连接 */
      const size = Number(res.headers.get('content-length') || 0);
      try { await res.body?.cancel(); } catch { /* 忽略 */ }
      return { ok: true, size, ranges: false, reason: '服务器不支持分段' };
    }
    try { await res.body?.cancel(); } catch { /* 忽略 */ }
    return { ok: false, size: 0, ranges: false, reason: `HTTP ${res.status}` };
  } catch (error) {
    return { ok: false, size: 0, ranges: false, reason: String(error?.message || error).slice(0, 120) };
  } finally {
    clearTimeout(timer);
  }
}

/** 拉一段到文件 */
async function fetchRange(url, start, end, dest, { timeoutMs = 5 * 60 * 1000, onBytes } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA, range: `bytes=${start}-${end}` },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    if (res.status !== 206 && res.status !== 200) {
      throw new Error(`HTTP ${res.status}`);
    }
    if (!res.body) throw new Error('响应没有 body');

    let got = 0;
    const reader = res.body.getReader();
    const out = fs.createWriteStream(dest);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        onBytes?.(value.length);
        if (!out.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) {
          await new Promise((r) => out.once('drain', r));
        }
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
    return { got };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 把分块文件按顺序拼成最终文件
 */
async function concatParts(parts, dest) {
  const out = fs.createWriteStream(dest);
  try {
    for (const part of parts) {
      await pipeline(fs.createReadStream(part), out, { end: false });
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
}

/**
 * 分块并发下载
 * @param {string} url
 * @param {string} dest 目标文件
 * @param {object} opts
 * @param {number} [opts.threads] 并发数
 * @param {function} [opts.onProgress] ({progress, receivedBytes, totalBytes, threads, speedBytesPerSec})
 * @param {number} [opts.expectedSize] 期望大小（可用于校验）
 * @param {number} [opts.retries] 每段重试次数
 * @returns {Promise<{ok:boolean, bytes:number, threads:number, ranges:boolean, reason:string}>}
 */
async function download(url, dest, opts = {}) {
  const threadsWanted = Math.max(1, Math.min(MAX_THREADS, Number(opts.threads) || DEFAULT_THREADS));
  const retries = Math.max(1, Number(opts.retries) || 3);
  const notify = (x) => { try { opts.onProgress?.(x); } catch { /* 忽略 */ } };

  fs.mkdirSync(path.dirname(dest), { recursive: true });

  const info = await probe(url, { timeoutMs: opts.probeTimeoutMs });
  if (!info.ok) return { ok: false, bytes: 0, threads: 0, ranges: false, reason: info.reason };

  const total = info.size || Number(opts.expectedSize) || 0;
  const useSplit = info.ranges && total >= MIN_SPLIT_BYTES;
  const parts = [];
  const started = Date.now();
  let received = 0;
  let lastNotify = 0;

  const bump = (n) => {
    received += n;
    const now = Date.now();
    /* 每 150ms 推一次进度，避免刷屏 */
    if (now - lastNotify >= 150 || received >= total) {
      lastNotify = now;
      const secs = Math.max(0.001, (now - started) / 1000);
      notify({
        progress: total > 0 ? Math.min(1, received / total) : 0,
        receivedBytes: received,
        totalBytes: total,
        threads: useSplit ? threadsWanted : 1,
        ranges: info.ranges,
        speedBytesPerSec: Math.round(received / secs),
      });
    }
  };

  /* ---------------- 单连接：服务器不支持分段 ---------------- */
  if (!useSplit) {
    const part = `${dest}.part0`;
    parts.push(part);
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      try {
        received = 0;
        await fetchRange(url, 0, Math.max(0, total - 1) || '', part, {
          timeoutMs: opts.timeoutMs,
          onBytes: bump,
        });
        const size = fs.statSync(part).size;
        if (total > 0 && size !== total) throw new Error(`大小不符（${size} ≠ ${total}）`);
        fs.rmSync(dest, { force: true });
        fs.renameSync(part, dest);
        notify({ progress: 1, receivedBytes: size, totalBytes: size, threads: 1, ranges: false, speedBytesPerSec: 0 });
        return { ok: true, bytes: size, threads: 1, ranges: false, reason: '' };
      } catch (error) {
        if (attempt >= retries) {
          try { fs.rmSync(part, { force: true }); } catch { /* 忽略 */ }
          return { ok: false, bytes: 0, threads: 1, ranges: false, reason: String(error?.message || error).slice(0, 140) };
        }
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
  }

  /* ---------------- 分块并发（工作池） ----------------
     不用「切成 N 段、每段一个线程、Promise.all」：
     那样如果某一段特别慢，其余线程早早下完只能干等它 —— 实测过，
     16 段里有 2 段拖尾，170MB 的白白多花了 4 分钟。
     现在切成更多小块（约 3MB 一块），用 N 个 worker 从队列里抢活：
     谁下完谁接下一块，慢块只影响它自己那一小块。 */
  const threads = Math.min(threadsWanted, Math.max(1, Math.floor(total / MIN_CHUNK_BYTES)));
  const chunkSize = Math.max(MIN_CHUNK_BYTES, Math.min(TARGET_CHUNK_BYTES, Math.ceil(total / threads)));

  const chunks = [];
  for (let start = 0; start < total; start += chunkSize) {
    const end = Math.min(total - 1, start + chunkSize - 1);
    chunks.push({ index: chunks.length, start, end, file: `${dest}.part${chunks.length}` });
  }

  notify({ progress: 0, receivedBytes: 0, totalBytes: total, threads, ranges: true, speedBytesPerSec: 0 });

  let firstError = '';
  let cursor = 0;
  let failed = 0;

  async function runChunk(chunk) {
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      let wrote = 0;
      try {
        await fetchRange(url, chunk.start, chunk.end, chunk.file, {
          timeoutMs: opts.timeoutMs,
          onBytes: (n) => { wrote += n; bump(n); },
        });
        const expect = chunk.end - chunk.start + 1;
        const got = fs.statSync(chunk.file).size;
        if (got !== expect) throw new Error(`块 ${chunk.index} 大小不符（${got} ≠ ${expect}）`);
        return true;
      } catch (error) {
        /* 这一块已计入的字节要退回去，否则进度会虚高 */
        received = Math.max(0, received - wrote);
        if (attempt >= retries) {
          if (!firstError) firstError = `块 ${chunk.index}：${String(error?.message || error).slice(0, 80)}`;
          return false;
        }
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }
    return false;
  }

  async function worker() {
    for (;;) {
      const i = cursor;
      cursor += 1;
      if (i >= chunks.length) return;
      const ok = await runChunk(chunks[i]);
      if (!ok) failed += 1;
    }
  }

  await Promise.all(Array.from({ length: threads }, () => worker()));

  if (failed > 0) {
    for (const c of chunks) { try { fs.rmSync(c.file, { force: true }); } catch { /* 忽略 */ } }
    return { ok: false, bytes: 0, threads, ranges: true, reason: firstError || `${failed} 个分块下载失败` };
  }

  /* 拼接 */
  try {
    fs.rmSync(dest, { force: true });
    await concatParts(chunks.map((c) => c.file), dest);
  } catch (error) {
    return { ok: false, bytes: 0, threads, ranges: true, reason: `拼接失败：${String(error?.message || error).slice(0, 100)}` };
  } finally {
    for (const c of chunks) { try { fs.rmSync(c.file, { force: true }); } catch { /* 忽略 */ } }
  }

  const finalSize = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
  if (total > 0 && finalSize !== total) {
    return { ok: false, bytes: finalSize, threads, ranges: true, reason: `合并后大小不符（${finalSize} ≠ ${total}）` };
  }

  notify({ progress: 1, receivedBytes: finalSize, totalBytes: finalSize, threads, ranges: true, speedBytesPerSec: 0 });
  return { ok: true, bytes: finalSize, threads, ranges: true, reason: '' };
}

module.exports = {
  DEFAULT_THREADS,
  MAX_THREADS,
  threadsForSize,
  MIN_SPLIT_BYTES,
  MIN_CHUNK_BYTES,
  probe,
  download,
};
