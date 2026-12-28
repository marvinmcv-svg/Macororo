import { useCallback, useEffect, useRef, useState } from 'react';
import { M, waLink } from './data/project';
import { floorCenter } from './data/facade';
import { FEATURED, go, homePath, towerPath, useRoute, type Route, type Scene } from './route';
import { AMENITY_SHOT, ARRIVAL, CITY, PODIUM, TOWER, VISIT, roomsFor } from './shots';
import { AMENITIES } from './data/project';
import { REDUCED, Stage, type Insets, type Shot } from './stage/Stage';
import { Arrival, City, Home, Podium, Tower, Visit } from './ui/Scenes';

const STEPS: { id: Scene; label: string }[] = [
  { id: 'llegada', label: 'Inicio' },
  { id: 'torre', label: 'Torre' },
  { id: 'hogar', label: 'Hogar' },
  { id: 'podio', label: 'Podio' },
  { id: 'ciudad', label: 'Ciudad' },
  { id: 'visita', label: 'Visita' },
];

const shotFor = (r: Route): Shot => {
  switch (r.scene) {
    case 'torre': return TOWER;
    case 'hogar': { const rooms = roomsFor((r.unit || FEATURED).dorms); return (rooms.find((x) => x.id === r.room) || rooms[0]).shot; }
    case 'podio': return r.amenity ? AMENITY_SHOT[r.amenity] : PODIUM;
    case 'ciudad': return CITY;
    case 'visita': return VISIT;
    default: return ARRIVAL;
  }
};
const pathFor = (s: Scene, r: Route) => (s === 'llegada' ? '/' : s === 'torre' ? towerPath(r) : s === 'hogar' ? homePath(r.unit || FEATURED) : `/${s}`);

/** the point of the current picture the camera flies through on its way to the next */
const diveFor = (from: Route, to: Route): [number, number] => {
  if (from.scene === 'llegada') return [0.49, 0.62];
  if (from.scene === 'torre' && to.scene === 'hogar') return floorCenter(to.tower, to.floor);
  if (from.scene === 'hogar' && to.scene === 'hogar') {
    const rooms = roomsFor((from.unit || FEATURED).dorms);
    return (rooms.find((x) => x.id === from.room) || rooms[0]).doors.find((d) => d.to === to.room)?.at || [0.5, 0.45];
  }
  if (from.scene === 'podio' && to.amenity && !from.amenity) { const [x, y] = AMENITIES.find((a) => a.id === to.amenity)!.spot; return [x / 100, y / 100]; }
  if (from.scene === 'ciudad') return [0.57, 0.48];
  return [0.5, 0.5];
};

export default function App() {
  const r = useRoute();
  const [night, setNight] = useState(false);
  const [stage, setStage] = useState<Stage | null>(null);
  const [ready, setReady] = useState(false);
  const [moving, setMoving] = useState(true);
  const [flying, setFlying] = useState<{ floor: number; tower: string } | null>(null);
  const [entering, setEntering] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const film = useRef<HTMLVideoElement>(null);
  const ui = useRef<HTMLElement>(null);
  const prev = useRef<Route>(r);
  const run = useRef(0);
  const shot = shotFor(r);

  useEffect(() => {
    const s = new Stage(canvas.current!, surface.current!);
    setStage(s);
    if (import.meta.env.DEV) (window as unknown as { stage: Stage }).stage = s;
    const off = s.onFrame(() => { off(); setReady(true); });
    if (!s.ok) setReady(true);
    return () => s.dispose();
  }, []);

  useEffect(() => { stage?.setNight(night); document.documentElement.dataset.light = night ? 'night' : 'day'; }, [stage, night]);

  // keep the subject of the picture clear of the panel
  useEffect(() => {
    if (!stage) return;
    const fit = () => {
      const p = ui.current?.querySelector('.panel')?.getBoundingClientRect();
      const W = window.innerWidth;
      const H = window.innerHeight;
      const phone = W <= 820;
      const i: Insets = shot.room ? { l: 0, r: 0, t: 0, b: 0 } : { l: 0, r: 0, t: 76, b: 92 };
      const c = phone && ui.current?.querySelector('.card')?.getBoundingClientRect();
      if (c) i.b = (H - c.top) * 0.8;
      if (p) { if (p.width > W * 0.7) i.b = H - p.top; else i.r = W - p.left; }
      stage.setInsets(i);
    };
    fit();
    const ro = new ResizeObserver(fit);
    const p = ui.current?.querySelector('.panel, .card');
    if (p) ro.observe(p);
    window.addEventListener('resize', fit);
    return () => { ro.disconnect(); window.removeEventListener('resize', fit); };
  }, [stage, r.scene, r.amenity, shot.room]);

  const flight = useCallback(async (to: Route) => {
    const v = film.current;
    if (!v) return;
    setFlying({ floor: to.floor, tower: to.tower });
    v.currentTime = 0;
    const started = await v.play().then(() => true, () => false);
    if (started) await new Promise<void>((res) => { v.addEventListener('ended', () => res(), { once: true }); setTimeout(res, 3200); });
    v.pause();
    setFlying(null);
    setEntering(false);
  }, []);

  useEffect(() => {
    if (!stage) return;
    const from = prev.current;
    prev.current = r;
    const me = ++run.current;
    setMoving(true);
    setFlying(null);
    film.current?.pause();
    const enter = from.scene === 'torre' && r.scene === 'hogar' && !REDUCED;
    setEntering(enter);
    const dive = r === from ? undefined : diveFor(from, r);
    stage.go(shot, dive, enter ? () => flight(r) : undefined).catch(() => {}).then(() => {
      if (me !== run.current) return;
      setMoving(false);
      setEntering(false);
      const k = STEPS.findIndex((s) => s.id === r.scene);
      const next = STEPS[k + 1];
      if (next) stage.preload(shotFor({ ...r, scene: next.id, amenity: null, room: 'living' }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, shot.id]);

  // wheel, keys and vertical swipes walk through the visit
  useEffect(() => {
    let lock = 0;
    const step = (d: number) => {
      const now = performance.now();
      if (now < lock) return;
      const k = STEPS.findIndex((s) => s.id === r.scene) + d;
      if (k < 0 || k >= STEPS.length) return;
      lock = now + 1700;
      go(pathFor(STEPS[k].id, r));
    };
    const busy = (t: EventTarget | null) => t instanceof Element && !!t.closest('.panel, dialog, input');
    const wheel = (e: WheelEvent) => {
      if (stage?.walking && !busy(e.target)) { stage.push(-Math.sign(e.deltaY)); return; }
      if (Math.abs(e.deltaY) > 24 && !e.ctrlKey && !busy(e.target)) step(Math.sign(e.deltaY)); };
    const key = (e: KeyboardEvent) => {
      if (busy(e.target) && !(e.target as Element).closest('.panel button')) return;
      if (document.querySelector('dialog[open]') || stage?.walking) return; // there the keys walk
      if (e.key === 'ArrowDown' || e.key === 'PageDown') step(1);
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') step(-1);
      else if (e.key === 'ArrowRight') stage?.nudge(0.3);
      else if (e.key === 'ArrowLeft') stage?.nudge(-0.3);
    };
    let y0 = 0; let x0 = 0;
    const ts = (e: TouchEvent) => { y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; };
    const te = (e: TouchEvent) => {
      if (shot.room && r.scene !== 'llegada') return; // dragging looks around the room
      const dy = y0 - e.changedTouches[0].clientY;
      if (Math.abs(dy) > 70 && Math.abs(dy) > 1.6 * Math.abs(x0 - e.changedTouches[0].clientX) && !busy(e.target)) step(Math.sign(dy));
    };
    window.addEventListener('wheel', wheel, { passive: true });
    window.addEventListener('keydown', key);
    window.addEventListener('touchstart', ts, { passive: true });
    window.addEventListener('touchend', te);
    return () => { window.removeEventListener('wheel', wheel); window.removeEventListener('keydown', key); window.removeEventListener('touchstart', ts); window.removeEventListener('touchend', te); };
  }, [r, stage, shot.room]);

  const p = { r, stage };
  const settled = !moving;
  const still = stage && !stage.ok ? M(night && shot.night ? shot.night : shot.img) : undefined;
  return (
    <div className={`app s-${r.scene} ${ready ? 'ready' : ''} ${flying ? 'flying' : ''} ${entering ? 'entering' : ''} ${shot.room ? 'in-room' : ''}`}>
      <canvas ref={canvas} aria-hidden="true" />
      {still && <img className="still" src={still} alt="" />}
      <div ref={surface} className="surface" />
      <video ref={film} className="film" src={M('flight.mp4')} muted playsInline preload="auto" aria-hidden="true" />
      <div className="veil" />
      {flying && <p className="fly"><b>{flying.floor}</b>Torre {flying.tower}</p>}

      <header className="top">
        <a className="mark" href="#/">Macororó <b>16 | 17</b></a>
        <div>
          <button className="light" aria-pressed={night} onClick={() => setNight((n) => !n)}><i /><span>{night ? 'Noche' : 'Día'}</span></button>
          <a className="btn small" target="_blank" rel="noopener" href={waLink(r.scene === 'hogar' && r.unit ? `Hola, quiero información del departamento ${r.unit.id} de Macororó 16|17.` : 'Hola, quiero información sobre Macororó 16|17.')}>WhatsApp</a>
        </div>
      </header>

      <main ref={ui} key={`${r.scene}${r.amenity ? 'x' : ''}`}>
        {r.scene === 'llegada' && <Arrival />}
        {r.scene === 'torre' && <Tower {...p} />}
        {r.scene === 'hogar' && <Home {...p} settled={settled} />}
        {r.scene === 'podio' && <Podium {...p} settled={settled} />}
        {r.scene === 'ciudad' && <City {...p} settled={settled} />}
        {r.scene === 'visita' && <Visit {...p} />}
      </main>

      <nav className="steps" aria-label="Recorrido">
        {STEPS.map((s) => <a key={s.id} href={`#${pathFor(s.id, r)}`} aria-current={s.id === r.scene ? 'step' : undefined}>{s.label}</a>)}
      </nav>
    </div>
  );
}
