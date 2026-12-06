/**
 * WMC · 启动引导（第 232 轮）
 * ===========================================================================
 * 关键约束（诊断条实测）：
 *   app.html 的 CSP 是 `connect-src 'none'` —— 动态 import() / fetch 都被拦：
 *       Refused to connect ... violates "connect-src 'none'"
 *   而 <script type="module" src=...> 走的是 script-src，不受影响。
 *
 * 所以这里不写 import()，改为用 JS 创建 module script 标签加载主模块，
 * 并用它的 onerror 捕获加载失败（错误仍可见，且不破坏 CSP 策略）。
 * ========================================================================== */
(function () {
  'use strict';

  function show(msg) {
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

  window.addEventListener('error', function (e) {
    var t = e && e.target;
    if (t && (t.tagName === 'SCRIPT' || t.tagName === 'LINK')) {
      show('资源加载失败：' + (t.src || t.href));
    } else {
      show('脚本错误：' + ((e && e.message) || '未知'));
    }
  }, true);

  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    show('未处理异常：' + ((r && (r.message || r)) || '未知'));
  });

  try {
    var s = document.createElement('script');
    s.type = 'module';
    s.src = 'scripts/app-shell.js';
    s.addEventListener('load', function () { window.__wmcShellLoaded = true; });
    s.addEventListener('error', function () {
      show('app-shell.js 加载失败（可能没打进包，或 MIME 不对）');
    });
    (document.body || document.head).appendChild(s);
  } catch (e) {
    show(String((e && e.message) || e));
  }

  setTimeout(function () {
    try {
      var host = document.querySelector('[data-wmc-page-host]');
      if (!host || host.childElementCount === 0) {
        show('界面未初始化：app-shell.js 可能没有执行');
      }
    } catch (e) { /* 忽略 */ }
  }, 6000);
})();
