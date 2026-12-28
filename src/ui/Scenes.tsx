import { useEffect, useMemo, useState } from 'react';
import { AMENITIES, CONTACT, M, NEARBY, PROJECT, TRACK_RECORD, waLink } from '../data/project';
import { FIRST_RES_FLOOR, INVENTORY, STATUS_META, TOP_FLOOR, TYPOLOGIES, fmtUSD, type TowerId, type Typology } from '../data/units';
import { floorBand } from '../data/facade';
import { FEATURED, go, homePath, towerPath, type Route } from '../route';
import { AMENITY_SHOT, roomsFor, type RoomId } from '../shots';
import type { Stage } from '../stage/Stage';
import { Dialog, Dot, Pin, Walker } from './bits';
import { Plan } from './Plan';

type P = { r: Route; stage: Stage | null };
const DORMS: Typology[] = [1, 2, 3, 4];
const TOWERS: TowerId[] = ['16', '17'];
const Help = ({ walk }: { walk: boolean }) => (walk ? <><span className="keys">Caminá con W A S D o tocá adónde ir. Arrastrá para girar.</span><span className="thumb">Caminá con la palanca. Arrastrá para girar.</span></> : <span>Arrastrá para mirar alrededor.</span>);

export function Arrival() {
  return (
    <section className="hero">
      <h1>Macororó<br />16 | 17</h1>
      <p>Dos torres de {PROJECT.floors} pisos unidas por un puente, sobre la Av. Beni de Santa Cruz.</p>
      <button className="btn" onClick={() => go('/torre/16/24?d=3')}>Elegir mi piso</button>
    </section>
  );
}

export function Tower({ r, stage }: P) {
  const [hover, setHover] = useState<{ t: TowerId; f: number } | null>(null);
  const set = (p: Partial<Route>) => go(towerPath({ ...r, ...p }), true);
  const free = useMemo(() => {
    const m = new Map<string, number>();
    for (const u of INVENTORY) if (u.dorms === r.dorms && u.status === 'disponible') m.set(`${u.tower}-${u.floor}`, (m.get(`${u.tower}-${u.floor}`) || 0) + 1);
    return m;
  }, [r.dorms]);
  const floors = useMemo(() => [...free.keys()].filter((k) => k.startsWith(r.tower)).map((k) => Number(k.split('-')[1])).sort((a, b) => a - b), [free, r.tower]);
  const units = INVENTORY.filter((u) => u.tower === r.tower && u.floor === r.floor && u.dorms === r.dorms);
  const open = units.filter((u) => u.status === 'disponible');
  const near = floors.length ? floors.reduce((a, b) => (Math.abs(b - r.floor) < Math.abs(a - r.floor) ? b : a)) : null;
  const t = TYPOLOGIES[r.dorms];
  const tag = hover || { t: r.tower, f: r.floor };
  const tb = floorBand(tag.t, tag.f);

  return (
    <>
      <Facade stage={stage} free={free} r={r} hover={hover} onHover={setHover} onPick={(tower, floor) => set({ tower, floor })} />
      {tb.visible && (
        <Pin stage={stage} at={[tag.t === '16' ? tb.x0 : tb.x1, (tb.y0 + tb.y1) / 2]} className={`tag ${tag.t === '16' ? 'left' : ''}`}>
          <b>Piso {tag.f}</b>
        </Pin>
      )}
      <aside className="panel">
        <h2>Elegí tu piso</h2>
        <div className="seg" role="group" aria-label="Dormitorios">
          {DORMS.map((d) => <button key={d} aria-pressed={d === r.dorms} onClick={() => set({ dorms: d })}>{d} dorm.</button>)}
        </div>
        <div className="seg" role="group" aria-label="Torre">
          {TOWERS.map((x) => <button key={x} aria-pressed={x === r.tower} onClick={() => set({ tower: x })}>Torre {x}</button>)}
        </div>
        <div className="floor">
          <button className="round" aria-label="Bajar un piso" disabled={r.floor <= FIRST_RES_FLOOR} onClick={() => set({ floor: r.floor - 1 })}>−</button>
          <div><strong>{r.floor}</strong><span>piso</span></div>
          <button className="round" aria-label="Subir un piso" disabled={r.floor >= TOP_FLOOR} onClick={() => set({ floor: r.floor + 1 })}>+</button>
        </div>
        <input type="range" aria-label="Piso" min={FIRST_RES_FLOOR} max={TOP_FLOOR} value={r.floor} onChange={(e) => set({ floor: Number(e.target.value) })} />
        <div className="units" aria-live="polite">
          {open.map((u) => (
            <button key={u.id} className="unit" onClick={() => go(homePath(u))}>
              <span><b>{u.id}</b><small>{u.area} m² + {t.balcony} m² de balcón</small></span>
              <span className="price">{fmtUSD(u.price)}<small>Entrar</small></span>
            </button>
          ))}
          {!open.length && (
            <div className="none">
              <p>{units.length ? `Sin ${t.label} disponible en este piso.` : `Este piso no tiene departamentos de ${t.label}.`}</p>
              {near !== null && <button className="link" onClick={() => set({ floor: near })}>Ir al piso {near}, que sí tiene</button>}
            </div>
          )}
        </div>
        <p className="fine"><i className="key" /> Pisos con {t.label} disponible. Precios y disponibilidad referenciales, a confirmar con un asesor.</p>
      </aside>
    </>
  );
}

function Facade({ stage, free, r, hover, onHover, onPick }: {
  stage: Stage | null; free: Map<string, number>; r: Route; hover: { t: TowerId; f: number } | null;
  onHover: (h: { t: TowerId; f: number } | null) => void; onPick: (t: TowerId, f: number) => void;
}) {
  const [g, setG] = useState<SVGGElement | null>(null);
  useEffect(() => {
    if (!stage?.ok || !g) return;
    return stage.onFrame(() => {
      const a = stage.project(0, 0);
      const b = stage.project(1, 1);
      g.setAttribute('transform', `translate(${a.x} ${a.y}) scale(${b.x - a.x} ${b.y - a.y})`);
    });
  }, [stage, g]);
  if (!stage?.ok) return null;
  const bands = TOWERS.flatMap((t) => Array.from({ length: TOP_FLOOR - FIRST_RES_FLOOR + 1 }, (_, i) => ({ t, f: FIRST_RES_FLOOR + i, ...floorBand(t, FIRST_RES_FLOOR + i) }))).filter((b) => b.visible);
  return (
    <svg className="facade" aria-hidden="true">
      <g ref={setG} onPointerLeave={() => onHover(null)}>
        {bands.map((b) => {
          const on = b.t === r.tower && b.f === r.floor;
          const hot = hover?.t === b.t && hover.f === b.f;
          const free1 = free.has(`${b.t}-${b.f}`);
          return (
            <g key={b.t + b.f}>
            {free1 && !on && <rect className="mark-free" x={b.t === '16' ? b.x0 - 0.0075 : b.x1 + 0.0025} y={b.y0 + 0.003} width={0.005} height={b.y1 - b.y0 - 0.005} />}
            <rect x={b.x0 - 0.004} y={b.y0} width={b.x1 - b.x0 + 0.008} height={b.y1 - b.y0}
              className={`${free1 ? 'free' : ''} ${on ? 'on' : ''} ${hot ? 'hot' : ''}`}
              onPointerEnter={(e) => e.pointerType === 'mouse' && onHover({ t: b.t, f: b.f })} onClick={() => onPick(b.t, b.f)} />
            </g>
          );
        })}
      </g>
    </svg>
  );
}

export function Home({ r, stage, settled }: P & { settled: boolean }) {
  const [dlg, setDlg] = useState<'plano' | 'video' | null>(null);
  const u = r.unit || FEATURED;
  const rooms = roomsFor(u.dorms);
  const room = rooms.find((x) => x.id === r.room) || rooms[0];
  const t = TYPOLOGIES[u.dorms];
  const ok = u.status === 'disponible';
  // walk up to it, then go through
  const through = async (d: { to: RoomId; at: [number, number] }) => { const from = window.location.hash; await stage?.walkTo(...d.at); if (window.location.hash === from) go(homePath(u, d.to)); };
  const doors = room.doors.map((d) => ({ ...d, label: rooms.find((x) => x.id === d.to)!.name, go: () => void through(d) }));
  return (
    <>
      {settled && doors.map((d) => <Dot key={room.id + d.to} stage={stage} at={d.at} label={d.label} onClick={d.go} />)}
      {settled && stage?.walking && <Walker key={room.id} stage={stage} doors={doors} />}
      <aside className="card">
        <div className="card-top">
          <div><h2>{t.label}</h2><p>Depto. {u.id}, piso {u.floor}<br />{u.area} m² + {t.balcony} m² de balcón</p></div>
          <div className="price">{ok ? fmtUSD(u.price) : STATUS_META[u.status].label}{ok && <small>referencial</small>}</div>
        </div>
        <div className="row">
          <a className="btn" target="_blank" rel="noopener" href={waLink(`Hola, vi el departamento ${u.id} (${t.label}, piso ${u.floor}, Torre ${u.tower}) de Macororó 16|17 en la web. ¿Me confirman precio y disponibilidad?`)}>Consultar</a>
          <button className="btn ghost" onClick={() => setDlg('plano')}>Plano</button>
          <button className="btn ghost" onClick={() => setDlg('video')}>Video real</button>
        </div>
      </aside>
      <nav className="rooms" aria-label="Ambientes">
        {rooms.map((x) => <button key={x.id} aria-pressed={x.id === room.id} onClick={() => go(homePath(u, x.id), true)}>{x.name}</button>)}
      </nav>
      <p className="hint">{room.id === 'balcon' ? 'Vista real desde un balcón del edificio, con luz simulada.' : 'Imagen de ambientación referencial.'} <Help walk={!!room.shot.walk} /></p>
      {dlg === 'plano' && <Dialog title={`Plano, ${t.label}`} wide onClose={() => setDlg(null)}><Plan dorms={u.dorms} /></Dialog>}
      {dlg === 'video' && (
        <Dialog title="Recorrido filmado en el edificio" onClose={() => setDlg(null)}>
          <video className="walk" src={M('walkthrough.mp4')} poster={M('walkthrough.webp')} autoPlay muted loop playsInline controls />
        </Dialog>
      )}
    </>
  );
}

export function Podium({ r, stage, settled }: P & { settled: boolean }) {
  const a = AMENITIES.find((x) => x.id === r.amenity);
  if (!a)
    return (
      <>
        {settled && AMENITIES.map((x) => <Dot key={x.id} stage={stage} at={[x.spot[0] / 100, x.spot[1] / 100]} label={x.short} onClick={() => go(`/podio/${x.id}`)} />)}
        <aside className="panel podio">
          <h2>El podio, desde arriba</h2>
          <p className="long">{PROJECT.amenitiesIntro}</p>
          <div className="list">
            {AMENITIES.map((x) => <button key={x.id} onClick={() => go(`/podio/${x.id}`)}><img src={x.img.replace('lap-pool', 'pool-night')} alt="" loading="lazy" /><span>{x.name}</span></button>)}
          </div>
        </aside>
      </>
    );
  const i = AMENITIES.indexOf(a);
  const next = AMENITIES[(i + 1) % AMENITIES.length];
  return (
    <>
      <aside className="card">
        <div className="card-top"><div><h2>{a.name}</h2><p>{a.desc}</p></div></div>
        {a.clip && <figure className="clip"><video key={a.id} src={a.clip} autoPlay muted loop playsInline /><figcaption>Video real del edificio</figcaption></figure>}
        <div className="row">
          <button className="btn" onClick={() => go(`/podio/${next.id}`)}>{next.short}</button>
          <button className="btn ghost" onClick={() => go('/podio')}>Ver el podio</button>
        </div>
      </aside>
      {settled && stage?.walking && <Walker key={a.id} stage={stage} doors={[]} />}
      <p className="hint">Imagen de ambientación referencial. <Help walk={!!AMENITY_SHOT[a.id].walk} /></p>
    </>
  );
}

export function City({ stage, settled }: P & { settled: boolean }) {
  return (
    <>
      {settled && <Pin stage={stage} at={[0.57, 0.412]} className="tag up"><b>Macororó 16 | 17</b></Pin>}
      <aside className="panel">
        <h2>A minutos de todo</h2>
        <p>{PROJECT.address}, {PROJECT.city}.</p>
        <ul className="times">{NEARBY.map((n) => <li key={n.id}><span>{n.name}</span><b>{n.minutes} min</b></li>)}</ul>
        <a className="btn ghost" target="_blank" rel="noopener" href={PROJECT.mapsUrl}>Abrir en Google Maps</a>
      </aside>
    </>
  );
}

const WHEN = ['Esta semana', 'Fin de semana', 'Próximo mes'];
export function Visit({ r }: P) {
  const [name, setName] = useState('');
  const [when, setWhen] = useState(WHEN[0]);
  const [d, setD] = useState<Typology>(r.dorms);
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const what = r.unit && r.unit.dorms === d ? `el departamento ${r.unit.id}` : `un departamento de ${TYPOLOGIES[d].label}`;
    window.open(waLink(`Hola, soy ${name.trim()}. Quiero visitar ${what} en Macororó 16|17. ¿Tienen horario ${when.toLowerCase()}?`), '_blank', 'noopener');
  };
  return (
    <aside className="panel">
      <h2>Vení a conocerlo</h2>
      <form onSubmit={send}>
        <label>Tu nombre<input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
        <div className="seg" role="group" aria-label="Dormitorios">{DORMS.map((x) => <button type="button" key={x} aria-pressed={x === d} onClick={() => setD(x)}>{x} dorm.</button>)}</div>
        <div className="seg" role="group" aria-label="Cuándo">{WHEN.map((x) => <button type="button" key={x} aria-pressed={x === when} onClick={() => setWhen(x)}>{x}</button>)}</div>
        <button className="btn" type="submit">Coordinar por WhatsApp</button>
      </form>
      <address>
        <p>{CONTACT.office}</p>
        <p>{CONTACT.hours.join(', ')}</p>
        <p>{CONTACT.phones.map((p) => <a key={p} href={`tel:${p.replace(/\s/g, '')}`}>{p}</a>)}<a href={`mailto:${CONTACT.email}`}>{CONTACT.email}</a></p>
        <p><a target="_blank" rel="noopener" href={CONTACT.instagram}>Instagram</a><a target="_blank" rel="noopener" href={CONTACT.facebook}>Facebook</a></p>
      </address>
      <p className="fine">{PROJECT.developer}: {TRACK_RECORD[3].value} años, {TRACK_RECORD[2].value} proyectos y {TRACK_RECORD[1].value.toLocaleString('es-BO')} inmuebles entregados.</p>
    </aside>
  );
}
