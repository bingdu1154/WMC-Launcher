/**
 * WMC 启动器 · 更新服务
 * ===========================================================================
 * ★ 第 134 轮：按 PCL2 的更新模型重做（用户要求方案 A）
 *
 * 参考 PCL2 的三个核心设计（源码依据）：
 *
 *   ① Application.xaml.vb:41  `--update <PID> <旧文件> <新文件> <是否重启>`
 *      —— 运行中的程序不能覆盖自己，必须交给外部进程完成替换。
 *      Electron 打包后代码在 resources/app.asar 里、运行时锁定，
 *      所以打包态改用 Squirrel 安装包（Setup.exe）替换，等价于 PCL2 的辅助进程。
 *
 *   ② ModSecret.vb:152  `IsUpdateWaitingRestart`
 *      —— 下好了但用户还在用，就记「待重启」标记，下次退出时静默完成。
 *      我们用 <userData>/update-pending.json 实现。
 *
 *   ③ PageSetupSystem.xaml:126  四档更新策略
 *      —— 自动下载 / 显示提示 / 仅安全更新提示 / 关闭。原样实现。
 *
 * 更新源支持两种（都真实可用）：
 *   A) GitHub Releases —— 自动读 tag_name / assets / digest(sha256)
 *      配置写 owner/repo，或 https://github.com/owner/repo
 *   B) 自建清单 update.json —— 完全自定义，适合自有服务器或本地离线
 *
 * 运行形态自动识别：
 *   · 开发态（app.isPackaged === false）→ 解压 zip 覆盖源码目录
 *   · 打包态（app.isPackaged === true） → 运行 Setup.exe 安装（asar 不能直接改）
 * ===========================================================================
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const http = require('./wmc-http.js');
const fastDl = require('./wmc-fast-download.js');

/* ------------------------------------------------------------------ 常量 */

/** 覆盖更新时必须跳过的目录（用户数据 / 运行时 / 依赖） */
const PROTECTED_DIRS = new Set([
  '.wmc-game', '.wmc-profile', 'runtime', 'node_modules', 'cache', 'libraries', 'updates', '.git', '.verify',
]);

const PROTECTED_FILES = new Set(['update-source.json', 'update.json', 'update-state.json', 'update-pending.json']);

const REQUIRED_FILES = ['main.js', 'app.html', 'package.json'];

/** 四档更新策略（对齐 PCL2 PageSetupSystem.xaml:126） */
const UPDATE_MODES = [
  { value: 'auto', label: '有新版本时自动下载', desc: '检测到就后台下载，退出时自动安装' },
  { value: 'notify', label: '有新版本时显示提示', desc: '只提示，由你决定是否下载' },
  { value: 'off', label: '关闭更新检查', desc: '完全不联网检查' },
];

/* ------------------------------------------------------------------ 工具 */

const sourceFile = (d) => path.join(d, 'update-source.json');
const pendingFile = (d) => path.join(d, 'update-pending.json');
const updatesDir = (d) => path.join(d, 'updates');

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); return true; } catch { return false; }
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJsonFile(file, data) {
  try { ensureDir(path.dirname(file)); fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); return true; } catch { return false; }
}

/* ------------------------------------------------------------ 更新源配置 */

/**
 * 官方仓库：没有单独配置更新源时默认用它。
 * 用户在设置里填了别的 owner/repo 或清单地址，就以用户填的为准。
 */
const DEFAULT_REPO = 'bingdu1154/WMC-Launcher';

function getSource(userDataDir) {
  const j = readJsonFile(sourceFile(userDataDir)) || {};
  const type = String(j.type || '');
  const repo = String(j.repo || '');
  const url = String(j.url || '');

  const base = {
    type,
    repo,
    url,
    mode: UPDATE_MODES.some((m) => m.value === j.mode) ? j.mode : 'auto',
    updatedAt: String(j.updatedAt || ''),
  };

  /* 完全没配过 → 回落到内置的官方仓库（开箱即用，不用用户先填一遍） */
  if (!base.type && !base.repo && !base.url) {
    return { ...base, type: 'github', repo: DEFAULT_REPO, builtin: true };
  }
  return base;
}

/**
 * 保存更新源。接受：
 *   { repo: 'owner/repo' }            → GitHub Releases
 *   { url: 'https://…/update.json' }  → 自建清单
 *   { url: 'C:/path/update.json' }    → 本地清单（离线升级）
 *   { mode: 'auto'|'notify'|'off' }
 */
function setSource(userDataDir, patch = {}) {
  const cur = getSource(userDataDir);
  const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };

  let urlRaw = String(next.url || '').trim();
  let repoRaw = String(next.repo || '').trim();

  /* ★ 判断这串是「owner/repo」还是「地址 / 本地路径」
     ------------------------------------------------------------
     旧实现只看有没有斜杠，结果 C:/…/update.json 这种本地路径
     被当成 GitHub 仓库去请求，报「仓库或 Release 不存在」。 */
  const looksLikeUrlOrPath = (t) => (
    /^[a-z]:[\\/]/i.test(t)             // C:\ 或 C:/
    || /^https?:\/\//i.test(t)           // http(s)
    || /\.json$/i.test(t)                // 清单文件
    || t.includes('\\')                // 反斜杠
    || (t.match(/\//g) || []).length > 1 // 多于一个斜杠
  );

  /* 界面可能把同一串同时塞进 repo 和 url，这里纠正一次 */
  if (repoRaw && looksLikeUrlOrPath(repoRaw)) {
    urlRaw = repoRaw;
    repoRaw = '';
  }

  /* 从完整的 GitHub 地址里抽 owner/repo */
  const ghMatch = urlRaw.match(/github\.com\/([^\/\s]+)\/([^\/\s#?]+)/i);
  if (!repoRaw && ghMatch) {
    repoRaw = ghMatch[1] + '/' + ghMatch[2].replace(/\.git$/, '');
    urlRaw = '';
  }

  /* 形如 owner/repo 且不像路径 → GitHub */
  if (!repoRaw && /^[\w.-]+\/[\w.-]+$/.test(urlRaw) && !looksLikeUrlOrPath(urlRaw)) {
    repoRaw = urlRaw;
    urlRaw = '';
  }

  /* 二元互斥：确定是 GitHub 仓库就不要再留 url（反之亦然） */
  if (repoRaw) urlRaw = '';
  if (urlRaw) repoRaw = '';

  next.repo = repoRaw;
  next.url = urlRaw;

  next.type = next.repo ? 'github' : (next.url ? 'manifest' : '');
  if (!UPDATE_MODES.some((m) => m.value === next.mode)) next.mode = 'auto';

  const ok = writeJsonFile(sourceFile(userDataDir), {
    type: next.type, repo: next.repo, url: next.url, mode: next.mode, updatedAt: next.updatedAt,
  });
  return { ok, ...next };
}

/* -------------------------------------------------------------- 版本比较 */

function parseVersion(text) {
  const m = String(text || '').trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0), Number(m[4] || 0)];
}

/**
 * 比较两个版本。返回 1 / 0 / -1。
 *
 * ★ 第 191 轮（用户实测）：Release tag 写成 `v1.05`（少一个点），
 *   按点分段得到 [1, 5]，而当前版本 1.0.5 是 [1, 0, 5]，
 *   5 > 0 → 判定「有新版本」，于是明明最新版还提示下载。
 *
 *   这类手写 tag 的歧义没法用纯语义解决，加一条兜底：
 *   把「所有数字连起来」再比一次，两边相同就认为同版本。
 *   1.05 → "105"，1.0.5 → "105" → 相等，不再误报。
 */
function sameByDigits(a, b) {
  const da = String(a || '').replace(/[^0-9]/g, '');
  const db = String(b || '').replace(/[^0-9]/g, '');
  return !!da && da === db;
}

function compareVersion(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  if (sameByDigits(a, b)) return 0;
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/* ------------------------------------------------------------ 待重启标记 */

function getPending(userDataDir, currentVersion) {
  const j = readJsonFile(pendingFile(userDataDir));
  if (!j || !j.packagePath) return null;
  /* ★ 第 191 轮：待安装标记会一直挂着（用户实测已经是 1.0.5 了还显示「待安装 v1.0.3」）。
     当前版本已经 >= 待安装版本 → 说明那次更新早就生效了，标记该清掉。 */
  if (currentVersion && j.version && compareVersion(currentVersion, j.version) >= 0) {
    try { fs.rmSync(pendingFile(userDataDir), { force: true }); } catch { /* 忽略 */ }
    return null;
  }
  return {
    packagePath: String(j.packagePath),
    version: String(j.version || ''),
    assetKind: String(j.assetKind || ''),
    createdAt: String(j.createdAt || ''),
  };
}

function setPending(userDataDir, data) {
  return writeJsonFile(pendingFile(userDataDir), {
    packagePath: String(data.packagePath || ''),
    version: String(data.version || ''),
    assetKind: String(data.assetKind || ''),
    createdAt: new Date().toISOString(),
  });
}

function clearPending(userDataDir) {
  try { fs.rmSync(pendingFile(userDataDir), { force: true }); return true; } catch { return false; }
}

/* ------------------------------------------------------------ 读更新来源 */

function resolvePackageUrl(rawUrl, manifestLocation) {
  const u = String(rawUrl || '').trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  const base = String(manifestLocation || '');
  if (/^https?:\/\//i.test(base)) {
    try { return new URL(u, base).toString(); } catch { return u; }
  }
  return path.resolve(path.dirname(base || process.cwd()), u);
}

/** GitHub Releases：拉最新正式版 */
async function fetchGithubRelease(repo) {
  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  try {
    const r = await http.fetchJsonResilient(url, { retries: 1 });
    return { ok: true, release: r.json || {}, from: url };
  } catch (error) {
    const msg = String(error?.message || error);
    if (/404/.test(msg)) {
      /* 404 有两种可能，要分清，不然用户以为是仓库写错了：
           ① 仓库真的不存在（打 /repos/owner/repo 也是 404）
           ② 仓库存在，但一个 Release 都没发过（/releases/latest 对空仓库返回 404） */
      let repoExists = false;
      try {
        const probe = await http.fetchJsonResilient(`https://api.github.com/repos/${repo}`, { retries: 1 });
        repoExists = Boolean(probe && probe.json);
      } catch { repoExists = false; }

      if (repoExists) {
        return { ok: false, reason: `仓库 ${repo} 还没有发布任何 Release（去 GitHub 上传安装包即可）` };
      }
      return { ok: false, reason: `仓库不存在：${repo}（检查用户名和仓库名）` };
    }
    if (/403|429/.test(msg)) return { ok: false, reason: 'GitHub API 触发限流（未登录每小时 60 次），请稍后再试' };
    return { ok: false, reason: `GitHub 访问失败：${msg.split(String.fromCharCode(10))[0].slice(0, 120)}` };
  }
}

/** 从发布资产里挑一个能用的包 */
function pickAsset(assets, packaged) {
  const list = (assets || []).filter((a) => a && a.name);
  if (!list.length) return null;
  const find = (re) => list.find((a) => re.test(a.name));

  /* 打包态优先安装器（Setup.exe）—— 只有它能替换 asar */
  if (packaged) {
    const setup = find(/setup.*\.exe$/i) || find(/installer.*\.exe$/i) || find(/\.exe$/i);
    if (setup) return { asset: setup, kind: 'installer' };
  }
  /* 绿色版 / 开发态用 zip */
  const zip = find(/\.zip$/i);
  if (zip) return { asset: zip, kind: 'zip' };
  if (packaged) {
    const exe = find(/\.exe$/i);
    if (exe) return { asset: exe, kind: 'installer' };
  }
  return { asset: list[0], kind: 'file' };
}

/** 自建清单 */
async function loadManifest({ launcherDir, source }) {
  const raw = String(source.url || '').trim();
  if (!raw) return { ok: false, reason: '清单地址为空' };

  const readLocal = (p) => {
    const j = readJsonFile(p);
    return j ? { ok: true, manifest: j, from: p } : { ok: false, reason: `清单不是合法 JSON：${p}` };
  };

  if (/^https?:/i.test(raw)) {
    try {
      const r = await http.fetchJsonResilient(raw, { retries: 1 });
      return { ok: true, manifest: r.json || {}, from: r.url || raw };
    } catch (error) {
      return { ok: false, reason: `清单获取失败：${String(error?.message || error).split(String.fromCharCode(10))[0].slice(0, 120)}` };
    }
  }
  if (fs.existsSync(raw)) return readLocal(raw);

  const local = path.join(launcherDir, 'update.json');
  if (fs.existsSync(local)) return readLocal(local);

  return { ok: false, reason: `清单文件不存在：${raw}` };
}

/* ---------------------------------------------------------------- 检测更新 */

async function check(p = {}) {
  const launcherDir = p.launcherDir || process.cwd();
  const userDataDir = p.userDataDir || launcherDir;
  const current = String(p.currentVersion || '').trim();
  const packaged = p.packaged === true;

  const source = getSource(userDataDir);
  const base = {
    ok: true,
    configured: Boolean(source.type),
    sourceType: source.type,
    sourceRepo: source.repo,
    sourceUrl: source.url,
    mode: source.mode,
    packaged,
    currentVersion: current,
    hasUpdate: false,
    reason: '',
  };

  if (source.mode === 'off') {
    return { ...base, reason: '更新检查已关闭（设置里可重新开启）' };
  }
  if (!source.type) {
    return { ...base, reason: '未配置更新源（填 GitHub 的 owner/repo，或清单地址）' };
  }

  let latest = '';
  let notes = '';
  let pubDate = '';
  let asset = null;
  let assetKind = '';
  let sha256 = '';
  let size = 0;
  let from = '';
  let noAssetNote = '';

  if (source.type === 'github') {
    const r = await fetchGithubRelease(source.repo);
    if (!r.ok) return { ...base, ok: false, reason: r.reason };
    const rel = r.release || {};
    latest = String(rel.tag_name || rel.name || '').trim();
    notes = String(rel.body || '');
    pubDate = String(rel.published_at || '');
    /* ★ 第 190 轮（用户实测「检测更新是摆设」）：
       旧代码在「Release 没有可下载资产」时**直接 return**，
       根本没走到下面的版本比较，于是永远显示「已是最新」。
       现在先判版本，再判资产；没有资产也要如实告诉用户「有新版本但没传文件」。 */
    const picked = pickAsset(rel.assets, packaged);
    noAssetNote = picked ? '' : '新版本已发布，但这个 Release 还没有上传可下载的文件（去 GitHub 补传安装包即可）';
    if (picked) {
      asset = picked.asset;
      assetKind = picked.kind;
    }
    if (asset) {
      const dg = String(asset.digest || '');
      sha256 = /^sha256:/i.test(dg) ? dg.slice(7) : '';
      size = Number(asset.size || 0);
    }
    from = r.from;
  } else {
    const r = await loadManifest({ launcherDir, source });
    if (!r.ok) return { ...base, ok: false, reason: r.reason };
    const mf = r.manifest || {};
    latest = String(mf.version || '').trim();
    notes = String(mf.notes || '');
    pubDate = String(mf.pubDate || '');
    const pkgUrl = resolvePackageUrl(mf.url, r.from);
    if (!pkgUrl) return { ...base, ok: false, latestVersion: latest, reason: '清单缺少 url 字段' };
    asset = { name: path.basename(pkgUrl), browser_download_url: pkgUrl, size: Number(mf.size || 0) };
    assetKind = /\.exe$/i.test(pkgUrl) ? 'installer' : (/\.zip$/i.test(pkgUrl) ? 'zip' : 'file');
    sha256 = String(mf.sha256 || mf.sha512 || '').trim();
    size = Number(mf.size || 0);
    from = r.from;
  }

  if (!latest) return { ...base, ok: false, reason: '无法从更新源解析出版本号' };
  if (!parseVersion(latest)) {
    return { ...base, ok: false, latestVersion: latest,
      reason: `Release 的 tag「${latest}」不是版本号（形如 v1.0.5），无法比较大小` };
  }

  const hasUpdate = compareVersion(latest, current) > 0;
  /* 显示用版本号：去掉 tag 里可能自带的 v，避免拼出「vv0.27.0」 */
  const latestLabel = String(latest).replace(/^v/i, '');
  /* ★ 安全更新判定（第 134 轮修正）
     ----------------------------------------------------------------
     旧实现用 /security/ 匹配整段说明，结果被贡献者用户名
     「@JMak-Security」误判成安全更新（真实踩到）。
     现在：
       ① 先去掉 @提及，避免用户名片断命中
       ② 只认强信号：安全更新 / 安全漏洞 / security fix|update|advisory / CVE 编号
       ③ 裸词 "security" 不算（changelog 里太常见） */
  const plainNotes = String(notes || '').replace(/@[\w.-]+/g, ' ');
  const SECURITY_RE = /安全更新|安全漏洞|安全修复|security (?:fix|update|advisory|patch)|CVE-\d{4}-\d+|vulnerabilit(?:y|ies)/i;
  const isSecurity = SECURITY_RE.test(plainNotes);

  let reason = '';
  if (!hasUpdate) {
    reason = `已是最新版本（v${current}）`;
  } else if (noAssetNote) {
    /* 有新版本但没传文件：明确说清楚，而不是假装「已是最新」 */
    reason = `发现新版本 v${latestLabel}（当前 v${current}）：${noAssetNote}`;
  } else if (source.mode === 'notify') {
    reason = `发现新版本 v${latestLabel}（当前 v${current}），点「下载更新」获取`;
  } else {
    reason = `发现新版本 v${latestLabel}（当前 v${current}）`;
  }

  return {
    ...base,
    hasUpdate,
    latestVersion: latestLabel,
    notes: notes.slice(0, 4000),
    pubDate,
    isSecurity,
    packageUrl: asset ? String(asset.browser_download_url || '') : '',
    packageName: asset ? String(asset.name || '') : '',
    assetKind,
    sha256,
    size,
    manifestFrom: from,
    reason,
  };
}

/* ---------------------------------------------------------------- 下载更新 */

async function download(p = {}) {
  const launcherDir = p.launcherDir || process.cwd();
  const userDataDir = p.userDataDir || launcherDir;
  const notify = (x) => { try { p.onProgress?.(x); } catch { /* 忽略 */ } };

  const info = await check({ ...p, launcherDir, userDataDir });
  if (!info.hasUpdate) return { ...info, skipped: true, downloaded: false };

  const dir = updatesDir(userDataDir);
  ensureDir(dir);
  const safeVer = String(info.latestVersion || '').replace(/[^\w.\-]/g, '_');
  const extMatch = /\.(exe|zip)$/i.exec(info.packageName || '');
  const ext = extMatch ? extMatch[0].toLowerCase() : '.bin';
  const target = path.join(dir, `wmc-${safeVer}${ext}`);

  /* 已有且校验通过 → 直接复用，不重复下载 */
  if (fs.existsSync(target) && (info.sha256 || info.size)) {
    const v = http.verifyFile(target, { sha256: info.sha256 || '', size: info.size || 0 });
    if (v.ok) {
      notify({
        stage: 'done', progress: 1, message: '更新包已存在，校验通过',
        /* 这些字段给渲染层用：下载完成后直接弹「更新日志」窗口，不用再问一次服务端 */
        packagePath: target,
        version: String(info.latestVersion || ''),
        assetKind: String(info.assetKind || ''),
        notes: String(info.notes || ''),
        currentVersion: String(info.currentVersion || ''),
        packaged: p.packaged === true,
        /* [第 149 轮] 带上下载时用的策略：auto 只弹日志、notify 才问要不要装 */
        mode: String(getSource(userDataDir).mode || 'auto'),
      });
      return { ...info, ok: true, skipped: true, downloaded: false, path: target, verified: true };
    }
    try { fs.rmSync(target, { force: true }); } catch { /* 忽略 */ }
  }

  const isRemote = /^https?:\/\//i.test(info.packageUrl);
  if (!isRemote) {
    try {
      if (!fs.existsSync(info.packageUrl)) return { ...info, ok: false, downloaded: false, reason: `更新包不存在：${info.packageUrl}` };
      fs.copyFileSync(info.packageUrl, target);
    } catch (error) {
      return { ...info, ok: false, downloaded: false, reason: `复制本地包失败：${String(error?.message || error).slice(0, 120)}` };
    }
  } else {
    notify({ stage: 'download', progress: 0, message: `开始下载 v${info.latestVersion}…` });

    /* [第 146 轮] 优先走分块并发下载器。
       原因：GitHub Release 资产单连接实测只有 60 KB/s（116MB 要 33 分钟），
       但服务器支持 Range —— 拆成 16 段并发能到 900+ KB/s（约 2 分钟）。
       做法参照 PCL2 的 NetFile（多线程 Range 下载），详见 wmc-fast-download.js 顶部。 */
    const mb = (v) => (v / 1048576).toFixed(1);
    const speedText = (bps) => {
      if (!bps || bps <= 0) return '';
      return bps >= 1048576 ? `${(bps / 1048576).toFixed(1)} MB/s` : `${Math.round(bps / 1024)} KB/s`;
    };

    let fast = null;
    try {
      fast = await fastDl.download(info.packageUrl, target, {
        /* 按文件大小自适应并发（大文件最多 64 线程，参考 PCL2 的默认值） */
        threads: Number(p.threads) || fastDl.threadsForSize(info.size || 0),
        retries: 3,
        expectedSize: info.size || 0,
        timeoutMs: 20 * 60 * 1000,
        onProgress: (x) => {
          const total = Number(x.totalBytes || 0);
          const got = Number(x.receivedBytes || 0);
          const progress = Number(x.progress) || 0;
          const speed = speedText(x.speedBytesPerSec);
          const parts = [];
          parts.push(total > 0 ? `已下载 ${mb(got)} / ${mb(total)} MB` : `已下载 ${mb(got)} MB`);
          if (speed) parts.push(speed);
          if (x.threads > 1) parts.push(`${x.threads} 线程`);
          notify({
            stage: 'download', progress, receivedBytes: got, totalBytes: total,
            threads: x.threads || 1, speedBytesPerSec: x.speedBytesPerSec || 0,
            message: parts.join(' · '),
          });
        },
      });
    } catch (error) {
      fast = { ok: false, reason: String(error?.message || error).slice(0, 140) };
    }

    /* 分块失败（服务器不支持 Range、代理拦了、或者网络抖动）→ 退回原来的单连接下载 */
    if (!fast?.ok) {
      notify({
        stage: 'download', progress: 0,
        message: (fast?.reason ? `分块下载不可用（${fast.reason}），改用单连接…` : '改用单连接下载…'),
      });
      try {
        await http.downloadResilient(info.packageUrl, target, {
          sha256: info.sha256 || '',
          expectedSize: info.size || 0,
          preferMirror: false,
          timeoutMs: 20 * 60 * 1000,
          onProgress: (x) => {
            const total = Number(x.totalBytes || 0);
            const got = Number(x.receivedBytes || 0);
            const fb = total > 0 ? Math.min(0.99, got / total) : 0;
            const progress = Number(x.progress) > 0 ? Number(x.progress) : fb;
            notify({
              stage: 'download', progress, receivedBytes: got, totalBytes: total,
              threads: 1,
              message: total > 0 ? `已下载 ${mb(got)} / ${mb(total)} MB` : `已下载 ${mb(got)} MB`,
            });
          },
        });
      } catch (error) {
        try { fs.rmSync(target, { force: true }); } catch { /* 忽略 */ }
        return { ...info, ok: false, downloaded: false, reason: `下载失败：${String(error?.message || error).split(String.fromCharCode(10))[0].slice(0, 160)}` };
      }
    }
  }

  const verified = http.verifyFile(target, { sha256: info.sha256 || '', size: info.size || 0 });
  if (!verified.ok) {
    try { fs.rmSync(target, { force: true }); } catch { /* 忽略 */ }
    return { ...info, ok: false, downloaded: false, reason: `更新包校验失败：${verified.reason}` };
  }

  notify({
    stage: 'done', progress: 1, message: `v${info.latestVersion} 下载完成`,
    /* 同上：带上弹窗需要的一切，渲染层不用二次请求 */
    packagePath: target,
    version: String(info.latestVersion || ''),
    assetKind: String(info.assetKind || ''),
    notes: String(info.notes || ''),
    currentVersion: String(info.currentVersion || ''),
    packaged: p.packaged === true,
    mode: String(getSource(userDataDir).mode || 'auto'),
  });
  return { ...info, ok: true, skipped: false, downloaded: true, path: target, verified: true };
}

/* ---------------------------------------------------------------- 应用更新 */

function listFilesRecursive(root, prefix = '', out = []) {
  let entries;
  try { entries = fs.readdirSync(path.join(root, prefix), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) listFilesRecursive(root, rel, out);
    else out.push(rel);
  }
  return out;
}

/** 启动安装器 —— 等价于 PCL2 的辅助进程替换 */
function launchInstaller(exePath) {
  try {
    const child = spawn(exePath, [], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true, pid: child.pid || 0 };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error).slice(0, 160) };
  }
}

/** 找 zip 里的真实根目录（有些包套一层 wmc-1.0.1/） */
function detectRootPrefix(names) {
  const tops = new Set();
  for (const n of names) {
    const seg = String(n).split('/')[0];
    if (seg && seg !== n) tops.add(seg);
  }
  for (const d of tops) {
    if (names.includes(`${d}/main.js`) && names.includes(`${d}/app.html`)) return `${d}/`;
  }
  return '';
}

async function apply(p = {}) {
  const launcherDir = p.launcherDir || process.cwd();
  const userDataDir = p.userDataDir || launcherDir;
  const packaged = p.packaged === true;
  const notify = (x) => { try { p.onProgress?.(x); } catch { /* 忽略 */ } };

  const pkg = String(p.packagePath || '').trim();
  if (!pkg || !fs.existsSync(pkg)) return { ok: false, reason: '更新包不存在，请先下载' };

  const kind = String(p.assetKind || '') || (/\.exe$/i.test(pkg) ? 'installer' : 'zip');

  /* ---- 安装器：交给外部进程，本进程退出 ---- */
  if (kind === 'installer') {
    notify({ stage: 'apply', progress: 0.9, message: '正在启动安装程序…' });
    const r = launchInstaller(pkg);
    if (!r.ok) return { ok: false, reason: `启动安装程序失败：${r.reason}` };
    clearPending(userDataDir);
    return { ok: true, action: 'installer-launched', quitRequired: true, copied: 0, skipped: 0, version: String(p.version || '') };
  }

  /* ---- 打包态的 zip：不能直接覆盖 asar ---- */
  if (packaged) {
    return {
      ok: false,
      reason: '打包版的代码在 app.asar 里，运行时不能覆盖。请在 Release 里同时提供 Setup.exe（文件名含 setup），启动器会优先选它。',
    };
  }

  /* ---- 开发态：解压覆盖源码 ---- */
  const { ZipReader } = require('./wmc-zip.js');
  const staging = path.join(updatesDir(userDataDir), `staging-${Date.now()}`);
  try {
    notify({ stage: 'extract', progress: 0.05, message: '解压更新包…' });
    ensureDir(staging);
    const zip = ZipReader.open(pkg);
    const names = zip.names ? zip.names() : [];
    const prefix = detectRootPrefix(names);

    zip.extractTo(staging, {
      onProgress: (x) => notify({ stage: 'extract', progress: 0.05 + (x.progress || 0) * 0.35, message: '解压更新包…' }),
    });

    const root = prefix ? path.join(staging, prefix) : staging;
    const missing = REQUIRED_FILES.filter((f) => !fs.existsSync(path.join(root, f)));
    if (missing.length) return { ok: false, reason: `更新包结构不对（缺少 ${missing.join('、')}），已放弃覆盖` };

    notify({ stage: 'apply', progress: 0.45, message: '覆盖文件…' });
    const files = listFilesRecursive(root);
    let copied = 0;
    let skipped = 0;
    const failures = [];

    for (let i = 0; i < files.length; i += 1) {
      const rel = files[i];
      const first = rel.split('/')[0];
      if (PROTECTED_DIRS.has(first) || PROTECTED_FILES.has(rel)) { skipped += 1; continue; }
      try {
        ensureDir(path.dirname(path.join(launcherDir, rel)));
        fs.copyFileSync(path.join(root, rel), path.join(launcherDir, rel));
        copied += 1;
      } catch (error) {
        failures.push(`${rel}: ${String(error?.message || error).slice(0, 60)}`);
      }
      if (i % 25 === 0) {
        notify({ stage: 'apply', progress: 0.45 + (i / files.length) * 0.5, message: `覆盖文件 ${i + 1}/${files.length}` });
      }
    }

    notify({ stage: 'done', progress: 1, message: `更新完成：${copied} 个文件` });
    return {
      ok: failures.length === 0,
      action: 'files-copied', copied, skipped, failures,
      version: String(p.version || ''), quitRequired: true,
      reason: failures.length ? `${failures.length} 个文件覆盖失败（可能被占用）` : '',
    };
  } catch (error) {
    return { ok: false, reason: `应用更新失败：${String(error?.message || error).slice(0, 160)}` };
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}

/* -------------------------------------------------- 退出时应用（待重启） */

/**
 * 同步版本：给 app.on('will-quit') 用 —— 那里不能 await。
 * 只做两件事：启动安装器 / 同步复制文件。
 */
function applyPendingSync({ userDataDir, launcherDir } = {}) {
  const pending = getPending(userDataDir);
  if (!pending) return { ok: true, applied: false };
  if (!fs.existsSync(pending.packagePath)) {
    clearPending(userDataDir);
    return { ok: false, applied: false, reason: '待安装的更新包已被删除' };
  }

  if (pending.assetKind === 'installer' || /\.exe$/i.test(pending.packagePath)) {
    const r = launchInstaller(pending.packagePath);
    if (r.ok) clearPending(userDataDir);
    return { ok: r.ok, applied: r.ok, action: 'installer-launched', reason: r.reason || '' };
  }

  try {
    const { ZipReader } = require('./wmc-zip.js');
    const staging = path.join(updatesDir(userDataDir), `staging-quit-${Date.now()}`);
    ensureDir(staging);
    const zip = ZipReader.open(pending.packagePath);
    const names = zip.names ? zip.names() : [];
    const prefix = detectRootPrefix(names);
    zip.extractTo(staging, {});
    const root = prefix ? path.join(staging, prefix) : staging;

    const missing = REQUIRED_FILES.filter((f) => !fs.existsSync(path.join(root, f)));
    if (missing.length) {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* 忽略 */ }
      return { ok: false, applied: false, reason: '更新包结构不对' };
    }

    let copied = 0;
    for (const rel of listFilesRecursive(root)) {
      const first = rel.split('/')[0];
      if (PROTECTED_DIRS.has(first) || PROTECTED_FILES.has(rel)) continue;
      try {
        ensureDir(path.dirname(path.join(launcherDir, rel)));
        fs.copyFileSync(path.join(root, rel), path.join(launcherDir, rel));
        copied += 1;
      } catch { /* 单个失败忽略 */ }
    }
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* 忽略 */ }
    clearPending(userDataDir);
    return { ok: true, applied: true, action: 'files-copied', copied };
  } catch (error) {
    return { ok: false, applied: false, reason: String(error?.message || error).slice(0, 120) };
  }
}

module.exports = {
  UPDATE_MODES,
  DEFAULT_REPO,
  getSource, setSource,
  check, download, apply,
  getPending, setPending, clearPending, applyPendingSync,
  compareVersion, parseVersion, pickAsset,
  PROTECTED_DIRS, PROTECTED_FILES, REQUIRED_FILES,
};
