/**
 * WMC · 工具箱（第 222 轮）
 * ===========================================================================
 * 用户指出我之前理解错了：不是"清理缓存/打开目录"的维护页，
 * 而是 **MC 实用网站资源集合**（卡片式外链导航）。
 * 结构照搬 VersePc2 · frontend/src/vue/pages/page-toolbox.js：
 *   分类标题 + 卡片网格（图标 + 名称 + 一句描述），点击用系统浏览器打开。
 * 数据在 scripts/wmc-tools-data.js（从源码提取，39 个站点 / 9 个分类）。
 * ===========================================================================
 */
import { el } from './wmc-dom.js';
import { TOOLBOX } from './wmc-tools-data.js';

export function mountTools(host, options = {}) {
  /* 传进来的 bridge 可能只有 configGet/instancesList 等，缺 shell/tools；
     统一用 window.wmc 兜底，避免 "reading 'pickDir'" 这类报错。 */
  const bridge = Object.assign({}, (typeof window !== 'undefined' && window.wmc) || {}, options.bridge || {});
  if (!host) throw new Error('mountTools: 缺少宿主节点');

  const page = el('div', { class: 'wmc-page' });
  const inner = el('div', { class: 'wmc-page__inner wmc-toolbox' });

  inner.append(
    el('div', { class: 'wmc-toolbox__head' }, [
      el('div', { class: 'wmc-toolbox__title', text: '工具箱' }),
      el('div', { class: 'wmc-toolbox__sub', text: 'MC 实用网站资源集合' }),
    ]),
  );

  /* 点卡片 → 系统浏览器打开 */
  const openUrl = async (url) => {
    try {
      const opener = bridge && bridge.shell && bridge.shell.openUrl;
      if (typeof opener === 'function') {
        const r = await opener(url);
        if (r && r.ok !== false) return;
      }
    } catch { /* 落到下面 */ }
    try { window.open(url, '_blank'); } catch { /* 忽略 */ }
  };

  /* 图标：优先 Google favicon，失败退回首字母色块（离线也能看） */
  /* 图标：优先用打包进安装包的本地 favicon（离线可用），没有就显示首字母。
     原因：Google/DDG 图标服务在国内基本不可达，主进程抓取也经常失败。 */
  const icon = (item) => {
    const box = el('div', { class: 'wmc-toolbox__icon' });
    const letter = el('span', { class: 'wmc-toolbox__letter', text: (item.name || '?').slice(0, 1).toUpperCase() });
    const img = el('img', { class: 'wmc-toolbox__img', attrs: { alt: '' } });
    const domain = String(item.domain || '').trim();
    if (domain) {
      img.addEventListener('load', () => {
        img.classList.add('is-ready');
        letter.style.display = 'none';
      });
      img.addEventListener('error', () => { img.style.display = 'none'; });
      img.src = 'assets/toolbox/' + domain + '.ico';
      /* 少数站点抓到的是 png，加载失败再换一次后缀 */
      img.dataset.fallback = 'assets/toolbox/' + domain + '.png';
      img.addEventListener('error', function once() {
        const fb = img.dataset.fallback;
        if (fb && img.src.indexOf('.png') === -1) { img.src = fb; }
      });
    }
    box.append(letter, img);
    return box;
  };

  for (const group of TOOLBOX) {
    const section = el('section', { class: 'wmc-toolbox__section' }, [
      el('h3', { class: 'wmc-toolbox__cat', text: group.cat }),
    ]);
    const grid = el('div', { class: 'wmc-toolbox__grid' });
    for (const item of group.items) {
      const card = el('button', {
        class: 'wmc-toolbox__card',
        attrs: { type: 'button', title: item.url },
      }, [
        icon(item),
        el('div', { class: 'wmc-toolbox__info' }, [
          el('span', { class: 'wmc-toolbox__name', text: item.name }),
          el('span', { class: 'wmc-toolbox__desc', text: item.desc }),
        ]),
      ]);
      card.addEventListener('click', () => openUrl(item.url));
      grid.append(card);
    }
    section.append(grid);
    inner.append(section);
  }

  /* ==========================================================================
     下载自定义文件（照 Verse 面板结构 + PCL2 的多线程下载引擎）
     ========================================================================== */
  const dl = el('section', { class: 'wmc-toolbox__section wmc-toolbox__dl' }, [
    el('h3', { class: 'wmc-toolbox__cat', text: '下载自定义文件' }),
    el('p', { class: 'wmc-toolbox__hint', text: '用启动器自己的多线程下载引擎拉取任意文件（64 线程分片）。部分站点（如百度网盘）会拒绝直链，可能报 403。' }),
  ]);

  const urlInput = el('input', { class: 'wmc-toolbox__input', attrs: { type: 'text', placeholder: 'https://example.com/file.jar' } });
  const dirInput = el('input', { class: 'wmc-toolbox__input', attrs: { type: 'text', placeholder: '保存目录' } });
  const nameInput = el('input', { class: 'wmc-toolbox__input', attrs: { type: 'text', placeholder: '留空则用地址里的文件名' } });
  const pickBtn = el('button', { class: 'wmc-btn', attrs: { type: 'button' }, text: '选择' });
  const startBtn = el('button', { class: 'wmc-btn wmc-btn--primary', attrs: { type: 'button' }, text: '开始下载' });
  const openBtn = el('button', { class: 'wmc-btn', attrs: { type: 'button' }, text: '打开文件夹' });
  const status = el('div', { class: 'wmc-toolbox__status', text: '' });

  pickBtn.addEventListener('click', async () => {
    try {
      const w = (typeof window !== 'undefined' && window.wmc) || {};
      const shellApi = (w.shell) || bridge.shell;
      const toolsApi = (w.tools) || bridge.tools;
      const r = (shellApi && typeof shellApi.pickDirectory === 'function')
        ? await shellApi.pickDirectory({ initial: dirInput.value.trim() || undefined })
        : (toolsApi && typeof toolsApi.pickDir === 'function' ? await toolsApi.pickDir() : null);
      /* 两个入口返回结构不同：shell 返回路径字符串，tools 返回 {ok,dir} */
      const dir = typeof r === 'string' ? r : (r && r.ok ? r.dir : '');
      if (dir) dirInput.value = dir;
      else status.textContent = '没有选择目录';
    } catch (e) { status.textContent = '选择失败：' + String(e?.message || e); }
  });

  startBtn.addEventListener('click', async () => {
    const url = urlInput.value.trim();
    const dir = dirInput.value.trim();
    if (!url) { status.textContent = '请填写下载地址'; return; }
    if (!dir) { status.textContent = '请选择保存位置'; return; }
    startBtn.disabled = true;
    status.textContent = '开始下载…';
    try {
      const r = await bridge.tools.download({ url, dir, filename: nameInput.value.trim() });
      if (r && r.ok) {
        status.textContent = `完成 · ${(r.bytes / 1048576).toFixed(1)} MB → ${r.path}`;
        openBtn.dataset.dir = dir;
      } else {
        status.textContent = '失败：' + ((r && r.reason) || '未知错误');
      }
    } catch (e) {
      status.textContent = '失败：' + String(e?.message || e);
    } finally {
      startBtn.disabled = false;
    }
  });

  openBtn.addEventListener('click', async () => {
    const dir = dirInput.value.trim() || openBtn.dataset.dir || '';
    if (!dir) { status.textContent = '还没有选择目录'; return; }
    try { await bridge.openPath({ path: dir }); } catch { /* 忽略 */ }
  });

  const row = (label, node, extra) => el('div', { class: 'wmc-toolbox__formRow' }, [
    el('span', { class: 'wmc-toolbox__label', text: label }),
    node,
    extra || null,
  ].filter(Boolean));

  dl.append(
    row('下载地址', urlInput),
    row('保存到', dirInput, pickBtn),
    row('文件名', nameInput),
    el('div', { class: 'wmc-toolbox__actions' }, [startBtn, openBtn]),
    status,
  );
  inner.append(dl);

  page.append(inner);
  host.append(page);
  return { page };
}
