import { useEffect, useRef, type ReactNode } from 'react';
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
