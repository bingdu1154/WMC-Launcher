/**
 * WMC 启动器 · 全局下载任务登记表
 * ===========================================================================
 * [第 151 轮] 用户要求：
 *   「所有下载后台之后，之前点下载的地方也要显示下载和进度」
 *
 * 问题：下载进度只有右下角浮窗知道（它订阅了进度通道），
 * 页面切走再回来，按钮又变回「下载」，用户以为没在下载。
 *
 * 做法：把三条进度通道（install / catalog / update）统一收进一张表，
 * 页面通过 `getTask(key)` 查「这个条目正在下载吗？几 %？」。
 * 表在 app 启动时挂一次，全局只有一份。
 *
 * 任务 key 的约定（页面和服务端必须一致）：
 *   install  →  install:<versionId>
 *   catalog  →  catalog:<projectId>:<fileName>
 *   modupd   →  modupd:<instanceId>:<fileName>   （实例里批量更新模组）
 * ===========================================================================
 */

/** 任务保留多久（完成后仍显示「已完成」一会儿，方便用户看到结果） */
const DONE_KEEP_MS = 4000;

const tasks = new Map();   /* key -> { key, label, progress, message, stage, done, failed, at } */
const listeners = new Set();

function emit() {
  for (const fn of listeners) {
    try { fn(); } catch { /* 单个订阅者出错不影响别人 */ }
  }
}

function setTask(key, patch) {
  if (!key) return;
  const prev = tasks.get(key) || { key, progress: 0, label: '', message: '', stage: '', at: 0 };
  const next = { ...prev, ...patch, at: Date.now() };
  tasks.set(key, next);
  emit();

  /* 完成 / 失败的任务保留几秒后自动清掉 */
  if (next.done || next.failed) {
    setTimeout(() => {
      const cur = tasks.get(key);
      if (cur && cur.at === next.at) { tasks.delete(key); emit(); }
    }, DONE_KEEP_MS);
  }
}

/* ------------------------------------------------------------------ 对外接口 */

/** 订阅表变化（页面挂载时注册，卸载时取消） */
export function watchDownloadTasks(callback) {
  if (typeof callback !== 'function') return () => {};
  listeners.add(callback);
  return () => { listeners.delete(callback); };
}

/** 查一个任务；没有就返回 null */
export function getDownloadTask(key) {
  return tasks.get(String(key || '')) || null;
}

/** 该 key 是否正在下载（未完成且未失败） */
export function isDownloading(key) {
  const t = getDownloadTask(key);
  return Boolean(t && !t.done && !t.failed && (t.progress >= 0));
}

/**
 * 点击下载时立刻登记：这样首帧就能显示「0%」，
 * 不用等主进程第一条进度事件（有些下载要几秒才发第一条）。
 */
export function beginDownloadTask(key, label) {
  if (!key) return;
  setTask(String(key), {
    label: String(label || ''),
    progress: 0,
    message: '准备中…',
    stage: 'begin',
    done: false,
    failed: false,
  });
}

/** 手动清掉（用户取消、失败后重试前） */
export function clearDownloadTask(key) {
  if (!key) return;
  if (tasks.delete(String(key))) emit();
}

/* ------------------------------------------------------------------ key 约定 */

export const taskKeys = {
  install: (versionId) => `install:${versionId || ''}`,
  catalog: (projectId, fileName) => `catalog:${projectId || ''}:${fileName || ''}`,
  modUpdate: (id, fileName) => `modupd:${id || ''}:${fileName || ''}`,
};

/* ------------------------------------------------------------------ 挂载 */

/**
 * 全局挂一次：把三条进度通道翻译成任务
 * @param {{bridge:object}} opts
 * @returns {function} 取消订阅
 */
export function mountDownloadRegistry(opts = {}) {
  const bridge = opts.bridge;
  /* 和更新监听同理：bridge 是能力映射，不一定有这些子命名空间，
     优先用 preload 暴露的原始 window.wmc。 */
  const rawNs = (typeof window !== 'undefined' && window.wmc) ? window.wmc : null;

  const offs = [];

  /* ① 版本安装 */
  const installOn = rawNs?.install?.onProgress || bridge?.onInstallProgress;
  if (typeof installOn === 'function') {
    try {
      offs.push(installOn((p) => {
        if (!p) return;
        const vid = String(p.versionId || p.id || '');
        if (!vid) return;
        const progress = Number(p.progress) || 0;
        const stage = String(p.stage || '');
        setTask(taskKeys.install(vid), {
          label: String(p.message || '版本安装'),
          progress,
          message: String(p.message || ''),
          stage,
          done: progress >= 1 || stage === 'done',
          failed: /失败|error|fail/i.test(stage) || /失败/.test(String(p.message || '')),
        });
      }));
    } catch { /* 忽略 */ }
  }

  /* ② 资源下载 / 整合包安装 / 实例模组更新（都走 catalog 通道） */
  const catalogOn = rawNs?.catalog?.onProgress || bridge?.catalogOnProgress;
  if (typeof catalogOn === 'function') {
    try {
      offs.push(catalogOn((p) => {
        if (!p) return;
        const id = String(p.id || '');
        const name = String(p.name || '');
        if (!id && !name) return;

        /* 实例批量更新模组的 id 形如 "<实例id>::<文件名>" */
        const key = id.includes('::')
          ? taskKeys.modUpdate(id.split('::')[0], id.split('::').slice(1).join('::'))
          : taskKeys.catalog(id, name);

        const progress = Number(p.progress) || 0;
        setTask(key, {
          label: name || '资源下载',
          progress,
          message: String(p.message || ''),
          stage: 'download',
          done: progress >= 1,
          failed: /失败/.test(String(p.message || '')),
        });
      }));
    } catch { /* 忽略 */ }
  }

  return () => {
    for (const off of offs) { try { off(); } catch { /* 忽略 */ } }
  };
}
