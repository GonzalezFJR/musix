// Portapapeles de la partitura: posiciones (beats) con sus notas y efectos.
//
// Se guarda en memoria y, como texto, en el portapapeles del sistema (JSON con un
// prefijo propio) para poder pegar entre pestañas y proyectos. Las notas viajan con su
// altura REAL: al pegar en un pentagrama de cuerda se recalculan cuerda y traste con la
// afinación de destino (las que no caben en el mástil se omiten).
import * as alphaTab from "@coderline/alphatab";

type Beat = alphaTab.model.Beat;
type Note = alphaTab.model.Note;
type Staff = alphaTab.model.Staff;

export const CLIP_PREFIX = "musix-clip:v1\n";

// Propiedades del modelo que se copian tal cual: las que AlphaTab serializa, sin ids,
// posiciones, alturas ni enlaces entre notas (eso se recalcula al pegar).
const BEAT_PROPS = [
  "isEmpty", "whammyStyle", "ottava", "isLegatoOrigin", "duration", "dots", "fade", "lyrics", "pop", "slap",
  "tap", "text", "slashed", "deadSlapped", "brushType", "brushDuration", "tupletDenominator", "tupletNumerator",
  "whammyBarType", "vibrato", "graceType", "pickStroke", "crescendo", "golpe", "dynamics", "invertBeamDirection",
  "preferredBeamDirection", "beamingMode", "wahPedal", "barreFret", "barreShape", "rasgueado", "showTimer", "timer",
];
const NOTE_PROPS = [
  "accentuated", "bendType", "bendStyle", "showStringNumber", "isVisible", "isLeftHandTapped", "isHammerPullOrigin",
  "harmonicType", "harmonicValue", "isGhost", "isLetRing", "isPalmMute", "isDead", "isStaccato", "slideInType",
  "slideOutType", "vibrato", "isTieDestination", "leftHandFinger", "rightHandFinger", "trillValue", "trillSpeed",
  "durationPercent", "accidentalMode", "dynamics", "ornament",
];

type Props = Record<string, unknown>;
type Points = [number, number][];

export interface ClipNote {
  p: Props;
  pitch: number; // altura real (MIDI), sin armónico
  string: number; // cuerda de origen (-1 si no es de cuerda)
  perc: number; // articulación de percusión (-1 si no lo es)
  bend?: Points;
  slur?: [number, number]; // destino de la ligadura de expresión: [desplazamiento de beat, índice de nota]
}
export interface ClipBeat {
  p: Props;
  ticks: number; // duración escrita en ticks (960 por negra)
  notes: ClipNote[];
  whammy?: Points;
  tremolo?: { marks: number; style: number };
  chord?: { id: string; name: string };
}
export type StaffKind = "percussion" | "stringed" | "pitched";
export interface Clip {
  v: 1;
  kind: StaffKind;
  beats: ClipBeat[];
}

export function staffKind(staff: Staff): StaffKind {
  if (staff.isPercussion) return "percussion";
  return staff.tuning?.length > 0 ? "stringed" : "pitched";
}

function pick(obj: object, keys: string[]): Props {
  const src = obj as unknown as Props;
  const out: Props = {};
  for (const k of keys) {
    const v = src[k];
    if (v === undefined) continue;
    out[k] = Array.isArray(v) ? [...v] : v;
  }
  return out;
}
function assign(obj: object, props: Props, keys: string[]) {
  const dst = obj as unknown as Props;
  for (const k of keys) {
    if (!(k in props)) continue;
    const v = props[k];
    const cur = dst[k];
    // Solo valores simples del mismo tipo (o nulos): un texto pegado no rompe el modelo.
    const simple = v === null || ["number", "string", "boolean"].includes(typeof v);
    const strings = Array.isArray(v) && v.every((x) => typeof x === "string");
    if (!simple && !strings) continue;
    if (v !== null && cur !== null && cur !== undefined && typeof cur !== typeof v && !strings) continue;
    dst[k] = strings ? [...(v as string[])] : v;
  }
}
const points = (ps: alphaTab.model.BendPoint[] | null): Points | undefined =>
  ps?.length ? ps.map((p) => [p.offset, p.value]) : undefined;

/** Copia una serie de beats consecutivos de una voz. */
export function copyBeats(beats: Beat[]): Clip {
  const staff = (beats[0] as any)?.voice?.bar?.staff as Staff;
  const index = new Map<Note, [number, number]>();
  beats.forEach((b, bi) => b.notes.forEach((n, ni) => index.set(n, [bi, ni])));
  const out: ClipBeat[] = beats.map((b, bi) => {
    const cb: ClipBeat = {
      p: pick(b, BEAT_PROPS),
      // Silencio de compás completo: ocupa el compás de origen, no una redonda.
      ticks: b.isFullBarRest ? (b as any).voice.bar.masterBar.calculateDuration(false) : b.displayDuration,
      notes: b.notes.map((n) => {
        const cn: ClipNote = {
          p: pick(n, NOTE_PROPS),
          pitch: n.isPercussion ? -1 : n.calculateRealValue(true, false),
          string: n.isStringed ? n.string : -1,
          perc: n.isPercussion ? n.percussionArticulation : -1,
        };
        const bend = points(n.bendPoints);
        if (bend) cn.bend = bend;
        const dest = n.slurDestination ? index.get(n.slurDestination) : undefined;
        if (dest) cn.slur = [dest[0] - bi, dest[1]];
        return cn;
      }),
    };
    if (b.isFullBarRest) cb.p.duration = alphaTab.model.Duration.Whole;
    const wh = points(b.whammyBarPoints);
    if (wh) cb.whammy = wh;
    if (b.tremoloPicking) cb.tremolo = { marks: b.tremoloPicking.marks, style: b.tremoloPicking.style as number };
    const chord = b.chordId ? staff?.chords?.get(b.chordId) : null;
    if (b.chordId && chord) cb.chord = { id: b.chordId, name: chord.name };
    return cb;
  });
  return { v: 1, kind: staff ? staffKind(staff) : "pitched", beats: out };
}

export function clipToText(clip: Clip): string {
  return CLIP_PREFIX + JSON.stringify(clip);
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPoints = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length === 2 && p.every(isNum)));

/** Lee un recorte del texto del portapapeles; `null` si no es de Musix o está dañado. */
export function parseClipText(text: string | null | undefined): Clip | null {
  if (!text || !text.startsWith(CLIP_PREFIX)) return null;
  try {
    const c = JSON.parse(text.slice(CLIP_PREFIX.length));
    if (!c || c.v !== 1 || !Array.isArray(c.beats) || !c.beats.length || c.beats.length > 4096) return null;
    if (!["percussion", "stringed", "pitched"].includes(c.kind)) return null;
    for (const b of c.beats) {
      if (!b || typeof b.p !== "object" || !b.p || !isNum(b.ticks) || b.ticks < 0 || !Array.isArray(b.notes)) return null;
      if (!isPoints(b.whammy)) return null;
      for (const n of b.notes) {
        if (!n || typeof n.p !== "object" || !n.p || !isNum(n.pitch) || !isNum(n.string) || !isNum(n.perc)) return null;
        if (!isPoints(n.bend)) return null;
      }
    }
    return c as Clip;
  } catch {
    return null;
  }
}

/** Duración escrita de un beat en ticks (sin notas de adorno, que no ocupan tiempo). */
export function beatTicks(b: Beat): number {
  if (b.isFullBarRest) return (b as any).voice.bar.masterBar.calculateDuration(false);
  return b.displayDuration || 0;
}

// Figuras con las que se rellena un hueco de silencio (de mayor a menor).
const FIGURES: [alphaTab.model.Duration, number][] = [
  [alphaTab.model.Duration.Whole, 3840],
  [alphaTab.model.Duration.Half, 1920],
  [alphaTab.model.Duration.Quarter, 960],
  [alphaTab.model.Duration.Eighth, 480],
  [alphaTab.model.Duration.Sixteenth, 240],
  [alphaTab.model.Duration.ThirtySecond, 120],
  [alphaTab.model.Duration.SixtyFourth, 60],
];
/** Silencios (figura + puntillo) que suman `ticks`; lo que no cabe en figuras se ignora. */
export function splitTicks(ticks: number): { duration: alphaTab.model.Duration; dots: number }[] {
  const out: { duration: alphaTab.model.Duration; dots: number }[] = [];
  let t = Math.round(ticks);
  while (t >= 60) {
    const f = FIGURES.find(([, v]) => v <= t)!;
    if (f[1] >= 120 && t >= f[1] * 1.5) {
      out.push({ duration: f[0], dots: 1 });
      t -= f[1] * 1.5;
    } else {
      out.push({ duration: f[0], dots: 0 });
      t -= f[1];
    }
  }
  return out;
}

export interface BuildContext {
  staff: Staff;
  maxFret: number;
  nextBeatId: () => number;
  nextNoteId: () => number;
}

/** Altura real al aire de una cuerda (en AlphaTab la 1 es la más grave), con cejilla y transposición. */
export function openStringPitch(staff: Staff, string: number): number {
  const t = staff.tuning;
  return (staff.capo ?? 0) + t[t.length - string] - (staff.transpositionPitch ?? 0);
}

/**
 * Elige cuerda para cada altura en un pentagrama de cuerda: la preferida si la nota
 * cabe en ella y está libre; si no, la libre más cercana donde quepa. `null` = no cabe.
 */
export function assignStrings(
  staff: Staff,
  notes: { pitch: number; pref: number }[],
  maxFret: number,
  taken: Set<number> = new Set(),
): (number | null)[] {
  const n = staff.tuning.length;
  const used = new Set(taken);
  return notes.map(({ pitch, pref }) => {
    const fits = (s: number) => {
      const f = pitch - openStringPitch(staff, s);
      return !used.has(s) && f >= 0 && f <= maxFret;
    };
    let best: number | null = null;
    if (pref >= 1 && pref <= n && fits(pref)) best = pref;
    else {
      for (let s = 1; s <= n; s++) {
        if (!fits(s)) continue;
        // Sin cuerda preferida: la posición más baja (traste menor).
        const score = pref >= 1 ? Math.abs(s - pref) : pitch - openStringPitch(staff, s);
        const bestScore =
          best == null ? Infinity : pref >= 1 ? Math.abs(best - pref) : pitch - openStringPitch(staff, best);
        if (score < bestScore) best = s;
      }
    }
    if (best != null) used.add(best);
    return best;
  });
}

/** Coloca una altura real en una nota del pentagrama de destino (cuerda+traste u octava+tono). */
export function setNotePitch(note: Note, staff: Staff, pitch: number, string: number | null) {
  if (string != null && staff.tuning.length > 0) {
    note.string = string;
    note.fret = pitch - openStringPitch(staff, string);
  } else {
    const v = pitch + (staff.transpositionPitch ?? 0);
    note.octave = Math.floor(v / 12);
    note.tone = ((v % 12) + 12) % 12;
  }
}

/**
 * Crea los beats de un recorte para el pentagrama de destino. Devuelve los beats y el
 * número de notas omitidas (sin cuerda donde quepan, o percusión ↔ altura).
 */
export function buildBeats(clip: Clip, ctx: BuildContext): { beats: Beat[]; skipped: number } {
  const M = alphaTab.model;
  const { staff } = ctx;
  const kind = staffKind(staff);
  let skipped = 0;
  const made: (Note | null)[][] = [];
  const beats = clip.beats.map((cb, bi) => {
    const beat = new M.Beat();
    beat.id = ctx.nextBeatId();
    assign(beat, cb.p, BEAT_PROPS);
    if (cb.whammy) for (const [o, v] of cb.whammy) beat.addWhammyBarPoint(new M.BendPoint(o, v));
    if (cb.tremolo) {
      const t = new M.TremoloPickingEffect();
      t.marks = cb.tremolo.marks;
      t.style = cb.tremolo.style as alphaTab.model.TremoloPickingStyle;
      beat.tremoloPicking = t;
    }
    if (cb.chord) beat.chordId = cb.chord.id;
    const compatible = (cn: ClipNote) => (cn.perc >= 0) === (kind === "percussion");
    const strings =
      kind === "stringed"
        ? assignStrings(
            staff,
            cb.notes.map((cn) => ({ pitch: cn.pitch, pref: clip.kind === "stringed" ? cn.string : -1 })),
            ctx.maxFret,
          )
        : [];
    const notes = cb.notes.map((cn, ni) => {
      if (!compatible(cn) || (kind === "stringed" && strings[ni] == null)) {
        skipped++;
        return null;
      }
      const note = new M.Note();
      note.id = ctx.nextNoteId();
      assign(note, cn.p, NOTE_PROPS);
      if (bi === 0) note.isTieDestination = false; // su origen queda fuera de lo pegado
      if (kind === "percussion") note.percussionArticulation = cn.perc;
      else setNotePitch(note, staff, cn.pitch, kind === "stringed" ? strings[ni] : null);
      if (cn.bend) for (const [o, v] of cn.bend) note.addBendPoint(new M.BendPoint(o, v));
      // addBendPoint marca el bend como "custom": se restaura el tipo copiado.
      if (cn.bend && typeof cn.p.bendType === "number") note.bendType = cn.p.bendType as alphaTab.model.BendType;
      beat.addNote(note);
      return note;
    });
    made.push(notes);
    return beat;
  });
  // Ligaduras de expresión dentro del recorte.
  clip.beats.forEach((cb, bi) =>
    cb.notes.forEach((cn, ni) => {
      if (!cn.slur) return;
      const from = made[bi]?.[ni];
      const to = made[bi + cn.slur[0]]?.[cn.slur[1]];
      if (!from || !to || cn.slur[0] <= 0) return;
      from.slurDestination = to;
      to.slurOrigin = from;
      to.isSlurDestination = true;
    }),
  );
  return { beats, skipped };
}

/** Ticks de una figura (con puntillos y grupo irregular), como la calcula AlphaTab. */
export function durationTicks(duration: number, dots: number, tupletNum: number, tupletDen: number): number {
  let t = duration > 0 ? 3840 / duration : 3840 * -duration;
  if (dots === 1) t *= 1.5;
  else if (dots === 2) t *= 1.75;
  if (tupletDen > 0 && tupletNum > 0) t = (t * tupletDen) / tupletNum;
  return Math.round(t);
}
