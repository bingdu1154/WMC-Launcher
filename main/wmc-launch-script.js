/**
 * WMC 启动器 · 启动脚本导出
 * ===========================================================================
 * 用户要求（第 111 轮）：
 *   「导出启动脚本这个导出了啥？没有 win 原生的框。
 *     而且启动脚本的意思是**双击就可以直接启动那个游戏**。」
 *
 * 做法：
 *   1. 用 dialog.showSaveDialog 弹 Windows 原生保存框
 *   2. 生成一个 .bat：里面是**完整展开的 java 命令行**
 *      （不用 hack：标准 java 启动，和启动器内部完全一致）
 *   3. 双击 .bat 就能启动游戏，不需要启动器
 *
 * 注意：
 *   · 用 javaw.exe 而不是 java.exe —— 不弹黑框
 *   · 路径全部加引号，避免空格路径出错
 *   · 工作目录用 cd /d 切到实例目录
 * ===========================================================================
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Windows .bat 里需要转义的字符 */
function quoteWin(p) {
  return `"${String(p || '').replace(/"/g, '""')}"`;
}

/**
 * 生成 .bat 内容
 * @param {object} ctx
 * @param {string} ctx.javaPath      java(javaw) 完整路径
 * @param {string[]} ctx.jvmArgs     JVM 参数
 * @param {string} ctx.mainClass     主类
 * @param {string[]} ctx.gameArgs    游戏参数
 * @param {string} ctx.classpath     classpath（已用 ; 连接）
 * @param {string} ctx.workDir       工作目录（实例目录）
 * @param {object} [ctx.env]         环境变量
 * @param {string} [ctx.title]       窗口标题
 */
function buildBat(ctx) {
  const lines = [];
  lines.push('@echo off');
  lines.push('chcp 65001 >nul');
  lines.push(`title ${ctx.title || 'WMC · 启动游戏'}`);
  lines.push('');
  lines.push(`cd /d ${quoteWin(ctx.workDir)}`);
  lines.push('');
  if (ctx.env && Object.keys(ctx.env).length) {
    for (const [k, v] of Object.entries(ctx.env)) {
      lines.push(`set "${k}=${v}"`);
    }
    lines.push('');
  }

  const parts = [];
  parts.push(quoteWin(ctx.javaPath));
  for (const a of ctx.jvmArgs || []) parts.push(quoteWin(a));
  if (ctx.classpath) parts.push('-cp', quoteWin(ctx.classpath));
  parts.push(ctx.mainClass || '');
  for (const a of ctx.gameArgs || []) parts.push(quoteWin(a));

  /* 一行可能很长：用 ^ 续行，每 4 个参数换一行，方便用户自己看/改 */
  const compact = [];
  let cur = [];
  for (const p of parts) {
    cur.push(p);
    if (cur.length >= 4) { compact.push(cur.join(' ')); cur = []; }
  }
  if (cur.length) compact.push(cur.join(' '));

  lines.push(compact.join(' ^\n  '));
  lines.push('');
  lines.push('echo 游戏已退出（按任意键关闭窗口）');
  lines.push('pause >nul');
  lines.push('');
  return lines.join('\r\n');
}

/**
 * 写 .bat 到磁盘
 * @returns {{path:string, bytes:number}}
 */
function writeBat(destPath, ctx) {
  const content = buildBat(ctx);
  /* .bat 用 GBK 会有中文乱码，所以文件本身写 UTF-8 + chcp 65001 */
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, content, 'utf8');
  return { path: destPath, bytes: fs.statSync(destPath).size };
}

module.exports = { buildBat, writeBat, quoteWin };
