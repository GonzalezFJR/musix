// Órdenes de la pestaña «Pista» que comparten acciones (menús, paleta) y panel:
// organizar pistas, afinación y cejilla, qué se ve y navegación. La lógica del modelo
// está en ops.ts; aquí va el ciclo deshacer → modificar → repintar y los diálogos.
import { useMemo, useState } from "react";

import { GM_FAMILY_ORDER, GM_INSTRUMENTS, gmName } from "../../lib/gm";
import { noteName } from "../../instruments/theory";
import { TUNINGS, findTuningPreset, type FrettedKind } from "../../instruments/stringLogic/tunings";
import type { Beat, EditorServices, Track } from "../types";
import {
  canToggleView,
  createEmptyTrack,
  duplicateTrack,
  insertTrack,
  moveTrack,
  neighborTrackBeat,
  previewRetune,
  removeTrack,
  retuneTrack,
  stringStaves,
  toggleView,
  type TrackMap,
  type ViewFlag,
} from "./ops";

type Staff = Track["staves"][number];

export const trackLabel = (t: Track | null | undefined) => (t ? t.name || `Pista ${t.index + 1}` : "la pista");

const INPUT =
  "w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent";
const LABEL = "mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500";
const BTN = "rounded-md bg-ink-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-ink-600 disabled:opacity-40";
const BTN_MAIN =
  "rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110 disabled:opacity-40";
const BTN_DANGER =
  "rounded-md bg-red-500/80 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-40";

// ── Ayudantes ──────────────────────────────────────────────────────
/** Ejecuta `fn` tras el próximo repintado (la partitura se recarga al cambiar pistas). */
function afterRender(svc: EditorServices, fn: () => void) {
  const api = svc.api();
  if (!api) return;
  let done = false;
  const h = () => {
    if (done) return;
    done = true;
    api.postRenderFinished.off(h);
    fn();
  };
  api.postRenderFinished.on(h);
}

/** Lleva el cursor al compás `bar` de la pista `index` (si se puede seleccionar). */
function focusTrack(svc: EditorServices, index: number, bar: number) {
  afterRender(svc, () => {
    const t = svc.score()?.tracks[index];
    if (!t || svc.isLocked(index)) return;
    const bars = t.staves[0]?.bars ?? [];
    const beat = bars[Math.min(bar, bars.length - 1)]?.voices[0]?.beats[0];
    if (beat) svc.select(beat);
  });
}

/**
 * Cambio de la lista de pistas: punto de deshacer, modificar, reindexar preferencias y
 * recargar. Quien llama comprueba antes que se puede (si `mutate` devuelve null, no se
 * recarga nada).
 */
function changeTracks(svc: EditorServices, mutate: () => TrackMap | null, focus?: number) {
  const bar = svc.selection().barIndex ?? 0;
  svc.snapshot();
  const map = mutate();
  if (!map) return false;
  svc.tracksChanged(map);
  // tracksChanged recarga con `renderScore(score)`, que solo pinta la PRIMERA pista,
  // aunque el visor las marca todas como visibles al cargar. Mientras no se corrija
  // allí, se pintan todas (no hace nada si ya lo están).
  const api = svc.api();
  if (api?.score && api.tracks.length !== api.score.tracks.length) api.renderTracks(api.score.tracks);
  if (focus != null) focusTrack(svc, focus, bar);
  return true;
}

// ── Organizar ──────────────────────────────────────────────────────
export function openAddTrack(svc: EditorServices, below: number | null) {
  svc.openDialog({
    title: "Añadir pista",
    width: 440,
    render: (close) => <AddTrackDialog svc={svc} below={below} close={close} />,
  });
}

function AddTrackDialog({ svc, below, close }: { svc: EditorServices; below: number | null; close: () => void }) {
  const [name, setName] = useState("");
  const [program, setProgram] = useState(0);
  const after = below != null ? svc.score()?.tracks[below] : null;
  const submit = () => {
    const score = svc.score();
    if (!score) return close();
    const at = after ? after.index + 1 : score.tracks.length;
    let label = "";
    changeTracks(
      svc,
      () => {
        const t = createEmptyTrack(score, { name, program });
        label = t.name;
        return insertTrack(score, t, at);
      },
      at,
    );
    close();
    svc.toast(`Pista «${label}» añadida`);
  };
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="block">
        <span className={LABEL}>Nombre</span>
        <input autoFocus className={INPUT} value={name} placeholder={gmName(program)} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block">
        <span className={LABEL}>Instrumento</span>
        <select className={INPUT} value={program} onChange={(e) => setProgram(Number(e.target.value))}>
          {GM_FAMILY_ORDER.map((fam) => (
            <optgroup key={fam} label={fam}>
              {GM_INSTRUMENTS.filter((g) => g.family === fam).map((g) => (
                <option key={g.program} value={g.program}>
                  {g.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <p className="text-xs text-slate-500">
        {after ? `Se añade debajo de «${trackLabel(after)}»` : "Se añade al final"}, vacía (con un silencio en cada
        compás). Las guitarras y los bajos llevan tablatura con la afinación estándar.
      </p>
      <div className="flex justify-end gap-2">
        <button type="button" className={BTN} onClick={close}>
          Cancelar
        </button>
        <button type="submit" className={BTN_MAIN}>
          Añadir pista
        </button>
      </div>
    </form>
  );
}

export function duplicate(svc: EditorServices, index: number) {
  const score = svc.score();
  if (!score?.tracks[index]) return;
  const name = trackLabel(score.tracks[index]);
  changeTracks(svc, () => duplicateTrack(score, index, svc.api()?.settings), index + 1);
  svc.toast(`«${name}» duplicada`);
}

export function move(svc: EditorServices, index: number, delta: -1 | 1) {
  const score = svc.score();
  const to = index + delta;
  if (!score || to < 0 || to >= score.tracks.length) return;
  changeTracks(svc, () => moveTrack(score, index, delta), to);
}

export function confirmDelete(svc: EditorServices, index: number) {
  const t = svc.score()?.tracks[index];
  if (!t) return;
  const notes = t.staves.reduce(
    (n, st) => n + st.bars.reduce((m, b) => m + b.voices.reduce((k, v) => k + v.beats.reduce((j, bt) => j + bt.notes.length, 0), 0), 0),
    0,
  );
  svc.openDialog({
    title: "Eliminar pista",
    width: 400,
    render: (close) => (
      <div className="space-y-4">
        <p className="text-sm text-slate-200">
          ¿Eliminar «{trackLabel(t)}»{notes ? ` y sus ${notes} notas` : ""}? Se puede deshacer con Ctrl+Z.
        </p>
        <div className="flex justify-end gap-2">
          <button className={BTN} onClick={close}>
            Cancelar
          </button>
          <button
            autoFocus
            className={BTN_DANGER}
            onClick={() => {
              close();
              remove(svc, index);
            }}
          >
            Eliminar
          </button>
        </div>
      </div>
    ),
  });
}

function remove(svc: EditorServices, index: number) {
  const score = svc.score();
  if (!score || score.tracks.length <= 1) return;
  const name = trackLabel(score.tracks[index]);
  if (changeTracks(svc, () => removeTrack(score, index))) svc.toast(`«${name}» eliminada`);
}

// ── Navegación ─────────────────────────────────────────────────────
export function goNeighbor(svc: EditorServices, beat: Beat, dir: -1 | 1) {
  const score = svc.score();
  if (!score) return;
  // Visible según el panel y de verdad pintada (si no, el cursor no tendría dónde ir).
  const drawn = new Set(svc.api()?.tracks.map((t) => t.index) ?? score.tracks.map((t) => t.index));
  const target = neighborTrackBeat(score, beat, dir, (i) => drawn.has(i) && svc.trackUi(i).visible && !svc.isLocked(i));
  if (target) svc.select(target);
  else svc.toast(dir < 0 ? "No hay ninguna pista visible encima" : "No hay ninguna pista visible debajo");
}

// ── Qué se ve ──────────────────────────────────────────────────────
export function setView(svc: EditorServices, staves: Staff[], flag: ViewFlag) {
  // Todos los pentagramas que se puedan cambiar, al contrario de como está el primero.
  const ok = staves.filter((s) => canToggleView(s, flag) === true);
  if (!ok.length) return;
  const value = !ok[0][flag];
  svc.snapshot();
  for (const s of ok) if (s[flag] !== value) toggleView(s, flag);
  svc.commit({ full: true });
}

// ── Afinación y cejilla ────────────────────────────────────────────
const KIND_LABEL: Record<FrettedKind, string> = {
  guitar: "Guitarra",
  bass: "Bajo",
  banjo: "Banjo",
  mandolin: "Mandolina",
  ukulele: "Ukelele",
};

export function openTuning(svc: EditorServices, index: number) {
  const t = svc.score()?.tracks[index];
  if (!t || !stringStaves(t).length) return;
  svc.openDialog({
    title: `Afinación y cejilla · ${trackLabel(t)}`,
    width: 460,
    render: (close) => <TuningDialog svc={svc} track={t} close={close} />,
  });
}

/** «Estándar (EADGBE)», «Drop D… (−1)» o «Personalizada». */
export function tuningLabel(tuning: number[]): string {
  const m = findTuningPreset(tuning);
  if (!m) return "Personalizada";
  const k = KIND_LABEL[m.kind];
  const shift = m.transpose ? ` ${m.transpose > 0 ? "+" : "−"}${Math.abs(m.transpose)}` : "";
  return `${k}: ${m.preset.label}${shift}`;
}

function TuningDialog({ svc, track, close }: { svc: EditorServices; track: Track; close: () => void }) {
  const staff = stringStaves(track)[0];
  const original = useMemo(() => [...staff.tuning], [staff]);
  const [tuning, setTuning] = useState<number[]>(original);
  const [capo, setCapo] = useState(staff.capo);
  const [keep, setKeep] = useState(true);
  const notation = svc.notation();
  const countChanged = tuning.length !== original.length;
  const keepPitches = keep || countChanged;
  const match = findTuningPreset(tuning);
  const presetValue = match && match.transpose === 0 ? `${match.kind}:${match.preset.id}` : "";
  const unchanged = capo === staff.capo && tuning.every((x, i) => x === original[i]) && !countChanged;
  const preview = useMemo(
    () => (keepPitches && !unchanged ? previewRetune(track, { tuning, capo, keepPitches }, svc.api()?.settings) : null),
    [track, tuning, capo, keepPitches, unchanged, svc],
  );

  const apply = () => {
    if (svc.isLocked(track.index)) return svc.toast(`«${trackLabel(track)}» está bloqueada`);
    svc.snapshot();
    const r = retuneTrack(track, { tuning, capo, keepPitches });
    svc.commit({ full: true });
    close();
    svc.toast(
      keepPitches
        ? `Afinación cambiada: ${r.moved} notas recolocadas${r.unplaced ? `, ${r.unplaced} fuera del alcance` : ""}`
        : "Afinación cambiada (se conservan cuerdas y trastes)",
    );
  };

  return (
    <div className="space-y-4">
      <label className="block">
        <span className={LABEL}>Afinación</span>
        <select
          className={INPUT}
          value={presetValue}
          onChange={(e) => {
            const [k, id] = e.target.value.split(":") as [FrettedKind, string];
            const p = TUNINGS[k]?.find((x) => x.id === id);
            if (p) setTuning([...p.notes]);
          }}
        >
          <option value="" disabled>
            {match ? tuningLabel(tuning) : "Personalizada"}
          </option>
          {(Object.keys(TUNINGS) as FrettedKind[]).map((k) => (
            <optgroup key={k} label={KIND_LABEL[k]}>
              {TUNINGS[k].map((p) => (
                <option key={p.id} value={`${k}:${p.id}`}>
                  {p.label}
                  {p.notes.length !== original.length ? ` · ${p.notes.length} cuerdas` : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      <div>
        <span className={LABEL}>Cuerdas (de la más aguda a la más grave)</span>
        <div className="grid grid-cols-2 gap-1.5" data-testid="tuning-strings">
          {tuning.map((midi, i) => (
            <div key={i} className="flex items-center gap-1 rounded-md border border-ink-600 bg-ink-900/60 px-2 py-1">
              <span className="w-6 text-[11px] text-slate-500">{i + 1}ª</span>
              <button
                type="button"
                aria-label={`Bajar la cuerda ${i + 1}`}
                className="h-6 w-6 rounded text-slate-300 hover:bg-ink-600"
                onClick={() => setTuning(tuning.map((x, j) => (j === i ? x - 1 : x)))}
              >
                −
              </button>
              <span className="min-w-0 flex-1 text-center text-sm text-slate-100">{noteName(midi, notation)}</span>
              <button
                type="button"
                aria-label={`Subir la cuerda ${i + 1}`}
                className="h-6 w-6 rounded text-slate-300 hover:bg-ink-600"
                onClick={() => setTuning(tuning.map((x, j) => (j === i ? x + 1 : x)))}
              >
                +
              </button>
            </div>
          ))}
        </div>
      </div>

      <label className="flex items-center gap-3">
        <span className={`${LABEL} mb-0`}>Cejilla</span>
        <input
          type="number"
          min={0}
          max={12}
          value={capo}
          onChange={(e) => setCapo(Math.max(0, Math.min(12, Math.round(Number(e.target.value) || 0))))}
          className="w-20 rounded-md border border-ink-600 bg-ink-900 px-2 py-1 text-sm text-slate-100 outline-none focus:border-accent"
        />
        <span className="text-xs text-slate-500">{capo ? `traste ${capo}` : "sin cejilla"}</span>
      </label>

      <label className="flex items-start gap-2 text-sm text-slate-200">
        <input
          type="checkbox"
          className="mt-0.5 accent-accent"
          checked={keepPitches}
          disabled={countChanged}
          onChange={(e) => setKeep(e.target.checked)}
        />
        <span>
          Conservar las alturas (recalcular trastes)
          <span className="block text-[11px] text-slate-500">
            {countChanged
              ? "Cambia el número de cuerdas: se recalculan siempre."
              : keepPitches
                ? "Cada nota suena igual; se elige de nuevo su cuerda y traste."
                : "Se conservan cuerda y traste de cada nota: cambia lo que suena."}
          </span>
        </span>
      </label>
      {preview && preview.unplaced > 0 && (
        <p className="rounded bg-amber-400/10 px-2 py-1 text-xs text-amber-300 ring-1 ring-amber-400/30">
          {preview.unplaced} notas no caben con esta afinación y cejilla: se quedan en su cuerda.
        </p>
      )}

      <div className="flex justify-between gap-2">
        <button
          type="button"
          className={BTN}
          disabled={tuning.every((x, i) => x === original[i]) && !countChanged}
          onClick={() => setTuning(original)}
        >
          Restablecer
        </button>
        <div className="flex gap-2">
          <button type="button" className={BTN} onClick={close}>
            Cancelar
          </button>
          <button type="button" className={BTN_MAIN} disabled={unchanged} onClick={apply}>
            Aplicar
          </button>
        </div>
      </div>
    </div>
  );
}
