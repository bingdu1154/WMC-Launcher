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

export function mountTools(host, { bridge } = {}) {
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
      if (bridge && typeof bridge.openPath === 'function') {
        const r = await bridge.openPath({ url });
        if (r && r.ok === false) throw new Error(r.reason || '打开失败');
        return;
      }
    } catch { /* 落到下面 */ }
    try { window.open(url, '_blank'); } catch { /* 忽略 */ }
  };

  /* 图标：优先 Google favicon，失败退回首字母色块（离线也能看） */
  const icon = (item) => {
    const box = el('div', { class: 'wmc-toolbox__icon' });
    const letter = el('span', { class: 'wmc-toolbox__letter', text: (item.name || '?').slice(0, 1).toUpperCase() });
    const img = el('img', {
      class: 'wmc-toolbox__img',
      attrs: { alt: '', loading: 'lazy' },
    });
    img.src = 'https://www.google.com/s2/favicons?sz=64&domain=' + encodeURIComponent(item.domain || '');
    img.addEventListener('load', () => {
      img.classList.add('is-ready');
      letter.style.display = 'none';
    });
    img.addEventListener('error', () => { img.style.display = 'none'; });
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

  page.append(inner);
  host.append(page);
  return { page };
}
