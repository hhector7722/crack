"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Minus, Plus, Maximize } from "lucide-react";

type Point = { x: number; y: number };
type View = Point & { scale: number };
const FIT: View = { x: 0, y: 0, scale: 1 };
const MAX_SCALE = 8;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Original image, fitted to the viewport; gestures affect only this surface. */
export function ImageViewer({ src, alt, onSwipe }: {
  src: string;
  alt: string;
  onSwipe?: (offset: 1 | -1) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const start = useRef<Point | null>(null);
  const multi = useRef(false);
  const moved = useRef(false);
  const lastTap = useRef<{ point: Point; time: number } | null>(null);
  const current = useRef<View>(FIT);
  const [view, setView] = useState<View>(FIT);
  const [failed, setFailed] = useState(false);

  const apply = useCallback((next: View) => {
    const area = stage.current;
    const img = image.current;
    const scale = Math.max(1, Math.min(MAX_SCALE, next.scale));
    const maxX = area && img ? Math.max(0, (img.clientWidth * scale - area.clientWidth) / 2) : 0;
    const maxY = area && img ? Math.max(0, (img.clientHeight * scale - area.clientHeight) / 2) : 0;
    const bounded = {
      scale,
      x: Math.max(-maxX, Math.min(maxX, next.x)),
      y: Math.max(-maxY, Math.min(maxY, next.y)),
    };
    current.current = bounded;
    setView(bounded);
  }, []);

  const relative = useCallback((p: Point): Point => {
    const rect = stage.current?.getBoundingClientRect();
    return rect ? { x: p.x - rect.left - rect.width / 2, y: p.y - rect.top - rect.height / 2 } : { x: 0, y: 0 };
  }, []);

  const zoom = useCallback((factor: number, from: Point = { x: 0, y: 0 }, to: Point = from) => {
    const old = current.current;
    const scale = Math.max(1, Math.min(MAX_SCALE, old.scale * factor));
    const ratio = scale / old.scale;
    apply({ scale, x: to.x - (from.x - old.x) * ratio, y: to.y - (from.y - old.y) * ratio });
  }, [apply]);

  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      zoom(Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.045 : 0.002)), relative({ x: event.clientX, y: event.clientY }));
    };
    node.addEventListener("wheel", wheel, { passive: false });
    const observer = new ResizeObserver(() => apply(current.current));
    observer.observe(node);
    return () => { node.removeEventListener("wheel", wheel); observer.disconnect(); };
  }, [apply, relative, zoom]);

  function down(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const point = { x: event.clientX, y: event.clientY };
    if (pointers.current.size === 0) {
      start.current = point;
      moved.current = false;
      multi.current = false;
    } else {
      multi.current = true;
      lastTap.current = null;
    }
    pointers.current.set(event.pointerId, point);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const old = pointers.current.get(event.pointerId);
    if (!old) return;
    const point = { x: event.clientX, y: event.clientY };
    const previous = [...pointers.current.values()];
    pointers.current.set(event.pointerId, point);
    const next = [...pointers.current.values()];
    if (start.current && distance(point, start.current) > 10) moved.current = true;
    if (next.length === 2) {
      const before = distance(previous[0], previous[1]);
      if (before > 0) zoom(distance(next[0], next[1]) / before, relative(midpoint(previous[0], previous[1])), relative(midpoint(next[0], next[1])));
    } else if (next.length === 1 && current.current.scale > 1) {
      apply({ ...current.current, x: current.current.x + point.x - old.x, y: current.current.y + point.y - old.y });
    }
  }

  function finish(event: ReactPointerEvent<HTMLDivElement>, cancelled = false) {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pointers.current.size > 0) return;
    const point = { x: event.clientX, y: event.clientY };
    const origin = start.current;
    start.current = null;
    if (cancelled || multi.current || !origin) { lastTap.current = null; return; }
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    if (current.current.scale === 1 && Math.abs(dx) >= 55 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      lastTap.current = null;
      onSwipe?.(dx < 0 ? 1 : -1);
      return;
    }
    if (moved.current || distance(origin, point) > 10) { lastTap.current = null; return; }
    const now = performance.now();
    const last = lastTap.current;
    if (last && now - last.time < 320 && distance(last.point, point) < 32) {
      lastTap.current = null;
      if (current.current.scale > 1) apply(FIT);
      else zoom(2.5, relative(point));
    } else lastTap.current = { point, time: now };
  }

  const buttonClass = "flex h-10 w-10 items-center justify-center rounded-full text-white hover:bg-white/10 active:bg-white/20 disabled:opacity-30";
  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col" data-block-tab-swipe
      onTouchStart={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}>
      <div ref={stage} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden touch-none outline-none"
        style={{ cursor: view.scale > 1 ? "grab" : "zoom-in" }}
        tabIndex={0} aria-label="Imagen interactiva. Doble toque o rueda para ampliar."
        onPointerDown={down} onPointerMove={move}
        onPointerUp={(event) => finish(event)} onPointerCancel={(event) => finish(event, true)}
        onLostPointerCapture={(event) => finish(event, true)}
        onKeyDown={(event) => {
          if (event.key === "+" || event.key === "=") { event.preventDefault(); zoom(1.5); }
          if (event.key === "-") { event.preventDefault(); zoom(1 / 1.5); }
          if (event.key === "0") { event.preventDefault(); apply(FIT); }
        }}>
        {failed ? <p className="text-sm text-red-400">No se pudo cargar la imagen</p> : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img ref={image} src={src} alt={alt} draggable={false}
            onLoad={() => apply(current.current)} onError={() => setFailed(true)}
            className="block max-h-full max-w-full shrink-0 object-contain select-none"
            style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`, transformOrigin: "center" }} />
        )}
      </div>
      <div className="flex shrink-0 items-center justify-center gap-2 pt-2">
        <button type="button" className={buttonClass} aria-label="Reducir imagen" disabled={failed || view.scale <= 1} onClick={() => zoom(1 / 1.5)}><Minus className="h-5 w-5" /></button>
        <span className="min-w-14 text-center text-xs tabular-nums text-zinc-300" aria-live="polite">{Math.round(view.scale * 100)}%</span>
        <button type="button" className={buttonClass} aria-label="Ampliar imagen" disabled={failed || view.scale >= MAX_SCALE} onClick={() => zoom(1.5)}><Plus className="h-5 w-5" /></button>
        <button type="button" className={buttonClass} aria-label="Ajustar imagen a pantalla" disabled={failed || view.scale === 1} onClick={() => apply(FIT)}><Maximize className="h-5 w-5" /></button>
      </div>
    </div>
  );
}
