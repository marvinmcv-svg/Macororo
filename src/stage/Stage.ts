import { M } from '../data/project';

/**
 * One camera for the whole site. Every scene is a real photograph drawn on a single WebGL quad:
 * a depth map gives it parallax when you look around, a second exposure turns it to night,
 * and moving between scenes dives through a point of the picture into the next one.
 */
export type Shot = {
  id: string;
  img: string;
  night?: string;
  depth?: string;
  /** part of the picture that must stay visible, in uv: x0, y0, x1, y1 */
  fit: [number, number, number, number];
  /** a room: fills the screen and can be looked around */
  room?: boolean;
  /** darkening at night for pictures with no night exposure */
  dim?: number;
};
export type Insets = { l: number; r: number; t: number; b: number };
type Tex = { t: WebGLTexture; w: number; h: number };
type Loaded = { day: Tex; night: Tex; depth: Tex | null };
type View = { shot: Shot; L: Loaded; zoom: number; at: [number, number]; blur: number };

const VS = `#version 300 es
in vec2 p; out vec2 q; void main(){ q = p*.5+.5; q.y = 1.-q.y; gl_Position = vec4(p,0,1); }`;
const FS = `#version 300 es
precision highp float;
in vec2 q; out vec4 o;
uniform sampler2D dA,nA,zA,dB,nB,zB;
uniform vec4 vA,vB;      // centre uv, extent uv
uniform vec3 lA,lB;      // look xy, depth strength
uniform vec4 xA,xB;      // blur, dive x, dive y, dim
uniform float mixv, night, time;
vec3 tap(sampler2D d, sampler2D n, vec2 uv){
  if (night<=.001) return texture(d,uv).rgb;
  if (night>=.999) return texture(n,uv).rgb;
  return mix(texture(d,uv).rgb, texture(n,uv).rgb, night);
}
vec3 shot(sampler2D d, sampler2D n, sampler2D z, vec4 v, vec3 l, vec4 x){
  vec2 uv = v.xy + (q-.5)*v.zw;
  if (l.z>0.) { vec2 b = uv; for(int i=0;i<5;i++) uv = b + l.xy*l.z*(texture(z,uv).r-.32); }
  vec3 c;
  if (x.x<.002) c = tap(d,n,uv);
  else {
    float r = fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
    c = vec3(0); for(int i=0;i<14;i++){ float t=(float(i)+r)/14.; c += tap(d,n,mix(uv,x.yz,t*x.x)); } c/=14.;
  }
  return c*mix(vec3(1), vec3(.62,.56,.52)*x.w+(1.-x.w), night*step(.001,x.w));
}
void main(){
  vec3 c = mixv<=0. ? shot(dA,nA,zA,vA,lA,xA) : mixv>=1. ? shot(dB,nB,zB,vB,lB,xB)
         : mix(shot(dA,nA,zA,vA,lA,xA), shot(dB,nB,zB,vB,lB,xB), mixv);
  vec2 k = q-.5; c *= 1.-dot(k,k)*.55;
  c += (fract(sin(dot(gl_FragCoord.xy+time,vec2(12.9898,78.233)))*43758.5453)-.5)*.028;
  o = vec4(c,1);
}`;

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Stage {
  readonly ok: boolean;
  private gl!: WebGL2RenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private cache = new Map<string, Promise<Tex>>();
  private a: View | null = null;
  private b: View | null = null;
  private mixv = 0;
  private night = 0;
  private nightTo = 0;
  private look = { x: 0, y: 0, tx: 0, ty: 0 };
  private insets: Insets = { l: 0, r: 0, t: 0, b: 0 };
  private to: Insets = { l: 0, r: 0, t: 0, b: 0 };
  private raf = 0;
  private last = 0;
  private W = 1;
  private H = 1;
  private token = 0;
  private drag: { x: number; y: number; tx: number; ty: number } | null = null;
  private frames = new Set<() => void>();
  private ro: ResizeObserver;

  constructor(private canvas: HTMLCanvasElement, private surface: HTMLElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.ok = !!gl;
    this.ro = new ResizeObserver(() => this.resize());
    if (!gl) return;
    this.gl = gl;
    const sh = (t: number, s: string) => {
      const x = gl.createShader(t)!;
      gl.shaderSource(x, s);
      gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) || 'shader');
      return x;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    gl.useProgram(p);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['dA', 'nA', 'zA', 'dB', 'nB', 'zB', 'vA', 'vB', 'lA', 'lB', 'xA', 'xB', 'mixv', 'night', 'time']) this.u[n] = gl.getUniformLocation(p, n);
    ['dA', 'nA', 'zA', 'dB', 'nB', 'zB'].forEach((n, i) => gl.uniform1i(this.u[n], i));
    this.ro.observe(canvas);
    surface.addEventListener('pointerdown', this.down);
    window.addEventListener('pointermove', this.move, { passive: true });
    window.addEventListener('pointerup', this.up);
    window.addEventListener('pointercancel', this.up);
    this.resize();
    this.raf = requestAnimationFrame(this.loop);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.surface.removeEventListener('pointerdown', this.down);
    window.removeEventListener('pointermove', this.move);
    window.removeEventListener('pointerup', this.up);
    window.removeEventListener('pointercancel', this.up);
    this.token++;
  }

  onFrame(cb: () => void) {
    this.frames.add(cb);
    return () => void this.frames.delete(cb);
  }

  setInsets(i: Insets) { this.to = i; if (!this.a) this.insets = { ...i }; }
  setNight(on: boolean, instant = false) { this.nightTo = on ? 1 : 0; if (instant || REDUCED) this.night = this.nightTo; }
  nudge(dx: number, dy = 0) { this.look.tx = clamp(this.look.tx + dx, -1, 1); this.look.ty = clamp(this.look.ty + dy, -1, 1); }

  preload(s: Shot) { if (this.ok) this.load(s).catch(() => {}); }

  /**
   * Travel to a shot through `dive` (uv of the current picture). `between` lets footage play
   * over the cut: it runs once the picture has rushed in and resolves when the next may appear.
   */
  async go(s: Shot, dive: [number, number] = [0.5, 0.5], between?: () => Promise<void>) {
    if (!this.ok) return;
    const me = ++this.token;
    if (this.b) { this.a = this.mixv > 0.5 ? this.b : this.a; this.b = null; this.mixv = 0; }
    const L = await this.load(s);
    if (me !== this.token) return;
    const next: View = { shot: s, L, zoom: 1, at: [0.5, 0.5], blur: 0 };
    if (!this.a) {
      this.a = next;
      if (!REDUCED) await this.tween(1900, (t) => { next.zoom = 1.22 - 0.22 * (1 - Math.pow(1 - t, 4)); }, me);
      return;
    }
    const from = this.a;
    from.at = dive;
    const z0 = from.zoom;
    if (REDUCED) {
      this.b = next;
      await this.tween(350, (t) => { this.mixv = t; }, me);
    } else if (between) {
      await this.tween(1150, (t) => { const k = t * t * t; from.zoom = z0 + (6 - z0) * k; from.blur = 0.34 * k; }, me);
      if (me !== this.token) return;
      await between();
      if (me !== this.token) return;
      this.a = next;
      this.look = { x: 0, y: 0, tx: 0, ty: 0 };
      await this.tween(1500, (t) => { const k = 1 - Math.pow(1 - t, 4); next.zoom = 1.5 - 0.5 * k; next.blur = 0.2 * (1 - k); }, me);
      return;
    } else {
      this.b = next;
      await this.tween(1450, (t) => {
        const k = ease(t);
        from.zoom = z0 + 1.7 * k;
        from.blur = 0.26 * k;
        next.zoom = 1.45 - 0.45 * k;
        next.blur = 0.22 * (1 - k);
        this.mixv = clamp((t - 0.3) / 0.34, 0, 1);
      }, me);
    }
    if (me !== this.token) return;
    this.a = next;
    this.b = null;
    this.mixv = 0;
    this.look.tx = this.look.ty = 0;
  }

  /** screen position (px) of a uv point of the current picture */
  project(u: number, v: number) {
    if (!this.a) return { x: -999, y: -999, s: 1 };
    const f = this.frame(this.a);
    const dx = u - f.cx;
    const dy = v - f.cy;
    return { x: (dx / f.ex + 0.5) * this.W, y: (dy / f.ey + 0.5) * this.H, s: this.W / f.ex };
  }

  // ---------------------------------------------------------------- internals
  private tween(ms: number, fn: (t: number) => void, me: number) {
    return new Promise<void>((res) => {
      const t0 = performance.now();
      const step = () => {
        if (me !== this.token) return res();
        const t = Math.min(1, (performance.now() - t0) / ms);
        fn(t);
        if (t < 1) requestAnimationFrame(step); else res();
      };
      step();
    });
  }

  private tex(file: string) {
    let p = this.cache.get(file);
    if (!p) {
      p = (async () => {
        const im = new Image();
        im.src = M(file);
        await im.decode();
        const gl = this.gl;
        const t = gl.createTexture()!;
        gl.activeTexture(gl.TEXTURE7);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, im);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
        return { t, w: im.naturalWidth, h: im.naturalHeight };
      })();
      p.catch(() => this.cache.delete(file));
      this.cache.set(file, p);
    }
    return p;
  }

  private async load(s: Shot): Promise<Loaded> {
    const [day, night, depth] = await Promise.all([this.tex(s.img), this.tex(s.night || s.img), s.depth ? this.tex(s.depth) : null]);
    return { day, night, depth };
  }

  /** where the camera sits over a picture: centre + visible extent in uv */
  private frame(v: View) {
    const { W, H, insets: i } = this;
    const { w, h } = v.L.day;
    let s: number;
    let cx: number;
    let cy: number;
    const { x: lx, y: ly } = this.look;
    if (v.shot.room) {
      const aw = W - i.r;
      const ah = H - i.b;
      s = Math.max(aw / w, ah / h) * 1.12;
      const sx = Math.max(0, 1 - aw / (w * s)) / 2;
      const sy = Math.max(0, 1 - ah / (h * s)) / 2;
      cx = 0.5 + lx * sx * 0.94 + i.r / 2 / (w * s);
      cy = 0.5 + ly * sy * 0.94 + i.b / 2 / (h * s);
    } else {
      const [x0, y0, x1, y1] = v.shot.fit;
      const aw = W - i.l - i.r;
      const ah = H - i.t - i.b;
      s = Math.max(Math.min(aw / ((x1 - x0) * w), ah / ((y1 - y0) * h)), (aw * 1.03) / w, (H - i.b) / h);
      cx = (x0 + x1) / 2 - (i.l + aw / 2 - W / 2) / (w * s) + lx * 0.008;
      cy = (y0 + y1) / 2 - (i.t + ah / 2 - H / 2) / (h * s);
      // never show past the edge of the photograph in the area free of panels
      const ex = W / (w * s);
      const ey = H / (h * s);
      cx = Math.max(ex / 2 - (i.l / W) * ex, Math.min(cx, 1 - ex * (0.5 - i.r / W)));
      cy = Math.max(ey / 2, Math.min(cy, 1 - ey * (0.5 - i.b / H)));
    }
    // zooming keeps the dive point where it is on screen
    const ex = W / (w * s);
    const ey = H / (h * s);
    const z = v.zoom;
    const k = 1 - 1 / z;
    const [ax, ay] = v.at;
    return { cx: cx + (ax - cx) * k, cy: cy + (ay - cy) * k, ex: ex / z, ey: ey / z, lx, ly };
  }

  private resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    this.W = this.canvas.clientWidth || 1;
    this.H = this.canvas.clientHeight || 1;
    this.canvas.width = Math.round(this.W * dpr);
    this.canvas.height = Math.round(this.H * dpr);
    this.gl?.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  private down = (e: PointerEvent) => {
    if (e.target !== this.surface) return;
    this.drag = { x: e.clientX, y: e.clientY, tx: this.look.tx, ty: this.look.ty };
  };
  private move = (e: PointerEvent) => {
    if (this.drag) {
      const k = this.a?.shot.room ? 1.7 : 0.6;
      this.look.tx = clamp(this.drag.tx - ((e.clientX - this.drag.x) / this.W) * k * 2, -1, 1);
      this.look.ty = clamp(this.drag.ty - ((e.clientY - this.drag.y) / this.H) * k * 2, -1, 1);
    } else if (e.pointerType === 'mouse' && !REDUCED) {
      this.look.tx = (e.clientX / this.W) * 2 - 1;
      this.look.ty = (e.clientY / this.H) * 2 - 1;
    }
  };
  private up = () => { this.drag = null; };

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden || !this.a) return;
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const k = 1 - Math.exp(-dt * 4.2);
    this.look.x += (this.look.tx - this.look.x) * k;
    this.look.y += (this.look.ty - this.look.y) * k;
    this.night += clamp(this.nightTo - this.night, -dt / 1.4, dt / 1.4);
    for (const e of ['l', 'r', 't', 'b'] as const) this.insets[e] += (this.to[e] - this.insets[e]) * (REDUCED ? 1 : k);

    const gl = this.gl;
    const A = this.a;
    const B = this.b || A;
    const sway = REDUCED ? 0 : Math.sin(now / 5200) * 0.1;
    const put = (v: View, un: 'A' | 'B', unit: number) => {
      const f = this.frame(v);
      [v.L.day, v.L.night, v.L.depth || v.L.day].forEach((t, i) => {
        gl.activeTexture(gl.TEXTURE0 + unit + i);
        gl.bindTexture(gl.TEXTURE_2D, t.t);
      });
      gl.uniform4f(this.u['v' + un], f.cx, f.cy, f.ex, f.ey);
      gl.uniform3f(this.u['l' + un], f.lx + sway, f.ly, v.L.depth ? 0.03 : 0);
      gl.uniform4f(this.u['x' + un], v.blur, v.at[0], v.at[1], v.shot.night ? 0 : v.shot.dim ?? 0);
    };
    put(A, 'A', 0);
    put(B, 'B', 3);
    gl.uniform1f(this.u.mixv, this.b ? this.mixv : 0);
    gl.uniform1f(this.u.night, this.night * this.night * (3 - 2 * this.night));
    gl.uniform1f(this.u.time, REDUCED ? 0 : now % 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.frames.forEach((f) => f());
  };
}
