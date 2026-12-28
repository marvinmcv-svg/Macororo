import { M } from '../data/project';

/**
 * A room you can walk in, rebuilt from one photograph (tools/build_walk.py):
 *   view   what is outside the windows, far away
 *   back   the empty room, a little wider than the photograph
 *   front  the furniture, in pieces: each surface goes on a little past its outline and is cut there by a label map
 * Units are metres. The photograph was taken at the origin, 1.5 m above the floor, looking along +z; y points down.
 */
type Head = { w: number; h: number; f: number; cx: number; cy: number; eye: number; top: number; F: number; parts: [number, number, number, number][]; B: [number, number, number, number, number]; glass: boolean; hidden: boolean };
export type V3 = [number, number, number];
export type Pose = { p: V3; yaw: number; pitch: number };

const VS = `#version 300 es
precision highp float; precision highp int;
in float q; in vec3 at; uniform ivec2 grid; uniform vec4 map; uniform vec4 lens; uniform vec4 tex; uniform vec2 dim; uniform float scale; uniform float zfix;
uniform mat3 R; uniform vec3 P; uniform vec2 proj; out vec2 uv; flat out float id;
void main(){
  id = at.z;
  vec2 px = id > 0. ? at.xy : min(vec2(gl_VertexID % grid.x, gl_VertexID / grid.x)*map.z + map.xy, dim - 1.);
  float z = 1./max(q*scale, .004);
  vec3 w = vec3((px - lens.xy)/lens.z*z, z);
  vec3 c = R*(w - P);
  uv = (px - tex.xy + .5)/tex.zw;
  gl_Position = vec4(c.x*proj.x, -c.y*proj.y, (c.z*1.0004 - .1)*(1.-zfix), c.z);
}`;
const FS = `#version 300 es
precision highp float; in vec2 uv; flat in float id; out vec4 o; uniform sampler2D day, dark, label, hday, hdark; uniform float night;
// x: this piece is what the photograph shows here, y: it goes on here behind something nearer
vec2 mine(ivec2 p){ ivec2 n = textureSize(label,0); vec2 l = texelFetch(label, clamp(p, ivec2(0), n-1), 0).rg*255.; vec2 r = vec2(lessThan(abs(l - id), vec2(.5))); return vec2(r.x, max(r.x, r.y)); }
void main(){
  if(id > 0.){ // smooth outline between label pixels; alpha becomes MSAA coverage
    vec2 p = uv*vec2(textureSize(label,0)) - .5, f = fract(p); ivec2 i = ivec2(floor(p));
    vec2 t = vec2(0.); float k = 0.;
    for(int y=-1; y<=2; y++) for(int x=-1; x<=2; x++){ vec2 d = vec2(x,y) - f; float g = exp(-dot(d,d)*.9); t += g*mine(i + ivec2(x,y)); k += g; }
    t /= k; float s = t.y; float a = clamp((s - .5)/max(fwidth(s), .02) + .5, 0., 1.);
    if(a < .1) discard;
    vec3 c = mix(texture(day,uv).rgb, texture(dark,uv).rgb, night);
    if(t.y - t.x > .02) c = mix(mix(texture(hday,uv).rgb, texture(hdark,uv).rgb, night), c, smoothstep(.55, .95, t.x));
    o = vec4(c, a); return;
  }
  o = mix(texture(day,uv), texture(dark,uv), night); if(o.a<.02) discard; o.rgb *= o.a; }`;

const inflate = async (r: Response) => new Uint8Array(await new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

export type WalkTex = { t: WebGLTexture };

export class Walk {
  head!: Head;
  private bq!: Uint16Array;
  private fq!: Uint16Array;
  private label!: WebGLTexture;
  private vaoB!: WebGLVertexArrayObject;
  private vaoF!: WebGLVertexArrayObject;
  private vaoV!: WebGLVertexArrayObject;
  private nB = 0;
  private nF = 0;
  static prog: WebGLProgram | null = null;
  static u: Record<string, WebGLUniformLocation | null> = {};

  constructor(private gl: WebGL2RenderingContext, readonly tex: { day: WebGLTexture; dark: WebGLTexture; back: WebGLTexture; backDark: WebGLTexture; view?: WebGLTexture; viewDark?: WebGLTexture; hidden?: WebGLTexture; hiddenDark?: WebGLTexture }) {}

  static program(gl: WebGL2RenderingContext) {
    const p = gl.createProgram()!;
    for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]] as const) {
      const x = gl.createShader(t)!;
      gl.shaderSource(x, s);
      gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) || 'shader');
      gl.attachShader(p, x);
    }
    gl.bindAttribLocation(p, 0, 'q');
    gl.bindAttribLocation(p, 1, 'at');
    gl.linkProgram(p);
    for (const n of ['grid', 'map', 'lens', 'tex', 'dim', 'scale', 'zfix', 'R', 'P', 'proj', 'day', 'dark', 'night', 'label', 'hday', 'hdark']) Walk.u[n] = gl.getUniformLocation(p, n);
    Walk.prog = p;
  }

  async load(name: string) {
    const r = await fetch(M(`${name}.walk`));
    if (!r.ok) throw new Error(`${name}.walk ${r.status}`);
    const raw = await inflate(r);
    const n = new DataView(raw.buffer).getUint32(0, true);
    const h: Head = (this.head = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + n))));
    const grid = (at: number, w: number, rows: number) => {
      const d = new Int16Array(raw.buffer, at, w * rows);
      const q = new Uint16Array(w * rows);
      for (let y = 0, i = 0; y < rows; y++) for (let x = 0, v = 0; x < w; x++, i++) q[i] = v += d[i];
      return q;
    };
    const [bw, bh] = h.B;
    this.bq = grid(4 + n, bw, bh);
    let at = 4 + n + bw * bh * 2;
    const tiles = h.parts.map(([, , w, r]) => { const t = grid(at, w, r); at += w * r * 2; return t; });
    const size = h.w * h.h;
    const lab = new Uint8Array(size * 2);
    for (let c = 0; c < 2; c++) for (let y = 0, i = 0; y < h.h; y++) for (let x = 0, v = 0; x < h.w; x++, i++) lab[i * 2 + c] = v = (v + raw[at + c * size + i]) & 255;
    // the room is one continuous sheet
    const ib = new Uint32Array((bw - 1) * (bh - 1) * 6);
    for (let y = 0; y < bh - 1; y++) for (let x = 0; x < bw - 1; x++) { const a = y * bw + x; ib.set([a, a + 1, a + bw, a + 1, a + bw + 1, a + bw], this.nB); this.nB += 6; }
    this.vaoB = this.vao(this.bq, ib);
    const F = h.F;
    const total = h.parts.reduce((a, [, , w, r]) => a + w * r, 0);
    const q = new Uint16Array(total);
    const pos = new Uint16Array(total * 3);
    const jf = new Uint32Array(total * 6);
    const [fw, fh] = [Math.ceil(h.w / F), Math.ceil(h.h / F)];
    this.fq = new Uint16Array(fw * fh);
    let k = 0;
    let base = 0;
    h.parts.forEach(([x0, y0, w, rows], id) => {
      const t = tiles[id];
      q.set(t, base);
      for (let y = 0; y < rows; y++) for (let x = 0; x < w; x++) {
        const a = y * w + x;
        const [u, v] = [x0 + x * F, y0 + y * F];
        pos.set([u, v, id + 1], (base + a) * 3);
        if (u < h.w && v < h.h && lab[(v * h.w + u) * 2] === id + 1) this.fq[(v / F) * fw + u / F] = t[a];
        if (x < w - 1 && y < rows - 1 && t[a] && t[a + 1] && t[a + w] && t[a + w + 1]) for (const o of [a, a + 1, a + w, a + 1, a + w + 1, a + w]) jf[k++] = base + o;
      }
      base += w * rows;
    });
    this.nF = k;
    this.vaoF = this.vao(q, jf.subarray(0, k), pos);
    const gl = this.gl;
    this.label = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.label);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, h.w, h.h, 0, gl.RG, gl.UNSIGNED_BYTE, lab);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const e of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, e, gl.NEAREST);
    for (const e of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, e, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    const far = Math.round((1 / 70 / h.top) * 8190);
    this.vaoV = this.vao(new Uint16Array(4).fill(far), new Uint32Array([0, 1, 2, 1, 3, 2]));
    return this;
  }

  private vao(q: Uint16Array, idx: Uint32Array, pos?: Uint16Array) {
    const gl = this.gl;
    const v = gl.createVertexArray()!;
    gl.bindVertexArray(v);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, q, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 1, gl.UNSIGNED_SHORT, false, 0, 0);
    if (pos) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.UNSIGNED_SHORT, false, 0, 0);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return v;
  }

  static rot({ yaw, pitch }: Pose) {
    const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
    // rows: right, down, forward
    return [[cy, 0, -sy], [-sy * sp, cp, -cy * sp], [sy * cp, sp, cy * cp]];
  }

  draw(pose: Pose, tx: number, ty: number, night: number) {
    const gl = this.gl;
    const u = Walk.u;
    const h = this.head;
    const [r, d, f] = Walk.rot(pose);
    gl.useProgram(Walk.prog);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniformMatrix3fv(u.R, false, [r[0], d[0], f[0], r[1], d[1], f[1], r[2], d[2], f[2]]);
    gl.uniform3fv(u.P, pose.p);
    gl.uniform2f(u.proj, 1 / tx, 1 / ty);
    gl.uniform4f(u.lens, h.cx, h.cy, h.f, 0);
    gl.uniform1f(u.scale, h.top / 8190);
    gl.uniform1f(u.night, night);
    gl.uniform1i(u.day, 0);
    gl.uniform1i(u.dark, 1);
    gl.uniform1i(u.label, 2);
    gl.uniform1i(u.hday, 3);
    gl.uniform1i(u.hdark, 4);
    gl.vertexAttrib3f(1, 0, 0, 0);
    const layer = (v: WebGLVertexArrayObject, n: number, grid: number[], map: number[], tex: number[], dim: number[], a: WebGLTexture, b: WebGLTexture, zfix: number) => {
      gl.uniform2i(u.grid, grid[0], grid[1]);
      gl.uniform4f(u.map, map[0], map[1], map[2], 0);
      gl.uniform4f(u.tex, tex[0], tex[1], tex[2], tex[3]);
      gl.uniform2f(u.dim, dim[0], dim[1]);
      gl.uniform1f(u.zfix, zfix);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, a);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, b);
      gl.bindVertexArray(v);
      gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_INT, 0);
    };
    const [bw, bh, bs, px, py] = h.B;
    if (this.tex.view) {
      // twice the photograph wide, so that the edges mirror instead of ending
      const s = h.w * 2;
      layer(this.vaoV, 6, [2, 2], [-h.w / 2, -h.w / 2, s], [0, 0, h.w, h.h], [1e5, 1e5], this.tex.view, this.tex.viewDark!, 0);
    }
    layer(this.vaoB, this.nB, [bw, bh], [-px, -py, bs], [-px, -py, h.w + 2 * px, h.h + 2 * py], [1e5, 1e5], this.tex.back, this.tex.backDark, 0);
    gl.disable(gl.BLEND);
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.label);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.hidden ?? this.tex.day);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.hiddenDark ?? this.tex.dark);
    layer(this.vaoF, this.nF, [1, 1], [0, 0, 1], [0, 0, h.w, h.h], [h.w, h.h], this.tex.day, this.tex.dark, 0.0012);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
  }

  /** metres from the photograph's point of view to the surface seen at a pixel */
  private depth(u: number, v: number, furniture: boolean) {
    const h = this.head;
    const [bw, bh, bs, px, py] = h.B;
    const fs = h.F;
    const fw = Math.ceil(h.w / fs);
    const fh = Math.ceil(h.h / fs);
    let q = 0;
    if (furniture && u >= 0 && v >= 0) { const x = (u / fs) | 0; const y = (v / fs) | 0; if (x < fw && y < fh) q = this.fq[y * fw + x]; }
    if (!q) { const x = Math.round((u + px) / bs); const y = Math.round((v + py) / bs); if (x < 0 || y < 0 || x >= bw || y >= bh) return -1; q = this.bq[y * bw + x]; }
    return 8190 / (q * h.top);
  }
  at(u: number, v: number): V3 {
    const h = this.head;
    const z = this.depth(u * h.w, v * h.h, true);
    return [((u * h.w - h.cx) / h.f) * z, ((v * h.h - h.cy) / h.f) * z, z];
  }
  /** follow a ray to the first surface; null when it leaves what the photograph covers */
  cast(p: V3, d: V3, furniture = true): V3 | null {
    const h = this.head;
    for (let t = 0.25; t < 16; t *= 1.045) {
      const z = p[2] + d[2] * t;
      if (z < 0.1) return null;
      const x = p[0] + d[0] * t;
      const y = p[1] + d[1] * t;
      const s = this.depth((x / z) * h.f + h.cx, (y / z) * h.f + h.cy, furniture);
      if (s < 0) return null;
      if (z >= s && (z < s * 1.12 + 0.1 || !furniture)) return [x, y, z];
    }
    return [p[0] + d[0] * 16, p[1] + d[1] * 16, p[2] + d[2] * 16];
  }
  /** how much of the edge of the picture would fall outside the rebuilt room (0 = none) */
  missing(pose: Pose, tx: number, ty: number) {
    const [r, d, f] = Walk.rot(pose);
    let n = 0;
    for (const [a, b] of [[-1, -0.8], [-1, 0], [-1, 0.75], [1, -0.8], [1, 0], [1, 0.75], [0, 0.95], [0, -0.95]]) {
      const k: V3 = [0, 1, 2].map((i) => f[i] + r[i] * a * tx + d[i] * b * ty) as V3;
      if (!this.cast(pose.p, k, false)) n++;
    }
    return n;
  }
  /** is there room to stand here? */
  free(p: V3) {
    if (p[2] < 0) return false;
    const h = this.head;
    for (const [dx, dz] of [[0, 0.45], [0.3, 0.2], [-0.3, 0.2]]) for (const y of [0, 0.5]) {
      const x = p[0] + dx;
      const z = p[2] + dz;
      const s = this.depth((x / z) * h.f + h.cx, (y / z) * h.f + h.cy, true);
      if (s > 0 && z > s && z < s + 0.9) return false;
      const w = this.depth((x / z) * h.f + h.cx, (y / z) * h.f + h.cy, false);
      if (w > 0 && z > w) return false;
    }
    return true;
  }
}
