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
import { readPrefs, writePrefs, applyPrefs, DEFAULT_PREFS, ACCENTS, systemPrefersDark, accentFromHex } from './wmc-prefs.js';
import { PANO_THEMES } from './wmc-panorama.js';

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
/* ★ 第 215 轮：Verse 启动器官网图标 */
const AVATAR_VERSE_IMG = 'assets/credits/versepc2.png';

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
    name: 'Verse 启动器（VersePc2）',
    role: '参考实现',
    desc: '液态玻璃折射引擎（SVG 位移贴图）、MC 全景渲染（BoxGeometry + BackSide + 面序）、'
      + '页面贴边渐隐曲线、简约导航的折叠交互，均参考其开源实现。',
    avatarImg: AVATAR_VERSE_IMG,
    links: [{ label: '官网', url: 'https://verselauncher.cn/' }],
  },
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

  /* JVM 预设存在主进程配置里（不是 localStorage），所以这里维护一份内存副本：
     进入设置页时异步拉一次，写入时同步更新副本并推给主进程。 */
  let jvmPresetCache = 'balanced';
  function readPrefsJvm() { return jvmPresetCache; }
  function writeJvmPreset(v) {
    jvmPresetCache = String(v || 'balanced');
    try {
      const api = updBridge.configPatch;
      if (typeof api === 'function') api({ jvmPreset: jvmPresetCache }).catch(() => {});
    } catch { /* 忽略 */ }
  }
  try {
    const getCfg = updBridge.configGet;
    if (typeof getCfg === 'function') {
      Promise.resolve(getCfg()).then((c) => {
        if (c && c.jvmPreset) jvmPresetCache = String(c.jvmPreset);
      }).catch(() => {});
    }
  } catch { /* 忽略 */ }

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


  /**
   * 主题外观：卡片式（黑色 / 白色 / 跟随系统 / 自定义）
   * ---------------------------------------------------------------
   * 每张卡三个圆点，跟截图一致：
   *   圆点① = 侧栏底色  圆点② = 主面板底色  圆点③ = 文字色
   * 「跟随系统」的中间点做成半黑半白，表示跟着系统走。
   */
  function themeCards(value, onChange, accentColor) {
    const DARK = { rail: '#2A2C2B', panel: '#3A3D3C', ink: '#EFEDE6' };
    const LIGHT = { rail: '#F2F0EA', panel: '#FFFFFF', ink: '#23201C' };
    const items = [
      { value: 'dark', label: t('settings.themeCardDark') || t('settings.themeDark'), dots: [DARK.rail, DARK.panel, DARK.ink], kind: 'solid' },
      { value: 'light', label: t('settings.themeCardLight') || t('settings.themeLight'), dots: [LIGHT.rail, LIGHT.panel, LIGHT.ink], kind: 'solid' },
      { value: 'auto', label: t('settings.themeAuto'), dots: ['#FFFFFF', 'split', '#3A3D3C'], kind: 'split' },
      { value: 'custom', label: t('settings.themeCustom') || '自定义', dots: [accentColor || '#3D6B4F', '#C9CCC6', '#8B8F8A'], kind: 'solid' },
    ];

    const box = el('div', { class: 'wmc-themeCards', attrs: { role: 'radiogroup', 'aria-label': t('settings.theme') } });

    for (const item of items) {
      const active = String(item.value) === String(value);
      const card = el('button', {
        class: 'wmc-themeCard' + (active ? ' is-active' : ''),
        attrs: { type: 'button', role: 'radio', 'aria-checked': active ? 'true' : 'false' },
      });

      const dots = el('div', { class: 'wmc-themeCard__dots' });
      for (const d of item.dots) {
        dots.append(el('span', {
          class: 'wmc-themeCard__dot' + (d === 'split' ? ' is-split' : ''),
          style: d === 'split' ? {} : { background: d },
        }));
      }

      card.append(dots, el('div', { class: 'wmc-themeCard__label', text: item.label }));
      cleanups.push(on(card, 'click', () => onChange(item.value)));
      box.append(card);
    }
    return box;
  }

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
    const accentNow = (ACCENTS.find((a) => a.value === String(prefs.accent || '')) || ACCENTS[0]);
    const themeSeg = themeCards(
      prefs.theme,
      (v) => {
        set({ theme: v });
        /* 选「自定义」→ 立刻展开取色器；选其它 → 收起 */
        customRow.hidden = v !== 'custom';
      },
      accentNow.color,
    );

    /* ---- 自定义主题色（只在「自定义」卡片选中时出现） ----
       [第 184 轮] 用户指出的就是这里：选「自定义」本身没有意义，
       真正要做的是**挑一个颜色当主题色**。所以选中后立刻展开取色器。 */
    const customRow = el('div', { class: 'wmc-set__customColor' });
    const bgNow = /^#[0-9a-fA-F]{6}$/.test(String(prefs.customBg || '')) ? prefs.customBg : '#FCFBF8';
    const colorInput = el('input', {
      class: 'wmc-set__colorInput',
      attrs: { type: 'color', 'aria-label': '自定义背景色' },
    });
    /* el() 不支持 input value，单独设 */
    colorInput.value = bgNow;

    const colorText = el('div', {
      class: 'wmc-set__colorText',
      text: '选一个颜色作为整片背景：窗口底色、面板底色都会跟着变，文字会自动换成深色或浅色。按钮颜色请用下面的「主题色」。',
    });
    const colorVal = el('code', { class: 'wmc-set__colorVal', text: colorInput.value.toUpperCase() });

    /* 拖动取色器时**不能整页重绘** —— render() 会把 input 换掉，
       原生取色面板立刻关闭，颜色根本拖不动。
       所以这里只写偏好 + 套用样式，不重建页面。 */
    /* ★ 第 211 轮：拖动取色器时 input 事件一帧能来好几次，
       每次都跑 applyPrefs（遍历所有 scope、写十几个变量）会明显卡。
       这里用 requestAnimationFrame 合帧，最多每帧应用一次。 */
    let bgRaf = 0;
    cleanups.push(on(colorInput, 'input', () => {
      const hex = String(colorInput.value || '').toLowerCase();
      colorVal.textContent = hex.toUpperCase();
      if (bgRaf) return;
      bgRaf = requestAnimationFrame(() => {
        bgRaf = 0;
        writePrefs({ ...readPrefs(), customBg: hex, theme: 'custom' });
        applyPrefs();
      });
    }));
    /* 松手后再重绘一次，把卡片上的圆点同步成新颜色 */
    cleanups.push(on(colorInput, 'change', () => {
      render();
    }));

    customRow.append(
      el('div', { class: 'wmc-set__customColorRow' }, [colorInput, colorVal]),
      colorText,
    );
    customRow.hidden = prefs.theme !== 'custom';

    /* ---- 主色 ---- */
    const accentBox = el('div', { class: 'wmc-set__accents' });

    /* ★ 第 188 轮（用户要求）：主题色的**第一个色块**就是自定义取色器。
       不再单独占一块，也不要「使用浅色背景」开关。 */
    const customAccentHex = /^#[0-9a-fA-F]{6}$/.test(String(prefs.accent || '')) ? String(prefs.accent) : '';
    const customPick = el('label', {
      class: 'wmc-set__accent wmc-set__accent--custom' + (customAccentHex ? ' is-active' : ''),
      attrs: { title: '自定义主题色', 'aria-label': '自定义主题色' },
    });
    customPick.style.setProperty('--dot', customAccentHex || '#8B8F8A');
    const customAccentInput = el('input', {
      class: 'wmc-set__accentInput',
      attrs: { type: 'color', 'aria-label': '自定义主题色' },
    });
    customAccentInput.value = customAccentHex || '#3D6B4F';
    cleanups.push(on(customAccentInput, 'input', () => {
      const hex = String(customAccentInput.value || '').toLowerCase();
      customPick.style.setProperty('--dot', hex);
      customPick.classList.add('is-active');
      writePrefs({ ...readPrefs(), accent: hex });
      applyPrefs();
    }));
    cleanups.push(on(customAccentInput, 'change', () => render()));
    customPick.append(customAccentInput);
    accentBox.append(customPick);

    for (const a of ACCENTS) {
      const active = String(prefs.accent || '') === a.value;
      const btn = el('button', {
        class: 'wmc-set__accent' + (active ? ' is-active' : ''),
        attrs: { type: 'button', title: a.label, 'aria-label': a.label },
      });
      btn.style.setProperty('--dot', a.color);
      cleanups.push(on(btn, 'click', () => {
        /* 选主题色本质就是自定义主题：不同时切主题，第一次点击看不到变化（用户反馈要点两次） */
        set({ accent: a.value, theme: 'custom' });
        customPick.classList.remove('is-active');
      }));
      accentBox.append(btn);
    }
    const accentName = el('span', {
      class: 'wmc-set__accentName',
      text: (ACCENTS.find((a) => a.value === String(prefs.accent || '')) || ACCENTS[0]).label,
    });
    const accentWrap = el('div', { class: 'wmc-set__accentWrap' }, [accentBox, accentName]);

    /* ══════════════════════════════════════════════════════════════════
       ★ 第 187 轮（用户给的参考图）：自定义主题色 = 一排色点 + 十六进制值
       不用系统取色板——那种小窗口在小尺寸里根本拖不准。
       ══════════════════════════════════════════════════════════════════ */
    /* ══════════════════════════════════════════════════════════════════════
       ★ 第 196 轮（用户要求）：背景
       无背景 / MC 全景 / 自定义图片 / 自定义视频
       视频**原样播放不转码**，清晰度和原文件一致。
       ══════════════════════════════════════════════════════════════════════ */
    const BG_KINDS = [
      { value: 'none', label: '无背景' },
      { value: 'panorama', label: 'MC 全景' },
      { value: 'image', label: '自定义图片' },
      { value: 'video', label: '自定义视频' },
    ];
    const bgBox = el('div', { class: 'wmc-set__bgKinds' });
    const bgHint = el('div', { class: 'wmc-set__bgHint' });
    const bgPick = el('button', { class: 'wmc-btn', attrs: { type: 'button' }, text: '选择文件…' });
    const bgFile = el('div', { class: 'wmc-set__bgFile' });
    const bgDim = el('input', {
      class: 'wmc-set__bgDim',
      attrs: { type: 'range', min: '0', max: '0.8', step: '0.02', 'aria-label': '背景压暗' },
    });
    const bgDimVal = el('span', { class: 'wmc-set__bgDimVal' });

    /* ★ 第 200 轮：这个崩溃是 TDZ —— refreshBgUi 里引用了下面才声明的
       soundChk / gamePanoRow，函数一调用就 ReferenceError，设置页整页打不开。
       解决：先用 let 声明（此时已是 undefined，可安全读），后面再赋值。 */
    let soundChk = null;
    let soundRow = null;
    let gamePanoChk = null;
    let gamePanoRow = null;

    const refreshBgUi = () => {
      const cur = readPrefs();
      for (const btn of bgBox.querySelectorAll('.wmc-set__bgKind')) {
        btn.classList.toggle('is-active', btn.dataset.kind === cur.bgKind);
      }
      const kind = cur.bgKind;
      const needFile = kind === 'image' || kind === 'video';
      bgPick.hidden = !needFile;
      bgPick.textContent = kind === 'video' ? '选择视频…' : '选择图片…';
      const file = kind === 'video' ? cur.bgVideo : (kind === 'image' ? cur.bgImage : '');
      bgFile.textContent = file ? ('当前：' + file.split(/[\\/]/).pop()) : (needFile ? '还没有选择文件' : '');
      bgDim.value = String(cur.bgDim ?? 0.34);
      bgDimVal.textContent = Math.round(Number(cur.bgDim ?? 0.34) * 100) + '%';
      if (soundChk) soundChk.checked = Number(cur.bgVolume ?? 0) > 0;
      if (soundRow) soundRow.hidden = kind !== 'video';
      if (panoWrap) panoWrap.hidden = kind !== 'panorama';
      bgHint.textContent = kind === 'panorama'
        ? '启动器自带 9 套全景：用方块贴图实时合成六面，可调转速、可跟随鼠标。'
        : (kind === 'video'
          ? '视频原样播放，不转码、不压缩，清晰度和原文件一致。'
          : (kind === 'image' ? '图片按「铺满裁切」显示，不会拉伸变形。' : '纯色/纹理背景，最省性能。'));
    };

    for (const k of BG_KINDS) {
      const btn = el('button', {
        class: 'wmc-set__bgKind',
        attrs: { type: 'button', 'data-kind': k.value },
        text: k.label,
      });
      btn.addEventListener('click', () => {
        writePrefs({ ...readPrefs(), bgKind: k.value });
        applyPrefs();
        refreshBgUi();
        /* 背景层订阅了偏好变化，会自动重绘 */
      });
      bgBox.append(btn);
    }

    bgPick.addEventListener('click', async () => {
      const cur = readPrefs();
      const kind = cur.bgKind === 'video' ? 'video' : 'image';
      try {
        /* 用 updBridge（window.wmc 本体），不是那个裁剪过的 api.bridge ——
           上一版这里写成了 bridge，直接 ReferenceError: bridge is not defined。 */
        const api2 = updBridge.background;
        if (!api2 || typeof api2.pick !== 'function') {
          toastErr('选择失败', '当前环境没有暴露 background.pick（window.wmc.background）');
          return;
        }
        const r = await api2.pick(kind);
        if (!r || !r.ok) return;
        const patch = kind === 'video' ? { bgVideo: r.path } : { bgImage: r.path };
        writePrefs({ ...readPrefs(), ...patch });
        refreshBgUi();
        toastOk('已设置背景', r.name || '');
      } catch (e) {
        toastErr('选择失败', String(e?.message || e));
      }
    });

    bgDim.addEventListener('input', () => {
      const v = Number(bgDim.value);
      bgDimVal.textContent = Math.round(v * 100) + '%';
      writePrefs({ ...readPrefs(), bgDim: v });
      document.getElementById('wmc-bgLayer')?.style.setProperty('--wmc-bg-dim', String(v));
    });

    /* 注意：这里不能立刻调 refreshBgUi —— 它内部引用 panoWrap，
       而 panoWrap 在下面才声明，会触发 TDZ（ReferenceError）导致整页白屏。
       等全景块建好之后再调。 */
    cleanups.push(onLocaleChange(() => refreshBgUi()));

    /* ---- 全景主题（图 2）：主题网格 + 转速 + 跟随鼠标 ---- */
    const panoWrap = el('div', { class: 'wmc-set__pano' });
    const panoGrid = el('div', { class: 'wmc-set__panoGrid' });
    const panoSpeed = el('input', {
      class: 'wmc-set__panoSpeed',
      attrs: { type: 'range', min: '1', max: '10', step: '1', 'aria-label': '全景转速' },
    });
    const panoSpeedVal = el('span', { class: 'wmc-set__panoSpeedVal' });
    const panoFollow = el('input', { class: 'wmc-set__panoFollowChk', attrs: { type: 'checkbox' } });

    const refreshPanoUi = () => {
      const cur = readPrefs();
      for (const btn of panoGrid.querySelectorAll('.wmc-set__panoTheme')) {
        btn.classList.toggle('is-active', btn.dataset.theme === cur.panoTheme);
      }
      panoSpeed.value = String(cur.panoSpeed ?? 5);
      panoSpeedVal.textContent = String(cur.panoSpeed ?? 5);
      panoFollow.checked = cur.panoFollow !== false;
      if (gamePanoChk) gamePanoChk.checked = cur.panoUseGame !== false;
    };

    for (const t of PANO_THEMES) {
      const btn = el('button', {
        class: 'wmc-set__panoTheme',
        attrs: { type: 'button', 'data-theme': t.id },
        text: t.label,
      });
      btn.addEventListener('click', () => {
        writePrefs({ ...readPrefs(), bgKind: 'panorama', panoTheme: t.id });
        applyPrefs();
        refreshPanoUi();
      });
      panoGrid.append(btn);
    }

    panoSpeed.addEventListener('input', () => {
      const v = Number(panoSpeed.value);
      panoSpeedVal.textContent = String(v);
      writePrefs({ ...readPrefs(), panoSpeed: v });
    });

    panoFollow.addEventListener('change', () => {
      writePrefs({ ...readPrefs(), panoFollow: panoFollow.checked });
    });

    panoWrap.append(
      el('div', { class: 'wmc-set__panoLabel', text: '自备主题（游戏全景读不到时的备选）' }),
      panoGrid,
      el('div', { class: 'wmc-set__panoRow' }, [
        el('span', { class: 'wmc-set__panoRowLabel', text: '转速' }),
        panoSpeed,
        panoSpeedVal,
      ]),
      el('label', { class: 'wmc-set__panoRow wmc-set__panoRow--chk' }, [
        panoFollow,
        el('span', { text: '跟随鼠标' }),
      ]),
    );
    refreshPanoUi();
    refreshBgUi();   /* 全景块已就绪，现在可以安全地刷新整个背景 UI */
    try { refreshBgmUi(); } catch { /* 忽略 */ }

    /* 视频声音开关：默认静音，勾上才出声（用户要求视频要能有声音） */
    soundChk = el('input', { class: 'wmc-set__bgSound', attrs: { type: 'checkbox' } });
    soundRow = el('label', { class: 'wmc-set__bgSoundRow' }, [
      soundChk,
      el('span', { text: '播放视频声音' }),
    ]);
    soundChk.addEventListener('change', () => {
      writePrefs({ ...readPrefs(), bgVolume: soundChk.checked ? 0.6 : 0 });
    });

    /* 全景来源开关：默认用游戏自带的全景 */
    gamePanoChk = el('input', { class: 'wmc-set__panoGame', attrs: { type: 'checkbox' } });
    gamePanoRow = el('label', { class: 'wmc-set__panoRow wmc-set__panoRow--chk' }, [
      gamePanoChk,
      el('span', { text: '使用游戏内置全景（版本 jar 里那张）' }),
    ]);
    gamePanoChk.addEventListener('change', () => {
      writePrefs({ ...readPrefs(), panoUseGame: gamePanoChk.checked });
    });
    /* 必须在 gamePanoRow 建好之后才插入（之前写在前面的 append 里，
       那时它还是 null，结果整行没进 DOM）。 */
    panoWrap.prepend(gamePanoRow);

    const bgBlock = el('div', { class: 'wmc-set__bg' }, [
      bgBox,
      el('div', { class: 'wmc-set__bgRow' }, [bgPick, bgFile]),
      soundRow,
      el('div', { class: 'wmc-set__bgDimRow' }, [
        el('span', { class: 'wmc-set__bgDimLabel', text: '压暗' }),
        bgDim,
        bgDimVal,
      ]),
      panoWrap,
      bgHint,
    ]);

    /* ══════════════════════════════════════════════════════════════════════
       ★ 第 209 轮：背景音乐 + 自定义标题
       ══════════════════════════════════════════════════════════════════════ */
    let bgmFileEl = null;
    let bgmBtn = null;
    let bgmClear = null;
    let bgmVol = null;
    let bgmVolVal = null;
    let bgmOnChk = null;

    const bgmRow = el('div', { class: 'wmc-set__bgm' });
    const bgmPick = el('button', { class: 'wmc-btn', attrs: { type: 'button' }, text: '选择音乐…' });
    const bgmReset = el('button', { class: 'wmc-btn', attrs: { type: 'button' }, text: '清除' });
    bgmFileEl = el('div', { class: 'wmc-set__bgmFile' });
    bgmOnChk = el('input', { class: 'wmc-set__bgmOn', attrs: { type: 'checkbox' } });
    bgmVol = el('input', {
      class: 'wmc-set__bgmVol',
      attrs: { type: 'range', min: '0', max: '1', step: '0.02', 'aria-label': '背景音乐音量' },
    });
    bgmVolVal = el('span', { class: 'wmc-set__bgmVolVal' });

    const refreshBgmUi = () => {
      const cur = readPrefs();
      const f = String(cur.bgmPath || '');
      bgmFileEl.textContent = f ? ('当前：' + f.split(/[\/]/).pop()) : '还没有选择音乐';
      bgmOnChk.checked = cur.bgmOn !== false;
      bgmVol.value = String(cur.bgmVolume ?? 0.35);
      bgmVolVal.textContent = Math.round(Number(cur.bgmVolume ?? 0.35) * 100) + '%';
    };

    bgmPick.addEventListener('click', async () => {
      try {
        const api = updBridge.background;
        if (!api || typeof api.pick !== 'function') { toastErr('选择失败', '当前环境没有 background.pick'); return; }
        const r = await api.pick('audio');
        if (!r || !r.ok) return;
        writePrefs({ ...readPrefs(), bgmPath: r.path, bgmOn: true });
        refreshBgmUi();
        toastOk('已设置背景音乐', r.name || '');
      } catch (e) {
        toastErr('选择失败', String(e?.message || e));
      }
    });

    bgmReset.addEventListener('click', () => {
      writePrefs({ ...readPrefs(), bgmPath: '', bgmOn: false });
      refreshBgmUi();
    });

    bgmOnChk.addEventListener('change', () => {
      writePrefs({ ...readPrefs(), bgmOn: bgmOnChk.checked });
      refreshBgmUi();
    });

    bgmVol.addEventListener('input', () => {
      const v = Number(bgmVol.value);
      bgmVolVal.textContent = Math.round(v * 100) + '%';
      writePrefs({ ...readPrefs(), bgmVolume: v });
    });

    bgmRow.append(
      el('div', { class: 'wmc-set__bgmRow' }, [bgmPick, bgmReset, bgmFileEl]),
      el('label', { class: 'wmc-set__bgmRow wmc-set__bgmRow--chk' }, [bgmOnChk, el('span', { text: '播放背景音乐' })]),
      el('div', { class: 'wmc-set__bgmRow' }, [
        el('span', { class: 'wmc-set__bgmLabel', text: '音量' }),
        bgmVol,
        bgmVolVal,
      ]),
    );

    /* 自定义标题 */
    const titleInput = el('input', {
      class: 'wmc-set__titleInput',
      attrs: { type: 'text', maxlength: '20', placeholder: '留空则显示默认的 WMC' },
    });
    titleInput.value = String(readPrefs().customTitle || '');
    const titleCount = el('span', { class: 'wmc-set__titleCount', text: `${titleInput.value.length}/20` });

    titleInput.addEventListener('input', () => {
      const v = String(titleInput.value || '').slice(0, 20);
      titleCount.textContent = `${v.length}/20`;
      writePrefs({ ...readPrefs(), customTitle: v });
      applyPrefs();
    });

    const titleRow = el('div', { class: 'wmc-set__titleRow' }, [titleInput, titleCount]);

    /* ══════════════════════════════════════════════════════════════════════
       ★ 第 214 轮（图 1）：视觉特效
       ══════════════════════════════════════════════════════════════════════ */
    const fxSwitch = (key, label, hint, isSub = false) => {
      const chk = el('input', { class: 'wmc-set__fxChk', attrs: { type: 'checkbox' } });
      chk.checked = readPrefs()[key] === true;
      chk.addEventListener('change', () => {
        writePrefs({ ...readPrefs(), [key]: chk.checked });
        applyPrefs();
        /* 窗口相关的两个开关要写进 main 的状态文件，下次启动才生效 */
        if (key === 'rememberWindow' || key === 'startFullscreen') {
          try {
            const api = window.wmc && window.wmc.window && window.wmc.window.prefs;
            if (typeof api === 'function') {
              api(key === 'rememberWindow'
                ? { remember: chk.checked }
                : { startFullscreen: chk.checked }).catch(() => {});
            }
          } catch { /* 忽略 */ }
        }
        render();
      });
      return el('div', { class: 'wmc-set__fxRow' + (isSub ? ' wmc-set__fxRow--sub' : '') }, [
        el('label', { class: 'wmc-set__fxHead' }, [chk, el('span', { text: label })]),
        hint ? el('div', { class: 'wmc-set__fxHint', text: hint }) : null,
      ].filter(Boolean));
    };

    const fxSlider = (key, label, min, max, step, unit, fmt) => {
      const cur = Number(readPrefs()[key] ?? min);
      const inp = el('input', { class: 'wmc-set__fxRange', attrs: { type: 'range', min: String(min), max: String(max), step: String(step) } });
      inp.value = String(cur);
      const val = el('span', { class: 'wmc-set__fxVal', text: fmt ? fmt(cur) : (cur + unit) });
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        val.textContent = fmt ? fmt(v) : (v + unit);
        writePrefs({ ...readPrefs(), [key]: v });
        applyPrefs();
      });
      return el('div', { class: 'wmc-set__fxRow' }, [
        el('div', { class: 'wmc-set__fxHead' }, [el('span', { text: label })]),
        el('div', { class: 'wmc-set__fxSliderRow' }, [inp, val]),
      ]);
    };

    const glassOn = readPrefs().glassOn === true;
    const fxBlock = el('div', { class: 'wmc-set__fx' }, [
      fxSwitch('glassOn', '液态玻璃效果（实验）', '更通透鲜艳的水晶质感，只作用于标题栏、侧边栏、卡片、弹窗等主要区域。'),
      glassOn ? fxSlider('glassBlur', '背景虚化', 0, 100, 1, '%', (v) => v + '%') : null,
      glassOn ? fxSlider('glassAlpha', '玻璃透明度', 0, 100, 1, '%', (v) => v + '%') : null,
      fxSwitch('rememberWindow', '记住启动器窗口大小', '下次打开恢复上次关闭时的窗口尺寸与位置。'),
      fxSwitch('startFullscreen', '启动时全屏', '每次打开启动器都以全屏显示（优先于窗口大小记忆）。'),
      fxSwitch('edgeFade', '页面贴边渐隐', '滚动到顶部/底部时内容逐渐淡出；关掉后内容始终完整显示。'),
    ].filter(Boolean));

    /* ══════════════════════════════════════════════════════════════════════
       ★ 第 225 轮：内存优化（参考 PCL2 的内存显示 + Verse 的一键清理）
       ══════════════════════════════════════════════════════════════════════ */
    const memBarWrap = el('div', { class: 'wmc-set__memBar' });
    const memBarFill = el('div', { class: 'wmc-set__memFill' });
    memBarWrap.append(memBarFill);
    const memText = el('div', { class: 'wmc-set__memText', text: '读取中…' });
    const memBtn = el('button', { class: 'wmc-btn wmc-btn--primary', attrs: { type: 'button' }, text: '立即优化' });
    const memDeepBtn = el('button', { class: 'wmc-btn', attrs: { type: 'button' }, text: '以管理员身份重启' });
    const memResult = el('div', { class: 'wmc-set__memResult', text: '' });

    const refreshMem = async () => {
      try {
        const r = await window.wmc.tools.memoryInfo();
        if (!r) return;
        memBarFill.style.width = Math.min(100, r.usedPct) + '%';
        memBarFill.dataset.level = r.usedPct >= 85 ? 'high' : (r.usedPct >= 65 ? 'mid' : 'low');
        memText.textContent = `系统内存 ${r.usedPct}%（已用 ${r.usedMb} MB / 共 ${r.totalMb} MB）· 启动器 ${r.appMb} MB`;
        memBarWrap.title = `可用 ${r.freeMb} MB`;
      } catch { memText.textContent = '读取失败'; }
    };

    memBtn.addEventListener('click', async () => {
      memBtn.disabled = true;
      memResult.textContent = '正在优化…';
      try {
        const r = await window.wmc.tools.memoryOptimize();
        if (r && r.ok) {
          const parts = [];
          if (r.cacheFreedMb) parts.push(`缓存 ${r.cacheFreedMb} MB`);
          if (r.freedAppMb) parts.push(`启动器 ${r.freedAppMb} MB`);
          memResult.textContent = parts.length
            ? `已释放：${parts.join(' · ')}`
            : '优化完成（当前没有可释放的缓存）';
        } else {
          memResult.textContent = '优化失败';
        }
        await refreshMem();
      } catch (e) {
        memResult.textContent = '优化失败：' + String(e?.message || e);
      } finally {
        memBtn.disabled = false;
      }
    });

    /* 当前是否管理员 → 决定按钮文案与行为 */
    let isAdmin = false;
    (async () => {
      try {
        const r = await window.wmc.tools.isAdmin();
        isAdmin = !!(r && r.admin);
        memDeepBtn.textContent = isAdmin ? '深度优化（已提权）' : '以管理员身份重启';
      } catch { /* 忽略 */ }
    })();

    memDeepBtn.addEventListener('click', async () => {
      memDeepBtn.disabled = true;
      try {
        if (isAdmin) {
          memResult.textContent = '正在回收全系统进程内存…';
          const r = await window.wmc.tools.memoryOptimizeElevated();
          if (r && r.ok) {
            memResult.textContent = `完成：回收工作集 ${r.trimmedMb} MB，系统可用 +${r.freedSystemMb} MB`;
          } else {
            memResult.textContent = '失败：' + ((r && r.reason) || '未知错误');
          }
          await refreshMem();
          return;
        }
        /* 非管理员：重启自己（弹 UAC），获得管理员权限后再点一次 */
        memResult.textContent = '正在请求管理员权限…';
        const r = await window.wmc.tools.relaunchAdmin();
        if (!r || !r.ok) {
          memResult.textContent = '重启失败：' + ((r && r.reason) || '未知错误');
        } else {
          memResult.textContent = '已请求重启，请在 UAC 里点「是」，然后回来再点一次深度优化';
        }
      } catch (e) {
        memResult.textContent = '失败：' + String(e?.message || e);
      } finally {
        memDeepBtn.disabled = false;
      }
    });

    const memBlock = el('div', { class: 'wmc-set__mem' }, [
      memText,
      memBarWrap,
      el('div', { class: 'wmc-set__memRow' }, [memBtn, memDeepBtn, memResult]),
    ]);
    refreshMem();
    const memTimer = setInterval(refreshMem, 4000);
    cleanups.push(() => clearInterval(memTimer));

    /* ---- JVM 性能预设（第 206 轮） ---- */
    const jvmPresetsList = [
      { value: 'none', label: '关闭' },
      { value: 'balanced', label: '均衡（推荐）' },
      { value: 'performance', label: '性能优先' },
    ];
    const jvmCurrent = readPrefsJvm();
    const jvmSeg = segmented(
      jvmPresetsList,
      jvmCurrent,
      (v) => {
        writeJvmPreset(v);
        toastOk('已设置', v === 'none' ? '下次启动使用原版默认参数' : '下次启动生效');
        render();
      },
      'JVM 优化',
    );
    function jvmHintText() {
      const cur = readPrefsJvm();
      if (cur === 'none') return '不加任何 GC 参数，完全按 Minecraft 官方默认跑。';
      if (cur === 'performance') return '在均衡基础上加字符串去重与预触摸：启动稍慢，运行更稳。';
      return 'G1GC 分代调优（Aikar 推荐的参数组）：减少 GC 停顿，兼容性最好。内存小于 3G 时自动跳过。';
    }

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
        customRow,
        row(t('settings.accent'), accentWrap, t('settings.accentHint')),
        row(t('settings.material'), matSeg),
        row(t('settings.radius'), radiusSeg),
        row(t('settings.density'), densitySeg),
        row(t('settings.fontScale'), fontSeg),
        row(t('settings.motion'), motionSeg, t('settings.motionHint')),
        bgBlock,
        row('背景音乐', bgmRow, '循环播放，音量可调。文件会复制到启动器目录，删原文件不影响。'),
        row('标题栏', titleRow, '替换首页大标题与左上角品牌名，最多 20 个字符。留空恢复默认。'),
        el('div', { class: 'wmc-set__actions' }, [resetBtn]),
      ], t('settings.personalHint')),
      /* ★ 第 206 轮：游戏性能（JVM 预设） */
      section('视觉特效', [fxBlock], '这些开关只影响界面观感，不改游戏本身。'),
      section('内存', [
        memBlock,
        fxSwitch('memOptimizeOnLaunch', '启动游戏前自动优化一次', '勾选后每次启动游戏前清理缓存并释放内存，可能让启动慢 1-2 秒。'),
      ], '显示系统内存占用；「立即优化」会清掉启动器缓存并触发垃圾回收。'),
      section('游戏性能', [
        row('JVM 优化', jvmSeg, 'G1GC 分代调优，减少游戏中途的 GC 卡顿。改完下次启动生效。'),
        el('div', { class: 'wmc-set__jvmHint', text: jvmHintText() }),
      ]),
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
