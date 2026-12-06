/**
 * WMC · 启动引导（第 231 轮）
 * ===========================================================================
 * 为什么要独立成文件：
 *   app.html 的 CSP 是 `script-src 'self'`，**内联脚本会被浏览器拒绝执行**。
 *   我上一版把"错误横幅 + 动态 import"写成内联 <script>，在安卓 WebView 里
 *   直接被拦（诊断条里明确报 Refused to execute inline script），
 *   结果主模块没加载、页面只有静态骨架。
 *
 * 这里做两件事：
 *   ① 捕获启动期错误并显示到页面顶部（安卓上没法开控制台，只能这样看）
 *   ② 用动态 import 加载 app-shell.js，失败时把原因写出来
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

  import('./app-shell.js').then(function () {
    window.__wmcShellLoaded = true;
  }).catch(function (e) {
    show((e && (e.message || e.stack)) || String(e));
    try { console.error(e); } catch (err) { /* 忽略 */ }
  });

  /* 6 秒后还没挂出页面 → 主模块没跑起来 */
  setTimeout(function () {
    try {
      var host = document.querySelector('[data-wmc-page-host]');
      if (!host || host.childElementCount === 0) {
        show('界面未初始化：app-shell.js 可能没有执行');
      }
    } catch (e) { /* 忽略 */ }
  }, 6000);
})();
