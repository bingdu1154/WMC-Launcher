/**
 * WMC · 反馈与建议面板
 * ===========================================================================
 * [第 141 轮] 左侧导航栏最下面的按钮打开这个面板。
 *
 * ── 反馈到底去哪（用户说「我也不知道」）─────────────────────────────────────
 * 本项目没有后端、没有配置仓库，所以这里**不假装提交到服务器**。
 * 面板做三件真事：
 *   ① 保存：把内容 + 本机环境诊断写成 markdown，落在
 *      <userData>/feedback/wmc-feedback-<时间>.md（真写盘，返回真实路径）
 *   ② 复制：把同一份文本放进剪贴板，用户粘到 QQ 群 / GitHub / 邮件都行
 *   ③ 打开文件夹：调系统资源管理器定位到那个目录
 * 环境信息（版本 / 系统 / Java / 实例 / 最近报错）自动采集，用户可勾掉。
 *
 * ── 关于联系方式 ──────────────────────────────────────────────────────────
 * 不收集。GitHub Issue 是公开的，让用户往公开页面填 QQ / 邮箱等于替他泄露隐私。
 * ===========================================================================
 */
import { el, iconEl, on } from './wmc-dom.js';
import { mountPortal } from './wmc-portal.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';

/**
 * 打开反馈面板
 * @param {{bridge?:object}} options
 * @returns {{close:()=>void, element:HTMLElement}|null}
 */
export function openFeedbackPanel(options = {}) {
  const bridgeShell = options.bridge?.shell || (typeof window !== 'undefined' && window.wmc ? window.wmc.shell : null);
  const fb = options.bridge?.feedback
    || (typeof window !== 'undefined' && window.wmc ? window.wmc.feedback : null);

  /* ---------------------------------------------------------------- 状态 */
  const state = {
    kind: 'bug',
    text: '',
    contact: '',
    attach: true,
    busy: false,
    types: [
      { id: 'bug', label: '问题反馈' },
      { id: 'feature', label: '功能建议' },
      { id: 'other', label: '其他' },
    ],
    savedCount: 0,
    dir: '',
    markdown: '',
    diagnostics: null,
    lastSavedPath: '',
  };

  const root = el('div', { class: 'wmc-fb wmc-scope' });
  const backdrop = el('div', { class: 'wmc-fb__backdrop', attrs: { 'data-wmc-fb-backdrop': '' } });
  const wrap = el('div', { class: 'wmc-fb__wrap' }, [backdrop, root]);
  let disposePortal = null;

  function close() {
    try {
      root.classList.add('wmc-fb--closing');
      wrap.classList.add('wmc-fb__wrap--closing');
    } catch { /* 忽略 */ }
    setTimeout(() => {
      try { disposePortal?.(); } catch { /* 忽略 */ }
      try { wrap.remove(); } catch { /* 忽略 */ }
    }, 200);
  }

  /* ---------------------------------------------------------------- 局部组件 */
  function sectionTitle(text, hint) {
    return el('div', { class: 'wmc-fb__label' }, [
      el('span', { text }),
      hint ? el('span', { class: 'wmc-fb__labelHint', text: hint }) : null,
    ].filter(Boolean));
  }

  /* ---------------------------------------------------------------- 渲染 */
  function render() {
    const body = el('div', { class: 'wmc-fb__body' });

    /* ---- 类型 ---- */
    const pills = el('div', { class: 'wmc-fb__pills' },
      state.types.map((t) => {
        const b = el('button', {
          class: `wmc-fb__pill${state.kind === t.id ? ' wmc-fb__pill--on' : ''}`,
          attrs: { type: 'button' },
          text: t.label,
        });
        on(b, 'click', () => { state.kind = t.id; render(); });
        return b;
      }));

    body.append(sectionTitle('反馈类型'), pills);

    /* ---- 内容 ---- */
    const textarea = el('textarea', {
      class: 'wmc-fb__text',
      attrs: {
        rows: '6',
        placeholder: '说说遇到了什么问题，或者想要什么功能。\n如果是报错，把屏幕上的提示一起贴上会更好定位。',
        maxlength: '8000',
      },
    });
    textarea.value = state.text;
    on(textarea, 'input', () => {
      state.text = textarea.value;
      counter.textContent = `${state.text.length} / 8000`;
    });
    const counter = el('span', { class: 'wmc-fb__counter', text: `${state.text.length} / 8000` });

    body.append(el('div', { class: 'wmc-fb__labelRow' }, [
      sectionTitle('反馈内容', '必填'),
      counter,
    ]));
    body.append(textarea);

    /* ---- 诊断信息 ---- */
    const attachBox = el('input', {
      class: 'wmc-fb__check',
      attrs: { type: 'checkbox', id: 'wmc-fb-attach' },
    });
    attachBox.checked = state.attach !== false;
    on(attachBox, 'change', () => { state.attach = attachBox.checked; });

    const diagDetail = el('details', { class: 'wmc-fb__diag' }, [
      el('summary', { class: 'wmc-fb__diagSum', text: '看看会附带哪些信息' }),
      el('pre', {
        class: 'wmc-fb__diagPre',
        text: state.markdown || '正在采集环境信息…',
      }),
    ]);

    body.append(el('div', { class: 'wmc-fb__attachRow' }, [
      el('label', { class: 'wmc-fb__attachLabel', attrs: { for: 'wmc-fb-attach' } }, [
        attachBox,
        el('span', { text: '附带本机环境信息（版本、系统、Java、最近的报错）' }),
      ]),
    ]));
    body.append(diagDetail);

    /* ---- 落点说明：必须诚实 ---- */
    body.append(el('div', { class: 'wmc-fb__note' }, [
      el('div', { class: 'wmc-fb__noteTitle', text: '反馈去哪里' }),
      el('div', { class: 'wmc-fb__noteBody' }, [
        el('span', { text: '「在 GitHub 上提交」会打开浏览器，把内容预填进新建 Issue 页面，你确认后点提交。' }),
        el('span', { text: 'Issue 是公开的，附带的系统信息所有人都能看到——提交前可以自己删。' }),
        el('span', { text: '「保存反馈」只写到本机：' }),
        el('code', { class: 'wmc-fb__code', text: state.dir || '<用户数据目录>\\feedback\\' }),
        el('span', { text: '。' }),
      ]),
      state.savedCount > 0
        ? el('div', { class: 'wmc-fb__saved', text: `这个目录里已有 ${state.savedCount} 条反馈` })
        : null,
      /* 查看已知问题：直接去 GitHub Issues 页 */
      state.repo
        ? (() => {
          const link = el('a', {
            class: 'wmc-fb__link',
            attrs: { href: `https://github.com/${state.repo}/issues`, target: '_blank', rel: 'noreferrer noopener' },
            text: '查看已知问题 ↗',
          });
          on(link, 'click', async (e) => {
            if (!bridgeShell?.openUrl) return;   /* 没有接口就让它走默认 <a> 行为 */
            e.preventDefault();
            try {
              const r = await bridgeShell.openUrl(link.href);
              if (!r?.ok) toastErr('打不开浏览器', String(r?.reason || ''));
            } catch (error) {
              toastErr('打不开浏览器', String(error?.message || error).slice(0, 80));
            }
          });
          return el('div', { class: 'wmc-fb__saved' }, [link]);
        })()
        : null,
    ].filter(Boolean)));

    /* ---- 底部按钮 ---- */
    const btnSave = el('button', {
      class: 'wmc-fb__btn wmc-fb__btn--primary',
      attrs: { type: 'button' },
      text: state.busy ? '正在保存…' : '保存反馈',
    });
    if (state.busy) btnSave.disabled = true;
    on(btnSave, 'click', () => save());

    /* 提交到网站：只有配置了反馈站地址时才可用 */
    const hasSite = Boolean(state.repo);
    const btnSubmit = el('button', {
      class: 'wmc-fb__btn',
      attrs: {
        type: 'button',
        title: hasSite ? '在浏览器里打开 GitHub，确认后点提交' : '还没配置 GitHub 仓库',
      },
      text: state.submitting ? '正在打开…' : (state.submittedId ? '已生成链接' : '在 GitHub 上提交'),
    });
    if (state.submitting || !hasSite || state.submittedId) btnSubmit.disabled = true;
    on(btnSubmit, 'click', () => openGithubIssue());

    const btnCopy = el('button', {
      class: 'wmc-fb__btn', attrs: { type: 'button' }, text: '复制内容',
    });
    on(btnCopy, 'click', () => copy());

    const btnOpen = el('button', {
      class: 'wmc-fb__btn', attrs: { type: 'button' }, text: '打开文件夹',
    });
    on(btnOpen, 'click', () => openDir());

    const btnClose = el('button', {
      class: 'wmc-fb__btn wmc-fb__btn--ghost', attrs: { type: 'button' }, text: '关闭',
    });
    on(btnClose, 'click', close);

    /* 提交成功后的提示 */
    const submitHint = state.submittedId
      ? el('div', { class: 'wmc-fb__savedPath' }, [
        el('span', { text: '已在浏览器打开 GitHub，确认后点「Submit new issue」' }),
      ])
      : null;

    /* 上次保存成功的路径提示 */
    const savedHint = state.lastSavedPath
      ? el('div', { class: 'wmc-fb__savedPath' }, [
        el('span', { text: '已保存到：' }),
        el('code', { class: 'wmc-fb__code', text: state.lastSavedPath }),
      ])
      : null;

    body.append(el('div', { class: 'wmc-fb__actions' }, [
      submitHint,
      savedHint,
      el('div', { class: 'wmc-fb__btnRow' }, [btnSave, btnSubmit, btnCopy, btnOpen, btnClose]),
    ].filter(Boolean)));

    /* ---- 头部 ---- */
    const head = el('div', { class: 'wmc-fb__head' }, [
      el('div', {}, [
        el('div', { class: 'wmc-fb__title', text: '反馈与建议' }),
        el('div', { class: 'wmc-fb__subtitle', text: '遇到问题或想要新功能，在这里说一声' }),
      ]),
      (() => {
        /* 注意：iconSvg() 返回的是标记字符串，直接塞进子节点会被当文本渲染
           （会在界面上看到一串 <path d="…">）。必须用 iconEl 生成元素。 */
        const x = el('button', {
          class: 'wmc-fb__close', attrs: { type: 'button', 'aria-label': '关闭' },
        }, [iconEl('close', 14)]);
        on(x, 'click', close);
        return x;
      })(),
    ]);

    root.replaceChildren(head, body);
  }

  /* ---------------------------------------------------------------- 动作 */
  async function save() {
    if (state.busy) return;
    const text = String(state.text || '').trim();
    if (!text) {
      toastInfo('还没写内容', '先说说遇到了什么，再点保存');
      return;
    }
    if (!fb) { toastErr('无法保存', '当前环境没有反馈接口'); return; }

    state.busy = true;
    render();
    try {
      const r = await fb.save({
        kind: state.kind,
        text,
        contact: state.contact,
        attachDiagnostics: state.attach !== false,
      });
      state.busy = false;
      if (r?.ok) {
        state.lastSavedPath = r.path || '';
        state.savedCount = (state.savedCount || 0) + 1;
        toastOk('反馈已保存', r.path || '');
        /* 保存成功后清空输入，避免重复提交同一份 */
        state.text = '';
        state.contact = '';
      } else {
        toastErr('保存失败', r?.reason || '未知原因');
      }
      render();
    } catch (error) {
      state.busy = false;
      toastErr('保存失败', String(error?.message || error).slice(0, 120));
      render();
    }
  }

  /**
   * 在 GitHub 上提交：先生成预填链接，再交给系统浏览器打开。
   * 真正的「提交」由用户在 GitHub 页面上点，启动器不代劳（也不需要 token）。
   */
  async function openGithubIssue() {
    if (state.submitting) return;
    const text = String(state.text || '').trim();
    if (!text) { toastInfo('还没写内容', '先说说遇到了什么'); return; }
    if (!fb?.submit) { toastErr('无法提交', '当前环境没有提交接口'); return; }
    if (!state.repo) { toastErr('还没配置 GitHub 仓库', '在启动器设置里填「用户名/仓库名」'); return; }

    state.submitting = true;
    render();
    try {
      /* 先本地留一份，浏览器出问题时内容不会丢 */
      try {
        await fb.save({
          kind: state.kind, text, contact: '',
          attachDiagnostics: state.attach !== false,
        });
      } catch { /* 本地保存失败不阻断 */ }

      const r = await fb.submit({
        kind: state.kind,
        title: text.split('\n')[0].slice(0, 80),
        text,
        contact: '',
        attachDiagnostics: state.attach !== false,
        repo: state.repo,
      });

      state.submitting = false;
      if (!r?.ok) {
        toastErr('生成链接失败', String(r?.reason || '未知原因').slice(0, 100));
        render();
        return;
      }

      /* 交给系统浏览器 */
      const open = await (bridgeShell?.openUrl?.(r.url) ?? Promise.resolve({ ok: false, reason: '没有打开外链的接口' }));
      if (open?.ok) {
        state.submittedId = 'github';
        toastOk('已在浏览器打开', '确认内容后点「Submit new issue」');
      } else {
        /* 打不开浏览器就给可复制的链接，不能让用户白等 */
        try { await navigator.clipboard.writeText(r.url); } catch { /* 忽略 */ }
        toastErr('打不开浏览器', '链接已复制，可以粘到地址栏');
      }
      render();
    } catch (error) {
      state.submitting = false;
      toastErr('提交失败', String(error?.message || error).slice(0, 100));
      render();
    }
  }

  /** 生成可粘贴的纯文本（不依赖主进程） */
  function buildPlainText() {
    const kindLabel = (state.types.find((t) => t.id === state.kind) || {}).label || '其他';
    const parts = [];
    parts.push(`【WMC ${kindLabel}】`);
    parts.push('');
    parts.push(String(state.text || '').trim() || '(未填写)');
    if (String(state.contact || '').trim()) {
      parts.push('');
      parts.push(`联系方式：${String(state.contact).trim()}`);
    }
    if (state.attach !== false && state.markdown) {
      parts.push('');
      parts.push(state.markdown);
    }
    return parts.join('\n');
  }

  async function copy() {
    const text = buildPlainText();
    if (!String(state.text || '').trim()) {
      toastInfo('还没写内容', '先说说遇到了什么');
      return;
    }

    /* 优先走主进程：Electron 45 的 clipboard.writeText 是异步的，
       而渲染层的 navigator.clipboard.writeText 在窗口没有焦点时
       会直接抛 "Document is not focused"。主进程这条路不受焦点影响。 */
    if (fb?.copy) {
      try {
        const r = await fb.copy(text);
        if (r?.ok) {
          toastOk('已复制到剪贴板', `${r.length || text.length} 个字符`);
          return;
        }
      } catch { /* 落到下面的兜底 */ }
    }

    try {
      await navigator.clipboard.writeText(text);
      toastOk('已复制到剪贴板', `${text.length} 个字符`);
    } catch (error) {
      toastErr('复制失败', String(error?.message || error).slice(0, 100));
    }
  }

  async function openDir() {
    if (!fb) { toastErr('无法打开', '当前环境没有反馈接口'); return; }
    try {
      const r = await fb.openDir();
      if (!r?.ok) toastErr('打不开文件夹', r?.reason || r?.dir || '');
    } catch (error) {
      toastErr('打不开文件夹', String(error?.message || error).slice(0, 100));
    }
  }

  /* ---------------------------------------------------------------- 装载 */
  render();
  disposePortal = mountPortal(wrap);

  /* 点背景关闭 + Esc 关闭 */
  on(backdrop, 'click', close);
  const onKey = (e) => {
    if (e.key === 'Escape') {
      document.removeEventListener('keydown', onKey, true);
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);

  /* 拉诊断信息（真实数据），拿到后重绘一次 */
  (async () => {
    if (!fb) {
      state.markdown = '（当前环境没有反馈接口，无法采集环境信息）';
      render();
      return;
    }
    try {
      const info = await fb.info();
      if (info?.ok) {
        state.markdown = info.markdown || '';
        state.diagnostics = info.diagnostics || null;
        state.savedCount = Number(info.saved || 0);
        state.dir = info.dir || '';
        state.repo = String(info.githubRepo || '').trim();
        if (Array.isArray(info.types) && info.types.length) state.types = info.types;
      } else {
        state.markdown = '（采集环境信息失败）';
      }
    } catch (error) {
      state.markdown = `（采集环境信息失败：${String(error?.message || error).slice(0, 80)}）`;
    }
    render();
  })();

  return { close, element: root };
}
