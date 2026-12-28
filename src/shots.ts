import type { Shot } from './stage/Stage';
import type { Typology } from './data/units';

export const ARRIVAL: Shot = { id: 'llegada', img: 'towers-sky-golden.webp', night: 'towers-sky-night.webp', depth: 'towers-sky-depth.webp', fit: [0, 0, 1, 1], room: true };
export const TOWER: Shot = { id: 'torre', img: 'aerial-site-golden.webp', night: 'aerial-site-night.webp', fit: [0.375, 0.165, 0.685, 0.79] };
export const PODIUM: Shot = { id: 'podio', img: 'masterplan.webp', night: 'masterplan-night.webp', fit: [0.13, 0.17, 0.95, 0.71] };
export const CITY: Shot = { id: 'ciudad', img: 'aerial-city-golden.webp', night: 'aerial-city-night.webp', fit: [0.24, 0.12, 0.84, 0.82] };
export const VISIT: Shot = { id: 'visita', img: 'tower-entrance.webp', depth: 'tower-entrance-depth.webp', fit: [0, 0, 1, 1], room: true, dim: 1 };

const WALK = new Set(['living', 'kitchen', 'living-1d', 'bedroom-night', 'bathroom', 'pool-indoor', 'pool-night', 'gym', 'playroom', 'social', 'spa']);
const WINDOWS = new Set(['living', 'kitchen', 'living-1d']);
const room = (id: string, night?: boolean, dim?: number): Shot => ({ id, walk: WALK.has(id) ? id : undefined, windows: WINDOWS.has(id), img: `${id}.webp`, night: night ? `${id}-night.webp` : undefined, depth: `${id}-depth.webp`, fit: [0, 0, 1, 1], room: true, dim });

export type RoomId = 'living' | 'cocina' | 'dormitorio' | 'bano' | 'balcon';
/** `doors`: points of the photograph that lead to another room (uv) */
export type Room = { id: RoomId; name: string; shot: Shot; doors: { to: RoomId; at: [number, number] }[] };

const BEDROOM: Room = { id: 'dormitorio', name: 'Dormitorio', shot: room('bedroom-night'), doors: [{ to: 'balcon', at: [0.83, 0.3] }, { to: 'bano', at: [0.2, 0.42] }] };
const BATH: Room = { id: 'bano', name: 'Baño', shot: room('bathroom', false, 0.6), doors: [{ to: 'dormitorio', at: [0.93, 0.62] }] };
const BALCONY: Room = {
  id: 'balcon', name: 'Balcón',
  shot: { id: 'balcon', img: 'view-balcony-golden.webp', night: 'view-balcony-night.webp', depth: 'view-balcony-depth.webp', fit: [0, 0, 1, 1], room: true },
  doors: [],
};

export const roomsFor = (d: Typology): Room[] =>
  d === 1
    ? [
        { id: 'living', name: 'Living', shot: room('living-1d', true), doors: [{ to: 'balcon', at: [0.485, 0.38] }, { to: 'dormitorio', at: [0.27, 0.42] }] },
        BEDROOM, BATH, BALCONY,
      ]
    : [
        { id: 'living', name: 'Living', shot: room('living', true), doors: [{ to: 'balcon', at: [0.63, 0.27] }, { to: 'cocina', at: [0.17, 0.4] }, { to: 'dormitorio', at: [0.93, 0.36] }] },
        { id: 'cocina', name: 'Cocina', shot: room('kitchen', true), doors: [{ to: 'balcon', at: [0.89, 0.26] }, { to: 'living', at: [0.64, 0.56] }, { to: 'dormitorio', at: [0.09, 0.34] }] },
        BEDROOM, BATH, BALCONY,
      ];

export const AMENITY_SHOT: Record<string, Shot> = {
  piscina: room('pool-indoor', false, 0.5),
  spa: room('spa', false, 0.6),
  deck: room('pool-night'),
  gimnasio: room('gym', false, 0.8),
  playroom: room('playroom', false, 0.8),
  eventos: room('social', false, 0.5),
};
