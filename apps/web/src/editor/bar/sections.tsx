// Secciones de la pestaña «Compás» con lo nuevo de P2. Lo que ya trae el visor
// (insertar/borrar, clave, armadura, métrica, inicio/fin de repetición, 1.ª/2.ª vuelta,
// saltos y tempo) no se repite aquí. Cada botón ejecuta la acción registrada, así que
// respeta disponibilidad y candado igual que el clic derecho y la paleta.
import { type ReactNode } from "react";

import { ToolButton, ToolLabel } from "../../components/viewer/ToolControls";
import { availability, runAction } from "../registry";
import type { ActionContext, EditorAction, EditorServices, PanelSectionProps } from "../types";
import { barActions, durationSummary } from "./actions";

// Las acciones se crean una vez por `svc` (objeto estable del visor).
const cache = new WeakMap<EditorServices, Map<string, EditorAction>>();
function actionsFor(svc: EditorServices): Map<string, EditorAction> {
  let m = cache.get(svc);
  if (!m) {
    m = new Map(barActions(svc).map((a) => [a.id, a]));
    cache.set(svc, m);
  }
  return m;
}

function ActionButton({
  c,
  id,
  title,
  desc,
  children,
  wide,
}: {
  c: ActionContext;
  id: string;
  title: string;
  desc: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const a = actionsFor(c.svc).get(id);
  if (!a) return null;
  const av = availability(a, c);
  if (!av.visible) return null;
  return (
    <ToolButton
      title={title}
      desc={av.enabled ? desc : (av.reason ?? desc)}
      active={a.checked?.(c)}
      disabled={!av.enabled}
      onClick={() => runAction(a, c)}
      className={wide ? "px-2 text-xs" : ""}
    >
      {children}
    </ToolButton>
  );
}

// Iconos pequeños dibujados aquí (no hay glifos de barra en MusicGlyph).
const svg = (children: ReactNode) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden>
    {children}
  </svg>
);
const DoubleBarIcon = () =>
  svg(
    <>
      <path d="M3 6h12M3 10h12M3 14h12M3 18h12" strokeOpacity={0.45} />
      <path d="M15 5v14M19 5v14" strokeWidth={1.8} />
    </>,
  );
const FreeTimeIcon = () =>
  svg(
    <>
      <path d="M3 6h18M3 10h18M3 14h18M3 18h18" strokeOpacity={0.45} />
      <path d="M12 5v14" strokeDasharray="2 2" strokeWidth={1.8} />
    </>,
  );
const LineBreakIcon = () => svg(<path d="M19 5v6a3 3 0 0 1-3 3H6m0 0 3-3m-3 3 3 3" strokeLinecap="round" strokeLinejoin="round" />);
const SimileIcon = () =>
  svg(
    <>
      <path d="M7 18 17 6" strokeWidth={2.4} />
      <circle cx="7.5" cy="8" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="16.5" cy="16" r="1.4" fill="currentColor" stroke="none" />
    </>,
  );
const MultiRestIcon = () =>
  svg(
    <>
      <path d="M4 9v6M20 9v6" />
      <path d="M4 12h16" strokeWidth={4} />
    </>,
  );

export function BarStructureSection({ svc, sel }: PanelSectionProps) {
  const c: ActionContext = { svc, sel };
  if (!sel.beat) return <p className="text-xs text-slate-500">Selecciona un compás en la partitura.</p>;
  const mb = sel.barIndex != null ? svc.score()?.masterBars[sel.barIndex] : null;
  const count = mb?.repeatCount ?? 0;
  return (
    <div className="space-y-2">
      <div>
        <ToolLabel>Barras</ToolLabel>
        <div className="flex flex-wrap gap-1">
          <ActionButton c={c} id="bar.doubleBar" title="Doble barra" desc="Doble barra al final del compás (cambio de sección)">
            <DoubleBarIcon />
          </ActionButton>
          <ActionButton c={c} id="bar.freeTime" title="Compás libre" desc="Sin métrica: barra discontinua y sin contar pulsos">
            <FreeTimeIcon />
          </ActionButton>
          <ActionButton
            c={c}
            id="bar.anacrusis"
            title="Anacrusa"
            desc="El primer compás dura lo que tenga escrito (entrada antes del primer tiempo)"
            wide
          >
            Anacrusa
          </ActionButton>
          <ActionButton
            c={c}
            id="bar.lineBreak"
            title="Salto de línea aquí"
            desc="Este compás empieza siempre una línea nueva (vista de página)"
          >
            <LineBreakIcon />
          </ActionButton>
        </div>
      </div>
      <div>
        <ToolLabel>Repetición</ToolLabel>
        <div className="flex flex-wrap gap-1">
          <ActionButton
            c={c}
            id="bar.repeatCount"
            title="Repetir N veces"
            desc={count > 0 ? `Se toca ${count} veces. Cambiar…` : "Fin de repetición con número de veces"}
            wide
          >
            {count > 0 ? `×${count}` : "×N"}
          </ActionButton>
          <ActionButton c={c} id="bar.ending.3" title="Tercera vuelta" desc="Casilla de 3.ª vez sobre el compás">
            <span className="text-xs font-semibold">3.</span>
          </ActionButton>
          <ActionButton
            c={c}
            id="bar.simile"
            title="Repetir el compás anterior"
            desc="Marca de símil en la pista seleccionada: se vacía el compás y suena el anterior"
          >
            <SimileIcon />
          </ActionButton>
        </div>
      </div>
      <div>
        <ToolLabel>Vista</ToolLabel>
        <div className="flex flex-wrap gap-1">
          <ActionButton
            c={c}
            id="bar.multiRest"
            title="Multisilencio"
            desc="Agrupa los compases vacíos seguidos en un solo compás con el número de compases"
          >
            <MultiRestIcon />
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

export function BarDurationSection({ svc, sel }: PanelSectionProps) {
  const c: ActionContext = { svc, sel };
  if (!sel.beat) return <p className="text-xs text-slate-500">Selecciona un compás en la partitura.</p>;
  const summary = durationSummary(c);
  return (
    <div>
      {summary && <p className="mb-2 text-xs text-slate-300">{summary}</p>}
      <div className="flex flex-wrap gap-1">
        <ActionButton
          c={c}
          id="bar.fillRests"
          title="Completar con silencios"
          desc="Añade al final los silencios que faltan, con figuras que respetan el pulso"
          wide
        >
          Completar
        </ActionButton>
        <ActionButton
          c={c}
          id="bar.trimExcess"
          title="Recortar lo que sobra"
          desc="Quita lo que se sale del compás; la nota que cruza el final se acorta"
          wide
        >
          Recortar
        </ActionButton>
      </div>
    </div>
  );
}
