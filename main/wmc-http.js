/**
 * WMC 启动器 · 统一 HTTP / 下载内核（对标 PCL2 的 ModNet.vb + ModSecret.vb）
 * ===========================================================================
 * 这一层把「怎么发请求、失败怎么办」集中管起来，所有下载都走它：
 *
 *  ① UA 档位（用户已拍板 ③：两种都做，默认 PCL2 风格）
 *     · pcl2   : `PCL2/2.9.4 Mozilla/5.0 AppleWebKit/537.36 Chrome/63.0.3239.132 Safari/537.36`
 *                （来源：PCL2 `ModSecret.vb` L27-33 真实拼接方式）
 *     · browser: 标准 Chrome UA
 *     · 另外补齐 Accept / Accept-Language，并按目标站点补 Referer
 *       （PCL2 `ModNet.vb:693` 的「是否模拟浏览器 UserAgent 和 Referer」开关）
 *
 *  ② 源级熔断（对标 PCL2 `NetTask.Source.FailCount`）
 *     按 host 记连续失败；达到阈值就冷却一段时间，期间优先另一个源。
 *
 *  ③ 指数退避 + 抖动（对标 PCL2 `NetRequestByClientRetry` 的分级重试）
 *     delay = min(base·2^(n-1), 8s) + rand(0,300ms)，只对「可重试」状态生效。
 *
 *  ④ 同域并发限流（对标 PCL2 的 `NetTaskThreadLimit` 思路，但按域名细分）
 *     避免把社区镜像一口气打死（这正是上一轮 400 的根因）。
 *
 *  ⑤ 双哈希校验（对标 PCL2 `FileChecker{ MinSize, ActualSize, Hash }`）
 *     BMCLAPI 老数据是 MD5、新数据是 SHA1，官方源是 MD5 —— 两种都要会。
 *
 *  ⑥ 下载落盘：先写 `.tmp` → 校验（大小 + 哈希）→ `renameSync`；失败一律删掉。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/* ============================================================================
   ① UA 档位
   ========================================================================== */

/** PCL2 的版本号（用于拼 UA，保持与 PCL 一致的形态） */
const PCL_STYLE_UA = 'PCL2/2.9.4 Mozilla/5.0 AppleWebKit/537.36 Chrome/63.0.3239.132 Safari/537.36';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const UA_MODES = [
  { id: 'pcl2', label: 'PCL2 风格', desc: '对国内镜像最友好（默认）', ua: PCL_STYLE_UA, simulateBrowser: false },
  { id: 'browser', label: '浏览器 UA', desc: '伪装成标准 Chrome，模拟浏览器 Referer', ua: BROWSER_UA, simulateBrowser: true },
];

let uaMode = 'pcl2';
function setUserAgentMode(mode) {
  if (UA_MODES.some((m) => m.id === mode)) uaMode = mode;
  return uaMode;
}
function getUserAgentMode() { return uaMode; }
function userAgentModes() { return UA_MODES.map((m) => ({ id: m.id, label: m.label, desc: m.desc })); }

/** 按目标站点补 Referer（模拟浏览器档位才会带） */
function refererFor(url) {
  try {
    const host = new URL(url).host;
    if (/bmclapi|bangbang93/i.test(host)) return { referer: 'https://bmclapi2.bangbang93.com/' };
    if (/mojang\.com|minecraft\.net/i.test(host)) return { referer: 'https://www.minecraft.net/' };
    if (/forge|neoforged/i.test(host)) return { referer: 'https://files.minecraftforge.net/' };
    if (/fabricmc|quiltmc/i.test(host)) return { referer: 'https://fabricmc.net/' };
  } catch { /* 忽略 */ }
  return {};
}

/** 组装请求头 */
function headersFor(url, extra = {}) {
  const mode = UA_MODES.find((m) => m.id === uaMode) || UA_MODES[0];
  return {
    'user-agent': mode.ua,
    accept: '*/*',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...(mode.simulateBrowser ? refererFor(url) : {}),
    ...extra,
  };
}

/* ============================================================================
   ② 源级熔断
   ========================================================================== */

const BREAKER_THRESHOLD = 5;          // 连续失败 5 次 → 熔断
const BREAKER_COOLDOWN_MS = 60 * 1000; // 冷却 60s
const sourceState = new Map();        // host → { fails, cooldownUntil, ok, fail }

function hostOf(url) {
  try { return new URL(url).host; } catch { return String(url); }
}
function breakerOf(host) {
  let entry = sourceState.get(host);
  if (!entry) { entry = { fails: 0, cooldownUntil: 0, ok: 0, fail: 0 }; sourceState.set(host, entry); }
  return entry;
}
function isCoolingDown(url) {
  const entry = breakerOf(hostOf(url));
  return entry.cooldownUntil > Date.now();
}
function noteSuccess(url) {
  const entry = breakerOf(hostOf(url));
  entry.fails = 0; entry.ok += 1; entry.cooldownUntil = 0;
}
function noteFailure(url, status) {
  const entry = breakerOf(hostOf(url));
  entry.fails += 1; entry.fail += 1;
  if (entry.fails >= BREAKER_THRESHOLD) {
    entry.cooldownUntil = Date.now() + BREAKER_COOLDOWN_MS;
    entry.fails = 0;
    console.warn(`[WMC][熔断] ${hostOf(url)} 连续失败达到阈值，冷却 ${BREAKER_COOLDOWN_MS / 1000}s`);
  }
  return entry;
}
function sourceStats() {
  return [...sourceState.entries()].map(([host, s]) => ({
    host, ok: s.ok, fail: s.fail, coolingDown: s.cooldownUntil > Date.now(),
    cooldownLeftMs: Math.max(0, s.cooldownUntil - Date.now()),
  }));
}
function resetSources() { sourceState.clear(); }

/* ============================================================================
   ③ 退避 / ④ 同域限流
   ========================================================================== */

const RETRYABLE = new Set([400, 403, 408, 425, 429, 500, 502, 503, 504, 509, 522, 524]);
const BASE_DELAY_MS = 400;
const MAX_DELAY_MS = 8000;

function backoffDelay(attempt) {
  const base = Math.min(BASE_DELAY_MS * (2 ** (attempt - 1)), MAX_DELAY_MS);
  return base + Math.floor(Math.random() * 300);      // 抖动，避免同步重试风暴
}

/* ★ 第 129 轮（用户反馈）：「下载慢，提升下载速度参考 pcl2」
   ---------------------------------------------------------------------------
   根因：同域并发上限只有 4。虽然 downloadLibraries 设了 8 并发，
         但同一域名（libraries.minecraft.net 之类）实际只有 4 个请求能并行，
         其余全部在队列里排队 → 用户感觉「很慢」。

   PCL2 的做法：每个文件独立线程，不做域名级限流（默认 4~8 线程，
   但请求分散在多个镜像域名上）。

   调整：
     · default 4 → 8（单域并发翻倍）
     · mojang/minecraft 官方域：+2 → 16（官方 CDN 抗压能力强）
     · bmclapi 镜像：3 → 6（镜像本身有配额，不宜过高）
   注意：不是越高越好。16 已经能跑满家用带宽，再高容易触发 CDN 限流。 */
/* ★ 第 207 轮（用户要求「MC 下载全程 64 线程」）：
   原来单主机并发只有 8（镜像 6），多文件下载根本跑不满带宽。
   实测：BMCLAPI 单请求 curl 就 429，说明限流是 IP 级的、跟并发无关，
   所以这里统一给 64，真撞到限流由 penalizeHost 自适应砍半。 */
const HOST_LIMITS = { default: 64, 'bmclapi2.bangbang93.com': 64, 'bmclapi.bangbang93.com': 64 };
let defaultHostLimit = Number(process.env.WMC_HOST_LIMIT) || HOST_LIMITS.default;
const hostQueues = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hostLimitFor(host) {
  if (HOST_LIMITS[host]) return HOST_LIMITS[host];
  if (/bangbang93|bmclapi/i.test(host)) return 3;
  if (/mojang\.com|minecraft\.net/i.test(host)) return Math.min(16, defaultHostLimit * 2);
  return defaultHostLimit;
}
/* 命中 429/503 就把该主机并发砍半，冷却 30 秒后逐级恢复 */
const hostPenalty = new Map();

function penalizeHost(host) {
  if (!host) return;
  const cur = hostPenalty.get(host) || { limit: hostLimitFor(host), until: 0 };
  cur.limit = Math.max(2, Math.floor(cur.limit / 2));
  cur.until = Date.now() + 30000;
  hostPenalty.set(host, cur);
  console.warn(`[WMC] ${host} 触发限流，并发降到 ${cur.limit}`);
}

function effectiveLimit(host) {
  const p = hostPenalty.get(host);
  if (p && Date.now() < p.until) return p.limit;
  if (p) {
    const base = hostLimitFor(host);
    p.limit = Math.min(base, p.limit * 2);
    p.until = Date.now() + 15000;
    return p.limit;
  }
  return hostLimitFor(host);
}

async function withHostLimit(url, task) {
  let host = '';
  try { host = new URL(url).host; } catch { return task(); }
  let entry = hostQueues.get(host);
  if (!entry) { entry = { running: 0, waiters: [] }; hostQueues.set(host, entry); }
  const limit = effectiveLimit(host);
  if (entry.running < limit) entry.running += 1;
  else await new Promise((resolve) => entry.waiters.push(() => { entry.running += 1; resolve(); }));
  try {
    return await task();
  } finally {
    entry.running = Math.max(0, entry.running - 1);
    const next = entry.waiters.shift();
    if (next) next();
  }
}

/* ============================================================================
   ⑤ 哈希工具（SHA1 / MD5 双支持）
   ========================================================================== */

function sizeOf(filePath) {
  try { return fs.statSync(filePath).size; } catch { return -1; }
}

function hashOfFile(filePath, algo = 'sha1') {
  const hash = crypto.createHash(algo);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 256);
    let read = 0;
    do {
      read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read > 0) hash.update(buffer.subarray(0, read));
    } while (read > 0);
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * 校验一个文件（对标 PCL2 的 FileChecker）
 * @param {{size?:number, sha1?:string, md5?:string, minSize?:number}} expect
 */
function verifyFile(filePath, expect = {}) {
  if (!fs.existsSync(filePath)) return { ok: false, reason: '文件不存在' };
  const size = (() => { try { return fs.statSync(filePath).size; } catch { return -1; } })();
  if (expect.minSize && size < Number(expect.minSize)) return { ok: false, reason: `文件过小（${size} < ${expect.minSize}）`, size };
  if (expect.size && Number(expect.size) > 0 && size !== Number(expect.size)) {
    return { ok: false, reason: `大小不符（${size} ≠ ${expect.size}）`, size };
  }
  if (expect.sha1) {
    const actual = hashOfFile(filePath, 'sha1');
    if (actual.toLowerCase() !== String(expect.sha1).toLowerCase()) {
      return { ok: false, reason: `sha1 不符（${actual} ≠ ${expect.sha1}）`, size, actual };
    }
  }
  if (expect.md5) {
    const actual = hashOfFile(filePath, 'md5');
    if (actual.toLowerCase() !== String(expect.md5).toLowerCase()) {
      return { ok: false, reason: `md5 不符（${actual} ≠ ${expect.md5}）`, size, actual };
    }
  }
  if (expect.sha256) {
    const actual = hashOfFile(filePath, 'sha256');
    if (actual.toLowerCase() !== String(expect.sha256).toLowerCase()) {
      return { ok: false, reason: `sha256 不符（${actual} ≠ ${expect.sha256}）`, size, actual };
    }
  }
  return { ok: true, size };
}

/** 文件是否已经满足要求（用于「成功保留」跳过下载） */
function isFileUsable(filePath, expect = {}) {
  try { return verifyFile(filePath, expect).ok; } catch { return false; }
}

/**
 * 按「预期体积」自适应超时（痛点一：大文件超时放宽）
 * 60MB 的 client.jar 用 60s 必然超时；这里按体积线性放宽。
 */
function adaptiveTimeout(expectedSize = 0, baseMs = 0) {
  if (baseMs > 0) return baseMs;
  const mb = Number(expectedSize) > 0 ? Number(expectedSize) / 1048576 : 0;
  if (mb <= 0) return 120000;                                   // 未知体积：2 分钟
  if (mb < 1) return 60000;                                     // < 1MB
  if (mb < 8) return 120000;                                    // < 8MB
  if (mb < 32) return 5 * 60 * 1000;                            // < 32MB
  if (mb < 128) return 15 * 60 * 1000;                          // < 128MB（client.jar 在这档）
  return 30 * 60 * 1000;                                        // 超大（资源包/整合包）
}

/**
 * 本地自愈：目标文件已存在且「看起来可用」就跳过下载。
 * 规则（痛点一要求）：
 *   · 有 sha1/md5/sha256 → 哈希一致才算可用；
 *   · 有预期体积且体积一致 → 可用（避免每次给几百 MB 算哈希）；
 *   · 都没有 → 只要不是空文件/过小就认为可用。
 *   · 中断留下的 .tmp 不算可用（会被清理）。
 */
function localExists(filePath, expect = {}) {
  try {
    if (!fs.existsSync(filePath)) return { usable: false, reason: '文件不存在' };
    const size = sizeOf(filePath);
    if (size <= 0) return { usable: false, size, reason: '空文件' };
    if (expect.size && Number(expect.size) > 0) {
      if (size === Number(expect.size)) return { usable: true, size, reason: '大小一致' };
      return { usable: false, size, reason: `大小不符（${size} ≠ ${expect.size}）` };
    }
    if (expect.sha1 || expect.md5 || expect.sha256) {
      const check = verifyFile(filePath, expect);
      return { usable: check.ok, size, reason: check.ok ? '哈希一致' : check.reason };
    }
    return { usable: size > 1024, size, reason: size > 1024 ? '体积合理' : '体积过小' };
  } catch (error) {
    return { usable: false, reason: String(error?.message || error) };
  }
}

/* ============================================================================
   ⑥ 镜像表（每条都实测过状态码；多镜像 + 按文件类型分派）
   ---------------------------------------------------------------------------
   实测记录（2026-11，本机 curl 逐条核过）：
     bmclapi2.bangbang93.com   全类型 200（元数据 / v1/objects / assets / maven / fabric-meta）
     bmclapi.bangbang93.com    备用域名：元数据/objects/assets/fabric-meta 200，libraries 502
     mirrors.ustc.edu.cn/bmclapi   仅覆盖 maven 依赖库（**无 /maven 前缀**），无 fabric-meta / assets
     bsmirror.hkmc.online      ✗ 证书已过期（SEC_E_CERT_EXPIRED）+ DNS 被劫持到 www.gov.cn
                               → 原始需求里提到的这个地址**实测不可用**，故不入表（见 docs 说明）
     mod.mcimirror.top         ✗ 是「模组信息」镜像，不提供游戏文件
   ========================================================================== */

const BMCLAPI = 'https://bmclapi2.bangbang93.com';
const BMCLAPI_ALT = 'https://bmclapi.bangbang93.com';
const USTC = 'https://mirrors.ustc.edu.cn/bmclapi';

/**
 * 每个规则给出「按优先级的镜像模板数组」。
 * $1/$2 是正则捕获组；同一类文件会把所有镜像都试一遍（熔断/失败自动跳过）。
 */
const REWRITES = [
  // 资源对象：BMCLAPI /assets/<2>/<hash>
  {
    re: /^https:\/\/resources\.download\.minecraft\.net\/(.+)$/,
    to: [`${BMCLAPI}/assets/$1`, `${BMCLAPI_ALT}/assets/$1`],
  },
  // 依赖库：BMCLAPI 的 /maven 与 /libraries 双前缀；USTC 走裸路径（无 /maven）
  {
    re: /^https:\/\/libraries\.minecraft\.net\/(.+)$/,
    to: [`${BMCLAPI}/maven/$1`, `${BMCLAPI}/libraries/$1`, `${BMCLAPI_ALT}/libraries/$1`, `${USTC}/$1`],
  },
  // 元数据 / 对象（manifest / version json / v1-packages / v1-objects）
  {
    re: /^https:\/\/(piston-meta|launchermeta|piston-data|launcher)\.mojang\.com\/(.+)$/,
    to: [`${BMCLAPI}/$2`, `${BMCLAPI_ALT}/$2`],
  },
  // 加载器 maven
  { re: /^https:\/\/maven\.fabricmc\.net\/(.+)$/, to: [`${BMCLAPI}/maven/$1`, `${BMCLAPI}/libraries/$1`, `${USTC}/$1`] },
  { re: /^https:\/\/maven\.minecraftforge\.net\/(.+)$/, to: [`${BMCLAPI}/maven/$1`, `${BMCLAPI}/libraries/$1`] },
  { re: /^https:\/\/maven\.neoforged\.net\/releases\/(.+)$/, to: [`${BMCLAPI}/maven/$1`] },
  // Fabric / Quilt 元数据 API：**强制走镜像**（用户要求），官方排最后兜底
  {
    re: /^https:\/\/meta\.fabricmc\.net\/(.+)$/,
    to: [`${BMCLAPI}/fabric-meta/$1`, `${BMCLAPI_ALT}/fabric-meta/$1`],
  },
  {
    re: /^https:\/\/meta\.quiltmc\.org\/(.+)$/,
    to: [`${BMCLAPI}/quilt-meta/$1`],
  },
  // 官方 Forge promotions（BMCLAPI 无对应镜像，保持官方）
  { re: /^https:\/\/files\.minecraftforge\.net\/(.+)$/, to: [] },
];

/** 已确认不可用/被劫持的镜像（保留名单，便于界面与日志如实说明） */
const UNUSABLE_MIRRORS = [
  { host: 'bsmirror.hkmc.online', reason: 'TLS 证书已过期 + DNS 被劫持，实测 000' },
  { host: 'mod.mcimirror.top', reason: '仅为模组信息镜像，不提供游戏文件' },
  { host: 'download.mcbbs.net', reason: '实测不可达（000）' },
];

/** 取某个官方 URL 的全部镜像候选（按优先级） */
function mirrorUrls(url) {
  const out = [];
  for (const rule of REWRITES) {
    const matched = String(url).match(rule.re);
    if (matched) {
      for (const template of rule.to) {
        const candidate = template.replace(/\$(\d)/g, (_, index) => matched[Number(index)] || '');
        if (candidate && !out.includes(candidate)) out.push(candidate);
      }
      break;
    }
  }
  return out;
}

/**
 * 组装候选源：优先镜像 → 官方（或反向），并跳过正在冷却的源
 * @param {{preferMirror?:boolean, includeCooling?:boolean}} options
 */
function candidateUrls(url, options = {}) {
  const mirrors = mirrorUrls(url);
  const ordered = options.preferMirror ? [...mirrors, url] : [url, ...mirrors];
  if (options.includeCooling) return ordered;
  const healthy = ordered.filter((candidate) => !isCoolingDown(candidate));
  return healthy.length ? healthy : ordered;      // 全都在冷却就硬着头皮试
}

/* ============================================================================
   下载本体：.tmp → 校验 → renameSync
   ========================================================================== */

async function fetchToFile(url, targetPath, options = {}) {
  /* 单独调用 fetchToFile 时也走「多源」：默认尝试所有镜像候选。
     关掉方式：options.singleSource = true（downloadResilient 内部就是这么用的，
     它自己负责换源/退避/熔断，避免套娃）。 */
  if (!options.singleSource) {
    const candidates = candidateUrls(url, { preferMirror: options.preferMirror });
    if (candidates.length > 1) {
      let lastError = null;
      for (const candidate of candidates) {
        try {
          return await fetchSingle(candidate, targetPath, { ...options, singleSource: true });
        } catch (error) {
          lastError = error;
          if (options.onProgress) {
            options.onProgress({ progress: 0, message: `${new URL(candidate).host} 失败，换下一个源…`, retry: true });
          }
        }
      }
      throw lastError || new Error('所有源都失败');
    }
  }
  return fetchSingle(url, targetPath, options);
}

async function fetchSingle(url, targetPath, options = {}) {
  const {
    onProgress, expectedSize = 0, sha1 = '', md5 = '', sha256 = '',
    minSize = 0, timeoutMs = 0, headers = null,
  } = options;

  /* 本地自愈：文件已存在且可用 → 直接跳过，不重复下载 */
  if (!options.force) {
    const existing = localExists(targetPath, { size: expectedSize, sha1, md5, sha256, minSize });
    if (existing.usable) {
      if (onProgress) onProgress({ receivedBytes: existing.size, totalBytes: existing.size, progress: 1 });
      return { path: targetPath, sizeBytes: existing.size, verified: true, skipped: true, reason: existing.reason };
    }
  }

  // 大文件按体积放宽超时（client.jar 这类 60s 必挂）
  const effectiveTimeout = adaptiveTimeout(expectedSize || options.expectedSize, timeoutMs);

  if (!/^https?:\/\//i.test(String(url))) throw new Error("地址不合法：" + url);

  const tmpPath = targetPath + '.tmp';
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  /* ═══════════════════════════════════════════════════════════════════════
     Range 断点续传（第 90 轮）
     -----------------------------------------------------------------------
     已有 .tmp 就发 Range: bytes=<size>- 从断点继续：
       · 206 Partial Content     → 追加写（flags 'a'）
       · 200 OK                  → 服务器不支持 Range，清空重下（flags 'w'）
       · 416 Range Not Satisfiable → 文件已完整，直接校验
     网络中断时**保留 .tmp**（不删），下次调用才能续传。
     ═══════════════════════════════════════════════════════════════════════ */
  let resumeFrom = 0;
  try {
    const st = fs.statSync(tmpPath);
    const want = Number(expectedSize) || 0;
    if (st.size > 0 && want && st.size === want) {
      resumeFrom = -1;                 // .tmp 已完整，直接校验
    } else if (st.size > 0) {
      resumeFrom = st.size;            // 有断点，续传
      if (onProgress) onProgress({ receivedBytes: resumeFrom, totalBytes: want, progress: 0, message: '发现断点，续传中…' });
    }
  } catch { /* 无 .tmp，从头下 */ }

  const baseHeaders = { ...(headers || headersFor(url)) };
  if (resumeFrom > 0) baseHeaders.Range = 'bytes=' + resumeFrom + '-';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);

  try {
    let received = 0;
    let total = Number(expectedSize) || 0;

    if (resumeFrom !== -1) {
      const response = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: baseHeaders,
      });

      if (response.status === 416) {
        /* 范围不可满足 = 文件已到末尾 */
        if (onProgress) onProgress({ receivedBytes: 0, totalBytes: 0, progress: 0, message: '断点已到文件末尾，直接校验' });
      } else if (!response.ok) {
        let snippet = '';
        try { snippet = (await response.text()).slice(0, 200).replace(/\s+/g, ' '); } catch { /* ignore */ }
        const error = new Error('HTTP ' + response.status + (snippet ? ' · ' + snippet : ''));
        error.status = response.status;
        if (response.status === 429 || response.status === 503) {
          try { penalizeHost(new URL(url).host); } catch { /* 忽略 */ }
        }
        error.body = snippet;
        error.url = url;
        throw error;
      } else {
        if (!response.body) throw new Error('响应没有内容体');

        const appendMode = response.status === 206 && resumeFrom > 0;
        const headerSize = Number(response.headers.get('content-length') || 0);

        if (appendMode) {
          received = resumeFrom;
          total = headerSize ? resumeFrom + headerSize : (Number(expectedSize) || 0);
        } else {
          received = 0;
          total = headerSize || Number(expectedSize) || 0;
          if (resumeFrom > 0) {
            try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
            if (onProgress) onProgress({ receivedBytes: 0, totalBytes: total, progress: 0, message: '服务器不支持续传，重新下载' });
          }
        }

        const stream = fs.createWriteStream(tmpPath, { flags: appendMode ? 'a' : 'w' });
        const reader = response.body.getReader();
        let lastReport = 0;

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.length;
          stream.write(Buffer.from(value));
          if (onProgress && Date.now() - lastReport > 120) {
            lastReport = Date.now();
            onProgress({ receivedBytes: received, totalBytes: total, progress: total ? received / total : 0 });
          }
        }
        await new Promise((resolve, reject) => stream.end((error) => (error ? reject(error) : resolve())));
      }
    }

    const check = verifyFile(tmpPath, { size: expectedSize, sha1, md5, sha256, minSize });
    if (!check.ok) {
      fs.rmSync(tmpPath, { force: true });
      const error = new Error('校验失败：' + check.reason);
      error.code = 'VERIFY_FAILED';
      throw error;
    }

    fs.rmSync(targetPath, { force: true });
    fs.renameSync(tmpPath, targetPath);
    noteSuccess(url);
    const finalSize = Number(expectedSize) || received || (fs.existsSync(targetPath) ? fs.statSync(targetPath).size : 0);
    if (onProgress) onProgress({ receivedBytes: finalSize, totalBytes: finalSize, progress: 1 });
    return { path: targetPath, sizeBytes: finalSize, verified: true, resumed: resumeFrom > 0 };
  } catch (error) {
    /* 关键：网络类错误**保留 .tmp** 供下次续传；
       只有确定性失败（404/403/校验失败）才删。 */
    const deterministic = error?.status === 404 || error?.status === 403 || error?.code === 'VERIFY_FAILED';
    if (deterministic) {
      try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    } else if (onProgress && resumeFrom > 0) {
      try { onProgress({ receivedBytes: resumeFrom, totalBytes: expectedSize || 0, progress: 0, message: '下载中断，已保留断点（下次自动续传）' }); } catch { /* ignore */ }
    }
    if (error?.status) noteFailure(url, error.status);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/* ============================================================================
   带「换源 + 指数退避 + 熔断跳过」的下载
   ========================================================================== */

function logFailure({ url, status, attempt, headers, body, cooling }) {
  const headerText = Object.entries(headers || {}).map(([k, v]) => `${k}: ${v}`).join(' | ');
  console.error(
    `[WMC][下载失败] ${status || 'ERR'} ${url}\n`
    + `             请求头: ${headerText}\n`
    + `             第 ${attempt} 次尝试${cooling ? '（该源已熔断冷却）' : ''}${body ? ` · 响应: ${String(body).slice(0, 120)}` : ''}`,
  );
}

/**
 * @param {{preferMirror?:boolean, retries?:number, onProgress?:Function}} options
 */
async function downloadResilient(url, targetPath, options = {}) {
  const maxAttempts = Math.max(1, Number(options.retries) || 4);
  const failures = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const candidates = candidateUrls(url, { preferMirror: options.preferMirror });
    let sawRetryable = false;

    for (const candidate of candidates) {
      /* ★ 第 139 轮：调用方可以指定 headers（如镜像站要简单 UA，
         清华的反代会把带 AppleWebKit/Chrome 的 UA 当盗链挡成 403）。
         以前这里无条件 headersFor()，把调用方的 headers 丢了。 */
      const headers = { ...headersFor(candidate), ...(options.headers || {}) };
      try {
        // singleSource：换源/退避由本函数统一负责，避免套娃
        const result = await withHostLimit(candidate, () => fetchToFile(candidate, targetPath, { ...options, headers, singleSource: true }));
        if (candidate !== url) {
          options.onProgress?.({ progress: 1, message: `已切换镜像源成功（${hostOf(candidate)}）`, retry: true });
        }
        return { ...result, url: candidate, mirrored: candidate !== url, attempts: attempt };
      } catch (error) {
        const status = error?.status || 0;
        const cooling = isCoolingDown(candidate);
        logFailure({ url: candidate, status, attempt, headers, body: error?.body, cooling });
        failures.push(`${candidate} → ${status || 'ERR'}${error?.body ? ` · ${String(error.body).slice(0, 50)}` : ''}`);
        // 404 这类「确定性失败」继续换源，但不原地空转
        if (!status || RETRYABLE.has(status) || error?.code === 'UND_ERR_SOCKET' || error?.code === 'VERIFY_FAILED') {
          sawRetryable = true;
        }
      }
    }

    if (!sawRetryable) break;
    if (attempt < maxAttempts) {
      const wait = backoffDelay(attempt);
      options.onProgress?.({ progress: 0, message: `第 ${attempt} 次失败，${wait}ms 后重试…`, retry: true });
      await sleep(wait);
    }
  }

  const error = new Error([
    `下载失败（已重试 ${maxAttempts} 次）`,
    ...failures.map((line) => `  ${line}`),
    `  UA: ${headersFor(url)['user-agent']}`,
  ].join('\n'));
  error.url = url;
  error.failures = failures;
  error.status = 0;
  throw error;
}

/* ============================================================================
   纯 HTTP 取文本 / JSON（同样带换源 + 重试）
   ========================================================================== */

async function fetchTextResilient(url, options = {}) {
  const maxAttempts = Math.max(1, Number(options.retries) || 3);
  const errors = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    for (const candidate of candidateUrls(url, { preferMirror: options.preferMirror })) {
      try {
        const response = await withHostLimit(candidate, () => fetch(candidate, {
          redirect: 'follow',
          signal: AbortSignal.timeout(options.timeoutMs || 20000),
          headers: headersFor(candidate),
        }));
        if (!response.ok) {
          const error = new Error(`HTTP ${response.status}`);
          error.status = response.status;
          throw error;
        }
        noteSuccess(candidate);
        return { text: await response.text(), url: candidate, mirrored: candidate !== url };
      } catch (error) {
        errors.push(`${candidate} → ${error?.status || 'ERR'}`);
        if (error?.status) noteFailure(candidate, error.status);
      }
    }
    if (attempt < maxAttempts) await sleep(backoffDelay(attempt));
  }
  const error = new Error(`请求失败：${url}\n  ${errors.join('\n  ')}`);
  error.failures = errors;
  throw error;
}

async function fetchJsonResilient(url, options = {}) {
  const result = await fetchTextResilient(url, options);
  try {
    return { json: JSON.parse(result.text), url: result.url, mirrored: result.mirrored };
  } catch (error) {
    throw new Error(`${url} 返回的不是合法 JSON：${error.message}`);
  }
}

module.exports = {
  // UA
  UA_MODES, PCL_STYLE_UA, BROWSER_UA, setUserAgentMode, getUserAgentMode, userAgentModes, headersFor,
  // 熔断
  isCoolingDown, noteSuccess, noteFailure, sourceStats, resetSources, BREAKER_THRESHOLD, BREAKER_COOLDOWN_MS,
  // 退避 / 限流
  RETRYABLE, backoffDelay, withHostLimit, hostLimitFor, setDefaultHostLimit: (n) => { defaultHostLimit = Math.max(1, Number(n) || 4); return defaultHostLimit; }, getDefaultHostLimit: () => defaultHostLimit,
  // 哈希
  hashOfFile, verifyFile, isFileUsable, localExists, adaptiveTimeout, BIG_FILE_BYTES:
  // 镜像
  BMCLAPI, BMCLAPI_ALT, USTC, REWRITES, UNUSABLE_MIRRORS, mirrorUrls, candidateUrls, hostOf,
  // 下载
  fetchToFile, downloadResilient, fetchTextResilient, fetchJsonResilient,
};