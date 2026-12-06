// Del reproductor de AlphaTab a «qué suena ahora» para cada instrumento.
//
// No dependemos de qué pistas estén dibujadas: la posición (tick de reproducción, con
// repeticiones y saltos) se traduce a compás + desplazamiento con la tabla de ticks
// (api.tickCache.masterBars) y los beats se buscan directamente en el modelo.
import type * as alphaTab from "@coderline/alphatab";

import { chordDisplay, parseChordId, type ChordNotation } from "../lib/chords";
import { scaleAt, scaleDisplay, type ScaleAssignment } from "../lib/scales";
import { chordPitchClasses, parseChordName, scalePitchClasses } from "./theory";
import type {
  ActiveNote,
  ChordInfo,
  InstrumentFrame,
  NoteSource,
  ScaleInfo,
  SequenceStep,
  SourceSequence,
  TrackStringInfo,
  TrackSummary,
  VisualizerConfig,
} from "./types";

type Score = alphaTab.model.Score;
type Beat = alphaTab.model.Beat;
type Staff = alphaTab.model.Staff;
type TickLookup = alphaTab.midi.MasterBarTickLookup;

/** Posición en el modelo: compás (índice) y desplazamiento en ticks dentro de él. */
export interface ScorePosition {
  bar: number;
  offset: number;
}

/** Tick de reproducción → compás + desplazamiento (búsqueda binaria en la tabla de ticks). */
export function positionAtTick(masterBars: readonly TickLookup[], tick: number): ScorePosition | null {
  if (!masterBars.length) return null;
  let lo = 0;
  let hi = masterBars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (masterBars[mid].start <= tick) lo = mid;
    else hi = mid - 1;
  }
  const m = masterBars[lo];
  return { bar: m.masterBar.index, offset: Math.max(0, tick - m.start) };
}

/** Beats que suenan en `pos` para una fuente (todas sus voces/pentagramas). */
export function beatsForSource(score: Score, src: NoteSource, pos: ScorePosition): Beat[] {
  const track = score.tracks[src.track];
  if (!track) return [];
  const out: Beat[] = [];
  track.staves.forEach((staff, si) => {
    if (src.staff != null && src.staff !== si) return;
    const bar = staff.bars[pos.bar];
    if (!bar) return;
    bar.voices.forEach((voice, vi) => {
      if (src.voice != null && src.voice !== vi) return;
      for (const b of voice.beats) {
        if (b.playbackStart <= pos.offset && pos.offset < b.playbackStart + b.playbackDuration) {
          out.push(b);
          break;
        }
      }
    });
  });
  return out;
}

/**
 * Cuerda en la convención de los instrumentos (1 = la más aguda = tuning[0]). En el
 * modelo de AlphaTab es al revés: note.string 1 es la más grave.
 */
export const tabString = (staff: Staff, modelString: number) => staff.tuning.length - modelString + 1;

export function stringInfo(staff: Staff | undefined): TrackStringInfo | null {
  if (!staff || staff.isPercussion || !staff.tuning?.length) return null;
  return { tuning: [...staff.tuning], capo: staff.capo ?? 0 };
}

/** Paleta por defecto de las pistas (por índice), la misma del panel de pistas. */
export const TRACK_PALETTE = [
  "#2dd4bf", "#a78bfa", "#f472b6", "#fbbf24", "#60a5fa",
  "#34d399", "#f87171", "#c084fc", "#fb923c", "#4ade80",
];
export const trackColor = (colors: Record<number, string>, i: number) =>
  colors[i] ?? TRACK_PALETTE[i % TRACK_PALETTE.length];

function* allNotes(score: Score, src: NoteSource) {
  const track = score.tracks[src.track];
  if (!track) return;
  for (const [si, staff] of track.staves.entries()) {
    if (src.staff != null && src.staff !== si) continue;
    for (const bar of staff.bars)
      for (const [vi, voice] of bar.voices.entries()) {
        if (src.voice != null && src.voice !== vi) continue;
        for (const beat of voice.beats) for (const n of beat.notes) yield n;
      }
  }
}

/** Rango de alturas (MIDI que suena) de unas fuentes en toda la pieza. */
export function sourcesRange(score: Score, sources: NoteSource[]): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const src of sources)
    for (const n of allNotes(score, src)) {
      if (n.isDead || n.isPercussion) continue;
      min = Math.min(min, n.realValue);
      max = Math.max(max, n.realValue);
    }
  return min <= max ? { min, max } : null;
}

export function summarizeTracks(score: Score, colors: Record<number, string>): TrackSummary[] {
  return score.tracks.map((t, i) => ({
    index: i,
    name: t.name || `Pista ${i + 1}`,
    program: t.playbackInfo?.program ?? 0,
    staffCount: t.staves.length,
    isPercussion: t.staves.some((s) => s.isPercussion),
    strings: stringInfo(t.staves[0]),
    range: sourcesRange(score, [{ track: i }]),
    color: trackColor(colors, i),
  }));
}

// ── Acordes ─────────────────────────────────────────────────────
function chordInfoOf(beat: Beat, notation: ChordNotation): ChordInfo | null {
  const id = beat.chordId;
  if (!id) return null;
  const spec = parseChordId(id);
  const chord = beat.voice.bar.staff.chords?.get(id) ?? null;
  let name = "";
  let root: number | null = null;
  let pitchClasses: number[] = [];
  if (spec?.kind === "known") {
    name = chordDisplay(id, notation);
    root = spec.root;
    pitchClasses = chordPitchClasses(spec.root, spec.quality);
  } else {
    name = chord?.name || (spec?.kind === "custom" ? spec.text : id);
    const parsed = parseChordName(name);
    if (parsed) {
      root = parsed.root;
      pitchClasses = chordPitchClasses(parsed.root, parsed.quality);
    }
  }
  if (!name) return null;
  const info: ChordInfo = { name, root, pitchClasses };
  if (chord && chord.strings?.some((s) => s >= 0)) {
    info.diagram = { strings: [...chord.strings], firstFret: chord.firstFret, barreFrets: [...chord.barreFrets] };
  }
  return info;
}

/**
 * Acorde vigente en `pos` en una pista: el último beat con acorde en o antes de la
 * posición (los acordes valen hasta el siguiente). Busca como mucho 64 compases atrás.
 */
export function chordAt(score: Score, track: number, pos: ScorePosition, notation: ChordNotation): ChordInfo | null {
  const t = score.tracks[track];
  if (!t) return null;
  for (let bar = pos.bar; bar >= 0 && bar > pos.bar - 64; bar--) {
    let best: Beat | null = null;
    for (const staff of t.staves) {
      const b = staff.bars[bar];
      if (!b) continue;
      for (const voice of b.voices)
        for (const beat of voice.beats) {
          if (!beat.chordId) continue;
          if (bar === pos.bar && beat.playbackStart > pos.offset) continue;
          if (!best || beat.playbackStart > best.playbackStart) best = beat;
        }
    }
    if (best) return chordInfoOf(best, notation);
  }
  return null;
}

export function trackHasChords(score: Score, track: number): boolean {
  const t = score.tracks[track];
  return !!t?.staves.some((s) => s.bars.some((b) => b.voices.some((v) => v.beats.some((x) => !!x.chordId))));
}

/** Pista de la que se leen los acordes: la propia si tiene; si no, la primera que tenga. */
export function chordTrackFor(score: Score, track: number): number | null {
  if (trackHasChords(score, track)) return track;
  const other = score.tracks.findIndex((_, i) => trackHasChords(score, i));
  return other >= 0 ? other : null;
}

export function scaleInfoAt(list: ScaleAssignment[], bar: number, notation: ChordNotation): ScaleInfo | null {
  const a = scaleAt(list, bar);
  if (!a) return null;
  return {
    tonic: a.tonic,
    pitchClasses: scalePitchClasses(a.tonic, a.mode),
    name: scaleDisplay(a.tonic, a.mode, notation, { full: true }),
  };
}

// ── Frame de un instrumento ─────────────────────────────────────
export interface FrameContext {
  score: Score;
  pos: ScorePosition | null;
  /** Si se da (edición con beat seleccionado y en pausa), manda sobre `pos` en su pista. */
  editBeat: Beat | null;
  playing: boolean;
  notation: ChordNotation;
  trackColors: Record<number, string>;
  scales: ScaleAssignment[];
  /** Caché por configuración (rangos, pista de acordes); se vacía al editar. */
  cache: Map<string, { range: { min: number; max: number } | null; chordTrack: number | null; sequence: SourceSequence }>;
}

function handFor(src: NoteSource, staffIndex: number, staffCount: number, midi: number): ActiveNote["hand"] {
  if (src.hand) return src.splitBelow != null && midi < src.splitBelow ? "left" : src.hand;
  if (src.splitBelow != null) return midi < src.splitBelow ? "left" : "right";
  if (staffCount >= 2) return staffIndex === 0 ? "right" : "left";
  return "right";
}

export function buildFrame(config: VisualizerConfig, ctx: FrameContext): InstrumentFrame {
  const { score } = ctx;
  const key = `${config.id}|${JSON.stringify(config.sources)}`;
  let cached = ctx.cache.get(key);
  if (!cached) {
    const first = config.sources[0];
    cached = {
      range: sourcesRange(score, config.sources),
      chordTrack: first ? chordTrackFor(score, first.track) : null,
      sequence: sourceSequence(score, config.sources),
    };
    ctx.cache.set(key, cached);
  }

  // Posición efectiva: la del beat seleccionado (si es de una de las pistas) o la del reproductor.
  let pos = ctx.pos;
  const edit = ctx.editBeat;
  if (edit && !ctx.playing && config.sources.some((s) => s.track === edit.voice.bar.staff.track.index)) {
    pos = { bar: edit.voice.bar.index, offset: edit.playbackStart };
  }

  const notes: ActiveNote[] = [];
  if (pos) {
    config.sources.forEach((src, si) => {
      const track = score.tracks[src.track];
      if (!track) return;
      for (const beat of beatsForSource(score, src, pos!)) {
        if (beat.isRest) continue;
        const staff = beat.voice.bar.staff;
        for (const n of beat.notes) {
          const stringed = !!staff.tuning?.length && !staff.isPercussion;
          const finger = n.leftHandFinger >= 0 ? n.leftHandFinger : n.rightHandFinger >= 0 ? n.rightHandFinger : undefined;
          notes.push({
            midi: n.realValue,
            string: stringed ? tabString(staff, n.string) : undefined,
            fret: stringed ? n.fret : undefined,
            finger,
            hand: config.kind === "piano" ? handFor(src, staff.index, track.staves.length, n.realValue) : undefined,
            source: si,
            color: trackColor(ctx.trackColors, src.track),
            attack: beat.id,
            tied: n.isTieDestination,
            dead: n.isDead,
            ghost: n.isGhost,
          });
        }
      }
    });
  }

  const first = config.sources[0];
  return {
    notes,
    chord: pos && cached.chordTrack != null ? chordAt(score, cached.chordTrack, pos, ctx.notation) : null,
    scale: pos ? scaleInfoAt(ctx.scales, pos.bar, ctx.notation) : null,
    playing: ctx.playing,
    trackStrings: first ? stringInfo(score.tracks[first.track]?.staves[first.staff ?? 0]) : null,
    sourceRange: cached.range,
    sequence: cached.sequence,
  };
}

/** Música de unas fuentes en orden de partitura (por compás y posición), sin silencios. */
export function sourceSequence(score: Score, sources: NoteSource[]): SourceSequence {
  const steps: (SequenceStep & { at: number })[] = [];
  sources.forEach((src, si) => {
    const track = score.tracks[src.track];
    if (!track) return;
    track.staves.forEach((staff, sti) => {
      if (src.staff != null && src.staff !== sti) return;
      const stringed = !!staff.tuning?.length && !staff.isPercussion;
      staff.bars.forEach((bar) =>
        bar.voices.forEach((voice, vi) => {
          if (src.voice != null && src.voice !== vi) return;
          for (const b of voice.beats) {
            if (b.isRest || !b.notes.length) continue;
            steps.push({
              attack: b.id,
              bar: bar.index,
              at: b.playbackStart,
              notes: b.notes
                .filter((n) => !n.isDead)
                .map((n) => ({
                  midi: n.realValue,
                  string: stringed ? tabString(staff, n.string) : undefined,
                  fret: stringed ? n.fret : undefined,
                  source: si,
                })),
            });
          }
        }),
      );
    });
  });
  steps.sort((a, b) => a.bar - b.bar || a.at - b.at);
  return steps.map(({ at: _at, ...s }) => s);
}

/** Clave estable de un frame: evita re-renderizar si no cambió lo que suena. */
export function frameKey(f: InstrumentFrame): string {
  return (
    f.notes.map((n) => `${n.attack}.${n.midi}.${n.string ?? ""}.${n.fret ?? ""}.${n.hand ?? ""}.${n.color}`).join(",") +
    `|${f.chord?.name ?? ""}|${f.scale?.name ?? ""}|${f.playing ? 1 : 0}|${f.trackStrings?.capo ?? ""}`
  );
}

/** Capas de anotación con datos en la partitura para una configuración. */
export function availableAnnotations(
  score: Score,
  config: VisualizerConfig,
  scales: ScaleAssignment[],
): import("./types").AnnotationLayer[] {
  const out: import("./types").AnnotationLayer[] = ["names"];
  const first = config.sources[0];
  if (!first) return out;
  let fingers = false;
  for (const src of config.sources) {
    for (const n of allNotes(score, src)) {
      if (n.leftHandFinger >= 0 || n.rightHandFinger >= 0) {
        fingers = true;
        break;
      }
    }
    if (fingers) break;
  }
  if (fingers) out.push("fingers");
  if (chordTrackFor(score, first.track) != null) out.push("chord");
  if (scales.length) out.push("scale");
  return out;
}
