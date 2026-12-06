// Lógica pura de «Canción y reproducción»: metadatos de la partitura, ir a un compás,
// entrenador de velocidad, huella de compases (para «oír al editar») y preferencias.
// Sin React ni DOM (salvo localStorage, protegido), con tests en ops.test.ts.
import type { Beat, Score } from "../types";

// ── Metadatos ─────────────────────────────────────────────────────
export type MetaKey =
  | "title"
  | "subTitle"
  | "artist"
  | "album"
  | "words"
  | "music"
  | "tab"
  | "copyright"
  | "notices"
  | "instructions";

export interface MetaField {
  key: MetaKey;
  label: string;
  /** Texto largo (área de texto). */
  multiline?: boolean;
  /** Campo poco usado: va plegado en el panel. */
  more?: boolean;
}

/** Campos de información de la canción (todos existen en `alphaTab.model.Score`). */
export const META_FIELDS: MetaField[] = [
  { key: "title", label: "Título" },
  { key: "subTitle", label: "Subtítulo" },
  { key: "artist", label: "Artista" },
  { key: "album", label: "Álbum" },
  { key: "words", label: "Letra de" },
  { key: "music", label: "Música de" },
  { key: "tab", label: "Transcripción de", more: true },
  { key: "copyright", label: "Copyright", more: true },
  { key: "notices", label: "Notas", multiline: true, more: true },
  { key: "instructions", label: "Instrucciones", multiline: true, more: true },
];

type MetaHolder = Partial<Record<MetaKey, string>>;

export function readMeta(score: MetaHolder): Record<MetaKey, string> {
  const out = {} as Record<MetaKey, string>;
  for (const f of META_FIELDS) out[f.key] = score[f.key] ?? "";
  return out;
}

/** Limpia un valor: sin espacios sobrantes; en una línea, sin saltos de línea. */
export function cleanMeta(key: MetaKey, value: string): string {
  const multi = META_FIELDS.find((f) => f.key === key)?.multiline;
  const v = multi ? value.replace(/\r\n?/g, "\n") : value.replace(/\s*[\r\n]+\s*/g, " ");
  return v.trim();
}

/** Claves cuyo valor cambiaría al aplicar `values` (ya limpios). */
export function metaChanges(score: MetaHolder, values: Partial<Record<MetaKey, string>>): MetaKey[] {
  const out: MetaKey[] = [];
  for (const f of META_FIELDS) {
    const v = values[f.key];
    if (v === undefined) continue;
    if (cleanMeta(f.key, v) !== (score[f.key] ?? "")) out.push(f.key);
  }
  return out;
}

/** Aplica los valores (limpios) al modelo. Devuelve las claves cambiadas. */
export function applyMeta(score: MetaHolder, values: Partial<Record<MetaKey, string>>): MetaKey[] {
  const changed = metaChanges(score, values);
  for (const k of changed) score[k] = cleanMeta(k, values[k]!);
  return changed;
}

// ── Ir al compás ──────────────────────────────────────────────────
/**
 * Interpreta el número de compás que escribe el usuario (1-based) y devuelve el índice
 * (0-based) o un texto con el motivo. Admite «primero»/«último» y valores negativos
 * contados desde el final (-1 = último).
 */
export function parseBarNumber(text: string, count: number): number | string {
  if (count <= 0) return "La partitura no tiene compases";
  const t = text.trim().toLowerCase();
  if (!t) return "Escribe un número de compás";
  if (/^(primer|primero|inicio|principio)$/.test(t)) return 0;
  if (/^(ultimo|último|final|fin)$/.test(t)) return count - 1;
  if (!/^-?\d+$/.test(t)) return "Escribe un número de compás";
  const n = parseInt(t, 10);
  if (n === 0) return `Escribe un número entre 1 y ${count}`;
  const idx = n < 0 ? count + n : n - 1;
  if (idx < 0 || idx >= count) return `La partitura tiene ${count} ${count === 1 ? "compás" : "compases"}`;
  return idx;
}

/**
 * Pista en la que caer al saltar a un compás: la del cursor si se puede usar, si no la
 * primera visible y sin candado; null si no hay ninguna (entonces solo se mueve la
 * reproducción, sin seleccionar).
 */
export function pickTrack(
  trackCount: number,
  cursorTrack: number | null,
  usable: (i: number) => { visible: boolean; locked: boolean },
): number | null {
  const ok = (i: number) => {
    const u = usable(i);
    return u.visible && !u.locked;
  };
  if (cursorTrack != null && cursorTrack >= 0 && cursorTrack < trackCount && ok(cursorTrack)) return cursorTrack;
  for (let i = 0; i < trackCount; i++) if (ok(i)) return i;
  return null;
}

/** Primer beat del compás `barIndex` en la pista `trackIndex` (primer pentagrama, voz 1). */
export function firstBeatOfBar(score: Score, barIndex: number, trackIndex: number): Beat | null {
  const track = score.tracks[trackIndex];
  const bar = track?.staves[0]?.bars[barIndex];
  return bar?.voices[0]?.beats[0] ?? null;
}

// ── Entrenador de velocidad ───────────────────────────────────────
export interface TrainerConfig {
  /** Porcentajes de la velocidad original. */
  start: number;
  max: number;
  step: number;
}
export const TRAINER_DEFAULT: TrainerConfig = { start: 60, max: 100, step: 5 };
/** Límites del control de velocidad del visor (0,25–4). */
export const SPEED_MIN_PCT = 25;
export const SPEED_MAX_PCT = 400;

const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, Math.round(n)));
};

/** Normaliza una configuración (de localStorage o del diálogo): rangos válidos y max ≥ start. */
export function normalizeTrainer(raw: unknown): TrainerConfig {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const start = clampInt(o.start, SPEED_MIN_PCT, SPEED_MAX_PCT, TRAINER_DEFAULT.start);
  const max = Math.max(start, clampInt(o.max, SPEED_MIN_PCT, SPEED_MAX_PCT, TRAINER_DEFAULT.max));
  const step = clampInt(o.step, 1, 50, TRAINER_DEFAULT.step);
  return { start, max, step };
}

/** Velocidad (0–4) → porcentaje entero. */
export const toPct = (speed: number) => Math.round(speed * 100);

/**
 * Siguiente velocidad (en %) tras una vuelta del bucle: sube `step` sin pasar de `max`.
 * Si ya estaba en el máximo o por encima (el usuario la subió a mano), no cambia.
 */
export function trainerNext(currentPct: number, cfg: TrainerConfig): number {
  if (currentPct >= cfg.max) return currentPct;
  return Math.min(cfg.max, currentPct + cfg.step);
}

// ── Huella por compás (para «oír al editar») ──────────────────────
/**
 * Huella del contenido sonoro de cada compás (todas las pistas, pentagramas y voces):
 * figura, puntillos, grupos, silencios, dinámica y alturas. Sirve para saber cuántos
 * compases cambió una edición: si es más de uno (transponer, pegar mucho, insertar
 * compases…), no se toca la nota.
 */
export function barFingerprints(score: Score): string[] {
  const out: string[] = [];
  const n = score.masterBars.length;
  for (let i = 0; i < n; i++) {
    let s = "";
    for (const track of score.tracks) {
      for (const staff of track.staves) {
        const bar = staff.bars[i];
        if (!bar) continue;
        for (const voice of bar.voices) {
          s += "|";
          for (const b of voice.beats) {
            s += `${b.duration}.${b.dots}.${b.tupletNumerator}.${b.isRest ? "r" : ""}${b.dynamics}`;
            for (const nt of b.notes) s += `,${noteKey(nt)}`;
            s += ";";
          }
        }
      }
    }
    out.push(s);
  }
  return out;
}

function noteKey(n: Beat["notes"][number]): string {
  // `realValue` es la altura que suena (cuerda/traste, tecla o percusión).
  let v: number;
  try {
    v = n.realValue;
  } catch {
    v = -1;
  }
  return `${v}:${n.string}:${n.fret}:${n.isDead ? "x" : ""}${n.isGhost ? "g" : ""}${n.isTieDestination ? "t" : ""}`;
}

/** Índices de los compases que difieren (con distinto nº de compases, todos los afectados). */
export function changedBars(prev: string[], next: string[]): number[] {
  const out: number[] = [];
  const len = Math.max(prev.length, next.length);
  for (let i = 0; i < len; i++) if (prev[i] !== next[i]) out.push(i);
  return out;
}

/**
 * ¿Hay que tocar el beat editado? Solo si la edición cambió exactamente el compás del
 * beat, el beat tiene notas y el reproductor no está sonando.
 */
export function shouldHear(opts: {
  beat: Pick<Beat, "isRest" | "notes"> | null;
  beatBar: number | null;
  changed: number[];
  playing: boolean;
}): boolean {
  const { beat, beatBar, changed, playing } = opts;
  if (playing || !beat || beatBar == null) return false;
  if (changed.length !== 1 || changed[0] !== beatBar) return false;
  return !beat.isRest && beat.notes.length > 0;
}

/** Margen tras tocar un beat antes de poder tocar otro (búfer de audio de AlphaTab). */
export const HEAR_MARGIN_MS = 450;

/**
 * Cuánto tarda en sonar un beat suelto (ms): `ticks` (960 por negra) al tempo `bpm`.
 * Con velocidad < 1 suena más despacio; con > 1 se cuenta como 1 (por si la reproducción
 * suelta no la aplica: mejor esperar de más que solapar).
 */
export function beatMs(ticks: number, bpm: number, speed: number): number {
  const q = 60000 / (bpm > 0 ? bpm : 120);
  return (Math.max(0, ticks) / 960) * q / Math.min(1, speed > 0 ? speed : 1);
}

// ── Preferencias (localStorage) ───────────────────────────────────
export const LS_COUNT_IN = "musix_count_in";
export const LS_HEAR = "musix_hear_edits";
export const LS_TRAINER = "musix_speed_trainer";

export interface CountInPref {
  on: boolean;
  /** Volumen de la claqueta (0–1). */
  volume: number;
}
export const COUNT_IN_DEFAULT: CountInPref = { on: false, volume: 0.8 };

export function parseCountIn(raw: string | null): CountInPref {
  if (raw == null) return { ...COUNT_IN_DEFAULT };
  if (raw === "1" || raw === "true") return { ...COUNT_IN_DEFAULT, on: true };
  if (raw === "0" || raw === "false") return { ...COUNT_IN_DEFAULT, on: false };
  try {
    const o = JSON.parse(raw) as Partial<CountInPref>;
    const vol = typeof o.volume === "number" && Number.isFinite(o.volume) ? o.volume : COUNT_IN_DEFAULT.volume;
    return { on: !!o.on, volume: Math.min(1, Math.max(0.05, vol)) };
  } catch {
    return { ...COUNT_IN_DEFAULT };
  }
}

function lsGet(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function lsSet(key: string, value: string) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* sin almacenamiento: queda solo en memoria */
  }
}

export const loadCountIn = () => parseCountIn(lsGet(LS_COUNT_IN));
export const saveCountIn = (p: CountInPref) => lsSet(LS_COUNT_IN, JSON.stringify(p));
export const loadHear = () => lsGet(LS_HEAR) === "1";
export const saveHear = (on: boolean) => lsSet(LS_HEAR, on ? "1" : "0");
export function loadTrainer(): TrainerConfig {
  const raw = lsGet(LS_TRAINER);
  try {
    return normalizeTrainer(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...TRAINER_DEFAULT };
  }
}
export const saveTrainer = (c: TrainerConfig) => lsSet(LS_TRAINER, JSON.stringify(c));
