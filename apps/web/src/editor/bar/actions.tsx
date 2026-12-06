// Acciones del área «Compás» (P2): menú del compás (clave, armadura, métrica, tempo,
// repeticiones, vueltas, saltos), propiedades nuevas (doble barra, compás libre,
// anacrusa, salto de línea, símil, multisilencio) y completar/recortar la duración.
// La lógica sobre el modelo vive en ./ops.ts (con tests).
import * as alphaTab from "@coderline/alphatab";

import type { ActionContext, Bar, Beat, EditorAction, EditorServices, MasterBar, Score } from "../types";
import { RepeatCountForm, TempoForm, TimeSignatureForm } from "./dialogs";
import {
  barIndices,
  describeTicks,
  fillState,
  fillWithRests,
  hasLineBreak,
  idSource,
  isMultiRest,
  isSimile,
  setLineBreak,
  setMultiRest,
  setSimile,
  tempoAt,
  toggleAll,
  trimExcess,
} from "./ops";

const M = alphaTab.model;
type Voice = alphaTab.model.Voice;

// ── Catálogos ────────────────────────────────────────────────────
const CLEFS: { key: string; label: string; value: alphaTab.model.Clef }[] = [
  { key: "G2", label: "Sol", value: M.Clef.G2 },
  { key: "F4", label: "Fa", value: M.Clef.F4 },
  { key: "C3", label: "Do en 3.ª (alto)", value: M.Clef.C3 },
  { key: "C4", label: "Do en 4.ª (tenor)", value: M.Clef.C4 },
  { key: "Neutral", label: "Percusión (neutra)", value: M.Clef.Neutral },
];
const MAJOR = ["Do♭", "Sol♭", "Re♭", "La♭", "Mi♭", "Si♭", "Fa", "Do", "Sol", "Re", "La", "Mi", "Si", "Fa♯", "Do♯"];
const MINOR = ["La♭", "Mi♭", "Si♭", "Fa", "Do", "Sol", "Re", "La", "Mi", "Si", "Fa♯", "Do♯", "Sol♯", "Re♯", "La♯"];
const KEYS = Array.from({ length: 15 }, (_, i) => {
  const v = i - 7;
  const acc = v === 0 ? "Sin alteraciones" : `${Math.abs(v)}${v < 0 ? "♭" : "♯"}`;
  return { value: v, label: `${acc} · ${MAJOR[i]} / ${MINOR[i]} m` };
});
const METERS: [number, number][] = [
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
  [6, 8],
  [7, 8],
  [9, 8],
  [12, 8],
];
const D = M.Direction;
export const DIRECTIONS: { key: string; label: string; value: alphaTab.model.Direction; keywords?: string }[] = [
  { key: "segno", label: "Segno (𝄋)", value: D.TargetSegno, keywords: "destino ds" },
  { key: "coda", label: "Coda (𝄌)", value: D.TargetCoda, keywords: "destino" },
  { key: "fine", label: "Fine", value: D.TargetFine, keywords: "fin" },
  { key: "toCoda", label: "Al Coda (To Coda)", value: D.JumpDaCoda },
  { key: "dc", label: "D.C. (Da Capo)", value: D.JumpDaCapo, keywords: "desde el principio" },
  { key: "dcFine", label: "D.C. al Fine", value: D.JumpDaCapoAlFine },
  { key: "dcCoda", label: "D.C. al Coda", value: D.JumpDaCapoAlCoda },
  { key: "ds", label: "D.S. (Dal Segno)", value: D.JumpDalSegno },
  { key: "dsFine", label: "D.S. al Fine", value: D.JumpDalSegnoAlFine },
  { key: "dsCoda", label: "D.S. al Coda", value: D.JumpDalSegnoAlCoda },
];

// ── Ayudas sobre la selección ────────────────────────────────────
const voiceOf = (b: Beat | null): Voice | null => (b as unknown as { voice?: Voice } | null)?.voice ?? null;
const barOf = (c: ActionContext): Bar | null => voiceOf(c.sel.beat)?.bar ?? null;
const masterBarOf = (c: ActionContext): MasterBar | null => {
  const i = c.sel.barIndex;
  return i != null ? (c.svc.score()?.masterBars[i] ?? null) : null;
};
/** Compases señalados (rango de la selección múltiple o el del cursor). */
const rangeOf = (c: ActionContext): number[] => {
  const n = c.svc.score()?.masterBars.length ?? 0;
  return barIndices(c.sel.barRange, c.sel.barIndex).filter((i) => i >= 0 && i < n);
};
const masterBarsOf = (c: ActionContext): MasterBar[] => {
  const s = c.svc.score();
  return s ? rangeOf(c).map((i) => s.masterBars[i]) : [];
};
/** Voces del cursor (misma pista, pentagrama y voz) en los compases señalados. */
const cursorVoices = (c: ActionContext): Voice[] => {
  const v = voiceOf(c.sel.beat);
  const staff = v?.bar?.staff;
  if (!v || !staff) return [];
  return rangeOf(c)
    .map((i) => staff.bars[i]?.voices[v.index])
    .filter((x): x is Voice => !!x);
};
/** Compases de la pista del cursor (todos sus pentagramas) en el rango. */
const trackBars = (c: ActionContext): Bar[] => {
  const t = c.sel.track;
  if (!t) return [];
  return rangeOf(c).flatMap((i) => t.staves.map((st) => st.bars[i]).filter((b): b is Bar => !!b));
};

const hasBar = (c: ActionContext): boolean | string => (c.sel.beat && c.sel.barIndex != null ? true : "Selecciona un compás");
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Edición estructural: punto de deshacer, cambio y repintado completo. */
function structural(svc: EditorServices, fn: (score: Score) => void) {
  const s = svc.score();
  if (!s) return;
  svc.snapshot();
  fn(s);
  svc.commit({ full: true });
}

/** Tras cambiar beats: si el del cursor ya no existe, lleva el cursor a la misma voz. */
function keepCursor(svc: EditorServices, beat: Beat | null, voice: Voice | null) {
  if (!beat || !voice) return;
  if (voice.beats.includes(beat)) return;
  const b = voice.beats[voice.beats.length - 1];
  if (b) svc.select(b);
}

function openTimeSignature(svc: EditorServices, c: ActionContext) {
  const mb = masterBarOf(c);
  svc.openDialog({
    title: "Métrica",
    width: 340,
    render: (close) => (
      <TimeSignatureForm
        close={close}
        num={mb?.timeSignatureNumerator ?? 4}
        den={mb?.timeSignatureDenominator ?? 4}
        apply={(n, d) => svc.ops.setTimeSignature(n, d)}
      />
    ),
  });
}
function openTempo(svc: EditorServices, c: ActionContext) {
  svc.openDialog({
    title: "Tempo",
    width: 320,
    render: (close) => <TempoForm close={close} bpm={tempoAt(masterBarOf(c))} apply={(v) => svc.ops.setTempo(v)} />,
  });
}
function openRepeatCount(svc: EditorServices, c: ActionContext) {
  const mb = masterBarOf(c);
  if (!mb) return;
  svc.openDialog({
    title: "Repetir N veces",
    width: 340,
    render: (close) => (
      <RepeatCountForm
        close={close}
        count={mb.repeatCount || 2}
        apply={(n) => {
          if (mb.repeatCount === n) return;
          structural(svc, () => (mb.repeatCount = n));
        }}
      />
    ),
  });
}

// ── Completar / recortar ─────────────────────────────────────────
/**
 * En el clic derecho solo aparece si hay algo que completar/recortar (menos ruido); en el
 * panel y la paleta sale desactivado con el motivo, para que se sepa dónde está.
 */
function fillReason(c: ActionContext, want: "short" | "over"): boolean | string {
  const vs = cursorVoices(c);
  if (!vs.length) return c.target ? false : "Selecciona un compás";
  if (vs.some((v) => fillState(v).state === want)) return true;
  if (c.target) return false;
  const many = vs.length > 1;
  return want === "short"
    ? many
      ? "No falta nada en esos compases"
      : "Al compás no le falta nada"
    : many
      ? "No sobra nada en esos compases"
      : "Al compás no le sobra nada";
}
function runFill(svc: EditorServices, c: ActionContext, want: "short" | "over") {
  const s = svc.score();
  const vs = cursorVoices(c).filter((v) => fillState(v).state === want);
  if (!s || !vs.length) return;
  const beat = c.sel.beat;
  const cur = voiceOf(beat);
  svc.snapshot();
  const ids = idSource(s);
  let failed = 0;
  let total = 0;
  for (const v of vs) {
    if (want === "short") {
      const added = fillWithRests(v, ids);
      if (added == null) failed++;
      else total += added.length;
    } else {
      const r = trimExcess(v, ids);
      if (r == null) failed++;
      else total += r;
    }
  }
  svc.commit({ full: true });
  keepCursor(svc, beat, cur);
  if (failed)
    svc.toast(
      want === "short"
        ? `${failed} ${plural(failed, "compás no se pudo", "compases no se pudieron")} completar con figuras exactas (revisa los grupos irregulares)`
        : `${failed} ${plural(failed, "compás no se pudo", "compases no se pudieron")} recortar con figuras exactas`,
    );
  else if (want === "over" && total > 0) svc.toast(`Recortado: ${describeTicks(total)}`);
}

// ── Acciones ─────────────────────────────────────────────────────
export function barActions(svc: EditorServices): EditorAction[] {
  const mbToggle = (
    id: string,
    label: string,
    get: (m: MasterBar) => boolean,
    set: (m: MasterBar, on: boolean) => void,
    extra: Partial<EditorAction> = {},
  ): EditorAction => ({
    id,
    label,
    effect: "structure",
    menus: [{ target: "bar", section: "structure", order: 50 }],
    when: hasBar,
    checked: (c) => {
      const ms = masterBarsOf(c);
      return ms.length > 0 && ms.every(get);
    },
    run: (c) => {
      const ms = masterBarsOf(c);
      if (ms.length) structural(svc, () => toggleAll(ms, get, set));
    },
    ...extra,
  });

  return [
    // ── Clave / armadura / métrica / tempo ─────────────────────────
    ...CLEFS.map(
      (k, i): EditorAction => ({
        id: `bar.clef.${k.key}`,
        label: k.label,
        keywords: "clave",
        effect: "notes",
        menus: [{ target: "bar", section: "bar", submenu: "Clave", order: 1 + i / 100 }],
        when: hasBar,
        checked: (c) => barOf(c)?.clef === k.value,
        run: () => svc.ops.setClef(k.value),
      }),
    ),
    ...KEYS.map(
      (k, i): EditorAction => ({
        id: `bar.key.${k.value}`,
        label: k.label,
        keywords: "armadura tonalidad alteraciones",
        effect: "notes",
        menus: [{ target: "bar", section: "bar", submenu: "Armadura", order: 2 + i / 100 }],
        when: hasBar,
        checked: (c) => (barOf(c)?.keySignature as unknown as number) === k.value,
        run: () => svc.ops.setKeySignature(k.value),
      }),
    ),
    ...METERS.map(
      ([n, d], i): EditorAction => ({
        id: `bar.time.${n}-${d}`,
        label: `${n}/${d}`,
        keywords: "métrica compás tiempo",
        effect: "structure",
        menus: [{ target: "bar", section: "bar", submenu: "Métrica", order: 3 + i / 100 }],
        when: hasBar,
        checked: (c) => {
          const mb = masterBarOf(c);
          return mb?.timeSignatureNumerator === n && mb.timeSignatureDenominator === d;
        },
        run: () => svc.ops.setTimeSignature(n, d),
      }),
    ),
    {
      id: "bar.time.other",
      label: (c) => {
        const mb = masterBarOf(c);
        const cur = mb ? `${mb.timeSignatureNumerator}/${mb.timeSignatureDenominator}` : "";
        return METERS.some(([n, d]) => `${n}/${d}` === cur) || !cur ? "Otra…" : `Otra… (${cur})`;
      },
      keywords: "métrica compás tiempo personalizada",
      effect: "structure",
      menus: [{ target: "bar", section: "bar", submenu: "Métrica", order: 3.5 }],
      when: hasBar,
      checked: (c) => {
        const mb = masterBarOf(c);
        return !!mb && !METERS.some(([n, d]) => mb.timeSignatureNumerator === n && mb.timeSignatureDenominator === d);
      },
      run: (c) => openTimeSignature(svc, c),
    },
    {
      id: "bar.tempo",
      label: (c) => `Tempo… (${tempoAt(masterBarOf(c))} BPM)`,
      keywords: "bpm velocidad metrónomo",
      effect: "structure",
      menus: [{ target: "bar", section: "bar", order: 4 }],
      when: hasBar,
      run: (c) => openTempo(svc, c),
    },
    // ── Repetición / vueltas / saltos ──────────────────────────────
    {
      id: "bar.repeatStart",
      label: "Inicio de repetición",
      effect: "structure",
      menus: [{ target: "bar", section: "structure", submenu: "Repetición", order: 1 }],
      when: hasBar,
      checked: (c) => !!masterBarOf(c)?.isRepeatStart,
      run: () => svc.ops.toggleRepeatStart(),
    },
    {
      id: "bar.repeatEnd",
      label: "Fin de repetición",
      effect: "structure",
      menus: [{ target: "bar", section: "structure", submenu: "Repetición", order: 1.1 }],
      when: hasBar,
      checked: (c) => (masterBarOf(c)?.repeatCount ?? 0) > 0,
      run: () => svc.ops.toggleRepeatEnd(),
    },
    {
      id: "bar.repeatCount",
      label: (c) => {
        const n = masterBarOf(c)?.repeatCount ?? 0;
        return n > 0 ? `Repetir N veces… (×${n})` : "Repetir N veces…";
      },
      keywords: "repetición veces número",
      effect: "structure",
      menus: [{ target: "bar", section: "structure", submenu: "Repetición", order: 1.2 }],
      when: hasBar,
      run: (c) => openRepeatCount(svc, c),
    },
    ...[0, 1, 2].map(
      (bit): EditorAction => ({
        id: `bar.ending.${bit + 1}`,
        label: `${bit + 1}.ª vuelta`,
        keywords: "casilla vuelta final alternativo",
        effect: "structure",
        menus: [{ target: "bar", section: "structure", submenu: "Vuelta", order: 2 + bit / 10 }],
        when: hasBar,
        checked: (c) => !!((masterBarOf(c)?.alternateEndings ?? 0) & (1 << bit)),
        run: () => svc.ops.toggleEnding(bit),
      }),
    ),
    ...DIRECTIONS.map(
      (d, i): EditorAction => ({
        id: `bar.direction.${d.key}`,
        label: d.label,
        keywords: `salto ${d.keywords ?? ""}`,
        effect: "structure",
        menus: [{ target: "bar", section: "structure", submenu: "Salto", order: 3 + i / 100 }],
        when: hasBar,
        checked: (c) => !!masterBarOf(c)?.directions?.has(d.value),
        run: (c) => {
          const mb = masterBarOf(c);
          if (!mb) return;
          structural(svc, () => {
            if (mb.directions?.has(d.value)) {
              mb.directions.delete(d.value);
              if (!mb.directions.size) mb.directions = null;
            } else mb.addDirection(d.value);
          });
        },
      }),
    ),
    {
      id: "bar.direction.clear",
      label: "Quitar los saltos",
      keywords: "salto",
      effect: "structure",
      menus: [{ target: "bar", section: "structure", submenu: "Salto", order: 3.9 }],
      when: (c) => (masterBarOf(c)?.directions?.size ? true : false),
      run: (c) => {
        const mb = masterBarOf(c);
        if (mb) structural(svc, () => (mb.directions = null));
      },
    },
    // ── Barras y estructura (nuevas) ───────────────────────────────
    mbToggle(
      "bar.doubleBar",
      "Doble barra al final",
      (m) => m.isDoubleBar,
      (m, on) => (m.isDoubleBar = on),
      { keywords: "barra doble final de sección" },
    ),
    mbToggle(
      "bar.freeTime",
      "Compás libre (sin métrica)",
      (m) => m.isFreeTime,
      (m, on) => (m.isFreeTime = on),
      { keywords: "libre ad libitum cadenza" },
    ),
    {
      id: "bar.anacrusis",
      label: "Anacrusa (compás incompleto inicial)",
      keywords: "anacrusa pickup entrada",
      effect: "structure",
      menus: [{ target: "bar", section: "structure", order: 52 }],
      // Solo el primer compás de la partitura.
      when: (c) => (c.sel.barIndex === 0 ? hasBar(c) : false),
      checked: (c) => !!c.svc.score()?.masterBars[0]?.isAnacrusis,
      run: () => structural(svc, (s) => (s.masterBars[0].isAnacrusis = !s.masterBars[0].isAnacrusis)),
    },
    {
      id: "bar.lineBreak",
      label: "Salto de línea aquí",
      keywords: "nueva línea sistema forzar",
      effect: "structure",
      menus: [{ target: "bar", section: "structure", order: 53 }],
      when: (c) => (c.sel.barIndex === 0 ? false : hasBar(c)),
      checked: (c) => {
        const s = c.svc.score();
        const r = rangeOf(c);
        return !!s && r.length > 0 && hasLineBreak(s, r[0]);
      },
      run: (c) => {
        const s = svc.score();
        const i = rangeOf(c)[0];
        if (s && i > 0) structural(svc, () => setLineBreak(s, i, !hasLineBreak(s, i)));
      },
    },
    // ── Contenido del compás (pista y voz del cursor) ──────────────
    {
      id: "bar.fillRests",
      label: (c) => (c.sel.beats.length > 1 ? "Completar compases con silencios" : "Completar compás con silencios"),
      keywords: "rellenar silencios duración incompleto",
      effect: "notes",
      menus: [
        { target: "bar", section: "edit", order: 1 },
        { target: "beat", section: "edit", order: 60 },
        { target: "selection", section: "edit", order: 60 },
      ],
      when: (c) => fillReason(c, "short"),
      run: (c) => runFill(svc, c, "short"),
    },
    {
      id: "bar.trimExcess",
      label: "Recortar lo que sobra",
      keywords: "recortar exceso duración sobra",
      effect: "notes",
      menus: [
        { target: "bar", section: "edit", order: 2 },
        { target: "selection", section: "edit", order: 61 },
      ],
      when: (c) => fillReason(c, "over"),
      run: (c) => runFill(svc, c, "over"),
    },
    {
      id: "bar.simile",
      label: "Repetir el compás anterior (símil)",
      keywords: "símil simile marca repetir anterior",
      effect: "notes",
      menus: [{ target: "bar", section: "edit", order: 3 }],
      when: (c) => {
        const h = hasBar(c);
        if (h !== true) return h;
        return rangeOf(c)[0] > 0 ? true : "El primer compás no tiene compás anterior";
      },
      checked: (c) => {
        const bs = trackBars(c);
        return bs.length > 0 && bs.every(isSimile);
      },
      run: (c) => {
        const bs = trackBars(c).filter((b) => b.index > 0);
        const s = svc.score();
        if (!bs.length || !s) return;
        const beat = c.sel.beat;
        const cur = voiceOf(beat);
        structural(svc, () => {
          const ids = idSource(s);
          toggleAll(bs, isSimile, (b, on) => setSimile(b, on, ids));
        });
        keepCursor(svc, beat, cur);
      },
    },
    // ── Vista ──────────────────────────────────────────────────────
    {
      id: "bar.multiRest",
      label: "Agrupar compases vacíos (multisilencio)",
      keywords: "multisilencio silencios vacíos agrupar vista",
      effect: "none",
      menus: [
        { target: "bar", section: "view", order: 10 },
        { target: "page", section: "view", order: 10 },
      ],
      when: () => !!svc.score(),
      checked: () => {
        const s = svc.score();
        return !!s && isMultiRest(s);
      },
      run: () => structural(svc, (s) => setMultiRest(s, !isMultiRest(s))),
    },
  ];
}

/** Para el panel: estado de duración de la voz del cursor en los compases señalados. */
export function durationSummary(c: ActionContext): string {
  const vs = cursorVoices(c);
  if (!vs.length) return "";
  let short = 0;
  let over = 0;
  let missing = 0;
  let extra = 0;
  for (const v of vs) {
    const f = fillState(v);
    if (f.state === "short") {
      short++;
      missing += f.diff;
    } else if (f.state === "over") {
      over++;
      extra += f.diff;
    }
  }
  if (vs.length === 1) {
    const say = (verb: string, ticks: number) => {
      const t = describeTicks(ticks);
      return `${verb}${t.startsWith("1 ") ? "" : "n"} ${t}`;
    };
    if (short) return say("Falta", missing);
    if (over) return say("Sobra", extra);
    return fillState(vs[0]).state === "empty" ? "Vacío" : "Completo";
  }
  const parts = [];
  if (short) parts.push(`${short} ${plural(short, "incompleto", "incompletos")}`);
  if (over) parts.push(`${over} con exceso`);
  return parts.length ? parts.join(" · ") : `${vs.length} compases completos`;
}
