/**
 * WMC · 工具箱（第 217 轮，用户要求；参考 PCL2 的工具入口 + Verse 的卡片式布局）
 * ===========================================================================
 * 这里只放**不会改坏东西**的常用操作：
 *   打开目录、复制路径、查看环境信息、清理缓存。
 * 危险操作（删除版本、强制修复）不放这里，避免误触。
 * ===========================================================================
 */
import { el, qs } from './wmc-dom.js';

export function mountTools(host, { bridge } = {}) {
  if (!host) throw new Error('mountTools: 缺少宿主节点');
  const page = el('div', { class: 'wmc-page' });
  const inner = el('div', { class: 'wmc-page__inner wmc-tools' });

  const head = el('div', { class: 'wmc-tools__head' }, [
    el('div', { class: 'wmc-tools__title', text: '工具箱' }),
    el('div', { class: 'wmc-tools__sub', text: '常用维护操作，点一下就好' }),
  ]);

  const grid = el('div', { class: 'wmc-tools__grid' });

  const card = (title, desc, rows) => el('section', { class: 'wmc-tools__card' }, [
    el('div', { class: 'wmc-tools__cardTitle', text: title }),
    el('div', { class: 'wmc-tools__cardDesc', text: desc }),
    el('div', { class: 'wmc-tools__cardBody' }, rows),
  ]);

  const action = (label, onClick, primary = false) => {
    const btn = el('button', {
      class: 'wmc-btn' + (primary ? ' wmc-btn--primary' : ''),
      attrs: { type: 'button' },
      text: label,
    });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try { await onClick(); } catch { /* 忽略 */ } finally { btn.disabled = false; }
    });
    return btn;
  };

  const kv = (k, v) => el('div', { class: 'wmc-tools__kv' }, [
    el('span', { class: 'wmc-tools__k', text: k }),
    el('span', { class: 'wmc-tools__v', text: v }),
  ]);

  /* ---- 数据 ---- */
  let cfg = {};
  const infoBox = el('div', { class: 'wmc-tools__info' });

  const refreshInfo = async () => {
    infoBox.replaceChildren();
    let sys = {};
    let java = [];
    try { cfg = (await bridge.configGet()) || {}; } catch { cfg = {}; }
    try { sys = (await bridge.systemInfo()) || {}; } catch { sys = {}; }
    try { java = (await bridge.javaList(false)) || []; } catch { java = []; }

    infoBox.append(
      kv('游戏目录', String(cfg.gameDir || '未设置')),
      kv('内存上限', cfg.maxMemoryMb ? `${cfg.maxMemoryMb} MB` : '自动'),
      kv('Java', java.length ? `${java[0].version || ''} ${java[0].path || ''}`.trim() : '未检测到'),
      kv('系统内存', sys.totalMemMb ? `${Math.round(sys.totalMemMb)} MB` : '未知'),
    );
    return cfg;
  };

  const copy = async (text) => {
    try { await navigator.clipboard.writeText(String(text || '')); } catch { /* 忽略 */ }
  };

  /* ---- 卡片 ---- */
  grid.append(
    card('目录', '打开常用文件夹，免去手动翻磁盘。', [
      el('div', { class: 'wmc-tools__row' }, [
        action('打开游戏目录', async () => {
          const c = await refreshInfo();
          if (c && c.gameDir) await bridge.openPath({ path: c.gameDir });
        }, true),
        action('打开版本目录', async () => {
          const c = await refreshInfo();
          if (c && c.gameDir) await bridge.openPath({ path: c.gameDir + '/versions' });
        }),
      ]),
    ]),
    card('环境', '启动器识别到的信息，排查问题时先看这里。', [
      infoBox,
      el('div', { class: 'wmc-tools__row' }, [
        action('刷新', refreshInfo),
        action('复制信息', async () => {
          const text = [...infoBox.querySelectorAll('.wmc-tools__kv')]
            .map((n) => n.textContent.replace(/\s+/g, ' ').trim()).join('\n');
          await copy(text);
        }),
      ]),
    ]),
    card('维护', '清理后下次启动会重新生成，不影响存档。', [
      el('div', { class: 'wmc-tools__row' }, [
        action('清理图标缓存', async () => {
          try { await bridge.cacheClear && await bridge.cacheClear(); } catch { /* 忽略 */ }
        }),
      ]),
      el('div', { class: 'wmc-tools__hint', text: '只清理缓存文件，不会动游戏本体和存档。' }),
    ]),
  );

  inner.append(head, grid);
  page.append(inner);
  host.append(page);
  refreshInfo();
  return { page };
}
