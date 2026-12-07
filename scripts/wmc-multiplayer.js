/**
 * WMC · 联机（陶瓦联机 Terracotta）
 * ===========================================================================
 * ★ 第 137 轮（用户要求）：联机页面
 *
 * ── 许可声明（AGPL 例外条款第 2 条要求）──────────────────────────────────────
 * 本页面通过**本地 HTTP API** 与未经修改的 Terracotta 交互，
 * 不打包、不链接其二进制，并在页面底部显著标注其版权信息。
 *
 * ── 状态机（对照 src/controller/api.rs:11-80）────────────────────────────────
 *   waiting         待机 —— 显示「创建房间 / 加入房间」
 *   host-scanning   房主正在扫描本机 MC 端口
 *                   → 还没有开启的游戏，请先开启后再来
 *   host-starting   正在建房间
 *   host-ok         房间就绪 —— 显示邀请码与成员
 *   guest-connecting / guest-starting  连接中
 *   guest-ok        加入成功 —— 显示直连地址与成员
 *   exception       异常（type 0-5，各有中文说明）
 * ===========================================================================
 */
import { el, on } from './wmc-dom.js';
import { toastOk, toastErr, toastInfo } from './wmc-toast.js';

const POLL_MS = 600;

/** 异常类型 → 中文（对照 api.rs:71-78） */
const EXCEPTION_TEXT = {
  0: '无法连接房主（房间已关闭，或网络不稳定）',
  1: '和房主的连接断开了',
  2: '加入方的联机组件崩溃了',
  3: '房主的联机组件崩溃了',
  4: '房主的游戏服务器失联（可能退出了存档，房间已关闭）',
  5: '联机协议出错（可以向陶瓦联机反馈这个问题）',
};

const TERRACOTTA_HOME = 'https://github.com/burningtnt/Terracotta';

/**
 * 挂载联机页
 * @param {HTMLElement} host
 * @param {{bridge?:object}} options
 */
export function mountMultiplayer(host, options = {}) {
  const tc = (options.bridge && options.bridge.terracotta)
    || (typeof window !== 'undefined' && window.wmc ? window.wmc.terracotta : null);

  const state = {
    phase: 'loading',     // loading | no-exe | stopped | starting | live | error
    stateName: '',        // waiting / host-scanning / ...
    index: 0,
    room: '',
    profiles: [],
    directUrl: '',
    difficulty: '',
    errorText: '',
    exePath: '',
    meta: null,
    busy: false,
    myName: '',
    joinCode: '',
    lastReason: '',
    /* ---- 核心下载（第 138 轮） ---- */
    downloading: false,
    dlProgress: 0,
    dlMessage: '',
    dlVersion: '',
  };

  const root = el('div', { class: 'wmc-mp' });
  host.replaceChildren(root);

  let pollTimer = null;
  let disposed = false;

  /* ══════════════════════════════════════════════════════ 渲染 ══════════ */

  function card(title, subtitle, children) {
    return el('section', { class: 'wmc-mp__card' }, [
      el('div', { class: 'wmc-mp__cardHead' }, [
        el('div', { class: 'wmc-mp__cardTitle', text: title }),
        subtitle ? el('div', { class: 'wmc-mp__cardSub', text: subtitle }) : null,
      ].filter(Boolean)),
      el('div', { class: 'wmc-mp__cardBody' }, children.filter(Boolean)),
    ]);
  }

  function btn(text, variant = '') {
    const b = el('button', {
      class: `wmc-mp__btn${variant ? ` wmc-mp__btn--${variant}` : ''}`,
      attrs: { type: 'button' },
      text,
    });
    if (state.busy) b.disabled = true;
    return b;
  }

  function chip(text, tone = '') {
    return el('span', { class: `wmc-mp__chip${tone ? ` wmc-mp__chip--${tone}` : ''}`, text });
  }

  /* ---- 状态条 ---- */
  function renderStatus() {
    const map = {
      loading: ['正在检测陶瓦联机…', 'idle'],
      'no-exe': ['还没配置陶瓦联机核心', 'warn'],
      unsupported: ['当前设备暂不支持联机', 'warn'],
      stopped: ['陶瓦联机没有在运行', 'idle'],
      starting: ['正在启动陶瓦联机…', 'busy'],
      live: ['陶瓦联机已连接', 'ok'],
      error: ['出错了', 'warn'],
    };
    const [text, tone] = map[state.phase] || ['未知状态', 'idle'];
    const meta = state.meta ? ` · v${state.meta.version || '?'}` : '';
    return el('div', { class: 'wmc-mp__status' }, [
      el('span', { class: `wmc-mp__dot wmc-mp__dot--${tone}` }),
      el('span', { class: 'wmc-mp__statusText', text: text + meta }),
      state.exePath ? el('span', { class: 'wmc-mp__statusPath', text: state.exePath }) : null,
    ].filter(Boolean));
  }

  /* ---- 没装 / 找不到 ---- */
  function renderNoExe() {
    /* ═══ 方式一：我已经有核心（手动选择） ═══════════════════════════════ */
    const pickBtn = btn('选择陶瓦联机核心', 'primary');
    on(pickBtn, 'click', async () => {
      try {
        const r = await tc.pick();
        if (r?.cancelled) return;
        if (r?.ok && r.found) {
          toastOk('已设置陶瓦联机核心', r.path || '');
          state.exePath = r.path || '';
          state.phase = 'stopped';
          render();
        } else {
          toastErr('这个文件用不了', '必须要选陶瓦联机的核心程序（terracotta.exe）');
        }
      } catch (error) {
        toastErr('选择失败', String(error?.message || error).slice(0, 80));
      }
    });

    const pathInput = el('input', {
      class: 'wmc-mp__input',
      attrs: {
        type: 'text',
        placeholder: '也可以直接粘贴核心路径，如 D:\\工具\\terracotta.exe',
        value: state.exePath || '',
      },
    });
    const saveBtn = btn('使用这个路径');
    on(saveBtn, 'click', async () => {
      const v = String(pathInput.value || '').trim();
      if (!v) return;
      try {
        const r = await tc.setPath(v);
        if (r?.found) {
          toastOk('已设置陶瓦联机核心', v);
          state.exePath = v;
          state.phase = 'stopped';
          render();
        } else {
          toastErr('这个路径下没有可执行文件', v);
        }
      } catch (error) {
        toastErr('设置失败', String(error?.message || error).slice(0, 80));
      }
    });

    const haveIt = card('我已经有陶瓦联机核心', '选你本机上的 terracotta.exe，启动器直接用', [
      el('div', { class: 'wmc-mp__row' }, [pickBtn]),
      el('div', { class: 'wmc-mp__row' }, [pathInput, saveBtn]),
      el('div', { class: 'wmc-mp__hint', text: '支持官方发布包里那个长名字的 exe（terracotta-版本-windows-x86_64.exe），不一定要改名。' }),
    ]);

    /* ═══ 方式二：启动器远程下载 + 自动配置 ══════════════════════════════ */
    const dlBtn = btn(state.busy || state.downloading ? '正在下载…' : '远程下载并自动配置', 'primary');
    if (state.downloading) dlBtn.disabled = true;
    on(dlBtn, 'click', () => downloadCore());

    /* 进度条 */
    const bar = el('div', { class: 'wmc-mp__dlBarWrap' }, [
      el('div', {
        class: 'wmc-mp__dlBar',
        attrs: { style: `width:${Math.round((state.dlProgress || 0) * 100)}%` },
      }),
    ]);
    const dlStatus = el('div', { class: 'wmc-mp__dlStatus' }, [
      el('span', { text: state.dlMessage || '点下面的按钮，启动器会下载官方发布的陶瓦联机并自动放好位置' }),
    ]);

    const srcRow = el('div', { class: 'wmc-mp__srcRow' }, [
      el('span', { class: 'wmc-mp__kv', text: '下载源：' }),
      el('span', { class: 'wmc-mp__chip', text: 'GitHub / Gitee 自动选择' }),
      state.dlVersion ? el('span', { class: 'wmc-mp__chip wmc-mp__chip--gold', text: `v${state.dlVersion}` }) : null,
    ].filter(Boolean));

    const dlHint = el('div', { class: 'wmc-mp__hint' }, [
      el('div', { text: '会自动做这些事：' }),
      el('div', { class: 'wmc-mp__steps' }, [
        el('div', { text: '· 查官方 Releases 最新版（GitHub 慢就自动换 Gitee 镜像）' }),
        el('div', { text: '· 下载 windows-x86_64 发布包（含 VC++ 运行库，不会因为缺 DLL 启动失败）' }),
        el('div', { text: '· 解压到启动器的用户数据目录，然后把路径配好' }),
      ]),
    ]);

    const downloadCard = card('让启动器帮我下载', '不用自己找文件，下完自动配好', [
      srcRow,
      el('div', { class: 'wmc-mp__row' }, [dlBtn]),
      state.downloading || state.dlProgress > 0 ? bar : null,
      dlStatus,
      dlHint,
    ].filter(Boolean));

    /* ═══ 兜底：去官网自己下 ═══════════════════════════════════════════ */
    const dlLink = el('a', {
      class: 'wmc-mp__link',
      attrs: { href: `${TERRACOTTA_HOME}/releases`, target: '_blank', rel: 'noreferrer noopener' },
      text: '或者到 GitHub Releases 自己下载 ↗',
    });

    return el('div', {}, [
      el('div', { class: 'wmc-mp__grid' }, [haveIt, downloadCard]),
      el('div', { class: 'wmc-mp__row wmc-mp__row--foot' }, [dlLink]),
    ]);
  }

  /* ---- 没运行 ---- */
  function renderStopped() {
    const startBtn = btn('启动陶瓦联机', 'primary');
    on(startBtn, 'click', () => ensureRunning());

    return card('陶瓦联机没有在运行', '启动后才能创建或加入房间', [
      el('div', { class: 'wmc-mp__row' }, [startBtn]),
      el('div', { class: 'wmc-mp__hint', text: '启动器会用它自带的 --hmcl 集成模式启动，端口由系统自动分配，只监听本机。' }),
    ]);
  }

  /* ---- 待机：创建 / 加入 ---- */
  function renderWaiting() {
    const nameInput = el('input', {
      class: 'wmc-mp__input',
      attrs: { type: 'text', placeholder: '你的显示名（可留空）', value: state.myName || '' },
    });
    on(nameInput, 'input', () => { state.myName = nameInput.value; });

    const createBtn = btn('创建房间', 'primary');
    on(createBtn, 'click', () => hostRoom());

    const codeInput = el('input', {
      class: 'wmc-mp__input',
      attrs: { type: 'text', placeholder: 'U/XXXX-XXXX-XXXX-XXXX', value: state.joinCode || '' },
    });
    on(codeInput, 'input', () => { state.joinCode = codeInput.value; });

    const joinBtn = btn('加入房间');
    on(joinBtn, 'click', () => joinRoom());

    const copyName = el('div', { class: 'wmc-mp__row' }, [nameInput]);
    const pasteBtn = btn('粘贴');
    on(pasteBtn, 'click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) { codeInput.value = String(text).trim(); state.joinCode = codeInput.value; }
      } catch { toastInfo('读不到剪贴板', '请手动粘贴'); }
    });

    const left = card('创建房间', '你当房主，朋友用邀请码连过来', [
      copyName,
      el('div', { class: 'wmc-mp__row' }, [createBtn]),
      el('div', { class: 'wmc-mp__hint', text: '创建前请先在游戏里进入存档，并「对局域网开放」。' }),
    ]);

    const right = card('加入房间', '输入朋友给你的邀请码', [
      el('div', { class: 'wmc-mp__row' }, [codeInput, pasteBtn]),
      el('div', { class: 'wmc-mp__row' }, [joinBtn]),
      el('div', { class: 'wmc-mp__hint', text: '加入成功后，多人游戏列表里会出现「陶瓦联机大厅」。' }),
    ]);

    return el('div', { class: 'wmc-mp__grid' }, [left, right]);
  }

  /* ---- 房主正在扫描：没开游戏 ---- */
  function renderHostScanning() {
    const cancelBtn = btn('返回大厅');
    on(cancelBtn, 'click', () => backToIdle());

    return card('还没有开启的游戏，请先开启后再来', '陶瓦联机正在等你把游戏开放到局域网', [
      el('div', { class: 'wmc-mp__alert' }, [
        el('div', { class: 'wmc-mp__alertTitle', text: '还没有开启的游戏，请先开启后再来' }),
        el('div', { class: 'wmc-mp__alertBody', text: '它正在本机扫描 Minecraft 局域网端口，现在什么都没扫到。' }),
      ]),
      el('div', { class: 'wmc-mp__steps wmc-mp__steps--block' }, [
        el('div', { text: '1. 启动游戏，进入任意一个存档' }),
        el('div', { text: '2. 按 Esc → 点「对局域网开放」' }),
        el('div', { text: '3. 回到这里，房间会自动创建好' }),
      ]),
      el('div', { class: 'wmc-mp__row' }, [cancelBtn]),
    ]);
  }

  /* ---- 建房中 / 连接中 ---- */
  function renderBusyState(text, sub) {
    const cancelBtn = btn('取消');
    on(cancelBtn, 'click', () => backToIdle());
    return card(text, sub, [
      el('div', { class: 'wmc-mp__spinner' }),
      el('div', { class: 'wmc-mp__row' }, [cancelBtn]),
    ]);
  }

  /* ---- 房间就绪 ---- */
  function renderRoom() {
    const isGuest = state.stateName === 'guest-ok';
    const roomText = state.room || '';

    const copyBtn = btn('复制邀请码', 'primary');
    on(copyBtn, 'click', async () => {
      try {
        await navigator.clipboard.writeText(roomText);
        toastOk('已复制邀请码', roomText);
      } catch { toastErr('复制失败', '请手动选中复制'); }
    });

    const backBtn = btn('返回大厅');
    on(backBtn, 'click', () => backToIdle());

    const leaveBtn = btn('关闭联机');
    on(leaveBtn, 'click', async () => {
      await backToIdle();
      try { await tc.shutdown(); } catch { /* 忽略 */ }
      state.phase = 'stopped';
      render();
    });

    const memberList = el('div', { class: 'wmc-mp__members' },
      (state.profiles || []).map((p) => el('div', { class: 'wmc-mp__member' }, [
        el('span', { class: 'wmc-mp__memberName', text: p.name || '(匿名)' }),
        chip(p.kind === 'HOST' ? '房主' : (p.kind === 'LOCAL' ? '本机' : '加入者'),
          p.kind === 'HOST' ? 'gold' : ''),
      ])));

    /* 房主需要把邀请码发出去；加入方已经进房了，官方 guest-ok 也不回 room，
       所以加入方这边只显示「已连上房主」的状态，不摆一个假的房间码。 */
    const parts = [];
    if (isGuest) {
      parts.push(el('div', { class: 'wmc-mp__roomBox wmc-mp__roomBox--ok' }, [
        el('div', { class: 'wmc-mp__roomLabel', text: '连接状态' }),
        el('div', { class: 'wmc-mp__roomState', text: '已连上房主，可以进游戏了' }),
      ]));
      parts.push(el('div', { class: 'wmc-mp__row' }, [backBtn, leaveBtn]));
    } else {
      parts.push(el('div', { class: 'wmc-mp__roomBox' }, [
        el('div', { class: 'wmc-mp__roomLabel', text: '邀请码' }),
        el('div', { class: 'wmc-mp__roomCode', text: roomText || '(等待中)' }),
      ]));
      parts.push(el('div', { class: 'wmc-mp__row' }, [copyBtn, backBtn, leaveBtn]));
    }

    if (isGuest) {
      parts.push(el('div', { class: 'wmc-mp__hint' }, [
        el('div', { text: '已经在房间里了。进入游戏 → 多人游戏，列表里会出现「陶瓦联机大厅」，双击即可进入。' }),
        state.directUrl
          ? el('div', { class: 'wmc-mp__row' }, [
            el('span', { class: 'wmc-mp__kv', text: '备用直连地址：' }),
            el('code', { class: 'wmc-mp__code', text: state.directUrl }),
          ])
          : null,
      ].filter(Boolean)));
    } else {
      parts.push(el('div', { class: 'wmc-mp__hint', text: '把这个邀请码发给朋友，他们在「加入房间」里填上就能连过来。' }));
    }

    parts.push(el('div', { class: 'wmc-mp__sectionLabel', text: `房间成员（${(state.profiles || []).length}）` }));
    parts.push(memberList);

    return card(isGuest ? '已加入房间' : '房间已创建', isGuest ? '在游戏里直接进多人游戏即可' : '等待朋友加入', parts);
  }

  /* ---- 异常 ---- */
  function renderException() {
    const text = EXCEPTION_TEXT[state.errorText] || '未知异常';
    const backBtn = btn('返回大厅', 'primary');
    on(backBtn, 'click', () => backToIdle());

    return card('联机出错了', '', [
      el('div', { class: 'wmc-mp__alert wmc-mp__alert--err' }, [
        el('div', { class: 'wmc-mp__alertTitle', text: text }),
        el('div', { class: 'wmc-mp__alertBody', text: `错误代码 ${state.errorText}` }),
      ]),
      el('div', { class: 'wmc-mp__row' }, [backBtn]),
    ]);
  }

  /* ---- 版权声明（AGPL 例外条款要求：显著位置） ---- */
  function renderCredit() {
    return el('div', { class: 'wmc-mp__credit' }, [
      el('div', { class: 'wmc-mp__creditMain' }, [
        el('span', { text: '联机功能由 ' }),
        el('a', {
          class: 'wmc-mp__link',
          attrs: { href: TERRACOTTA_HOME, target: '_blank', rel: 'noreferrer noopener' },
          text: 'Terracotta | 陶瓦联机',
        }),
        el('span', { text: ' 提供' }),
      ]),
      el('div', {
        class: 'wmc-mp__creditSub',
        text: 'Copyright © burningtnt 与 Terracotta 贡献者 · 以 GNU AGPL v3.0 or later 授权 · 本启动器仅通过其本地 HTTP API 交互，未打包也未修改其二进制',
      }),
    ]);
  }

  /* ══════════════════════════════════════════════════════ 渲染分发 ══════ */

  function render() {
    if (disposed) return;
    const children = [
      el('header', { class: 'wmc-mp__head' }, [
        el('div', {}, [
          el('div', { class: 'wmc-mp__title', text: '联机大厅' }),
          el('div', { class: 'wmc-mp__subtitle', text: '基于陶瓦联机 · 房间码直连，不用配端口映射' }),
        ]),
        el('div', { class: 'wmc-mp__summary' }, [renderStatus()]),
      ]),
    ];

    switch (state.phase) {
      case 'loading':
        children.push(card('正在检测…', '', [el('div', { class: 'wmc-mp__spinner' })]));
        break;
      case 'no-exe':
        children.push(renderNoExe());
        break;
      case 'unsupported':
        children.push(card('安卓版联机暂不可用', '这一版先把启动、下载、登录修好，联机核心会在后续版本接入', [
          el('div', { class: 'wmc-mp__alert wmc-mp__alert--warn' }, [
            el('div', { class: 'wmc-mp__alertTitle', text: state.lastReason || '联机核心在这台设备上会原生崩溃，已临时停用' }),
            el('div', { class: 'wmc-mp__alertBody', text: '电脑版联机不受影响；安卓端可以先用局域网直连，或在电脑上建房后再让手机加入。' }),
          ]),
        ]));
        break;
      case 'stopped':
        children.push(renderStopped());
        break;
      case 'starting':
        children.push(card('正在启动陶瓦联机…', '', [el('div', { class: 'wmc-mp__spinner' })]));
        break;
      case 'error':
        children.push(card('出错了', '', [
          el('div', { class: 'wmc-mp__alert wmc-mp__alert--err' }, [
            el('div', { class: 'wmc-mp__alertTitle', text: state.lastReason || '未知错误' }),
          ]),
          el('div', { class: 'wmc-mp__row' }, [(() => {
            const b = btn('重试', 'primary');
            on(b, 'click', () => ensureRunning());
            return b;
          })()]),
        ]));
        break;
      case 'live':
      default:
        switch (state.stateName) {
          case 'waiting': children.push(renderWaiting()); break;
          case 'host-scanning': children.push(renderHostScanning()); break;
          case 'host-starting': children.push(renderBusyState('正在创建房间…', '马上就好')); break;
          case 'host-ok': children.push(renderRoom()); break;
          case 'guest-connecting': children.push(renderBusyState('正在连接房主…', '这一步可能需要几秒')); break;
          case 'guest-starting':
            children.push(renderBusyState('正在加入房间…', state.difficulty ? `NAT 连接难度：${state.difficulty}` : ''));
            break;
          case 'guest-ok': children.push(renderRoom()); break;
          case 'exception': children.push(renderException()); break;
          default:
            children.push(card('未知状态', state.stateName || '', [
              el('div', { class: 'wmc-mp__hint', text: '没认出陶瓦联机返回的状态，可能版本不匹配。' }),
            ]));
        }
    }

    children.push(renderCredit());
    root.replaceChildren(...children.filter(Boolean));
  }

  /* ══════════════════════════════════════════════════════ 动作 ══════════ */

  async function refresh() {
    if (!tc) {
      state.phase = 'error';
      state.lastReason = '当前环境没有联机接口';
      render();
      return;
    }
    try {
      const r = await tc.state();
      if (disposed) return;
      if (r?.unsupported) {
        state.phase = 'unsupported';
        state.lastReason = String(r.reason || '当前设备暂不支持联机');
        render();
        return;
      }
      if (!r?.ok || !r.running) {
        /* 没在跑：区分「没安装」和「只是没启动」 */
        if (state.phase !== 'no-exe' && state.phase !== 'starting') {
          const loc = await tc.locate();
          state.phase = loc?.found ? 'stopped' : 'no-exe';
          state.exePath = loc?.path || '';
        }
        render();
        return;
      }

      const prev = state.index;
      state.index = Number(r.index || 0);
      state.stateName = String(r.state || '');
      /* guest-ok 不返回 room（api.rs:63），所以只在新值非空时更新，免得把码弄丢 */
      if (r.room) state.room = String(r.room);
      state.profiles = Array.isArray(r.profiles) ? r.profiles : [];
      state.directUrl = String(r.url || '');
      state.difficulty = String(r.difficulty || '');
      /* 异常状态带 type 字段（api.rs:71-78），要读出来才能显示对应的中文 */
      if (String(r.state) === 'exception') state.errorText = String(r.type ?? '');
      state.phase = 'live';

      /* 只有 index 变了才重绘，避免每 600ms 闪一次、输入框失焦 */
      if (state.index !== prev) render();
      else if (!root.firstChild) render();
    } catch (error) {
      if (disposed) return;
      state.phase = 'error';
      state.lastReason = String(error?.message || error).slice(0, 120);
      render();
    }
  }

  async function ensureRunning() {
    state.phase = 'starting';
    state.busy = true;
    render();
    try {
      const r = await tc.ensure();
      if (disposed) return;
      if (!r?.ok) {
        state.phase = r?.reason && /没找到/.test(r.reason) ? 'no-exe' : 'error';
        state.lastReason = r?.reason || '启动失败';
        state.exePath = r?.exePath || '';
        render();
        return;
      }
      state.meta = r.meta || null;
      state.phase = 'live';
      startPolling();
      /* 启动后立刻拉一次状态 */
      const st = await tc.state();
      if (st?.ok) {
        state.stateName = String(st.state || 'waiting');
        state.index = Number(st.index || 0);
        state.room = String(st.room || '');
        state.profiles = Array.isArray(st.profiles) ? st.profiles : [];
      } else {
        state.stateName = 'waiting';
      }
    } catch (error) {
      state.phase = 'error';
      state.lastReason = String(error?.message || error).slice(0, 140);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function hostRoom() {
    state.busy = true;
    render();
    try {
      const r = await tc.host({ player: state.myName || '' });
      if (!r?.ok) toastErr('创建房间失败', r?.reason || '');
    } catch (error) {
      toastErr('创建房间失败', String(error?.message || error).slice(0, 80));
    } finally {
      state.busy = false;
      await refresh();
    }
  }

  async function joinRoom() {
    const code = String(state.joinCode || '').trim();
    if (!code) { toastInfo('先填邀请码', '形如 U/XXXX-XXXX-XXXX-XXXX'); return; }
    state.busy = true;
    render();
    try {
      const r = await tc.join({ room: code, player: state.myName || '' });
      if (!r?.ok) toastErr('加入失败', r?.reason || '');
    } catch (error) {
      toastErr('加入失败', String(error?.message || error).slice(0, 80));
    } finally {
      state.busy = false;
      await refresh();
    }
  }

  /**
   * 远程下载陶瓦联机核心并自动配置
   * 进度通过 onProgress 推送（wmc:terracotta:progress），
   * 下载中按钮禁用，避免重复点。
   */
  async function downloadCore() {
    if (state.downloading) return;
    state.downloading = true;
    state.dlProgress = 0;
    state.dlMessage = '正在查询最新版本…';
    render();

    try {
      const r = await tc.download();
      if (disposed) return;
      if (r?.ok) {
        state.downloading = false;
        state.dlProgress = 1;
        state.dlMessage = `陶瓦联机 ${r.version || ''} 已下载并配置好`;
        state.dlVersion = r.version || '';
        state.exePath = r.path || '';
        toastOk('陶瓦联机已就绪', r.version ? `版本 ${r.version}` : '');
        /* 装好了：立刻启动 */
        await ensureRunning();
      } else {
        state.downloading = false;
        state.dlProgress = 0;
        state.dlMessage = r?.reason || '下载失败';
        toastErr('下载失败', String(r?.reason || '').slice(0, 80));
        render();
      }
    } catch (error) {
      state.downloading = false;
      state.dlProgress = 0;
      state.dlMessage = String(error?.message || error).slice(0, 120);
      toastErr('下载失败', state.dlMessage.slice(0, 80));
      render();
    }
  }

  async function backToIdle() {
    try { await tc.idle(); } catch { /* 忽略 */ }
    state.stateName = 'waiting';
    state.room = '';
    state.profiles = [];
    state.directUrl = '';
    await refresh();
  }

  /* ══════════════════════════════════════════════════════ 生命周期 ══════ */

  render();
  ensureRunningQuiet();

  /** 首次进入：先探测，别急着启动进程 */
  async function ensureRunningQuiet() {
    if (!tc) {
      state.phase = 'error';
      state.lastReason = '当前环境没有联机接口';
      render();
      return;
    }
    try {
      const loc = await tc.locate();
      if (disposed) return;
      if (loc?.unsupported) {
        state.phase = 'unsupported';
        state.lastReason = String(loc.reason || '当前设备暂不支持联机');
        render();
        return;
      }
      if (!loc?.found && !loc?.lockPort) {
        state.phase = 'no-exe';
        state.exePath = loc?.path || '';
        render();
        return;
      }
      if (loc?.lockPort) {
        /* 已有实例在跑 */
        const st = await tc.state();
        if (st?.ok) {
          state.phase = 'live';
          state.stateName = String(st.state || 'waiting');
          state.index = Number(st.index || 0);
          state.room = String(st.room || '');
          state.profiles = Array.isArray(st.profiles) ? st.profiles : [];
          render();
          startPolling();
          return;
        }
      }
      state.phase = 'stopped';
      state.exePath = loc?.path || '';
      render();
    } catch {
      state.phase = 'stopped';
      render();
    }
  }

  /** 只在已经连上时开始轮询 */
  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => { refresh(); }, POLL_MS);
  }

  /* ---- 订阅下载进度（主进程通过 wmc:terracotta:progress 推送） ---- */
  let offProgress = null;
  if (tc.onProgress) {
    offProgress = tc.onProgress((x) => {
      if (disposed || !x) return;
      /* 只有下载阶段才更新进度，避免和启动阶段的推送打架 */
      if (x.stage === 'download' || x.stage === 'resolve' || x.stage === 'extract' || x.stage === 'done') {
        state.dlMessage = String(x.message || state.dlMessage);
        if (typeof x.progress === 'number') state.dlProgress = x.progress;
        /* 下载中只在「没装核心」这一屏里重绘进度条，其他屏不动 */
        if (state.downloading && state.phase === 'no-exe') render();
      }
      if (x.stage === 'launch' || x.stage === 'ready') {
        state.dlMessage = String(x.message || state.dlMessage);
      }
    });
  }

  /* 卸载：停轮询、退订进度、标记已销毁 */
  return () => {
    disposed = true;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    try { if (typeof offProgress === 'function') offProgress(); } catch { /* 忽略 */ }
  };
}
