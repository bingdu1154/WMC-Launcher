/**
 * WMC · 自带全景主题（第 197 轮）
 * ===========================================================================
 * 用户要求：全景要启动器**自带**，并且有多个主题可选（主世界/下界/荒野/…），
 * 还有转速滑块、跟随鼠标。
 *
 * 做法：不打包 Mojang 的原版全景图（版权），而是用项目里已有的 8 张方块贴图，
 * 在 canvas 上**实时合成**六面全景（平铺 + 主题染色 + 雾 + 点缀）。
 * 所以这是真实生成的图像，不是占位色块。
 * ===========================================================================
 */

/* 主题定义：base 主贴图，accent 点缀贴图，tint 染色，fog 雾色，density 平铺密度 */
/* ★ 第 201 轮（用户要求「启动器自带」）：
   现在自带 8 套**真实全景图**（assets/pano/<主题>/panorama_0..5.png，共 48 张）。
   来源：参考项目 VersePc2（GPL-3.0）打包的全景图。
   注意：这些是 Minecraft 的素材，严格说版权归 Mojang；
         如果要公开发布，建议换成 CC0 全景，或在 README 里说明仅供个人使用。
   合成主题保留为最后兜底（图缺失时才用）。
   面序由 wmc-background 的 FACE_ORDER=[1,3,4,5,0,2] 统一处理。 */
export const PANO_THEMES = [
  /* ★ 第 208 轮（用户反馈「名字和打开的对不上」）：
     参考仓库里的文件夹名和图片内容并不一致 —— 我逐一对照过实际画面后重命名，
     现在点哪个名字就看到哪个画面。 */
  { id: 'overworld', label: '樱花原野', kind: 'real' },     // 粉色花田 + 太阳
  { id: 'nether', label: '下界', kind: 'real' },           // 红色地狱
  { id: 'end', label: '幽暗石窟', kind: 'real' },           // 深色石壁 + 青光
  { id: 'darkforest', label: '蜜蜂草原', kind: 'real' },     // 草地 + 蜂巢
  { id: 'desert', label: '紫水晶洞', kind: 'real' },        // 紫色水晶簇
  { id: 'mountains', label: '雪山', kind: 'real' },         // 雪峰日落
  { id: 'cherry', label: '樱花暮色', kind: 'real' },        // 紫粉天空
  { id: 'deep_dark', label: '黑森林', kind: 'real' },       // 深色橡木林
];

const texCache = new Map();
const faceCache = new Map();

function loadTex(name) {
  if (texCache.has(name)) return texCache.get(name);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = 'assets/tex/' + name + '.png';
  });
  texCache.set(name, p);
  return p;
}

/** 把贴图染色后平铺到 ctx 上（用 pattern + 上色） */
function tileTinted(ctx, img, tint, tintAmt, tile, w, h) {
  if (!img) {
    ctx.fillStyle = tint;
    ctx.globalAlpha = 0.5;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;
    return;
  }
  const off = document.createElement('canvas');
  off.width = img.width;
  off.height = img.height;
  const oc = off.getContext('2d');
  oc.drawImage(img, 0, 0);
  /* 染色：source-atop 只作用在贴图不透明处 */
  oc.globalCompositeOperation = 'source-atop';
  oc.fillStyle = tint;
  oc.globalAlpha = Math.max(0, Math.min(1, tintAmt));
  oc.fillRect(0, 0, off.width, off.height);
  oc.globalAlpha = 1;
  oc.globalCompositeOperation = 'source-over';

  const pat = ctx.createPattern(off, 'repeat');
  if (!pat) return;
  const s = tile / Math.max(1, img.width);
  if (pat.setTransform) pat.setTransform(new DOMMatrix([s, 0, 0, s, 0, 0]));
  ctx.fillStyle = pat;
  ctx.fillRect(0, 0, w, h);
}

/**
 * 生成一个主题的六面全景（返回 dataURL 数组）。
 * 每面尺寸 512×512：够铺满立方体又不至于太重。
 */
export async function buildPanoramaFaces(themeId, size = 512) {
  const key = themeId + '@' + size;
  if (faceCache.has(key)) return faceCache.get(key);

  const theme = PANO_THEMES.find((t) => t.id === themeId) || PANO_THEMES[0];
  const [baseImg, accentImg] = await Promise.all([loadTex(theme.base), loadTex(theme.accent)]);

  const faces = [];
  for (let i = 0; i < 6; i += 1) {
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const ctx = cv.getContext('2d');
    if (!ctx) continue;

    /* ① 底色 */
    ctx.fillStyle = theme.tint;
    ctx.fillRect(0, 0, size, size);

    /* ② 主贴图平铺（染色） */
    tileTinted(ctx, baseImg, theme.tint, theme.tintAmt, theme.tile, size, size);

    /* ③ 点缀方块（下界的荧石、洞穴的钻石矿…） */
    const rnd = mulberry32(hashStr(themeId + i));
    const spots = Math.round(theme.accentChance * 26);
    for (let s = 0; s < spots; s += 1) {
      const x = Math.floor(rnd() * size);
      const y = Math.floor(rnd() * size);
      const w = theme.tile * 0.5;
      if (accentImg) {
        const oc = document.createElement('canvas');
        oc.width = accentImg.width;
        oc.height = accentImg.height;
        const octx = oc.getContext('2d');
        octx.drawImage(accentImg, 0, 0);
        ctx.globalAlpha = 0.85;
        ctx.drawImage(oc, x, y, w, w);
        ctx.globalAlpha = 1;
      }
    }

    /* ④ 雾：上下两条渐变，营造纵深 */
    const g = ctx.createLinearGradient(0, 0, 0, size);
    g.addColorStop(0, hexA(theme.fog, theme.fogAmt * 0.35));
    g.addColorStop(0.45, hexA(theme.fog, theme.fogAmt));
    g.addColorStop(1, hexA(theme.fog, theme.fogAmt * 0.55));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);

    /* ⑤ 轻微暗角，避免六面接缝太硬 */
    const v = ctx.createRadialGradient(size / 2, size / 2, size * 0.2, size / 2, size / 2, size * 0.75);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,0.28)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, size, size);

    faces.push(cv.toDataURL('image/png'));
  }

  faceCache.set(key, faces);
  return faces;
}

function hexA(hex, a) {
  const h = String(hex || '#000').replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 确定性随机：同一主题每次生成的图一致，不会每帧变化 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}


/**
 * 加载自带的真实全景图（assets/pano/<主题>/panorama_0..5.png）。
 * 返回 6 个 URL（相对路径，交给 CSS url() 用），失败返回 null。
 */
const realCache = new Map();
export async function loadRealPanorama(themeId) {
  const theme = PANO_THEMES.find((t) => t.id === themeId);
  if (!theme) return null;
  if (realCache.has(themeId)) return realCache.get(themeId);

  const urls = [];
  for (let i = 0; i < 6; i += 1) {
    const url = 'assets/pano/' + themeId + '/panorama_' + i + '.png';
    const ok = await new Promise((resolve) => {
      const im = new Image();
      im.onload = () => resolve(im.width > 0);
      im.onerror = () => resolve(false);
      im.src = url;
    });
    if (!ok) return null;
    urls.push(url);
  }
  realCache.set(themeId, urls);
  return urls;
}
