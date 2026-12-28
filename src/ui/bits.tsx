import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Stage } from '../stage/Stage';

/** Places its children over a point (uv) of the photograph and keeps them there. */
export function Pin({ stage, at, className = '', children }: { stage: Stage | null; at: [number, number]; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [u, v] = at;
  useEffect(() => {
    if (!stage?.ok) return;
    return stage.onFrame(() => {
      const p = stage.project(u, v);
      if (ref.current) ref.current.style.transform = `translate3d(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px,0)`;
      ref.current?.classList.toggle('flip', p.x > window.innerWidth - 150);
    });
  }, [stage, u, v]);
  if (!stage?.ok) return null;
  return <div ref={ref} className={`pin ${className}`}>{children}</div>;
}

export function Dot({ stage, at, label, onClick }: { stage: Stage | null; at: [number, number]; label: string; onClick: () => void }) {
  return (
    <Pin stage={stage} at={at}>
      <button className="dot" onClick={onClick}><i /><span>{label}</span></button>
    </Pin>
  );
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current!.open) ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'dlg wide' : 'dlg'} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current!.close()}>
      <div className="dlg-in">
        <header><h2>{title}</h2><button className="x" onClick={() => ref.current!.close()} aria-label="Cerrar">×</button></header>
        {children}
      </div>
    </dialog>
  );
}

const KEYS: Record<string, [axis: 'x' | 'y' | 'turn', v: number]> = {
  KeyW: ['y', 1], ArrowUp: ['y', 1], KeyS: ['y', -1], ArrowDown: ['y', -1], KeyA: ['x', -1], KeyD: ['x', 1],
  ArrowLeft: ['turn', -1], ArrowRight: ['turn', 1], KeyQ: ['turn', -1], KeyE: ['turn', 1],
};

/** Walking controls: a thumb stick on touch screens, W A S D or the arrows on a keyboard. */
export function Walker({ stage, doors }: { stage: Stage; doors: { at: [number, number]; label: string; go: () => void }[] }) {
  const knob = useRef<HTMLElement>(null);
  const [near, setNear] = useState<string | null>(null);
  const door = doors.find((d) => d.label === near);

  useEffect(() => {
    const held = new Set<string>();
    const put = () => {
      const s = { x: 0, y: 0, turn: 0 };
      held.forEach((k) => { const [a, v] = KEYS[k]; s[a] += v; });
      stage.stick = s;
    };
    const on = (e: KeyboardEvent) => {
      const typing = e.target instanceof Element && e.target.closest('input, dialog');
      if (!KEYS[e.code] || typing || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      if (e.type === 'keydown') held.add(e.code); else held.delete(e.code);
      put();
    };
    const off = () => { held.clear(); put(); };
    window.addEventListener('keydown', on);
    window.addEventListener('keyup', on);
    window.addEventListener('blur', off);
    return () => { off(); window.removeEventListener('keydown', on); window.removeEventListener('keyup', on); window.removeEventListener('blur', off); };
  }, [stage]);

  // standing in front of a way through: offer it
  const list = useRef(doors);
  list.current = doors;
  useEffect(() => {
    const id = setInterval(() => {
      const best = stage.walking ? list.current.map((d) => ({ d, m: stage.distance(...d.at) })).sort((a, b) => a.m - b.m)[0] : undefined;
      setNear(best && best.m < 2.4 ? best.d.label : null);
    }, 250);
    return () => clearInterval(id);
  }, [stage]);

  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const b = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - b.left - b.width / 2) / (b.width / 2 - 14);
    let y = (e.clientY - b.top - b.height / 2) / (b.height / 2 - 14);
    const n = Math.hypot(x, y);
    if (n > 1) { x /= n; y /= n; }
    // sideways both steps and turns, so one thumb is enough
    stage.stick = { x: x * 0.55, y: -y, turn: x * 0.55 };
    knob.current!.style.transform = `translate(${x * 32}px, ${y * 32}px)`;
  };
  const end = () => { stage.stick = { x: 0, y: 0, turn: 0 }; if (knob.current) knob.current.style.transform = ''; };
  return (
    <>
      <div className="stick" role="application" aria-label="Palanca para caminar" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); move(e); }} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}><i ref={knob} /></div>
      {door && <button className="btn door" onClick={door.go}>Pasar a {door.label.toLowerCase()}</button>}
    </>
  );
}
