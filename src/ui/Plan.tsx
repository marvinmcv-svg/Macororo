import { TYPOLOGIES, type Typology } from '../data/units';

type R = [x: number, y: number, w: number, h: number, name: string];
const LAYOUTS: Record<2 | 3 | 4, R[]> = {
  2: [[2, 2, 34, 30, 'Suite'], [36, 2, 30, 30, 'Living'], [66, 2, 32, 30, 'Comedor'], [2, 32, 26, 24, 'Dorm. 2'], [28, 32, 16, 14, 'Baño'], [28, 46, 16, 10, 'Baño'], [44, 32, 30, 24, 'Cocina'], [74, 32, 24, 24, 'Servicio']],
  3: [[2, 2, 30, 28, 'Suite'], [32, 2, 36, 28, 'Living'], [68, 2, 30, 28, 'Comedor'], [2, 30, 24, 26, 'Dorm. 2'], [26, 30, 24, 26, 'Dorm. 3'], [50, 30, 14, 13, 'Baño'], [50, 43, 14, 13, 'Baño'], [64, 30, 20, 26, 'Cocina'], [84, 30, 14, 26, 'Serv.']],
  4: [[2, 2, 28, 26, 'Suite'], [30, 2, 40, 26, 'Living'], [70, 2, 28, 26, 'Comedor'], [2, 28, 22, 28, 'Dorm. 2'], [24, 28, 22, 28, 'Dorm. 3'], [46, 28, 20, 28, 'Dorm. 4'], [66, 28, 12, 14, 'Baño'], [66, 42, 12, 14, 'Baño'], [78, 28, 20, 28, 'Cocina']],
};

/** The supplied drawing for 1 dormitorio; referential schematics for the rest. */
export function Plan({ dorms }: { dorms: Typology }) {
  if (dorms === 1) return <><img className="plan" src={TYPOLOGIES[1].plan} alt="Plano del departamento de 1 dormitorio" /><p className="fine">Plano de 1 dormitorio. Medidas sujetas a verificación en obra.</p></>;
  return (
    <>
      <svg className="plan" viewBox="0 0 100 58" role="img" aria-label={`Esquema de ${dorms} dormitorios`}>
        <path d="M2 2 H98" stroke="#b9875a" strokeWidth="1.4" />
        {LAYOUTS[dorms].map(([x, y, w, h, n]) => (
          <g key={n + x + y}>
            <rect x={x} y={y} width={w} height={h} fill={/Living|Comedor/.test(n) ? '#f6ecdf' : '#fff'} stroke="#231c17" strokeWidth=".7" />
            <text x={x + w / 2} y={y + h / 2 + 1.1} textAnchor="middle" fontSize="3" fontWeight="600" fill="#231c17">{n}</text>
          </g>
        ))}
      </svg>
      <p className="fine">Esquema referencial, no es el plano oficial. Pedí el plano aprobado a un asesor.</p>
    </>
  );
}
