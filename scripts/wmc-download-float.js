/**
 * WMC 启动器 · 右下角下载进度浮窗
 * ===========================================================================
 * ★ 第 112 轮重做 UI（用户截图反馈：「你这个下载任务做的啥 ui 好丑」）
 *
 * 旧版问题：
 *   · 卡片是死白底，标题「下载任务」和「0%」左右分得很开，中间大片空白
 *   · 0% 时进度条宽度为 0 → 看起来就是一片空白
 *   · 没有文件名 / 阶段说明，只有干巴巴的百分比
 *
 * 新版：
 *   · 顶部：呼吸圆点 + 任务状态 + 总进度环 + 折叠/关闭
 *   · 每个任务：文件名 + 阶段说明一行，细进度条，右侧百分比
 *   · 进度未知时显示流光动画，不再死白
 *   · 完成后变绿对勾，停留 3.6 秒淡出
 * ===========================================================================
 */
import { el, on } from './wmc-dom.js';

const DONE_HOLD_MS = 3600;
const MAX_ROWS = 3;

export function mountDownloadFloat(options = {}) {
  const { bridge } = options;

  const tasks = new Map();
  let collapsed = false;

  /* ---------------------------------------------------------------- 骨架 */
  const dot = el('span', { class: 'wmc-float__dot' });
  const headText = el('span', { class: 'wmc-float__headText', text: '正在下载' });
  const headMeta = el('span', { class: 'wmc-float__headMeta', text: '' });
  /* ★ 第 113 轮（用户反馈「一闪一闪的，而且好像缺了一角」）：
     - 旧版用 conic-gradient + CSS mask 画进度环，mask 的 radial-gradient
       在 22px 小尺寸下会把外圈切掉一块（看起来缺角）。
     - 改用内联 SVG 圆环：stroke-dasharray 控制进度，边缘永远完整。 */
  const RING_R = 8;
  const RING_C = 2 * Math.PI * RING_R;
  const ringCircle = el('circle', {
    attrs: {
      cx: '11', cy: '11', r: String(RING_R),
      fill: 'none', stroke: '#7FB08C', 'stroke-width': '2.5',
      'stroke-linecap': 'round',
      'stroke-dasharray': String(RING_C),
      'stroke-dashoffset': String(RING_C),
    },
  });
  const ring = el('span', { class: 'wmc-float__ring', attrs: { 'aria-hidden': 'true' } });
  {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 22 22');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    const track = document.createElementNS(NS, 'circle');
    track.setAttribute('cx', '11');
    track.setAttribute('cy', '11');
    track.setAttribute('r', String(RING_R));
    track.setAttribute('fill', 'none');
    track.setAttribute('stroke', 'rgba(122,178,164,0.22)');
    track.setAttribute('stroke-width', '2.5');
    svg.append(track, ringCircle);
    svg.style.transform = 'rotate(-90deg)';
    svg.style.transformOrigin = 'center';
    ring.append(svg);
  }
  const toggleBtn = el('button', { class: 'wmc-float__btn', attrs: { type: 'button', title: '折叠' } }, ['–']);
  const closeBtn = el('button', { class: 'wmc-float__btn', attrs: { type: 'button', title: '关闭' } }, ['×']);

  const listBox = el('div', { class: 'wmc-float__list' });

  const root = el('div', {
    /* ★ 第 213 轮（用户反馈「主题颜色不是全局」）：
       浮窗是 body 直接子节点，不在 .wmc-scope 里 —— 主题色、深色模式、圆角、
       字号这些偏好全都套不上，所以右下角那块永远是默认绿色。
       给它补上 .wmc-scope，让整套变量生效（.wmc-scope 只声明变量，不影响布局）。 */
    class: 'wmc-float wmc-scope',
    attrs: { role: 'status', 'aria-live': 'polite' },
  }, [
    el('div', { class: 'wmc-float__head' }, [
      dot,
      el('div', { class: 'wmc-float__headInfo' }, [headText, headMeta]),
      ring,
      el('div', { class: 'wmc-float__headBtns' }, [toggleBtn, closeBtn]),
    ]),
    listBox,
  ]);

  document.body.append(root);

  /* 浮窗是后建的，挂上之后再套一次偏好，否则要等下次改设置才变色 */
  try {
    const mod = options.applyPrefs;
    if (typeof mod === 'function') mod();
  } catch { /* 忽略 */ }
  const cleanups = [];

  /* ---------------------------------------------------------------- 渲染 */
  function render() {
    const now = Date.now();
    for (const [id, t] of tasks) {
      if (t.doneAt && now - t.doneAt > DONE_HOLD_MS) tasks.delete(id);
    }

    if (!tasks.size) {
      root.classList.remove('is-open');
      return;
    }
    root.classList.add('is-open');
    root.classList.toggle('is-collapsed', collapsed);

    const all = [...tasks.values()].sort((a, b) => a.at - b.at);
    const running = all.filter((t) => !t.done && !t.failed);
    const anyFailed = all.some((t) => t.failed);

    const totalPct = Math.round(
      (all.reduce((sum, t) => sum + (t.done ? 1 : (Number(t.progress) || 0)), 0) / all.length) * 100,
    );

    headText.textContent = running.length
      ? (anyFailed ? '部分失败' : '正在下载')
      : (anyFailed ? '下载失败' : '下载完成');
    headMeta.textContent = all.length > 1 ? all.length + ' 个任务 · ' + totalPct + '%' : totalPct + '%';
    dot.classList.toggle('is-idle', !running.length);
    dot.classList.toggle('is-done', !running.length && !anyFailed);
    dot.classList.toggle('is-error', anyFailed);

    /* 进度环：stroke-dashoffset 画弧（第 113 轮改用 SVG，避免 mask 缺角） */
    const ringOffset = RING_C * (1 - Math.min(1, Math.max(0, totalPct / 100)));
    ringCircle.setAttribute('stroke-dashoffset', String(ringOffset));
    ringCircle.setAttribute('stroke', anyFailed ? '#CE7A5F' : (!running.length ? '#8FC49B' : '#7FB08C'));
    ring.classList.toggle('is-done', !running.length && !anyFailed);
    ring.classList.toggle('is-error', anyFailed);

    const rows = all.slice(-MAX_ROWS).map((t) => {
      const pct = t.done ? 100 : Math.max(0, Math.min(100, Math.round((Number(t.progress) || 0) * 100)));
      const name = String(t.label || '下载任务');
      const stage = String(t.message || (t.done ? '完成' : (t.failed ? '失败' : '准备中…')));

      return el('div', {
        class: 'wmc-float__row' + (t.done ? ' is-done' : '') + (t.failed ? ' is-error' : ''),
      }, [
        el('div', { class: 'wmc-float__rowTop' }, [
          el('span', { class: 'wmc-float__name', text: name, attrs: { title: name } }),
          el('span', { class: 'wmc-float__pct', text: t.done ? '✓ 完成' : (t.failed ? '失败' : pct + '%') }),
        ]),
        el('div', { class: 'wmc-float__bar' }, [
          el('div', {
            class: 'wmc-float__barFill' + (t.done ? ' is-done' : '') + (t.failed ? ' is-error' : ''),
            attrs: { style: 'width:' + pct + '%' },
          }),
          /* ★ 第 113 轮：0% 时不显示流光 —— 用户说「一闪一闪」 */
          null,
        ].filter(Boolean)),
        el('div', { class: 'wmc-float__stage', text: stage, attrs: { title: stage } }),
      ]);
    });

    if (all.length > MAX_ROWS) {
      rows.push(el('div', { class: 'wmc-float__more', text: '还有 ' + (all.length - MAX_ROWS) + ' 个任务…' }));
    }
    listBox.replaceChildren(...rows);
  }

  /* ---------------------------------------------------------------- 事件 */
  function handle(payload = {}) {
    const id = String(payload.id || payload.name || 'default');
    const prev = tasks.get(id) || { id, at: Date.now(), progress: 0, label: '下载任务' };

    const finished = payload.done === true || Number(payload.progress) >= 1;
    const failed = payload.failed === true
      || /失败|错误|error|fail/i.test(String(payload.stage || ''))
      || (typeof payload.message === 'string' && /失败/.test(payload.message));

    tasks.set(id, {
      ...prev,
      label: payload.name || payload.label || prev.label,
      progress: payload.progress ?? prev.progress,
      message: payload.message || prev.message || '',
      stage: payload.stage || prev.stage || '',
      done: finished && !failed,
      failed,
      doneAt: (finished || failed) ? (prev.doneAt || Date.now()) : 0,
    });

    render();
    if (finished || failed) {
      setTimeout(() => { tasks.delete(id); render(); }, DONE_HOLD_MS);
    }
    return id;
  }

  function begin(payload = {}) {
    const id = String(payload.id || payload.name || 'default');
    tasks.set(id, {
      id,
      label: payload.name || payload.label || '下载任务',
      progress: 0,
      message: payload.message || '准备中…',
      stage: '',
      done: false,
      failed: false,
      at: Date.now(),
      doneAt: 0,
    });
    render();
    return id;
  }

  function finish(id, failed = false) {
    const key = String(id || 'default');
    const t = tasks.get(key);
    if (!t) return;
    t.done = !failed;
    t.failed = !!failed;
    t.doneAt = Date.now();
    render();
    setTimeout(() => { tasks.delete(key); render(); }, DONE_HOLD_MS);
  }

  /* ---------------------------------------------------------------- 交互 */
  cleanups.push(on(toggleBtn, 'click', () => {
    collapsed = !collapsed;
    toggleBtn.textContent = collapsed ? '+' : '–';
    render();
  }));

  cleanups.push(on(closeBtn, 'click', () => {
    tasks.clear();
    render();
  }));

  /* ═══════════════════════════════════════════════════════════════════════════
     ★ 第 118 轮根因修复（用户反馈）：
       「我下载 modrinth 的整合包等半天都是 0，
        而且右下角没有弹出下载进度条，不管在下载什么都弹下载进度条」
     ---------------------------------------------------------------------------
     根因：**两个进度通道**，浮窗只订阅了一个。
       · installProgress  → 版本安装 / 补全文件 / 修改版本
       · catalogProgress  → 整合包安装 / 资源导出 / 资源下载
     整合包走的正是 catalogProgress，而浮窗没订阅它 → 什么都不显示。

     修法：两条都订阅，合并进同一个任务表（用 id + 通道前缀区分）。
     ═══════════════════════════════════════════════════════════════════════════ */
  let offInstall = null;
  let offCatalog = null;
  try {
    offInstall = bridge?.onInstallProgress?.((payload) => handle(payload));
  } catch { /* 忽略 */ }
  try {
    /* catalogProgress 的 payload 形状：{ id, progress, message }，没有 name */
    offCatalog = bridge?.catalogOnProgress?.((payload) => {
      if (!payload) return;
      handle({
        ...payload,
        /* 导出和下载的 id 可能都是空串，给个稳定的键避免互相覆盖 */
        id: 'catalog-' + String(payload.id || payload.name || 'default'),
      });
    });
  } catch { /* 忽略 */ }

  render();

  return {
    handle,
    begin,
    finish,
    element: root,
    destroy() {
      cleanups.forEach((fn) => fn());
      cleanups.length = 0;
      try { offInstall?.(); } catch { /* 忽略 */ }
      try { offCatalog?.(); } catch { /* 忽略 */ }
      root.remove();
    },
  };
}
