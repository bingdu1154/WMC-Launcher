/**
 * WMC 启动器 · 账户中心页
 * ---------------------------------------------------------------------------
 * 账户中心本身是一个**弹窗**（scripts/wmc-account.js 的 openAccountCenter），
 * 原来点左侧「账户中心」只看到一张「任务 5 待开发」的占位卡。
 *
 * 这一页做两件事：
 *   1) 把「当前账号」摊开给用户看（名字 / 类型 / 皮肤 / 离线槽位占用）
 *      —— 数据全部来自 bridge，不编造；
 *   2) 给一个明确的入口按钮，点开那个弹窗去做登录 / 切换 / 改皮肤。
 *
 * 不碰 main/，不碰 preload，只读现成的 bridge 能力。
 */
import { el, on, qs, applySkinHead } from './wmc-dom.js';
import { openAccountCenter } from './wmc-account.js';
import { t, onLocaleChange } from './i18n.js';

/** 把 bridge.account() 的返回值翻译成页面能直接展示的行 */
function describeAccount(account) {
  if (!account) {
    return {
      name: t('acp.notLoggedIn'),
      type: t('acp.noAccount'),
      online: false,
      glyph: 'W',
      rows: [],
    };
  }
  const online = account.online === true || account.type === 'msa';
  return {
    name: account.name || t('acp.adventurer'),
    type: account.typeLabel || (online ? t('acp.premiumLogin') : t('acp.offlineLogin')),
    online,
    glyph: account.avatarGlyph || String(account.name || 'W').charAt(0).toUpperCase(),
    skinUrl: account.skinUrl || null,
    rows: [
      { key: t('acp.accountType'), value: account.typeLabel || (online ? t('acp.premiumLogin') : t('acp.offlineLogin')) },
      { key: t('acp.skinModel'), value: account.skinModel === 'slim' ? t('acp.skinSlim') : t('acp.skinClassic') },
      /* UUID 是长串，让它独占一整行，读得全 */
      { key: 'UUID', value: account.uuidDashed || account.uuid || '—', mono: true, wide: true },
      { key: t('acp.skinSource'), value: account.skinUrl ? t('acp.skinFromOfficial') : t('acp.skinDefault') },
      {
        key: t('acp.loginState'),
        value: account.needsRelogin ? t('acp.loginExpired') : (online ? t('acp.online') : t('acp.offlineReady')),
      },
    ],
  };
}

export async function mountAccountPage(host, { bridge } = {}) {
  if (!host) throw new Error('mountAccountPage: 缺少宿主节点');
  if (!bridge) throw new Error('mountAccountPage: 缺少 bridge');

  const cleanups = [];

  const root = el('div', { class: 'wmc-acp' });
  host.replaceChildren(root);

  /* ---------------- 骨架 ---------------- */
  const avatar = el('div', { class: 'wmc-acp__avatar', attrs: { 'aria-hidden': 'true' } }, ['W']);
  const nameEl = el('div', { class: 'wmc-acp__name', text: t('acp.loading') });
  const typeEl = el('div', { class: 'wmc-acp__type', text: '' });
  const dot = el('span', { class: 'wmc-acp__dot' });

  const openBtn = el('button', {
    class: 'wmc-btn wmc-btn--primary',
    attrs: { type: 'button' },
    text: t('acp.manageAccount'),
  });

  const rowsBox = el('div', { class: 'wmc-acp__rows' });
  const slotsBox = el('div', { class: 'wmc-acp__slots' });

  const card = el('section', { class: 'wmc-acp__card' }, [
    el('div', { class: 'wmc-acp__hero' }, [
      avatar,
      el('div', { class: 'wmc-acp__heroBody' }, [
        nameEl,
        el('div', { class: 'wmc-acp__state' }, [dot, typeEl]),
      ]),
      openBtn,
    ]),
    rowsBox,
  ]);

  const slotsTitle = el('span', { class: 'wmc-acp__cardTitle', text: t('acp.offlineSlots') });
  const slotsHint = el('span', { class: 'wmc-acp__cardHint', text: t('acp.offlineSlotsHint') });
  const manageBtn = el('button', {
    class: 'wmc-btn wmc-btn--ghost wmc-btn--sm',
    attrs: { type: 'button', 'data-wmc-acp-manage': '' },
    text: t('acp.manage'),
  });

  const slotsCard = el('section', { class: 'wmc-acp__card' }, [
    el('header', { class: 'wmc-acp__cardHd' }, [slotsTitle, slotsHint, manageBtn]),
    slotsBox,
  ]);

  root.append(card, slotsCard);

  /** 切语言时原地更新这些静态文案（不重建 DOM，避免丢焦点） */
  function renderStatic() {
    openBtn.textContent = t('acp.manageAccount');
    slotsTitle.textContent = t('acp.offlineSlots');
    slotsHint.textContent = t('acp.offlineSlotsHint');
    manageBtn.textContent = t('acp.manage');
  }

  /* ---------------- 打开弹窗 ---------------- */
  function openCenter() {
    openAccountCenter({
      bridge,
      onChanged: () => { refresh(); },
    });
  }
  cleanups.push(on(openBtn, 'click', openCenter));
  cleanups.push(on(qs(root, '[data-wmc-acp-manage]'), 'click', openCenter));

  /* ---------------- 取数并渲染 ---------------- */
  async function refresh() {
    let account = null;
    let slots = [];
    try {
      account = await bridge.account();
    } catch (error) {
      nameEl.textContent = t('acp.readFailed');
      typeEl.textContent = String(error?.message || error);
      return;
    }
    /* 离线槽位：主进程返回 { slots: [...] }；mock 可能直接给数组。
       接不上就跳过整块，不假装有 4 个空槽。 */
    try {
      const raw = await bridge.accountOfflineSlots?.();
      if (Array.isArray(raw)) slots = raw;
      else if (Array.isArray(raw?.slots)) slots = raw.slots;
      else if (Array.isArray(raw?.items)) slots = raw.items;
      else slots = [];
    } catch {
      slots = [];
    }

    const info = describeAccount(account);
    nameEl.textContent = info.name;
    typeEl.textContent = info.type;
    dot.classList.toggle('is-online', info.online);
    applySkinHead(avatar, info.skinUrl, info.glyph);
    /* has-skin 让头像铺满：applySkinHead 只负责算裁切，铺满由 CSS 控制 */
    avatar.classList.toggle('has-skin', !!info.skinUrl);

    rowsBox.replaceChildren(...info.rows.map((row) => el('div', {
      class: 'wmc-acp__row' + (row.wide ? ' wmc-acp__row--wide' : ''),
    }, [
      el('span', { class: 'wmc-acp__rowKey', text: row.key }),
      el('span', {
        class: `wmc-acp__rowVal${row.mono ? ' wmc-acp__rowVal--mono' : ''}`,
        text: row.value,
      }),
    ])));

    if (!slots.length) {
      slotsBox.replaceChildren(el('div', {
        class: 'wmc-acp__empty',
        text: t('acp.noSlots'),
      }));
    } else {
      slotsBox.replaceChildren(...slots.map((slot, index) => {
        const used = slot?.empty === false || (slot?.empty === undefined && !!slot?.name);
        const node = el('div', {
          class: 'wmc-acp__slot' + (used ? ' is-used' : '') + (slot?.current ? ' is-current' : ''),
        }, [
          el('span', { class: 'wmc-acp__slotIndex', text: String(index + 1) }),
          el('span', { class: 'wmc-acp__slotMain' }, [
            el('span', { class: 'wmc-acp__slotName', text: used ? slot.name : t('acp.emptySlot') }),
            el('span', {
              class: 'wmc-acp__slotHint',
              text: used
                ? (slot.typeLabel || t('acp.offlineLogin'))
                : t('acp.slotHint'),
            }),
          ]),
          slot?.current ? el('span', { class: 'wmc-acp__slotTag', text: t('acp.inUse') }) : null,
          el('span', { class: 'wmc-acp__slotArrow', text: used ? '›' : '+' }),
        ]);
        cleanups.push(on(node, 'click', openCenter));
        return node;
      }));
    }
  }

  await refresh();

  /* 语言切换后重绘本页（文案都来自 t()） */
  cleanups.push(onLocaleChange(() => { renderStatic(); refresh(); }));

  return () => {
    for (const fn of cleanups.splice(0)) fn();
    root.remove();
  };
}
