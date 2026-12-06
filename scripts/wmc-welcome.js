/**
 * WMC · 首次启动欢迎页
 * ===========================================================================
 * 只在第一次打开时出现一次，讲两件事：
 *   ① 这是个什么东西（介绍）
 *   ② 它守着什么规矩（原则）
 *
 * 判定用 localStorage：'wmc-welcomed' = '1'。
 * 不用后端配置，是因为不同电脑上的「第一次」本来就该各算各的。
 * ===========================================================================
 */
import { el, on } from './wmc-dom.js';
import { mountPortal } from './wmc-portal.js';

const KEY = 'wmc-welcomed';

const INTRO = [
  'WMC 是一个开源的 Minecraft 启动器。',
  '它把「找到版本 → 补齐依赖 → 选好 Java → 点一下开始」这一串事压成一次点击，',
  '把下载、模组、整合包、存档、联机收在同一张台面上。',
];

const PRINCIPLES = [
  {
    title: '不打扰',
    body: '不弹广告、不推会员、不写注册表、不改你的系统环境。装在哪就在哪，卸载删目录就干净。',
  },
  {
    title: '只用标准方式启动',
    body: '只用 Node 的 spawn 拉起 Java，不做 bat 套壳、不动系统 TEMP。深度内存优化需要管理员权限，只在你手动点击时弹 UAC，不会静默提权。',
  },
  {
    title: '透明',
    body: '全程开源，下载来源写在设置里，改了什么都能查。没有暗箱里的静默请求。',
  },
  {
    title: '数据留在本机',
    body: '账号令牌用系统加密存在本机，游戏文件在你指定的目录，不上传任何使用数据。',
  },
  {
    title: '快是基本要求',
    body: '多线程分块下载把 170MB 从一小时压到一分半；打开设置不等磁盘扫描。慢就是没做好。',
  },
];

const FOOT = '这些不是宣传语，是写代码时守的底线。守不住的地方，可以直接在「反馈与建议」里骂。';

function renderIntro(container) {
  container.replaceChildren(
    ...INTRO.map((line) => el('div', { class: 'wmc-welcome__p', text: line })),
  );
}

function renderPrinciples(container) {
  container.replaceChildren(
    ...PRINCIPLES.map((p) =>
      el('div', { class: 'wmc-welcome__rule' }, [
        el('div', { class: 'wmc-welcome__ruleTitle', text: p.title }),
        el('div', { class: 'wmc-welcome__ruleBody', text: p.body }),
      ]),
    ),
    el('div', { class: 'wmc-welcome__foot', text: FOOT }),
  );
}

export function maybeShowWelcome() {
  let seen = '';
  try {
    seen = localStorage.getItem(KEY) || '';
  } catch {
    return;
  }
  if (seen === '1') return;
  if (document.querySelector('.wmc-welcome')) return;

  const body = el('div', { class: 'wmc-welcome__body' });
  const tabIntro = el('button', {
    class: 'wmc-welcome__tab is-on',
    attrs: { type: 'button' },
    text: '介绍',
  });
  const tabRules = el('button', {
    class: 'wmc-welcome__tab',
    attrs: { type: 'button' },
    text: '我们的原则',
  });

  const setTab = (which) => {
    tabIntro.classList.toggle('is-on', which === 'intro');
    tabRules.classList.toggle('is-on', which === 'rules');
    if (which === 'intro') renderIntro(body);
    else renderPrinciples(body);
    body.scrollTop = 0;
  };

  on(tabIntro, 'click', () => setTab('intro'));
  on(tabRules, 'click', () => setTab('rules'));
  setTab('intro');

  const btn = el('button', {
    class: 'wmc-welcome__btn',
    attrs: { type: 'button' },
    text: '知道啦，开始用',
  });

  const close = () => {
    wrap.classList.remove('is-open');
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      /* 存不下就下次再弹，不影响使用 */
    }
    setTimeout(() => unmount?.(), 200);
  };
  on(btn, 'click', close);

  const panel = el('div', { class: 'wmc-welcome__panel' }, [
    el('div', { class: 'wmc-welcome__brand' }, [
      el('div', { class: 'wmc-welcome__mark', text: 'WMC' }),
      el('div', { class: 'wmc-welcome__sub', text: 'Minecraft 启动器 · 第一次见' }),
    ]),
    el('div', { class: 'wmc-welcome__tabs' }, [tabIntro, tabRules]),
    body,
    el('div', { class: 'wmc-welcome__actions' }, [btn]),
  ]);

  const wrap = el('div', { class: 'wmc-welcome' }, [
    el('div', { class: 'wmc-welcome__backdrop' }),
    panel,
  ]);

  const unmount = mountPortal(wrap);
  requestAnimationFrame(() => wrap.classList.add('is-open'));
}

/** 调试用：重新看一次 */
export function resetWelcome() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* 忽略 */
  }
}
