/**
 * WMC 启动器 · 账户中心
 * ---------------------------------------------------------------------------
 * 能力：
 *   · 微软正版登录（设备代码流，不在本机保存密码）
 *   · 正版 ↔ 离线**随时切换**：切到离线时正版账号和令牌原样保留，点一下就切回来
 *   · 离线 4 个名字槽位：填空 / 改名 / 删除 / 一键使用
 *   · 离线皮肤：自动（同名正版玩家）→ 自定义导入贴图 → 默认
 *   · 正版资料操作：修改皮肤 / 披风 / 玩家名 / 密码 / 兑换 CDKEY（打开官网，不假装能代劳）
 */
import { el, on, applySkinHead } from './wmc-dom.js';
import { mountPortal } from './wmc-portal.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';

/* 关闭动画时长：必须 ≥ CSS 里 --wmc-slide-dur(420ms)，
   否则面板还没滑回去就被移除，看起来是「啪一下消失」 */
const CLOSE_ANIM_MS = 460;

/* ★ 第 110 轮：头部裁切改由 applySkinHead 按容器实际像素计算。
   旧的 CSS 百分比在 36px 小头像上只露出左上角一块（用户实测截图就是空白方块）。 */
function applySkinToAvatar(node, skinUrl, fallbackText) {
  node.replaceChildren();
  node.classList.remove('has-skin');
  if (skinUrl) node.classList.add('has-skin');
  applySkinHead(node, skinUrl, fallbackText || 'W');
}

export function openAccountCenter(options = {}) {
  const { bridge, onChanged } = options;
  if (!bridge) throw new Error('openAccountCenter: 缺少 bridge');

  const state = {
    account: null,
    premiumAccounts: [],
    offlineSlots: [],
    currentIndex: -1,
    phase: 'idle',          // idle | waiting
    userCode: '',
    verificationUri: '',
    busy: false,
    closed: false,
    editingSlot: -1,
  };

  const cleanups = [];
  let pollTimer = null;
  let countdownTimer = null;
  let pollErrorShown = false;

  /* ---------------------------------------------------------------- 结构 */
  const closeBtn = el('button', { class: 'wmc-ac__close', attrs: { type: 'button', 'aria-label': '关闭' } }, ['×']);

  const statusDot = el('span', { class: 'wmc-ac__dot' });
  const statusText = el('span', { class: 'wmc-ac__statusText', text: '读取中…' });
  const avatar = el('div', { class: 'wmc-ac__avatar', attrs: { 'aria-hidden': 'true' } }, ['W']);
  const capePreview = el('div', { class: 'wmc-ac__cape', attrs: { title: '披风预览' } });
  const nameEl = el('div', { class: 'wmc-ac__name', text: '冒险者' });
  const uuidEl = el('div', { class: 'wmc-ac__uuid', text: '' });
  const skinSourceEl = el('div', { class: 'wmc-ac__skinSource', text: '' });

  /* 皮肤操作菜单（正版专属） */
  const skinMenu = el('div', { class: 'wmc-ac__menu' });
  const skinMenuBtn = el('button', { class: 'wmc-ac__btn wmc-ac__btn--sm', attrs: { type: 'button' } }, ['皮肤 ▾']);

  /* 设备码区 */
  const codeBox = el('div', { class: 'wmc-ac__codeBox' });

  /* 错误区 */
  const errorBox = el('div', { class: 'wmc-ac__error' });
  const errorTitle = el('div', { class: 'wmc-ac__errorTitle', text: '' });
  const errorHintEl = el('div', { class: 'wmc-ac__errorHint', text: '' });
  errorBox.append(errorTitle, errorHintEl);

  /* 顶部主按钮 */
  const loginBtn = el('button', { class: 'wmc-ac__btn wmc-ac__btn--primary', attrs: { type: 'button' } }, ['使用微软账号登录']);
  const premiumBtn = el('button', { class: 'wmc-ac__btn wmc-ac__btn--primary', attrs: { type: 'button' } }, ['切回正版']);
  const cancelBtn = el('button', { class: 'wmc-ac__btn', attrs: { type: 'button' } }, ['取消登录']);

  /* 离线槽位区 */
  const slotGrid = el('div', { class: 'wmc-ac__slots' });

  const panel = el('div', { class: 'wmc-ac__panel' }, [
    el('div', { class: 'wmc-ac__head' }, [
      el('div', {}, [
        el('div', { class: 'wmc-ac__title', text: '账户中心' }),
        el('div', { class: 'wmc-ac__subtitle', text: '正版与离线随时切换 · 皮肤预览 · 4 个离线名字' }),
      ]),
      closeBtn,
    ]),

    /* 当前账号卡 */
    el('div', { class: 'wmc-ac__current' }, [
      avatar,
      el('div', { class: 'wmc-ac__currentInfo' }, [
        nameEl,
        uuidEl,
        el('div', { class: 'wmc-ac__status' }, [statusDot, statusText]),
        skinSourceEl,
      ]),
      capePreview,
    ]),

    codeBox,
    errorBox,

    el('div', { class: 'wmc-ac__actions' }, [loginBtn, premiumBtn, cancelBtn, skinMenuBtn, skinMenu]),

    /* 离线槽位 */
    el('div', { class: 'wmc-ac__sectionTitle', text: '离线账号（4 个名字槽位）' }),
    slotGrid,

    el('div', { class: 'wmc-ac__tip' }, [
      el('div', { text: '· 登录用微软官方设备码流程，不在本机保存微软密码。' }),
      el('div', { text: '· 切到离线不会删除正版账号，随时点「切回正版」即可。' }),
      el('div', { text: '· 离线皮肤：填的名字如果和正版玩家重名，自动用那个玩家的皮肤；也可以自己导入贴图。' }),
    ]),
  ]);

  const root = el('div', {
    class: 'wmc-ac wmc-scope',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': '账户中心' },
  }, [panel]);

  const unmount = mountPortal(root);
  void root.offsetHeight;
  root.classList.add('is-open');

  /* ---------------------------------------------------------------- 关闭 */
  function close() {
    if (state.closed) return;
    state.closed = true;
    stopTimers();
    if (state.phase === 'waiting') {
      try { bridge.accountLoginCancel?.(); } catch { /* 忽略 */ }
    }
    cleanups.forEach((fn) => fn());
    cleanups.length = 0;
    document.removeEventListener('keydown', onKey);
    root.classList.remove('is-open');
    setTimeout(unmount, CLOSE_ANIM_MS);
  }

  function stopTimers() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
  }

  function onKey(event) {
    if (event.key !== 'Escape') return;
    if (skinMenu.classList.contains('is-open')) { skinMenu.classList.remove('is-open'); return; }
    close();
  }
  document.addEventListener('keydown', onKey);
  cleanups.push(on(root, 'mousedown', (event) => {
    if (event.target === root) close();
    if (!skinMenu.contains(event.target) && event.target !== skinMenuBtn) {
      skinMenu.classList.remove('is-open');
    }
  }));
  cleanups.push(on(closeBtn, 'click', close));

  /* ---------------------------------------------------------------- 渲染：当前账号 */
  function renderAccount() {
    const acc = state.account;
    const isOnline = acc?.online === true;
    const name = acc?.name || '冒险者';

    nameEl.textContent = name;
    uuidEl.textContent = acc?.uuid ? `UUID  ${acc.uuidDashed || acc.uuid}` : '尚未选择账号';
    statusDot.className = `wmc-ac__dot${isOnline ? ' wmc-ac__dot--online' : ''}`;
    statusText.textContent = acc?.typeLabel || (isOnline ? '正版登录' : '离线登录');

    /* 皮肤来源说明（让用户知道这个皮肤是哪来的） */
    const sourceMap = {
      mojang: '皮肤来自同名正版玩家',
      custom: '皮肤来自自定义导入的贴图',
      default: isOnline ? '' : '使用默认皮肤（填一个正版玩家名字可自动套用）',
    };
    skinSourceEl.textContent = sourceMap[acc?.skinSource] || '';

    applySkinToAvatar(avatar, acc?.skinUrl, acc?.avatarGlyph || name.charAt(0).toUpperCase());

    /* 披风预览 */
    capePreview.replaceChildren();
    capePreview.style.backgroundImage = '';
    if (acc?.capeUrl) {
      capePreview.style.backgroundImage = `url("${acc.capeUrl}")`;
      capePreview.classList.add('has-cape');
    } else {
      capePreview.classList.remove('has-cape');
    }

    /* 按钮可见性 */
    const hasPremium = state.premiumAccounts.length > 0;
    loginBtn.hidden = isOnline || state.phase === 'waiting';
    premiumBtn.hidden = isOnline || !hasPremium;
    cancelBtn.hidden = state.phase !== 'waiting';
    skinMenuBtn.hidden = !isOnline;
    loginBtn.disabled = state.busy || state.phase === 'waiting';
  }

  /* ---------------------------------------------------------------- 渲染：离线槽位 */
  function renderSlots() {
    if (!state.offlineSlots.length) {
      slotGrid.replaceChildren(el('div', { class: 'wmc-ac__empty', text: '读取离线槽位…' }));
      return;
    }
    slotGrid.replaceChildren(...state.offlineSlots.map((slot) => {
      const isCurrent = slot.current === true;
      const card = el('div', {
        class: `wmc-ac__slot${isCurrent ? ' is-current' : ''}${slot.empty ? ' is-empty' : ''}`,
      });

      const slotAvatar = el('div', { class: 'wmc-ac__slotAvatar', attrs: { 'aria-hidden': 'true' } });
      applySkinToAvatar(slotAvatar, slot.skinUrl, slot.empty ? String(slot.index + 1) : slot.name.charAt(0).toUpperCase());

      const body = el('div', { class: 'wmc-ac__slotBody' }, [
        el('div', { class: 'wmc-ac__slotName', text: slot.empty ? `槽位 ${slot.index + 1} · 空` : slot.name }),
        slot.empty
          ? el('div', { class: 'wmc-ac__slotMeta', text: '点击填写名字' })
          : el('div', { class: 'wmc-ac__slotMeta', text: slot.uuidDashed || '' }),
      ]);
      if (!slot.empty && slot.skinUrl) {
        const tag = slot.skinMode === 'custom' ? '自定义皮肤'
          : (slot.source === 'mojang' ? '同名正版皮肤' : '默认皮肤');
        body.append(el('div', { class: 'wmc-ac__slotTag', text: tag }));
      }

      /* ═══════════════════════════════════════════════════════════════════
         ★ 第 100 轮修复：按钮用 data-act 标识，不再靠文字匹配
         -------------------------------------------------------------------
         病情：旧代码 `btn.textContent === '使用'` 是严格相等。
         一旦按钮文本带上任何空白/换行（浏览器渲染、模板拼接都可能引入），
         判断就失效 → act 落到最后的 else 分支 → 变成 'remove'（删除）。
         用户点「使用」看起来"没反应"，实际是走到了错误的动作上。

         用专属属性最稳：按钮自己声明要做什么，代码只读属性。
         ═══════════════════════════════════════════════════════════════════ */
      const btns = el('div', { class: 'wmc-ac__slotBtns' });
      const mkBtn = (act, text, cls = 'wmc-ac__mini') => el('button', {
        class: cls, attrs: { type: 'button', 'data-act': act }, text,
      });
      if (slot.empty) {
        btns.append(mkBtn('edit', '填写'));
      } else {
        if (!isCurrent) btns.append(mkBtn('use', '使用', 'wmc-ac__mini wmc-ac__mini--primary'));
        btns.append(mkBtn('skin', '皮肤'));
        btns.append(mkBtn('edit', '改名'));
        btns.append(mkBtn('remove', '删除', 'wmc-ac__mini wmc-ac__mini--danger'));
      }

      card.append(slotAvatar, body, btns);

      /* 事件：用 data-act 代理 */
      card.addEventListener('click', async (event) => {
        const btn = event.target.closest('button');
        /* 只认 data-act；点空白处 = 编辑（和"点整张卡"的直觉一致） */
        const act = btn?.dataset?.act || 'edit';
        if (state.busy) return;
        if (act === 'edit') return editSlot(slot);
        if (act === 'use') return useOffline(slot);
        if (act === 'skin') return openSlotSkinMenu(slot, btn);
        if (act === 'remove') return removeSlot(slot);
        return undefined;
      });
      return card;
    }));
  }

  /* ---------------------------------------------------------------- 渲染：阶段 */
  function renderPhase() {
    codeBox.classList.toggle('is-open', state.phase === 'waiting');
    renderAccount();
  }

  function showError(title, hint = '') {
    errorTitle.textContent = title;
    errorHintEl.textContent = hint;
    errorBox.classList.add('is-open');
  }

  function clearError() {
    errorBox.classList.remove('is-open');
    errorTitle.textContent = '';
    errorHintEl.textContent = '';
  }

  /* ---------------------------------------------------------------- 加载 */
  async function loadAll() {
    try {
      const [acc, list, offline] = await Promise.all([
        bridge.account?.(),
        bridge.accountList?.().catch(() => ({ accounts: [], currentId: '' })),
        bridge.accountOfflineSlots?.().catch(() => ({ slots: [], currentIndex: -1 })),
      ]);
      state.account = acc || null;
      state.premiumAccounts = (list?.accounts || []).filter((a) => a.type === 'msa');
      state.offlineSlots = offline?.slots || [];
      state.currentIndex = offline?.currentIndex ?? -1;
      renderAccount();
      renderSlots();
      renderPhase();
    } catch (error) {
      showError('读取账号失败', String(error?.message || error));
    }
  }

  /* ---------------------------------------------------------------- 离线槽位操作 */

  /* ═══════════════════════════════════════════════════════════════════════
     ★ 第 96 轮：不能用 window.prompt —— Electron 里它直接返回 null
     -----------------------------------------------------------------------
     病情（用户反馈「按了不能填写名字，没效果」）：
       Electron 出于安全考虑**没有实现 window.prompt**，调用它不会弹框，
       直接返回 null。于是 editSlot 一进来就 `if (input === null) return;`
       静默退出，用户点什么都没反应。

     window.confirm 在 Electron 里是可用的（会弹原生对话框），
     但为了体验一致，这里两个都改成自绘的内联输入条。
     ═══════════════════════════════════════════════════════════════════════ */

  /** 在面板里弹一条内联输入条（替代 prompt），返回输入值或 null */
  function askInline({ title, value = '', placeholder = '', okText = '保存' }) {
    return new Promise((resolve) => {
      const input = el('input', {
        class: 'wmc-ac__askInput',
        attrs: { type: 'text', placeholder, value, maxlength: '16' },
      });
      const okBtn = el('button', { class: 'wmc-ac__btn wmc-ac__btn--primary wmc-ac__btn--sm', attrs: { type: 'button' } }, [okText]);
      const cancelBtn = el('button', { class: 'wmc-ac__btn wmc-ac__btn--sm', attrs: { type: 'button' } }, ['取消']);

      const bar = el('div', { class: 'wmc-ac__ask' }, [
        el('div', { class: 'wmc-ac__askTitle', text: title }),
        el('div', { class: 'wmc-ac__askRow' }, [input, okBtn, cancelBtn]),
      ]);

      const finish = (result) => {
        bar.remove();
        document.removeEventListener('keydown', onKey, true);
        resolve(result);
      };
      const onKey = (event) => {
        if (event.key === 'Escape') { event.stopPropagation(); finish(null); }
        if (event.key === 'Enter') { event.stopPropagation(); finish(String(input.value).trim() || null); }
      };

      okBtn.addEventListener('click', () => finish(String(input.value).trim() || null));
      cancelBtn.addEventListener('click', () => finish(null));
      document.addEventListener('keydown', onKey, true);

      /* 插到账号卡下方（视觉上紧贴操作区） */
      panel.insertBefore(bar, panel.children[2] || null);
      input.focus();
      input.select();
    });
  }

  async function editSlot(slot) {
    const name = await askInline({
      title: slot.empty
        ? `槽位 ${slot.index + 1}：填一个玩家名（3-16 位，字母/数字/下划线/中文）`
        : `修改槽位 ${slot.index + 1} 的名字`,
      value: slot.empty ? '' : slot.name,
      placeholder: '例如 Steve',
    });
    if (!name) return;
    state.busy = true;
    try {
      await bridge.accountOfflineSave({ slot: slot.index, name });
      await loadAll();
      onChanged?.(state.account);
      toastOk('已保存', `槽位 ${slot.index + 1} = ${name}`);
    } catch (error) {
      toastErr('保存失败', String(error?.message || error));
    } finally {
      state.busy = false;
    }
  }

  async function useOffline(slot) {
    state.busy = true;
    try {
      await bridge.accountUseOffline(slot.index);
      await loadAll();
      onChanged?.(state.account);
      toastOk('已切换到离线', `${slot.name}（正版账号仍保留，可随时切回）`);
    } catch (error) {
      toastErr('切换失败', String(error?.message || error));
    } finally {
      state.busy = false;
    }
  }

  async function removeSlot(slot) {
    /* 不用 window.confirm：它会同步阻塞渲染进程，在 Electron 里体验很差。
       这里用内联确认条。 */
    const confirmed = await askInline({
      title: `确认删除槽位 ${slot.index + 1}（${slot.name}）？删除后名字要重新填`,
      value: '',
      placeholder: '输入任意内容并回车即可确认，或点取消',
      okText: '确认删除',
    });
    if (confirmed === null) return;
    state.busy = true;
    try {
      await bridge.accountOfflineRemove(slot.index);
      await loadAll();
      onChanged?.(state.account);
      toastOk('已删除', `槽位 ${slot.index + 1}`);
    } catch (error) {
      toastErr('删除失败', String(error?.message || error));
    } finally {
      state.busy = false;
    }
  }

  /* 槽位皮肤：小菜单 */
  function openSlotSkinMenu(slot, anchor) {
    const rect = anchor.getBoundingClientRect();
    const menu = el('div', {
      class: 'wmc-ac__float',
      attrs: { style: `left:${rect.left}px;top:${rect.bottom + 4}px` },
    }, [
      el('button', { class: 'wmc-ac__menuItem', attrs: { type: 'button' }, text: '导入自定义贴图…' }),
      el('button', { class: 'wmc-ac__menuItem', attrs: { type: 'button' }, text: '改用同名正版皮肤' }),
      el('button', { class: 'wmc-ac__menuItem', attrs: { type: 'button' }, text: '刷新正版皮肤查询' }),
    ]);
    mountPortal(menu);
    const remove = () => { menu.remove(); document.removeEventListener('mousedown', onDoc, true); };
    const onDoc = (e) => { if (!menu.contains(e.target)) remove(); };
    setTimeout(() => document.addEventListener('mousedown', onDoc, true), 0);

    menu.children[0].addEventListener('click', async () => {
      remove();
      state.busy = true;
      try {
        const r = await bridge.accountOfflinePickSkin(slot.index);
        if (r?.cancelled) return;
        await loadAll();
        onChanged?.(state.account);
        toastOk('皮肤已更新', `槽位 ${slot.index + 1} 使用自定义贴图`);
      } catch (error) {
        toastErr('导入失败', String(error?.message || error));
      } finally {
        state.busy = false;
      }
    });
    menu.children[1].addEventListener('click', async () => {
      remove();
      try {
        await bridge.accountOfflineClearSkin(slot.index);
        await loadAll();
        onChanged?.(state.account);
        toastOk('已切回自动', '将按名字匹配同名正版玩家的皮肤');
      } catch (error) {
        toastErr('操作失败', String(error?.message || error));
      }
    });
    menu.children[2].addEventListener('click', async () => {
      remove();
      await loadAll();
      const fresh = state.offlineSlots.find((s) => s.index === slot.index);
      toastInfo('已刷新', fresh?.source === 'mojang' ? '查到同名正版皮肤' : '没查到同名正版玩家，用默认皮肤');
    });
  }

  /* ---------------------------------------------------------------- 正版皮肤菜单 */
  function buildSkinMenu() {
    const items = [
      { label: '修改皮肤（官网）', action: 'changeSkin' },
      { label: '修改披风（官网）', action: 'changeCape' },
      { label: '修改玩家名（官网）', action: 'changeName' },
      { label: '刷新皮肤', action: 'refreshSkin' },
      { label: '保存皮肤文件', action: 'saveSkinFile' },
      { label: '修改密码（微软）', action: 'changePassword' },
      { label: '使用 CDKEY 兑换奖励', action: 'redeemCode' },
    ];
    skinMenu.replaceChildren();
    for (const item of items) {
      const btn = el('button', { class: 'wmc-ac__menuItem', attrs: { type: 'button' } }, [item.label]);
      btn.addEventListener('click', async () => {
        skinMenu.classList.remove('is-open');
        if (item.action === 'refreshSkin') {
          await loadAll();
          toastInfo('已刷新', state.account?.skinUrl ? '皮肤已重新加载' : '当前没有皮肤');
          return;
        }
        if (item.action === 'saveSkinFile') {
          const url = state.account?.skinUrl;
          if (!url) { toastErr('没有皮肤可保存', '当前账号没有解析到皮肤贴图'); return; }
          try {
            const a = document.createElement('a');
            a.href = url;
            a.download = `${state.account?.name || 'skin'}.png`;
            a.target = '_blank';
            a.click();
            toastInfo('已请求下载', '若浏览器拦截，请用「修改皮肤（官网）」自行下载');
          } catch (error) {
            toastErr('保存失败', String(error?.message || error));
          }
          return;
        }
        try {
          const r = await bridge.accountProfileAction(item.action);
          toastInfo('已打开官网', r?.note || '请在浏览器里完成操作');
        } catch (error) {
          toastErr('打开失败', String(error?.message || error));
        }
      });
      skinMenu.append(btn);
    }
  }

  /* ---------------------------------------------------------------- 微软登录 */
  async function startLogin() {
    if (state.busy) return;
    clearError();
    pollErrorShown = false;
    state.busy = true;
    state.phase = 'loading';
    renderPhase();

    let device;
    try {
      device = await bridge.accountLoginStart();
    } catch (error) {
      state.phase = 'idle';
      state.busy = false;
      showError(String(error?.message || error), error?.hint || '请检查网络能否访问 login.microsoftonline.com。');
      renderPhase();
      return;
    }

    state.phase = 'waiting';
    state.userCode = device.userCode;
    state.busy = false;
    renderPhase();

    const codeEl = el('div', { class: 'wmc-ac__code', text: device.userCode });
    const uriEl = el('div', { class: 'wmc-ac__uri', text: device.verificationUri });
    const link = el('a', {
      class: 'wmc-ac__link',
      attrs: { href: device.verificationUri, target: '_blank', rel: 'noreferrer' },
      text: '点此打开授权页面 →',
    });
    const countdownEl = el('div', { class: 'wmc-ac__countdown', text: '' });
    codeBox.replaceChildren(
      el('div', { class: 'wmc-ac__codeLabel', text: '在浏览器中打开下面的网址，输入这个代码：' }),
      codeEl, uriEl, link, countdownEl,
    );

    const deadline = Date.now() + Number(device.expiresIn || 900) * 1000;
    countdownTimer = setInterval(() => {
      const left = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
      const mm = String(Math.floor(left / 60)).padStart(2, '0');
      const ss = String(left % 60).padStart(2, '0');
      countdownEl.textContent = left > 0 ? `剩余 ${mm}:${ss}` : '设备码已过期，请重新发起';
      if (left <= 0) stopTimers();
    }, 1000);

    /* 注意：主进程已经把 poll 幂等化（同一个 device_code 只会兑换一次），
       这里每 5 秒问一次是安全的；拿到结果就停。 */
    pollTimer = setInterval(async () => {
      if (state.closed || state.phase !== 'waiting') return;
      try {
        const result = await bridge.accountLoginPoll({ userCode: state.userCode });
        if (!result?.ok) return;
        stopTimers();
        state.phase = 'idle';
        clearError();
        await loadAll();
        onChanged?.(state.account);
        toastOk('登录成功', `欢迎，${state.account?.name || ''}（已切回正版）`);
      } catch (error) {
        const code = error?.code || '';
        if (code === 'authorization_pending' || code === 'slow_down') return;
        /* 已经登录成功过就不要再弹错误（避免 AADSTS70000 那种噪音） */
        if (pollErrorShown) return;
        pollErrorShown = true;
        stopTimers();
        state.phase = 'idle';
        showError(String(error?.message || error), error?.hint || '');
        renderPhase();
      }
    }, 5000);
  }

  async function cancelLogin() {
    stopTimers();
    state.phase = 'idle';
    try { await bridge.accountLoginCancel?.(); } catch { /* 忽略 */ }
    renderPhase();
    toastInfo('已取消登录', '');
  }

  async function usePremium() {
    state.busy = true;
    try {
      await bridge.accountUsePremium();
      await loadAll();
      onChanged?.(state.account);
      toastOk('已切回正版', state.account?.name || '');
    } catch (error) {
      toastErr('切换失败', String(error?.message || error));
    } finally {
      state.busy = false;
    }
  }

  /* ---------------------------------------------------------------- 绑定 */
  buildSkinMenu();
  cleanups.push(on(loginBtn, 'click', startLogin));
  cleanups.push(on(cancelBtn, 'click', cancelLogin));
  cleanups.push(on(premiumBtn, 'click', usePremium));
  cleanups.push(on(skinMenuBtn, 'click', (event) => {
    event.stopPropagation();
    skinMenu.classList.toggle('is-open');
  }));

  loadAll();

  return { close, element: root, reload: loadAll };
}
