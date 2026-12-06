/* WMC · Android 手机版增强（非模块，先于页面模块执行） */
(function () {
  'use strict';
  /* 只在安卓 WebView 里生效：桌面端没有 WMCAndroid，直接退出，
     否则会禁用右键菜单、拦截返回键等（桌面不需要）。 */
  if (typeof WMCAndroid === 'undefined' || !WMCAndroid.invoke) return;
  document.documentElement.classList.add('is-android');
  try {
    if (!localStorage.getItem('wmc-locale')) localStorage.setItem('wmc-locale', 'zh-CN');
  } catch (e) { }
  try { document.documentElement.lang = 'zh-CN'; } catch (e) { }

  /* 长按不要弹系统菜单 / 不要选中文字 */
  document.addEventListener('contextmenu', function (e) {
    if (e.target && e.target.closest && e.target.closest('input, textarea')) return;
    e.preventDefault();
  }, { passive: false });

  /* ==========================================================================
     首次启动：自动准备运行环境（用户要求「必要条件在出来的时候安装」）
     · 先查 Java 列表；没有可用的就自动装内置 runtime（不联网，解压 assets）
     · 只做一次，结果记在 localStorage
     ========================================================================== */
  setTimeout(function () {
    try {
      if (!window.wmc || !window.wmc.java) return;
      if (localStorage.getItem('wmc-runtime-ready') === '1') return;
      window.wmc.java.list({ refresh: true }).then(function (r) {
        var items = (r && r.items) || [];
        var ok = items.some(function (it) { return it && it.ok !== false; });
        if (ok) {
          localStorage.setItem('wmc-runtime-ready', '1');
          return;
        }
        /* 没有运行环境 → 自动安装（安卓端这是解压内置 runtime） */
        var tip = document.createElement('div');
        tip.className = 'wmc-android-tip';
        tip.textContent = '正在准备运行环境…';
        document.body.appendChild(tip);
        window.wmc.java.download({ major: 21 }).then(function (res) {
          tip.textContent = (res && res.ok) ? '运行环境已就绪' : '运行环境准备失败，请在「Java 与运行环境」页手动安装';
          if (res && res.ok) localStorage.setItem('wmc-runtime-ready', '1');
          setTimeout(function () { tip.remove(); }, res && res.ok ? 2500 : 6000);
        }).catch(function () {
          tip.textContent = '运行环境准备失败，请手动安装';
          setTimeout(function () { tip.remove(); }, 6000);
        });
      }).catch(function () { /* 忽略 */ });
    } catch (e) { /* 忽略 */ }
  }, 1500);

  /* 返回键：先关弹层，再回首页，最后交给系统 */
  window.__wmcBack = function () {
    /* 1. 自定义下拉 / 浮层 */
    var openMenus = document.querySelectorAll('.wmc-cs__menu:not([hidden]), .wmc-select__menu:not([hidden])');
    for (var i = openMenus.length - 1; i >= 0; i--) {
      var m = openMenus[i];
      if (m.offsetParent !== null) {
        document.body.click();
        return true;
      }
    }
    /* 2. 弹窗：点遮罩关闭 */
    var masks = document.querySelectorAll('[class*="mask"], [class*="overlay"], [class*="modal"]');
    for (var j = masks.length - 1; j >= 0; j--) {
      var el = masks[j];
      var cs = window.getComputedStyle(el);
      if (cs.position === 'fixed' && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.1) {
        var close = el.querySelector('[data-wmc-modal-close], .wmc-modal__close, .wmc-dialog__close');
        if (close) { close.click(); return true; }
      }
    }
    /* 3. 页面不在首页 → 回首页 */
    var shell = window.__wmcShell;
    var current = shell && shell.getId ? shell.getId() : '';
    if (current && current !== 'home') {
      shell.navigate('home');
      return true;
    }
    return false;
  };

  /* ------------------------------------------------------------------------
     [横屏版] 左侧导航可隐藏
     ------------------------------------------------------------------------
     用户要求：横屏 + 导航只留图标 + 导航栏可隐藏。
     这里在左上角挂一颗常驻小按钮：
       · 点一下收起导航，内容吃满整屏（适合看资源列表）
       · 再点一下展开
       · 状态记在 localStorage，下次进来保持
     ------------------------------------------------------------------------ */
  var NAV_KEY = 'wmc-nav-hidden';

  function applyNavState(hidden) {
    document.body.classList.toggle('wmc-navHidden', !!hidden);
    var btn = document.querySelector('.wmc-navToggle');
    if (btn) btn.setAttribute('aria-expanded', hidden ? 'false' : 'true');
  }

  function mountNavToggle() {
    if (document.querySelector('.wmc-navToggle')) return;
    var nav = document.querySelector('.wmc-app__nav');
    if (!nav) return;

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wmc-navToggle';
    btn.setAttribute('aria-label', '显示或隐藏导航栏');
    btn.setAttribute('aria-expanded', 'true');
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M4 7h16M4 12h16M4 17h16"></path></svg>';

    btn.addEventListener('click', function () {
      var next = !document.body.classList.contains('wmc-navHidden');
      applyNavState(next);
      try { localStorage.setItem(NAV_KEY, next ? '1' : '0'); } catch (e) { }
    });

    /* 放进顶栏左侧（比悬浮更干净，也不会压住页面标题）；
       顶栏还没建好时退回悬浮。 */
    var topbar = document.querySelector('.wmc-topbar');
    if (topbar) {
      topbar.insertBefore(btn, topbar.firstChild);
      btn.classList.add('wmc-navToggle--inbar');
    } else {
      document.body.appendChild(btn);
    }

    var saved = '0';
    try { saved = localStorage.getItem(NAV_KEY) || '0'; } catch (e) { }
    if (saved === '1') applyNavState(true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountNavToggle);
  } else {
    mountNavToggle();
  }
  /* 外壳是异步建的，晚一点再兜一次 */
  setTimeout(mountNavToggle, 600);
  setTimeout(mountNavToggle, 2000);

  /* 给页面一个稳定的高度（老 WebView 不认 dvh） */
  function fixHeight() {
    var h = window.innerHeight;
    document.documentElement.style.setProperty('--wmc-vh', h + 'px');
  }
  window.addEventListener('resize', fixHeight);
  window.addEventListener('orientationchange', function () { setTimeout(fixHeight, 120); });
  fixHeight();
})();
