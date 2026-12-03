/**
 * WMC · Java（Adoptium Temurin）下载源
 * ===========================================================================
 * ★ 第 139 轮：用户反馈「下载 java 的速度很慢」
 *
 * ── 慢的根因（实测）──────────────────────────────────────────────────────────
 *   原实现写死 preferMirror: false，直连 api.adoptium.net，
 *   而该 API 会 307 跳到 GitHub Release（release-assets.githubusercontent.com）。
 *   实测（本机 2026-11-29）：
 *     GitHub  : 40 KB/s   → 205 MB 的 JDK 21 要下 85 分钟
 *     清华镜像 : 37 MB/s   → 5 秒下完
 *   差距约 900 倍。
 *
 * ── 做法 ────────────────────────────────────────────────────────────────────
 *   1. 先用官方 API 查「这次该下哪个文件」：拿 package.name + package.size
 *      + package.checksum(sha256)。这一步只是 JSON，很快，且能拿到权威校验和。
 *   2. 再把同样的文件名拼到国内镜像上（清华 / 中科大 / 北外），多源并发探测。
 *   3. 下完用官方给的 sha256 校验 —— 镜像下错了或被人换了文件会立刻发现。
 *   4. 镜像全挂才回落到官方 GitHub。
 *
 *   镜像目录结构（与 Adoptium 官方 release 文件名一一对应）：
 *     <mirror>/Adoptium/<major>/jdk/<arch>/<os>/<package.name>
 *   例：
 *     https://mirrors.tuna.tsinghua.edu.cn/Adoptium/21/jdk/x64/windows/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip
 * ===========================================================================
 */
const http = require('./wmc-http');

/** 国内镜像（顺序 = 优先级）；都用同一套路径规则 */
const MIRRORS = [
  {
    id: 'tuna',
    label: '清华 TUNA',
    base: 'https://mirrors.tuna.tsinghua.edu.cn/Adoptium',
    /* 实测本机 37 MB/s，最快 */
  },
  {
    id: 'huawei',
    label: '华为云',
    base: 'https://mirrors.huaweicloud.com/adoptium',
    /* 实测约 45 KB/s，但线路不同，清华挂了还能兜底 */
  },
];
/* 已实测**不存在**这些镜像的 Adoptium 目录（都返回 404），不要加回来：
     中科大 https://mirrors.ustc.edu.cn/adoptium
     北外   https://mirrors.bfsu.edu.cn/Adoptium
     南大   https://mirror.nju.edu.cn/Adoptium
     阿里云 https://mirrors.aliyun.com/adoptium
     腾讯云 https://mirrors.cloud.tencent.com/Adoptium */

/** 官方 API（查文件名 / 大小 / sha256） */
function assetsApi(major, platform) {
  const q = new URLSearchParams({
    architecture: platform.arch,
    image_type: 'jdk',
    os: platform.os,
    vendor: 'eclipse',
  });
  return `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?${q.toString()}`;
}

/**
 * 查这次该下哪个文件
 * @returns {Promise<{ok:boolean, name:string, size:number, sha256:string, officialUrl:string, version:string, reason:string}>}
 */
async function resolvePackage(major, platform) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    let res;
    try {
      res = await fetch(assetsApi(major, platform), {
        headers: { 'User-Agent': 'WMC-Launcher', Accept: 'application/json' },
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return { ok: false, reason: `Adoptium API HTTP ${res.status}`, name: '', size: 0, sha256: '', officialUrl: '', version: '' };

    const list = await res.json();
    if (!Array.isArray(list) || !list.length) {
      return { ok: false, reason: 'Adoptium 没有返回可用的包', name: '', size: 0, sha256: '', officialUrl: '', version: '' };
    }

    for (const item of list) {
      const b = item?.binary;
      if (!b || b.os !== platform.os || b.architecture !== platform.arch || b.image_type !== 'jdk') continue;
      const pkg = b.package || {};
      if (!pkg.name) continue;
      return {
        ok: true,
        name: String(pkg.name),
        size: Number(pkg.size) || 0,
        sha256: String(pkg.checksum || ''),
        officialUrl: String(pkg.link || ''),
        version: String(item.version?.semver || ''),
        reason: '',
      };
    }
    return { ok: false, reason: `没找到 ${platform.os}/${platform.arch} 的 jdk 包`, name: '', size: 0, sha256: '', officialUrl: '', version: '' };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error).slice(0, 120), name: '', size: 0, sha256: '', officialUrl: '', version: '' };
  }
}

/**
 * 拼镜像地址
 * @param {string} name 官方包名，如 OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip
 */
function mirrorUrl(mirror, major, platform, name) {
  return `${mirror.base}/${major}/jdk/${platform.arch}/${platform.os}/${encodeURIComponent(name)}`;
}

/**
 * 列出候选下载地址（镜像在前，官方垫底）
 * @returns {Array<{id:string, label:string, url:string}>}
 */
function candidateUrls(major, platform, name, officialUrl) {
  const list = MIRRORS.map((m) => ({
    id: m.id,
    label: m.label,
    url: mirrorUrl(m, major, platform, name),
  }));
  if (officialUrl) {
    list.push({ id: 'official', label: 'Adoptium 官方（GitHub）', url: officialUrl });
  }
  return list;
}

/**
 * 探测每个源是否可用 + 粗略测速（只取前 256KB，很快）
 * 返回按「能下 + 快」排序的列表，方便挑最好的源。
 */
async function probeSources(sources, { timeoutMs = 6000, bytes = 262144 } = {}) {
  const out = [];
  await Promise.all(sources.map(async (src) => {
    const started = Date.now();
    let ok = false;
    let bytesGot = 0;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(src.url, {
          headers: { 'User-Agent': 'WMC-Launcher', Range: `bytes=0-${bytes - 1}` },
          signal: ctrl.signal,
        });
        if (res.ok || res.status === 206) {
          const buf = await res.arrayBuffer();
          bytesGot = buf.byteLength;
          ok = bytesGot > 0;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch { /* 这个源不通 */ }
    const ms = Math.max(1, Date.now() - started);
    out.push({
      ...src,
      ok,
      speed: ok ? Math.round((bytesGot / ms) * 1000) : 0, /* 字节/秒 */
      latencyMs: ms,
    });
  }));
  /* 能下的排前面，速度快的排前面；测速失败的垫底 */
  return out.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1;
    return b.speed - a.speed;
  });
}

module.exports = {
  MIRRORS,
  assetsApi,
  resolvePackage,
  mirrorUrl,
  candidateUrls,
  probeSources,
};
