/**
 * WMC · 启动问题上报（第 238 轮）
 * ===========================================================================
 * 用户要求：启动器启动有问题时**自动上报**，且能在设置里关掉。
 *
 * 没有自己的后端，所以用 mclo.gs（Minecraft 社区通用的日志托管服务，
 * 匿名、免注册、一次 POST 返回一个链接），PCL2/HMCL 也用过类似服务。
 *
 * 上报内容只包含：版本、系统、Java、错误文本、最近的日志片段。
 * 不包含存档路径之外的个人文件内容；可在设置里一键关闭。
 * ===========================================================================
 */
'use strict';

const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

function collect(payload = {}) {
  const lines = [];
  lines.push('=== WMC 启动问题上报 ===');
  lines.push('时间: ' + new Date().toISOString());
  lines.push('启动器版本: ' + (payload.version || 'unknown'));
  lines.push('平台: ' + (payload.platform || process.platform) + ' ' + os.release());
  lines.push('架构: ' + os.arch());
  lines.push('内存: ' + Math.round(os.totalmem() / 1048576) + ' MB 总 / ' +
    Math.round(os.freemem() / 1048576) + ' MB 可用');
  lines.push('Node: ' + process.versions.node + ' · Electron: ' + (process.versions.electron || '-'));
  lines.push('');
  lines.push('--- 错误类型 ---');
  lines.push(String(payload.kind || 'unknown'));
  lines.push('');
  lines.push('--- 错误详情 ---');
  lines.push(String(payload.message || '(无)').slice(0, 8000));
  if (payload.stack) {
    lines.push('');
    lines.push('--- 堆栈 ---');
    lines.push(String(payload.stack).slice(0, 8000));
  }
  if (payload.extra) {
    lines.push('');
    lines.push('--- 环境 ---');
    lines.push(String(payload.extra).slice(0, 4000));
  }
  return lines.join('\n');
}

/** 上传到 mclo.gs，返回 { ok, url } */
function upload(text) {
  return new Promise((resolve) => {
    const body = 'content=' + encodeURIComponent(text);
    const req = https.request({
      hostname: 'api.mclo.gs',
      path: '/1/log',
      method: 'POST',
      timeout: 15000,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        'User-Agent': 'WMC-Launcher',
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(data);
          if (j && j.success && j.url) resolve({ ok: true, url: j.url });
          else resolve({ ok: false, reason: (j && j.error) || '上传被拒绝' });
        } catch {
          resolve({ ok: false, reason: '返回解析失败' });
        }
      });
    });
    req.on('error', (e) => resolve({ ok: false, reason: String(e && e.message) }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, reason: '上传超时' }); });
    req.write(body);
    req.end();
  });
}

/** 附带上最近一段启动日志（若存在） */
function tailLog(file, maxLines = 120) {
  try {
    if (!file || !fs.existsSync(file)) return '';
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    return lines.slice(-maxLines).join('\n');
  } catch {
    return '';
  }
}

async function report(payload = {}) {
  const logFile = payload.logFile || '';
  const extra = payload.extra || '';
  const tail = tailLog(logFile);
  const text = collect({
    ...payload,
    extra: [extra, tail ? '\n--- 日志尾部 ---\n' + tail : ''].filter(Boolean).join('\n'),
  });
  const r = await upload(text);
  if (r.ok) {
    try { fs.writeFileSync(path.join(payload.dir || os.tmpdir(), 'wmc-last-report.txt'), text, 'utf8'); } catch { /* 忽略 */ }
  }
  return r;
}

module.exports = { report, collect };
