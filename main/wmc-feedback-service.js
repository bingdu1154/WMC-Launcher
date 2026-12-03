/**
 * WMC · 反馈服务
 * ===========================================================================
 * [第 141 轮] 用户要求：左侧导航栏最下面加一个反馈按钮，全部真实代码。
 * 用户原话：「至于反馈在哪我也不知道」—— 所以这里必须自己定一个**真实落点**。
 *
 * ── 为什么不是「一键提交到服务器」───────────────────────────────────────────
 * 本项目没有任何后端服务，也没有配置 GitHub 仓库（package.json 里
 * repository 为 null，更新服务也没有默认 repo）。所以：
 *   · 假装 POST 到某个地址 = 假的，用户点了什么也不会发生；
 *   · 写死一个不存在的仓库 = 打开 404 页面，同样是假的。
 * 真正能落地的只有两条：
 *   ① 把反馈**真实写入磁盘**（带完整环境信息，用户可以直接翻开看）
 *   ② 生成可直接粘贴到任何地方（QQ 群 / GitHub Issue / 邮件）的文本
 * 所以本服务负责 ①，前端负责 ② 的复制，两个都是真动作，没有一行是摆设。
 *
 * ── 文件落点 ───────────────────────────────────────────────────────────────
 *   <userData>/feedback/wmc-feedback-<时间戳>.md
 *   userData 就是启动器目录下的 .wmc-profile（便携版在 exe 旁边，
 *   安装版在安装目录旁边），用户点「打开文件夹」就能看到。
 *
 * ── 为什么要自动附带环境信息 ───────────────────────────────────────────────
 * 「打不开游戏」「下载失败」这类反馈，没版本号/系统/Java 信息根本无法定位。
 * 这些都是本机可读的真实数据，不联网、不上传，只在用户点保存时写进文件。
 * ===========================================================================
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/** 反馈类型 → 文件名片段（也用于报告里的小标题） */
const KINDS = {
  bug: '问题反馈',
  feature: '功能建议',
  other: '其他',
};

/** 反馈目录 */
function feedbackDir(userDataDir) {
  return path.join(userDataDir || process.cwd(), 'feedback');
}

/**
 * 读日志尾部（找最近几条 ERROR，帮定位崩溃）
 * @returns {{path:string, lines:string[], errors:string[]}}
 */
function readLogTail(userDataDir, { tailLines = 40, maxErrors = 12 } = {}) {
  const logPath = path.join(userDataDir || process.cwd(), 'wmc-main.log');
  try {
    if (!fs.existsSync(logPath)) return { path: logPath, lines: [], errors: [] };
    const raw = fs.readFileSync(logPath, 'utf8');
    const all = raw.split(/\r?\n/).filter(Boolean);
    const lines = all.slice(-tailLines);
    /* 只挑 ERROR 级别的行，普通 INFO 噪音大 */
    const errors = all.filter((l) => /\s\[ERROR\]\s/.test(l)).slice(-maxErrors);
    return { path: logPath, lines, errors };
  } catch (error) {
    return { path: logPath, lines: [], errors: [], reason: String(error?.message || error) };
  }
}

/**
 * 收集环境诊断信息（全部真实可读，不联网）
 * @param {object} ctx 由 register-ipc 传入：{ userDataDir, gameDir, launcherVersion, config, javaService, versionsDir }
 */
function collectDiagnostics(ctx = {}) {
  const userDataDir = ctx.userDataDir || process.cwd();
  const gameDir = ctx.gameDir || '';
  const config = ctx.config || {};

  /* 版本目录里的实例数（真实扫描，扫不到就是 0） */
  let instanceCount = 0;
  let instanceNames = [];
  try {
    const vdir = ctx.versionsDir || path.join(gameDir, 'versions');
    if (fs.existsSync(vdir)) {
      const names = fs.readdirSync(vdir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
      instanceCount = names.length;
      instanceNames = names.slice(0, 8);
    }
  } catch { /* 忽略 */ }

  /* Java：优先用配置里那个，其次是运行时自带的 */
  let java = { path: String(config.javaPath || ''), version: '', major: 0, vendor: '' };
  try {
    const probeTarget = java.path || '';
    if (probeTarget && ctx.javaService?.probeJava) {
      const p = ctx.javaService.probeJava(probeTarget);
      if (p) java = { path: probeTarget, version: p.version || '', major: p.major || 0, vendor: p.vendor || '' };
    }
  } catch { /* 忽略 */ }

  const log = readLogTail(userDataDir);

  return {
    generatedAt: new Date().toISOString(),
    launcher: {
      version: String(ctx.launcherVersion || ''),
      electron: process.versions.electron || '',
      node: process.versions.node || '',
      chrome: process.versions.chrome || '',
      v8: process.versions.v8 || '',
    },
    system: {
      os: `${os.type()} ${os.release()}`,
      platform: process.platform,
      arch: os.arch(),
      cpu: (os.cpus()?.[0]?.model || '').trim(),
      cpuCount: os.cpus()?.length || 0,
      totalMemMb: Math.round(os.totalmem() / 1048576),
      freeMemMb: Math.round(os.freemem() / 1048576),
      locale: process.env.LANG || '',
    },
    paths: {
      userData: userDataDir,
      gameDir,
      versions: ctx.versionsDir || path.join(gameDir, 'versions'),
      log: log.path,
      feedbackDir: feedbackDir(userDataDir),
    },
    game: {
      instanceCount,
      instanceNames,
      lastVersionId: String(config.lastVersionId || ''),
      versionIsolation: config.versionIsolation !== false,
    },
    java,
    logTail: log.lines,
    logErrors: log.errors,
  };
}

/**
 * 采集诊断时**不该**写进反馈的东西（隐私）
 * 这里只做个注释说明：我们不会读账号 token、密码、皮肤缓存内容。
 */

/** 把诊断信息渲染成 markdown 片段 */
function diagnosticsToMarkdown(d) {
  const lines = [];
  lines.push('## 环境信息');
  lines.push('');
  lines.push(`- 启动器版本：${d.launcher.version || '(未知)'}`);
  lines.push(`- Electron：${d.launcher.electron} · Node：${d.launcher.node} · Chrome：${d.launcher.chrome}`);
  lines.push(`- 系统：${d.system.os} (${d.system.arch})`);
  if (d.system.cpu) lines.push(`- CPU：${d.system.cpu} × ${d.system.cpuCount}`);
  lines.push(`- 内存：${d.system.totalMemMb} MB（可用 ${d.system.freeMemMb} MB）`);
  lines.push(`- Java：${d.java.path ? `${d.java.path}（${d.java.version || '版本未知'}${d.java.major ? `，Java ${d.java.major}` : ''}）` : '未设置'}`);
  lines.push(`- 游戏目录：${d.paths.gameDir || '(未设置)'}`);
  lines.push(`- 实例数量：${d.game.instanceCount}${d.game.instanceNames.length ? `（${d.game.instanceNames.join('、')}${d.game.instanceCount > d.game.instanceNames.length ? '…' : ''}）` : ''}`);
  lines.push(`- 当前版本：${d.game.lastVersionId || '(未选择)'}`);
  lines.push(`- 版本隔离：${d.game.versionIsolation ? '开' : '关'}`);
  lines.push('');

  if (d.logErrors && d.logErrors.length) {
    lines.push('## 最近的错误（日志尾部）');
    lines.push('');
    lines.push('```');
    for (const line of d.logErrors) lines.push(line.slice(0, 400));
    lines.push('```');
    lines.push('');
  }

  lines.push('## 日志路径');
  lines.push('');
  lines.push('```');
  lines.push(d.paths.log || '(无)');
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

/**
 * 保存一条反馈到磁盘
 * @param {object} ctx  同 collectDiagnostics
 * @param {{kind?:string, text?:string, contact?:string, attachDiagnostics?:boolean}} payload
 * @returns {{ok:boolean, path:string, dir:string, bytes:number, reason:string}}
 */
function saveFeedback(ctx, payload = {}) {
  const userDataDir = ctx.userDataDir || process.cwd();
  const kind = KINDS[payload.kind] ? payload.kind : 'other';
  const text = String(payload.text || '').trim();
  const contact = String(payload.contact || '').trim();

  /* 空内容不写盘：省得用户以为自己提交了，其实是一张空纸 */
  if (!text) {
    return { ok: false, path: '', dir: feedbackDir(userDataDir), bytes: 0, reason: '反馈内容不能为空' };
  }

  const dir = feedbackDir(userDataDir);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    return { ok: false, path: '', dir, bytes: 0, reason: `无法创建反馈目录：${String(error?.message || error)}` };
  }

  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '-',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');

  const fileName = `wmc-feedback-${stamp}.md`;
  const filePath = path.join(dir, fileName);

  const md = [];
  md.push('# WMC 反馈');
  md.push('');
  md.push(`- 时间：${now.toLocaleString('zh-CN')}`);
  md.push(`- 类型：${KINDS[kind]}`);
  if (contact) md.push(`- 联系方式：${contact}`);
  md.push('');
  md.push('## 反馈内容');
  md.push('');
  md.push(text);
  md.push('');

  if (payload.attachDiagnostics !== false) {
    try {
      md.push(diagnosticsToMarkdown(collectDiagnostics(ctx)));
    } catch (error) {
      md.push('## 环境信息');
      md.push('');
      md.push(`(采集失败：${String(error?.message || error)})`);
      md.push('');
    }
  }

  md.push('---');
  md.push('');
  md.push('本文件由 WMC 启动器生成，仅保存在本机，未上传到任何服务器。');

  const content = md.join('\n');
  try {
    fs.writeFileSync(filePath, content, 'utf8');
  } catch (error) {
    return { ok: false, path: '', dir, bytes: 0, reason: `写入失败：${String(error?.message || error)}` };
  }

  return { ok: true, path: filePath, dir, bytes: Buffer.byteLength(content, 'utf8'), reason: '' };
}

/**
 * 生成 GitHub「新建 Issue」的预填链接
 * ===========================================================================
 * [第 143 轮] 用户要求删掉自建站，直接用 GitHub。
 *
 * 为什么不是「调用 API 直接建 issue」：
 *   那需要一个有 issues:write 权限的 token。token 一旦放进客户端就等于公开，
 *   谁都能拿去往仓库里灌垃圾。所以走「打开浏览器 + 预填内容」：
 *   用户在 GitHub 自己的页面上确认并点提交，身份是用户自己的 GitHub 账号。
 *
 * 注意 GitHub Issue 是**完全公开**的：标题、正文、环境信息所有人都能看到。
 * 所以这里：
 *   · 不收集联系方式（不让用户填隐私信息）
 *   · 环境信息只放排查必需的字段，不放带用户名的完整游戏路径
 * ===========================================================================
 */

/** 环境信息里允许公开的字段（白名单） */
function pickPublicEnv(d) {
  const out = [];
  const L = d.launcher || {};
  const S = d.system || {};
  const J = d.java || {};
  const G = d.game || {};

  if (L.version) out.push(['启动器版本', L.version]);
  if (L.electron) out.push(['Electron', L.electron + ' / Node ' + (L.node || '?')]);
  if (S.os) out.push(['系统', S.os + ' (' + (S.arch || '?') + ')']);
  if (S.cpuCount) out.push(['CPU 核心数', String(S.cpuCount)]);
  if (S.totalMemMb) out.push(['内存', S.totalMemMb + ' MB']);
  if (J.version) {
    out.push(['Java', J.version + (J.major ? '（Java ' + J.major + '）' : '')]);
  } else {
    out.push(['Java', '未设置']);
  }
  if (G.instanceCount !== undefined) out.push(['实例数量', String(G.instanceCount)]);
  if (G.lastVersionId) out.push(['当前版本', G.lastVersionId]);
  if (G.versionIsolation !== undefined) out.push(['版本隔离', G.versionIsolation ? '开' : '关']);
  return out;
}

/** 正文里的代码块围栏（避免嵌套反引号出问题） */
const FENCE = '```';

/**
 * 组装 issue 标题与正文
 * @returns {{title:string, body:string}}
 */
function buildIssueContent(ctx, payload) {
  const opt = payload || {};
  const text = String(opt.text || '').trim();
  const firstLine = text.split(/\r?\n/)[0].trim();
  const title = String(opt.title || firstLine || '反馈').slice(0, 80);

  const lines = [];
  lines.push('### 问题描述');
  lines.push('');
  lines.push(text || '（未填写）');
  lines.push('');

  if (opt.attachDiagnostics !== false) {
    let diag = null;
    try { diag = collectDiagnostics(ctx); } catch { diag = null; }

    if (diag) {
      lines.push('### 环境信息');
      lines.push('');
      lines.push('| 项目 | 值 |');
      lines.push('| --- | --- |');
      for (const pair of pickPublicEnv(diag)) {
        const k = pair[0];
        const v = String(pair[1]).replace(/\|/g, '\\|');
        lines.push('| ' + k + ' | ' + v + ' |');
      }
      lines.push('');

      const errs = (diag.logErrors || []).slice(-8);
      if (errs.length) {
        lines.push('### 最近的错误');
        lines.push('');
        lines.push(FENCE);
        for (const line of errs) lines.push(String(line).slice(0, 300));
        lines.push(FENCE);
        lines.push('');
      }
    }
  }

  lines.push('---');
  lines.push('');
  lines.push('<sub>由 WMC 启动器「反馈与建议」生成。如果包含不想公开的信息，请在提交前删掉。</sub>');

  return { title: title, body: lines.join('\n') };
}

/**
 * 生成「新建 Issue」整条链接
 * @returns {{ok:boolean, url:string, title:string, body:string, reason:string}}
 */
function buildIssueUrl(ctx, payload) {
  const opt = payload || {};
  const repo = String(opt.repo || '').trim();
  if (!repo) {
    return {
      ok: false, url: '', title: '', body: '',
      reason: '还没配置 GitHub 仓库（启动器设置里填「用户名/仓库名」）',
    };
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    return {
      ok: false, url: '', title: '', body: '',
      reason: '仓库格式不对，应该像 someone/wmc-launcher',
    };
  }

  const content = buildIssueContent(ctx, opt);
  const q = new URLSearchParams();
  q.set('title', content.title);
  /* GitHub 对 URL 长度有限制，正文截到 6000 字符留余量 */
  q.set('body', content.body.slice(0, 6000));

  return {
    ok: true,
    url: 'https://github.com/' + repo + '/issues/new?' + q.toString(),
    title: content.title,
    body: content.body,
    reason: '',
  };
}

/** 仓库的问题列表页（给「查看已知问题」用） */
function issuesPageUrl(repo) {
  const r = String(repo || '').trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(r)) return '';
  return 'https://github.com/' + r + '/issues';
}

/** 列出已保存的反馈（按时间倒序），用于界面显示「已保存 N 条」 */
function listFeedback(userDataDir) {
  const dir = feedbackDir(userDataDir);
  try {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((n) => /^wmc-feedback-.*\.md$/i.test(n))
      .map((n) => {
        const full = path.join(dir, n);
        let size = 0;
        let mtime = 0;
        try {
          const st = fs.statSync(full);
          size = st.size;
          mtime = st.mtimeMs;
        } catch { /* 忽略 */ }
        return { name: n, path: full, size, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

module.exports = {
  KINDS,
  feedbackDir,
  readLogTail,
  collectDiagnostics,
  diagnosticsToMarkdown,
  saveFeedback,
  buildIssueContent,
  buildIssueUrl,
  issuesPageUrl,
  listFeedback,
};
