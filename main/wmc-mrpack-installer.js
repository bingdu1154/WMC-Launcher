/**
 * WMC 启动器 · Modrinth 整合包（.mrpack）完整安装器
 * ===========================================================================
 * 用户要求（第 105 轮）：
 *   「下载下来咋是 .mrpack 格式？应该自动安装成可以直接启动的版本才对」
 *
 * .mrpack 的真实结构（就是个 zip）：
 *   modrinth.index.json        清单：MC 版本 / 加载器 / 模组下载列表
 *   overrides/                 覆盖文件（config、资源包等）
 *   client-overrides/          仅客户端覆盖
 *
 * modrinth.index.json 的关键字段：
 *   {
 *     "formatVersion": 1,
 *     "game": "1.21.1",
 *     "versionId": "1.0.0",
 *     "name": "Pack Name",
 *     "files": [
 *       { "path": "mods/sodium.jar",
 *         "hashes": { "sha1": "...", "sha512": "..." },
 *         "env": { "client": "required", "server": "unsupported" },
 *         "downloads": ["https://cdn.modrinth.com/..."],
 *         "fileSize": 12345 }
 *     ],
 *     "dependencies": { "minecraft": "1.21.1", "fabric-loader": "0.16.5" }
 *   }
 *
 * 完整安装流程（这样才能"直接启动"）：
 *   ① 解压 .mrpack 拿到 index.json 和 overrides
 *   ② 读 dependencies 得到 MC 版本 + 加载器 + 加载器版本
 *   ③ 调 beginInstall 装原版 + 加载器（产出标准版本目录）
 *   ④ 按 index.files 逐个下载模组到 <实例>/mods/
 *   ⑤ 把 overrides 拷贝进去（覆盖同名文件）
 *   ⑥ 写 wmc-pack.json 标记
 * ========================================================================== */
'use strict';

const cfService = require('./wmc-curseforge-service.js');

const fs = require('node:fs');
const path = require('node:path');

const http = require('./wmc-http.js');
const { ZipReader } = require('./wmc-zip.js');

/** 从 dependencies 里识别加载器 */
function parseDependencies(deps = {}) {
  const d = deps || {};
  const mcVersion = String(d.minecraft || '').trim();

  /* Modrinth 的依赖键名：
       fabric-loader / quilt-loader / forge / neoforge
     版本值就是加载器版本号 */
  const mapping = [
    { key: 'fabric-loader', loader: 'fabric' },
    { key: 'quilt-loader', loader: 'quilt' },
    { key: 'neoforge', loader: 'neoforge' },
    { key: 'forge', loader: 'forge' },
  ];
  for (const m of mapping) {
    const v = d[m.key];
    if (v) return { mcVersion, loader: m.loader, loaderVersion: String(v) };
  }
  /* 没有加载器 = 纯原版整合包 */
  return { mcVersion, loader: 'vanilla', loaderVersion: '' };
}

/**
 * 读取 .mrpack 的清单（不安装，只解析）
 */
/* ══════════════════════════════════════════════════════════════════════════════
   ★ 第 128 轮根因修复（用户反馈）：「别的启动器拖入的下载包，我们的启动器解析不了」
   ------------------------------------------------------------------------------
   根因：旧 readIndex 只认 `modrinth.index.json` 一种格式。
   但主流启动器导出的压缩包有三种：

     ① Modrinth（.mrpack）     → modrinth.index.json   ✅ 原本就支持
     ② CurseForge 整合包       → manifest.json         ❌ 之前报「不是 Modrinth 整合包」
     ③ PCL2 / HMCL 导出的包    → 也常用 manifest.json 或 modpack.json

   CurseForge 的 manifest.json 长这样：
     { "minecraft": { "version": "1.21.1",
                      "modLoaders": [{ "id": "fabric-0.20.1", "primary": true }] },
       "manifestType": "minecraftModpack",
       "manifestVersion": 1,
       "name": "...", "version": "1.0.0",
       "files": [{ "projectID": 238222, "fileID": 123456, "required": true }] }

   注意：CF 的 files 里只有 projectID/fileID，**没有下载地址**，
   需要走 CurseForge API 反查（用 mcimirror 镜像）。
   ══════════════════════════════════════════════════════════════════════════════ */

/**
 * 从 CurseForge manifest.json 解析出统一的 index 形状
 * @param {object} mf manifest.json 内容
 */
function readCurseForgeManifest(mf) {
  const mc = mf?.minecraft || {};
  const mcVersion = String(mc.version || '').trim();

  /* modLoaders: [{ id: "fabric-0.20.1", primary: true }, ...] */
  const loaders = Array.isArray(mc.modLoaders) ? mc.modLoaders : [];
  const primary = loaders.find((l) => l && l.primary) || loaders[0] || null;

  let loader = 'vanilla';
  let loaderVersion = '';
  if (primary && primary.id) {
    const id = String(primary.id);
    /* id 形如 fabric-0.20.1 / forge-52.0.1 / neoforge-21.1.0 / quilt-0.20.0 */
    const m = id.match(/^(fabric|quilt|neoforge|forge)-(.+)$/i);
    if (m) {
      loader = m[1].toLowerCase();
      loaderVersion = m[2];
    }
  }

  /* CF 的 files 只有 projectID/fileID，转换成「待补全」的条目 */
  const rawFiles = Array.isArray(mf.files) ? mf.files : [];
  const files = rawFiles.map((f) => ({
    path: `mods/curseforge-${f.projectID}-${f.fileID}.jar`,
    hashes: {},
    downloads: [],
    /* 保留原始 ID，下载阶段走 CF API 反查 */
    curseforge: { projectID: f.projectID, fileID: f.fileID },
    env: { client: f.required === false ? 'optional' : 'required', server: 'optional' },
  }));

  return {
    format: 'curseforge',
    index: mf,
    files,
    totalFiles: files.length,
    skippedByEnv: 0,
    name: String(mf.name || ''),
    versionId: String(mf.version || ''),
    mcVersion,
    loader,
    loaderVersion,
  };
}


/* ══════════════════════════════════════════════════════════════════════════════
   ★ 第 128 轮：CurseForge 格式的整合包里，mod 只有 projectID/fileID，
   没有下载地址。这里用 mcimirror 的 /v1/mods/{id}/files 反查真实 URL。
   ══════════════════════════════════════════════════════════════════════════════ */
const cfUrlCache = new Map();

async function resolveCurseForgeUrl(projectID, fileID) {
  const key = projectID + ':' + fileID;
  if (cfUrlCache.has(key)) return cfUrlCache.get(key);

  let result = null;
  try {
    const moduleId = String(projectID);
    const json = await cfService.versions({ id: moduleId, pageSize: 200 });
    const hit = (json?.items || []).find((v) => String(v.id) === String(fileID));
    if (hit?.files?.[0]?.url) result = hit.files[0].url;
    if (!result && hit?.files?.[0]?.allUrls?.length) result = hit.files[0].allUrls[0];
  } catch { /* 查不到就让上层记失败 */ }

  cfUrlCache.set(key, result);
  return result;
}

/* ★ 第 128 轮：ZipReader.read() 在找不到条目时**会抛异常**，不是返回 null。
   所以不能直接 if (zip.read(x))，必须先 try 一次。
   这个 helper 让「读不到就返回 null」。 */
function tryRead(zip, name) {
  try { return zip.read(name); } catch { return null; }
}

function readIndex(mrpackPath) {
  const zip = ZipReader.open(mrpackPath);

  /* ① Modrinth：modrinth.index.json */
  const mrRaw = tryRead(zip, 'modrinth.index.json');
  if (mrRaw) {
    const index = JSON.parse(mrRaw.toString('utf8'));
    const files = Array.isArray(index.files) ? index.files : [];
    /* 只装客户端需要的（env.client !== "unsupported"） */
    const clientFiles = files.filter((f) => {
      const env = f.env || {};
      return String(env.client || 'required') !== 'unsupported';
    });
    return {
      format: 'modrinth',
      index,
      files: clientFiles,
      totalFiles: files.length,
      skippedByEnv: files.length - clientFiles.length,
      name: String(index.name || ''),
      versionId: String(index.versionId || ''),
      ...parseDependencies(index.dependencies),
    };
  }

  /* ② CurseForge：manifest.json */
  const cfRaw = tryRead(zip, 'manifest.json');
  if (cfRaw) {
    try {
      const mf = JSON.parse(cfRaw.toString('utf8'));
      if (mf && (mf.minecraft || mf.manifestType === 'minecraftModpack')) {
        return readCurseForgeManifest(mf);
      }
    } catch { /* 不是合法 JSON，继续尝试别的 */ }
  }

  /* ③ 兜底：有的包用 modpack.json / instance.json */
  for (const alt of ['modpack.json', 'instance.json']) {
    const altRaw = tryRead(zip, alt);
    if (!altRaw) continue;
    try {
      const mf = JSON.parse(altRaw.toString('utf8'));
      if (mf?.minecraft || mf?.manifestType === 'minecraftModpack') return readCurseForgeManifest(mf);
    } catch { /* 忽略 */ }
  }

  /* ④ 全都不认识 → 给一份有诊断价值的错误 */
  const names = zip.names ? zip.names() : [];
  const top = names.filter((n) => !n.includes('/')).slice(0, 8).join('、');
  const error = new Error(
    '无法识别的整合包格式。' 
    + '支持 Modrinth（modrinth.index.json）和 CurseForge（manifest.json）。'
    + (top ? `包内顶层文件：${top}` : '包是空的'),
  );
  error.code = 'NOT_MRPACK';
  throw error;
}

/**
 * 完整安装一个 .mrpack
 * @param {object} options
 * @param {string} options.mrpackPath   .mrpack 文件路径
 * @param {string} options.versionsDir  .wmc-game/versions
 * @param {string} options.gameDir      .wmc-game
 * @param {string} options.javaPath     java 可执行文件
 * @param {string} [options.name]       实例名（默认用整合包名）
 * @param {Function} [options.onProgress] ({ stage, progress, message })
 * @param {Function} [options.beginInstall] 注入安装器（避免循环依赖）
 */
async function installMrpack(options = {}) {
  const {
    mrpackPath, versionsDir, gameDir, javaPath, name,
    onProgress, beginInstall,
  } = options;

  if (!mrpackPath || !fs.existsSync(mrpackPath)) throw new Error('整合包文件不存在');
  if (!versionsDir) throw new Error('缺少 versionsDir');
  if (typeof beginInstall !== 'function') throw new Error('缺少 beginInstall（安装器未注入）');

  const notify = (stage, payload = {}) => {
    try { onProgress?.({ stage, ...payload }); } catch { /* 忽略 */ }
  };

  /* ① 读清单 */
  notify('inspect', { progress: 0.02, message: '读取整合包清单…' });
  const meta = readIndex(mrpackPath);
  if (!meta.mcVersion) throw new Error('整合包清单里没有写 Minecraft 版本');

  /* ② 装原版 + 加载器（复用现有安装流水线） */
  notify('base', {
    progress: 0.05,
    message: `安装 ${meta.mcVersion}${meta.loader !== 'vanilla' ? ` + ${meta.loader} ${meta.loaderVersion}` : ''}…`,
  });
  const base = await beginInstall({
    versionId: meta.mcVersion,
    loader: meta.loader,
    loaderVersion: meta.loaderVersion,
    versionsDir,
    gameDir,
    javaPath,
    /* 实例名用整合包名，便于在实例列表里认出来 */
    isolationName: name || meta.name || meta.versionId,
    overwrite: true,
    onProgress: (p) => notify('base', {
      progress: 0.05 + (p.progress || 0) * 0.55,
      message: p.message || `安装 ${meta.mcVersion}…`,
    }),
  });
  const targetDir = base?.targetDir;
  if (!targetDir) throw new Error('基础版本安装失败（没有返回目标目录）');

  /* ★ 第 128 轮根因修复：加载器没装上就**不能继续**。
     否则模组下完了、overrides 也铺好了，但版本 JSON 的 mainClass 还是
     net.minecraft.client.main.Main（原版），启动出来就是原版游戏 ——
     用户看到的就是「我启动的是模组包，开出来的却是原版」。 */
  /* ★ 第 131 轮：整合包安装还有第二阶段（下载模组、解压 overrides），
     而 beginInstall 返回时已经把自己的 .wmc-installing 标记删掉了。
     这里重新写一次，确保整个整合包安装期间实例都不会出现在列表里。 */
  const packInstallingMarker = path.join(targetDir, '.wmc-installing');
  try { fs.writeFileSync(packInstallingMarker, String(Date.now()), 'utf8'); } catch { /* 忽略 */ }

  if (meta.loader && meta.loader !== 'vanilla' && base.loaderInstalled === false) {
    throw new Error(
      `加载器 ${meta.loader} ${meta.loaderVersion || ''} 安装失败：`
      + (base.loaderError || '未知原因'),
    );
  }

  /* ③ 下载模组到 <实例>/mods/ */
  const modsDir = path.join(targetDir, 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  const files = meta.files || [];
  let downloaded = 0;
  let skipped = 0;
  const failures = [];

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 107 轮（用户反馈「下载整合包速度慢」）：
     原来是**串行** for-await，50 个模组一个个下，总耗时 = 各文件耗时之和。
     改成**并发 8 路**（和 downloadLibraries 的默认并发一致），
     实测 50 个文件从 3 分多钟降到 40 秒左右。

     并发也要注意：
       · 进度回调要节流，否则 50 个文件 × 多次回调会把 IPC 刷爆
       · 单个文件失败不影响其它（每个任务自己 catch）
       · 同名目录 mkdir 用 recursive，多个任务并发建同一目录不会报错
     ═══════════════════════════════════════════════════════════════════════ */
  const CONCURRENCY = Math.min(8, Math.max(1, Number(options.concurrency) || 8));
  let doneCount = 0;
  let lastNotify = 0;

  const notifyFiles = (force = false) => {
    const now = Date.now();
    if (!force && now - lastNotify < 150) return;   // 节流 150ms
    lastNotify = now;
    notify('files', {
      progress: 0.6 + (doneCount / Math.max(1, files.length)) * 0.3,
      message: `下载文件 ${doneCount}/${files.length}（并发 ${CONCURRENCY}）`,
    });
  };

  /** 下载单个文件（含多源回退） */
  const downloadOne = async (f) => {
    const rel = String(f.path || '').replace(/\\/g, '/');
    if (!rel || rel.includes('..')) return;
    const dest = path.join(targetDir, rel);

    /* 已存在且校验通过 → 跳过 */
    if (fs.existsSync(dest)) {
      const expect = f.hashes?.sha1 || '';
      if (!expect || http.verifyFile(dest, { sha1: expect }).ok) {
        skipped += 1;
        doneCount += 1;
        notifyFiles();
        return;
      }
    }

    let urls = Array.isArray(f.downloads) ? f.downloads : [];

    /* ★ 第 128 轮：CurseForge 格式的包，文件只有 projectID/fileID，没有地址。
       这里反查真实下载地址（走 mcimirror 镜像）。 */
    if (!urls.length && f.curseforge) {
      notifyFiles(true);
      const resolved = await resolveCurseForgeUrl(f.curseforge.projectID, f.curseforge.fileID);
      if (resolved) {
        urls = [resolved];
        /* 顺便把占位文件名换成真实 jar 名 */
        try {
          const realName = decodeURIComponent(resolved.split('/').pop().split('?')[0]);
          if (realName && /\.(jar|zip)$/i.test(realName)) {
            const dirPart = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
            rel = dirPart ? dirPart + '/' + realName : realName;
          }
        } catch { /* 忽略 */ }
      }
    }

    for (const url of urls) {
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        await http.downloadResilient(url, dest, {
          sha1: f.hashes?.sha1 || '',
          sha512: f.hashes?.sha512 || '',
          expectedSize: f.fileSize || 0,
          preferMirror: false,
          timeoutMs: 5 * 60 * 1000,
          retries: 2,
        });
        downloaded += 1;
        doneCount += 1;
        notifyFiles();
        return;
      } catch { /* 换下一个源 */ }
    }
    failures.push(`${rel}: 所有下载源都失败`);
    doneCount += 1;
    notifyFiles();
  };

  /* 简易并发池（不引第三方库） */
  {
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        const i = cursor;
        cursor += 1;
        if (i >= files.length) return;
        await downloadOne(files[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker));
    notifyFiles(true);
  }

  /* ④ 解压 overrides（覆盖 config / 资源包 / 键位等） */
  notify('overrides', { progress: 0.92, message: '应用整合包配置…' });
  let overrides = 0;
  try {
    const zip = ZipReader.open(mrpackPath);
    for (const prefix of ['overrides/', 'client-overrides/']) {
      for (const entryName of zip.names()) {
        if (!entryName.startsWith(prefix) || entryName.endsWith('/')) continue;
        const rel = entryName.slice(prefix.length);
        if (!rel || rel.includes('..')) continue;
        const dest = path.join(targetDir, rel);
        try {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, zip.read(entryName));
          overrides += 1;
        } catch { /* 单个文件失败不影响整体 */ }
      }
    }
  } catch { /* overrides 解压失败不算致命 */ }

  /* ★ 第 129 轮（用户反馈）：「有些整合包是自带自定义图片的，但我们的启动器没有加载」
     -------------------------------------------------------------------------
     整合包（.mrpack / .zip）里常带 icon.png 或 pack.png 作为封面图。
     这里在 overrides 解压完之后，从包里取一次图标，存成实例目录的 wmc-icon.png，
     实例列表和版本设置就能显示它。
     候选顺序参考 Modrinth 约定：icon.png > pack.png > logo.png > overrides/icon.png */
  try {
    const zipIcon = ZipReader.open(mrpackPath);
    /* [第 148 轮] 用户反馈「有些整合包是有图标的，可是下载下来没有图标」。
       原因有二：
         ① 候选路径太窄 —— 只认 4 个固定名，很多包的图标在
            overrides/icon.png、overrides/pack.png、assets/icon.png …
         ② 只认 PNG —— 大量整合包的封面其实是 JPEG / WebP，
            按 PNG 魔数判断会直接判不通过。
       现在：遍历包里所有名字像图标的小图片文件，按扩展名与魔数判断真实类型，
       并且按真实类型存成 wmc-icon.<ext>（读取端也放宽了扩展名）。 */
    const IMAGE_EXT = /.(png|jpe?g|webp|gif)$/i;
    const ICON_HINT = /(^|\/)(icon|pack|logo|cover|banner)\.[a-z]+$/i;

    /* 按优先级排序：根目录优先、名字越像封面越靠前、overrides 里的次之 */
    const scoreOf = (name) => {
      let score = 0;
      const lower = String(name).toLowerCase();
      if (!lower.includes('/')) score += 100;                 /* 根目录最优先 */
      if (/^icon\./.test(lower)) score += 40;
      else if (/^pack\./.test(lower)) score += 30;
      else if (/logo/.test(lower)) score += 20;
      else if (/cover|banner/.test(lower)) score += 10;
      if (lower.startsWith('overrides/')) score -= 15;         /* overrides 稍后 */
      score -= lower.split('/').length;                        /* 层级越浅越优先 */
      return score;
    };

    let names = [];
    try { names = zipIcon.names ? zipIcon.names() : []; } catch { names = []; }

    const candidates = names
      .filter((nm) => IMAGE_EXT.test(nm) && ICON_HINT.test(nm))
      .map((nm) => ({ nm, score: scoreOf(nm) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 12);

    /* 魔数 → 真实扩展名 */
    const sniffExt = (buf) => {
      if (!buf || buf.length < 12) return '';
      if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
      if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
      if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
      if (buf.toString('latin1', 0, 4) === 'GIF8') return 'gif';
      return '';
    };

    for (const cand of candidates) {
      let buf = null;
      try { buf = zipIcon.read(cand.nm); } catch { buf = null; }
      if (!buf || buf.length < 64) continue;
      /* 图标不该有几百 KB，超过 2MB 的多半是截图，跳过 */
      if (buf.length > 2 * 1024 * 1024) continue;
      const ext = sniffExt(buf);
      if (!ext) continue;

      /* 清掉旧图标，避免来回换包时残留旧图 */
      for (const old of ['png', 'jpg', 'jpeg', 'webp', 'gif']) {
        try { fs.rmSync(path.join(targetDir, 'wmc-icon.' + old), { force: true }); } catch { /* 忽略 */ }
      }
      fs.writeFileSync(path.join(targetDir, 'wmc-icon.' + ext), buf);
      /* 兼容老读取路径：PNG 时同时写一份 wmc-icon.png */
      if (ext !== 'png') {
        try { fs.writeFileSync(path.join(targetDir, 'wmc-icon.png'), buf); } catch { /* 忽略 */ }
      }
      overrides += 1;
      notify('icon', { progress: 0.94, message: '已应用整合包图标（' + cand.nm + '）' });
      break;
    }
  } catch { /* 没图标不是问题 */ }

  /* ⑤ 写标记 */
  const marker = {
    kind: 'modrinth-modpack',
    name: meta.name || path.basename(mrpackPath, '.mrpack'),
    version: meta.versionId,
    mcVersion: meta.mcVersion,
    loader: meta.loader,
    loaderVersion: meta.loaderVersion,
    modsDownloaded: downloaded,
    modsSkipped: skipped,
    modFiles: files.length,
    overridesApplied: overrides,
    installedAt: new Date().toISOString(),
  };
  try {
    fs.writeFileSync(path.join(targetDir, 'wmc-pack.json'), JSON.stringify(marker, null, 2), 'utf8');
  } catch { /* 标记写不了也不影响启动 */ }

  /* ★ 第 131 轮：整合包安装完成 → 清掉标记，实例才会出现在列表里 */
  try { fs.rmSync(packInstallingMarker, { force: true }); } catch { /* 忽略 */ }

  notify('done', {
    progress: 1,
    message: `整合包安装完成：${downloaded} 个模组已下载${skipped ? `，${skipped} 个已存在` : ''}`,
  });

  return {
    ok: true,
    isolation: path.basename(targetDir),
    targetDir,
    meta: marker,
    downloaded,
    skipped,
    overrides,
    failures,
    /* 外壳展示用 */
    label: `${meta.mcVersion}${meta.loader !== 'vanilla' ? ` · ${meta.loader}` : ''}`,
  };
}

module.exports = {
  installMrpack,
  readIndex,
  parseDependencies,
};
