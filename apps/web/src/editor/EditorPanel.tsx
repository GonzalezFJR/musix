// Panel de edición con pestañas: Canción · Pista · Compás · Nota. Cada pestaña muestra
// lo propio del visor (`builtIn`) y, debajo, las secciones de las extensiones.
import { type ReactNode } from "react";

import Icon from "../components/ui/Icon";
import Tooltip from "../components/ui/Tooltip";
import { EDITOR_TABS, type EditorSelection, type EditorServices, type EditorTab, type PanelSection } from "./types";

interface Props {
  tab: EditorTab;
  onTab: (t: EditorTab) => void;
  /** Fijada: no salta sola al cambiar la selección. */
  pinned: boolean;
  onPin: (p: boolean) => void;
  builtIn: Partial<Record<EditorTab, ReactNode>>;
  sections: PanelSection[];
  svc: EditorServices;
  sel: EditorSelection;
  rev: number;
}

function safe(f: () => boolean): boolean {
  try {
    return f();
  } catch {
    return false;
  }
}

export default function EditorPanel({ tab, onTab, pinned, onPin, builtIn, sections, svc, sel, rev }: Props) {
  const own = sections
    .filter((s) => s.tab === tab && (s.when ? safe(() => s.when!(sel, svc)) : true))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  return (
    <div data-testid="editor-panel">
      <div role="tablist" aria-label="Panel de edición" className="sticky top-0 z-10 flex items-center gap-0.5 border-b border-ink-700 bg-ink-800 px-2 pt-2">
        {EDITOR_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`rounded-t px-2.5 pb-1.5 pt-1 text-xs font-medium transition-colors ${
              tab === t.id ? "bg-ink-700 text-accent-soft" : "text-slate-400 hover:text-slate-200"
            }`}
            onClick={() => onTab(t.id)}
          >
            {t.label}
          </button>
        ))}
        <Tooltip label={pinned ? "Pestaña fijada" : "Fijar pestaña"} desc="Fijada, no cambia sola al seleccionar en la partitura.">
          <button
            aria-label={pinned ? "Soltar pestaña" : "Fijar pestaña"}
            aria-pressed={pinned}
            className={`ml-auto mb-1 flex h-6 w-6 items-center justify-center rounded ${
              pinned ? "text-accent" : "text-slate-600 hover:text-slate-300"
            }`}
            onClick={() => onPin(!pinned)}
          >
            <Icon name={pinned ? "lock" : "unlock"} size={13} />
          </button>
        </Tooltip>
      </div>
      {sel.locked && sel.track && tab !== "song" && (
        <p className="mx-3 mt-2 flex items-center gap-1.5 rounded bg-amber-400/10 px-2 py-1 text-[11px] text-amber-300 ring-1 ring-amber-400/30">
          <Icon name="lock" size={12} /> «{sel.track.name}» bloqueada: solo anotaciones
        </p>
      )}
      <div role="tabpanel">
        {builtIn[tab]}
        {own.map((s) => (
          <section key={s.id} className="border-t border-ink-700 px-3 py-3" data-section={s.id}>
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-accent-soft">{s.title}</h4>
            <s.Component svc={svc} sel={sel} rev={rev} />
          </section>
        ))}
        {!builtIn[tab] && own.length === 0 && (
          <p className="px-3 py-4 text-xs text-slate-500">Nada por aquí todavía.</p>
        )}
      </div>
    </div>
  );
}
