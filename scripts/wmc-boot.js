/**
 * WMC · 启动引导（第 238 轮）
 * ===========================================================================
 * 职责：
 *   ① 捕获启动期错误并显示在页面顶部（安卓 WebView 没有控制台，只能这样看）
 *   ② 用 module script 标签加载 app-shell.js（不能写 import()，
 *      因为 CSP 是 connect-src 'self'，动态 import 会被拦）
 *   ③ 启动失败时**自动上报**（mclo.gs），可在设置里关闭
 * ========================================================================== */
(function () {
  'use strict';

  var reported = false;

  /* 只有调试时（?debug=1 或 localStorage['wmc-show-boot-error']==='1'）才显示红条；
     普通用户看不到报错，但问题仍会静默上报。 */
  var VISIBLE = (function () {
    try {
      if (/[?&]debug=1/.test(location.search)) return true;
      return localStorage.getItem('wmc-show-boot-error') === '1';
    } catch (e) { return false; }
  })();

  function show(msg) {
    try { console.error('[WMC] 启动问题：' + msg); } catch (e) { /* 忽略 */ }
    if (!VISIBLE) return;
    try {
      var bar = document.getElementById('wmcBootError');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'wmcBootError';
        bar.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:999999;padding:12px 16px;'
          + 'background:#C4453A;color:#fff;font:12px/1.65 system-ui,sans-serif;white-space:pre-wrap;'
          + 'max-height:60vh;overflow:auto';
        (document.body || document.documentElement).appendChild(bar);
      }
      bar.textContent = '启动失败：' + msg;
    } catch (e) { /* 忽略 */ }
  }

  function appendLine(text) {
    if (!VISIBLE) return;
    try {
      var bar = document.getElementById('wmcBootError');
      if (bar) bar.textContent += '\n\n' + text;
    } catch (e) { /* 忽略 */ }
  }

  /* 自动上报（设置里可关：wmc-ui-prefs.reportAuto === false） */
  function autoReport(kind, message, stack) {
    if (reported) return;
    try {
      var raw = localStorage.getItem('wmc-ui-prefs');
      var prefs = raw ? JSON.parse(raw) : {};
      if (prefs && prefs.reportAuto === false) return;
    } catch (e) { /* 读不到就按默认上报 */ }
    if (!window.wmc || !window.wmc.tools || typeof window.wmc.tools.report !== 'function') return;
    reported = true;
    try {
      window.wmc.tools.report({
        kind: kind,
        message: String(message || ''),
        stack: String(stack || ''),
        platform: navigator.platform,
      }).then(function (r) {
        if (r && r.ok && r.url) appendLine('已自动上报：' + r.url);
        else appendLine('自动上报失败：' + ((r && r.reason) || '未知'));
      }).catch(function (e2) {
        appendLine('自动上报异常：' + String((e2 && e2.message) || e2));
      });
    } catch (e3) { /* 忽略 */ }
  }

  window.addEventListener('error', function (e) {
    var t = e && e.target;
    if (t && (t.tagName === 'SCRIPT' || t.tagName === 'LINK')) {
      show('资源加载失败：' + (t.src || t.href));
      autoReport('resource', t.src || t.href, '');
    } else {
      show('脚本错误：' + ((e && e.message) || '未知'));
      autoReport('script', (e && e.message) || '未知', (e && e.error && e.error.stack) || '');
    }
  }, true);

  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    show('未处理异常：' + ((r && (r.message || r)) || '未知'));
    autoReport('rejection', (r && (r.message || r)) || '未知', (r && r.stack) || '');
  });

  /* 用 module script 标签加载主模块（受 script-src 管辖，符合现有 CSP） */
  try {
    var s = document.createElement('script');
    s.type = 'module';
    s.src = 'scripts/app-shell.js';
    s.addEventListener('load', function () { window.__wmcShellLoaded = true; });
    s.addEventListener('error', function () {
      show('app-shell.js 加载失败（可能没打进包，或 MIME 不对）');
      autoReport('module', 'app-shell.js 加载失败', '');
    });
    (document.body || document.head).appendChild(s);
  } catch (e) {
    show(String((e && e.message) || e));
    autoReport('module', String((e && e.message) || e), '');
  }

  setTimeout(function () {
    try {
      var host = document.querySelector('[data-wmc-page-host]');
      if (!host || host.childElementCount === 0) {
        show('界面未初始化：app-shell.js 可能没有执行');
        autoReport('no-mount', '页面未挂载', '');
      }
    } catch (e) { /* 忽略 */ }
  }, 6000);
})();
