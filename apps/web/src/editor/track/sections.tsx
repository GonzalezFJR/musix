// Secciones de la pestaña «Pista» del panel: Organizar, Afinación y cejilla, Qué se ve.
// Ligeras: se repintan con cada cambio de selección.
import Icon from "../../components/ui/Icon";
import { ToolButton } from "../../components/viewer/ToolControls";
import { noteName } from "../../instruments/theory";
import type { PanelSectionProps } from "../types";
import { confirmDelete, duplicate, move, openAddTrack, openTuning, setView, trackLabel, tuningLabel } from "./commands";
import { VIEW_FLAGS, canToggleView, stringStaves } from "./ops";

const Hint = ({ children }: { children: string }) => <p className="text-xs text-slate-500">{children}</p>;

export function OrganizeSection({ svc, sel }: PanelSectionProps) {
  const score = svc.score();
  const t = sel.track;
  const n = score?.tracks.length ?? 0;
  return (
    <div className="flex flex-wrap gap-1">
      <ToolButton
        title={t ? "Añadir pista debajo" : "Añadir pista"}
        desc="Pista vacía con el instrumento que elijas"
        disabled={!score}
        onClick={() => openAddTrack(svc, t?.index ?? null)}
      >
        <Icon name="plus" size={15} />
      </ToolButton>
      <ToolButton title="Duplicar pista" desc="Copia debajo, con sus notas" disabled={!t} onClick={() => t && duplicate(svc, t.index)}>
        <span className="text-base leading-none">⧉</span>
      </ToolButton>
      <ToolButton title="Mover arriba" disabled={!t || t.index === 0} onClick={() => t && move(svc, t.index, -1)}>
        <span className="text-sm leading-none">↑</span>
      </ToolButton>
      <ToolButton title="Mover abajo" disabled={!t || t.index >= n - 1} onClick={() => t && move(svc, t.index, 1)}>
        <span className="text-sm leading-none">↓</span>
      </ToolButton>
      <ToolButton
        title="Eliminar pista"
        desc={
          !t
            ? undefined
            : n <= 1
              ? "Es la única pista"
              : sel.locked
                ? `«${trackLabel(t)}» está bloqueada`
                : "Pide confirmación; se puede deshacer"
        }
        disabled={!t || n <= 1 || sel.locked}
        onClick={() => t && confirmDelete(svc, t.index)}
      >
        <Icon name="trash" size={15} />
      </ToolButton>
    </div>
  );
}

export function TuningSection({ svc, sel }: PanelSectionProps) {
  const t = sel.track;
  if (!t) return <Hint>Selecciona una nota de la pista.</Hint>;
  const staff = stringStaves(t)[0];
  if (!staff) return <Hint>Solo en pistas de cuerda.</Hint>;
  const notation = svc.notation();
  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-300">
        {tuningLabel(staff.tuning)}
        <span className="block text-[11px] text-slate-500">
          {staff.tuning.map((m) => noteName(m, notation, false)).reverse().join(" ")}
          {" · "}
          {staff.capo ? `cejilla en el ${staff.capo}` : "sin cejilla"}
        </span>
      </p>
      <button
        type="button"
        className="rounded bg-ink-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-ink-600 disabled:opacity-40"
        disabled={sel.locked}
        title={sel.locked ? `«${trackLabel(t)}» está bloqueada` : undefined}
        onClick={() => openTuning(svc, t.index)}
      >
        Afinación y cejilla…
      </button>
    </div>
  );
}

export function ViewSection({ svc, sel }: PanelSectionProps) {
  const t = sel.track;
  if (!t) return <Hint>Selecciona una nota de la pista.</Hint>;
  return (
    <div className="space-y-1.5">
      {t.staves.map((st, i) => (
        <div key={i} className="flex items-center gap-1">
          {t.staves.length > 1 && <span className="w-14 text-[11px] text-slate-500">Pentagrama {i + 1}</span>}
          {VIEW_FLAGS.map((f) => {
            const ok = canToggleView(st, f.flag);
            if (f.flag === "showTablature" && !st.isStringed) return null;
            return (
              <ToolButton
                key={f.flag}
                title={f.label}
                desc={ok === true ? f.desc : ok}
                active={st[f.flag]}
                disabled={ok !== true}
                className="px-2 text-xs"
                onClick={() => setView(svc, [st], f.flag)}
              >
                {f.label}
              </ToolButton>
            );
          })}
        </div>
      ))}
    </div>
  );
}
