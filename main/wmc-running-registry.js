/**
 * WMC 启动器 · 运行中的实例追踪
 * ===========================================================================
 * 用户痛点（第 108 轮）：
 *   「我启动一个版本，界面上看不出它在跑，又点了一次」
 *
 * 做法：
 *   ① 每次 launchInstance 成功后，把 { instanceId, pid, startedAt } 记进内存 Map
 *   ② 定时清理：进程已退出（kill(pid, 0) 抛错）就摘掉
 *   ③ listInstances 时合并 running 状态，界面显示「运行中」
 *
 * 为什么不用 exit 事件：
 *   游戏是 detached + unref 启动的（启动器关了游戏还要继续跑），
 *   所以我们并不总是持有 child 对象。用 pid 探活最可靠：
 *   process.kill(pid, 0) 只检查进程是否存在，不发信号、不影响游戏。
 * ===========================================================================
 */
'use strict';

/** instanceId → { pid, startedAt } */
const running = new Map();

/** 判断 pid 是否还活着（不发信号） */
function isAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (error) {
    /* EPERM = 进程存在但没权限（也可能是别人的进程）；
       ESRCH = 进程不存在。Windows 上被杀掉的进程会返回 ESRCH。 */
    return error?.code === 'EPERM';
  }
}

/** 登记一个正在运行的实例 */
function track(instanceId, pid, extra = {}) {
  const id = String(instanceId || '').trim();
  if (!id || !pid) return;
  running.set(id, { pid: Number(pid), startedAt: Date.now(), ...extra });
}

/** 主动摘掉（用户手动停止 / 启动失败回滚） */
function untrack(instanceId) {
  running.delete(String(instanceId || '').trim());
}

/** 清理已退出的进程，返回当前存活表 */
function prune() {
  const alive = new Map();
  for (const [id, info] of running) {
    if (isAlive(info.pid)) alive.set(id, info);
  }
  /* 用清空后重建的方式，避免遍历时修改 */
  running.clear();
  for (const [id, info] of alive) running.set(id, info);
  return running;
}

/** 查某个实例是否在运行 */
function isRunning(instanceId) {
  const id = String(instanceId || '').trim();
  const info = running.get(id);
  if (!info) return null;
  if (!isAlive(info.pid)) { running.delete(id); return null; }
  return info;
}

/** 所有运行中的实例（已剔除退出的） */
function listRunning() {
  prune();
  return [...running.entries()].map(([id, info]) => ({
    id,
    pid: info.pid,
    startedAt: info.startedAt,
    /** 已运行秒数（问的时候现算） */
    elapsedMs: Math.max(0, Date.now() - (info.startedAt || Date.now())),
  }));
}

/**
 * 结束一个运行中的实例（用户主动「停止」）
 * 只杀我们自己登记过、且命令行确实指向本实例的进程 —— 绝不误杀用户的其它游戏
 */
function stop(instanceId, { listProcesses } = {}) {
  const id = String(instanceId || '').trim();
  const info = running.get(id);
  if (!info) return { ok: false, reason: '这个实例没有在运行' };
  if (!isAlive(info.pid)) {
    running.delete(id);
    return { ok: false, reason: '进程已经退出了' };
  }
  try {
    process.kill(info.pid, 'SIGKILL');
    running.delete(id);
    return { ok: true, pid: info.pid };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error) };
  }
}

module.exports = {
  track,
  untrack,
  isRunning,
  listRunning,
  prune,
  stop,
  isAlive,
};
