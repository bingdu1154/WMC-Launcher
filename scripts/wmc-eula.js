/**
 * WMC · 用户协议弹窗（第 229 轮）
 * ===========================================================================
 * 第 235 轮调整：**只在第一次启动时弹出**，同意后记住（用户要求）。
 *   · 不同意 → 桌面关闭窗口 / 安卓退出
 *   · 不同意 → 桌面版关闭窗口 / 安卓版关掉 Activity（回退到"无法使用"）
 *   · 条例内容与项目实际行为一致（本地优先、不上传存档、非官方修改版）
 * ===========================================================================
 */

const CLAUSES = [
  {
    t: '一、软件性质',
    p: 'WMC 是一款免费的第三方 Minecraft 启动器，与 Mojang、Microsoft 没有隶属关系，也不是官方产品。本启动器不含游戏本体，游戏文件由你在启动器内下载或自行导入。',
  },
  {
    t: '二、账号与登录',
    p: '离线登录仅在本地生成身份，不上传任何服务器。若你使用微软账号登录，登录过程由微软官方页面完成，本启动器不保存你的密码。',
  },
  {
    t: '三、数据与隐私',
    p: '所有配置、存档索引、下载的文件都保存在你自己电脑/手机上的启动器目录内，本软件不会上传你的存档、日志或账号信息。诊断信息仅在你自己点击"反馈"时生成，且由你决定是否发送。',
  },
  {
    t: '四、使用限制',
    p: '请勿使用本软件从事违反当地法律法规的行为，请勿在未获授权的情况下用于商业分发。因使用本软件下载的第三方内容（模组、资源包、光影、整合包）产生的版权问题，由下载者自行承担。',
  },
  {
    t: '五、免责声明',
    p: '本软件按"现状"提供，不对因使用产生的存档损坏、数据丢失、账号风险承担责任。建议你定期自行备份存档。软件会持续修复问题，但不承诺无缺陷。',
  },
  {
    t: '六、开源与致谢',
    p: '本项目部分实现参考了 Verse 启动器、PCL2 等开源项目（详见「启动器设置 → 参考名单」）。相关代码遵循各自许可证，界面与实现为本项目自行编写。',
  },
];

let mounted = false;

function buildOverlay() {
  const root = document.createElement('div');
  root.className = 'wmc-eula';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const card = document.createElement('div');
  card.className = 'wmc-eula__card';

  const title = document.createElement('div');
  title.className = 'wmc-eula__title';
  title.textContent = '使用前请阅读并同意以下条款';

  const sub = document.createElement('div');
  sub.className = 'wmc-eula__sub';
  sub.textContent = '同意后才能使用 WMC 启动器；不同意将退出程序。每次启动都会显示本页。';

  const body = document.createElement('div');
  body.className = 'wmc-eula__body';
  for (const c of CLAUSES) {
    const h = document.createElement('div');
    h.className = 'wmc-eula__h';
    h.textContent = c.t;
    const p = document.createElement('p');
    p.className = 'wmc-eula__p';
    p.textContent = c.p;
    body.append(h, p);
  }

  const actions = document.createElement('div');
  actions.className = 'wmc-eula__actions';

  const agree = document.createElement('button');
  agree.type = 'button';
  agree.className = 'wmc-eula__btn wmc-eula__btn--ok';
  agree.textContent = '同意并继续';

  const deny = document.createElement('button');
  deny.type = 'button';
  deny.className = 'wmc-eula__btn';
  deny.textContent = '不同意，退出';

  actions.append(deny, agree);
  card.append(title, sub, body, actions);
  root.append(card);

  return { root, agree, deny };
}

function exitApp() {
  /* 桌面：关窗口；安卓：交给原生退出 */
  try {
    if (window.WMCAndroid && typeof window.WMCAndroid.exit === 'function') {
      window.WMCAndroid.exit();
      return;
    }
  } catch { /* 忽略 */ }
  try {
    if (window.wmc && window.wmc.window && typeof window.wmc.window.close === 'function') {
      window.wmc.window.close();
      return;
    }
  } catch { /* 忽略 */ }
  try { window.close(); } catch { /* 忽略 */ }
  /* 兜底：把界面锁死，不能继续操作 */
  document.body.innerHTML = '<div class="wmc-eula__blocked">已退出</div>';
}

const AGREE_KEY = 'wmc-eula-agreed-v1';

export function mountEula() {
  if (mounted) return;
  mounted = true;

  /* 只在第一次启动时弹（用户要求）：同意过就不再打扰 */
  try {
    if (localStorage.getItem(AGREE_KEY) === '1') return;
  } catch { /* 隐私模式忽略 */ }

  const { root, agree, deny } = buildOverlay();
  document.body.append(root);
  /* 让协议层盖住所有内容 */
  document.documentElement.classList.add('wmc-eula-open');

  agree.addEventListener('click', () => {
    document.documentElement.classList.remove('wmc-eula-open');
    root.classList.add('is-leaving');
    setTimeout(() => root.remove(), 200);
    try { localStorage.setItem(AGREE_KEY, '1'); } catch { /* 忽略 */ }
    try { window.dispatchEvent(new CustomEvent('wmc:eula-agreed')); } catch { /* 忽略 */ }
  });

  deny.addEventListener('click', () => {
    exitApp();
  });
}
