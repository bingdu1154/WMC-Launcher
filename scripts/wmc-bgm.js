/**
 * WMC · 背景音乐（第 209 轮）
 * ===========================================================================
 * 用户要求：个性化里加一个背景音乐。
 *   · 选一个本地音频（mp3/wav/ogg/flac/m4a/aac），**复制**到 <启动器>/background/
 *   · 循环播放，音量可调，可开关
 *   · Chromium 会拦「未经用户手势」的自动播放，所以先尝试播放，
 *     被拦就在第一次点击/按键时补上（不弹任何提示，静默处理）
 * ===========================================================================
 */
import { readPrefs, onPrefsChange } from './wmc-prefs.js';

const AUDIO_ID = 'wmc-bgm';

let audio = null;
let gestureBound = false;
let pendingPlay = false;

function toFileUrl(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (/^(file|data|blob):/i.test(s)) return s;
  return 'file:///' + s.replace(/\\/g, '/').replace(/^\/+/, '');
}

function ensureAudio() {
  if (audio) return audio;
  let node = document.getElementById(AUDIO_ID);
  if (!node) {
    node = document.createElement('audio');
    node.id = AUDIO_ID;
    node.loop = true;
    node.preload = 'auto';
    node.style.display = 'none';
    document.body.appendChild(node);
  }
  audio = node;
  return audio;
}

function tryPlay() {
  if (!audio) return;
  const p = audio.play();
  if (p && typeof p.catch === 'function') {
    p.catch(() => {
      /* 被自动播放策略拦了：等第一次用户手势再补 */
      pendingPlay = true;
      bindGesture();
    });
  }
}

function bindGesture() {
  if (gestureBound) return;
  gestureBound = true;
  const kick = () => {
    if (!pendingPlay) return;
    pendingPlay = false;
    tryPlay();
  };
  window.addEventListener('pointerdown', kick, { once: true, capture: true });
  window.addEventListener('keydown', kick, { once: true, capture: true });
}

/** 按偏好应用背景音乐 */
export function applyBgm(prefs) {
  const p = prefs || readPrefs();
  const src = String(p.bgmPath || '').trim();
  const on = p.bgmOn !== false && !!src;

  if (!on) {
    if (audio) {
      try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch { /* 忽略 */ }
    }
    pendingPlay = false;
    return;
  }

  const node = ensureAudio();
  const url = toFileUrl(src);
  if (node.src !== url) {
    node.src = url;
    node.load();
  }
  node.loop = true;
  node.volume = Math.min(1, Math.max(0, Number(p.bgmVolume ?? 0.35)));
  tryPlay();
}

let started = false;
export function mountBgm() {
  if (started) return;
  started = true;
  applyBgm();
  try { onPrefsChange((p) => applyBgm(p)); } catch { /* 忽略 */ }
}

export function bgmElement() {
  return audio;
}
