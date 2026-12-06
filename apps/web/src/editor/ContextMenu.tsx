// Menú contextual: submenús, atajos, opciones desactivadas con su motivo y manejo
// completo con teclado (↑↓ ← → Enter Esc). Se recoloca para no salirse de la ventana.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import Icon from "../components/ui/Icon";
import type { MenuEntry, MenuNode } from "./registry";

interface Props {
  x: number;
  y: number;
  items: MenuNode[];
  onClose: () => void;
  /** Cabecera opcional (p. ej. «Compás 12 · Guitarra»). */
  title?: string;
}

export default function ContextMenu({ x, y, items, onClose, title }: Props) {
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [onClose]);
  return createPortal(
    <div
      className="fixed inset-0 z-[2500]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) onClose();
      }}
      onWheel={onClose}
    >
      <MenuList x={x} y={y} items={items} onClose={onClose} title={title} root />
    </div>,
    document.body,
  );
}

function MenuList({
  x,
  y,
  items,
  onClose,
  title,
  root,
  onBack,
  alignRightOf,
}: {
  x: number;
  y: number;
  items: MenuNode[];
  onClose: () => void;
  title?: string;
  root?: boolean;
  onBack?: () => void;
  /** Para submenús: borde izquierdo del padre (si no cabe a la derecha, se abre a la izquierda). */
  alignRightOf?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, ready: false });
  const [active, setActive] = useState<number>(-1);
  const [open, setOpen] = useState<{ index: number; x: number; y: number; left: number } | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = x;
    let top = y;
    if (left + w > window.innerWidth - 4) left = alignRightOf != null ? alignRightOf - w : window.innerWidth - w - 4;
    if (top + h > window.innerHeight - 4) top = Math.max(4, window.innerHeight - h - 4);
    setPos({ left: Math.max(4, left), top, ready: true });
  }, [x, y, alignRightOf]);

  useEffect(() => {
    if (pos.ready) ref.current?.focus();
  }, [pos.ready]);

  const selectable = (i: number) => items[i] && items[i].kind !== "separator";
  const move = (dir: 1 | -1) => {
    let i = active;
    for (let k = 0; k < items.length; k++) {
      i = (i + dir + items.length) % items.length;
      if (selectable(i)) break;
    }
    setActive(i);
    itemRefs.current[i]?.focus();
  };
  const openSub = (i: number) => {
    const btn = itemRefs.current[i];
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    setOpen({ index: i, x: r.right - 2, y: r.top - 4, left: r.left + 2 });
  };
  const activate = (i: number) => {
    const n = items[i];
    if (!n || n.kind === "separator") return;
    if (n.kind === "submenu") return openSub(i);
    if (!n.enabled) return;
    onClose();
    n.run();
  };

  return (
    <>
      <div
        ref={ref}
        role="menu"
        tabIndex={-1}
        aria-label={title}
        className="fixed min-w-[220px] max-w-[320px] rounded-lg border border-ink-600 bg-ink-800 py-1 text-[13px] text-slate-200 shadow-2xl outline-none"
        style={{ left: pos.left, top: pos.top, visibility: pos.ready ? "visible" : "hidden" }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (open) return;
          if (e.key === "ArrowDown") move(1);
          else if (e.key === "ArrowUp") move(-1);
          else if (e.key === "ArrowRight" && active >= 0 && items[active]?.kind === "submenu") openSub(active);
          else if (e.key === "ArrowLeft" || (e.key === "Escape" && !root)) onBack ? onBack() : root && onClose();
          else if (e.key === "Escape") onClose();
          else if (e.key === "Enter" || e.key === " ") activate(active);
          else return;
          e.preventDefault();
        }}
      >
        {title && root && (
          <div className="truncate px-3 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            {title}
          </div>
        )}
        {items.map((n, i) => {
          if (n.kind === "separator") return <div key={`s${i}`} className="my-1 border-t border-ink-600" />;
          const isSub = n.kind === "submenu";
          const entry = n as MenuEntry;
          const disabled = !isSub && !entry.enabled;
          return (
            <button
              key={`${n.label}${i}`}
              ref={(el) => (itemRefs.current[i] = el)}
              role="menuitem"
              aria-haspopup={isSub || undefined}
              aria-disabled={disabled || undefined}
              title={disabled ? entry.reason : undefined}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left outline-none ${
                disabled ? "cursor-default text-slate-500" : "hover:bg-ink-600 focus:bg-ink-600"
              } ${active === i ? "bg-ink-600" : ""}`}
              onMouseEnter={() => {
                setActive(i);
                if (isSub) openSub(i);
                else if (open) setOpen(null);
              }}
              onClick={() => activate(i)}
            >
              <span className="flex w-4 shrink-0 justify-center text-accent">
                {!isSub && entry.checked && <Icon name="check" size={13} />}
              </span>
              <span className="min-w-0 flex-1 truncate">{n.label}</span>
              {!isSub && entry.shortcut && <span className="shrink-0 text-[11px] text-slate-500">{entry.shortcut}</span>}
              {isSub && <Icon name="chevronRight" size={13} className="shrink-0 text-slate-400" />}
            </button>
          );
        })}
      </div>
      {open && items[open.index]?.kind === "submenu" && (
        <MenuList
          x={open.x}
          y={open.y}
          alignRightOf={open.left}
          items={(items[open.index] as { items: MenuNode[] }).items}
          onClose={onClose}
          onBack={() => {
            const i = open.index;
            setOpen(null);
            itemRefs.current[i]?.focus();
          }}
        />
      )}
    </>
  );
}
