/**
 * WMC · MC 全景渲染器（严格对齐 VersePc2 的实现）
 * ===========================================================================
 * 参考：doujie081231/VersePc2 · frontend/src/features/settings/wallpaper-panorama.js
 *       （GPL-3.0，本文件按其结构重写，未逐行复制）
 *
 * 它和我之前那版的**关键差异**（也是我之前做不好的原因）：
 *   ① 用 BoxGeometry(10,10,10) + MeshBasicMaterial(side: BackSide)
 *      → 站在盒子内部看，BackSide 决定看到的是内壁
 *   ② PerspectiveCamera(75, aspect, 0.1, 1000)，相机在原点
 *   ③ 面序 [1,3,4,5,0,2]（MC 的 panorama_0..5 不是自然面序）
 *   ④ 转速 ROTATION_SPEED=0.005，每帧 += 0.005 * dt * 0.06
 *   ⑤ 鼠标跟随：rotY += mouseX*0.15，rotX = mouseY*0.08
 * ===========================================================================
 */
import * as THREE from '../vendor/three.module.js';

export class PanoramaThree {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.cube = null;
    this.loaded = false;

    /* 与参考实现同名同值 */
    this.autoRotation = 0;
    this.ROTATION_SPEED = 0.005;
    this.mouseFollowEnabled = opts.follow !== false;
    this.mouseX = 0;
    this.mouseY = 0;
    this.currentTheme = '';
    this._loadSeq = 0;
    this._raf = 0;
    this._last = 0;
    this.destroyed = false;

    /* 用户可调的转速倍率（1-10，5 = 参考实现原速） */
    this.speedScale = Math.max(1, Math.min(10, Number(opts.speed ?? 5))) / 5;

    this._initThree();
    this._bindInput();
    this._loop = this._loop.bind(this);
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._loop);
  }

  _initThree() {
    const canvas = this.canvas;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(75, canvas.clientWidth / canvas.clientHeight, 0.1, 1000);
    this.camera.position.set(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: false,
      antialias: true,
      powerPreference: 'low-power',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    this.renderer.setClearColor(0x0a0a0a);

    const FACE_ORDER = [1, 3, 4, 5, 0, 2];
    const materials = FACE_ORDER.map(() => new THREE.MeshBasicMaterial({
      side: THREE.BackSide,
      color: 0x0a0a0a,
    }));

    const geometry = new THREE.BoxGeometry(10, 10, 10);
    this.cube = new THREE.Mesh(geometry, materials);
    this.scene.add(this.cube);
  }

  /** faces: 已按 FACE_ORDER 排好的 6 个 URL */
  async setTextures(faces) {
    if (!this.cube) return 0;
    const seq = ++this._loadSeq;

    /* ★ 不能用 THREE.TextureLoader：
       它默认给 <img> 加 crossOrigin="anonymous"，file:// 图片会因此加载失败，
       表现就是 texImage2D/texSubImage2D: bad image data（实测踩到两次）。
       自己 new Image() 加载（不加 crossorigin），再手工包成 Texture —— 这条路验证可行。 */
    const loadImage = (url) => new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.width > 0 ? img : null);
      img.onerror = () => resolve(null);
      img.src = url;
    });

    const images = await Promise.all(faces.map((u) => (u ? loadImage(u) : Promise.resolve(null))));
    if (this._loadSeq !== seq) return 0;

    let ok = 0;
    images.forEach((img, i) => {
      if (!img) return;
      const mat = this.cube.material[i];
      if (!mat) return;
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      if (mat.map) mat.map.dispose();
      mat.map = tex;
      mat.color = new THREE.Color(0xffffff);
      mat.needsUpdate = true;
      ok += 1;
    });
    this.loaded = ok > 0;
    return ok;
  }

  setSpeed(v) { this.speedScale = Math.max(1, Math.min(10, Number(v) || 5)) / 5; }
  setFollow(v) { this.mouseFollowEnabled = !!v; }

  _bindInput() {
    this._onMove = (e) => {
      /* 参考实现用的是 [-1,1] 区间（engine.mouseX/Y），这里同样归一化 */
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      this.mouseX = (e.clientX / w) * 2 - 1;
      this.mouseY = (e.clientY / h) * 2 - 1;
    };
    window.addEventListener('mousemove', this._onMove, { passive: true });
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
  }

  resize() {
    if (!this.renderer) return;
    const c = this.canvas;
    this.renderer.setSize(c.clientWidth, c.clientHeight, false);
    this.camera.aspect = c.clientWidth / (c.clientHeight || 1);
    this.camera.updateProjectionMatrix();
  }

  /* 和参考实现完全一致的每帧逻辑 */
  render(dt) {
    if (!this.renderer || !this.cube) return;
    const clampedDt = Math.min(dt, 100);
    this.autoRotation += this.ROTATION_SPEED * this.speedScale * clampedDt * 0.06;
    this.cube.rotation.y = this.autoRotation;

    if (this.mouseFollowEnabled) {
      this.cube.rotation.y += this.mouseX * 0.15;
      this.cube.rotation.x = this.mouseY * 0.08;
    } else {
      this.cube.rotation.x = 0;
    }
    this.renderer.render(this.scene, this.camera);
  }

  _loop(now) {
    if (this.destroyed) return;
    const dt = now - this._last;
    this._last = now;
    this.render(dt);
    this._raf = requestAnimationFrame(this._loop);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this._raf);
    window.removeEventListener('mousemove', this._onMove);
    window.removeEventListener('resize', this._onResize);
    try {
      if (this.cube) {
        for (const m of this.cube.material) { if (m.map) m.map.dispose(); m.dispose(); }
        this.cube.geometry.dispose();
      }
      if (this.renderer) { this.renderer.dispose(); }
    } catch { /* 忽略 */ }
  }
}
