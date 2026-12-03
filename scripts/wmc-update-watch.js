/**
 * WMC 启动器 · 更新进度监听
 * ===========================================================================
 * [第 150 轮] 用户选择：**所有下载统一到右下角的多任务浮窗**，
 * 更新不再单独搞一个左下角卡片，直接复用 .wmc-float（wmc-download-float.js）。
 *
 * 这个文件现在只做一件事：
 *   订阅主进程的 update 进度事件 → 转成浮窗认识的 payload → 交给浮窗。
 * 下载完成后仍会回调 onDone（那边负责弹「更新了什么」的窗口）。
 *
 * 以前这里自己画了一个左下角卡片，已经删掉：
 *   · 视觉不统一（用户明确指出「下载浮窗在右下角，所有下载都要用这个样子」）
 *   · 维护两套进度 UI 没必要
 * ===========================================================================
 */

/**
 * @param {object} opts
 * @param {object} opts.bridge  能力桥
 * @param {object} opts.float   mountDownloadFloat() 返回的对象（需要 handle 方法）
 * @param {function} [opts.onDone]  下载完成后回调，参数是主进程的 done 事件
 * @returns {function} 取消订阅
 */
export function mountUpdateProgressWatcher(opts = {}) {
  const bridge = opts.bridge;
  const float = opts.float || null;

  /* ★ 必须优先用 preload 暴露的原始命名空间 window.wmc：
     createBridge 返回的是「能力映射」对象，没有 update 子命名空间，
     写成 bridge?.update 会静默拿到 undefined（踩过一次）。 */
  const rawNs = (typeof window !== 'undefined' && window.wmc) ? window.wmc : null;
  const update = (rawNs && rawNs.update) || bridge?.update || null;

  if (!update || typeof update.onProgress !== 'function') {
    console.warn('[WMC] 更新进度监听未挂上：拿不到 update.onProgress');
    return () => {};
  }

  const TASK_ID = 'launcher-update';
  let handling = false;

  /** 把更新事件翻译成浮窗的任务 */
  const push = (payload) => {
    if (!float || typeof float.handle !== 'function') return;
    try { float.handle({ id: TASK_ID, ...payload }); } catch { /* 浮窗出错不影响下载 */ }
  };

  const off = update.onProgress((x) => {
    try {
      if (!x || typeof x !== 'object') return;
      const stage = String(x.stage || '');

      if (stage === 'download' || stage === 'extract' || stage === 'apply') {
        if (handling) return;
        push({
          name: '启动器更新',
          progress: Number(x.progress) || 0,
          message: String(x.message || ''),
          stage,
        });
        return;
      }

      if (stage === 'done') {
        if (handling) return;
        handling = true;

        const ver = String(x.version || '');
        push({
          name: ver ? `启动器更新 v${ver}` : '启动器更新',
          progress: 1,
          message: String(x.message || '下载完成'),
          stage: 'done',
          done: true,
        });

        /* 浮窗自己在 3.6 秒后清掉这条任务；这里只负责回调（弹更新日志） */
        Promise.resolve()
          .then(() => opts.onDone?.(x))
          .catch(() => {})
          .finally(() => { setTimeout(() => { handling = false; }, 600); });
        return;
      }

      if (stage === 'error' || stage === 'fail') {
        push({
          name: '启动器更新',
          progress: 0,
          message: String(x.message || '下载失败'),
          stage: 'error',
          failed: true,
        });
      }
    } catch { /* 忽略 */ }
  });

  return () => {
    try { off?.(); } catch { /* 忽略 */ }
  };
}
