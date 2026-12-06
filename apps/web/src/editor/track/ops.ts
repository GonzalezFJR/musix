// Operaciones puras sobre el modelo de AlphaTab para la pestaña «Pista» (P1):
// organizar pistas (añadir, duplicar, eliminar, mover), afinación y cejilla, qué se ve
// y navegación entre pistas. Sin React ni DOM: se prueban con vitest (ops.test.ts).
//
// Convenciones del modelo (ver docs/FORK.md):
// - `staff.stringTuning.tunings[0]` es la cuerda MÁS AGUDA; `note.string` 1 es la MÁS GRAVE.
// - `note.fret` es relativo a la cejilla: suena `fret + capo + afinación(cuerda)`.
// - Los elementos nuevos llevan ids por encima del máximo (el contador interno de
//   AlphaTab no se adelanta al deserializar y los ids colisionarían).
import * as alphaTab from "@coderline/alphatab";

import { gmName } from "../../lib/gm";
import { planSequence } from "../../instruments/stringLogic/fingering";
import {
  MAX_FRET,
  TUNINGS,
  findTuningPreset,
  stringStartFor,
  type FrettedKind,
} from "../../instruments/stringLogic/tunings";
import type { SequenceStep } from "../../instruments/types";
import type { Beat, Note, Score, Track } from "../types";

type Staff = alphaTab.model.Staff;
const M = alphaTab.model;

/** Canal MIDI reservado para la percusión (el 10 en numeración humana). */
export const PERCUSSION_CHANNEL = 9;

// ── Ids ────────────────────────────────────────────────────────────
export interface IdCounters {
  bar: number;
  voice: number;
  beat: number;
  note: number;
}

/** Siguiente id libre de cada tipo (máximo existente + 1). */
export function nextIds(score: Score): IdCounters {
  const m = { bar: -1, voice: -1, beat: -1, note: -1 };
  for (const t of score.tracks)
    for (const st of t.staves)
      for (const b of st.bars) {
        if (b.id > m.bar) m.bar = b.id;
        for (const v of b.voices) {
          if (v.id > m.voice) m.voice = v.id;
          for (const bt of v.beats) {
            if (bt.id > m.beat) m.beat = bt.id;
            for (const n of bt.notes) if (n.id > m.note) m.note = n.id;
          }
        }
      }
  return { bar: m.bar + 1, voice: m.voice + 1, beat: m.beat + 1, note: m.note + 1 };
}

/** Da ids nuevos (desde `ids`, que avanza) a todos los elementos de la pista. */
function renumber(track: Track, ids: IdCounters) {
  for (const st of track.staves)
    for (const b of st.bars) {
      b.id = ids.bar++;
      for (const v of b.voices) {
        v.id = ids.voice++;
        for (const bt of v.beats) {
          bt.id = ids.beat++;
          for (const n of bt.notes) n.id = ids.note++;
        }
      }
    }
}

// ── Canales MIDI ───────────────────────────────────────────────────
/**
 * Dos canales libres para una pista nueva (principal y secundario). El 9 queda para la
 * percusión. Si no quedan dos libres, se repite el que haya; si no queda ninguno, se
 * comparte el menos usado (más de 15 pistas melódicas: no hay otra).
 */
export function freeChannels(score: Score, percussion = false): [number, number] {
  if (percussion) return [PERCUSSION_CHANNEL, PERCUSSION_CHANNEL];
  const uses = new Map<number, number>();
  for (const t of score.tracks) {
    for (const c of new Set([t.playbackInfo.primaryChannel, t.playbackInfo.secondaryChannel]))
      uses.set(c, (uses.get(c) ?? 0) + 1);
  }
  const melodic = Array.from({ length: 16 }, (_, i) => i).filter((c) => c !== PERCUSSION_CHANNEL);
  const free = melodic.filter((c) => !uses.has(c));
  if (free.length >= 2) return [free[0], free[1]];
  if (free.length === 1) return [free[0], free[0]];
  const least = [...melodic].sort((a, b) => (uses.get(a) ?? 0) - (uses.get(b) ?? 0) || a - b)[0];
  return [least, least];
}

// ── Instrumento de una pista nueva ─────────────────────────────────
export interface InstrumentDefaults {
  clef: alphaTab.model.Clef;
  /** Afinación (MIDI, [0] = la más aguda) si es de cuerda con trastes; vacía si no. */
  tuning: number[];
  /** Transposición de la escritura (la guitarra y el bajo se escriben una octava arriba). */
  displayTranspositionPitch: number;
  kind: FrettedKind | null;
}

/** Programas GM que se escriben en clave de fa. */
const BASS_CLEF = new Set([32, 33, 34, 35, 36, 37, 38, 39, 42, 43, 57, 58, 67, 70]);

/** Clave, afinación y transposición razonables para un programa GM. */
export function instrumentDefaults(program: number): InstrumentDefaults {
  const kind: FrettedKind | null =
    program >= 24 && program <= 31 ? "guitar" : program >= 32 && program <= 37 ? "bass" : program === 105 ? "banjo" : null;
  const tuning = kind ? [...TUNINGS[kind][0].notes] : [];
  const clef = BASS_CLEF.has(program) ? M.Clef.F4 : program === 41 ? M.Clef.C3 : M.Clef.G2;
  // Guitarra, bajo y contrabajo suenan una octava por debajo de lo escrito.
  const displayTranspositionPitch = kind === "guitar" || kind === "bass" || program === 43 ? -12 : 0;
  return { clef, tuning, displayTranspositionPitch, kind };
}

export interface NewTrackOptions {
  name?: string;
  /** Programa General MIDI (0–127). */
  program: number;
}

/**
 * Pista vacía con un compás por cada `masterBar` (un silencio de redonda en cada uno,
 * que AlphaTab dibuja como silencio de compás completo). La armadura de cada compás se
 * toma de la primera pista (la tonalidad de ese momento de la canción). No se añade a la
 * partitura: ver `insertTrack`.
 */
export function createEmptyTrack(score: Score, opts: NewTrackOptions, ids: IdCounters = nextIds(score)): Track {
  const program = Math.max(0, Math.min(127, opts.program | 0));
  const def = instrumentDefaults(program);
  const track = new M.Track();
  track.name = (opts.name ?? "").trim() || gmName(program);
  track.shortName = track.name.slice(0, 10);
  track.playbackInfo.program = program;
  track.playbackInfo.volume = 15;
  track.playbackInfo.balance = 8;
  const [p, s] = freeChannels(score);
  track.playbackInfo.primaryChannel = p;
  track.playbackInfo.secondaryChannel = s;
  const staff = new M.Staff();
  staff.stringTuning.tunings = [...def.tuning];
  if (def.kind) staff.stringTuning.name = TUNINGS[def.kind][0].label;
  staff.showTablature = def.tuning.length > 0;
  staff.showStandardNotation = true;
  staff.displayTranspositionPitch = def.displayTranspositionPitch;
  track.addStaff(staff);
  const ref = score.tracks[0]?.staves[0]?.bars ?? [];
  for (let i = 0; i < score.masterBars.length; i++) {
    const bar = new M.Bar();
    bar.id = ids.bar++;
    bar.clef = def.clef;
    bar.clefOttava = M.Ottavia.Regular;
    const r = ref[i] ?? ref[ref.length - 1];
    if (r) {
      bar.keySignature = r.keySignature;
      bar.keySignatureType = r.keySignatureType;
    }
    const voice = new M.Voice();
    voice.id = ids.voice++;
    const beat = new M.Beat();
    beat.id = ids.beat++;
    beat.duration = M.Duration.Whole;
    voice.addBeat(beat);
    bar.addVoice(voice);
    staff.addBar(bar);
  }
  return track;
}

// ── Organizar pistas ───────────────────────────────────────────────
/** Reindexado viejo → nuevo (o null si se borró), para `svc.tracksChanged`. */
export type TrackMap = (oldIndex: number) => number | null;

function reindex(score: Score) {
  score.tracks.forEach((t, i) => {
    t.index = i;
    t.score = score;
  });
}

/** Inserta `track` en la posición `at` (por defecto, al final). */
export function insertTrack(score: Score, track: Track, at = score.tracks.length): TrackMap {
  const pos = Math.max(0, Math.min(score.tracks.length, at));
  score.tracks.splice(pos, 0, track);
  reindex(score);
  return (i) => (i >= pos ? i + 1 : i);
}

/**
 * Copia de la pista `index`, debajo de ella: mismas notas, afinación e instrumento, con
 * ids nuevos y canales MIDI propios. Devuelve el reindexado.
 */
export function duplicateTrack(score: Score, index: number, settings?: alphaTab.Settings): TrackMap {
  const src = score.tracks[index];
  if (!src) return (i) => i;
  const ids = nextIds(score);
  // Copia profunda por JSON (igual que el deshacer): referencias internas (ligaduras,
  // acordes…) quedan dentro de la copia.
  const clone = M.JsonConverter.jsonToScore(M.JsonConverter.scoreToJson(score), settings).tracks[index];
  renumber(clone, ids);
  clone.name = `${src.name || `Pista ${index + 1}`} (copia)`;
  clone.shortName = clone.name.slice(0, 10);
  const perc = clone.staves.some((s) => s.isPercussion);
  const [p, s] = freeChannels(score, perc);
  clone.playbackInfo.primaryChannel = p;
  clone.playbackInfo.secondaryChannel = s;
  clone.playbackInfo.isMute = false;
  clone.playbackInfo.isSolo = false;
  return insertTrack(score, clone, index + 1);
}

/** Quita la pista `index`. Nunca la última que queda (devuelve null). */
export function removeTrack(score: Score, index: number): TrackMap | null {
  if (score.tracks.length <= 1 || !score.tracks[index]) return null;
  score.tracks.splice(index, 1);
  reindex(score);
  return (i) => (i === index ? null : i > index ? i - 1 : i);
}

/** Mueve la pista `index` una posición (−1 arriba, +1 abajo). null si no se puede. */
export function moveTrack(score: Score, index: number, delta: -1 | 1): TrackMap | null {
  const to = index + delta;
  if (!score.tracks[index] || to < 0 || to >= score.tracks.length) return null;
  const [t] = score.tracks.splice(index, 1);
  score.tracks.splice(to, 0, t);
  reindex(score);
  return (i) => (i === index ? to : i === to ? index : i);
}

// ── Afinación y cejilla ────────────────────────────────────────────
/** La pista tiene algún pentagrama de cuerda (con afinación y sin percusión). */
export const isStringTrack = (t: Track | null | undefined) =>
  !!t && t.staves.some((s) => s.isStringed && !s.isPercussion);

/** Pentagramas de cuerda de la pista. */
export const stringStaves = (t: Track) => t.staves.filter((s) => s.isStringed && !s.isPercussion);

/** Altura (MIDI, sin transposición de la pista) de una nota de cuerda. */
const pitchOf = (n: Note, tuning: number[], capo: number) => n.fret + capo + tuning[tuning.length - n.string];

/** Instrumento de una afinación (para el último traste y el bordón del banjo). */
export function kindOfTuning(tuning: number[]): FrettedKind | null {
  return findTuningPreset(tuning)?.kind ?? null;
}

export interface RetuneOptions {
  tuning: number[];
  capo: number;
  /**
   * true: cada nota conserva su sonido y se recalculan cuerda y traste.
   * false: se conservan cuerda y traste (cambia el sonido). Si cambia el número de
   * cuerdas se recalcula siempre.
   */
  keepPitches: boolean;
  /** Nombre de la afinación (se guarda en el fichero). */
  name?: string;
}

export interface RetuneResult {
  /** Notas que cambiaron de cuerda o traste. */
  moved: number;
  /** Notas que no caben en el instrumento con la afinación nueva (se quedan como estaban). */
  unplaced: number;
}

function* notesOf(staff: Staff) {
  for (const bar of staff.bars) for (const v of bar.voices) for (const b of v.beats) for (const n of b.notes) yield n;
}

/**
 * Cambia afinación y cejilla de un pentagrama de cuerda. Con `keepPitches`, la digitación
 * nueva sale del planificador de los instrumentos animados (`planSequence`): toda la pieza
 * de una vez, buscando posiciones cómodas y pocos saltos.
 */
export function retuneStaff(staff: Staff, opts: RetuneOptions): RetuneResult {
  const oldTuning = [...staff.tuning];
  const oldCapo = staff.capo;
  const tuning = opts.tuning.map((x) => Math.round(x));
  const capo = Math.max(0, Math.round(opts.capo));
  const n = tuning.length;
  const res: RetuneResult = { moved: 0, unplaced: 0 };
  const recalc = (opts.keepPitches || n !== oldTuning.length) && oldTuning.length > 0;

  if (recalc) {
    // Pasos de la secuencia: los beats que suenan a la vez (aunque sean de voces
    // distintas) van juntos, en orden de compás y de tiempo.
    const groups = new Map<string, { bar: number; start: number; notes: Note[] }>();
    for (const bar of staff.bars)
      for (const v of bar.voices)
        for (const b of v.beats)
          for (const note of b.notes) {
            if ((note.isTieDestination && note.tieOrigin) || note.string < 1 || note.string > oldTuning.length) continue;
            const key = `${bar.index}:${b.playbackStart}`;
            let g = groups.get(key);
            if (!g) groups.set(key, (g = { bar: bar.index, start: b.playbackStart, notes: [] }));
            g.notes.push(note);
          }
    const ordered = [...groups.values()].sort((a, b) => a.bar - b.bar || a.start - b.start);
    const midiOf = new Map<Note, number>();
    for (const g of ordered) for (const note of g.notes) midiOf.set(note, pitchOf(note, oldTuning, oldCapo));
    const sequence: SequenceStep[] = ordered.map((g, i) => ({
      attack: i,
      bar: g.bar,
      notes: g.notes.map((note) => ({ midi: midiOf.get(note)!, source: 0 })),
    }));
    const kind = kindOfTuning(tuning);
    const maxFret = kind ? MAX_FRET[kind] : 24;
    const plan = planSequence(sequence, tuning, capo, { maxFret, stringStartFret: stringStartFor(tuning) });

    const assign = (note: Note, s: number, realFret: number) => {
      // s: 1 = la más aguda (planificador) → modelo: 1 = la más grave.
      const string = n - s + 1;
      const fret = realFret - capo;
      if (string !== note.string || fret !== note.fret) res.moved++;
      note.string = string;
      note.fret = fret;
    };
    ordered.forEach((g, i) => {
      const picks = [...(plan.get(i) ?? [])];
      const used = new Set<number>();
      const left: Note[] = [];
      for (const note of g.notes) {
        const midi = midiOf.get(note)!;
        const k = picks.findIndex((q) => q.midi === midi && !used.has(q.string));
        if (k >= 0) {
          used.add(picks[k].string);
          assign(note, picks[k].string, picks[k].fret);
          picks.splice(k, 1);
        } else left.push(note);
      }
      // Lo que el plan no colocó: la cuerda libre con el traste más bajo posible;
      // si no hay cuerda libre, cualquiera que la alcance.
      for (const note of left) {
        const midi = midiOf.get(note)!;
        const cands = tuning
          .map((open, i) => ({ s: i + 1, f: midi - open }))
          .filter((c) => c.f >= capo)
          .sort((a, b) => a.f - b.f);
        const c = cands.find((x) => !used.has(x.s)) ?? cands[0];
        if (c) {
          used.add(c.s);
          assign(note, c.s, c.f);
        } else {
          res.unplaced++;
          if (note.string > n) note.string = n;
        }
      }
    });
  }

  staff.stringTuning.tunings = tuning;
  staff.stringTuning.name = opts.name ?? findTuningPreset(tuning)?.preset.label ?? "";
  staff.stringTuning.isStandard = false;
  staff.capo = capo;

  // Notas ligadas: la misma cuerda y traste que su origen (en orden de tiempo).
  for (const note of notesOf(staff)) {
    const o = note.isTieDestination ? note.tieOrigin : null;
    if (o) {
      if (o.string !== note.string || o.fret !== note.fret) res.moved += recalc ? 1 : 0;
      note.string = o.string;
      note.fret = o.fret;
    } else if (note.string > n) {
      note.string = n;
    }
  }
  return res;
}

/** Afinación y cejilla de toda la pista (todos sus pentagramas de cuerda). */
export function retuneTrack(track: Track, opts: RetuneOptions): RetuneResult {
  const out: RetuneResult = { moved: 0, unplaced: 0 };
  for (const st of stringStaves(track)) {
    const r = retuneStaff(st, opts);
    out.moved += r.moved;
    out.unplaced += r.unplaced;
  }
  return out;
}

/** Cuántas notas de la pista no tendrían sitio con esta afinación (sin tocar nada). */
export function previewRetune(track: Track, opts: RetuneOptions, settings?: alphaTab.Settings): RetuneResult {
  const copy = M.JsonConverter.jsonToScore(M.JsonConverter.scoreToJson(track.score), settings).tracks[track.index];
  return retuneTrack(copy, opts);
}

// ── Qué se ve ──────────────────────────────────────────────────────
export type ViewFlag = "showStandardNotation" | "showTablature" | "showSlash";
export const VIEW_FLAGS: { flag: ViewFlag; label: string; desc: string }[] = [
  { flag: "showStandardNotation", label: "Pentagrama", desc: "Notación estándar" },
  { flag: "showTablature", label: "Tablatura", desc: "Cuerdas y trastes (solo instrumentos de cuerda)" },
  { flag: "showSlash", label: "Barras", desc: "Notación rítmica con barras (slash)" },
];

/** Se puede cambiar `flag`: no deja el pentagrama sin nada que mostrar; tab solo en cuerda. */
export function canToggleView(staff: Staff, flag: ViewFlag): true | string {
  if (flag === "showTablature" && !staff.isStringed) return "Solo en instrumentos de cuerda";
  if (!staff[flag]) return true;
  const others = VIEW_FLAGS.filter((f) => f.flag !== flag && staff[f.flag] && (f.flag !== "showTablature" || staff.isStringed));
  return others.length > 0 || staff.showNumbered ? true : "Tiene que verse al menos una notación";
}

/** Conmuta una vista del pentagrama si se puede. Devuelve si cambió. */
export function toggleView(staff: Staff, flag: ViewFlag): boolean {
  if (canToggleView(staff, flag) !== true) return false;
  staff[flag] = !staff[flag];
  return true;
}

// ── Navegación ─────────────────────────────────────────────────────
/**
 * Primer beat del mismo compás (y voz, si existe) en la pista vecina que se pueda
 * seleccionar (`ok`: visible y sin candado), en la dirección `dir`.
 */
export function neighborTrackBeat(score: Score, beat: Beat, dir: -1 | 1, ok: (trackIndex: number) => boolean): Beat | null {
  const bar = beat.voice?.bar;
  const from = bar?.staff?.track?.index;
  if (!bar || from == null) return null;
  for (let i = from + dir; i >= 0 && i < score.tracks.length; i += dir) {
    if (!ok(i)) continue;
    const st = score.tracks[i].staves[0];
    const b = st?.bars[Math.min(bar.index, st.bars.length - 1)];
    const v = b?.voices[beat.voice.index] ?? b?.voices[0];
    const target = v?.beats[0];
    if (target) return target;
  }
  return null;
}
