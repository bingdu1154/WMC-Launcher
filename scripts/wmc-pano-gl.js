/**
 * WMC · 全景渲染器（WebGL2）
 * ===========================================================================
 * 为什么换成 WebGL2：
 *   CSS 3D 立方体有几个先天问题 —— 透视靠 perspective 猜、六面接缝明显、
 *   大立方体旋转时边缘会抖，和 VersePc2（Three.js + 透视相机）不是一个档次。
 *
 * 这里用和它们等价的思路，但不引 Three.js（省 600KB）：
 *   · 真透视相机（fov 80°，站在立方体中心）
 *   · 六个面当纹理贴在立方体上，从内部看
 *   · requestAnimationFrame 每帧推进角度，GPU 渲染，60fps 稳定
 *   · 跟随鼠标：鼠标位置映射成相机俯仰/偏航
 * ===========================================================================
 */

const VERT = `#version 300 es
in vec3 aPos;
in vec2 aUV;
uniform mat4 uProj;
uniform mat4 uView;
out vec2 vUV;
void main() {
  vUV = aUV;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  vec3 c = texture(uTex, vUV).rgb;
  outColor = vec4(c, 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error('shader: ' + gl.getShaderInfoLog(s));
  }
  return s;
}

/* 六个面：位置 + UV。面序由调用方给（MC 是 [1,3,4,5,0,2]） */
const FACES = [
  { name: 'front', normal: [0, 0, 1] },
  { name: 'right', normal: [1, 0, 0] },
  { name: 'back', normal: [0, 0, -1] },
  { name: 'left', normal: [-1, 0, 0] },
  { name: 'top', normal: [0, 1, 0] },
  { name: 'bottom', normal: [0, -1, 0] },
];

function faceQuad(n) {
  /* 从内部看：每个面朝向立方体中心，正面朝内 */
  const S = 1;
  const [nx, ny, nz] = n;
  let p;
  if (nz !== 0) p = [[-S, -S, S * nz], [S, -S, S * nz], [S, S, S * nz], [-S, S, S * nz]];
  else if (nx !== 0) p = [[S * nx, -S, -S], [S * nx, -S, S], [S * nx, S, S], [S * nx, S, -S]];
  else p = [[-S, S * ny, S], [S, S * ny, S], [S, S * ny, -S], [-S, S * ny, -S]];
  /* 保证从内部看是正面（逆时针） */
  if (ny < 0) p = [p[0], p[3], p[2], p[1]];
  else if (nx > 0) p = [p[0], p[3], p[2], p[1]];
  else if (nx < 0) p = [p[0], p[1], p[2], p[3]];
  else if (nz < 0) p = [p[0], p[3], p[2], p[1]];
  return p;
}

function perspective(fovyRad, aspect, near, far) {
  const f = 1 / Math.tan(fovyRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function rotY(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
}

function rotX(a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}

function mul(a, b) {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 4; j += 1) {
      let s = 0;
      for (let k = 0; k < 4; k += 1) s += a[k * 4 + j] * b[i * 4 + k];
      o[i * 4 + j] = s;
    }
  }
  return o;
}

export class PanoramaGL {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!this.gl) throw new Error('WebGL2 不可用');
    this.gl_ = this.gl;

    this.speed = Number(opts.speed ?? 5);      // 1-10
    this.follow = opts.follow !== false;
    this.mouseX = 0;
    this.mouseY = 0;
    this.angleY = 0;
    this.angleX = 0;
    this.raf = 0;
    this.last = 0;
    this.destroyed = false;

    this._initGL();
    this._bindInput();
    this._loop = this._loop.bind(this);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this._loop);
  }

  _initGL() {
    const gl = this.gl_;
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('link: ' + gl.getProgramInfoLog(prog));
    }
    this.prog = prog;
    gl.useProgram(prog);

    this.aPos = gl.getAttribLocation(prog, 'aPos');
    this.aUV = gl.getAttribLocation(prog, 'aUV');
    this.uProj = gl.getUniformLocation(prog, 'uProj');
    this.uView = gl.getUniformLocation(prog, 'uView');
    this.uTex = gl.getUniformLocation(prog, 'uTex');

    /* 每个面一组 VAO */
    this.faceVAOs = [];
    for (const f of FACES) {
      const quad = faceQuad(f.normal);
      const verts = [];
      const uvs = [];
      /* 两个三角形：0,1,2 + 0,2,3 */
      const idx = [0, 1, 2, 0, 2, 3];
      for (const i of idx) {
        verts.push(quad[i][0], quad[i][1], quad[i][2]);
        const uv = [[0, 1], [1, 1], [1, 0], [0, 0]][i];
        uvs.push(uv[0], uv[1]);
      }
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      const vb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(this.aPos);
      gl.vertexAttribPointer(this.aPos, 3, gl.FLOAT, false, 0, 0);

      const ub = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, ub);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uvs), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(this.aUV);
      gl.vertexAttribPointer(this.aUV, 2, gl.FLOAT, false, 0, 0);

      gl.bindVertexArray(null);
      this.faceVAOs.push({ vao, tex: null });
    }
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);   // 从内部看，两面都要
  }

  /** faces: 6 个图片 URL，按 MC 的顺序（调用方已排好序） */
  async setTextures(faces) {
    const gl = this.gl_;
    const load = (url) => new Promise((resolve) => {
      const img = new Image();
      img.onload = async () => {
        /* 必须等 decode 完成：解码前 texImage2D 会报 bad image data */
        try { await img.decode(); } catch { /* 老引擎没有 decode，忽略 */ }
        resolve(img.width > 0 ? img : null);
      };
      img.onerror = () => resolve(null);
      /* 不要设 crossOrigin：本地 file:// 图片设了会被 CORS 拦掉。 */
      img.src = url;
    });
    const imgs = await Promise.all(faces.map(load));
    const okCount = imgs.filter(Boolean).length;
    if (okCount < 6) console.warn('[WMC] 全景贴图只加载到', okCount, '/6');
    this.loadedFaces = okCount;
    if (this.destroyed) return;
    imgs.forEach((img, i) => {
      const slot = this.faceVAOs[i];
      if (!slot) return;
      if (slot.tex) gl.deleteTexture(slot.tex);
      if (!img) { slot.tex = null; return; }
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      /* 全景图不是 2 的幂也没关系：Clamp + Linear 即可 */
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      slot.tex = tex;
    });
    return this.loadedFaces || 0;
  }

  setSpeed(v) { this.speed = Math.max(1, Math.min(10, Number(v) || 5)); }
  setFollow(v) { this.follow = !!v; }

  _bindInput() {
    this._onMove = (e) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      this.mouseX = (e.clientX / w) - 0.5;
      this.mouseY = (e.clientY / h) - 0.5;
    };
    window.addEventListener('mousemove', this._onMove, { passive: true });
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  resize() {
    const c = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth || window.innerWidth;
    const h = c.clientHeight || window.innerHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    this.gl_.viewport(0, 0, c.width, c.height);
  }

  _loop(now) {
    if (this.destroyed) return;
    const dt = Math.min(100, now - this.last);
    this.last = now;

    /* 转速：speed 1-10 → 约 0.10 ~ 0.55 rad/s（和 VersePc2 的 0.3 rad/s 同量级） */
    const radPerSec = 0.05 + (this.speed - 1) * 0.05;
    this.angleY += radPerSec * (dt / 1000);

    if (this.follow) {
      /* 鼠标偏移平滑叠加（不覆盖自转，和参考实现一致） */
      const targetX = -this.mouseY * 0.35;
      this.angleX += (targetX - this.angleX) * 0.08;
    } else {
      this.angleX += (0 - this.angleX) * 0.08;
    }

    const gl = this.gl_;
    gl.clearColor(0.02, 0.02, 0.03, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const aspect = (this.canvas.width || 1) / (this.canvas.height || 1);
    const proj = perspective((80 * Math.PI) / 180, aspect, 0.1, 10);
    const view = mul(rotX(this.angleX), rotY(this.angleY + (this.follow ? this.mouseX * 0.6 : 0)));

    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.uProj, false, proj);
    gl.uniformMatrix4fv(this.uView, false, view);
    gl.uniform1i(this.uTex, 0);

    for (const slot of this.faceVAOs) {
      if (!slot.tex) continue;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, slot.tex);
      gl.bindVertexArray(slot.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    gl.bindVertexArray(null);

    this.raf = requestAnimationFrame(this._loop);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('mousemove', this._onMove);
    window.removeEventListener('resize', this._onResize);
    const gl = this.gl_;
    for (const slot of this.faceVAOs) if (slot.tex) gl.deleteTexture(slot.tex);
  }
}
