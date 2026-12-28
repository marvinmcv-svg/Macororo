import { TOP_FLOOR, type TowerId } from './units';

/** Where each floor sits on the drone photograph (aerial-site, 1440 px square). Re-measure if the photo changes. */
const PX = 1440;
const GEO: Record<TowerId, { yTop: number; h: number; lTop: number; rTop: number; yRef: number; lRef: number; rRef: number; clip: number }> = {
  '16': { yTop: 310, h: 21.6, lTop: 577, rTop: 733, yRef: 915, lRef: 583, rRef: 739, clip: 912 },
  '17': { yTop: 300, h: 21.6, lTop: 780, rTop: 948, yRef: 1100, lRef: 786, rRef: 944, clip: 1060 },
};

export function floorBand(tower: TowerId, floor: number) {
  const g = GEO[tower];
  const top = g.yTop + (TOP_FLOOR - floor) * g.h;
  const at = (y: number, a: number, b: number) => a + ((b - a) * (y - g.yTop)) / (g.yRef - g.yTop);
  return {
    x0: at(top, g.lTop, g.lRef) / PX,
    x1: at(top, g.rTop, g.rRef) / PX,
    y0: top / PX,
    y1: (top + g.h) / PX,
    /** Torre 16, floors 6–10: hidden behind the podium in this photograph */
    visible: top + g.h <= g.clip,
  };
}
export const floorCenter = (tower: TowerId, floor: number): [number, number] => {
  const b = floorBand(tower, floor);
  return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
};
