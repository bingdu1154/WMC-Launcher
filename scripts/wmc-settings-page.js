/**
 * WMC 启动器 · 启动器设置页（含个性化与语言切换）
 * ===========================================================================
 * 只做**渲染层**的外观设置 —— 不写 main/ 的代码，全部存 localStorage。
 *
 * 个性化可调项（都是 CSS 变量 / class，改了立即生效，不用重启）：
 *   ① 主题       浅色 / 深色 / 跟随系统
 *   ② 主色       7 套预设（松针绿 / 石板蓝 / 赤陶 / 麦黄 / 紫棠 / 墨黑 / 青瓷）
 *   ③ 面板材质   纯色 / 纸纹 / 颗粒
 *   ④ 圆角       硬角 / 标准 / 圆润
 *   ⑤ 界面密度   标准 / 紧凑
 *   ⑥ 字号       90% / 100% / 110%
 *   ⑦ 动效       开启 / 关闭
 *
 * ★ 约定：这里只碰 .wmc-scope 上的 class 和 CSS 变量，不碰任何业务逻辑。
 * ===========================================================================
 */
import { el, on } from './wmc-dom.js';
import { createSelect } from './wmc-custom-select.js';
import { t, getLocale, setLocale, onLocaleChange, AVAILABLE_LOCALES } from './i18n.js';
import { toastErr, toastOk } from './wmc-toast.js';
import { readPrefs, writePrefs, applyPrefs, DEFAULT_PREFS, ACCENTS, systemPrefersDark } from './wmc-prefs.js';

/* 偏好的读写与套用都搬到了 ./wmc-prefs.js（零依赖，避免循环导入）。
   这里只做 re-export，保持老的 import 路径仍然可用。 */
export {
  readPrefs, writePrefs, applyPrefs, systemPrefersDark,
  DEFAULT_PREFS, ACCENTS,
} from './wmc-prefs.js';

/* ══════════════════════════════════════════════════════════════════════════════
   ★ 第 129 轮恢复：制作者名单 / 参考名单
   ------------------------------------------------------------------------------
   第 125~127 轮做过，后来被误删。这里重建，品牌图标用 assets/brand/ 下的真实图。
   ══════════════════════════════════════════════════════════════════════════════ */

/** 冰度：内联 SVG（无官方图标） */
const AVATAR_BINGDU = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">'
  + '<defs><linearGradient id="bdg" x1="0" y1="0" x2="1" y2="1">'
  + '<stop offset="0%" stop-color="#BFE9F5"/><stop offset="55%" stop-color="#5FA8D3"/>'
  + '<stop offset="100%" stop-color="#2B3A42"/></linearGradient></defs>'
  + '<rect width="64" height="64" rx="14" fill="url(#bdg)"/>'
  + '<g fill="none" stroke="#F4FBFF" stroke-width="2.2" stroke-linecap="round" opacity="0.92">'
  + '<path d="M32 12v40M14 22l36 20M50 22L14 42"/></g>'
  + '<circle cx="32" cy="32" r="4.6" fill="#F4FBFF"/></svg>';

/* 小龙angel：真实头像（用户提供） */
const AVATAR_XLONG_IMG = 'assets/brand/xlong.jpg';


const AVATAR_DEEPSEEK_IMG = 'assets/brand/deepseek-mark.png';
const AVATAR_PCL2_IMG = 'assets/brand/pcl2.png';

const AVATAR_MCMOD_IMG = 'assets/brand/mcmod.png';

/** BMCLAPI：没有官方图标，自绘一个（蓝色圆 + 下载箭头，呼应「镜像加速」） */
const AVATAR_BMCLAPI = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">'
  + '<rect width="64" height="64" rx="14" fill="#1E4E79"/>'
  + '<circle cx="32" cy="32" r="18" fill="none" stroke="#8ECBFF" stroke-width="2" opacity="0.5"/>'
  + '<path d="M32 18v22M23 32l9 9 9-9" fill="none" stroke="#EAF6FF" stroke-width="3.2" '
  + 'stroke-linecap="round" stroke-linejoin="round"/>'
  + '<path d="M20 47h24" stroke="#EAF6FF" stroke-width="3" stroke-linecap="round"/></svg>';

/** MCIM：没有官方图标，自绘一个（青绿方块 + 镜像双箭头） */
const AVATAR_MCIM = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">'
  + '<defs><linearGradient id="mcg" x1="0" y1="0" x2="1" y2="1">'
  + '<stop offset="0%" stop-color="#3FBFA0"/><stop offset="100%" stop-color="#1B6B58"/>'
  + '</linearGradient></defs>'
  + '<rect width="64" height="64" rx="14" fill="url(#mcg)"/>'
  + '<path d="M22 26h16l-5-5M42 38H26l5 5" fill="none" stroke="#EAFBF5" stroke-width="3" '
  + 'stroke-linecap="round" stroke-linejoin="round"/></svg>';


/** 制作者名单 */
const AUTHORS = [
  {
    name: '冰度',
    role: '项目作者',
    desc: 'WMC 启动器的发起人与主要开发者，负责整体设计、核心功能与长期维护。',
    avatar: AVATAR_BINGDU,
    links: [{ label: '爱发电主页', url: 'https://ifdian.net/a/aqwe1' }],
  },
  {
    name: '小龙angel',
    role: '赞助商',
    desc: '为本项目提供经济支持。',
    avatarImg: AVATAR_XLONG_IMG,
    links: [
      { label: 'B 站主页', url: 'https://space.bilibili.com/3546910474373355' },
      { label: '爱发电主页', url: 'https://afdian.com/a/xlong_angel' },
    ],
  },
  {
    name: 'DeepSeek',
    role: 'AI 协作开发',
    desc: '参与大量功能实现与缺陷修复：版本安装与启动链路、Modrinth / CurseForge 接入、'
      + '整合包导入导出、界面重构与自动化测试。',
    avatarImg: AVATAR_DEEPSEEK_IMG,
    links: [{ label: '官网 / 在线使用', url: 'https://chat.deepseek.com/' }],
  },
];

/** 参考名单 */
const REFERENCES = [
  {
    name: 'PCL2（Plain Craft Launcher 2）',
    role: '参考实现',
    desc: '版本设置的分页结构、.mrpack 导出格式、CurseForge 多 CDN 地址修正、'
      + 'MC 百科译名库方案，均参考自 PCL2 的开源实现。',
    avatarImg: AVATAR_PCL2_IMG,
    links: [{ label: '爱发电主页', url: 'https://ifdian.net/a/LTcat' }],
  },
  {
    name: 'bangbang93（BMCLAPI）',
    role: '镜像加速',
    desc: '提供 BMCLAPI 镜像源与 Forge 安装工具。启动器的游戏下载、依赖库、'
      + '资源素材都可通过该镜像加速，国内用户下载速度因此快很多。',
    avatar: AVATAR_BMCLAPI,
    links: [
      { label: '赞助镜像源', url: 'https://ifdian.net/a/bangbang93' },
      { label: 'bmclapi.bangbang93.com', url: 'https://bmclapi.bangbang93.com/' },
    ],
  },
  {
    name: 'MC 百科（mcmod.cn）',
    role: '中文译名',
    desc: '提供了模组名称的中文翻译和大量相关信息。启动器内置的 2.7 万条译名数据'
      + '源自 MC 百科，搜索框输入中文也能找到对应的模组。',
    avatarImg: AVATAR_MCMOD_IMG,
    links: [{ label: '打开百科', url: 'https://www.mcmod.cn/' }],
  },
  {
    name: 'z0z0r4（MCIM）',
    role: '资源镜像',
    desc: '提供 MCIM 社区资源镜像。CurseForge 的接口和文件下载经由 mcimirror 中转，'
      + '解决了国内直连 CurseForge 经常超时的问题。',
    avatar: AVATAR_MCIM,
    links: [{ label: 'MCIM 主页', url: 'https://mcimirror.top/' }],
  },
];

/** 单条致谢卡片 */
function creditCard(person) {
  const avatar = el('div', { class: 'wmc-credit__avatar' });
  if (person.avatarImg) {
    avatar.append(el('img', {
      class: 'wmc-credit__img',
      attrs: { src: person.avatarImg, alt: person.name },
    }));
    avatar.classList.add('has-img');
  } else if (person.avatar) {
    avatar.innerHTML = person.avatar;
  }

  const links = (person.links || []).map((lk) => el('a', {
    class: 'wmc-credit__link',
    attrs: { href: lk.url, target: '_blank', rel: 'noreferrer noopener' },
    text: lk.label + ' ↗',
  }));

  return el('div', { class: 'wmc-credit' }, [
    avatar,
    el('div', { class: 'wmc-credit__body' }, [
      el('div', { class: 'wmc-credit__head' }, [
        el('span', { class: 'wmc-credit__name', text: person.name }),
        person.role ? el('span', { class: 'wmc-credit__role', text: person.role }) : null,
      ].filter(Boolean)),
      el('div', { class: 'wmc-credit__desc', text: person.desc || '' }),
      links.length ? 
        el('div', { class: 'wmc-credit__links' }, links) : null,
    ].filter(Boolean)),
  ]);
}


/** 页面入口（返回 destroy 函数，外壳切换页面时调用） */
export function mountSettingsPage(host, api = {}, params = {}) {
  const root = el('div', { class: 'wmc-set' });
  host.replaceChildren(root);

  const cleanups = [];

  /* ★ 第 133 轮：「检测更新」的真实状态（跨 render 保留） */
  const upd = {
    version: '',        // 当前版本（真实，来自 package.json 的 version）
    checked: false,
    busy: false,
    configured: false,
    latest: '',
    hasUpdate: false,
    canDownload: false, // notify 模式下给「下载更新」按钮
    zipPath: '',        // 已下载的更新包
    assetKind: '',      // installer / zip
    reason: '',
    progress: 0,
    stage: '',
    notes: '',          // 版本说明（GitHub Release body / 清单 notes）
    sourceType: '',     // github / manifest
    sourceRepo: '',
    sourceUrl: '',
    modes: [],          // 四档策略（主进程给）
    mode: 'auto',
    packaged: false,
    pending: null,      // 待重启安装
  };

  /* 主进程桥接：优先用外面传进来的，没有就用 window.wmc（预览环境可能两者都没有） */
  /* ★ 第 133 轮：设置页拿到的 api.bridge 是裁剪过的包装（只有 IPC_MAP 里那些），
     不包含 system / update。所以这里优先用 preload 暴露的 window.wmc 本体。 */
  const updBridge = (typeof window !== 'undefined' && window.wmc)
    || api.bridge
    || {};

  function section(title, children, hint) {
    return el('div', { class: 'wmc-set__section' }, [
      el('div', { class: 'wmc-set__head' }, [
        el('div', { class: 'wmc-set__title', text: title }),
        hint ? el('div', { class: 'wmc-set__hint', text: hint }) : null,
      ].filter(Boolean)),
      el('div', { class: 'wmc-set__body' }, children.filter(Boolean)),
    ]);
  }

  function row(label, control, note) {
    return el('div', { class: 'wmc-set__row' }, [
      el('div', { class: 'wmc-set__label', text: label }),
      el('div', { class: 'wmc-set__ctl' }, [
        control,
        note ? el('div', { class: 'wmc-set__note', text: note }) : null,
      ].filter(Boolean)),
    ]);
  }

  /* ══════════════════════════════════════════════════════════════════════════
     ★ 第 133 轮（用户要求）：「在关于里面加个检测更新，检测到新版本自动下载更新，
       写真实信息，不能有假」
     -------------------------------------------------------------------------
     这里只做呈现，所有判断都在主进程 wmc-update-service.js：
       · 没配置更新源 → 如实显示「未配置更新源」+ 填写入口
       · 已是最新     → 显示真实版本号
       · 有新版本     → 按用户要求**自动开始下载**，显示真实进度
       · 下载完成     → 显示「重启并安装」
     ══════════════════════════════════════════════════════════════════════════ */

  /**
   * ★ 第 134 轮（用户要求方案 A）：检测更新 —— 支持 GitHub Releases 和自建清单
   * ---------------------------------------------------------------------------
   * 四档策略对齐 PCL2 的 PageSetupSystem.xaml:126；
   * 「退出时安装」对应 PCL2 的 IsUpdateWaitingRestart。
   * 所有状态来自主进程真实返回，界面不编任何版本号。
   */
  function renderUpdateBlock() {
    const versionValue = el('span', {
      class: 'wmc-set__value',
      text: upd.version ? 'WMC v' + upd.version : '读取中…',
    });

    const statusText = el('div', {
      class: 'wmc-set__updStatus',
      text: upd.busy ? (upd.stage || '处理中…') : (upd.reason || '尚未检测'),
    });

    const barWrap = el('div', { class: 'wmc-set__updBarWrap' });
    const bar = el('div', { class: 'wmc-set__updBar' });
    bar.style.width = Math.round((upd.progress || 0) * 100) + '%';
    barWrap.append(bar);
    barWrap.style.display = upd.busy && upd.progress > 0 ? '' : 'none';

    /* 更新源输入：owner/repo 或清单地址 */
    const sourceInput = el('input', {
      class: 'wmc-set__input',
      attrs: {
        type: 'text',
        placeholder: 'GitHub 仓库 owner/repo，或清单地址 https://…/update.json',
        value: upd.sourceText || upd.sourceRepo || upd.sourceUrl || '',
      },
    });

    /* 四档策略 */
    const modeSel = createSelect({
      items: upd.modes.map((m) => ({ value: m.value, label: m.label, hint: m.desc })),
      value: upd.mode || 'auto',
      minWidth: '210px',
      onChange: async (v) => {
        try {
          await updBridge.update.setSource({ mode: v });
          upd.mode = v;
          toastOk('更新策略已保存', (upd.modes.find((m) => m.value === v) || {}).label || v);
        } catch (error) {
          upd.reason = '保存策略失败：' + String(error?.message || error).slice(0, 100);
          render();
        }
      },
    });

    const saveBtn = el('button', {
      class: 'wmc-set__btn',
      attrs: { type: 'button' },
      text: '保存更新源',
    });
    const sourceRow = el('div', { class: 'wmc-set__sourceRow' }, [sourceInput, saveBtn]);

    const checkBtn = el('button', {
      class: 'wmc-set__btn',
      attrs: { type: 'button' },
      text: upd.busy ? '处理中…' : '检测更新',
    });
    if (upd.busy) checkBtn.disabled = true;

    /* 有新版本但还没下载（仅 notify 模式）→ 给下载按钮 */
    const dlBtn = el('button', {
      class: 'wmc-set__btn',
      attrs: { type: 'button' },
      text: '下载更新',
    });
    dlBtn.style.display = upd.canDownload ? '' : 'none';

    const installNowBtn = el('button', {
      class: 'wmc-set__btn wmc-set__btn--primary',
      attrs: { type: 'button' },
      text: upd.packaged ? '立即安装并重启' : '立即安装',
    });
    installNowBtn.style.display = upd.zipPath ? '' : 'none';

    const laterBtn = el('button', {
      class: 'wmc-set__btn',
      attrs: { type: 'button' },
      text: '退出时安装',
    });
    laterBtn.style.display = upd.zipPath && !upd.pending ? '' : 'none';

    /* 待安装提示：和主状态文字区分开，避免两行说同一件事 */
    const pendingNote = el('div', {
      class: 'wmc-set__updStatus wmc-set__updPending',
      text: upd.pending ? ('待安装 v' + (upd.pending.version || '?') + '（关闭启动器时自动应用）') : '',
    });
    pendingNote.style.display = upd.pending && !/已排入队列/.test(upd.reason || '') ? '' : 'none';

    /* ---------------- 检测 ---------------- */
    cleanups.push(on(checkBtn, 'click', async () => {
      if (upd.busy) return;
      upd.busy = true; upd.progress = 0; upd.stage = '正在检测…'; upd.reason = '';
      upd.canDownload = false;
      render();
      try {
        const r = await updBridge.update.check();
        upd.checked = true;
        upd.configured = Boolean(r?.configured);
        upd.version = String(r?.currentVersion || upd.version || '');
        upd.latest = String(r?.latestVersion || '');
        upd.sourceType = String(r?.sourceType || '');
        upd.mode = String(r?.mode || upd.mode);
        upd.notes = String(r?.notes || '');

        if (!r?.configured) { upd.reason = r?.reason || '未配置更新源'; return; }
        if (!r?.ok) { upd.reason = r?.reason || '检测失败'; return; }
        if (!r?.hasUpdate) { upd.reason = r?.reason || '已是最新版本'; return; }

        /* 有新版本 */
        upd.reason = r?.reason || ('发现新版本 v' + upd.latest);
        upd.assetKind = String(r?.assetKind || '');

        if (upd.mode === 'auto') {
          /* 自动下载（PCL2 的「有新版本时自动下载」） */
          upd.stage = '发现 v' + upd.latest + '，开始下载…';
          render();
          const dl = await doDownload();
          if (dl?.ok) {
            upd.zipPath = String(dl.path || '');
            upd.assetKind = String(dl.assetKind || upd.assetKind);
            upd.reason = dl.skipped
              ? ('更新包已存在且校验通过（v' + upd.latest + '）')
              : ('已下载 v' + upd.latest + '，可立即安装或退出时安装');
          } else {
            upd.reason = dl?.reason || '下载失败';
          }
        } else {
          /* notify / security：只提示，给手动下载按钮 */
          upd.canDownload = true;
        }
      } catch (error) {
        upd.reason = '检测失败：' + String(error?.message || error).slice(0, 120);
      } finally {
        upd.busy = false; upd.stage = ''; upd.progress = 0;
        render();
      }
    }));

    /* ---------------- 手动下载（notify 模式） ---------------- */
    cleanups.push(on(dlBtn, 'click', async () => {
      if (upd.busy) return;
      upd.busy = true; upd.progress = 0; upd.stage = '开始下载…';
      render();
      try {
        const dl = await doDownload();
        if (dl?.ok) {
          upd.zipPath = String(dl.path || '');
          upd.assetKind = String(dl.assetKind || upd.assetKind);
          upd.canDownload = false;
          upd.reason = '已下载 v' + upd.latest + '，可立即安装或退出时安装';
        } else {
          upd.reason = dl?.reason || '下载失败';
        }
      } catch (error) {
        upd.reason = '下载失败：' + String(error?.message || error).slice(0, 120);
      } finally {
        upd.busy = false; upd.stage = ''; upd.progress = 0;
        render();
      }
    }));

    /* ---------------- 保存更新源 ---------------- */
    cleanups.push(on(saveBtn, 'click', async () => {
      const text = String(sourceInput.value || '').trim();
      try {
        const r = await updBridge.update.setSource({ repo: text, url: text });
        upd.sourceRepo = String(r?.repo || '');
        upd.sourceUrl = String(r?.url || '');
        upd.sourceType = String(r?.type || '');
        upd.checked = false;
        upd.reason = r?.type
          ? (r.type === 'github' ? ('已保存 GitHub 仓库：' + r.repo) : ('已保存清单地址：' + r.url))
          : '更新源已清除';
        toastOk('更新源已保存', r?.repo || r?.url || '已清除');
        render();
      } catch (error) {
        upd.reason = '保存失败：' + String(error?.message || error).slice(0, 100);
        render();
      }
    }));

    /* ---------------- 立即安装（抽成函数，弹窗和按钮共用） ---------------- */
    async function doInstallNow() {
      if (upd.busy || !upd.zipPath) return;
      upd.busy = true; upd.stage = '正在安装…'; upd.progress = 0;
      render();
      try {
        const r = await updBridge.update.apply({
          packagePath: upd.zipPath,
          version: upd.latest,
          assetKind: upd.assetKind,
        });
        if (r?.ok) {
          if (r.action === 'installer-launched') {
            upd.reason = '安装程序已启动，启动器即将退出…';
          } else {
            upd.reason = '已更新 ' + (r.copied || 0) + ' 个文件，重启后生效';
            toastOk('更新完成', '请关闭并重新打开启动器');
          }
        } else {
          upd.reason = r?.reason || '安装失败';
          toastErr('安装失败', String(r?.reason || '').slice(0, 90));
        }
      } catch (error) {
        upd.reason = '安装失败：' + String(error?.message || error).slice(0, 120);
        toastErr('安装失败', String(error?.message || error).slice(0, 90));
      } finally {
        upd.busy = false; upd.stage = '';
        render();
      }
    }
    cleanups.push(on(installNowBtn, 'click', doInstallNow));

    /* ---------------- 退出时安装（PCL2 的待重启标记） ---------------- */
    async function doInstallLater() {
      if (!upd.zipPath) return;
      try {
        const r = await updBridge.update.setPending({
          packagePath: upd.zipPath,
          version: upd.latest,
          assetKind: upd.assetKind,
        });
        upd.pending = r?.pending || null;
        upd.reason = upd.pending
          ? ('已排入队列，关闭启动器时安装 v' + upd.latest)
          : '排入队列失败';
        toastOk('已排入队列', '下次关闭启动器时自动安装');
        render();
      } catch (error) {
        upd.reason = '排入队列失败：' + String(error?.message || error).slice(0, 100);
        render();
      }
    }
    cleanups.push(on(laterBtn, 'click', doInstallLater));

    /* ★ 第 135 轮：不再用 row() 两列布局 —— 控件区很高，
       左列只放一个「检查更新」标签会空出一大条。改成整行全宽。 */
    const verRow = row(t('settings.version'), versionValue);
    verRow.classList.add('wmc-set__row--wide');
    return [
      verRow,
      el('div', { class: 'wmc-set__updBlock' }, [
        el('div', { class: 'wmc-set__updHead' }, [
          el('span', { class: 'wmc-set__updTitle', text: t('settings.update') }),
          el('div', { class: 'wmc-set__updateBtns' }, [checkBtn, dlBtn, installNowBtn, laterBtn].filter(Boolean)),
        ]),
        statusText,
        barWrap,
        sourceRow,
        pendingNote,
        el('div', { class: 'wmc-set__updMode' }, [
          el('span', { class: 'wmc-set__updModeLabel', text: '更新策略' }),
          modeSel.element,
        ]),
      ].filter(Boolean)),
    ];
  }

  /** 下载（带进度） */
  async function doDownload() {
    const off = updBridge.update.onProgress((p) => {
      upd.stage = String(p?.message || '');
      upd.progress = Number(p?.progress || 0);
      upd.busy = true;
      render();
    });
    try {
      return await updBridge.update.download();
    } finally {
      try { off && off(); } catch { /* 忽略 */ }
    }
  }

  /* 读真实版本号 + 更新源配置（页面挂载时执行一次） */
  async function initUpdateState() {
    if (!updBridge.system?.info) {
      upd.reason = '当前环境不支持更新检测（缺 system 接口）';
      return;
    }
    try {
      const info = await updBridge.system.info();
      upd.version = String(info?.launcherVersion || '');
    } catch { /* 读不到就保持空，界面显示「读取中…」 */ }
    try {
      const src = await updBridge.update.getSource();
      upd.sourceType = String(src?.type || '');
      upd.sourceRepo = String(src?.repo || '');
      upd.sourceUrl = String(src?.url || '');
      upd.mode = String(src?.mode || 'auto');
      upd.modes = Array.isArray(src?.modes) && src.modes.length ? src.modes : upd.modes;
      upd.packaged = Boolean(src?.packaged);
      upd.pending = src?.pending || null;
      upd.configured = Boolean(src?.type);
    } catch { /* 忽略 */ }
    if (!upd.version) return;
    render();
  }

  /** 分段选择器：2~4 个选项比下拉更快，外观设置用它更合适 */
  function segmented(items, value, onChange, ariaLabel) {
    const box = el('div', {
      class: 'wmc-set__seg',
      attrs: { role: 'radiogroup', 'aria-label': ariaLabel || '' },
    });
    for (const item of items) {
      const active = String(item.value) === String(value);
      const btn = el('button', {
        class: 'wmc-set__segBtn' + (active ? ' is-active' : ''),
        attrs: { type: 'button', role: 'radio', 'aria-checked': active ? 'true' : 'false' },
        text: item.label,
      });
      cleanups.push(on(btn, 'click', () => onChange(item.value)));
      box.append(btn);
    }
    return box;
  }

  const set = (patch) => {
    writePrefs({ ...readPrefs(), ...patch });
    applyPrefs();
    render();
  };

  function render() {
    const prefs = readPrefs();
    /* 每次重绘前把上一次的事件监听全部解绑，避免叠加 */
    for (const fn of cleanups.splice(0)) fn();

    /* ---- 语言 ---- */
    const langSel = createSelect({
      items: AVAILABLE_LOCALES.map((l) => ({ value: l.value, label: l.label })),
      value: getLocale(),
      minWidth: 150,
      onChange: (v) => {
        setLocale(v);
        toastOk(t('toast.saved'), '');
        render();
      },
    });
    cleanups.push(() => langSel.destroy?.());

    /* ---- 主题 ---- */
    const themeSeg = segmented([
      { value: 'light', label: t('settings.themeLight') },
      { value: 'dark', label: t('settings.themeDark') },
      { value: 'auto', label: t('settings.themeAuto') },
    ], prefs.theme, (v) => set({ theme: v }), t('settings.theme'));

    /* ---- 主色 ---- */
    const accentBox = el('div', { class: 'wmc-set__accents' });
    for (const a of ACCENTS) {
      const active = String(prefs.accent || '') === a.value;
      const btn = el('button', {
        class: 'wmc-set__accent' + (active ? ' is-active' : ''),
        attrs: { type: 'button', title: a.label, 'aria-label': a.label },
      });
      btn.style.setProperty('--dot', a.color);
      cleanups.push(on(btn, 'click', () => set({ accent: a.value })));
      accentBox.append(btn);
    }
    const accentName = el('span', {
      class: 'wmc-set__accentName',
      text: (ACCENTS.find((a) => a.value === String(prefs.accent || '')) || ACCENTS[0]).label,
    });
    const accentWrap = el('div', { class: 'wmc-set__accentWrap' }, [accentBox, accentName]);

    /* ---- 面板材质 ---- */
    const matSeg = segmented([
      { value: 'flat', label: t('settings.materialFlat') },
      { value: 'paper', label: t('settings.materialPaper') },
      { value: 'grain', label: t('settings.materialGrain') },
    ], prefs.material, (v) => set({ material: v }), t('settings.material'));

    /* ---- 圆角 ---- */
    const radiusSeg = segmented([
      { value: 'sharp', label: t('settings.radiusSharp') },
      { value: 'normal', label: t('settings.radiusNormal') },
      { value: 'soft', label: t('settings.radiusSoft') },
    ], prefs.radius, (v) => set({ radius: v }), t('settings.radius'));

    /* ---- 密度 ---- */
    const densitySeg = segmented([
      { value: 'normal', label: t('settings.densityNormal') },
      { value: 'compact', label: t('settings.densityCompact') },
    ], prefs.density, (v) => set({ density: v }), t('settings.density'));

    /* ---- 字号 ---- */
    const fontSeg = segmented([
      { value: '0.9', label: '90%' },
      { value: '1', label: '100%' },
      { value: '1.1', label: '110%' },
    ], String(prefs.fontScale || 1), (v) => set({ fontScale: Number(v) }), t('settings.fontScale'));

    /* ---- 动效 ---- */
    const motionSeg = segmented([
      { value: 'on', label: t('settings.motionOn') },
      { value: 'off', label: t('settings.motionOff') },
    ], prefs.motion, (v) => set({ motion: v }), t('settings.motion'));

    /* ---- 恢复默认 ---- */
    const resetBtn = el('button', {
      class: 'wmc-set__btn',
      attrs: { type: 'button' },
      text: t('settings.resetAppearance'),
    });
    cleanups.push(on(resetBtn, 'click', () => {
      writePrefs({ ...DEFAULT_PREFS });
      applyPrefs();
      toastOk(t('settings.resetAppearance'), '');
      render();
    }));

    root.replaceChildren(
      section(t('settings.appearance'), [
        row(t('settings.language'), langSel.element, t('settings.languageHint')),
        row(t('settings.theme'), themeSeg, prefs.theme === 'auto' ? t('settings.themeHint') : null),
        row(t('settings.accent'), accentWrap, t('settings.accentHint')),
        row(t('settings.material'), matSeg),
        row(t('settings.radius'), radiusSeg),
        row(t('settings.density'), densitySeg),
        row(t('settings.fontScale'), fontSeg),
        row(t('settings.motion'), motionSeg, t('settings.motionHint')),
        el('div', { class: 'wmc-set__actions' }, [resetBtn]),
      ], t('settings.personalHint')),
      section(t('settings.about'), [
        ...renderUpdateBlock(),
        row(t('settings.dataSource'), el('span', { class: 'wmc-set__value', text: 'Modrinth · CurseForge · Mojang 官方清单' })),
      ]),
      /* ★ 第 129 轮恢复：制作者名单 + 参考名单 */
      section(t('settings.authors'), AUTHORS.map(creditCard)),
      section(t('settings.references'), REFERENCES.map(creditCard)),
    );
  }

  render();

  /* ★ 第 133 轮：读真实版本号与更新源配置（失败就保持「读取中…」，不编数据） */
  initUpdateState();

  /* 语言切换后本页要重绘 —— 否则切完 English 这一页仍然是中文
     （外壳只重绘导航和页面标题，页面内部的文案各页自己负责）。 */
  cleanups.push(onLocaleChange(() => { render(); }));

  /* 跟随系统时，系统换主题要跟着换 */
  let mql = null;
  if (readPrefs().theme === 'auto' && window.matchMedia) {
    mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyPrefs();
    mql.addEventListener?.('change', onChange);
    cleanups.push(() => mql.addEventListener && mql.removeEventListener('change', onChange));
  }

  return () => {
    for (const fn of cleanups.splice(0)) fn();
    mql = null;
  };
}
