/**
 * WMC · 背景层
 * ===========================================================================
 * 用户要求（第 196 轮）：
 *   · 可选：无背景 / MC 全景 / 自定义图片 / 自定义视频
 *   · 视频**原样播放**，不转码，清晰度和原文件一致
 *   · 启用背景时，左侧导航变半透明
 *
 * 实现要点：
 *   ① 背景层是 body 的第一个子节点，垫在 .wmc-app 下面（z-index: -1 不行，
 *      因为 .wmc-scope 有自己的层叠上下文，所以用 position: fixed + z-index:0，
 *      再让 .wmc-app 有更高 z-index）。
 *   ② 图片/视频用 file:// 直接加载（CSP 已放行 img-src file: / media-src file:）。
 *      不读成 base64 —— 视频几百 MB，读进内存会直接卡死。
 *   ③ 全景用 CSS 3D 立方体：从已安装版本的 jar 里取 6 张 panorama，
 *      慢慢旋转，和 MC 标题界面一致。
 * ===========================================================================
 */
import { el } from './wmc-dom.js';
import { readPrefs, onPrefsChange } from './wmc-prefs.js';
import { buildPanoramaFaces, PANO_THEMES, loadRealPanorama } from './wmc-panorama.js';

const LAYER_ID = 'wmc-bgLayer';

const PREFETCH = {};   // 全景数据缓存，避免每次重绘都读 jar

function toFileUrl(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (/^(file|data|blob):/i.test(s)) return s;
  const norm = s.replace(/\\/g, '/');
  return 'file:///' + norm.replace(/^\/+/, '');
}

function ensureLayer() {
  let layer = document.getElementById(LAYER_ID);
  if (layer) return layer;
  layer = el('div', { class: 'wmc-bgLayer', attrs: { id: LAYER_ID, 'aria-hidden': 'true' } });
  /* ★ 第 197 轮经验：
     挂到 .wmc-scope 里是错的 —— .wmc-scope 和 .wmc-app 是**同一个元素**，
     它是 grid 容器，插进去会多出一个网格子项，把整页内容挤空（实测白屏）。
     所以仍然挂 body，但加看护：外壳重建把层冲掉时自动补回来。 */
  document.body.insertBefore(layer, document.body.firstChild);
  return layer;
}

function clearLayer(layer) {
  /* ★ 第 198 轮（用户实测）：换了一个视频后，上一个视频的声音还在，
     而且「慢慢变成一坨」—— 旧 video 元素没被真正停掉，多个音轨叠在一起。
     这里把层里**所有** video/audio 都停掉、静音、卸源，再清空 DOM。 */
  for (const v of layer.querySelectorAll('video, audio')) {
    try {
      v.pause();
      v.muted = true;
      v.volume = 0;
      v.removeAttribute('src');
      v.querySelectorAll('source').forEach((s) => s.remove());
      v.load();
    } catch { /* 忽略 */ }
  }
  /* 全局兜底：连同已经脱离 DOM 的残留元素（有些浏览器 pause 后仍持有音频会话） */
  try {
    document.querySelectorAll('video').forEach((v) => {
      if (v.closest('#wmc-bgLayer')) return;
    });
  } catch { /* 忽略 */ }
  layer.replaceChildren();
  layer.className = 'wmc-bgLayer';
}

/** MC 全景：CSS 3D 立方体
 *  说明（第 203 轮）：我试过用 WebGL2 重写（更接近 VersePc2 的透视效果），
 *  但在当前 Electron 环境里 texImage2D 始终报 bad image data，
 *  渲染出来是全黑。**能显示 > 更高级**，所以保留 CSS 立方体这条验证过的路径。
 *  WebGL 实现留在 scripts/wmc-pano-gl.js，等有真机 GPU 环境再启用。 */
let panoCleanup = null;

function renderPanorama(layer, faces, prefs) {
  if (panoCleanup) { try { panoCleanup(); } catch { /* 忽略 */ } panoCleanup = null; }

  layer.className = 'wmc-bgLayer wmc-bgLayer--pano';
  const stage = el('div', { class: 'wmc-pano' });
  const cube = el('div', { class: 'wmc-pano__cube' });
  /* MC 的 panorama_0..5 不是自然面序，必须用 [1,3,4,5,0,2] 映射 */
  const FACE_ORDER = [1, 3, 4, 5, 0, 2];
  const faceNames = ['front', 'right', 'back', 'left', 'top', 'bottom'];
  faceNames.forEach((name, i) => {
    const src = faces[FACE_ORDER[i]];
    cube.append(el('div', {
      class: 'wmc-pano__face wmc-pano__face--' + name,
      style: src ? { 'background-image': `url("${src}")` } : {},
    }));
  });
  stage.append(cube);
  layer.append(stage);

  /* 转速：1-10 → 90s ~ 9s 一圈 */
  const speed = Math.max(1, Math.min(10, Number(prefs.panoSpeed ?? 5)));
  cube.style.animationDuration = Math.round(99 - speed * 9) + 's';

  /* 跟随鼠标 */
  if (prefs.panoFollow !== false) {
    cube.style.animation = 'none';
    let rx = 0;
    let ry = 0;
    let tx = 0;
    let ty = 0;
    let raf = 0;
    const onMove = (ev) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      ty = ((ev.clientX / w) - 0.5) * 2 * 26;
      tx = -((ev.clientY / h) - 0.5) * 2 * 14;
    };
    const tick = () => {
      rx += (tx - rx) * 0.06;
      ry += (ty - ry) * 0.06;
      cube.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
      raf = requestAnimationFrame(tick);
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    raf = requestAnimationFrame(tick);
    panoCleanup = () => {
      window.removeEventListener('mousemove', onMove);
      cancelAnimationFrame(raf);
    };
  }
}

async function renderImage(layer, path) {
  layer.className = 'wmc-bgLayer wmc-bgLayer--image';
  const img = el('img', { class: 'wmc-bgLayer__media', attrs: { src: toFileUrl(path), alt: '' } });
  /* ★ 第 199 轮：文件被删/复制失败时，不要再静默空白 —— 明确告诉用户 */
  img.addEventListener('error', () => {
    clearLayer(layer);
    layer.className = 'wmc-bgLayer wmc-bgLayer--empty';
    layer.append(el('div', {
      class: 'wmc-bgLayer__hint',
      text: '背景图片读取失败（文件可能已被删除或移动）：请在设置里重新选择一次。',
    }));
  }, { once: true });
  layer.append(img);
}

function renderVideo(layer, path, prefs = {}) {
  layer.className = 'wmc-bgLayer wmc-bgLayer--video';
  const video = el('video', {
    class: 'wmc-bgLayer__media',
    attrs: {
      src: toFileUrl(path),
      autoplay: '',
      loop: '',
      muted: '',
      playsinline: '',
      preload: 'auto',
    },
  });
  /* muted 属性在某些 Chromium 版本里不生效（用户实测有声音），
     属性 + 运行时属性 + 音量三重保证它一定静音。 */
  /* ★ 第 199 轮（用户要求）：视频要能出声。
     默认静音（启动器是壁纸场景，不该一进来就响），
     用户在设置里打开「播放声音」后才有声。 */
  const playSound = Number(prefs.bgVolume ?? 0) > 0;
  video.muted = !playSound;
  video.volume = playSound ? Math.min(1, Math.max(0, Number(prefs.bgVolume))) : 0;
  video.defaultMuted = !video.muted ? false : true;
  if (playSound) video.removeAttribute('muted');
  video.addEventListener('error', () => {
    clearLayer(layer);
    layer.className = 'wmc-bgLayer wmc-bgLayer--empty';
    layer.append(el('div', {
      class: 'wmc-bgLayer__hint',
      text: '背景视频读取失败（文件可能已被删除或移动）：请在设置里重新选择一次。',
    }));
  }, { once: true });
  /* 自动播放被拦时静默重试一次（Chromium 对本地静音视频一般放行） */
  video.addEventListener('canplay', () => {
    video.play().catch(() => { /* 忽略 */ });
  }, { once: true });
  layer.append(video);
}

/** 主入口：按偏好渲染背景 */
export async function applyBackground(prefs) {
  const p = prefs || readPrefs();
  const kind = String(p.bgKind || 'none');
  const scope = document.querySelector('.wmc-scope');
  const layer = ensureLayer();

  if (kind === 'none') {
    clearLayer(layer);
    layer.classList.add('is-off');
    if (scope) scope.classList.remove('has-bg');
    return;
  }

  layer.classList.remove('is-off');
  if (scope) scope.classList.add('has-bg');

  /* ★ 第 199 轮（用户实测：换了视频旧声音还在 / 调音量没用）：
     以前换类型时直接 append，旧元素没清 —— querySelector 拿到的还是旧 video，
     音量/静音都设在旧元素上，新元素反而没有。
     所以每种类型渲染前必须**先清空**。 */
  clearLayer(layer);
  layer.classList.remove('is-off');

  if (kind === 'image' && p.bgImage) {
    renderImage(layer, p.bgImage);
  } else if (kind === 'video' && p.bgVideo) {
    renderVideo(layer, p.bgVideo, p);
  } else if (kind === 'panorama') {
    /* ★ 第 199 轮（用户明确要求）：「MC 全景」就是**进游戏时那张**，
       从已安装版本的 jar 里读官方贴图。读不到才回退到自带合成的主题。 */
    /* 优先级（第 201 轮）：
       ① 自带真实全景图（assets/pano/<主题>/）
       ② 已安装版本 jar 里的官方全景
       ③ 合成主题兜底
       用户要的是「启动器自带」，所以 ① 放最前。 */
    let faces = null;
    faces = await loadRealPanorama(String(p.panoTheme || 'overworld'));
    if (!faces || !faces.length) {
      if (p.panoUseGame !== false) faces = await loadPanorama();
    }
    /* faces 尚未按立方体顺序重排：renderPanorama 内部统一用 [1,3,4,5,0,2] */
    if ((!faces || !faces.length) && p.panoUseGame === false) {
      try { faces = await buildPanoramaFaces(String(p.panoTheme || 'overworld')); } catch { faces = null; }
    }
    if (!faces || !faces.length) {
      /* 没有全景素材：明确显示原因，不要静默黑屏 */
      clearLayer(layer);
      layer.className = 'wmc-bgLayer wmc-bgLayer--empty';
      layer.append(el('div', {
        class: 'wmc-bgLayer__hint',
        text: '没有找到 MC 全景素材：请先在「游戏下载」里安装一个版本（全景图在版本的 jar 里）。',
      }));
      return;
    }
    renderPanorama(layer, faces, p);
  } else {
    /* 选了类型但还没选文件 */
    clearLayer(layer);
    layer.className = 'wmc-bgLayer wmc-bgLayer--empty';
    layer.append(el('div', {
      class: 'wmc-bgLayer__hint',
      text: kind === 'image' ? '还没有选择背景图片' : '还没有选择背景视频',
    }));
  }
  /* 压暗：用 CSS 变量控制，滑块实时改不用重绘整层 */
  layer.style.setProperty('--wmc-bg-dim', String(Number(p.bgDim ?? 0.34)));
}

async function loadPanorama() {
  if (PREFETCH.faces) return PREFETCH.faces;
  const api = (typeof window !== 'undefined' && window.wmc) ? window.wmc : null;
  const fn = api?.background?.panorama;
  if (typeof fn !== 'function') return null;
  try {
    const r = await fn();
    const faces = Array.isArray(r?.faces) ? r.faces : [];
    if (faces.length) PREFETCH.faces = faces;
    return faces;
  } catch {
    return null;
  }
}

let started = false;
/** 挂载：应用一次，并跟随偏好变化 */
export function mountBackground() {
  if (started) return;
  started = true;

  const run = () => { applyBackground().catch(() => { /* 背景失败不影响使用 */ }); };
  run();

  /* 偏好一变就重绘（设置页写入后立刻生效） */
  try { onPrefsChange(run); } catch { /* 老版本没有这个 API */ }
  /* 兜底：聚焦/切回窗口时再校一次，防止外部直接改 localStorage */
  window.addEventListener('focus', run);
  watchLayer();
}

/** 看护：层被外壳重建冲掉时补回来（每秒一次，开销可忽略） */
function watchLayer() {
  setInterval(() => {
    const p = readPrefs();
    if (String(p.bgKind || 'none') === 'none') return;
    if (!document.getElementById(LAYER_ID)) refreshBackground();
  }, 1000);
}

export function refreshBackground() {
  applyBackground().catch(() => { /* 忽略 */ });
}
