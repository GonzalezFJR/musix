// Acciones del paquete «Nota y efectos» (P3): ritmo, alteraciones, dinámica extrema,
// articulaciones, adornos, octava, efectos de cuerda, pedal y digitación. Cada una sale
// en el clic derecho, la paleta (Ctrl+K) y, vía `ActionButton`, en la pestaña «Nota».
import * as alphaTab from "@coderline/alphatab";

import type { ActionContext, Beat, EditorAction, EditorServices, MenuPlacement, Note } from "../types";
import {
  ACCIDENTALS,
  HARMONICS,
  OTTAVAS,
  TREMOLOS,
  TUPLETS,
  allHave,
  canSpell,
  chromaOf,
  fingerOptions,
  hasTrill,
  hasTuplet,
  isKeyboardBeat,
  isPercussionBeat,
  isStringedBeat,
  keySignatureOf,
  modeOffset,
  nextEnharmonic,
  pedalKindAt,
  setBrush,
  setHarmonic,
  setPedalAtBeat,
  setPedalRange,
  setTrill,
  setTuplet,
  spellName,
  spelledOffset,
  targetBeats,
  targetNotes,
  tremoloMarks,
  usesPianoFingering,
} from "./ops";

const Mo = alphaTab.model;
type Scope = "beat" | "note";
type When = (c: ActionContext) => boolean | string;

// ── Disponibilidad ────────────────────────────────────────────────
const anyBeat = (c: ActionContext) => c.sel.beat ?? c.sel.beats[0] ?? null;
const hasBeat: When = (c) => (c.sel.beat ? true : "Selecciona una nota o posición");
const hasNotes =
  (scope: Scope): When =>
  (c) =>
    targetNotes(c.sel, scope).length ? true : "Selecciona una nota";
/** No aplica en percusión (se oculta). */
const pitched =
  (w: When): When =>
  (c) =>
    isPercussionBeat(anyBeat(c)) ? false : w(c);
/** Solo en pentagramas de cuerda (se oculta en el resto). */
const stringed =
  (w: When): When =>
  (c) =>
    isStringedBeat(anyBeat(c)) ? w(c) : false;
/** Solo en pistas de teclado (se oculta en el resto). */
const keyboard =
  (w: When): When =>
  (c) =>
    isKeyboardBeat(anyBeat(c)) ? w(c) : false;

// ── Menús ─────────────────────────────────────────────────────────
/** En el menú de la nota, del silencio/posición y de la selección múltiple. */
const onBeat = (section: string, submenu?: string, order?: number): MenuPlacement[] => [
  { target: "beat", section, submenu, order },
  { target: "selection", section, submenu, order },
];
/** Solo donde hay nota (el menú de una nota) y en la selección. */
const onNote = (section: string, submenu?: string, order?: number): MenuPlacement[] => [
  { target: "note", section, submenu, order },
  { target: "selection", section, submenu, order },
];

// ── Fábricas de acciones on/off ───────────────────────────────────
interface ToggleSpec<T> {
  id: string;
  label: string | ((c: ActionContext) => string);
  keywords?: string;
  menus?: MenuPlacement[];
  when?: When;
  has: (x: T) => boolean;
  set: (x: T, on: boolean) => void;
  /** Solo actúa sobre los que cumplan esto (p. ej. notas de cuerda). */
  only?: (x: T) => boolean;
}

function noteToggle(svc: EditorServices, scope: Scope, s: ToggleSpec<Note>, full = false): EditorAction {
  const only = s.only ?? (() => true);
  const items = (c: ActionContext) => targetNotes(c.sel, scope).filter(only);
  return {
    id: s.id,
    label: s.label,
    keywords: s.keywords,
    effect: "notes",
    menus: s.menus,
    when: s.when ?? hasNotes(scope),
    checked: (c) => allHave(items(c), s.has),
    run: (c) => {
      const on = !allHave(items(c), s.has);
      svc.ops.applyToNotes((n) => (only(n) ? s.set(n, on) : undefined), { scope, full });
    },
  };
}

function beatToggle(svc: EditorServices, s: ToggleSpec<Beat>, full = false): EditorAction {
  const only = s.only ?? (() => true);
  const items = (c: ActionContext) => targetBeats(c.sel).filter(only);
  return {
    id: s.id,
    label: s.label,
    keywords: s.keywords,
    effect: "notes",
    menus: s.menus,
    when: s.when ?? hasBeat,
    checked: (c) => allHave(items(c), s.has),
    run: (c) => {
      const on = !allHave(items(c), s.has);
      svc.ops.applyToBeats((b) => (only(b) ? s.set(b, on) : undefined), { full });
    },
  };
}

const withNotes = (b: Beat) => (b.notes?.length ?? 0) > 0;
const isStringedNote = (n: Note) => n.isStringed;
const notPercussion = (n: Note) => !n.isPercussion;

// ── Digitación (anotación) ────────────────────────────────────────
const FINGER_KEYS: { key: string; finger: alphaTab.model.Fingers }[] = [
  { key: "thumb", finger: Mo.Fingers.Thumb },
  { key: "index", finger: Mo.Fingers.IndexFinger },
  { key: "middle", finger: Mo.Fingers.MiddleFinger },
  { key: "annular", finger: Mo.Fingers.AnnularFinger },
  { key: "little", finger: Mo.Fingers.LittleFinger },
  { key: "open", finger: Mo.Fingers.NoOrDead },
];

/**
 * Digitación: es una ANOTACIÓN (no cambia el sonido; como el acorde o el texto), así que
 * se permite con candado. Por eso no usa `applyToNotes`, que bloquea las pistas con
 * candado: hace snapshot → cambio → commit a mano.
 */
function editAnnotation(svc: EditorServices, c: ActionContext, notes: Note[], fn: (n: Note) => void) {
  if (!notes.length) return;
  svc.snapshot();
  notes.forEach(fn);
  svc.commit({ beat: notes[0].beat, full: c.sel.beats.length > 1 });
}

/** Edición directa de un compás (pedal), con su punto de deshacer. */
function editBars(svc: EditorServices, beat: Beat, fn: () => void) {
  svc.snapshot();
  fn();
  svc.commit({ beat });
}

export function noteActions(svc: EditorServices): EditorAction[] {
  const list: EditorAction[] = [];

  // ── Ritmo ───────────────────────────────────────────────────────
  list.push({
    id: "note.figure.64",
    label: "Garrapatea",
    keywords: "figura duración 64 sesentaicuatroava",
    effect: "notes",
    menus: [{ target: "beat", section: "edit", submenu: "Figura", order: 5 }],
    when: hasBeat,
    checked: (c) => c.sel.beat?.duration === Mo.Duration.SixtyFourth,
    run: () => svc.ops.applyToBeats((b) => (b.duration = Mo.Duration.SixtyFourth)),
  });
  list.push(
    beatToggle(svc, {
      id: "note.doubleDot",
      label: "Doble puntillo",
      keywords: "puntillo dos puntos",
      menus: onBeat("edit", undefined, 10.5),
      has: (b) => b.dots === 2,
      set: (b, on) => (b.dots = on ? 2 : 0),
    }),
  );
  for (const t of TUPLETS)
    list.push(
      beatToggle(
        svc,
        {
          id: `note.tuplet.${t.num}`,
          label: t.label,
          keywords: "grupo irregular tresillo cinquillo seisillo septillo tuplet",
          menus: onBeat("edit", "Grupo irregular", 11.5),
          has: (b) => hasTuplet(b, t.num, t.den),
          set: (b, on) => setTuplet(b, on ? t : null),
        },
        true,
      ),
    );

  // ── Alteraciones y enarmonía ────────────────────────────────────
  const spellable = (c: ActionContext) => targetNotes(c.sel, "note").filter(notPercussion);
  for (const a of ACCIDENTALS) {
    const can = (n: Note) => canSpell(chromaOf(n), a.offset);
    list.push({
      id: `note.accidental.${a.key}`,
      label: `${a.label} (${a.symbol})`,
      keywords: "alteración accidente escribir como",
      effect: "notes",
      menus: onNote("edit", "Alteración", 12.5),
      when: pitched((c) => {
        const ns = spellable(c);
        if (!ns.length) return "Selecciona una nota";
        if (ns.some(can)) return true;
        return ns.length === 1 ? `${spellName(chromaOf(ns[0]), spelledOffset(keySignatureOf(ns[0]), chromaOf(ns[0]), ns[0].accidentalMode))} no se puede escribir con ${a.symbol}` : `Ninguna nota admite ${a.symbol}`;
      }),
      checked: (c) => allHave(spellable(c).filter(can), (n) => n.accidentalMode === a.mode),
      run: (c) => {
        const on = !allHave(spellable(c).filter(can), (n) => n.accidentalMode === a.mode);
        svc.ops.applyToNotes(
          (n) => {
            if (notPercussion(n) && can(n)) n.accidentalMode = on ? a.mode : Mo.NoteAccidentalMode.Default;
          },
          { scope: "note" },
        );
      },
    });
  }
  list.push({
    id: "note.accidental.auto",
    label: "Automática (según la armadura)",
    keywords: "alteración accidente quitar",
    effect: "notes",
    menus: onNote("edit", "Alteración", 12.5),
    when: pitched((c) => (spellable(c).length ? true : "Selecciona una nota")),
    checked: (c) => allHave(spellable(c), (n) => Number.isNaN(modeOffset(n.accidentalMode))),
    run: () =>
      svc.ops.applyToNotes((n) => notPercussion(n) && (n.accidentalMode = Mo.NoteAccidentalMode.Default), {
        scope: "note",
      }),
  });
  list.push({
    id: "note.enharmonic",
    label: (c) => {
      const ns = spellable(c);
      if (ns.length !== 1) return "Enarmonía";
      const n = ns[0];
      const ch = chromaOf(n);
      const ks = keySignatureOf(n);
      const from = spelledOffset(ks, ch, n.accidentalMode);
      const to = spelledOffset(ks, ch, nextEnharmonic(ks, ch, n.accidentalMode));
      return `Enarmonía: ${spellName(ch, from)} → ${spellName(ch, to)}`;
    },
    keywords: "enarmonía enarmónico sostenido bemol escribir como",
    effect: "notes",
    menus: onNote("edit", undefined, 12.6),
    when: pitched((c) => (spellable(c).length ? true : "Selecciona una nota")),
    run: () =>
      svc.ops.applyToNotes(
        (n) => {
          if (notPercussion(n)) n.accidentalMode = nextEnharmonic(keySignatureOf(n), chromaOf(n), n.accidentalMode);
        },
        { scope: "note" },
      ),
  });

  // ── Dinámica extrema (se suman al submenú «Dinámica» de core) ──
  for (const d of [
    { label: "ppp", value: Mo.DynamicValue.PPP as number, order: 99 },
    { label: "fff", value: Mo.DynamicValue.FFF as number, order: 101 },
  ])
    list.push({
      id: `note.dynamics.${d.label}`,
      label: d.label,
      keywords: "dinámica volumen intensidad pianississimo fortississimo",
      effect: "notes",
      menus: onBeat("notation", "Dinámica", d.order),
      when: hasBeat,
      checked: (c) => (c.sel.beat?.dynamics as number | undefined) === d.value,
      run: () => svc.ops.setDynamics(d.value),
    });

  // ── Articulación ────────────────────────────────────────────────
  const A = Mo.AccentuationType;
  for (const ac of [
    { id: "note.staccato", label: "Staccato", has: (n: Note) => n.isStaccato, set: (n: Note, on: boolean) => (n.isStaccato = on) },
    ...[
      { id: "note.accent", label: "Acento", type: A.Normal },
      { id: "note.marcato", label: "Acento fuerte (marcato)", type: A.Heavy },
      { id: "note.tenuto", label: "Tenuto", type: A.Tenuto },
    ].map((x) => ({
      id: x.id,
      label: x.label,
      has: (n: Note) => n.accentuated === x.type,
      set: (n: Note, on: boolean) => (n.accentuated = on ? x.type : A.None),
    })),
  ])
    list.push(noteToggle(svc, "beat", { ...ac, keywords: "articulación", menus: onNote("notation", "Articulación", 1) }));
  list.push(
    noteToggle(svc, "note", {
      id: "note.ghost",
      label: "Nota fantasma",
      keywords: "articulación paréntesis ghost",
      menus: onNote("notation", "Articulación", 2),
      has: (n) => n.isGhost,
      set: (n, on) => (n.isGhost = on),
    }),
  );

  // ── Adornos ─────────────────────────────────────────────────────
  const G = Mo.GraceType;
  for (const g of [
    { key: "before", label: "Nota de adorno antes del pulso", type: G.BeforeBeat },
    { key: "on", label: "Nota de adorno en el pulso", type: G.OnBeat },
  ])
    list.push(
      beatToggle(
        svc,
        {
          id: `note.grace.${g.key}`,
          label: g.label,
          keywords: "adorno apoyatura acciaccatura grace",
          menus: onNote("notation", "Adornos", 1),
          when: (c) => (targetBeats(c.sel).some(withNotes) ? true : "Selecciona una nota"),
          only: withNotes,
          has: (b) => b.graceType === g.type,
          set: (b, on) => (b.graceType = on ? g.type : G.None),
        },
        true,
      ),
    );
  for (const t of [
    { key: "whole", label: "Trino (un tono)", semis: 2 },
    { key: "half", label: "Trino (un semitono)", semis: 1 },
  ])
    list.push(
      noteToggle(svc, "note", {
        id: `note.trill.${t.key}`,
        label: t.label,
        keywords: "adorno trino tr",
        menus: onNote("notation", "Adornos", 2),
        when: pitched(hasNotes("note")),
        only: notPercussion,
        has: (n) => hasTrill(n, t.semis),
        set: (n, on) => setTrill(n, on ? t.semis : null),
      }),
    );
  for (const t of TREMOLOS)
    list.push(
      beatToggle(svc, {
        id: `note.tremolo.${t.marks}`,
        label: `Trémolo (${t.label})`,
        keywords: "adorno trémolo trémolo picking redoble",
        menus: onNote("notation", "Adornos", 3),
        when: (c) => (targetBeats(c.sel).some(withNotes) ? true : "Selecciona una nota"),
        only: withNotes,
        has: (b) => tremoloMarks(b) === t.marks,
        set: (b, on) => (b.tremoloSpeed = on ? t.speed : null),
      }),
    );
  const B = Mo.BrushType;
  for (const ar of [
    { key: "arpeggioUp", label: "Arpegio hacia arriba", type: B.ArpeggioUp },
    { key: "arpeggioDown", label: "Arpegio hacia abajo", type: B.ArpeggioDown },
  ])
    list.push(
      beatToggle(svc, {
        id: `note.${ar.key}`,
        label: ar.label,
        keywords: "adorno arpegio arpeggio acorde",
        menus: onNote("notation", "Adornos", 4),
        when: pitched((c) => (targetBeats(c.sel).some(withNotes) ? true : "Selecciona una nota")),
        only: withNotes,
        has: (b) => b.brushType === ar.type,
        set: (b, on) => setBrush(b, on ? ar.type : B.None),
      }),
    );

  // ── Octava ──────────────────────────────────────────────────────
  for (const o of OTTAVAS)
    list.push(
      beatToggle(svc, {
        id: `note.ottava.${o.key}`,
        label: o.label,
        keywords: "octava ottava 8va 8vb 15ma 15mb",
        menus: onBeat("notation", "Octava"),
        when: pitched(hasBeat),
        has: (b) => b.ottava === o.value,
        set: (b, on) => (b.ottava = on ? o.value : Mo.Ottavia.Regular),
      }),
    );

  // ── Efectos de cuerda (solo en pentagramas de cuerda) ───────────
  list.push(
    noteToggle(svc, "note", {
      id: "note.letRing",
      label: "Dejar sonar",
      keywords: "let ring efecto cuerda",
      menus: onNote("notation", "Efectos", 1),
      when: stringed(hasNotes("note")),
      only: isStringedNote,
      has: (n) => n.isLetRing,
      set: (n, on) => (n.isLetRing = on),
    }),
    noteToggle(svc, "note", {
      id: "note.dead",
      label: "Nota muerta",
      keywords: "dead apagada x efecto cuerda",
      menus: onNote("notation", "Efectos", 2),
      when: stringed(hasNotes("note")),
      only: isStringedNote,
      has: (n) => n.isDead,
      set: (n, on) => (n.isDead = on),
    }),
  );
  const beatFx = (s: Omit<ToggleSpec<Beat>, "when" | "only"> & { order: number }) =>
    beatToggle(svc, {
      ...s,
      menus: onNote("notation", "Efectos", s.order),
      when: stringed((c) => (targetBeats(c.sel).some(withNotes) ? true : "Selecciona una nota")),
      only: withNotes,
    });
  list.push(
    beatFx({
      id: "note.brushDown",
      label: "Rasgueo hacia abajo",
      keywords: "rasgueo strum brush efecto cuerda",
      order: 3,
      has: (b) => b.brushType === B.BrushDown,
      set: (b, on) => setBrush(b, on ? B.BrushDown : B.None),
    }),
    beatFx({
      id: "note.brushUp",
      label: "Rasgueo hacia arriba",
      keywords: "rasgueo strum brush efecto cuerda",
      order: 3,
      has: (b) => b.brushType === B.BrushUp,
      set: (b, on) => setBrush(b, on ? B.BrushUp : B.None),
    }),
    beatFx({
      id: "note.pickDown",
      label: "Púa hacia abajo",
      keywords: "golpe de púa pick stroke efecto cuerda",
      order: 4,
      has: (b) => b.pickStroke === Mo.PickStroke.Down,
      set: (b, on) => (b.pickStroke = on ? Mo.PickStroke.Down : Mo.PickStroke.None),
    }),
    beatFx({
      id: "note.pickUp",
      label: "Púa hacia arriba",
      keywords: "golpe de púa pick stroke efecto cuerda",
      order: 4,
      has: (b) => b.pickStroke === Mo.PickStroke.Up,
      set: (b, on) => (b.pickStroke = on ? Mo.PickStroke.Up : Mo.PickStroke.None),
    }),
    beatFx({
      id: "note.tap",
      label: "Tapping",
      keywords: "tap efecto cuerda",
      order: 5,
      has: (b) => b.tap,
      set: (b, on) => (b.tap = on),
    }),
    beatFx({
      id: "note.slap",
      label: "Slap",
      keywords: "slap bajo efecto cuerda",
      order: 5,
      has: (b) => b.slap,
      set: (b, on) => (b.slap = on),
    }),
    beatFx({
      id: "note.pop",
      label: "Pop",
      keywords: "pop bajo efecto cuerda",
      order: 5,
      has: (b) => b.pop,
      set: (b, on) => (b.pop = on),
    }),
  );
  for (const h of HARMONICS)
    list.push(
      noteToggle(svc, "note", {
        id: `note.harmonic.${h.key}`,
        label: h.label,
        keywords: "armónico harmonic efecto cuerda",
        menus: onNote("notation", "Armónico"),
        when: stringed(hasNotes("note")),
        only: isStringedNote,
        has: (n) => n.harmonicType === h.type,
        set: (n, on) => setHarmonic(n, on ? h.type : Mo.HarmonicType.None),
      }),
    );

  // ── Teclado: pedal de sustain ───────────────────────────────────
  for (const p of [
    { kind: "down" as const, label: "Pisar el pedal aquí", keywords: "pedal sustain ped pisar" },
    { kind: "up" as const, label: "Soltar el pedal aquí", keywords: "pedal sustain soltar levantar *" },
  ])
    list.push({
      id: `note.pedal.${p.kind}`,
      label: p.label,
      keywords: p.keywords,
      effect: "notes",
      menus: [{ target: "beat", section: "notation", submenu: "Pedal" }],
      when: keyboard(hasBeat),
      checked: (c) => !!c.sel.beat && pedalKindAt(c.sel.beat) === p.kind,
      run: (c) => {
        const b = c.sel.beat;
        if (!b) return;
        const on = pedalKindAt(b) !== p.kind;
        editBars(svc, b, () => setPedalAtBeat(b, on ? p.kind : null));
      },
    });
  list.push({
    id: "note.pedal.range",
    label: "Pedal en la selección",
    keywords: "pedal sustain pisar soltar",
    effect: "notes",
    menus: [{ target: "selection", section: "notation", submenu: "Pedal" }],
    when: keyboard((c) => (c.sel.beats.length > 1 ? true : "Selecciona varias posiciones")),
    run: (c) => {
      const bs = c.sel.beats;
      if (bs.length < 2) return;
      editBars(svc, bs[0], () => setPedalRange(bs[0], bs[bs.length - 1]));
    },
  });

  // ── Digitación (anotación: se permite con candado) ─────────────
  for (const hand of ["left", "right"] as const) {
    const prop = hand === "left" ? "leftHandFinger" : "rightHandFinger";
    const submenu = hand === "left" ? "Digitación (mano izquierda)" : "Digitación (mano derecha)";
    for (const fk of FINGER_KEYS) {
      const opt = (c: ActionContext) =>
        fingerOptions(hand, usesPianoFingering(anyBeat(c))).find((o) => o.finger === fk.finger) ?? null;
      list.push({
        id: `note.finger.${hand}.${fk.key}`,
        label: (c) => opt(c)?.label ?? fk.key,
        keywords: "digitación dedo dedos fingering",
        effect: "annotation",
        menus: onNote("annotate", submenu, 5),
        when: (c) => (isPercussionBeat(anyBeat(c)) || !opt(c) ? false : hasNotes("note")(c)),
        checked: (c) => allHave(targetNotes(c.sel, "note"), (n) => n[prop] === fk.finger),
        run: (c) => {
          const ns = targetNotes(c.sel, "note");
          const on = !allHave(ns, (n) => n[prop] === fk.finger);
          editAnnotation(svc, c, ns, (n) => (n[prop] = on ? fk.finger : Mo.Fingers.Unknown));
        },
      });
    }
  }
  list.push({
    id: "note.finger.clear",
    label: "Quitar digitación",
    keywords: "digitación dedo borrar",
    effect: "annotation",
    menus: onNote("annotate", undefined, 6),
    when: (c) => (targetNotes(c.sel, "note").some((n) => n.isFingering) ? true : false),
    run: (c) =>
      editAnnotation(svc, c, targetNotes(c.sel, "note"), (n) => {
        n.leftHandFinger = Mo.Fingers.Unknown;
        n.rightHandFinger = Mo.Fingers.Unknown;
      }),
  });

  return list;
}

/** Acciones por servicio (la sección del panel las reutiliza sin recrearlas). */
const cache = new WeakMap<EditorServices, Map<string, EditorAction>>();
export function noteActionsById(svc: EditorServices): Map<string, EditorAction> {
  let m = cache.get(svc);
  if (!m) {
    m = new Map(noteActions(svc).map((a) => [a.id, a]));
    cache.set(svc, m);
  }
  return m;
}
