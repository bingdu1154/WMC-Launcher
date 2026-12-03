/**
 * WMC · 陶瓦联机（Terracotta）核心下载服务
 * ===========================================================================
 * ★ 第 138 轮：用户要求「一个选择我已经有，一个启动器远程下载自动配置」
 *
 * ── 许可合规（AGPL 例外条款第 2 条）─────────────────────────────────────────
 * 下载的是**官方发布的、未经修改的二进制**，通过 HTTP API 调用。
 * 不打包进安装包、不链接其代码、界面上显著标注版权 —— 满足例外条款。
 * 详见 main/wmc-terracotta-service.js 顶部。
 *
 * ── 官方发布资产（读 .github/workflows/build.yaml 确认）─────────────────────
 *   单文件:  terracotta-<ver>-windows-x86_64.exe      （不带 vcvrt，可能缺依赖）
 *   打包版:  terracotta-<ver>-windows-x86_64-pkg.tar.gz ← 实际 release 里只有这个
 *           内含 terracotta-<ver>-windows-x86_64.exe + VCRUNTIME140.DLL
 *   所以必须下 -pkg.tar.gz 并解包，只下一个 exe 会在没装 VC++ 运行库的机器上崩。
 *
 * ── 安装位置 ────────────────────────────────────────────────────────────────
 *   <userData>/terracotta/terracotta.exe  + VCRUNTIME140.DLL
 *   放在 userData（不是安装目录），避免 C:\Program Files 没写权限。
 * ===========================================================================
 */
const fs = require('node:fs');
const path = require('node:path');

const { downloadResilient } = require('./wmc-http');
const { extractTarGz, listTarEntries } = require('./wmc-tar');

const REPO = 'burningtnt/Terracotta';

/* 发布源：GitHub 在前（有元数据），Gitee 兜底（国内快） */
const RELEASE_SOURCES = [
  {
    id: 'github',
    label: 'GitHub',
    api: `https://api.github.com/repos/${REPO}/releases/latest`,
    /* GitHub 的 asset 带 browser_download_url 与 size */
    parse: (j) => (j.assets || []).map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      size: Number(a.size) || 0,
    })),
  },
  {
    id: 'gitee',
    label: 'Gitee 镜像',
    api: `https://gitee.com/api/v5/repos/${REPO}/releases/latest`,
    /* Gitee 的 asset 只有 name + browser_download_url，size 拿不到 */
    parse: (j) => (j.assets || []).map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      size: Number(a.size) || 0,
    })),
  },
];

const FETCH_HEADERS = { 'User-Agent': 'WMC-Launcher', Accept: 'application/vnd.github+json' };

/** 挑出 windows x86_64 的发布资产；优先 -pkg.tar.gz（带 vcruntime） */
function pickWindowsAsset(assets) {
  if (!Array.isArray(assets) || !assets.length) return null;
  const isWinX64 = (n) => /windows[-_]x86_64/i.test(n);
  /* ① 打包版（含 VCRUNTIME140.DLL，最稳） */
  const pkg = assets.find((a) => isWinX64(a.name) && /\.tar\.gz$/i.test(a.name));
  if (pkg) return { ...pkg, kind: 'pkg' };
  /* ② 裸 exe */
  const exe = assets.find((a) => isWinX64(a.name) && /\.exe$/i.test(a.name));
  if (exe) return { ...exe, kind: 'exe' };
  return null;
}

/** 从 tag 里去掉 v 前缀 */
function versionOf(tag) {
  return String(tag || '').replace(/^v/i, '');
}

/**
 * 查询最新版本信息（只查一个源，失败换下一个）
 * @returns {Promise<{ok:boolean, version:string, tag:string, asset:object|null, allAssets:Array, source:string, reason:string}>}
 */
async function fetchLatest(sources = RELEASE_SOURCES) {
  const errors = [];
  for (const src of sources) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20000);
      let res;
      try {
        res = await fetch(src.api, { headers: FETCH_HEADERS, signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) { errors.push(`${src.label}: HTTP ${res.status}`); continue; }

      const json = await res.json();
      if (json.draft) { errors.push(`${src.label}: 最新的是草稿`); continue; }

      const assets = src.parse(json);
      const asset = pickWindowsAsset(assets);
      if (!asset) { errors.push(`${src.label}: 没有 windows-x86_64 资产`); continue; }

      return {
        ok: true,
        version: versionOf(json.tag_name),
        tag: String(json.tag_name || ''),
        asset,
        allAssets: assets,
        source: src.id,
        reason: '',
      };
    } catch (error) {
      errors.push(`${src.label}: ${String(error?.message || error).slice(0, 80)}`);
    }
  }
  return {
    ok: false, version: '', tag: '', asset: null, allAssets: [], source: '',
    reason: `查不到陶瓦联机的最新版本（${errors.join('；')}）`,
  };
}

/** 安装目录 */
function installDir(userDataDir) {
  return path.join(userDataDir || process.cwd(), 'terracotta');
}

/** 已经装好的可执行文件路径（有就返回） */
function installedExe(userDataDir) {
  const dir = installDir(userDataDir);
  const direct = path.join(dir, 'terracotta.exe');
  if (fs.existsSync(direct)) return direct;
  /* 兼容用户手动丢进来的官方长文件名 */
  try {
    const hit = fs.readdirSync(dir).find((n) => /^terracotta.*\.exe$/i.test(n));
    if (hit) return path.join(dir, hit);
  } catch { /* 忽略 */ }
  return '';
}

/**
 * 下载并安装核心
 * @param {object} opts
 * @param {string} opts.userDataDir
 * @param {function} [opts.onProgress] ({stage, message, progress})
 * @param {object} [opts.asset] 复用手动查好的资产，省一次请求
 * @returns {Promise<{ok:boolean, path:string, version:string, size:number, reason:string, source:string}>}
 */
async function downloadCore(opts = {}) {
  const notify = (x) => { try { opts.onProgress?.(x); } catch { /* 忽略 */ } };
  const dir = installDir(opts.userDataDir);

  notify({ stage: 'resolve', message: '正在查询陶瓦联机的最新版本…', progress: 0 });

  let asset = opts.asset;
  let version = opts.version || '';
  let source = '';
  if (!asset) {
    const latest = await fetchLatest();
    if (!latest.ok) return { ok: false, path: '', version: '', size: 0, reason: latest.reason, source: '' };
    asset = latest.asset;
    version = latest.version;
    source = latest.source;
  }

  fs.mkdirSync(dir, { recursive: true });

  /* ★ 清掉上一次被强行中断留下的垃圾（启动器崩溃 / 用户强杀都会留下）
     download.tmp 可能有 8MB，.stage 是解压临时目录，不清理会越攒越多 */
  for (const junk of ['download.tmp', '.stage']) {
    try { fs.rmSync(path.join(dir, junk), { recursive: true, force: true }); } catch { /* 忽略 */ }
  }

  const tmpFile = path.join(dir, 'download.tmp');
  const isPkg = asset.kind === 'pkg' || /\.tar\.gz$/i.test(asset.name);

  notify({ stage: 'download', message: `正在下载陶瓦联机 ${version || ''}（${(asset.size / 1048576).toFixed(1)} MB）…`, progress: 0 });

  try {
    await downloadResilient(asset.url, tmpFile, {
      retries: 3,
      onProgress: (x) => {
        const pct = Number(x?.progress || 0);
        notify({
          stage: 'download',
          message: `正在下载陶瓦联机 ${version || ''}… ${(pct * 100).toFixed(0)}%`,
          progress: pct,
        });
      },
    });
  } catch (error) {
    try { fs.rmSync(tmpFile, { force: true }); } catch { /* 忽略 */ }
    return {
      ok: false, path: '', version, size: 0, source,
      reason: `下载失败：${String(error?.message || error).slice(0, 120)}`,
    };
  }

  const size = (() => { try { return fs.statSync(tmpFile).size; } catch { return 0; } })();
  if (size < 1024 * 100) {
    try { fs.rmSync(tmpFile, { force: true }); } catch { /* 忽略 */ }
    return { ok: false, path: '', version, size, source, reason: '下载到的文件太小，可能下载失败或被拦截' };
  }

  notify({ stage: 'extract', message: '正在解压…', progress: 0.95 });

  let exePath = '';
  try {
    if (isPkg) {
      const buf = fs.readFileSync(tmpFile);
      const names = listTarEntries(buf);
      const exeEntry = names.find((e) => /\.exe$/i.test(e.name));
      if (!exeEntry) throw new Error('压缩包里没有 .exe');

      /* 先解到临时子目录，再统一改名，避免半途失败留下半个安装 */
      const stage = path.join(dir, '.stage');
      fs.rmSync(stage, { recursive: true, force: true });
      fs.mkdirSync(stage, { recursive: true });
      extractTarGz(buf, stage);

      /* 主程序统一叫 terracotta.exe；其余文件（如 VCRUNTIME140.DLL）原样搬过去 */
      for (const name of fs.readdirSync(stage)) {
        const from = path.join(stage, name);
        const to = /\.exe$/i.test(name) ? path.join(dir, 'terracotta.exe') : path.join(dir, name);
        fs.copyFileSync(from, to);
      }
      fs.rmSync(stage, { recursive: true, force: true });
      exePath = path.join(dir, 'terracotta.exe');
    } else {
      exePath = path.join(dir, 'terracotta.exe');
      fs.copyFileSync(tmpFile, exePath);
    }
  } catch (error) {
    try { fs.rmSync(tmpFile, { force: true }); } catch { /* 忽略 */ }
    return {
      ok: false, path: '', version, size, source,
      reason: `解压失败：${String(error?.message || error).slice(0, 120)}`,
    };
  } finally {
    try { fs.rmSync(tmpFile, { force: true }); } catch { /* 忽略 */ }
  }

  if (!fs.existsSync(exePath)) {
    return { ok: false, path: '', version, size, source, reason: '解压后没找到 terracotta.exe' };
  }

  /* 记录安装信息，方便界面显示「已安装 v0.4.2」 */
  try {
    fs.writeFileSync(path.join(dir, 'install.json'), JSON.stringify({
      version,
      source: source || 'manual',
      asset: asset.name,
      installedAt: new Date().toISOString(),
    }, null, 2), 'utf8');
  } catch { /* 忽略 */ }

  notify({ stage: 'done', message: `陶瓦联机 ${version || ''} 已就绪`, progress: 1 });

  return { ok: true, path: exePath, version, size, reason: '', source };
}

/** 读安装信息 */
function readInstallInfo(userDataDir) {
  try {
    const f = path.join(installDir(userDataDir), 'install.json');
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch { return null; }
}

/** 删掉已安装的核心（换版本 / 排错用） */
function removeCore(userDataDir) {
  const dir = installDir(userDataDir);
  try { fs.rmSync(dir, { recursive: true, force: true }); return { ok: true }; }
  catch (error) { return { ok: false, reason: String(error?.message || error) }; }
}

module.exports = {
  RELEASE_SOURCES,
  REPO,
  pickWindowsAsset,
  versionOf,
  fetchLatest,
  installDir,
  installedExe,
  downloadCore,
  readInstallInfo,
  removeCore,
};
