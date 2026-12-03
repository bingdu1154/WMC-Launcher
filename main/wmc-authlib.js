/**
 * WMC 启动器 · authlib-injector 服务（离线账号解锁：不再被降级成 Demo）
 * ===========================================================================
 * 背景：离线账号启动时，Mojang 客户端会因为「认证无效」把游戏降级成 Demo 试玩版
 * （没有多人游戏按钮）。社区做法（PCL2 等主流启动器）是挂载 authlib-injector：
 *
 *   -javaagent:<authlib-injector.jar 绝对路径>=<认证服务器地址>
 *
 * 本模块负责：
 *   ① 从**官方 artifact 元数据**拿最新版本（含 sha256）并下载到启动器缓存目录
 *      https://authlib-injector.yushi.moe/artifact/latest.json
 *      → { build_number, version, download_url, checksums.sha256 }
 *      兜底源：GitHub Releases API（实测 v1.2.8 / 341 KB）
 *   ② 生成「离线档案」：**稳定的离线 UUID**（与离线服务器一致的 v3 算法）
 *      + 非空 accessToken + userType=msa —— 绝不再传 0/null，也绝不传 --demo
 *   ③ 给出要注入的 JVM 参数
 *
 * 背景知识：离线模式服务器的 UUID 算法是 MD5("OfflinePlayer:" + 玩家名) 后设置
 * version/variant 位（RFC 4122 v3），这里照做，保证单机/离线服身份稳定。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const http = require('./wmc-http.js');

const ARTIFACT_META = 'https://authlib-injector.yushi.moe/artifact/latest.json';
const GITHUB_LATEST = 'https://api.github.com/repos/yushijinhun/authlib-injector/releases/latest';

/* ============================================================================
   元数据 / 下载
   ========================================================================== */

function cacheDirFor(launcherDir) {
  return path.join(launcherDir || process.cwd(), 'cache', 'authlib');
}

/** 取最新版本元数据：官方 artifact → GitHub Releases 兜底 */
async function fetchArtifactInfo() {
  // ① 官方（带 sha256，最可靠）
  try {
    const result = await http.fetchJsonResilient(ARTIFACT_META, { preferMirror: false, retries: 2 });
    const meta = result.json;
    if (meta?.download_url) {
      return {
        source: 'authlib-injector 官方 artifact',
        version: String(meta.version || ''),
        build: meta.build_number,
        url: meta.download_url,
        sha256: String(meta.checksums?.sha256 || ''),
        size: Number(meta.size || 0),
      };
    }
  } catch (error) {
    console.warn('[WMC] authlib 官方元数据失败，改用 GitHub：', error?.message?.split('\n')[0]);
  }

  // ② GitHub Releases（实测可用；可能有速率限制）
  const gh = await http.fetchJsonResilient(GITHUB_LATEST, { preferMirror: false, retries: 2 });
  const tag = String(gh.json?.tag_name || '').replace(/^v/, '');
  const asset = (gh.json?.assets || []).find((a) => String(a.name).endsWith('.jar'));
  if (!asset) throw new Error('GitHub 上没有找到 authlib-injector 的 jar 资产');
  return {
    source: 'GitHub Releases',
    version: tag,
    build: 0,
    url: asset.browser_download_url,
    sha256: '',
    size: Number(asset.size || 0),
  };
}

/**
 * 确保 authlib-injector.jar 就位（已存在且校验通过就跳过）
 * @param {{launcherDir:string, force?:boolean, onProgress?:Function}} params
 */
async function ensureAuthlib(params = {}) {
  const launcherDir = params.launcherDir || process.cwd();
  const cacheDir = cacheDirFor(launcherDir);
  const notify = (payload) => params.onProgress?.(payload);

  notify({ stage: 'authlib', progress: 0, message: '检查 authlib-injector…' });

  // 已有的 jar 先看看能不能用（记录在 meta.json 里，便于离线复用）
  const metaFile = path.join(cacheDir, 'authlib-meta.json');
  let cachedMeta = null;
  try { cachedMeta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { /* 忽略 */ }
  if (!params.force && cachedMeta?.jarPath && fs.existsSync(cachedMeta.jarPath)) {
    const check = http.verifyFile(cachedMeta.jarPath, {
      sha256: cachedMeta.sha256 || '', minSize: 100 * 1024,
    });
    if (check.ok) {
      return {
        ok: true, skipped: true, jarPath: cachedMeta.jarPath,
        version: cachedMeta.version || '', build: cachedMeta.build || 0,
        sha256: cachedMeta.sha256 || '', source: cachedMeta.source || '本地缓存',
        note: '启动器缓存里已有 authlib-injector',
      };
    }
  }

  const info = await fetchArtifactInfo();
  fs.mkdirSync(cacheDir, { recursive: true });
  const jarPath = path.join(cacheDir, `authlib-injector-${info.version || 'latest'}.jar`);
  notify({ stage: 'authlib', progress: 0.3, message: `下载 authlib-injector ${info.version}…` });

  await http.downloadResilient(info.url, jarPath, {
    sha256: info.sha256,
    expectedSize: info.size,
    minSize: 100 * 1024,                 // 真 jar 有 300+ KB，小于 100KB 一定是错误页面
    timeoutMs: 3 * 60 * 1000,
    preferMirror: false,                 // 官方 artifact 没有国内镜像
    retries: 3,
    onProgress: (payload) => notify({
      stage: 'authlib', progress: 0.3 + (payload.progress || 0) * 0.7,
      receivedBytes: payload.receivedBytes, totalBytes: payload.totalBytes,
      message: `下载 authlib-injector ${info.version}…`,
    }),
  });

  const stored = {
    jarPath, version: info.version, build: info.build, sha256: info.sha256,
    source: info.source, updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(metaFile, JSON.stringify(stored, null, 2), 'utf8');
  notify({ stage: 'authlib', progress: 1, message: `authlib-injector ${info.version} 已就绪` });

  return {
    ok: true, skipped: false, jarPath, version: info.version, build: info.build,
    sha256: info.sha256, source: info.source,
    note: '已下载到启动器 cache/authlib，不写入游戏目录',
  };
}

/* ============================================================================
   离线档案（UUID / Token）
   ========================================================================== */

/** 离线模式 UUID：与服务器一致的 v3（MD5("OfflinePlayer:"+name) + 版本位） */
function offlineUuid(name) {
  const md5 = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30;      // version 3
  md5[8] = (md5[8] & 0x3f) | 0x80;      // variant
  const hex = md5.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 生成非空 accessToken（32 字节 hex），绝不传 0/null */
function randomToken(seed) {
  const material = seed ? `WMC:${seed}:${Date.now()}` : `WMC:${crypto.randomUUID()}`;
  return crypto.createHash('sha256').update(material).digest('hex');
}

/**
 * 生成离线档案（账号信息永远不为空，避免被判定为 Demo）
 * @param {{name?:string}} params
 */
function buildOfflineProfile(params = {}) {
  const name = String(params.name || '冒险者').trim() || '冒险者';
  return {
    name,
    uuid: offlineUuid(name),
    accessToken: randomToken(name),
    userType: 'msa',              // 现代客户端用 msa；老版本模板同样接受
    type: 'offline',
    // 兼容既有 bridge 字段
    id: `offline:${name}`,
    typeLabel: '离线登录',
  };
}

/* ============================================================================
   JVM 参数
   ========================================================================== */

/**
 * authlib-injector 的挂载参数
 * -javaagent:<jar 绝对路径>=<认证服务器地址>
 */
function authlibJvmArgs({ jarPath, authServer = '' }) {
  if (!jarPath) return [];
  const server = String(authServer || '').trim();
  // 没配置真实认证服务器时不注入：指向 http://localhost 会让 authlib 连不上，
  // 打出 "Failed to fetch metadata: Connection refused" 并把启动拖进异常状态。
  if (!server || isLocalOnlyServer(server)) return [];
  return [`-javaagent:${path.resolve(jarPath)}=${server}`];
}

/** 判断是否是「本机且无服务」的占位地址（这类不该注入） */
function isLocalOnlyServer(server) {
  try {
    const url = new URL(server);
    const host = url.hostname.toLowerCase();
    return (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1')
      && (!url.port || url.port === '80' || url.port === '443');
  } catch {
    return false;
  }
}

/** 判断是否值得挂载（离线账号 → 必须挂，否则 Demo） */
function shouldInject(account) {
  if (!account) return true;
  return account.type !== 'msa';       // 只有正版登录才不需要
}

module.exports = {
  ARTIFACT_META, GITHUB_LATEST,
  cacheDirFor, fetchArtifactInfo, ensureAuthlib,
  offlineUuid, randomToken, buildOfflineProfile,
  authlibJvmArgs, shouldInject, isLocalOnlyServer,
};