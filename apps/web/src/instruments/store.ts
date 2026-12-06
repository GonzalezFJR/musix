// Configuración de los instrumentos: crear, proponer y sanear. La lista vive en las
// preferencias del proyecto (ScoreViewer: prefs.visualizers, también en el .mu6); el
// estado global del dock (abierto/cerrado) en localStorage.
import { INSTRUMENTS } from "./registry";
import type { DockPlacement, InstrumentKind, NoteSource, TrackSummary, VisualizerConfig } from "./types";

let seq = 0;
const newId = () => `v${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Fuentes por defecto de un instrumento para una pista. */
export function defaultSources(kind: InstrumentKind, track: TrackSummary | undefined): NoteSource[] {
  if (!track) return [];
  if (kind === "piano") {
    if (track.staffCount >= 2)
      return [
        { track: track.index, staff: 0, hand: "right" },
        { track: track.index, staff: 1, hand: "left" },
      ];
    // Una sola pista de un pentagrama: se reparte por registro (Do central).
    return [{ track: track.index, hand: "right", splitBelow: 60 }];
  }
  return [{ track: track.index }];
}

/** La pista que mejor encaja con un instrumento (o la primera no percusiva). */
export function bestTrack(kind: InstrumentKind, tracks: TrackSummary[]): TrackSummary | undefined {
  const def = INSTRUMENTS[kind];
  let best: TrackSummary | undefined;
  let bestScore = -1;
  for (const t of tracks) {
    if (t.isPercussion || !t.range) continue;
    const s = def.matchTrack(t);
    if (s > bestScore) {
      best = t;
      bestScore = s;
    }
  }
  return best ?? tracks.find((t) => !t.isPercussion);
}

export function defaultPlacement(kind: InstrumentKind): DockPlacement {
  return INSTRUMENTS[kind].placements[0];
}

export function newVisualizer(kind: InstrumentKind, tracks: TrackSummary[], track?: TrackSummary): VisualizerConfig {
  const def = INSTRUMENTS[kind];
  return {
    id: newId(),
    kind,
    visible: true,
    placement: defaultPlacement(kind),
    sources: defaultSources(kind, track ?? bestTrack(kind, tracks)),
    annotations: [],
    options: structuredClone(def.defaultOptions),
  };
}

/**
 * Propuesta al abrir un proyecto por primera vez: para cada pista, el instrumento que
 * mejor encaja si encaja claramente (≥ 0.75). Se proponen OCULTOS.
 */
export function proposeVisualizers(tracks: TrackSummary[]): VisualizerConfig[] {
  const out: VisualizerConfig[] = [];
  for (const t of tracks) {
    if (t.isPercussion || !t.range) continue;
    let best: InstrumentKind | null = null;
    let score = 0.75;
    for (const def of Object.values(INSTRUMENTS)) {
      const s = def.matchTrack(t);
      if (s >= score) {
        best = def.kind;
        score = s;
      }
    }
    if (best) out.push({ ...newVisualizer(best, tracks, t), visible: false });
  }
  return out;
}

/** Quita fuentes de pistas que ya no existen y corrige posiciones no permitidas. */
export function sanitizeVisualizers(list: unknown, trackCount: number): VisualizerConfig[] {
  if (!Array.isArray(list)) return [];
  const out: VisualizerConfig[] = [];
  for (const raw of list as VisualizerConfig[]) {
    const def = raw && INSTRUMENTS[raw.kind];
    if (!def) continue;
    const sources = (raw.sources ?? []).filter((s) => s && s.track >= 0 && s.track < trackCount).slice(0, def.maxSources);
    out.push({
      id: raw.id || newId(),
      kind: raw.kind,
      visible: raw.visible !== false,
      placement: def.placements.includes(raw.placement) ? raw.placement : def.placements[0],
      sources,
      annotations: (raw.annotations ?? []).filter((a) => def.annotations.includes(a)),
      options: { ...structuredClone(def.defaultOptions), ...(raw.options ?? {}) },
    });
  }
  return out;
}

// ── Estado global del dock ──────────────────────────────────────
const UI_KEY = "musix_instruments";
export interface InstrumentsUi {
  /** Dock visible (botón «Instrumentos» de la barra). */
  open: boolean;
}
export function loadInstrumentsUi(): InstrumentsUi {
  try {
    const raw = localStorage.getItem(UI_KEY);
    if (raw) return { open: false, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { open: false };
}
export function saveInstrumentsUi(ui: InstrumentsUi) {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(ui));
  } catch {
    /* ignore */
  }
}
