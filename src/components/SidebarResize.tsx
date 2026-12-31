import { useRef, useState, type ReactNode, type CSSProperties } from 'react';

const limits = {
  left: { initial: 272, min: 220, max: 480, fraction: 0.3 },
  right: { initial: 352, min: 304, max: 640, fraction: 0.36 },
};

export function useSidebarWidth(side: keyof typeof limits, workspace=false) {
  const { initial, min, max, fraction } = workspace ? {initial:480,min:304,max:1440,fraction:0.55} : limits[side];
  const key = 'bt-sidebar-width-' + (workspace ? 'agent' : side);
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key));
      if (saved >= min && saved <= max) return saved;
    } catch {
      /* Storage is optional. */
    }
    return initial;
  });
  function resize(value: number) {
    const next = Math.max(min, Math.min(max, Math.round(value), Math.floor(window.innerWidth * fraction)));
    setWidth(next);
    try {
      localStorage.setItem(key, String(next));
    } catch {
      /* Keep the in-memory size. */
    }
  }
  const start = useRef({ x: 0, width: 0 });
  const direction = side === 'left' ? 1 : -1;
  const style = { ['--' + side + '-width']: `min(${width}px, ${fraction * 100}vw)` } as CSSProperties;
  const handle = (
    <div
      role="separator"
      aria-label={'Resize ' + side + ' sidebar'}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      className={
        'absolute inset-y-0 z-20 hidden w-2 touch-none cursor-col-resize select-none lg:block ' +
        'after:absolute after:inset-x-[3px] after:top-1/2 after:h-8 after:-translate-y-1/2 after:rounded-full ' +
        'hover:after:bg-muted-foreground/50 active:after:bg-muted-foreground focus-visible:after:bg-foreground ' +
        (side === 'left' ? '-right-1' : '-left-1')
      }
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        start.current = { x: e.clientX, width: e.currentTarget.parentElement!.offsetWidth };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        resize(start.current.width + direction * (e.clientX - start.current.x));
      }}
      onDoubleClick={() => resize(initial)}
      onKeyDown={(e) => {
        if (e.key === 'Home') resize(initial);
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          resize(e.currentTarget.parentElement!.offsetWidth + direction * (e.key === 'ArrowRight' ? 16 : -16));
        } else return;
        e.preventDefault();
      }}
    />
  );
  return { style, handle };
}

export function RightSidebar({
  id,
  label,
  hidden,
  workspace,
  expanded,
  fullHeight,
  flush,
  children,
}: {
  id: string;
  label: string;
  hidden?: boolean;
  expanded?: boolean;
  workspace?: boolean;
  fullHeight?: boolean;
  flush?: boolean;
  children: ReactNode;
}) {
  const right = useSidebarWidth('right',workspace);
  return (
    <aside
      style={expanded ? {width:'100%'} : right.style}
      id={id}
      hidden={hidden}
      aria-label={label}
      className={(workspace && flush ? "top-0 z-50 " : "top-14 z-30 ") + "fixed bottom-[var(--tabs-h)] sm:bottom-0 right-0 w-[22rem] lg:w-[var(--right-width)] max-w-full shrink-0 border-l bg-background lg:sticky " + (flush && !fullHeight ? "lg:z-[41] lg:before:absolute lg:before:-top-14 lg:before:-left-px lg:before:h-14 lg:before:border-l lg:before:border-inherit lg:before:pointer-events-none " : "lg:z-auto ") + (fullHeight ? "lg:top-0 lg:h-dvh" : "lg:top-14 lg:h-[calc(100dvh-3.5rem)]")}
    >
      {!expanded && right.handle}
      <div className={flush ? 'h-full overflow-hidden' : 'h-full space-y-4 overflow-auto p-3'}>{children}</div>
    </aside>
  );
}
