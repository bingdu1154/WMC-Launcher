/**
 * WMC 启动器 · 英文界面文案对照表（中文原文 → 英文）
 * ===========================================================================
 * 为什么用「对照表」而不是把 1300 处中文都改成 t('key')：
 *   · 项目里写死的中文字面量有 1300 多处，分散在 20 多个模块里，
 *     还要处理模板字符串、插值、动态拼接 —— 逐条改成 t() 风险高、易漏、易改坏逻辑；
 *   · 界面文案是「展示层」的数据，原文不变、只在英文模式下换显示，
 *     逻辑、变量、拼接方式统统不动，最安全；
 *   · 以后加语言只需要往这里加一列。
 *
 * 工作方式（见 scripts/wmc-i18n-dom.js）：
 *   切到 en-US 时，遍历页面里的文本节点 / placeholder / title，
 *   把中文原文整串匹配替换；匹配不到的保持中文（不会变 undefined、不会空白）。
 *
 * 维护约定：
 *   · key 写界面上真实出现的中文（含标点），必须整串一致才替换；
 *   · 带数字/变量的句子用 {n} 占位（见 PATTERNS）；
 *   · 按页面分组，方便以后按页补。
 */

/** 精确匹配：整串等于 key 才替换 */
export const TEXT = {
  /* ======================= 通用 ======================= */
  未知: 'Unknown',
  未提供: 'Not provided',
  '（未提供）': '(not provided)',
  重启: 'Restart',
  刷新: 'Refresh',
  确定: 'OK',
  取消: 'Cancel',
  关闭: 'Close',
  保存: 'Save',
  删除: 'Delete',
  重命名: 'Rename',
  管理: 'Manage',
  更多: 'More',
  全部: 'All',
  搜索: 'Search',
  加载中: 'Loading',
  正在读取: 'Loading',
  '—': '—',
  '·': '·',

  /* ======================= 首页 ======================= */
  '正在读取运行环境…': 'Reading your environment…',
  '正在读取本地版本…': 'Reading local versions…',
  /* 今日便签：宜 / 忌 的候选词（内容是随机组合的，这里按整句覆盖常见几句） */
  '挖矿建房子，联机开黑': 'Mining, building, playing with friends',
  '打末影龙': 'Rushing the Ender Dragon',
  '稳一点：备份存档、少动配置，先把版本与依赖理顺。':
    'Take it slow: back up saves, don’t touch configs, sort out version and dependencies first.',
  '材质包与界面贴图': 'Resource packs and UI textures',
  启动游戏: 'Launch game',
  下载新版本: 'Get a new version',
  为你推荐: 'Recommended for you',
  '更多模组 →': 'More mods →',
  '更多版本 →': 'More versions →',
  今日: 'Today',
  历: 'D',
  推荐: 'Picks',
  荐: 'P',
  环境体检: 'Health check',
  存档速览: 'Recent worlds',
  模组: 'Mods',
  材质: 'Textures',
  光影: 'Shaders',
  整合包: 'Modpacks',
  特色: 'New',
  '一键检测 Java、内存与缺失依赖': 'Check Java, memory and missing files',
  '一键查看最近玩过的 3 个世界': 'Browse your 3 most recent worlds',
  '素材包与界面贴图': 'Resource packs and UI textures',
  '一步装好整套环境': 'Set up a whole modpack at once',
  '需要 Iris / OptiFine': 'Needs Iris / OptiFine',
  没有版本: 'No version',
  当前版本: 'Current version',
  '去游戏下载': 'Open downloads',
  版本: 'Version',
  加载器: 'Loader',
  文件: 'Files',
  已就绪: 'Ready',
  缺依赖: 'Missing files',
  内存: 'Memory',
  自动: 'Auto',
  纯净版: 'Vanilla',
  正式版: 'Release',
  预览版: 'Snapshot',
  远古版: 'Old',
  愚人节版: 'April Fools',
  稳定可选: 'Also stable',
  最新正式版: 'Latest release',
  最新预览版: 'Latest snapshot',
  安装: 'Install',
  宜: 'Good for',
  忌: 'Avoid',

  /* ======================= 游戏下载 ======================= */
  '按版本号搜索，例如 1.21 或 26.3': 'Search a version, e.g. 1.21 or 26.3',
  一键安装最新版: 'Install latest',
  发布时间: 'Released',
  类型: 'Type',
  需要: 'Needs',
  依赖库: 'Libraries',
  'Mojang 官方源': 'Mojang official',
  '版本清单获取失败': 'Failed to load the version list',
  '需要 Electron 主进程': 'Needs the Electron main process',
  '没有匹配的版本': 'No matching versions',
  '个版本': ' versions',

  /* ======================= 实例管理 ======================= */
  版本实例: 'Instances',
  '共 4 个版本实例': '4 instances',
  '打开 versions 目录': 'Open versions folder',
  重新扫描: 'Rescan',
  游戏版本: 'Game version',
  体积: 'Size',
  依赖: 'Libraries',
  安装于: 'Installed',
  '文件就绪，可以启动': 'Ready to launch',
  启动: 'Launch',
  设置: 'Settings',
  目录: 'Folder',
  卸载: 'Remove',
  '正在扫描本地版本…': 'Scanning local versions…',
  还没有任何版本实例: 'No instances yet',
  '重命名这个版本实例': 'Rename this instance',
  重命名版本实例: 'Rename instance',

  /* ======================= 存档管理 ======================= */
  存档管理: 'Saves',
  '打开 saves 目录': 'Open saves folder',
  '1 个世界': '1 world',
  备份: 'Back up',
  打开目录: 'Open folder',
  启动并进入: 'Launch & play',
  创造模式: 'Creative',
  作弊: 'Cheats',
  '最后游玩': 'Last played',
  '正在读取存档…': 'Reading saves…',
  '暂无游玩记录': 'No worlds yet',
  '进游戏创建一个世界，或者点右上角「导入存档 zip」':
    'Create a world in game, or import a save zip from the top right',

  /* ======================= 资源中心 ======================= */
  '数据来源 Modrinth + CurseForge · 装进实例的 mods 目录':
    'Source: Modrinth + CurseForge · installs into the instance mods folder',
  综合排序: 'Relevance',
  全部加载器: 'All loaders',
  下载量: 'Downloads',
  最近更新: 'Recently updated',
  获取: 'Get',
  已安装: 'Installed',
  下载中: 'Downloading',
  个模组: 'mods',
  个整合包: 'modpacks',
  个资源包: 'resource packs',
  个光影: 'shaders',
  个地图: 'maps',
  个数据包: 'data packs',
  个插件: 'plugins',
  '加载更多': 'Load more',
  '上一页': 'Prev',
  '下一页': 'Next',
  页: '',

  /* ======================= 运行环境 ======================= */
  运行环境: 'Runtime',
  'Java 运行时 · 物理内存 · 下载源 · 游戏目录':
    'Java runtime · Memory · Download source · Game folder',
  'Java 运行时': 'Java runtime',
  物理内存: 'Memory',
  下载源: 'Download source',
  游戏目录: 'Game folder',
  操作系统: 'OS',
  启动器版本: 'Launcher version',
  配置文件: 'Config file',
  重新检测: 'Rescan',
  自动选择: 'Automatic',
  '自动选择（未指定）': 'Automatic (not set)',
  恢复推荐值: 'Reset to recommended',
  '保存并应用': 'Save & apply',
  跟随全局: 'Use global',
  自动配置: 'Automatic',
  自定义: 'Custom',
  智能选择: 'Smart',
  测速: 'Speed test',
  选择目录: 'Choose folder',
  打开: 'Open',
  '未指定 Java，将由启动器自动选择（建议显式指定以避免版本不符）':
    'No Java selected; the launcher will pick one (explicit choice is safer)',
  '尚未测速：点击「测速」可从 BMCLAPI 与官方源中挑选更快的那个':
    'Not benchmarked yet: hit Speed test to pick the faster of BMCLAPI and Mojang',
  已使用内存: 'Used',
  游戏分配: 'For game',
  实际将分配: 'Will allocate',

  /* ======================= 账户中心 ======================= */
  离线登录: 'Offline',
  正版登录: 'Microsoft',
  管理账号与皮肤: 'Manage account & skins',
  账号类型: 'Account type',
  皮肤模型: 'Skin model',
  皮肤来源: 'Skin source',
  已从官方拉取: 'Fetched from Mojang',
  使用默认皮肤: 'Default skin',
  登录状态: 'Sign-in state',
  离线可用: 'Offline ready',
  正版在线: 'Online',
  离线账号槽位: 'Offline slots',
  '不登录也能用，切换即时生效': 'Works without signing in; switches instantly',
  空槽位: 'Empty slot',
  使用中: 'In use',

  /* ======================= 设置 ======================= */
  启动器设置: 'Settings',
  个性化: 'Appearance',
  界面语言: 'Language',
  主题: 'Theme',
  主题色: 'Accent',
  面板材质: 'Panel material',
  圆角: 'Corners',
  界面密度: 'Density',
  字号: 'Font size',
  界面动效: 'Motion',
  恢复默认外观: 'Reset appearance',
  关于: 'About',
  数据来源: 'Data source',
/* ---------- 补：安装 / 依赖 / 资源中心杂项 ---------- */
  '支持库': 'Library',
  '性能优化': 'Performance',
  '装饰': 'Decoration',
  '钠 (Sodium)': 'Sodium',
  '模组': 'Mods',
  '个mods': ' mods',
  '共': 'Total',
  '新': 'N',
  '松针绿': 'Pine green',
  '石板蓝': 'Slate blue',
  '赤陶': 'Terracotta',
  '麦黄': 'Wheat',
  '紫棠': 'Plum',
  '墨黑': 'Ink',
  '青瓷': 'Celadon',
  '启动器与系统': 'Launcher & system',
  /* ---- 补：首页杂项与模板拼接出来的句子 ---- */
  '素材包与界面贴图': 'Resource packs and UI textures',
  '为你推荐': 'Recommended for you',
  '今日 · 中平': 'Today · Fair',
  '中平': 'Fair',
  '幸运值': 'Luck',
  '宜': 'Good for',
  '忌': 'Avoid',
  '· 一切就绪': '· all set',
  '正在读取运行环境…': 'Reading your environment…',
  '正在读取本地版本…': 'Reading local versions…',
  /* 今日便签：宜 / 忌 的候选词（内容是随机组合的，这里按整句覆盖常见几句） */
  '挖矿建房子，联机开黑': 'Mining, building, playing with friends',
  '打末影龙': 'Rushing the Ender Dragon',
  '稳一点：备份存档、少动配置，先把版本与依赖理顺。':
    'Take it slow: back up saves, don’t touch configs, sort out version and dependencies first.',
  '材质包与界面贴图': 'Resource packs and UI textures',
  '· 缓存': '· cached',
  '· 来源 Mojang 官方源': '· source: Mojang official',
  '检测于': 'Checked',
  '已同步': 'In sync',
  '有未保存的修改': 'Unsaved changes',
  '数据来源：主进程 IPC': 'Source: main process IPC',
  '数据来源：内置模拟数据': 'Source: built-in mock data',
  '正在读取实例设置…': 'Reading instance settings…',
  '没有指定要设置的版本': 'No version selected',

};

/**
 * 带变量的句子：用正则匹配整句，回调里拼英文。
 * 数组项：[正则, (m) => 英文]
 */
/** 把「7 天前」这类中文时间换成英文 */
function uglyDate(text) {
  const rules = [
    [/^(\d+) 天前$/, (m) => `${m[1]} days ago`],
    [/^(\d+) 小时前$/, (m) => `${m[1]} hours ago`],
    [/^(\d+) 分钟前$/, (m) => `${m[1]} min ago`],
    [/^(\d+) 个月前$/, (m) => `${m[1]} months ago`],
    [/^(\d+) 年前$/, (m) => `${m[1]} years ago`],
    [/^刚刚$/, () => 'just now'],
  ];
  for (const [re, build] of rules) {
    const hit = String(text).match(re);
    if (hit) return build(hit);
  }
  return text;
}

export const PATTERNS = [
  [/^共 (\d+) 个版本实例$/, (m) => `${m[1]} instances`],
  [/^(\d+) 个世界$/, (m) => `${m[1]} world${m[1] === '1' ? '' : 's'}`],
  [/^共 ([\d.]+ [KMG]?B)$/, (m) => `Total ${m[1]}`],
  [/^(\d+) 个任务$/, (m) => `${m[1]} tasks`],
  [/^(\d+) 个任务…$/, (m) => `${m[1]} more tasks…`],
  [/^(\d+) 个 Java$/, (m) => `${m[1]} Java`],
  [/^(\d+) 项建议优化$/, (m) => `${m[1]} suggestions`],
  [/^已使用内存 (.+) \/ (.+)$/, (m) => `Used ${m[1]} / ${m[2]}`],
  [/^游戏分配 (.+)$/, (m) => `For game ${m[1]}`],
  [/^实际将分配 (.+)$/, (m) => `Will allocate ${m[1]}`],
  [/^推荐 (\d+) MB（已为系统预留 2 GB）$/, (m) => `Recommended ${m[1]} MB (2 GB reserved for the system)`],
  [/^最后游玩 (.+) 前$/, (m) => `Last played ${m[1]} ago`],
  [/^(\d+) 天前$/, (m) => `${m[1]} days ago`],
  [/^(\d+) 小时前$/, (m) => `${m[1]} hours ago`],
  [/^(\d+) 个月前$/, (m) => `${m[1]} months ago`],
  [/^(\d+) 年前$/, (m) => `${m[1]} years ago`],
  [/^刚刚$/, () => 'just now'],
  [/^安装于 (.+)$/, (m) => `Installed ${m[1]}`],
  [/^游戏版本 (.+)$/, (m) => `Game ${m[1]}`],
  [/^加载器 (.+)$/, (m) => `Loader ${m[1]}`],
  [/^体积 (.+)$/, (m) => `Size ${m[1]}`],
  [/^依赖 (\d+) 个$/, (m) => `${m[1]} libraries`],
  [/^(\d+) 个$/, (m) => `${m[1]}`],
  [/^共 (.+) 个版本$/, (m) => `${m[1]} versions`],
  [/^个版本$/, () => 'versions'],
  [/^(\d+) 项$/, (m) => `${m[1]}`],
  /* ---- 补：版本 / 资源 / 状态的带变量句子 ---- */
  [/^最新正式版：(.+)$/, (m) => `Latest release: ${m[1]}`],
  [/^共 (\d+) 个版本实例$/, (m) => `${m[1]} instances`],
  [/^(\d+) 个世界$/, (m) => `${m[1]} world${m[1] === '1' ? '' : 's'}`],
  [/^共 ([\d.]+ [KMG]?B)$/, (m) => `Total ${m[1]}`],
  [/^最后游玩 (.+)$/, (m) => `Last played ${uglyDate(m[1])}`],
  [/^Last played ([\d]+) 天前$/, (m) => `Last played ${m[1]} days ago`],
  [/^Last played ([\d]+) 小时前$/, (m) => `Last played ${m[1]} hours ago`],
  [/^Last played ([\d]+) 个月前$/, (m) => `Last played ${m[1]} months ago`],
  [/^(\d+) 分钟前$/, (m) => `${m[1]} min ago`],
  [/^(\d+) 秒前$/, (m) => `${m[1]}s ago`],
  [/^([\d.]+[KMG]?) 个(.*)$/, (m) => `${m[1]} ${m[2] || ''}`.trim()],
  [/^个(.*)（Modrinth .+）$/, (m) => `${m[1]}`],
  [/^数据来源 Modrinth \+ CurseForge · 装进实例的 mods 目录$/,
    () => 'Source: Modrinth + CurseForge · installs into the instance mods folder'],
  [/^文件就绪，可以启动$/, () => 'Ready to launch'],
  [/^自动配置：按物理内存的一半分配，实际将分配 (.+)$/,
    (m) => `Automatic: half of RAM, will allocate ${m[1]}`],
  [/^实际将分配 (.+)$/, (m) => `Will allocate ${m[1]}`],
  [/^推荐 (\d+) MB.*$/, (m) => `Recommended ${m[1]} MB`],
  [/^当前可用内存仅 (\d+) MB，低于分配值；建议先关闭其它占内存的程序$/,
    (m) => `Only ${m[1]} MB free, less than the allocation; close other memory-heavy apps first`],
  [/^物理内存的一半分配，实际将分配 (.+)$/, (m) => `Half of RAM, will allocate ${m[1]}`],
  /* 首页欢迎语：欢迎回来，xxx · 当前版本 v · 一切就绪 */
  [/^欢迎回来，(.+?) · 当前版本 (.+) · 一切就绪$/,
    (m) => `Welcome back, ${m[1]} · running ${m[2]} · all set`],
  [/^欢迎回来，(.+?) · 当前版本 (.+) · 去「游戏下载」装一个吧$/,
    (m) => `Welcome back, ${m[1]} · no version yet · install one from Game Download`],
  /* 推荐卡：正式版 · 2026-09-15 */
  [/^(正式版|预览版|远古版|愚人节版) · (\d{4}-\d{2}-\d{2})$/,
    (m) => `${m[1] === '正式版' ? 'Release' : m[1] === '预览版' ? 'Snapshot' : m[1] === '远古版' ? 'Old' : 'April Fools'} · ${m[2]}`],
  /* 今日便签 */
  [/^今日 · (.+)$/, (m) => `Today · ${m[1] === '中平' ? 'Fair' : m[1]}`],
  [/^(.+) · 幸运值 (\d+)$/, (m) => `${m[1]} · luck ${m[2]}`],
  [/^(\d+) 月 (\d+) 日$/, (m) => `${m[1]}/${m[2]}`],
  [/^版本 (.+)$/, (m) => `Version ${m[1]}`],
  [/^加载器 (.+)$/, (m) => `Loader ${m[1]}`],
  [/^文件 (.+)$/, (m) => `Files ${m[1]}`],
  [/^内存 (.+)$/, (m) => `Memory ${m[1]}`],
  [/^Java (.+)$/, (m) => `Java ${m[1]}`],
  [/^(.+) · 文件就绪$/, (m) => `${m[1]} · files ready`],
  [/^(.+) · 缺依赖$/, (m) => `${m[1]} · missing files`],
  [/^(\d+) 月 (\d+) 日 · luck (\d+)$/, (m) => `${m[1]}/${m[2]} · luck ${m[3]}`],
  [/^(\d+) 月 (\d+) 日 · 幸运值 (\d+)$/, (m) => `${m[1]}/${m[2]} · luck ${m[3]}`],
  [/^检测于 (.+) · 已同步 · 数据来源：(.+)$/, (m) => `Checked ${m[1]} · in sync · source: main process IPC`],
  [/^检测于 (.+) · 有未保存的修改 · 数据来源：(.+)$/, (m) => `Checked ${m[1]} · unsaved changes · source: main process IPC`],
];
