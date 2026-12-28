import { M } from '../data/project';
import { Walk, type Pose, type V3 } from './Walk';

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
  /** a room rebuilt in 3D, to walk in (see Walk.ts) */
  walk?: string;
  windows?: boolean;
  /** darkening at night for pictures with no night exposure */
  dim?: number;
};
export type Insets = { l: number; r: number; t: number; b: number };
type Tex = { t: WebGLTexture; w: number; h: number };
type Loaded = { day: Tex; night: Tex; depth: Tex | null; walk: Walk | null };
type View = { met?: boolean; side?: number; shot: Shot; L: Loaded; zoom: number; at: [number, number]; blur: number; pose: Pose; vel: [number, number] };
type Target = { fb: WebGLFramebuffer; out: WebGLFramebuffer; tex: WebGLTexture; rb: WebGLRenderbuffer[] };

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
  private drag: { x: number; y: number; tx: number; ty: number; pose?: Pose; far: boolean } | null = null;
  private post!: WebGLProgram;
  private quad!: WebGLVertexArrayObject;
  private targets: Target[] = [];
  /** joystick and keys: x right, y forward, -1..1 */
  stick = { x: 0, y: 0, turn: 0 };
  private want: { yaw: number; pitch: number } | null = null;
  private auto: { to: V3; stop: number; until: number; done: () => void } | null = null;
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
    this.post = p;
    this.quad = gl.createVertexArray()!;
    gl.bindVertexArray(this.quad);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['dA', 'nA', 'zA', 'dB', 'nB', 'zB', 'vA', 'vB', 'lA', 'lB', 'xA', 'xB', 'mixv', 'night', 'time']) this.u[n] = gl.getUniformLocation(p, n);
    ['dA', 'nA', 'zA', 'dB', 'nB', 'zB'].forEach((n, i) => gl.uniform1i(this.u[n], i));
    gl.bindVertexArray(null);
    Walk.program(gl);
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
    const next: View = { shot: s, L, zoom: 1, at: [0.5, 0.5], blur: 0, vel: [0, 0], pose: { p: [0, 0, L.walk ? 0.05 : 0], yaw: 0, pitch: 0.12 } };
    this.stop();
    if (!this.a) {
      this.a = next;
      if (!REDUCED) await this.tween(1900, (t) => { next.zoom = 1.22 - 0.22 * (1 - Math.pow(1 - t, 4)); }, me);
      return;
    }
    const from = this.a;
    from.at = from.L.walk ? this.screen(from, from.L.walk.at(...dive)) : dive;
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
    if (this.a.L.walk) {
      const [x, y] = this.screen(this.a, this.a.L.walk.at(u, v));
      return { x: x * this.W, y: (1 - y) * this.H, s: 1 };
    }
    const f = this.frame(this.a);
    const dx = u - f.cx;
    const dy = v - f.cy;
    return { x: (dx / f.ex + 0.5) * this.W, y: (dy / f.ey + 0.5) * this.H, s: this.W / f.ex };
  }

  // ---------------------------------------------------------------- walking
  get walking() { return !!this.a?.L.walk && !this.b; }

  /** metres on the floor from where you stand to a point of the photograph */
  distance(u: number, v: number) {
    if (!this.a?.L.walk) return Infinity;
    const t = this.a.L.walk.at(u, v);
    const { p } = this.a.pose;
    return Math.hypot(t[0] - p[0], t[2] - p[2]);
  }
  /** walk up to a point of the photograph; resolves on arrival, or when the way is blocked */
  walkTo(u: number, v: number, stop = 1.3, ms = 2600) {
    const w = this.a?.L.walk;
    if (!w || REDUCED) return Promise.resolve();
    return this.head(w.at(u, v), stop, ms);
  }
  private head(to: V3, stop: number, ms: number) {
    this.stop();
    return new Promise<void>((done) => { this.auto = { to, stop, until: performance.now() + ms, done }; });
  }
  /** wheel: a step forward or back */
  push(y: number) { const v = this.a; if (v) { v.vel[0] += Math.sin(v.pose.yaw) * y * 0.9; v.vel[1] += Math.cos(v.pose.yaw) * y * 0.9; } }
  private stop() { const a = this.auto; this.auto = null; this.want = null; a?.done(); }

  private lens(v: View) {
    const h = v.L.walk!.head;
    const aspect = this.W / this.H;
    const ty = Math.min(0.6, (0.88 * h.w) / 2 / h.f / aspect);
    return [ty * aspect, ty] as const;
  }
  /** screen position (0..1, y up) of a point of the room */
  private screen(v: View, w: V3): [number, number] {
    const [r, d, f] = Walk.rot(v.pose);
    const k = w.map((c, i) => c - v.pose.p[i]);
    const dot = (m: number[]) => m[0] * k[0] + m[1] * k[1] + m[2] * k[2];
    const z = dot(f);
    if (z < 0.15) return [-9, -9];
    const [tx, ty] = this.lens(v);
    return [dot(r) / z / tx / 2 + 0.5, 0.5 - dot(d) / z / ty / 2];
  }

  /** one frame of walking: keys, joystick, drag and autopilot, kept inside the room */
  private step(v: View, dt: number) {
    const w = v.L.walk!;
    const [tx, ty] = this.lens(v);
    const pose = v.pose;
    if (!v.met) { v.met = true; if (!REDUCED) void this.head([0, 0.4, pose.p[2] + 1.7], 1.1, 2000); } // a first step in, so that it is clear this is a place
    this.canvas.dataset.pose = JSON.stringify([...pose.p, pose.yaw].map((n) => +n.toFixed(3)));
    let { x, y } = this.stick;
    let yaw = pose.yaw;
    let pitch = pose.pitch;
    if (x || y || this.stick.turn || this.drag?.far) { if (this.auto) this.stop(); }
    if (this.auto) {
      const { to, stop, until } = this.auto;
      const dx = to[0] - pose.p[0];
      const dz = to[2] - pose.p[2];
      const far = Math.hypot(dx, dz);
      const k = 1 - Math.exp(-dt * 2.6);
      const face = Math.atan2(dx, dz) - yaw;
      yaw += face * k;
      pitch += (clamp(Math.atan2(to[1], far) * 0.6, -0.1, 0.25) - pitch) * k;
      if (far < stop || performance.now() > until) this.stop();
      else { const go = Math.min(1, (far - stop) * 1.6 + 0.15); x = Math.sin(face) * go; y = Math.cos(face) * go; }
    }
    if (this.want) { const k = 1 - Math.exp(-dt * 16); yaw += (this.want.yaw - yaw) * k; pitch += (this.want.pitch - pitch) * k; }
    yaw += this.stick.turn * dt * 1.1;
    pitch = clamp(pitch, -0.32, 0.5);

    // turning: as far as there is a picture
    const now = w.missing(pose, tx, ty);
    const ok = (p: Pose) => w.missing(p, tx, ty) <= Math.max(now, 0);
    if (yaw !== pose.yaw && ok({ ...pose, yaw })) pose.yaw = yaw;
    else if (this.want) this.want.yaw = pose.yaw;
    if (pitch !== pose.pitch && ok({ ...pose, pitch })) pose.pitch = pitch;
    else if (this.want) this.want.pitch = pose.pitch;

    // moving: slide along whatever is in the way, turning a little if that helps
    const k = 1 - Math.exp(-dt * 7);
    const speed = 1.35;
    v.vel[0] += ((Math.cos(pose.yaw) * x + Math.sin(pose.yaw) * y) * speed - v.vel[0]) * k;
    v.vel[1] += ((-Math.sin(pose.yaw) * x + Math.cos(pose.yaw) * y) * speed - v.vel[1]) * k;
    const [vx, vz] = v.vel;
    if (Math.hypot(vx, vz) < 0.004) return;
    const turn = 0.7 * dt;
    // straight, then around it: keep to one side so as not to dither
    const side = v.side ?? 1;
    const ways = [0, 0.35, 0.7, 1.05, 1.4].flatMap((a) => (a ? [a * side, -a * side] : [0])).map((a) => ({ a, m: [vx * Math.cos(a) + vz * Math.sin(a), vz * Math.cos(a) - vx * Math.sin(a)].map((c) => c * Math.cos(a) ** 0.5) }));
    for (const { a, m: [mx, mz] } of ways) {
      if (Math.abs(mx) + Math.abs(mz) < 0.004) continue;
      const p: V3 = [pose.p[0] + mx * dt, 0, pose.p[2] + mz * dt];
      if (!w.free(p)) continue;
      for (const dy of [0, turn, -turn, 2 * turn, -2 * turn]) {
        const next = { p, yaw: pose.yaw + dy, pitch: pose.pitch };
        if (ok(next)) { v.pose = next; if (a) v.side = Math.sign(a); if (dy && this.want) this.want.yaw += dy; return; }
      }
    }
    v.vel = [0, 0];
  }

  private render3d(v: View, i: number) {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const t = (this.targets[i] ??= this.target(w, h));
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.1, 0.08, 0.07, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const n = this.night * this.night * (3 - 2 * this.night);
    v.L.walk!.draw(v.pose, ...this.lens(v), n);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.out);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return t.tex;
  }
  private target(w: number, h: number): Target {
    const gl = this.gl;
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
    const rb = [gl.RGBA8, gl.DEPTH_COMPONENT24].map((f) => {
      const b = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, b);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, f, w, h);
      return b;
    });
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb[0]);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb[1]);
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    for (const [k, x] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT], [gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT]]) gl.texParameteri(gl.TEXTURE_2D, k, x);
    const out = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, out);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { fb, out, tex, rb };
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

  private tex(file: string, alpha = false) {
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
        gl.texImage2D(gl.TEXTURE_2D, 0, alpha ? gl.RGBA : gl.RGB, alpha ? gl.RGBA : gl.RGB, gl.UNSIGNED_BYTE, im);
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
    let walk: Walk | null = null;
    if (s.walk) walk = await this.room(s, day, night).catch((e) => { console.warn(e); return null; }); // the flat photograph still works
    return { day, night, depth, walk };
  }

  private rooms = new Map<string, Promise<Walk>>();
  private room(s: Shot, day: Tex, night: Tex) {
    const n = s.walk!;
    let p = this.rooms.get(n);
    if (!p) {
      p = (async () => {
        const glass = !!s.windows;
        const [back, backDark, view, viewDark] = await Promise.all([
          this.tex(`${n}-back.webp`, glass), this.tex(`${n}-back${s.night ? '-night' : ''}.webp`, glass),
          glass ? this.tex(`${n}-view.webp`) : null, glass ? this.tex(`${n}-view${s.night ? '-night' : ''}.webp`) : null,
        ]);
        const room = await new Walk(this.gl, { day: day.t, dark: night.t, back: back.t, backDark: backDark.t, view: view?.t, viewDark: viewDark?.t }).load(n);
        if (room.head.hidden) {
          const [a, b] = await Promise.all([this.tex(`${n}-hidden.webp`), this.tex(`${n}-hidden${s.night ? '-night' : ''}.webp`)]);
          Object.assign(room.tex, { hidden: a.t, hiddenDark: b.t });
        }
        return room;
      })();
      p.catch(() => this.rooms.delete(n));
      this.rooms.set(n, p);
    }
    return p;
  }

  /** where the camera sits over a picture: centre + visible extent in uv */
  private frame(v: View) {
    const { W, H, insets: i } = this;
    const { w, h } = v.L.day;
    let s: number;
    let cx: number;
    let cy: number;
    const { x: lx, y: ly } = this.look;
    if (v.L.walk) {
      const z = v.zoom;
      const k = 1 - 1 / z;
      return { cx: 0.5 + (v.at[0] - 0.5) * k, cy: 0.5 + (v.at[1] - 0.5) * k, ex: 1 / z, ey: -1 / z, lx, ly };
    }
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
    for (const t of this.targets) { this.gl.deleteFramebuffer(t.fb); this.gl.deleteFramebuffer(t.out); this.gl.deleteTexture(t.tex); t.rb.forEach((b) => this.gl.deleteRenderbuffer(b)); }
    this.targets = [];
  }

  private down = (e: PointerEvent) => {
    if (e.target !== this.surface) return;
    this.drag = { x: e.clientX, y: e.clientY, tx: this.look.tx, ty: this.look.ty, pose: this.a?.L.walk ? { ...this.a.pose } : undefined, far: false };
  };
  private move = (e: PointerEvent) => {
    if (this.drag && Math.hypot(e.clientX - this.drag.x, e.clientY - this.drag.y) > 6) this.drag.far = true;
    if (this.drag?.pose) {
      if (!this.drag.far || !this.a?.L.walk) return;
      const [tx, ty] = this.lens(this.a);
      const base = this.want || { yaw: this.a.pose.yaw, pitch: this.a.pose.pitch };
      this.want = { yaw: base.yaw - ((e.clientX - this.drag.x) / this.W) * 2.4 * tx, pitch: clamp(base.pitch - ((e.clientY - this.drag.y) / this.H) * 2 * ty, -0.32, 0.5) };
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
    } else if (this.drag) {
      const k = this.a?.shot.room ? 1.7 : 0.6;
      this.look.tx = clamp(this.drag.tx - ((e.clientX - this.drag.x) / this.W) * k * 2, -1, 1);
      this.look.ty = clamp(this.drag.ty - ((e.clientY - this.drag.y) / this.H) * k * 2, -1, 1);
    } else if (e.pointerType === 'mouse' && !REDUCED) {
      this.look.tx = (e.clientX / this.W) * 2 - 1;
      this.look.ty = (e.clientY / this.H) * 2 - 1;
    }
  };
  private up = (e: PointerEvent) => {
    const d = this.drag;
    this.drag = null;
    const v = this.a;
    if (!d?.pose || d.far || !v?.L.walk || this.b || e.type !== 'pointerup') return;
    // a tap: walk there
    const [tx, ty] = this.lens(v);
    const [r, dn, f] = Walk.rot(v.pose);
    const a = ((e.clientX / this.W) * 2 - 1) * tx;
    const b = ((e.clientY / this.H) * 2 - 1) * ty;
    const hit = v.L.walk.cast(v.pose.p, [0, 1, 2].map((i) => f[i] + r[i] * a + dn[i] * b) as V3);
    if (hit) void this.head(hit, hit[1] > 1.2 ? 0.25 : 1, 5000);
  };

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
    if (A.L.walk && !this.b && A.zoom < 1.2) this.step(A, dt);
    const roomA = A.L.walk ? this.render3d(A, 0) : null;
    const roomB = B === A ? roomA : B.L.walk ? this.render3d(B, 1) : null;
    gl.useProgram(this.post);
    gl.bindVertexArray(this.quad);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const sway = REDUCED ? 0 : Math.sin(now / 5200) * 0.1;
    const put = (v: View, un: 'A' | 'B', unit: number) => {
      const f = this.frame(v);
      const flat = un === 'A' ? roomA : roomB;
      (flat ? [{ t: flat }, { t: flat }, { t: flat }] : [v.L.day, v.L.night, v.L.depth || v.L.day]).forEach((t, i) => {
        gl.activeTexture(gl.TEXTURE0 + unit + i);
        gl.bindTexture(gl.TEXTURE_2D, t.t);
      });
      gl.uniform4f(this.u['v' + un], f.cx, f.cy, f.ex, f.ey);
      gl.uniform3f(this.u['l' + un], f.lx + sway, f.ly, v.L.depth && !flat ? 0.03 : 0);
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
