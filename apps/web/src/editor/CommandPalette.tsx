// Paleta de comandos (Ctrl+K): busca cualquier acción del editor por su nombre.
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import Icon from "../components/ui/Icon";
import { matchScore, type MenuEntry } from "./registry";

interface Props {
  entries: (MenuEntry & { keywords: string })[];
  onClose: () => void;
}

export default function CommandPalette({ entries, onClose }: Props) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const results = useMemo(() => {
    const scored = entries
      .map((e, i) => ({ e, i, s: Math.max(matchScore(q, e.label) * 2, matchScore(q, `${e.label} ${e.keywords}`)) }))
      .filter((r) => r.s > 0);
    if (q.trim()) scored.sort((a, b) => b.s - a.s || Number(b.e.enabled) - Number(a.e.enabled) || a.i - b.i);
    return scored.slice(0, 60).map((r) => r.e);
  }, [entries, q]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = (e: MenuEntry | undefined) => {
    if (!e || !e.enabled) return;
    onClose();
    e.run();
  };

  return createPortal(
    <div className="fixed inset-0 z-[2400] flex items-start justify-center bg-black/40 p-4 pt-[12vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label="Paleta de comandos"
        className="w-full max-w-[560px] overflow-hidden rounded-xl border border-ink-600 bg-ink-800 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-ink-600 px-3">
          <Icon name="list" size={16} className="text-slate-500" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar una acción… (tresillo, cejilla, insertar compás)"
            aria-label="Buscar una acción"
            className="h-11 flex-1 bg-transparent text-sm text-slate-100 outline-none placeholder:text-slate-500"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setActive((a) => Math.min(results.length - 1, a + 1));
              else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
              else if (e.key === "Enter") run(results[active]);
              else if (e.key === "Escape") onClose();
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          />
          <kbd className="rounded border border-ink-600 px-1.5 text-[10px] text-slate-500">Esc</kbd>
        </div>
        <div ref={listRef} role="listbox" className="max-h-[50vh] overflow-y-auto py-1">
          {results.length === 0 && <p className="px-4 py-6 text-center text-sm text-slate-500">Nada coincide.</p>}
          {results.map((e, i) => (
            <button
              key={e.id}
              data-i={i}
              role="option"
              aria-selected={i === active}
              aria-disabled={!e.enabled || undefined}
              title={e.enabled ? undefined : e.reason}
              className={`flex w-full items-center gap-3 px-4 py-2 text-left text-sm ${
                i === active ? "bg-ink-600" : ""
              } ${e.enabled ? "text-slate-100" : "text-slate-500"}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => run(e)}
            >
              <span className="flex w-4 justify-center text-accent">{e.checked && <Icon name="check" size={13} />}</span>
              <span className="min-w-0 flex-1 truncate">{e.label}</span>
              {!e.enabled && e.reason && <span className="max-w-[45%] truncate text-[11px] text-slate-500">{e.reason}</span>}
              {e.shortcut && <kbd className="shrink-0 text-[11px] text-slate-500">{e.shortcut}</kbd>}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
