/**
 * WMC 启动器 · 实例管理页
 * ---------------------------------------------------------------------------
 * 列出本地 versions/ 下的全部版本实例（真实扫描磁盘），每张卡片提供：
 *   启动 / 重命名（铅笔）/ 打开文件夹
 * 当前版本（配置里的 lastVersionId）会被标出来；文件不完整的会明确提示缺依赖。
 */
import { el, formatBytes, iconEl, on, qs } from './wmc-dom.js';
import { openConfirmDialog, openCrashDialog, openJavaDialog, openMissingDialog, openRenameDialog } from './wmc-instance-dialog.js';
import { toastErr, toastInfo, toastOk } from './wmc-toast.js';

/**
 * 挂载实例管理页
 * @param {HTMLElement} host
 * @param {{bridge:object, shell:object}} options
 */
export function mountInstances(host, { bridge, shell } = {}) {
  const hooks = {
    version: qs(host, '[data-wmc-hero-version]'),
    list: qs(host, '[data-wmc-inst-list]'),
    count: qs(host, '[data-wmc-inst-count]'),
    refresh: qs(host, '[data-wmc-inst-refresh]'),
    openDir: qs(host, '[data-wmc-inst-open-dir]'),
  };
  const cleanups = [];
  let items = [];
  let current = '';

  /* [第 152 轮] 用户反馈「实例管理不是实时更新」：
     在别的页面装完版本 / 整合包后，回到实例管理还是旧列表。
     原因：这一页只在挂载时拉一次数据。
     现在订阅安装 / 资源两条进度通道，看到「完成」就把列表静默刷新一遍。
     （静默 = 不弹错误提示、不闪骨架屏） */
  let refreshTimer = null;
  const scheduleRefresh = () => {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      load({ silent: true }).catch(() => {});
    }, 600);
  };
  const watchDone = (cb) => {
    try {
      const off = cb((p) => {
        if (!p) return;
        const stage = String(p.stage || '');
        const progress = Number(p.progress);
        if (stage === 'done' || progress >= 1) scheduleRefresh();
      });
      if (typeof off === 'function') cleanups.push(off);
    } catch { /* 通道不可用就忽略 */ }
  };
  const rawNs = (typeof window !== 'undefined' && window.wmc) ? window.wmc : null;
  watchDone(rawNs?.install?.onProgress || bridge?.onInstallProgress);
  watchDone(rawNs?.catalog?.onProgress || bridge?.catalogOnProgress);

  /* [第 155 轮] 光靠进度事件还不够 —— 整合包安装器、从文件安装、手动丢文件进
     versions 目录都不会发进度。用户反馈「实例管理还不是实时更新」。
     这里加一个低频轮询：页面可见时每 4 秒静默拉一次（instancesList 只要几毫秒），
     页面不可见或已销毁就跳过。 */
  const poll = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (!host.isConnected) return;
    load({ silent: true }).catch(() => {});
  }, 4000);
  cleanups.push(() => clearInterval(poll));

  async function load({ silent = false } = {}) {
    if (hooks.list) hooks.list.replaceChildren(skeleton(3));
    try {
      const data = await bridge.instancesList();
      items = data.items || [];
      current = data.configVersion || '';
      render();
    } catch (error) {
      items = [];
      if (!silent) toastErr('读取实例失败', String(error?.message || error));
      if (hooks.list) {
        hooks.list.replaceChildren(el('div', { class: 'wmc-instEmpty' }, [
          el('div', { class: 'wmc-instEmpty__seal', text: '!' }),
          el('div', { class: 'wmc-instEmpty__title', text: '读取本地版本失败' }),
          el('div', { class: 'wmc-instEmpty__hint', text: String(error?.message || error) }),
        ]));
      }
    }
    return items;
  }

  function skeleton(rows) {
    return Array.from({ length: rows }, () => el('div', { class: 'wmc-instCard' }, [
      el('div', {}, [
        el('div', { class: 'wmc-instCard__name', text: '读取中…' }),
        el('div', { class: 'wmc-instCard__meta', text: '正在扫描 versions 目录' }),
      ]),
    ]));
  }

  function render() {
    if (hooks.count) {
      hooks.count.textContent = items.length ? `共 ${items.length} 个版本实例` : '还没有任何版本实例';
    }
    if (hooks.openDir) {
      cleanups.push(on(hooks.openDir, 'click', async () => {
        try { await bridge.instancesReveal({}); } catch (error) { toastErr('打开目录失败', String(error?.message || error)); }
      }));
    }
    if (!hooks.list) return;

    if (!items.length) {
      const go = el('button', { class: 'wmc-ghostBtn', attrs: { type: 'button' }, text: '去游戏下载' });
      cleanups.push(on(go, 'click', () => shell?.navigate('game')));
      hooks.list.replaceChildren(el('div', { class: 'wmc-instEmpty' }, [
        el('div', { class: 'wmc-instEmpty__seal', text: 'W' }),
        el('div', { class: 'wmc-instEmpty__title', text: '还没有任何版本实例' }),
        el('div', { class: 'wmc-instEmpty__hint', text: '在「游戏下载」里选一个版本并点开始下载，装好后会出现在这里。' }),
        go,
      ]));
      return;
    }

    hooks.list.replaceChildren(...items.map((item) => {
      const name = el('div', { class: 'wmc-instCard__name' }, [
        el('span', { text: item.id }),
        /* ★ 第 109 轮（用户要求）：去掉「当前版本」徽标。
           它会在窄卡片里折成两行（「当前版」/「本」），很难看；
           而且首页已经明确显示当前版本，实例列表不需要再重复标一次。 */
        item.displayName && item.displayName !== item.id
          ? el('span', { class: 'wmc-instCard__state', text: `（${item.displayName}）` })
          : null,
      ]);

      const meta = el('div', { class: 'wmc-instCard__meta' }, [
        el('span', {}, ['游戏版本 ', el('b', { text: item.mcVersion || item.id })]),
        el('span', {}, ['加载器 ', el('b', { text: item.loader ? `${item.loader}${item.loaderVersion ? ' ' + item.loaderVersion : ''}` : '纯净版' })]),
        el('span', {}, ['体积 ', el('b', { text: item.sizeBytes ? formatBytes(item.sizeBytes) : '—' })]),
        el('span', {}, ['依赖 ', el('b', { text: item.libraries ? `${item.libraries} 个` : '—' })]),
        item.installedAt ? el('span', {}, ['安装于 ', el('b', { text: String(item.installedAt).slice(0, 10) })]) : null,
      ]);

      const isoTag = el('span', {
        class: `wmc-instCard__iso${item.isolated ? ' is-on' : ''}`,
        text: item.isolated ? '版本隔离' : '公共目录',
        attrs: { title: item.isolated ? '所有运行文件都在本实例目录内（存档/模组/配置/日志）' : '使用公共 .minecraft 目录，模组与存档共享' },
      });

      /* ★ 第 108 轮：运行中时显示「● 运行中 · 已跑 N 分钟」——
         用户之前开了游戏界面上看不出来，会以为没启动又点一次。 */
      const fmtElapsed = (ms) => {
        const sec = Math.floor((Number(ms) || 0) / 1000);
        if (sec < 60) return `${sec} 秒`;
        if (sec < 3600) return `${Math.floor(sec / 60)} 分钟`;
        return `${Math.floor(sec / 3600)} 小时 ${Math.floor((sec % 3600) / 60)} 分`;
      };
      const state = el('div', {
        class: `wmc-instCard__state${item.running ? ' wmc-instCard__state--running' : (item.complete ? '' : ' wmc-instCard__state--warn')}`,
        text: item.running
          ? `● 运行中 · 已跑 ${fmtElapsed(item.runningMs)}（PID ${item.runningPid}）`
          : (item.complete
            ? (item.hasVersionJson ? '文件就绪，可以启动' : '缺少版本 JSON，启动会提示')
            : `文件不完整：缺 ${(item.missingParts || ['依赖库 / 资源']).join('、')}（点「一键修复」补齐）`),
      });

      const launchBtn = el('button', {
        class: `wmc-primaryBtn${item.running ? ' wmc-primaryBtn--running' : ''}`,
        attrs: { type: 'button' },
        text: item.running ? '停止' : '启动',
      });
      // 注意：iconSvg 返回的是「字符串」，直接 append 会被当成纯文本渲染（会把卡片排版炸掉）。
      // 这里用 iconEl（内部 innerHTML）生成真正的 SVG 元素。
      const renameBtn = el('button', { class: 'wmc-ghostBtn wmc-ghostBtn--sm', attrs: { type: 'button', title: '重命名' } });
      renameBtn.append(iconEl('pencil', 13), el('span', { class: 'wmc-btnText', text: '重命名' }));
      const dirBtn = el('button', { class: 'wmc-ghostBtn wmc-ghostBtn--sm', attrs: { type: 'button', title: '打开目录' } });
      dirBtn.append(iconEl('folder', 13), el('span', { class: 'wmc-btnText', text: '目录' }));
      /* ★ 第 106 轮（用户要求）：版本设置 —— 图标/分类/内存/Java/服务器/导出 */
      const settingsBtn = el('button', { class: 'wmc-ghostBtn wmc-ghostBtn--sm', attrs: { type: 'button', title: '版本设置' } });
      settingsBtn.append(iconEl('gear', 13), el('span', { class: 'wmc-btnText', text: '设置' }));
      cleanups.push(on(settingsBtn, 'click', (event) => {
        event.stopPropagation();
        /* ★ 第 110 轮（用户要求）：改成跳转到**页面内子页**，不再弹窗。
           结构照抄 PCL2 PageInstanceLeft.xaml。 */
        shell?.navigate?.('instance-settings', {
          instanceId: item.id,
          instance: item,
          onChanged: () => { try { reload?.(); } catch { /* 忽略 */ } },
        });
      }));

      const removeBtn = el('button', { class: 'wmc-ghostBtn wmc-ghostBtn--sm wmc-dangerBtn', attrs: { type: 'button', title: '卸载（删除）这个版本' } });
      removeBtn.append(iconEl('close', 13), el('span', { class: 'wmc-btnText', text: '卸载' }));

      /* 一键修复：只在「文件不完整」时显示（痛点三）—— 只补缺失的库与素材，不重建目录 */
      const repairBtn = el('button', {
        class: 'wmc-repairBtn',
        attrs: { type: 'button', title: `补齐缺失：${(item.missingParts || []).join(' / ') || '依赖库与素材'}` },
      });
      repairBtn.append(iconEl('bolt', 13), el('span', { class: 'wmc-btnText', text: '一键修复' }));
      cleanups.push(on(repairBtn, 'click', async () => {
        repairBtn.disabled = true;
        repairBtn.classList.add('is-busy');
        const label = repairBtn.querySelector('.wmc-btnText');
        if (label) label.textContent = '修复中…';
        const off = bridge.onInstallProgress?.((payload) => {
          if (payload?.message && label) label.textContent = String(payload.message).slice(0, 14);
        });
        try {
          const result = await bridge.instancesRepair({ id: item.id });
          toastOk('修复完成', `${item.id} 已补齐（依赖库 ${(result.libraries?.downloaded || 0) + (result.libraries?.skipped || 0)} 个 · 资源 ${(result.assets?.downloaded || 0) + (result.assets?.skipped || 0)} 个）`);
          await load({ silent: true });
        } catch (error) {
          toastErr('修复失败', String(error?.message || error));
          repairBtn.disabled = false;
          repairBtn.classList.remove('is-busy');
          if (label) label.textContent = '一键修复';
        } finally {
          off?.();
        }
      }));

      cleanups.push(on(launchBtn, 'click', async () => {
        /* ★ 第 108 轮：运行中时这个按钮是「停止」 */
        if (item.running) {
          const again = launchBtn.dataset.armed;
          if (!again) {
            launchBtn.dataset.armed = '1';
            launchBtn.textContent = '确认停止?';
            setTimeout(() => { delete launchBtn.dataset.armed; launchBtn.textContent = '停止'; }, 4000);
            return;
          }
          delete launchBtn.dataset.armed;
          launchBtn.disabled = true;
          launchBtn.textContent = '停止中…';
          try {
            await bridge.instancesStop(item.id);
            toastOk('已停止', `${item.displayName || item.id} 已结束`);
            setTimeout(() => reload?.(), 600);
          } catch (e) {
            toastErr('停止失败', String(e?.message || e));
            launchBtn.disabled = false;
            launchBtn.textContent = '停止';
          }
          return;
        }
        launchBtn.disabled = true;
        launchBtn.textContent = '准备中…';
        try {
          try {
            const prefs = (await import('./wmc-prefs.js')).readPrefs();
            if (prefs.memOptimizeOnLaunch === true) await window.wmc.tools.memoryOptimize();
          } catch { /* 优化失败不影响启动 */ }
          const result = await bridge.launchGame({ version: item.id });
          if (result?.started === false && result.code === 'NO_JAVA') {
            // Java 缺失：先拦截，弹「自动下载 / 手动选择 / 取消」，装好后自动重试启动
            openJavaDialog({
              bridge,
              major: result.detail?.needJavaMajor || 21,
              onReady: () => launchBtn.click(),
            });
          } else if (result?.started === false && result.missing?.length) {
            openMissingDialog({
              version: item.id,
              reason: String(result.reason || '未启动'),
              missing: result.missing || [],
              onGoDownload: () => shell?.navigate('game'),
            });
          } else if (result?.started === false) {
            /* Java 闪退：红色弹窗展示真实报错（不再假装启动成功） */
            openCrashDialog({
              version: item.id,
              reason: String(result.reason || 'Java 进程未能保持运行'),
              code: result.code,
              exitCode: result.exitCode,
              livedMs: result.livedMs,
              logTail: result.logTail,
              stderr: result.stderr,
              stdout: result.stdout,
              logPath: result.logPath,
              /* 第 63 轮：把真实 Java 异常栈与调试日志路径传给弹窗 */
              javaStack: result.javaStack,
              realErrorLog: result.realErrorLog,
              hint: result.hint,
            });
          } else if (result?.started) {
            if (result.remapCleanup?.removed) {
              toastInfo('已清理 Fabric 缓存残片', `清理了 ${result.remapCleanup.removed} 个 .tmp 文件`);
            }
            toastOk('游戏已启动', `${item.id} · 依赖库 ${result.libraries || 0} 个`);
          }
        } catch (error) {
          toastErr('启动失败', String(error?.message || error));
        } finally {
          launchBtn.disabled = false;
          launchBtn.textContent = '启动';
        }
      }));

      cleanups.push(on(renameBtn, 'click', () => openRenameDialog({
        bridge,
        instance: item,
        onRenamed: () => load({ silent: true }),
      })));

      cleanups.push(on(dirBtn, 'click', async () => {
        try {
          const result = await bridge.instancesReveal({ id: item.id });
          if (result && result.ok === false) toastErr('打开目录失败', result.error || '路径不存在');
        } catch (error) {
          toastErr('打开目录失败', String(error?.message || error));
        }
      }));

      cleanups.push(on(removeBtn, 'click', () => openConfirmDialog({
        title: `卸载 ${item.id}`,
        confirmText: '确定删除',
        danger: true,
        body: [
          `确定要删除版本 ${item.id} 吗？此操作不可逆。`,
          `会真实删除磁盘上的目录：${item.dir}`,
          item.sizeBytes ? `将释放约 ${formatBytes(item.sizeBytes)} 空间。` : '',
          item.id === current ? '这是当前正在使用的版本，删除后首页的当前版本会被清空。' : '',
        ].filter(Boolean),
        onConfirm: async () => {
          const result = await bridge.instancesRemove({ id: item.id });
          toastOk('已卸载', `${item.id} 已删除${result?.configCleared ? '，并清空了当前版本' : ''}`);
          await load({ silent: true });
          return result;
        },
      })));

      const card = el('div', { class: `wmc-instCard${item.id === current ? ' is-current' : ''}` }, [
        el('div', {}, [name, meta, state]),
        el('div', { class: 'wmc-instCard__acts' }, [item.canRepair ? repairBtn : null, launchBtn, settingsBtn, renameBtn, dirBtn, removeBtn].filter(Boolean)),
      ]);
      return card;
    }));
  }

  if (hooks.refresh) {
    cleanups.push(on(hooks.refresh, 'click', () => { toastInfo('正在刷新', '重新扫描本地 versions'); load(); }));
  }

  load();

  return {
    element: host,
    reload: () => load({ silent: true }),
    destroy() { cleanups.forEach((fn) => fn()); cleanups.length = 0; },
  };
}