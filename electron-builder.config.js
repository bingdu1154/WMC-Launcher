/**
 * WMC · electron-builder 配置
 * ===========================================================================
 * ★ 第 140 轮：用户要「像正常 exe 一样，双击 → 选目录安装 → 桌面快捷方式」
 *
 * 为什么不用 electron-forge 的 maker-squirrel：
 *   Squirrel 只能装到 %LOCALAPPDATA%，**不支持让用户选目录**，
 *   也不创建桌面快捷方式（只给开始菜单项）。不符合要求。
 *
 * electron-builder + NSIS 能满足全部要求：
 *   · allowToChangeInstallationDirectory: true  → 安装时可选目录
 *   · createDesktopShortcut: true               → 桌面快捷方式
 *   · oneClick: false                           → 显示向导而不是一键装
 *   · runAfterFinish: true                      → 装完直接启动
 *
 * 打包命令：npx electron-builder --win --x64 --config electron-builder.config.js
 * ===========================================================================
 */
const fs = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

/** 与 forge 的 ignore 保持一致的排除清单（别把开发机的游戏数据打进安装包） */
const EXCLUDE = [
  '!**/.wmc-*',
  '!**/.verify/**',
  '!**/tools/**',
  '!**/examples/**',
  '!**/out/**',
  '!**/dist/**',
  '!**/dist-update/**',
  '!**/.git/**',
  '!**/terracotta/**',
  '!**/runtime/**',
  '!**/cache/**',
  '!**/libraries/**',
  '!**/downloads/**',
  '!**/docs/**',
  '!**/PCL*/**',
  '!**/*.md',
  '!**/start-wmc.mjs',
  '!**/.gitignore',
  '!**/.npmrc',
  '!**/update.json',
  '!**/update-pending.json',
];

module.exports = {
  appId: 'com.wmc.launcher',
  productName: 'WMC',
  copyright: `Copyright © ${new Date().getFullYear()} WMC Launcher`,

  /* 直接打包当前目录（electron-builder 自己处理 node_modules 裁剪） */
  directories: {
    output: 'dist',
    buildResources: 'assets',
  },

  files: [
    'main.js',
    'preload.js',
    'app.html',
    'index.html',
    'icon.ico',
    'package.json',
    'main/**/*',
    'scripts/**/*',
    'styles/**/*',
    'panels/**/*',
    'locales/**/*',
    'assets/**/*',
    'data/**/*',
    ...EXCLUDE,
  ],

  /* 图标：多尺寸 ico，任务栏/开始菜单/桌面都清晰 */
  win: {
    icon: 'icon.ico',
    target: [
      {
        target: 'nsis',
        arch: ['x64'],
      },
    ],
    /* 不要请求管理员权限，普通用户就能装 */
    requestedExecutionLevel: 'asInvoker',
  },

  nsis: {
    /* 显示安装向导（不是一键装），这样才有「选择目录」那一步 */
    oneClick: false,
    /* ★ 允许用户改安装目录 —— 用户明确要求 */
    allowToChangeInstallationDirectory: true,
    /* ★ 桌面快捷方式 */
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'WMC 启动器',
    /* 装完直接启动 */
    runAfterFinish: true,
    /* 卸载时保留用户数据（存档不能丢） */
    deleteAppDataOnUninstall: false,
    /* 安装包本身也带图标 */
    installerIcon: 'icon.ico',
    uninstallerIcon: 'icon.ico',
    installerHeaderIcon: 'icon.ico',
    /* 安装包界面语言（简体中文） */
    installerLanguages: ['zh_CN'],
    /* 允许普通用户装到自己的目录而不弹 UAC */
    perMachine: false,
    /* 卸载时同时删掉开始菜单/桌面快捷方式 */
    menuCategory: false,
  },

  /* 便携版也由 electron-builder 产一份（与 tools/build-all.js 的 zip 互为备份） */
  portable: {
    artifactName: `WMC-Portable-${pkg.version}.exe`,
  },

  /* 不生成 .blockmap / latest.yml（我们不用它的自动更新，自己有 wmc-update-service） */
  publish: null,
  generateUpdatesFilesForAllChannels: false,
};
