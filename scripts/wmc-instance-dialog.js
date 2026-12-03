/**
 * WMC 启动器 · 实例对话框（重命名 / 启动缺文件提示）
 * ---------------------------------------------------------------------------
 * 两个小弹窗都挂进全局 portal，层级统一、与路由解耦。
 * 重命名是真操作：主进程会把 versions/<旧名>/ 目录、同名 jar、版本 JSON 的 id、
 * 安装标记里的 isolation 全部改名，并在需要时同步配置里的 lastVersionId。
 */
import { el, on } from './wmc-dom.js';
import { mountPortal } from './wmc-portal.js';
import { toastErr, toastOk } from './wmc-toast.js';

/* 关闭动画时长：对齐 CSS 的 --wmc-slide-dur，让面板完整滑回去 */
const CLOSE_MS = 460;

/** 通用小弹窗外壳 */
function buildShell({ title, sub, tone = 'jade' }) {
  const closeBtn = el('button', { class: 'wmc-inst__close', attrs: { type: 'button', 'aria-label': '关闭' } }, ['✕']);
  const body = el('div', { class: 'wmc-inst__body' });
  const footer = el('div', { class: 'wmc-inst__ft' });
  const panel = el('div', { class: `wmc-inst__panel wmc-inst__panel--${tone}` }, [
    el('div', { class: 'wmc-inst__hd' }, [
      el('div', {}, [
        el('div', { class: 'wmc-inst__title', text: title }),
        sub ? el('div', { class: 'wmc-inst__sub', text: sub }) : null,
      ]),
      closeBtn,
    ]),
    body,
    footer,
  ]);
  const root = el('div', { class: 'wmc-inst', attrs: { role: 'dialog', 'aria-modal': 'true' } }, [panel]);
  const unmount = mountPortal(root);
  void root.offsetHeight;                       // 强制 reflow：不依赖 rAF 也能进入打开态
  root.classList.add('is-open');

  let closed = false;
  const cleanups = [];
  function close() {
    if (closed) return;
    closed = true;
    cleanups.forEach((fn) => fn());
    root.classList.remove('is-open');
    setTimeout(unmount, CLOSE_MS);
  }
  cleanups.push(on(closeBtn, 'click', close));
  cleanups.push(on(root, 'mousedown', (event) => { if (event.target === root) close(); }));
  cleanups.push(on(document, 'keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (document.querySelector('.wmc-select__panel.is-open')) return;
    close();
  }));

  return { root, panel, body, footer, close, isClosed: () => closed };
}

/**
 * 重命名实例
 * @param {{bridge:object, instance:{id:string}, onRenamed?:(r:object)=>void}} options
 */
export function openRenameDialog(options) {
  const { bridge, instance, onRenamed } = options;
  const shell = buildShell({
    title: '重命名版本实例',
    sub: '目录、客户端文件与配置会同步改名（原地重命名，不会复制文件）',
  });

  const input = el('input', {
    class: 'wmc-inst__input',
    attrs: { type: 'text', maxlength: '64', spellcheck: 'false', 'aria-label': '新的实例名' },
  });
  input.value = String(instance?.id || '');

  const hint = el('div', { class: 'wmc-inst__hint' });
  const errBox = el('div', { class: 'wmc-inst__error' });
  const okBtn = el('button', { class: 'wmc-inst__primary', attrs: { type: 'button' }, text: '确认改名' });
  const cancelBtn = el('button', { class: 'wmc-inst__ghost', attrs: { type: 'button' }, text: '取消' });

  const meta = [];
  if (instance?.mcVersion) meta.push(`游戏版本 ${instance.mcVersion}`);
  if (instance?.loader) meta.push(`加载器 ${instance.loader}${instance.loaderVersion ? ' ' + instance.loaderVersion : ''}`);
  if (instance?.jarName) meta.push(`客户端 ${instance.jarName}`);

  shell.body.append(
    el('div', { class: 'wmc-inst__label', text: '实例名' }),
    input,
    hint,
    meta.length ? el('div', { class: 'wmc-inst__meta', text: meta.join(' · ') }) : null,
    errBox,
  );
  shell.footer.append(cancelBtn, okBtn);

  // 实时校验（与主进程同一套规则，只是提前给反馈）
  function validate() {
    const value = input.value.trim();
    if (!value) { hint.textContent = '名字不能为空'; hint.classList.add('is-warn'); okBtn.disabled = true; return false; }
    if (/[\\/:*?"<>|]/.test(value)) { hint.textContent = '不能包含 \\ / : * ? " < > |'; hint.classList.add('is-warn'); okBtn.disabled = true; return false; }
    if (value === String(instance?.id || '')) { hint.textContent = '和原来一样（不会改动）'; hint.classList.remove('is-warn'); okBtn.disabled = false; return true; }
    hint.textContent = '改名后首页下拉里会显示新名字';
    hint.classList.remove('is-warn');
    okBtn.disabled = false;
    return true;
  }
  const unbind = on(input, 'input', validate);
  setTimeout(() => { input.focus(); input.select(); }, 60);
  validate();

  on(cancelBtn, 'click', shell.close);
  on(input, 'keydown', (event) => { if (event.key === 'Enter' && !okBtn.disabled) okBtn.click(); });

  on(okBtn, 'click', async () => {
    if (!validate()) return;
    okBtn.disabled = true;
    okBtn.textContent = '改名中…';
    errBox.classList.remove('is-on');
    try {
      const result = await bridge.instancesRename({ from: instance.id, to: input.value.trim() });
      unbind();
      shell.close();
      toastOk('已重命名', result?.noop ? `${instance.id}（名字未变）` : `${instance.id} → ${result.to}`);
      onRenamed?.(result);
    } catch (error) {
      errBox.textContent = String(error?.message || error);
      errBox.classList.add('is-on');
      okBtn.disabled = false;
      okBtn.textContent = '确认改名';
      toastErr('改名失败', String(error?.message || error));
    }
  });

  return shell;
}

/**
 * 通用二次确认弹窗（危险操作：卸载 / 清空等）
 * @param {{title:string, body:string|string[], confirmText?:string, danger?:boolean, onConfirm:()=>Promise<any>}} options
 */
export function openConfirmDialog(options) {
  const { title, body, confirmText = '确认', danger = false, onConfirm } = options;
  const shell = buildShell({
    title,
    sub: danger ? '此操作不可逆，请再确认一次' : '',
    tone: danger ? 'cinnabar' : 'jade',
  });

  const lines = Array.isArray(body) ? body : [body];
  shell.body.append(el('div', { class: 'wmc-inst__reason' }, lines.map((line) => el('div', { text: line }))));

  const errBox = el('div', { class: 'wmc-inst__error' });
  shell.body.append(errBox);

  const okBtn = el('button', { class: 'wmc-inst__primary', attrs: { type: 'button' }, text: confirmText });
  const cancelBtn = el('button', { class: 'wmc-inst__ghost', attrs: { type: 'button' }, text: '取消' });
  shell.footer.append(cancelBtn, okBtn);
  on(cancelBtn, 'click', shell.close);
  setTimeout(() => okBtn.focus?.(), 60);

  on(okBtn, 'click', async () => {
    okBtn.disabled = true;
    okBtn.textContent = '处理中…';
    try {
      await onConfirm();
      shell.close();
    } catch (error) {
      errBox.textContent = String(error?.message || error);
      errBox.classList.add('is-on');
      okBtn.disabled = false;
      okBtn.textContent = confirmText;
    }
  });

  return shell;
}

/**
 * Java 缺失拦截弹窗：自动下载 / 手动选择 / 取消
 * @param {{bridge:object, major?:number, onReady?:(result:object)=>void}} options
 */
export function openJavaDialog(options) {
  const { bridge, major = 21, onReady } = options;
  const shell = buildShell({
    title: '未检测到 Java 环境',
    sub: `启动游戏需要 Java ${major}。是否自动下载并安装到启动器的 runtime 目录？`,
  });

  const progress = el('div', { class: 'wmc-inst__progress' }, [
    el('div', { class: 'wmc-inst__progressText', text: '准备中…' }),
    el('div', { class: 'wmc-inst__bar' }, [el('div', { class: 'wmc-inst__fill' })]),
  ]);
  const errBox = el('div', { class: 'wmc-inst__error' });

  shell.body.append(
    el('div', { class: 'wmc-inst__meta', text: '下载位置：启动器目录下的 runtime/ —— 不会安装到 Program Files，也不修改系统环境变量。' }),
    el('div', { class: 'wmc-inst__meta', text: `来源：Adoptium 官方 API（Eclipse Temurin JDK ${major}）` }),
    progress,
    errBox,
  );

  const autoBtn = el('button', { class: 'wmc-inst__primary', attrs: { type: 'button' }, text: '自动下载' });
  const pickBtn = el('button', { class: 'wmc-inst__ghost', attrs: { type: 'button' }, text: '手动选择' });
  const cancelBtn = el('button', { class: 'wmc-inst__ghost', attrs: { type: 'button' }, text: '取消' });
  shell.footer.append(cancelBtn, pickBtn, autoBtn);
  on(cancelBtn, 'click', shell.close);

  // 手动选择：弹系统文件框（主进程），选中的路径会写进配置
  on(pickBtn, 'click', async () => {
    pickBtn.disabled = true;
    try {
      const result = await bridge.javaPick();
      if (result?.canceled) { pickBtn.disabled = false; return; }
      if (result?.ok === false) {
        errBox.textContent = result.reason || '选择的文件不是可用的 Java';
        errBox.classList.add('is-on');
        pickBtn.disabled = false;
        return;
      }
      shell.close();
      toastOk('已设置 Java', `Java ${result.major || ''} · ${result.javaPath}`);
      onReady?.(result);
    } catch (error) {
      errBox.textContent = String(error?.message || error);
      errBox.classList.add('is-on');
      pickBtn.disabled = false;
    }
  });

  // 自动下载：真实走主进程（Adoptium → 解压到 runtime/），带进度
  on(autoBtn, 'click', async () => {
    autoBtn.disabled = true;
    pickBtn.disabled = true;
    autoBtn.textContent = '下载中…';
    errBox.classList.remove('is-on');
    progress.classList.add('is-on');
    const fill = progress.querySelector('.wmc-inst__fill');
    const textNode = progress.querySelector('.wmc-inst__progressText');
    const off = bridge.onJavaProgress?.((payload) => {
      if (!shell.isClosed?.()) {
        if (payload?.message) textNode.textContent = payload.message;
        if (typeof payload?.progress === 'number') {
          fill.style.width = `${Math.round(Math.min(1, payload.progress) * 100)}%`;
        }
      }
    });
    try {
      const result = await bridge.javaDownload({ major });
      off?.();
      fill.style.width = '100%';
      textNode.textContent = '下载完成';
      shell.close();
      toastOk('Java 已就绪', `Java ${result.major} · 已下载到启动器 runtime（${result.dir}）`);
      onReady?.(result);
    } catch (error) {
      off?.();
      progress.classList.remove('is-on');
      errBox.textContent = `下载失败：${String(error?.message || error)}`;
      errBox.classList.add('is-on');
      autoBtn.disabled = false;
      pickBtn.disabled = false;
      autoBtn.textContent = '重试下载';
    }
  });

  return shell;
}

/**
 * 崩溃日志弹窗（红色）：Java 闪退时把真实 stdout/stderr 展示给用户
 * @param {{version:string, reason:string, code?:string, logTail?:string, stderr?:string,
 *          stdout?:string, logPath?:string, realErrorLog?:string,
 *          javaStack?:string, exitCode?:number, livedMs?:number}} options
 */
export function openCrashDialog(options) {
  const {
    version, reason, code = '', logTail = '', stderr = '', stdout = '',
    logPath = '', realErrorLog = '', javaStack = '', exitCode, livedMs,
  } = options;

  /* ═══════════════════════════════════════════════════════════════════════
     从日志里抽出 Java 异常栈（后端没给就用前端兜底解析一次）。
     只要拿到栈，就单独高亮展示在最显眼的位置 —— 用户明确要求：
     「不要再让我看 Node 的废话」。
     ═══════════════════════════════════════════════════════════════════════ */
  const rawTail = String(logTail || stderr || stdout || '');
  const parseStack = (text) => {
    const lines = String(text || '').split(String.fromCharCode(10));
    const start = lines.findIndex((l) => /Exception|Error|Caused by:|\bat [A-Za-z_$][\w.$]*\(/.test(l));
    if (start < 0) return '';
    /* 只保留栈片段，遇到明显非栈行就停 */
    const out = [];
    for (let i = start; i < lines.length && out.length < 30; i += 1) {
      const line = lines[i];
      if (!line.trim()) continue;
      out.push(line);
    }
    return out.join(String.fromCharCode(10));
  };
  const stackText = String(javaStack || '').trim() || parseStack(rawTail);

  /* Caused by 那一行最关键，单独提出来当标题 */
  /* ═══════════════════════════════════════════════════════════════════════
     第 88 轮：Caused by 要挑「真正的根因」，不是最表面那条
     -----------------------------------------------------------------------
     Quilt/Fabric 崩溃的典型形态：
       Caused by: java.lang.IllegalStateException: game provider not set (yet)   ← 连锁反应
       Caused by: java.io.IOException: ... client-intermediary.jar.tmp can't be written  ← 真根因
       Caused by: java.nio.file.AccessDeniedException: ...                        ← 真根因

     规则：
       ① 有 IOException / AccessDeniedException / can't be written → 优先选这些
       ② 否则跳过 game provider not set / ExceptionInInitializerError 这类连锁噪音
       ③ 都没有时才取第一个 Caused by
     ═══════════════════════════════════════════════════════════════════════ */
  const causedByLine = (() => {
    const lines = stackText.split(String.fromCharCode(10));
    const caused = lines.filter((l) => /Caused by:/.test(l)).map((l) => l.trim());

    /* 噪音：崩溃后连锁反应，不是根因 */
    const NOISE = /game provider not set|ExceptionInInitializerError|NoClassDefFoundError|KnotClient|Failed to start game/i;
    /* 真根因特征 */
    const ROOTCAUSE = /java\.io\.IOException|java\.nio\.file\.AccessDeniedException|can't be written|cannot be written|AccessDenied|Permission denied|Read-only file system/i;

    const real = caused.find((l) => ROOTCAUSE.test(l));
    if (real) return real;

    const clean = caused.find((l) => !NOISE.test(l));
    if (clean) return clean;

    if (caused.length) return caused[0];

    const first = lines.find((l) => /Exception|Error/.test(l));
    return first ? first.trim() : '';
  })();

  const shell = buildShell({
    title: `${version} 启动失败`,
    sub: 'Java 进程启动后很快就退出了 —— 下面是它真实的报错输出',
    tone: 'cinnabar',
  });

  /* 错误码 → 玩家看得懂的文案（绝不暴露裸 code） */
  const CODE_TEXT = {
    VERSION_CHAIN_BROKEN: '版本链不完整，请重新安装该实例',
    VERSION_JSON_MISSING: '缺少版本配置文件，请重新安装该实例',
    LOADER_INCOMPLETE: '加载器未安装完整，请卸载后重新下载',
    EARLY_EXIT: '游戏进程启动后立即退出',
    LAUNCH_FAILED: '无法拉起游戏进程',
    TMPDIR_NOT_CREATED: '无法创建临时目录',
    CACHE_NOT_WRITABLE: '缓存目录不可写入',
    NO_JAVA: '未检测到 Java 环境',
    DIR_NOT_WRITABLE: '实例目录不可写入',
    SCRIPT_BUILD_FAILED: '生成启动参数失败',
    SCRIPT_WRITE_FAILED: '写入启动参数失败',
    BAT_LAUNCH_FAILED: '无法拉起游戏进程',
    UAC_CANCELLED: '已取消管理员授权',
    UAC_PENDING: '等待管理员授权超时',
    ELEVATE_FAILED: '无法以管理员身份启动',
    PROCESS_ERROR: '游戏进程发生错误',
    EXIT_EARLY_ZERO: '游戏进程提前退出',
    SPAWN_FAILED: '无法启动 Java 进程',
    NATIVE_CRASHED_EARLY: '游戏进程启动后立即退出',
    SILENT_EARLY_EXIT: '游戏进程未保持运行',
  };
  const codeText = code ? (CODE_TEXT[code] || '') : '';

  const seconds = livedMs ? (livedMs / 1000).toFixed(1) : '';
  const meta = [
    codeText ? `原因：${codeText}` : (code ? `错误码：${code}` : ''),
    exitCode !== undefined && exitCode !== null ? `退出码：${exitCode}` : '',
    seconds ? `存活：${seconds} 秒` : '',
  ].filter(Boolean).join(' · ');

  const logText = (logTail || stderr || stdout || reason || '（没有捕获到输出）')
    .split(String.fromCharCode(10)).filter((line) => line.trim()).slice(-60).join(String.fromCharCode(10));

  /* 复制内容 = 异常栈（若有）+ 完整日志尾部，方便用户直接贴给别人 */
  const copyText = stackText
    ? `【真实 Java 报错】\n${stackText}\n\n【完整日志尾部】\n${logText}`
    : logText;

  const pre = el('pre', { class: 'wmc-crash__log' });
  pre.textContent = logText;          // 用 textContent：日志里可能有 < > 不能当 HTML

  const copyBtn = el('button', { class: 'wmc-inst__ghost', attrs: { type: 'button' }, text: '复制日志' });
  on(copyBtn, 'click', async () => {
    try {
      await navigator.clipboard.writeText(copyText);
      toastOk('已复制', stackText ? '异常栈 + 日志已复制到剪贴板' : '崩溃日志已复制到剪贴板');
    } catch {
      toastErr('复制失败', '请手动选中日志内容复制');
    }
  });

  /* ⚠ 只有「真的是写入被拒」时才显示杀软提示框。
     不能用「有 hint」判断——普通崩溃也会带 hint（"请查看日志"），
     那样会让每个崩溃都误显示"写入被系统拦截"，误导玩家。 */
  /* ═══════════════════════════════════════════════════════════════════════
     第 88 轮：杀软拦截判定放宽
     -----------------------------------------------------------------------
     除了 hint 文本，还要看**真实 Java 栈**里有没有权限类异常：
       java.nio.file.AccessDeniedException
       java.io.IOException: ... can't be written
       系统 TEMP 无权限 / Permission denied
     命中任何一种就提示用户「系统 TEMP / 游戏目录可能无权限」。
     ═══════════════════════════════════════════════════════════════════════ */
  const PERM_PATTERN = /AccessDenied|AccessDeniedException|can't be written|cannot be written|Permission denied|Read-only file system|拒绝访问|白名单|杀毒/i;
  const stackHasPerm = PERM_PATTERN.test(String(stackText || '')) || PERM_PATTERN.test(String(rawTail || ''));
  const isAntivirus = (options.hint && PERM_PATTERN.test(String(options.hint))) || stackHasPerm;

  const antivirusHint = isAntivirus
    ? (options.hint && PERM_PATTERN.test(String(options.hint))
      ? options.hint
      : '游戏进程被系统拒绝写入（AccessDenied）。'
        + '请把启动器目录、游戏目录和 javaw.exe 加入杀毒软件白名单；'
        + '如果系统 TEMP 目录（C:\Users\<你>\AppData\Local\Temp）无写入权限，也请一并修复。')
    : '';
  const hintBox = antivirusHint
    ? el('div', { class: 'wmc-crash__hint' }, [
      el('div', { class: 'wmc-crash__hintTitle', text: '⚠ 需要你处理：写入被系统拦截' }),
      el('div', { class: 'wmc-crash__hintBody', text: antivirusHint }),
    ])
    : null;

  /* ═══════════════════════════════════════════════════════════════════════
     真实 Java 异常栈（最显眼位置，朱砂红底 + 左侧粗边）
     ───────────────────────────────────────────────────────────────────────
     这一段是用户最想看的东西：Caused by: xxx / java.lang.XxxException。
     放在 reason 之前，视觉冲击最强。没有栈时整块不渲染。
     ═══════════════════════════════════════════════════════════════════════ */
  /* stackPre 里去掉已被 causedByLine 单独展示的行，避免重复。
     注意：javaStack 里若有多行相同文本（后端把同一段栈抽了两次），也要去重。 */
  const stackBody = (() => {
    const raw = stackText.split(String.fromCharCode(10));
    const out = [];
    for (const line of raw) {
      const t = line.trim();
      if (!t) continue;
      /* 跳过与 causedByLine 完全相同的行 */
      if (causedByLine && t === causedByLine) continue;
      /* 跳过连续重复行 */
      if (out.length && out[out.length - 1].trim() === t) continue;
      out.push(line);
    }
    return out.join(String.fromCharCode(10));
  })();

  const stackBox = stackText
    ? el('div', { class: 'wmc-crash__stack' }, [
      el('div', { class: 'wmc-crash__stackTitle', text: '✦ 真实 Java 报错（不是启动器日志）' }),
      causedByLine
        ? el('div', { class: 'wmc-crash__causedBy', text: causedByLine })
        : null,
      stackBody.trim()
        ? el('pre', { class: 'wmc-crash__stackPre', text: stackBody })
        : null,
    ])
    : null;

  /* ⚠ DOM 的 append() 传 null 会渲染成字面文本 "null"，
     必须先把空值过滤掉 */
  shell.body.append(
    ...[
      hintBox,
      stackBox,
      el('div', { class: 'wmc-inst__reason', text: reason }),
    meta ? el('div', { class: 'wmc-inst__meta', text: meta }) : null,
    el('div', { class: 'wmc-crash__hd' }, [
      el('span', {
        class: 'wmc-crash__label',
        text: realErrorLog ? 'Java 完整输出（launch_real_error.log）' : 'Java 输出（stderr / stdout）',
      }),
      (realErrorLog || logPath)
        ? el('span', { class: 'wmc-crash__path', text: realErrorLog || logPath })
        : null,
    ]),
      pre,
    ].filter(Boolean),
  );

  const closeBtn = el('button', { class: 'wmc-inst__ghost', attrs: { type: 'button' }, text: '关闭' });
  shell.footer.append(copyBtn, closeBtn);
  on(closeBtn, 'click', shell.close);
  on(shell.root, 'keydown', (event) => { if (event.key === 'Escape') shell.close(); });

  return shell;
}

/**
 * 启动失败 / 文件不完整提示
 * @param {{version:string, reason:string, missing?:string[], onGoDownload?:()=>void}} options
 */
export function openMissingDialog(options) {
  const { version, reason, missing = [], onGoDownload } = options;
  const shell = buildShell({
    title: `无法启动 ${version}`,
    sub: '这个版本还没有下载完整 —— 缺什么就列在下面，不会假装启动成功',
    tone: 'cinnabar',
  });

  const list = el('ul', { class: 'wmc-inst__list' });
  list.append(...(missing.length ? missing : [reason]).map((item) => el('li', { text: item })));

  shell.body.append(
    el('div', { class: 'wmc-inst__reason', text: reason }),
    list,
    el('div', {
      class: 'wmc-inst__meta',
      text: '提示：回到「游戏下载」重新点一次安装，主进程会把客户端本体、依赖库与资源补齐。',
    }),
  );

  const goBtn = el('button', { class: 'wmc-inst__primary', attrs: { type: 'button' }, text: '去游戏下载' });
  const closeBtn = el('button', { class: 'wmc-inst__ghost', attrs: { type: 'button' }, text: '知道了' });
  shell.footer.append(closeBtn, goBtn);
  on(closeBtn, 'click', shell.close);
  on(goBtn, 'click', () => { shell.close(); onGoDownload?.(); });

  return shell;
}