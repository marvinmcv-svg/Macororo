import { useEffect, useState } from 'react';
import { AMENITIES } from './data/project';
import { FIRST_RES_FLOOR, INVENTORY, TOP_FLOOR, type TowerId, type Typology, type Unit } from './data/units';
import type { RoomId } from './shots';

export type Scene = 'llegada' | 'torre' | 'hogar' | 'podio' | 'ciudad' | 'visita';
export type Route = { scene: Scene; tower: TowerId; floor: number; dorms: Typology; unit: Unit | null; room: RoomId; amenity: string | null };

export const byId = new Map(INVENTORY.map((u) => [u.id, u]));
export const FEATURED = byId.get('16-24A')!;
const ROOMS: RoomId[] = ['living', 'cocina', 'dormitorio', 'bano', 'balcon'];

/** The address bar is the source of truth, so every view can be shared and Back works. */
export function parse(hash: string, prev?: Route): Route {
  const [path, q = ''] = hash.replace(/^#\/?/, '').split('?');
  let [scene, a, b] = path.split('/');
  const p = new URLSearchParams(q);
  if (scene === 'explorar') { // addresses shared from the previous site
    const modo = p.get('modo');
    if (p.get('unidad')) [scene, a] = ['hogar', p.get('unidad')!];
    else if (modo === 'amenidades') [scene, a] = ['podio', p.get('a') || ''];
    else if (modo === 'ubicacion') scene = 'ciudad';
    else { scene = 'torre'; a = p.get('torre') || ''; b = p.get('piso') || ''; if (p.get('dorms')) p.set('d', p.get('dorms')!); }
  }
  const r: Route = prev
    ? { ...prev, scene: 'llegada', amenity: null, room: 'living' }
    : { scene: 'llegada', tower: '16', floor: 24, dorms: 3, unit: null, room: 'living', amenity: null };
  if (scene === 'torre') {
    r.scene = 'torre';
    if (a === '16' || a === '17') r.tower = a;
    const f = Math.round(Number(b));
    if (f) r.floor = Math.min(TOP_FLOOR, Math.max(FIRST_RES_FLOOR, f));
    const d = Number(p.get('d'));
    if (d >= 1 && d <= 4) r.dorms = d as Typology;
  } else if (scene === 'hogar') {
    r.scene = 'hogar';
    const u = byId.get(a) || r.unit || FEATURED;
    Object.assign(r, { unit: u, tower: u.tower, floor: u.floor, dorms: u.dorms });
    if (ROOMS.includes(b as RoomId) && !(b === 'cocina' && u.dorms === 1)) r.room = b as RoomId;
  } else if (scene === 'podio') {
    r.scene = 'podio';
    if (AMENITIES.some((x) => x.id === a)) r.amenity = a;
  } else if (scene === 'ciudad' || scene === 'visita') r.scene = scene;
  return r;
}

export const go = (path: string, replace = false) => {
  if (!replace) { window.location.hash = path; return; }
  history.replaceState(null, '', `#${path}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
};
export const towerPath = (r: Pick<Route, 'tower' | 'floor' | 'dorms'>) => `/torre/${r.tower}/${r.floor}?d=${r.dorms}`;
export const homePath = (u: Unit, room: RoomId = 'living') => `/hogar/${u.id}/${room}`;

export function useRoute() {
  const [r, set] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => set((prev) => parse(window.location.hash, prev));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return r;
}
