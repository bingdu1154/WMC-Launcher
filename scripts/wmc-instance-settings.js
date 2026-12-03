/**
 * WMC 启动器 · 版本设置（页面内子页）
 * ===========================================================================
 * 第 111 轮重写。结构完全对照 PCL2 的 PageInstanceLeft：
 *
 *   游戏本体：概览 / 设置 / 修改 / 导出
 *   游戏资源：存档 / 截图 / Mod / 资源包 / 光影包
 *
 * 关键设计：
 *   · 是**页面内子页**（不是弹窗），左侧主导航始终在
 *   · 关闭（×）时导航回实例管理
 *   · 每个资源子页都是完整的文件管理器
 * ===========================================================================
 */
import { el, on } from './wmc-dom.js';
import { createSelect } from './wmc-custom-select.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';
import { mountResourcePane } from './wmc-instance-res-panes.js';

/* 导航结构（照抄 PCL2 PageInstanceLeft.xaml） */
const NAV_GROUPS = [
  {
    title: '游戏本体',
    items: [
      { key: 'overview', label: '概览', icon: '▤' },
      { key: 'setup', label: '设置', icon: '⚙' },
      { key: 'modify', label: '修改', icon: '<>' },
      { key: 'export', label: '导出', icon: '⇩' },
    ],
  },
  {
    title: '游戏资源',
    items: [
      { key: 'saves', label: '存档', icon: '▤' },
      { key: 'screenshots', label: '截图', icon: '▣' },
      { key: 'mods', label: 'Mod', icon: '◈' },
      { key: 'resourcepacks', label: '资源包', icon: '◫' },
      { key: 'shaderpacks', label: '光影包', icon: '◐' },
    ],
  },
];

const RESOURCE_TABS = new Set(['saves', 'screenshots', 'mods', 'resourcepacks', 'shaderpacks']);

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB';
  if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
  return v + ' B';
}

/** 页面入口（shell 调用） */
export function mountInstanceSettingsPage(host, api = {}, params = {}) {
  const bridge = api.bridge;
  const instanceId = params.instanceId;
  if (!host) throw new Error('mountInstanceSettingsPage: 缺少 host');
  if (!bridge) throw new Error('mountInstanceSettingsPage: 缺少 bridge');

  if (!instanceId) {
    host.append(el('div', { class: 'wmc-is__status is-error', text: '没有指定要设置的版本' }));
    return () => {};
  }

  const view = createView({
    host,
    bridge,
    instanceId,
    instance: params.instance,
    /* [第 175 轮] 把初始标签传进去（从模组页返回时用） */
    tab: params.tab,
    shell: api.shell || api,
    onBack: params.onBack,
    onChanged: params.onChanged,
  });
  return () => { try { view.destroy(); } catch { /* 忽略 */ } };
}

function createView(options) {
  const { host, bridge, instanceId, instance, shell, onBack, onChanged, tab } = options;

  const state = {
    /* [第 175 轮] 用户反馈「关闭模组下载页后回到版本设置，但不是原来那个位置」。
       现在支持从外部指定初始标签，返回时就能停在「模组」那一页。 */
    tab: (tab && typeof tab === 'string') ? tab : 'overview',
    loading: true,
    error: '',
    info: null,
    options: null,
    busy: false,
    resPane: null,
    javaList: [],
    customIconUrl: '',
    exportItems: null,
    exportState: null,
  };

  const cleanups = [];

  /* ---------------------------------------------------------------- 骨架 */
  const navBox = el('nav', { class: 'wmc-is__nav' });
  const bodyBox = el('div', { class: 'wmc-is__body' });
  const backBtn = el('button', { class: 'wmc-is__close', attrs: { type: 'button', 'aria-label': '返回' } }, ['×']);

  const titleEl = el('div', { class: 'wmc-is__title', text: instance?.displayName || instanceId });
  const subEl = el('div', { class: 'wmc-is__subtitle', text: instanceId });

  const panel = el('div', { class: 'wmc-is__panel' }, [
    el('div', { class: 'wmc-is__head' }, [
      el('div', { class: 'wmc-is__headText' }, [titleEl, subEl]),
      backBtn,
    ]),
    el('div', { class: 'wmc-is__main' }, [navBox, bodyBox]),
  ]);

  /* ★ 第 119 轮修复：这里**不能**再带一个 wmc-scope。
     原来写成 `wmc-isPage wmc-scope is-inline`，等于在页面里又开了一层
     「设计令牌作用域」—— .wmc-scope 会重新声明整套变量，而 applyPrefs()
     把深色主题 / 主色 / 圆角 / 材质写在**外层**那个 .wmc-scope 上，
     里面这层一盖，个性化在这一页就完全不生效（深色不深、换主色没反应）。
     去掉之后这一页直接继承外壳的令牌与偏好。 */
  const root = el('div', {
    class: 'wmc-isPage is-inline',
    attrs: { role: 'region', 'aria-label': '版本设置' },
  }, [panel]);

  host.replaceChildren(root);

  let destroyed = false;

  function destroy() {
    destroyed = true;
    cleanups.forEach((fn) => fn());
    cleanups.length = 0;
    try { state.resPane?.destroy?.(); } catch { /* 忽略 */ }
    state.resPane = null;
    try { root.remove(); } catch { /* 忽略 */ }
  }

  function back() {
    destroy();
    if (typeof onBack === 'function') { try { onBack(); } catch { /* 忽略 */ } return; }
    try { shell?.navigate?.('instances'); } catch { /* 忽略 */ }
  }

  cleanups.push(on(backBtn, 'click', back));

  /* ---------------------------------------------------------------- 导航 */
  function renderNav() {
    const nodes = [];
    for (const group of NAV_GROUPS) {
      nodes.push(el('div', { class: 'wmc-is__navGroup', text: group.title }));
      for (const item of group.items) {
        const btn = el('button', {
          class: 'wmc-is__navItem' + (state.tab === item.key ? ' is-active' : ''),
          attrs: { type: 'button' },
        }, [
          el('span', { class: 'wmc-is__navIcon', text: item.icon }),
          el('span', { text: item.label }),
        ]);
        btn.addEventListener('click', () => {
          if (state.tab === item.key) return;
          state.tab = item.key;
          renderNav();
          renderBody();
        });
        nodes.push(btn);
      }
    }
    navBox.replaceChildren(...nodes);
  }

  /* ---------------------------------------------------------------- 公共控件 */
  function field(label, control, hint) {
    return el('div', { class: 'wmc-is__field' }, [
      el('div', { class: 'wmc-is__fieldLabel', text: label }),
      el('div', { class: 'wmc-is__fieldCtl' }, [
        control,
        hint ? el('div', { class: 'wmc-is__hint', text: hint }) : null,
      ].filter(Boolean)),
    ]);
  }

  function section(title, children, desc) {
    return el('div', { class: 'wmc-is__section' }, [
      el('div', { class: 'wmc-is__sectionHead' }, [
        el('div', { class: 'wmc-is__sectionTitle', text: title }),
        desc ? el('div', { class: 'wmc-is__sectionDesc', text: desc }) : null,
      ].filter(Boolean)),
      el('div', { class: 'wmc-is__sectionBody' }, children),
    ]);
  }

  /**
   * 下拉选择框
   * ★ 第 112 轮（用户要求）：全局改用自定义下拉，不再用系统原生 <select>。
   * 原生 select 在不同系统上样子不一致、且展开时是系统白色弹层，和界面风格不搭。
   * createSelect 是本项目已有的组件（宣纸白 + 青玉边 + 平滑展开）。
   */
  function selectBox(list, value, onChange, disabled) {
    const cs = createSelect({
      items: list.map((o) => ({ value: o.value, label: o.label, desc: o.desc })),
      value,
      disabled: !!disabled,
      minWidth: '160px',
      onChange: (v) => onChange(v),
    });
    /* CustomSelect 的 element 是 getter，包一层让它能进 field() */
    const wrap = el('div', { class: 'wmc-is__selectWrap' }, [cs.element]);
    return wrap;
  }

  function textBox(value, placeholder, onCommit) {
    const input = el('input', {
      class: 'wmc-is__input',
      attrs: { type: 'text', placeholder: placeholder || '', value: value || '' },
    });
    const commit = () => { try { onCommit(input.value); } catch { /* 忽略 */ } };
    input.addEventListener('change', commit);
    input.addEventListener('blur', commit);
    return input;
  }

  function checkBox(label, checked, onChange) {
    const input = el('input', { attrs: { type: 'checkbox' } });
    input.checked = !!checked;
    input.addEventListener('change', () => onChange(input.checked));
    return el('label', { class: 'wmc-is__check' }, [input, el('span', { text: label })]);
  }

  async function patch(p) {
    if (state.busy) return null;
    state.busy = true;
    try {
      const r = await bridge.instanceSettingsPatch(instanceId, p);
      state.info.settings = r.settings;
      state.info.resolved = r.resolved;
      onChanged?.();
      return r;
    } catch (error) {
      toastErr('保存失败', String(error?.message || error));
      return null;
    } finally {
      state.busy = false;
    }
  }

  async function openFolder(kind) {
    try {
      const r = await bridge.instanceOpenFolder(instanceId, kind);
      if (!r?.ok) toastErr('打开失败', r?.error || '系统拒绝');
    } catch (e) { toastErr('打开失败', String(e?.message || e)); }
  }

  /* ---------------------------------------------------------------- 图标 */
  /**
   * 生成版本图标
   * ★ 第 112 轮：改用 PCL2 的真实方块贴图（assets/icons/blocks/*.png）
   * 旧版用色块 + 字母拼，用户说「你糊弄我呢」。
   */
  function makeIcon(s) {
    const box = el('div', { class: 'wmc-is__heroIcon' });

    /* 自定义图片：用 data URL 或已复制到实例目录的路径 */
    if (s.iconType === 'custom') {
      if (state.customIconUrl) {
        box.append(el('img', { class: 'wmc-is__heroImg', attrs: { src: state.customIconUrl, alt: '' } }));
        box.classList.add('is-image');
        return box;
      }
      box.textContent = '◈';
      return box;
    }

    /* 预设方块图标 */
    const preset = (state.options?.icons || []).find((i) => i.value === s.icon);
    if (preset && preset.file) {
      box.append(el('img', {
        class: 'wmc-is__heroImg',
        attrs: { src: 'assets/icons/blocks/' + preset.file, alt: preset.label || '' },
      }));
      box.classList.add('is-block');
      return box;
    }

    /* 自动：显示加载器首字母 */
    box.textContent = (instance?.loader || 'M').charAt(0).toUpperCase();
    return box;
  }

  /** 内联输入（Electron 没有 window.prompt） */
  function askInline(title, defaultValue, onOk) {
    const input = el('input', { class: 'wmc-is__input', attrs: { type: 'text', value: defaultValue || '' } });
    const bar = el('div', { class: 'wmc-is__ask' }, [
      el('div', { class: 'wmc-is__askTitle', text: title }),
      input,
      el('div', { class: 'wmc-is__btnRow' }, [
        (() => {
          const ok = el('button', { class: 'wmc-is__btn wmc-is__btn--primary', attrs: { type: 'button' }, text: '保存' });
          ok.addEventListener('click', async () => { bar.remove(); await onOk(input.value.trim()); });
          return ok;
        })(),
        (() => {
          const cancel = el('button', { class: 'wmc-is__btn', attrs: { type: 'button' }, text: '取消' });
          cancel.addEventListener('click', () => bar.remove());
          return cancel;
        })(),
      ]),
    ]);
    bodyBox.prepend(bar);
    input.focus();
    input.select();
  }

  /* ---------------------------------------------------------------- 概览 */
  function renderOverview() {
    const s = state.info.settings;
    const nodes = [];

    nodes.push(el('div', { class: 'wmc-is__hero' }, [
      makeIcon(s),
      el('div', { class: 'wmc-is__heroInfo' }, [
        el('div', { class: 'wmc-is__heroName', text: instance?.displayName || instanceId }),
        el('div', {
          class: 'wmc-is__heroMeta',
          text: [instance?.mcVersion, instance?.loader, instance?.loaderVersion].filter(Boolean).join(' · '),
        }),
      ]),
    ]));

    /* 个性化 */
    const iconSel = selectBox(
      (state.options?.icons || []).map((i) => ({ value: i.value, label: i.label })),
      s.iconType === 'custom' ? 'auto' : (s.icon || 'auto'),
      async (v) => {
        await patch({ iconType: v === 'auto' ? 'auto' : 'preset', icon: v, customIconPath: '' });
        state.customIconUrl = '';
        renderBody();
      },
    );

    const customBtn = el('button', { class: 'wmc-is__btn', attrs: { type: 'button' }, text: '自定义…' });
    cleanups.push(on(customBtn, 'click', async () => {
      try {
        const r = await bridge.instancePickIcon(instanceId);
        if (r?.cancelled) return;
        if (r?.ok) {
          state.info.settings = r.settings;
          state.customIconUrl = r.dataUrl || '';
          toastOk('图标已更换', '来自自定义图片');
          renderBody();
        }
      } catch (e) { toastErr('选择图标失败', String(e?.message || e)); }
    }));

    const renameBtn = el('button', { class: 'wmc-is__btn', attrs: { type: 'button' }, text: '修改版本名' });
    cleanups.push(on(renameBtn, 'click', () => askInline('新的版本名', instance?.displayName || instanceId, async (v) => {
      if (!v) return;
      try {
        await bridge.instancesRename({ from: instanceId, to: v });
        toastOk('已重命名', v);
        onChanged?.();
        try { shell?.navigate?.('instances'); } catch { /* 忽略 */ }
      } catch (e) { toastErr('重命名失败', String(e?.message || e)); }
    })));

    const descBtn = el('button', { class: 'wmc-is__btn', attrs: { type: 'button' }, text: '修改版本描述' });
    cleanups.push(on(descBtn, 'click', () => askInline('版本描述', s.notes || '', async (v) => {
      await patch({ notes: v });
      toastOk('已保存描述', '');
      renderBody();
    })));

    const starBtn = el('button', { class: 'wmc-is__btn', attrs: { type: 'button' }, text: '加入收藏夹' });
    cleanups.push(on(starBtn, 'click', async () => {
      await patch({ category: 'favorite' });
      toastOk('已加入收藏夹', '');
      renderBody();
    }));

    nodes.push(section('个性化', [
      field('图标', el('div', { class: 'wmc-is__inline' }, [iconSel, customBtn])),
      field('分类', selectBox(
        (state.options?.categories || []).map((c) => ({ value: c.value, label: c.label })),
        s.category || 'auto',
        (v) => patch({ category: v }),
      )),
      el('div', { class: 'wmc-is__btnRow' }, [renameBtn, descBtn, starBtn]),
      s.notes ? el('div', { class: 'wmc-is__notes', text: s.notes }) : null,
    ].filter(Boolean)));

    /* 快捷方式 */
    nodes.push(section('快捷方式', [
      el('div', { class: 'wmc-is__btnRow' }, [
        ['version', '版本文件夹'], ['saves', '存档文件夹'],
        ['mods', 'Mod 文件夹'], ['screenshots', '截图文件夹'],
      ].map((pair) => {
        const b = el('button', { class: 'wmc-is__btn', attrs: { type: 'button' }, text: pair[1] });
        b.addEventListener('click', () => openFolder(pair[0]));
        return b;
      })),
    ]));

    /* 高级管理 */
    const repairBtn = el('button', { class: 'wmc-is__btn', attrs: { type: 'button' }, text: '补全文件' });
    cleanups.push(on(repairBtn, 'click', async () => {
      repairBtn.disabled = true;
      repairBtn.textContent = '检查中…';
      const off = bridge.onInstallProgress?.((payload) => {
        if (payload?.message) repairBtn.textContent = String(payload.message).slice(0, 16);
      });
      try {
        const r = await bridge.instanceRepair(instanceId);
        if (r?.alreadyComplete) {
          toastOk('文件完整', '检查了 ' + (r.checkedLibraries || 0) + ' 个依赖库，无需补全');
        } else {
          toastOk('补全完成', r?.message || '缺失文件已补齐');
        }
      } catch (e) { toastErr('补全失败', String(e?.message || e)); }
      finally {
        try { off?.(); } catch { /* 忽略 */ }
        repairBtn.disabled = false;
        repairBtn.textContent = '补全文件';
      }
    }));

    const delBtn = el('button', { class: 'wmc-is__btn wmc-is__btn--danger', attrs: { type: 'button' }, text: '删除版本' });
    cleanups.push(on(delBtn, 'click', async () => {
      if (!delBtn.dataset.armed) {
        delBtn.dataset.armed = '1';
        delBtn.textContent = '确认删除？';
        setTimeout(() => { delete delBtn.dataset.armed; delBtn.textContent = '删除版本'; }, 5000);
        return;
      }
      try {
        await bridge.instancesRemove({ id: instanceId });
        toastOk('已删除', instanceId);
        onChanged?.();
        back();
      } catch (e) { toastErr('删除失败', String(e?.message || e)); }
    }));

    nodes.push(section('高级管理', [el('div', { class: 'wmc-is__btnRow' }, [repairBtn, delBtn])]));

    return nodes;
  }

  /* ---------------------------------------------------------------- 设置 */
  function renderSetup() {
    const s = state.info.settings;
    const r = state.info.resolved;
    const sys = r.system || (state.options && state.options.system) || { totalMb: 0, usedMb: 0, suggestMb: 4096 };
    const nodes = [];

    /* 启动选项（版本隔离已按要求删除） */
    nodes.push(section('启动选项', [
      field('游戏窗口标题', textBox(s.windowTitle, '跟随全局设置', (v) => patch({ windowTitle: v }))),
      field('自定义信息', textBox(s.customInfo, '跟随全局设置', (v) => patch({ customInfo: v }))),
    ]));

    /* Java */
    const javaModeList = [
      { value: 'follow', label: '跟随全局设置' },
      { value: 'auto', label: '自动选择合适的 Java' },
      { value: 'manual', label: '手动指定' },
    ];
    const javaNodes = [
      field('游戏 Java', selectBox(javaModeList, s.javaMode, async (v) => {
        await patch({ javaMode: v });
        renderBody();
      })),
    ];

    if (s.javaMode === 'manual') {
      const list = state.javaList || [];
      const opts = [{ value: '', label: '（请选择检测到的 Java）' }].concat(
        list.map((j) => ({ value: j.path, label: (j.version || j.major || '?') + ' · ' + j.path })),
      );
      javaNodes.push(
        field('已检测到的 Java', selectBox(opts, s.javaPath || '', (v) => {
          patch({ javaPath: v });
          toastOk('已选择', v);
        })),
        field('Java 路径', textBox(s.javaPath, '例如 D:\\java21\\bin\\java.exe', (v) => patch({ javaPath: v }))),
      );
    }
    if (s.javaMode === 'auto') {
      javaNodes.push(el('div', {
        class: 'wmc-is__hintLine',
        text: '启动时会自动选择 Java ' + (instance?.javaVersion || 21) + ' 或更高版本',
      }));
    }
    nodes.push(section('Java', javaNodes));

    /* 游戏内存（图 11 风格） */
    const totalGb = (sys.totalMb / 1024).toFixed(1);
    const usedGb = (sys.usedMb / 1024).toFixed(1);
    const allocGb = (r.memoryMb / 1024).toFixed(1);

    const memValue = el('span', { class: 'wmc-is__memValue', text: allocGb + ' GB' });
    const slider = el('input', {
      class: 'wmc-is__slider',
      attrs: { type: 'range', min: '512', max: String(Math.min(32768, sys.totalMb)), step: '512', value: String(r.memoryMb) },
    });
    slider.addEventListener('input', () => { memValue.textContent = (Number(slider.value) / 1024).toFixed(1) + ' GB'; });
    slider.addEventListener('change', () => patch({ memoryMode: 'custom', memoryMb: Number(slider.value) }));

    /* [第 152 轮] 用户要求：删掉「自动配置」这一档。
       中途删档位要注意：已经存了 memoryMode:'auto' 的实例，
       单选组里没有对应项就不会有任何选中项，看起来像坏了。
       所以下面把 auto 归一成 global（跟随全局），视觉和行为都还能对上。 */
    const memMode = s.memoryMode === 'auto' ? 'global' : s.memoryMode;
    const radios = [
      { value: 'global', label: '跟随全局设置' },
      { value: 'custom', label: '自定义' },
    ].map((o) => {
      const input = el('input', { attrs: { type: 'radio', name: 'wmc-mem-mode', value: o.value } });
      if (memMode === o.value) input.checked = true;
      input.addEventListener('change', async () => { await patch({ memoryMode: o.value }); renderBody(); });
      return el('label', { class: 'wmc-is__radio' }, [input, el('span', { text: o.label })]);
    });

    const barUsed = Math.min(100, (sys.usedMb / Math.max(1, sys.totalMb)) * 100);
    const barAlloc = Math.min(100, (r.memoryMb / Math.max(1, sys.totalMb)) * 100);

    const memParts = [el('div', { class: 'wmc-is__radios' }, radios)];
    if (s.memoryMode === 'custom') memParts.push(el('div', { class: 'wmc-is__sliderWrap' }, [slider, memValue]));
    memParts.push(el('div', { class: 'wmc-is__memBarWrap' }, [
      el('div', { class: 'wmc-is__memBarLabels' }, [
        el('span', { text: '已使用内存 ' + usedGb + ' GB / ' + totalGb + ' GB' }),
        el('span', { text: '游戏分配 ' + allocGb + ' GB' }),
      ]),
      el('div', { class: 'wmc-is__memBar' }, [
        el('div', { class: 'wmc-is__memBarUsed', attrs: { style: 'width:' + barUsed + '%' } }),
        el('div', { class: 'wmc-is__memBarAlloc', attrs: { style: 'width:' + barAlloc + '%' } }),
      ]),
    ]));
    memParts.push(el('div', {
      class: 'wmc-is__hint',
      text: '实际将分配 ' + allocGb + ' GB（' + r.memoryMb + ' MB）',
    }));

    nodes.push(section('游戏内存', [el('div', { class: 'wmc-is__memBox' }, memParts)]));

    /* 服务器（图 12-13） */
    const loginList = [
      { value: 'auto', label: '正版登录或离线登录' },
      { value: 'online', label: '仅正版登录' },
      { value: 'offline', label: '仅离线登录' },
      { value: 'authlib', label: '第三方登录：统一通行证 / Authlib Injector' },
    ];
    const serverNodes = [
      field('登录方式', selectBox(loginList, s.loginMode, async (v) => {
        await patch({ loginMode: v });
        renderBody();
      })),
    ];
    if (s.loginMode === 'authlib') {
      serverNodes.push(field('验证服务器', textBox(s.authServer, '例如 https://littleskin.cn/api/yggdrasil', (v) => patch({ authServer: v }))));
    }
    serverNodes.push(
      field('自动进入服务器', textBox(s.autoJoinServer, '例如 233.233.233.233:12345（留空则不自动进入）', (v) => patch({ autoJoinServer: v }))),
      field('服务器名称', textBox(s.serverName, '显示在登录页面的服务器名称', (v) => patch({ serverName: v }))),
    );
    nodes.push(section('服务器', serverNodes));

    /* 高级启动选项（图 14） */
    const advBody = el('div', { class: 'wmc-is__advBody' }, [
      field('JVM 参数头部', textBox(s.jvmHead, '跟随全局设置', (v) => patch({ jvmHead: v }))),
      field('游戏参数尾部', textBox(s.gameTail, '跟随全局设置', (v) => patch({ gameTail: v }))),
      field('启动前执行命令', textBox(s.preCommand, '例如 taskkill /f /im java.exe', (v) => patch({ preCommand: v }))),
      el('div', { class: 'wmc-is__checkList' }, [
        checkBox('忽略 Java 兼容性警告', s.ignoreJavaWarn, (v) => patch({ ignoreJavaWarn: v })),
        checkBox('关闭文件校验', s.skipFileCheck, (v) => patch({ skipFileCheck: v })),
        checkBox('禁用 Java Launch Wrapper', s.noJavaw, (v) => patch({ noJavaw: v })),
      ]),
    ]);
    advBody.hidden = true;
    const advToggle = el('button', { class: 'wmc-is__collapse', attrs: { type: 'button' } }, ['▸ 高级启动选项']);
    advToggle.addEventListener('click', () => {
      advBody.hidden = !advBody.hidden;
      advToggle.textContent = advBody.hidden ? '▸ 高级启动选项' : '▾ 高级启动选项';
    });
    nodes.push(el('div', { class: 'wmc-is__section' }, [
      el('div', { class: 'wmc-is__sectionHead' }, [advToggle]),
      advBody,
    ]));

    return nodes;
  }

  /* ---------------------------------------------------------------- 修改 */
  /* ══════════════════════════════════════════════════════════════════════════
     ★ 第 112 轮（用户反馈）：「你叫它修改加载器让它选版本，它哪知道有哪些版本？」
     -------------------------------------------------------------------------
     旧版只有一个空文本框让用户手打版本号，等于没法用。
     现在：进入修改页就拉全量 MC 版本清单（带正式版/快照标记），
           用自定义下拉给人选，同时保留手填（应对清单里没有的版本）。
     ══════════════════════════════════════════════════════════════════════════ */
  function renderModify() {
    const cur = {
      mcVersion: instance?.mcVersion || '',
      loader: instance?.loader || 'vanilla',
      loaderVersion: instance?.loaderVersion || '',
    };
    const nodes = [];

    /* 红字警告 */
    nodes.push(el('div', { class: 'wmc-is__warn' }, [
      el('div', { class: 'wmc-is__warnTitle', text: '⚠ 修改前请先备份' }),
      el('div', {
        class: 'wmc-is__warnText',
        text: '修改加载器或游戏版本会重新下载依赖库，可能需要几分钟；'
          + '如果当前实例里有重要存档或模组，建议先在「存档」子页备份再修改。',
      }),
    ]));

    /* 当前版本卡 */
    nodes.push(el('div', { class: 'wmc-is__combo' }, [
      el('div', { class: 'wmc-is__comboHead' }, [
        el('span', { class: 'wmc-is__comboIcon', text: '▣' }),
        el('div', {}, [
          el('div', { class: 'wmc-is__comboName', text: cur.mcVersion + ' (' + cur.loader + ')' }),
          el('div', {
            class: 'wmc-is__comboMeta',
            text: cur.mcVersion + (cur.loader !== 'vanilla' ? ' · ' + cur.loader + ' ' + cur.loaderVersion : ''),
          }),
        ]),
      ]),
    ]));

    /* MC 版本选择：等清单加载完再渲染 */
    const mcList = state.mcVersions || [];
    const mcNodes = [];
    if (!state.mcVersionsLoaded) {
      mcNodes.push(el('div', { class: 'wmc-is__hint', text: '正在读取 Minecraft 版本清单…' }));
      state.mcVersionsLoaded = true;
      bridge.instanceMcVersions().then((r) => {
        state.mcVersions = (r?.items || []).filter((v) => v.type === 'release' || /^\d+\.\d+/.test(v.id));
        state.mcVersionsError = r?.error || '';
        if (state.tab === 'modify') renderBody();
      }).catch((e) => {
        state.mcVersionsError = String(e?.message || e);
        state.mcVersions = [];
        if (state.tab === 'modify') renderBody();
      });
    } else if (mcList.length) {
      mcNodes.push(field('游戏版本', selectBox(
        mcList.map((v) => ({
          value: v.id,
          label: v.id + (v.type === 'snapshot' ? '（快照）' : ''),
        })),
        state.modifyMc || cur.mcVersion,
        (v) => { state.modifyMc = v; },
      )));
    } else if (state.mcVersionsError) {
      mcNodes.push(el('div', { class: 'wmc-is__hintLine', text: '版本清单读取失败，可以直接手填：' + state.mcVersionsError.slice(0, 60) }));
    }
    /* 始终保留手填入口 */
    mcNodes.push(field('或手动输入', textBox(
      state.modifyMc || cur.mcVersion,
      '例如 1.21.1',
      (v) => { state.modifyMc = v.trim(); },
    )));
    nodes.push(section('Minecraft 版本', mcNodes));

    /* 加载器 */
    const loaderList = [
      { value: 'vanilla', label: '原版（无加载器）' },
      { value: 'fabric', label: 'Fabric' },
      { value: 'quilt', label: 'Quilt' },
      { value: 'forge', label: 'Forge' },
      { value: 'neoforge', label: 'NeoForge' },
    ];
    const curLoader = state.modifyLoader ?? cur.loader;
    const loaderNodes = [
      field('加载器', selectBox(loaderList, curLoader, (v) => {
        state.modifyLoader = v;
        state.modifyLoaderVersion = null;   // 换加载器要清掉旧版本号
        renderBody();
      })),
    ];

    /* 加载器版本：给出真实可选清单 */
    if (curLoader !== 'vanilla') {
      const key = curLoader + '|' + (state.modifyMc || cur.mcVersion);
      const cached = (state.loaderVerCache || {})[key];
      if (!cached) {
        loaderNodes.push(el('div', { class: 'wmc-is__hint', text: '正在读取 ' + curLoader + ' 版本清单…' }));
        state.loaderVerCache = state.loaderVerCache || {};
        state.loaderVerCache[key] = { loading: true, items: [] };
        bridge.instanceLoaderVersions({ loader: curLoader, mcVersion: state.modifyMc || cur.mcVersion })
          .then((r) => {
            state.loaderVerCache[key] = { loading: false, items: r?.items || [] };
            if (state.tab === 'modify') renderBody();
          })
          .catch(() => { state.loaderVerCache[key] = { loading: false, items: [] }; });
      } else if (cached.items && cached.items.length) {
        loaderNodes.push(field('加载器版本', selectBox(
          cached.items.map((v) => ({
            value: typeof v === 'string' ? v : (v.version || v.id || String(v)),
            label: typeof v === 'string' ? v : (v.version || v.id || String(v)),
          })),
          state.modifyLoaderVersion ?? cur.loaderVersion,
          (v) => { state.modifyLoaderVersion = v; },
        )));
      } else if (!cached.loading) {
        loaderNodes.push(el('div', { class: 'wmc-is__hint', text: '这个组合没有可用版本，请检查 MC 版本是否受支持' }));
      }
    }
    nodes.push(section('加载器', loaderNodes));

    /* 执行 */
    const goBtn = el('button', { class: 'wmc-is__btn wmc-is__btn--danger', attrs: { type: 'button' }, text: '开始修改' });
    cleanups.push(on(goBtn, 'click', async () => {
      const mc = state.modifyMc || cur.mcVersion;
      const loader = state.modifyLoader || cur.loader;
      const loaderVer = state.modifyLoaderVersion ?? cur.loaderVersion;
      if (!mc) { toastErr('缺少信息', '请选择或填写 Minecraft 版本'); return; }
      if (!goBtn.dataset.armed) {
        goBtn.dataset.armed = '1';
        goBtn.textContent = '确认修改？（建议先备份）';
        setTimeout(() => { delete goBtn.dataset.armed; goBtn.textContent = '开始修改'; }, 6000);
        return;
      }
      delete goBtn.dataset.armed;
      goBtn.disabled = true;
      goBtn.textContent = '修改中…';
      const off = bridge.onInstallProgress?.((payload) => {
        if (payload?.message) goBtn.textContent = String(payload.message).slice(0, 18);
      });
      try {
        const r = await bridge.instanceModify({ id: instanceId, mcVersion: mc, loader, loaderVersion: loaderVer });
        if (r?.ok) {
          toastOk('修改完成', mc + ' · ' + loader);
          onChanged?.();
          try { shell?.navigate?.('instances'); } catch { /* 忽略 */ }
        }
      } catch (e) { toastErr('修改失败', String(e?.message || e)); }
      finally {
        try { off?.(); } catch { /* 忽略 */ }
        goBtn.disabled = false;
        goBtn.textContent = '开始修改';
      }
    }));
    nodes.push(el('div', { class: 'wmc-is__btnRow' }, [goBtn]));

    return nodes;
  }

  /* ---------------------------------------------------------------- 导出 */
  function renderExport() {
    const nodes = [];
    const exp = state.exportState || (state.exportState = {
      name: instance?.displayName || instanceId,
      version: '1.0.0',
      items: new Set(),
      loaded: false,
      packs: {},
    });

    nodes.push(section('整合包信息', [
      el('div', { class: 'wmc-is__row2' }, [
        field('整合包名称', textBox(exp.name, '整合包名称', (v) => { exp.name = v; })),
        field('整合包版本', textBox(exp.version, '1.0.0', (v) => { exp.version = v; })),
      ]),
    ]));

    const items = state.exportItems || [];
    const list = el('div', { class: 'wmc-is__exportList' });
    const sumEl = el('div', { class: 'wmc-is__exportSummary' });

    function updateSum() {
      let files = 0;
      let bytes = 0;
      for (const it of items) {
        if (!exp.items.has(it.key)) continue;
        files += it.files;
        bytes += it.bytes;
      }
      sumEl.textContent = '已选 ' + exp.items.size + ' 项 · ' + files + ' 个文件 · ' + formatBytes(bytes);
    }

    for (const it of items) {
      const cb = el('input', { attrs: { type: 'checkbox' } });
      cb.checked = exp.items.has(it.key);
      cb.disabled = !it.available && it.key !== 'launcher';
      cb.addEventListener('change', () => {
        if (cb.checked) exp.items.add(it.key);
        else exp.items.delete(it.key);
        updateSum();

        /* ★ 第 118 轮根因修复（用户反馈）：「导出页面我勾一个就返回了最上面，
           不对，应该不动」。
           ------------------------------------------------------------------
           根因：旧代码这里调用 renderBody() 全量重建 DOM，
                 滚动容器 .wmc-is__body 的内容被替换 → scrollTop 归零。

           修法：不重建。只有「勾选资源包/光影包需要展开子清单」时才局部插入，
                 其余情况什么都不用做（勾选状态本来就在这个 checkbox 上）。
           ------------------------------------------------------------------ */
        if (cb.checked && (it.key === 'resourcepacks' || it.key === 'shaderpacks')) {
          const before = bodyBox.scrollTop;
          loadPacks(it.key, () => {
            renderBody();
            /* 重建后把滚动位置还原，视觉上完全不动 */
            bodyBox.scrollTop = before;
          });
        }
      });

      list.append(el('label', { class: 'wmc-is__exportRow' + (cb.disabled ? ' is-disabled' : '') }, [
        cb,
        el('span', { class: 'wmc-is__exportName', text: it.label }),
        el('span', { class: 'wmc-is__exportHint', text: it.hint }),
        el('span', { class: 'wmc-is__exportSize', text: it.available ? it.files + ' 个 · ' + formatBytes(it.bytes) : '（无）' }),
      ]));

      /* 资源包 / 光影包子清单 */
      if ((it.key === 'resourcepacks' || it.key === 'shaderpacks') && exp.items.has(it.key)) {
        const packs = exp.packs[it.key];
        if (packs && packs.items && packs.items.length) {
          list.append(el('div', { class: 'wmc-is__subPacks' }, packs.items.map((p) => {
            const pcb = el('input', { attrs: { type: 'checkbox' } });
            pcb.checked = p.checked !== false;
            pcb.addEventListener('change', () => { p.checked = pcb.checked; });
            return el('label', { class: 'wmc-is__subPackRow' }, [
              pcb,
              el('span', { class: 'wmc-is__subPackName', text: p.name }),
              el('span', { class: 'wmc-is__subPackSize', text: formatBytes(p.size) }),
            ]);
          })));
        } else {
          list.append(el('div', { class: 'wmc-is__subPacksEmpty', text: packs?.loading ? '读取中…' : '这个版本没有资源包' }));
        }
      }
    }
    updateSum();

    const goBtn = el('button', { class: 'wmc-is__btn wmc-is__btn--primary', attrs: { type: 'button' }, text: '开始导出' });
    cleanups.push(on(goBtn, 'click', async () => {
      if (!exp.items.size) { toastInfo('请至少选择一项', ''); return; }
      goBtn.disabled = true;
      goBtn.textContent = '导出中…';
      try {
        const r = await bridge.instanceExport({
          id: instanceId,
          items: [...exp.items],
          packName: exp.name,
          packVersion: exp.version,
          packSelection: Object.fromEntries(
            Object.entries(exp.packs).map(([k, v]) => [k, (v.items || []).filter((p) => p.checked !== false).map((p) => p.name)]),
          ),
        });
        if (r?.cancelled) toastInfo('已取消', '');
        else {
          /* ★ 第 117 轮：提示里区分「可下载」和「打包进 overrides」 */
          const idxN = Number(r?.indexedFiles || 0);
          const ovN = Number(r?.overridesOnly || 0);
          const detail = idxN > 0
            ? `${formatBytes(r.sizeBytes)} · ${idxN} 项可在线下载${ovN > 0 ? `，${ovN} 项打进包内` : ''}`
            : `${formatBytes(r.sizeBytes)} · ${r.fileCount} 个文件`;
          toastOk('导出完成', detail);
        }
      } catch (e) { toastErr('导出失败', String(e?.message || e)); }
      finally { goBtn.disabled = false; goBtn.textContent = '开始导出'; }
    }));

    nodes.push(section('导出内容列表', [list, sumEl, el('div', { class: 'wmc-is__btnRow' }, [goBtn])]));

    if (!exp.loaded) {
      exp.loaded = true;
      bridge.instanceExportItems(instanceId).then((r) => {
        state.exportItems = r?.items || [];
        for (const it of state.exportItems) {
          if (it.default && (it.available || it.key === 'launcher')) exp.items.add(it.key);
        }
        renderBody();
      }).catch(() => { /* 忽略 */ });
    }

    return nodes;
  }

  async function loadPacks(kind, done) {
    const exp = state.exportState;
    if (!exp || (exp.packs[kind] && exp.packs[kind].items && exp.packs[kind].items.length)) {
      if (typeof done === 'function') done();
      return;
    }
    exp.packs[kind] = { loading: true, items: [] };
    try {
      const r = await bridge.instanceExportPackOptions({ id: instanceId, kind });
      exp.packs[kind] = { loading: false, items: r?.items || [] };
    } catch {
      exp.packs[kind] = { loading: false, items: [] };
    }
    /* 第 118 轮：支持回调，让调用方自己决定怎么重绘（保住滚动位置） */
    if (typeof done === 'function') done();
    else if (state.tab === 'export') renderBody();
  }

  /* ---------------------------------------------------------------- 资源子页 */
  function renderResourcePane(kind) {
    try { state.resPane?.destroy?.(); } catch { /* 忽略 */ }
    state.resPane = null;
    const pane = mountResourcePane({ bridge, instanceId, instance, kind, shell });
    state.resPane = pane;
    return [pane.element];
  }

  /* ---------------------------------------------------------------- 主体 */
  function renderBody() {
    try { state.resPane?.destroy?.(); } catch { /* 忽略 */ }
    state.resPane = null;

    if (state.loading) {
      bodyBox.replaceChildren(el('div', { class: 'wmc-is__status', text: '正在读取实例设置…' }));
      return;
    }
    if (state.error) {
      bodyBox.replaceChildren(el('div', { class: 'wmc-is__status is-error', text: state.error }));
      return;
    }

    let nodes;
    if (RESOURCE_TABS.has(state.tab)) nodes = renderResourcePane(state.tab);
    else if (state.tab === 'setup') nodes = renderSetup();
    else if (state.tab === 'modify') nodes = renderModify();
    else if (state.tab === 'export') nodes = renderExport();
    else nodes = renderOverview();

    bodyBox.replaceChildren(...nodes);
  }

  /* ---------------------------------------------------------------- 加载 */
  async function load() {
    state.loading = true;
    renderBody();
    try {
      const [info, opts] = await Promise.all([
        bridge.instanceSettingsGet(instanceId),
        bridge.instanceOptions().catch(() => null),
      ]);
      state.info = info;
      state.options = opts;
    } catch (error) {
      state.error = String(error?.message || error);
    } finally {
      state.loading = false;
      renderNav();
      renderBody();
    }

    /* [第 175 轮] 用户反馈「每次打开版本设置都很慢，有些地方要等几秒」。
       ---------------------------------------------------------------------
       根因：这里原来是 `await bridge.javaList()` 串在首屏里 ——
       而 javaList 要遍历磁盘找所有 JDK、有的还要执行 java -version，
       慢的时候好几秒。用户为了看个页面，得等磁盘扫描。
       现在改成：**先出页面**，Java 列表在后台补，回来了只重绘一次。
       页面上原本就写了「已检测到的 Java」这一行，没扫完之前显示「检测中…」即可。 */
    state.javaLoading = true;
    (async () => {
      try {
        const jl = await bridge.javaList({});
        state.javaList = jl?.items || [];
      } catch { state.javaList = []; }
      finally {
        state.javaLoading = false;
        if (!destroyed) { try { renderBody(); } catch { /* 忽略 */ } }
      }
    })();
  }

  load();

  return { destroy, back, element: root };
}
