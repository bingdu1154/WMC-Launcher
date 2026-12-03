/**
 * WMC 启动器 · 全局浮层容器（portal）
 * ---------------------------------------------------------------------------
 * 所有弹窗 / 遮罩 / 信笺浮层都挂到这一个固定在全屏最上层的容器里，而不是各自往
 * document.body 追加。好处：
 *   · 层级统一（z-index 9999），永远盖在当前页面上方，不会出现「弹窗跑到页面下方」；
 *   · 与页面路由完全解耦 —— 打开/关闭弹窗不会影响当前页，也不会触发任何跳转；
 *   · 容器一次性创建（带 wmc-scope，保证设计令牌可用）。
 *
 * 注意：容器本身 pointer-events: none（不挡页面点击），只有它的子节点接收事件。
 *
 * ★ 第 119 轮修复：这个容器是**独立的一层 .wmc-scope**，不会继承外壳那层的
 *   深色 / 主色 / 圆角偏好。以前没人管它，于是「深色主题下点开账号中心，
 *   弹窗还是白的」「换主色弹窗不跟着变」。现在容器创建时、以及每次挂浮层时，
 *   都同步一次偏好。
 */
import { el } from './wmc-dom.js';
import { applyPrefs } from './wmc-prefs.js';

let layer = null;

/** 取（或创建）全局浮层容器 */
export function portalLayer() {
  if (layer && layer.isConnected) return layer;
  const existing = document.getElementById('wmc-portal');
  if (existing) {
    layer = existing;
    applyPrefs();
    return layer;
  }
  layer = el('div', {
    class: 'wmc-portal wmc-scope',
    attrs: { id: 'wmc-portal' },
  });
  document.body.append(layer);
  applyPrefs();
  return layer;
}

/** 把一个浮层节点挂进全局容器；返回一个 remove 函数 */
export function mountPortal(node) {
  const host = portalLayer();
  host.append(node);
  /* 浮层自己也可能带 .wmc-scope（账号中心 / 信笺），挂上去之后再统一刷一次，
     保证它跟着当前主题、主色、圆角走 */
  applyPrefs();
  return () => node.remove();
}
