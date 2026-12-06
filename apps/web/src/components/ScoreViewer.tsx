import * as alphaTab from "@coderline/alphatab";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useAuth } from "../auth/AuthContext";
import { isTyping, useShortcuts } from "../hooks/useShortcuts";
import { useTheme, type Theme } from "../theme/ThemeContext";
import { api, ApiError, type SfzInstrument } from "../lib/api";
import {
  chordDisplay,
  customChordId,
  knownChordId,
  NOTATION_OPTIONS,
  parseChordId,
  QUALITIES,
  rootName,
  type ChordNotation,
} from "../lib/chords";
import { GM_FAMILY_ORDER, GM_INSTRUMENTS } from "../lib/gm";
import {
  keySignatureFor,
  scaleAt,
  scaleColor,
  scaleDisplay,
  setScaleRange,
  shortestTranspose,
  type ModeKey,
  type ScaleAssignment,
} from "../lib/scales";
import {
  MetronomeEngine,
  loadMetronomeConfig,
  saveMetronomeConfig,
  type MetronomeBar,
  type MetronomeConfig,
} from "../lib/metronome";
import {
  clefMiddleStep,
  clefTopStep,
  diatonicStepFromMidi,
  midiFromDiatonicStep,
  midiToName,
  ottavaShift,
} from "../lib/pitch";
import {
  assignStrings,
  beatTicks,
  buildBeats,
  clipToText,
  copyBeats,
  parseClipText,
  durationTicks,
  setNotePitch,
  splitTicks,
  type Clip,
} from "../lib/clipboard";
import Icon from "./ui/Icon";
import MusicGlyph, { type GlyphName } from "./ui/MusicGlyph";
import Tooltip from "./ui/Tooltip";
import Menu, { MenuItem } from "./ui/Menu";
import Modal from "./ui/Modal";
import MetronomeSettings from "./viewer/MetronomeSettings";
import InstrumentDock from "../instruments/InstrumentDock";
import CommandPalette from "../editor/CommandPalette";
import ContextMenu from "../editor/ContextMenu";
import EditorPanel from "../editor/EditorPanel";
import { EXTENSIONS } from "../editor/extensions";
import { hitTest } from "../editor/hitTest";
import { buildMenu, paletteEntries, runAction, type MenuNode } from "../editor/registry";
import type { EditorSelection, EditorServices, EditorTab, HitTarget } from "../editor/types";
import InstrumentsPanel from "../instruments/InstrumentsPanel";
import { availableAnnotations, summarizeTracks, TRACK_PALETTE } from "../instruments/frames";
import {
  loadInstrumentsUi,
  proposeVisualizers,
  sanitizeVisualizers,
  saveInstrumentsUi,
} from "../instruments/store";
import type { VisualizerConfig } from "../instruments/types";
import { useInstrumentFrames } from "../instruments/useInstrumentFrames";
import MidiExportModal from "./viewer/MidiExportModal";
import Mp3ExportModal from "./viewer/Mp3ExportModal";
import PdfExportModal from "./viewer/PdfExportModal";
import LyricsView from "./viewer/LyricsView";
import LyricsPdfModal from "./viewer/LyricsPdfModal";
import CircleOfFifths from "./viewer/CircleOfFifths";
import ScalesPanel from "./viewer/ScalesPanel";
import RegionPanel from "./viewer/RegionPanel";
import SpeedSlider from "./viewer/SpeedSlider";
import { PlusMinus, ToolButton, ToolLabel } from "./viewer/ToolControls";
import ViewSettings from "./viewer/ViewSettings";
import {
  BLOCK_ORDER,
  FRAME_WIDTH,
  frameClass,
  loadLayout,
  loadView,
  pageDims,
  saveLayout,
  saveView,
  REGION_OPTIONS,
  type BlockId,
  type LayoutConfig,
  type Region,
  type ViewConfig,
} from "./viewer/viewConfig";

type Note = alphaTab.model.Note;
type Beat = alphaTab.model.Beat;

// Figuras de duración con su glifo SVG (denominador → valor del enum Duration).
// ── Colores de la partitura según el tema ────────────────────────
function hexColor(hex: string): alphaTab.model.Color {
  const n = parseInt(hex.replace("#", ""), 16);
  return new alphaTab.model.Color((n >> 16) & 255, (n >> 8) & 255, n & 255);
}

// Paletas de notación (glifos, líneas, números de compás) por tema. En claro/normal
// la notación es oscura sobre papel claro; en oscuro, clara sobre fondo oscuro.
const SCORE_PALETTE: Record<Theme, Record<string, string>> = {
  normal: {
    mainGlyphColor: "#1b1d21",
    secondaryGlyphColor: "#5b6068",
    scoreInfoColor: "#1b1d21",
    staffLineColor: "#3a3d42",
    barSeparatorColor: "#3a3d42",
    barNumberColor: "#0f766e",
  },
  light: {
    mainGlyphColor: "#16181c",
    secondaryGlyphColor: "#565b63",
    scoreInfoColor: "#16181c",
    staffLineColor: "#33363b",
    barSeparatorColor: "#33363b",
    barNumberColor: "#0f766e",
  },
  dark: {
    mainGlyphColor: "#e8eaed",
    secondaryGlyphColor: "#99a0aa",
    scoreInfoColor: "#e8eaed",
    staffLineColor: "#6b727c",
    barSeparatorColor: "#8a919b",
    barNumberColor: "#5eead4",
  },
};

// Aplica la paleta de notación al render de AlphaTab para el tema dado.
function applyScoreTheme(api: alphaTab.AlphaTabApi, theme: Theme): void {
  const res = api.settings.display.resources as unknown as Record<string, alphaTab.model.Color>;
  const palette = SCORE_PALETTE[theme] ?? SCORE_PALETTE.normal;
  for (const [key, hex] of Object.entries(palette)) {
    res[key] = hexColor(hex);
  }
}

const DURATIONS: { label: string; glyph: GlyphName; title: string; value: alphaTab.model.Duration }[] = [
  { label: "1", glyph: "whole", title: "Redonda", value: alphaTab.model.Duration.Whole },
  { label: "2", glyph: "half", title: "Blanca", value: alphaTab.model.Duration.Half },
  { label: "4", glyph: "quarter", title: "Negra", value: alphaTab.model.Duration.Quarter },
  { label: "8", glyph: "eighth", title: "Corchea", value: alphaTab.model.Duration.Eighth },
  { label: "16", glyph: "sixteenth", title: "Semicorchea", value: alphaTab.model.Duration.Sixteenth },
  { label: "32", glyph: "thirtysecond", title: "Fusa", value: alphaTab.model.Duration.ThirtySecond },
];

interface TrackInfo {
  index: number;
  name: string;
}
interface Selection {
  bar: number | null;
  label: string;
  hasBeat: boolean; // hay un beat seleccionado (para mostrar herramientas)
  hasNote: boolean;
  dynamics: number;
  triplet: boolean;
  tie: boolean;
  dots: number;
  crescendo: number;
  clef: number;
  keySig: number;
  timeNum: number;
  timeDen: number;
  repeatStart: boolean;
  repeatEnd: boolean;
  endings: number; // bitmask de vueltas
  directions: number[]; // marcas de salto del compás (puede haber varias)
  track: number; // pista del beat seleccionado
  text: string; // frase/anotación de texto del beat
  lyric: string; // letra del beat (beat.lyrics[0], nativo de AlphaTab)
  chordId: string | null; // id del acorde del beat
  beatId: number; // id del beat (para keyear inputs controlados)
  section: string; // título de sección del compás (masterBar.section)
  tempo: number; // tempo vigente en el compás (BPM)
  tempoHere: boolean; // el compás lleva su propio cambio de tempo
  stringed: boolean; // pentagrama de cuerda (técnicas de guitarra)
  // Marcas de las notas señaladas (todas las del beat o la del cursor, ver markNotes).
  slur: boolean;
  staccato: boolean;
  accent: number; // AccentuationType: 0 ninguno, 1 normal, 2 fuerte
  fermata: boolean;
  hammer: boolean;
  slideIn: number; // SlideInType
  slideOut: number; // SlideOutType
  palmMute: boolean;
  vibrato: boolean;
  bend: number; // 0 sin bend; si no, valor máximo en cuartos de tono (2 = ½, 4 = 1)
}

const DYNAMICS: { label: string; value: number; desc: string }[] = [
  { label: "pp", value: 1, desc: "Pianissimo · muy suave" },
  { label: "p", value: 2, desc: "Piano · suave" },
  { label: "mp", value: 3, desc: "Mezzo piano · medio suave" },
  { label: "mf", value: 4, desc: "Mezzo forte · medio fuerte" },
  { label: "f", value: 5, desc: "Forte · fuerte" },
  { label: "ff", value: 6, desc: "Fortissimo · muy fuerte" },
];
// Slides de la nota (entrada y salida), como en Guitar Pro.
const SLIDES: { label: string; dir: "in" | "out"; value: number }[] = [
  { label: "Legato (ligado a la siguiente)", dir: "out", value: alphaTab.model.SlideOutType.Legato },
  { label: "Shift (a la siguiente)", dir: "out", value: alphaTab.model.SlideOutType.Shift },
  { label: "Salida hacia abajo", dir: "out", value: alphaTab.model.SlideOutType.OutDown },
  { label: "Salida hacia arriba", dir: "out", value: alphaTab.model.SlideOutType.OutUp },
  { label: "Entrada desde abajo", dir: "in", value: alphaTab.model.SlideInType.IntoFromBelow },
  { label: "Entrada desde arriba", dir: "in", value: alphaTab.model.SlideInType.IntoFromAbove },
];
const CLEFS: { label: string; value: alphaTab.model.Clef }[] = [
  { label: "Sol", value: alphaTab.model.Clef.G2 },
  { label: "Fa", value: alphaTab.model.Clef.F4 },
  { label: "Do3", value: alphaTab.model.Clef.C3 },
  { label: "Do4", value: alphaTab.model.Clef.C4 },
  { label: "Neutra", value: alphaTab.model.Clef.Neutral },
];
// Tonalidades por nº de alteraciones (KeySignature: sostenidos +, bemoles −).
const KEYS: { label: string; value: number }[] = [
  { label: "7♭", value: -7 }, { label: "6♭", value: -6 }, { label: "5♭", value: -5 },
  { label: "4♭", value: -4 }, { label: "3♭", value: -3 }, { label: "2♭", value: -2 },
  { label: "1♭", value: -1 }, { label: "Do", value: 0 }, { label: "1♯", value: 1 },
  { label: "2♯", value: 2 }, { label: "3♯", value: 3 }, { label: "4♯", value: 4 },
  { label: "5♯", value: 5 }, { label: "6♯", value: 6 }, { label: "7♯", value: 7 },
];
// Marcas de repetición/salto (Direction). Un compás puede llevar varias (p. ej.
// "Fine" y "D.C. al Fine", o un Segno y una Coda); el modelo las guarda en un Set.
const DIRECTIONS: { label: string; value: alphaTab.model.Direction; desc?: string }[] = [
  { label: "Segno", value: alphaTab.model.Direction.TargetSegno, desc: "Destino de los D.S." },
  { label: "Coda", value: alphaTab.model.Direction.TargetCoda, desc: "Destino del To Coda" },
  { label: "Fine", value: alphaTab.model.Direction.TargetFine, desc: "Fin tras un D.C./D.S. al Fine" },
  { label: "To Coda", value: alphaTab.model.Direction.JumpDaCoda, desc: "Salta a la Coda (tras un D.C./D.S. al Coda)" },
  { label: "Da Capo", value: alphaTab.model.Direction.JumpDaCapo },
  { label: "D.C. al Fine", value: alphaTab.model.Direction.JumpDaCapoAlFine },
  { label: "D.C. al Coda", value: alphaTab.model.Direction.JumpDaCapoAlCoda },
  { label: "Dal Segno", value: alphaTab.model.Direction.JumpDalSegno },
  { label: "D.S. al Fine", value: alphaTab.model.Direction.JumpDalSegnoAlFine },
  { label: "D.S. al Coda", value: alphaTab.model.Direction.JumpDalSegnoAlCoda },
];
// Cómo se pide un guardado: `auto` = guardado automático (no debe abrir diálogos);
// `force` = guardar aunque la versión del servidor haya cambiado (lo elige el usuario).
export interface SaveOptions {
  auto: boolean;
  force: boolean;
}
// Control imperativo del visor para la página que lo aloja.
export interface ScoreViewerControl {
  save: (opts?: { force?: boolean }) => Promise<void>;
}
type SaveIssue = "error" | "conflict" | null;

// Espera sin cambios antes del guardado automático, y tope del reintento con espera creciente.
const AUTOSAVE_MS = 3000;
const AUTOSAVE_RETRY_MAX_MS = 60_000;
const AUTOSAVE_PREF_KEY = "musix_autosave";
// Error que la página devuelve cuando la versión del servidor cambió (409) y no se
// ha sobrescrito: el guardado automático se pausa hasta que el usuario elija.
function isConflict(err: unknown) {
  return err instanceof ApiError && err.status === 409;
}
// Fallos transitorios (sin red, 5xx, 429): se reintenta solo, con espera creciente.
function isRetryable(err: unknown) {
  if (!(err instanceof ApiError)) return true; // fetch sin red → TypeError
  return err.status >= 500 || err.status === 429 || err.status === 408;
}

// Paso de deshacer/rehacer: la partitura entera (JSON) y dónde estaba el cursor.
interface CursorAt {
  id: number;
  t: number;
  s: number;
  b: number;
  v: number;
  string: number;
}
interface UndoEntry {
  json: string;
  at: CursorAt | null;
  /** Preferencias por índice de pista (deshacer un cambio de pistas las devuelve). */
  prefs?: TrackPrefs;
  /** Versión de la lista de pistas al guardar la entrada (cambia con tracksChanged). */
  tracksVersion?: number;
}
interface TrackPrefs {
  trackColors: Record<number, string>;
  instruments: Record<number, TrackInstrument>;
  descriptions: Record<number, string>;
  lockedTracks: number[];
  visualizers: VisualizerConfig[] | null;
}

interface Props {
  source: ArrayBuffer | null;
  scoreData?: Record<string, unknown> | null;
  title?: string;
  projectId?: string;
  onSave?: (scoreJson: Record<string, unknown>, opts: SaveOptions) => Promise<void> | void;
  // Guardado automático tras AUTOSAVE_MS sin cambios (el usuario puede apagarlo).
  autosave?: boolean;
  // Al desmontar el visor con cambios pendientes, lanza un último guardado.
  flushOnUnmount?: boolean;
  controlRef?: React.MutableRefObject<ScoreViewerControl | null>;
  projectTitle?: string;
  projectDescription?: string;
  onUpdateMeta?: (data: { title?: string; description?: string }) => Promise<void> | void;
  onScoreLoadedChange?: (loaded: boolean) => void;
  // Avisa de si hay cambios sin guardar (la página decide si puede recargar).
  onDirtyChange?: (dirty: boolean) => void;
}

// Paleta por defecto de las pistas (por índice): compartida con los instrumentos.

// Instrumento de render asignado a una pista: programa General MIDI (SF2) o un
// instrumento SFZ del catálogo (id). El SF2 vive además en el score; el SFZ solo
// aquí (la previsualización en vivo cae al programa GM de la pista).
export type TrackInstrument =
  | { engine: "sf2"; program: number }
  | { engine: "sfz"; id: string };

// Preferencias por proyecto (colores de pista, notación de acordes, instrumentos).
interface ProjectPrefs {
  trackColors: Record<number, string>;
  chordNotation: ChordNotation;
  instruments: Record<number, TrackInstrument>;
  descriptions: Record<number, string>;
  playbackPitch: number;
  scales: ScaleAssignment[];
  /** Instrumentos animados (null = aún no se han propuesto para este proyecto). */
  visualizers: VisualizerConfig[] | null;
  /** Pistas con candado: no se editan. */
  lockedTracks: number[];
}
function prefsKey(projectId?: string) {
  return `musix_prefs_${projectId ?? "default"}`;
}
function loadPrefs(projectId?: string): ProjectPrefs {
  const fallback: ProjectPrefs = { trackColors: {}, chordNotation: "american", instruments: {}, descriptions: {}, playbackPitch: 0, scales: [], visualizers: null, lockedTracks: [] };
  try {
    const raw = localStorage.getItem(prefsKey(projectId));
    if (raw) return { ...fallback, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return fallback;
}

const SPEED_MIN = 0.25;
const SPEED_MAX = 4;
const SPEED_STEP = 0.05;
const MAX_FRET = 24;
const clampSpeed = (v: number) => Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(v * 100) / 100));
const clampFret = (v: number) => Math.min(MAX_FRET, Math.max(0, v));

// Compases en el orden en que SUENAN (con repeticiones, vueltas y saltos), con su
// tick de inicio/fin real: es la tabla de ticks que AlphaTab genera con el MIDI.
function playbackBars(api: alphaTab.AlphaTabApi | null): alphaTab.midi.MasterBarTickLookup[] {
  return api?.tickCache?.masterBars ?? [];
}
// Línea de tiempo para el metrónomo: métrica y cambios de tempo de cada compás sonado.
function metronomeTimeline(api: alphaTab.AlphaTabApi): MetronomeBar[] {
  return playbackBars(api).map((m) => ({
    start: m.start,
    end: m.end,
    numerator: m.masterBar.timeSignatureNumerator,
    denominator: m.masterBar.timeSignatureDenominator,
    tempos: m.tempoChanges.map((t) => ({ tick: t.tick, bpm: t.tempo })),
    anacrusis: m.masterBar.isAnacrusis,
  }));
}

// ── Compases incompletos / con exceso ────────────────────────────
const WHOLE_TICKS = 3840; // redonda (960 por negra)
// Figuras para expresar una diferencia de duración (de mayor a menor).
const FIGURES: { ticks: number; one: string; many: string }[] = [
  { ticks: 3840, one: "redonda", many: "redondas" },
  { ticks: 1920, one: "blanca", many: "blancas" },
  { ticks: 960, one: "negra", many: "negras" },
  { ticks: 480, one: "corchea", many: "corcheas" },
  { ticks: 240, one: "semicorchea", many: "semicorcheas" },
  { ticks: 120, one: "fusa", many: "fusas" },
  { ticks: 60, one: "semifusa", many: "semifusas" },
];
const fmtNum = (v: number) => v.toLocaleString("es-ES", { maximumFractionDigits: 2 });
// Diferencia en la figura más grande que la mide exacta («2 corcheas»); si no hay
// ninguna (tresillos…), en pulsos de la métrica.
function describeTicks(ticks: number, beatTicks: number, beatName: string): string {
  const fig = FIGURES.find((f) => ticks % f.ticks === 0);
  if (fig) {
    const n = ticks / fig.ticks;
    return `${n} ${n === 1 ? fig.one : fig.many}`;
  }
  const beats = ticks / beatTicks;
  return `${fmtNum(beats)} ${beats === 1 ? beatName : `${beatName}s`}`;
}
// ¿La voz tiene algo escrito? Las voces "vacías" (relleno de los ficheros GP: beats
// marcados como vacíos y sin notas) no cuentan para los avisos de duración. No basta
// con voice.isEmpty: el editor puede añadir notas a un beat marcado como vacío.
function voiceHasContent(voice: alphaTab.model.Voice): boolean {
  return voice.beats.some((b) => !b.isEmpty || b.notes.length > 0);
}
// Duración escrita de una voz (sin notas de adorno) frente a la que pide su métrica.
function voiceFill(bar: alphaTab.model.Bar, voiceIdx: number): { content: number; capacity: number } {
  const capacity = bar.masterBar?.calculateDuration(false) ?? 0;
  const beats = bar.voices?.[voiceIdx]?.beats ?? [];
  let content = 0;
  for (const b of beats) {
    // Silencio de compás completo: llena el compás sea cual sea la métrica.
    if (b.isFullBarRest) return { content: capacity, capacity };
    content += b.displayDuration || 0;
  }
  return { content, capacity };
}
// Texto del aviso para una voz cuyo contenido no cuadra con la métrica.
function fillMessage(bar: alphaTab.model.Bar, content: number, capacity: number): string {
  const den = bar.masterBar.timeSignatureDenominator;
  const beatTicks = WHOLE_TICKS / Math.max(1, den);
  const beatName = "pulso";
  const of = `${fmtNum(content / beatTicks)} de ${fmtNum(capacity / beatTicks)} pulsos`;
  const diff = describeTicks(Math.abs(capacity - content), beatTicks, beatName);
  const plural = !/^1 /.test(diff);
  return content < capacity
    ? `Compás incompleto: ${of} · ${plural ? "faltan" : "falta"} ${diff}`
    : `Compás con exceso: ${of} · ${plural ? "sobran" : "sobra"} ${diff}`;
}

export default function ScoreViewer({
  source,
  scoreData,
  title = "partitura",
  projectId,
  onSave,
  projectTitle,
  projectDescription,
  onUpdateMeta,
  onScoreLoadedChange,
  onDirtyChange,
  autosave = false,
  flushOnUnmount = false,
  controlRef,
}: Props) {
  const { theme } = useTheme();
  const { user } = useAuth();
  // El render de audio del servidor (export a MP3 + instrumentos SFZ, que solo se
  // tocan en ese render) corre en el backend: es experimental y de momento solo
  // para admins. Los instrumentos General MIDI NO entran aquí: se reproducen en
  // el navegador (AlphaSynth) y los puede usar cualquiera, también sin cuenta. El
  // backend exige el permiso de verdad (403); aquí solo ocultamos lo vetado.
  const canRenderAudio = Boolean(user?.experimental);
  const containerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [frameDragW, setFrameDragW] = useState<number | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<alphaTab.AlphaTabApi | null>(null);
  const metroRef = useRef<MetronomeEngine | null>(null);

  const [tracks, setTracks] = useState<TrackInfo[]>([]);
  const [selectedTracks, setSelectedTracks] = useState<Set<number>>(new Set()); // visibles en la partitura
  // Pistas a dibujar en la próxima carga del modelo (renderScore → scoreLoaded). Sin esto
  // AlphaTab dibuja solo la primera y el panel decía otra cosa.
  const nextVisibleRef = useRef<number[] | null>(null);
  const tracksVersionRef = useRef(0);
  const [mutedTracks, setMutedTracks] = useState<Set<number>>(new Set()); // silenciadas en reproducción
  const [soloTrack, setSoloTrack] = useState<number | null>(null);
  // Volumen de reproducción: master (0–1.5, 1 = 100%) y multiplicador por pista (0–1.5).
  const [masterVol, setMasterVol] = useState(1);
  const masterVolRef = useRef(1);
  const [trackVolumes, setTrackVolumes] = useState<Record<number, number>>({});
  const [trackPrograms, setTrackPrograms] = useState<Record<number, number>>({}); // programa GM por pista (SF2)
  const [trackInstruments, setTrackInstruments] = useState<Record<number, TrackInstrument>>(
    () => loadPrefs(projectId).instruments,
  );
  const [sfzCatalog, setSfzCatalog] = useState<SfzInstrument[]>([]);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [scoreTitle, setScoreTitle] = useState("");
  const [hasScore, setHasScore] = useState(false);

  const [speed, setSpeed] = useState(1);
  const [metroOn, setMetroOn] = useState(false);
  const [metroCfg, setMetroCfg] = useState<MetronomeConfig>(loadMetronomeConfig);
  const [looping, setLooping] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState<ViewConfig>(loadView);
  // Instrumentos animados (por proyecto) y dock (global).
  const [visualizers, setVisualizers] = useState<VisualizerConfig[] | null>(() => loadPrefs(projectId).visualizers);
  const [lockedTracks, setLockedTracks] = useState<number[]>(() => loadPrefs(projectId).lockedTracks);
  // Panel de edición (pestañas), menú contextual, paleta de comandos y diálogos de extensiones.
  const [editorTab, setEditorTab] = useState<EditorTab>(
    () => (localStorage.getItem("musix_editor_tab") as EditorTab | null) ?? "note",
  );
  const [tabPinned, setTabPinned] = useState(() => localStorage.getItem("musix_editor_tab_pinned") === "1");
  const tabPinnedRef = useRef(tabPinned);
  tabPinnedRef.current = tabPinned;
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; items: MenuNode[]; title?: string } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [extDialog, setExtDialog] = useState<{
    title: string;
    width?: number;
    render: (close: () => void) => ReactNode;
  } | null>(null);
  useEffect(() => {
    localStorage.setItem("musix_editor_tab", editorTab);
    localStorage.setItem("musix_editor_tab_pinned", tabPinned ? "1" : "0");
  }, [editorTab, tabPinned]);
  const [instrumentsUi, setInstrumentsUi] = useState(loadInstrumentsUi);
  const [instrumentFocus, setInstrumentFocus] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 767px)").matches);
  const [layout, setLayout] = useState<LayoutConfig>(loadLayout);
  const [trackColors, setTrackColors] = useState<Record<number, string>>(() => loadPrefs(projectId).trackColors);
  const [trackDescriptions, setTrackDescriptions] = useState<Record<number, string>>(() => loadPrefs(projectId).descriptions);
  const [chordNotation, setChordNotation] = useState<ChordNotation>(() => loadPrefs(projectId).chordNotation);
  // Pista cuya ventana de configuración está abierta (doble clic en el panel).
  const [trackModal, setTrackModal] = useState<number | null>(null);
  // Contador para forzar relecturas de las opciones de staff tras cambiarlas.
  const [staffRev, setStaffRev] = useState(0);
  // Pitch global de REPRODUCCIÓN (no toca la notación): traspone el sonido N semitonos.
  const [playbackPitch, setPlaybackPitch] = useState(() => loadPrefs(projectId).playbackPitch);
  const playbackPitchRef = useRef(playbackPitch);
  // Asignaciones de escala/tonalidad por rango de compases (metadato del proyecto).
  const [scaleAssignments, setScaleAssignments] = useState<ScaleAssignment[]>(
    () => loadPrefs(projectId).scales,
  );
  // Modo "Escalas": muestra el panel y colorea las zonas asignadas sobre la partitura.
  const [scalesMode, setScalesMode] = useState(false);
  const [circleOpen, setCircleOpen] = useState(false);
  const [scopeMode, setScopeMode] = useState<"all" | "selection">("all");
  const [scalePicker, setScalePicker] = useState<{ tonic: number; mode: ModeKey }>({
    tonic: 0,
    mode: "ionian",
  });
  // Confirmación de transposición por escala (datos calculados a confirmar).
  const [scaleTranspose, setScaleTranspose] = useState<{
    start: number;
    end: number;
    delta: number;
    fromLabel: string;
    toLabel: string;
    target: { tonic: number; mode: ModeKey };
    wholePiece: boolean;
  } | null>(null);
  // Cajas de color de las zonas de escala (overlay sobre la partitura).
  const [scaleBoxes, setScaleBoxes] = useState<
    { x: number; y: number; w: number; h: number; color: string; label?: string }[]
  >([]);
  // Tick que sube en cada postRenderFinished: refresca overlays que leen estado React.
  const [postRenderTick, setPostRenderTick] = useState(0);
  // Prefs pendientes de aplicar tras cargar un fichero Musix autocontenido.
  const pendingPrefsRef = useRef<Partial<ProjectPrefs> | null>(null);
  // Herramienta de transposición real (modifica la partitura): modal.
  const [transposeOpen, setTransposeOpen] = useState(false);
  const [transposeTargets, setTransposeTargets] = useState<Set<number>>(new Set());
  const [transposeSemis, setTransposeSemis] = useState(0);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    onDirtyChange?.(dirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  // ── Guardado (manual y automático) ──
  // revRef sube con cada cambio; savedRevRef es la revisión que está en el servidor.
  const revRef = useRef(0);
  const savedRevRef = useRef(0);
  const inFlightRef = useRef<Promise<void> | null>(null); // guardado en vuelo (nunca dos a la vez)
  // Guardado pedido mientras otro estaba en vuelo: se hace al terminar ese.
  const pendingSaveRef = useRef<"auto" | "manual" | "force" | null>(null);
  const autoTimerRef = useRef<number | undefined>(undefined);
  const retryRef = useRef(0); // reintentos seguidos tras fallos transitorios
  const conflictRef = useRef(false); // 409 sin resolver: autoguardado en pausa
  const [saveIssue, setSaveIssue] = useState<SaveIssue>(null);
  const [autosaveOn, setAutosaveOn] = useState(() => {
    try {
      return localStorage.getItem(AUTOSAVE_PREF_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const autosaveOnRef = useRef(autosave && autosaveOn);
  autosaveOnRef.current = autosave && autosaveOn;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  // Edición
  const [selection, setSelection] = useState<Selection | null>(null);
  const [chordMode, setChordMode] = useState<"known" | "custom">("known");
  const [chordDraft, setChordDraft] = useState<{ root: number | null; quality: string }>({
    root: null,
    quality: "maj",
  });
  // Selección múltiple (arrastrando): beats sobre los que aplicar operaciones en lote.
  const [multiBeats, setMultiBeats] = useState<Beat[]>([]);
  const multiBeatsRef = useRef<Beat[]>([]);
  // Cambia la selección múltiple dejando el ref al día al momento (las funciones que
  // la leen justo después no esperan al re-render).
  const setSel = (beats: Beat[]) => {
    multiBeatsRef.current = beats;
    setMultiBeats(beats);
  };
  const draggingRef = useRef(false);
  const dragStartRef = useRef<Beat | null>(null);
  // Modal de anotación activo: texto, acorde o sección.
  const [annotModal, setAnnotModal] = useState<null | "text" | "chord" | "section" | "lyric">(null);
  const [textDraft, setTextDraft] = useState("");
  const [lyricDraft, setLyricDraft] = useState("");
  const [sectionDraft, setSectionDraft] = useState("");
  const [customDraft, setCustomDraft] = useState("");
  const [midiModalOpen, setMidiModalOpen] = useState(false);
  const [mp3ModalOpen, setMp3ModalOpen] = useState(false);
  const [pdfModalOpen, setPdfModalOpen] = useState(false);
  const [lyricsPdfOpen, setLyricsPdfOpen] = useState(false);
  // Beat actualmente sonando (vista de letra: resalta verso del compás + pulso/acorde).
  const [playedBeat, setPlayedBeat] = useState<Beat | null>(null);
  // Versión del modelo: se incrementa en cada edición para refrescar la vista de letra.
  const [lyricsVersion, setLyricsVersion] = useState(0);
  const bumpLyrics = useCallback(() => setLyricsVersion((v) => v + 1), []);
  // Pistas bloqueadas (candado): no se pueden seleccionar para editar.
  const lockedRef = useRef<Set<number>>(new Set());
  const metroOnRef = useRef(metroOn);
  const cursorRef = useRef<{ beat: Beat | null; string: number }>({ beat: null, string: 3 });
  const fretBufRef = useRef<{ value: number; t: number }>({ value: 0, t: 0 });
  const midiDirtyRef = useRef(false); // audio pendiente de regenerar (al pulsar play)
  const lastTickRef = useRef(0); // última posición notificada por el reproductor
  const scrollSaveRef = useRef<{ top: number; left: number } | null>(null);

  // Cursor visual sobre la partitura (coordenadas de boundsLookup).
  const [overlay, setOverlay] = useState<{
    box: { x: number; y: number; w: number; h: number };
    caretX: number;
    caretY: number;
    caretW: number;
    ghost?: { x: number; y: number; r: number } | null; // cabeza fantasma de colocación
  } | null>(null);
  // Paso diatónico del caret en posiciones vacías (línea/espacio donde irá la nota).
  const caretStepRef = useRef<number | null>(null);
  // Cajas sobre compases cuya duración no cuadra con la métrica (ayuda de edición):
  // incompletos (ámbar) o con exceso (rojo), con el detalle por pista/voz.
  const [fillBoxes, setFillBoxes] = useState<
    { x: number; y: number; w: number; h: number; over: boolean; text: string }[]
  >([]);
  // Cajas de resalte sobre los beats de la selección múltiple.
  const [multiBoxes, setMultiBoxes] = useState<{ x: number; y: number; w: number; h: number }[]>([]);
  // Y (cliente) del último clic, para fijar el tono según dónde se pincha en el pentagrama.
  const clickClientYRef = useRef<number | null>(null);
  const clickShiftRef = useRef(false); // el clic en curso lleva Mayús (amplía la selección)
  // Aviso breve, no bloqueante (p. ej. «Compás borrado · Ctrl+Z para deshacer»).
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const toastRef = useRef<string | null>(null); // último aviso (para tests E2E)
  // Portapapeles en memoria (respaldo si el del sistema no está disponible).
  const clipRef = useRef<Clip | null>(null);
  // Figura activa de la barra de herramientas (la que se coloca). Por defecto: negra.
  const [placeDuration, setPlaceDuration] = useState<alphaTab.model.Duration>(
    alphaTab.model.Duration.Quarter,
  );
  const placeDurationRef = useRef(placeDuration);
  useEffect(() => {
    placeDurationRef.current = placeDuration;
  }, [placeDuration]);
  // Puntillo activo (figura con puntillo al colocar).
  const [placeDots, setPlaceDots] = useState(0);
  const placeDotsRef = useRef(placeDots);
  useEffect(() => {
    placeDotsRef.current = placeDots;
  }, [placeDots]);

  // Undo / redo (snapshots JSON del Score)
  const undoRef = useRef<UndoEntry[]>([]);
  const redoRef = useRef<UndoEntry[]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const freshLoadRef = useRef(true); // distingue carga nueva de recarga por edición

  // Regiones de paneles (izquierda / derecha / inferior): colapso y tamaño.
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [bottomCollapsed, setBottomCollapsed] = useState(false);
  const [leftWidth, setLeftWidth] = useState(248);
  const [rightWidth, setRightWidth] = useState(248);
  const [bottomHeight, setBottomHeight] = useState(170);

  // Configuración del proyecto (modal del engranaje)
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [metaTitle, setMetaTitle] = useState("");
  const [metaDesc, setMetaDesc] = useState("");
  const [metaSaving, setMetaSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const emptyInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    lockedRef.current = new Set(lockedTracks);
  }, [lockedTracks]);
  // El editor de acorde arranca en el modo del acorde actual del beat.
  useEffect(() => {
    const s = parseChordId(selection?.chordId);
    if (s) setChordMode(s.kind === "custom" ? "custom" : "known");
  }, [selection?.chordId]);
  // Mantén el ref de selección múltiple al día y recalcula sus cajas de resalte.
  useEffect(() => {
    multiBeatsRef.current = multiBeats;
    updateMultiBoxes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiBeats]);
  useEffect(() => {
    metroOnRef.current = metroOn;
  }, [metroOn]);
  // Al volver de la vista de letra a la partitura, repinta AlphaTab: mientras estuvo
  // oculto (display:none) el render perezoso pudo no pintar los compases visibles.
  useEffect(() => {
    if (view.mode === "score" && hasScore) apiRef.current?.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.mode]);
  // Refresca el overlay de zonas de escala con estado fresco tras renders y cambios.
  useEffect(() => {
    updateScaleOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scalesMode, scaleAssignments, chordNotation, view.mode, postRenderTick]);

  // Re-aplica los colores de notación al cambiar de tema (claro/normal/oscuro).
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    applyScoreTheme(api, theme);
    if (hasScore) api.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);

  // ── Crea AlphaTab + metrónomo ──────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;
    const metro = new MetronomeEngine();
    metroRef.current = metro;

    const api = new alphaTab.AlphaTabApi(containerRef.current, {
      // includeNoteBounds: imprescindible para que `noteMouseDown` se dispare al
      // clicar una nota (AlphaTab solo identifica la nota bajo el cursor si está
      // activo). Sin esto, clicar una nota solo selecciona el beat con una cuerda
      // por defecto → "posición vacía" → ↑↓ no cambiaban la altura.
      core: { fontDirectory: "/assets/alphatab/font/", includeNoteBounds: true },
      player: {
        enablePlayer: true,
        soundFont: "/assets/alphatab/soundfont/sonivox.sf2",
        scrollElement: viewportRef.current ?? undefined,
        enableCursor: true,
        enableAnimatedBeatCursor: true,
        enableUserInteraction: true,
        scrollMode: "Continuous",
        bufferTimeInMilliseconds: 300,
      },
      display: { scale: 1.0, resources: { barNumberColor: "#0f766e" } },
    });
    apiRef.current = api;
    applyScoreTheme(api, theme);
    // Acordes: mostramos el NOMBRE sobre el beat, no el diagrama de cuerdas
    // (no procede en instrumentos melódicos). El nombre se controla por beat.chord.
    api.settings.notation.elements.set(alphaTab.NotationElement.ChordDiagrams, false);
    // Nombre de pista visible y destacado (negrita + mayor tamaño), tanto en la
    // vista como en la exportación a PDF (es parte del render nativo de AlphaTab).
    api.settings.notation.elements.set(alphaTab.NotationElement.TrackNames, true);
    const tnFont = api.settings.display.resources.elementFonts.get(alphaTab.NotationElement.TrackNames);
    if (tnFont) {
      tnFont.size = 15;
      tnFont.weight = alphaTab.model.FontWeight.Bold;
    }
    // Hook de depuración: expone la API y utilidades de edición para tests E2E
    // (Playwright). No afecta a la UX; útil para verificar pitch/render sin píxeles.
    (window as any).__musix = {
      api,
      alphaTab,
      selectNote: (n: Note) => selectNote(n),
      changePitch: (d: 1 | -1) => changePitch(d),
      moveBeat: (d: 1 | -1) => moveBeat(d),
      appendBar: () => appendBarAndSelect(),
      placeNote: () => placeNoteAtCaret(),
      caretStep: () => caretStepRef.current,
      cursor: () => cursorRef.current,
      selection: () => multiBeatsRef.current,
      selectRange: (a: Beat, b: Beat) => {
        dragStartRef.current = a;
        selectBeat(b);
        setSel(a === b ? [] : beatsBetween(a, b));
      },
      toast: () => toastRef.current,
      metronome: () => metroRef.current,
      fullReload: () => {
        const json = alphaTab.model.JsonConverter.scoreToJson(api.score!);
        api.renderScore(alphaTab.model.JsonConverter.jsonToScore(json), [-1]);
      },
    };

    api.scoreLoaded.on((score) => {
      // Muchos ficheros .gp ocultan las dinámicas; en el editor queremos verlas.
      if (score.stylesheet) {
        score.stylesheet.hideDynamics = false;
        // Nombre de pista al comienzo: con una sola pista y en multipista (encima
        // del primer sistema de cada pista). Nombre completo, horizontal.
        const M = alphaTab.model;
        score.stylesheet.singleTrackTrackNamePolicy = M.TrackNamePolicy.FirstSystem;
        score.stylesheet.multiTrackTrackNamePolicy = M.TrackNamePolicy.FirstSystem;
        score.stylesheet.firstSystemTrackNameMode = M.TrackNameMode.FullName;
        score.stylesheet.firstSystemTrackNameOrientation = M.TrackNameOrientation.Above;
      }
      setScoreTitle(score.title || "Sin título");
      setTracks(score.tracks.map((t) => ({ index: t.index, name: t.name || `Pista ${t.index + 1}` })));
      // Visibles: las que pidió el visor o, si cargó otro (renderScore directo), las que
      // AlphaTab va a pintar (api.tracks ya está fijado al saltar scoreLoaded).
      const painted = apiRef.current?.tracks.map((t) => t.index) ?? [];
      const shown = (nextVisibleRef.current ?? (painted.length ? painted : [0])).filter((i) => i < score.tracks.length);
      nextVisibleRef.current = null;
      setSelectedTracks(new Set(shown.length ? shown : score.tracks.slice(0, 1).map((t) => t.index)));
      setTrackPrograms(Object.fromEntries(score.tracks.map((t) => [t.index, t.playbackInfo?.program ?? 0])));
      // Instrumentos: por defecto SF2 con el programa GM de la pista; se respetan
      // las asignaciones guardadas por proyecto (incl. SFZ).
      const saved = loadPrefs(projectId).instruments;
      setTrackInstruments(
        Object.fromEntries(
          score.tracks.map((t) => [
            t.index,
            saved[t.index] ?? { engine: "sf2", program: t.playbackInfo?.program ?? 0 },
          ]),
        ),
      );
      // Prefs embebidas en un fichero Musix recién importado (orden garantizado:
      // se aplican aquí, tras los valores por defecto de la carga).
      const pend = pendingPrefsRef.current;
      if (pend) {
        if (pend.trackColors) setTrackColors(pend.trackColors);
        if (pend.descriptions) setTrackDescriptions(pend.descriptions);
        if (pend.instruments) setTrackInstruments(pend.instruments);
        if (pend.chordNotation) setChordNotation(pend.chordNotation);
        if (typeof pend.playbackPitch === "number") {
          setPlaybackPitch(pend.playbackPitch);
          playbackPitchRef.current = pend.playbackPitch;
        }
        if (pend.scales) setScaleAssignments(pend.scales);
        if (pend.visualizers) setVisualizers(pend.visualizers);
        if (pend.lockedTracks) setLockedTracks(pend.lockedTracks);
        pendingPrefsRef.current = null;
      }
      // Instrumentos: se proponen (ocultos) la primera vez; si no, se ajustan a las pistas.
      const loaded = api.score;
      setVisualizers((v) =>
        loaded
          ? v == null
            ? proposeVisualizers(summarizeTracks(loaded, {}))
            : sanitizeVisualizers(v, loaded.tracks.length)
          : v,
      );
      setHasScore(true);
      onScoreLoadedChange?.(true);
      setTrackVolumes({}); // por pista vuelve a 100% al cargar
      setSelection(null);
      setOverlay(null);
      setPlayedBeat(null);
      setSel([]); // los beats de la selección eran de la partitura anterior
      cursorRef.current = { beat: null, string: 3 };

      if (freshLoadRef.current) {
        // Partitura recién abierta (o recargada del servidor): nada pendiente de guardar.
        window.clearTimeout(autoTimerRef.current);
        revRef.current = 0;
        savedRevRef.current = 0;
        retryRef.current = 0;
        conflictRef.current = false;
        setSaveIssue(null);
        setDirty(false);
        undoRef.current = [];
        redoRef.current = [];
        setUndoCount(0);
        setRedoCount(0);
      }
    });

    // Cada vez que AlphaTab genera el MIDI (al cargar, al reproducir tras editar…) la
    // tabla de ticks trae la línea de tiempo real: el metrónomo la sigue.
    api.midiLoad.on(() => metro.setTimeline(metronomeTimeline(api)));
    api.playerPositionChanged.on((e) => {
      lastTickRef.current = e.currentTick;
      metro.sync(e.currentTick, e.isSeek);
    });
    api.playerReady.on(() => {
      setReady(true);
      api.masterVolume = masterVolRef.current;
      // Reaplica el pitch global de reproducción (transposición de player, no toca notación).
      if (playbackPitchRef.current !== 0 && api.score) {
        api.changeTrackTranspositionPitch(api.score.tracks, playbackPitchRef.current);
      }
    });
    api.playerStateChanged.on((e) => {
      const isPlaying = e.state === alphaTab.synth.PlayerState.Playing;
      setPlaying(isPlaying);
      if (isPlaying && metroOnRef.current) metro.start(api.tickPosition);
      else metro.stop();
      // Al pausar, AlphaTab lleva la posición al inicio del beat actual, pero en la
      // PRIMERA vez que suena (getBeatStart): pausar en la 2ª vuelta de una
      // repetición devolvía el cursor a la 1ª. Se corrige a la vuelta en curso.
      if (e.state === alphaTab.synth.PlayerState.Paused && !e.stopped) {
        const bars = playbackBars(api);
        const at = (t: number) => bars.find((b) => t >= b.start && t < b.end);
        const here = at(lastTickRef.current);
        const snapped = api.tickPosition;
        const snapOcc = at(snapped);
        if (here && snapOcc && snapOcc !== here) {
          api.tickPosition =
            snapOcc.masterBar === here.masterBar ? here.start + (snapped - snapOcc.start) : lastTickRef.current;
        }
      }
    });
    // Beat actualmente sonando → resaltado en la vista de letra (verso + pulso/acorde).
    api.playedBeatChanged.on((beat) => setPlayedBeat(beat));
    api.noteMouseDown.on((note) => selectNote(note));
    api.beatMouseDown.on((beat) => {
      // Mayús+clic: amplía la selección desde el ancla (o el cursor) hasta este beat,
      // en la misma voz y pentagrama; sirve para seleccionar compases enteros.
      const anchor = dragStartRef.current ?? cursorRef.current.beat;
      if (clickShiftRef.current && anchor && anchor !== beat && sameVoice(anchor, beat)) {
        dragStartRef.current = anchor;
        selectBeat(beat);
        setSel(beatsBetween(anchor, beat));
        return;
      }
      dragStartRef.current = beat;
      setSel([]); // un clic simple reinicia la selección múltiple
      selectBeat(beat);
    });
    // Arrastre sobre beats → selección múltiple (desde el beat inicial hasta el actual).
    api.beatMouseMove.on((beat) => {
      if (!draggingRef.current || !dragStartRef.current) return;
      if (beat === dragStartRef.current) {
        if (multiBeatsRef.current.length) setSel([]);
        return;
      }
      setSel(beatsBetween(dragStartRef.current, beat));
    });
    // Captura la Y del clic (fase de captura, antes que AlphaTab) para poder fijar el
    // tono según la altura donde se pincha en el pentagrama (líneas/espacios).
    const onDown = (e: MouseEvent) => {
      if (e.button === 2) {
        e.stopPropagation(); // el clic derecho lo atiende el menú contextual
        return;
      }
      if (e.button === 0) followTab(e.clientX, e.clientY);
      clickClientYRef.current = e.clientY;
      clickShiftRef.current = e.shiftKey;
      draggingRef.current = true;
    };
    const onUp = () => {
      draggingRef.current = false;
    };
    containerRef.current.addEventListener("mousedown", onDown, true);
    window.addEventListener("mouseup", onUp);
    api.postRenderFinished.on(() => {
      updateCursorOverlay();
      updateFillOverlay();
      updateMultiBoxes();
      setPostRenderTick((n) => n + 1);
      // Restaura el scroll tras un re-render por edición y lo "fija" durante unos
      // frames: el lazy-loading renderiza chunks después del postRenderFinished y
      // puede empujar el contenido, así que reafirmamos la posición varias veces.
      const save = scrollSaveRef.current;
      if (save && viewportRef.current) {
        pinScroll(save.top, save.left);
        scrollSaveRef.current = null;
      }
    });

    const container = containerRef.current;
    return () => {
      // Al salir del editor (navegación interna, sin beforeunload) con cambios aún sin
      // guardar: último guardado en segundo plano, si el autoguardado está activo.
      if (
        flushOnUnmount &&
        autosaveOnRef.current &&
        !conflictRef.current &&
        revRef.current !== savedRevRef.current &&
        api.score &&
        onSaveRef.current
      ) {
        try {
          const json = JSON.parse(alphaTab.model.JsonConverter.scoreToJson(api.score));
          const save = onSaveRef.current;
          // Si hay un guardado en vuelo, después de él (con el ETag que deje).
          void (inFlightRef.current ?? Promise.resolve())
            .catch(() => {})
            .then(() => save(json, { auto: true, force: false }))
            .catch(() => {});
        } catch (err) {
          console.warn("[guardar] al salir", err);
        }
      }
      window.clearTimeout(autoTimerRef.current);
      container?.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mouseup", onUp);
      metro.dispose();
      api.destroy();
      apiRef.current = null;
      metroRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Carga desde fichero / formato propio.
  useEffect(() => {
    if (apiRef.current && source && !scoreData) {
      freshLoadRef.current = true;
      setReady(false);
      apiRef.current.load(new Uint8Array(source));
    }
  }, [source, scoreData]);
  useEffect(() => {
    if (apiRef.current && scoreData && Object.keys(scoreData).length > 0) {
      freshLoadRef.current = true;
      setReady(false);
      apiRef.current.renderScore(alphaTab.model.JsonConverter.jsonToScore(JSON.stringify(scoreData)));
    }
  }, [scoreData]);

  // Ancho del lienzo de la partitura (para «compases por línea: por ancho»).
  const [canvasW, setCanvasW] = useState(0);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    // Oculto (vista de letra) mide 0: se conserva el último ancho real.
    const ro = new ResizeObserver(() => el.clientWidth > 0 && setCanvasW(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Compases por línea en uso (-1 = automático). «Por ancho»: los que quepan con el
  // ancho de compás pedido; el reparto lo hace AlphaTab estirándolos a toda la línea.
  // Alinear barras exige un número fijo: en «Automático» se usa el ancho de compás.
  const barsPerRow =
    view.alignment === "ordered"
      ? view.barsPerRow
      : (view.alignment === "width" || view.alignBars) && canvasW > 0
        ? Math.max(1, Math.floor(canvasW / view.barWidth))
        : -1;
  // Ajustes de vista.
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !hasScore) return;
    const d = api.settings.display;
    d.layoutMode = alphaTab.LayoutMode.Page;
    d.barsPerRow = barsPerRow;
    d.systemsLayoutMode =
      view.alignBars && barsPerRow > 0 ? alphaTab.SystemsLayoutMode.UniformBars : alphaTab.SystemsLayoutMode.Automatic;
    api.updateSettings();
    api.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.mode, view.frame, view.frameWidth, view.orientation, view.alignBars, barsPerRow, hasScore]);
  // Persistencia de vista y disposición (sobreviven a recargas).
  useEffect(() => saveView(view), [view]);
  useEffect(() => saveLayout(layout), [layout]);
  useEffect(() => {
    try {
      localStorage.setItem(
        prefsKey(projectId),
        JSON.stringify({ trackColors, chordNotation, instruments: trackInstruments, descriptions: trackDescriptions, playbackPitch, scales: scaleAssignments, visualizers, lockedTracks }),
      );
    } catch {
      /* ignore */
    }
  }, [trackColors, chordNotation, trackInstruments, trackDescriptions, playbackPitch, scaleAssignments, visualizers, lockedTracks, projectId]);
  // Catálogo de instrumentos (SFZ disponibles en el servidor) una vez. Solo para
  // cuentas con acceso a render; el resto no puede seleccionar instrumentos.
  useEffect(() => {
    if (!canRenderAudio) {
      setSfzCatalog([]);
      return;
    }
    api.listInstruments().then((c) => setSfzCatalog(c.sfz)).catch(() => setSfzCatalog([]));
  }, [canRenderAudio]);
  // Al recolocar bloques cambia el ancho del lienzo: re-renderiza para reflujo.
  useEffect(() => {
    const api = apiRef.current;
    if (api && hasScore) api.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.placement.tools, layout.placement.tracks]);

  // Metrónomo al día.
  useEffect(() => {
    metroRef.current?.configure(metroCfg);
    saveMetronomeConfig(metroCfg);
  }, [metroCfg]);
  useEffect(() => {
    if (metroRef.current) metroRef.current.speed = speed;
  }, [speed]);

  function startMetro() {
    metroRef.current?.start(apiRef.current?.tickPosition);
  }

  // ── Reproducción / navegación ──────────────────────────────────
  // El audio (MIDI + tabla de ticks) se regenera de forma diferida, no en cada
  // edición, para no sacudir el reproductor; se pone al día justo antes de
  // reproducir o de mover la posición. Regenerarlo devuelve el reproductor al
  // inicio, así que se conserva la posición: el mismo compás (y la misma vuelta,
  // si se repite) con el mismo desfase dentro de él.
  function ensureMidiFresh() {
    const api = apiRef.current;
    if (!api?.score || !midiDirtyRef.current) return;
    // Sonando, se sigue con el MIDI que suena (regenerarlo pararía la reproducción).
    if (api.playerState === alphaTab.synth.PlayerState.Playing) return;
    const old = playbackBars(api);
    const tick = api.tickPosition;
    let pos: { mb: alphaTab.model.MasterBar; index: number; occurrence: number; offset: number } | null = null;
    for (let i = 0; i < old.length; i++) {
      if (tick >= old[i].start && tick < old[i].end) {
        const mb = old[i].masterBar;
        const occurrence = old.slice(0, i).filter((o) => o.masterBar === mb).length;
        pos = { mb, index: mb.index, occurrence, offset: tick - old[i].start };
        break;
      }
    }
    try {
      api.loadMidiForScore();
    } catch (err) {
      console.error("[edit] loadMidiForScore", err);
    }
    midiDirtyRef.current = false;
    if (!pos) return;
    const fresh = playbackBars(api);
    // Mismo objeto de compás (sobrevive a insertar/borrar compases); si no, por índice.
    let same = fresh.filter((o) => o.masterBar === pos!.mb);
    if (!same.length) same = fresh.filter((o) => o.masterBar.index === Math.min(pos!.index, api.score!.masterBars.length - 1));
    const target = same[Math.min(pos.occurrence, same.length - 1)];
    if (target) api.tickPosition = target.start + Math.min(pos.offset, Math.max(0, target.end - target.start - 1));
  }
  function seekTo(tick: number) {
    const api = apiRef.current;
    if (api) api.tickPosition = Math.max(0, tick);
  }
  // Primera vez que suena el compás `index` (clic en el cronograma).
  function seekToBar(index: number) {
    const api = apiRef.current;
    if (!api?.score) return;
    ensureMidiFresh();
    const first = playbackBars(api).find((o) => o.masterBar.index === index);
    seekTo(first?.start ?? api.score.masterBars[index]?.start ?? 0);
  }
  const playPause = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    ensureMidiFresh();
    api.playPause();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function changeSpeed(value: number) {
    const v = clampSpeed(value);
    setSpeed(v);
    if (apiRef.current) apiRef.current.playbackSpeed = v;
  }
  function toggleMetronome() {
    setMetroOn((on) => {
      const next = !on;
      if (next && playing) startMetro();
      if (!next) metroRef.current?.stop();
      return next;
    });
  }
  function toggleInstruments() {
    setInstrumentsUi((u) => {
      const next = { ...u, open: !u.open };
      saveInstrumentsUi(next);
      return next;
    });
  }
  function updateVisualizer(c: VisualizerConfig) {
    setVisualizers((list) => (list ?? []).map((x) => (x.id === c.id ? c : x)));
  }
  function removeVisualizer(id: string) {
    setVisualizers((list) => (list ?? []).filter((x) => x.id !== id));
  }
  // Métricas distintas de la partitura, en orden de aparición (para las agrupaciones).
  function scoreMeters(): { numerator: number; denominator: number }[] {
    const seen = new Set<string>();
    const out: { numerator: number; denominator: number }[] = [];
    for (const mb of apiRef.current?.score?.masterBars ?? []) {
      const k = `${mb.timeSignatureNumerator}/${mb.timeSignatureDenominator}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ numerator: mb.timeSignatureNumerator, denominator: mb.timeSignatureDenominator });
    }
    return out;
  }
  function toggleLoop() {
    setLooping((l) => {
      const next = !l;
      if (apiRef.current) apiRef.current.isLooping = next;
      return next;
    });
  }
  function changeZoom(delta: number) {
    const next = Math.min(2, Math.max(0.5, Math.round((zoom + delta) * 100) / 100));
    setZoom(next);
    const api = apiRef.current;
    if (!api) return;
    api.settings.display.scale = next;
    api.updateSettings();
    api.render();
  }
  // ←/→: compás anterior/siguiente SEGÚN SUENA (con repeticiones y saltos), a
  // partir de la posición actual del reproductor.
  function seekBars(dir: 1 | -1) {
    const api = apiRef.current;
    if (!api) return;
    ensureMidiFresh();
    const bars = playbackBars(api);
    if (!bars.length) return;
    const cur = api.tickPosition;
    if (dir > 0) {
      const next = bars.find((b) => b.start > cur + 1);
      if (next) seekTo(next.start);
    } else {
      const prevs = bars.filter((b) => b.start < cur - 1);
      seekTo(prevs.length ? prevs[prevs.length - 1].start : 0);
    }
  }

  // ── Undo / redo ────────────────────────────────────────────────
  function currentJson(): string | null {
    const api = apiRef.current;
    return api?.score ? alphaTab.model.JsonConverter.scoreToJson(api.score) : null;
  }
  // Dónde está el cursor (para devolverlo ahí al deshacer/rehacer): por id de beat y,
  // si ese beat ya no existe, por pista/pentagrama/compás/voz.
  function cursorAt(): CursorAt | null {
    const { beat, string } = cursorRef.current;
    const v = (beat as any)?.voice;
    if (!beat || !v?.bar?.staff) return null;
    return { id: beat.id, t: v.bar.staff.track.index, s: v.bar.staff.index, b: v.bar.index, v: v.index, string };
  }
  function snapshot() {
    const j = currentJson();
    if (!j) return;
    undoRef.current.push({ json: j, at: cursorAt(), prefs: trackPrefsNow(), tracksVersion: tracksVersionRef.current });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    setUndoCount(undoRef.current.length);
    setRedoCount(0);
  }
  function trackPrefsNow(): TrackPrefs {
    return {
      trackColors,
      instruments: trackInstruments,
      descriptions: trackDescriptions,
      lockedTracks,
      visualizers,
    };
  }
  // Repone las preferencias por pista (y las escribe ya: scoreLoaded relee instrumentos).
  function applyTrackPrefs(p: TrackPrefs) {
    setTrackColors(p.trackColors);
    setTrackInstruments(p.instruments);
    setTrackDescriptions(p.descriptions);
    setLockedTracks(p.lockedTracks);
    lockedRef.current = new Set(p.lockedTracks);
    setVisualizers(p.visualizers);
    try {
      localStorage.setItem(prefsKey(projectId), JSON.stringify({ ...loadPrefs(projectId), ...p }));
    } catch {
      /* ignore */
    }
  }
  // Carga un modelo nuevo conservando qué pistas se ven (índices del modelo nuevo).
  function renderKeeping(score: alphaTab.model.Score, visible: Iterable<number>) {
    const n = score.tracks.length;
    let idx = [...new Set(visible)].filter((i) => i >= 0 && i < n).sort((a, b) => a - b);
    if (!idx.length) idx = n ? [0] : [];
    nextVisibleRef.current = idx;
    apiRef.current?.renderScore(score, idx);
  }
  function loadSnapshot(entry: UndoEntry) {
    const api = apiRef.current;
    if (!api) return;
    freshLoadRef.current = false;
    dragStartRef.current = null;
    // Solo si la lista de pistas cambió entre medias: si no, los índices siguen valiendo y
    // no se deshacen cambios de color o candado (no pasan por el historial).
    if (entry.prefs && entry.tracksVersion !== tracksVersionRef.current) {
      applyTrackPrefs(entry.prefs);
      tracksVersionRef.current = entry.tracksVersion ?? 0;
    }
    try {
      // Se siguen viendo las que se están pintando (el estado puede ir un render atrasado).
      const painted = api.tracks.map((t) => t.index);
      renderKeeping(alphaTab.model.JsonConverter.jsonToScore(entry.json), painted.length ? painted : selectedTracks);
      midiDirtyRef.current = true;
    } catch (err) {
      console.error("[edit] loadSnapshot", err);
    }
    // El cursor vuelve a donde estaba al hacer esa edición: el mismo beat (mismo id)
    // o, si ya no existe, el primero de su compás.
    const at = entry.at;
    const bars = at ? api.score?.tracks[at.t]?.staves[at.s]?.bars : null;
    if (at && bars?.length) {
      let beat: Beat | null = null;
      for (const bar of bars) for (const v of bar.voices) for (const b of v.beats) if (b.id === at.id) beat = b;
      const bar = bars[Math.min(at.b, bars.length - 1)];
      beat ??= bar.voices[at.v]?.beats[0] ?? bar.voices[0]?.beats[0] ?? null;
      if (beat) {
        cursorRef.current = { beat, string: at.string };
        caretStepRef.current = null;
        updateSelection();
      }
    }
    markDirty();
  }
  function undo() {
    const cur = currentJson();
    if (!undoRef.current.length || !cur) return;
    redoRef.current.push({ json: cur, at: cursorAt(), prefs: trackPrefsNow(), tracksVersion: tracksVersionRef.current });
    loadSnapshot(undoRef.current.pop()!);
    setUndoCount(undoRef.current.length);
    setRedoCount(redoRef.current.length);
  }
  function redo() {
    const cur = currentJson();
    if (!redoRef.current.length || !cur) return;
    undoRef.current.push({ json: cur, at: cursorAt(), prefs: trackPrefsNow(), tracksVersion: tracksVersionRef.current });
    loadSnapshot(redoRef.current.pop()!);
    setUndoCount(undoRef.current.length);
    setRedoCount(redoRef.current.length);
  }

  // Aviso breve en pantalla (no bloquea; desaparece solo).
  function showToast(text: string) {
    window.clearTimeout(toastTimerRef.current);
    toastRef.current = text;
    setToast({ id: Date.now(), text });
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
  }

  // ── Edición (cursor: compás + cuerda) ──────────────────────────
  function maxStrings(beat: Beat | null): number {
    const n = (beat as any)?.voice?.bar?.staff?.tuning?.length;
    return typeof n === "number" && n > 0 ? n : 6;
  }
  function noteAt(beat: Beat | null, string: number): Note | null {
    return (beat?.notes?.find((n) => n.string === string) as Note | undefined) ?? null;
  }
  // ¿Pentagrama con altura (no percusión)? La colocación por línea/espacio solo
  // tiene sentido en pentagramas tonales.
  function isPitched(beat: Beat): boolean {
    return (beat as any).voice?.bar?.clef !== alphaTab.model.Clef.Neutral;
  }
  // Semitonos de la altura ESCRITA (la que se ve en el pentagrama) sobre la real en
  // este beat: marcas de octava (del beat y de la clave) y transposición de lectura,
  // igual que AlphaTab al colocar las cabezas.
  function writtenOffset(beat: Beat): number {
    const bar = (beat as any).voice?.bar;
    return (
      ottavaShift(beat.ottava as number) +
      ottavaShift((bar?.clefOttava ?? 2) as number) -
      (bar?.staff?.displayTranspositionPitch ?? 0)
    );
  }
  // Geometría del pentagrama de notación estándar del compás del beat, sacada del
  // propio pentagrama (no de sus notas): Y de la línea superior, medio interlineado y
  // paso diatónico de esa línea según la clave. Funciona en sistemas sin notas y en
  // compases vacíos. `null` si el pentagrama no se ve (p. ej. solo tablatura).
  function staffGeometry(beat: Beat): { top: number; half: number; topStep: number } | null {
    const bl = (apiRef.current as any)?.renderer?.boundsLookup;
    const bar = (beat as any).voice?.bar;
    const staff = bar?.staff;
    if (!bl || !staff || !isPitched(beat) || !staff.showStandardNotation) return null;
    const all = bl.findBeats(beat);
    if (!all?.length) return null;
    // Orden de los pentagramas de una pista en AlphaTab: barras (slash), estándar,
    // numérica, tablatura.
    const vb = all[Math.min(staff.showSlash ? 1 : 0, all.length - 1)].barBounds.visualBounds;
    // El renderer mide 4 interlineados (5 líneas); su Y es la de la línea superior.
    return { top: vb.y, half: vb.h / 8, topStep: clefTopStep(bar.clef as number) };
  }
  // Paso diatónico por defecto del caret en una posición vacía: en un compás sin notas,
  // la línea central de la clave; si no, el de la nota previa (continuidad melódica).
  function defaultCaretStep(beat: Beat): number {
    const bar0 = (beat as any).voice?.bar;
    const keySig = bar0?.keySignature as number;
    const middle = clefMiddleStep((bar0?.clef ?? 4) as number);
    const voiceIdx = (beat as any).voice?.index ?? 0;
    if (!(bar0?.voices?.[voiceIdx]?.beats ?? []).some((b: Beat) => b.notes?.length)) return middle;
    // recorre hacia atrás beats del mismo voice (este compás y anteriores)
    let bar = bar0;
    let beats: Beat[] = bar?.voices?.[voiceIdx]?.beats ?? [];
    let idx = (beat as any).index - 1;
    while (bar) {
      for (let i = idx; i >= 0; i--) {
        const prev = beats[i];
        const n = prev?.notes?.find((x) => !x.isPercussion);
        if (n) return diatonicStepFromMidi(n.calculateRealValue(true, false) + writtenOffset(prev), keySig);
      }
      bar = bar.previousBar;
      beats = bar?.voices?.[voiceIdx]?.beats ?? [];
      idx = beats.length - 1;
    }
    return middle;
  }
  // Información del caret en la posición actual (para etiqueta + overlay).
  function caretInfo(beat: Beat, string: number) {
    const note = noteAt(beat, string);
    const placement = !note && isPitched(beat);
    if (!placement) return { note, placement, displayMidi: null as number | null };
    const geom = staffGeometry(beat);
    if (caretStepRef.current == null) caretStepRef.current = defaultCaretStep(beat);
    const keySig = (beat as any).voice?.bar?.keySignature as number;
    return { note, placement, geom, displayMidi: midiFromDiatonicStep(caretStepRef.current, keySig) };
  }
  function updateSelection() {
    const { beat, string } = cursorRef.current;
    if (!beat) {
      setSelection(null);
      setOverlay(null);
      return;
    }
    const barIndex = (beat as any).voice?.bar?.index;
    const info = caretInfo(beat, string);
    // Nombre de nota = altura ESCRITA (lo que se ve en el pentagrama): real + octavas −
    // transposición de lectura. Así el caret y la nota colocada coinciden.
    const off = writtenOffset(beat);
    let label: string;
    if (info.placement) label = `colocar · ${midiToName(info.displayMidi!)} · Enter`;
    else if (info.note?.isStringed)
      label = `cuerda ${info.note.string} · traste ${info.note.fret} · ${midiToName(info.note.realValue + off)}`;
    else if (info.note && !info.note.isPercussion) label = midiToName(info.note.realValue + off);
    else if (info.note) label = "percusión";
    else label = "posición vacía";
    const bar = (beat as any).voice?.bar;
    const mb = bar?.masterBar;
    // Estado de las marcas: articulaciones sobre todo el beat; técnicas, la nota señalada.
    const all: Note[] = beat.notes ?? [];
    const tech: Note[] = info.note ? [info.note] : all;
    const every = (ns: Note[], f: (n: Note) => boolean) => ns.length > 0 && ns.every(f);
    const bendMax = tech[0]?.hasBend ? (tech[0].maxBendPoint?.value ?? 0) : 0;
    setSelection({
      bar: typeof barIndex === "number" ? barIndex + 1 : null,
      label,
      hasBeat: true,
      hasNote: !!info.note,
      dynamics: beat.dynamics as unknown as number,
      triplet: beat.hasTuplet,
      tie: !!info.note?.isTieDestination || !!(info.note as any)?.isTieOrigin,
      dots: beat.dots ?? 0,
      crescendo: beat.crescendo as unknown as number,
      clef: bar?.clef ?? 0,
      keySig: bar?.keySignature ?? 0,
      timeNum: mb?.timeSignatureNumerator ?? 4,
      timeDen: mb?.timeSignatureDenominator ?? 4,
      repeatStart: !!mb?.isRepeatStart,
      repeatEnd: !!mb?.isRepeatEnd,
      endings: mb?.alternateEndings ?? 0,
      directions: mb?.directions ? Array.from(mb.directions as Set<number>) : [],
      track: bar?.staff?.track?.index ?? -1,
      text: beat.text ?? "",
      lyric: beat.lyrics?.[0] ?? "",
      chordId: beat.chordId ?? null,
      beatId: (beat as any).id ?? -1,
      section: mb?.section?.text ?? "",
      tempo: mb ? tempoAt(mb) : 120,
      tempoHere: !!mb?.tempoAutomations?.length,
      stringed: !!bar?.staff?.tuning?.length && !bar?.staff?.isPercussion,
      slur: tech.some((n) => n.isSlurOrigin),
      staccato: every(all, (n) => n.isStaccato),
      accent: every(all, (n) => n.accentuated === all[0].accentuated) ? (all[0].accentuated as number) : 0,
      fermata: !!mb?.fermata?.has(beat.playbackStart),
      hammer: every(tech, (n) => n.isHammerPullOrigin),
      slideIn: tech.length ? (tech[0].slideInType as number) : 0,
      slideOut: tech.length ? (tech[0].slideOutType as number) : 0,
      palmMute: every(tech, (n) => n.isPalmMute),
      vibrato: every(tech, (n) => n.vibrato !== alphaTab.model.VibratoType.None),
      bend: bendMax,
    });
    updateCursorOverlay();
  }
  // Marca los compases cuya duración no cuadra con la métrica, en todas las pistas
  // visibles, sus pentagramas y sus voces con contenido (las voces vacías no
  // cuentan). La anacrusa puede ser incompleta. Se recalcula tras cada render: las
  // posiciones de todos los compases existen al maquetar, aunque se pinten después
  // (render perezoso), así que también se marcan los que aún no se ven.
  function updateFillOverlay() {
    const api = apiRef.current;
    const bl = (api as any)?.renderer?.boundsLookup;
    if (!api || !bl || !api.tracks?.length) {
      setFillBoxes((b) => (b.length ? [] : b));
      return;
    }
    const multiTrack = api.tracks.length > 1;
    const boxes: { x: number; y: number; w: number; h: number; over: boolean; text: string }[] = [];
    for (const track of api.tracks) {
      for (const staff of track.staves) {
        for (const bar of staff.bars) {
          const issues: { over: boolean; text: string }[] = [];
          bar.voices.forEach((voice, vi) => {
            // Voces vacías (también la 1ª en compases vacíos de Guitar Pro): no cuentan.
            if (!voiceHasContent(voice)) return;
            const { content, capacity } = voiceFill(bar, vi);
            if (capacity <= 0 || content === capacity) return;
            if (content < capacity && bar.masterBar.isAnacrusis) return;
            if (bar.masterBar.isFreeTime) return; // tiempo libre: sin capacidad fija
            const where = [
              multiTrack ? track.name || `Pista ${track.index + 1}` : "",
              track.staves.length > 1 ? `pentagrama ${staff.index + 1}` : "",
              vi > 0 || bar.voices.filter(voiceHasContent).length > 1 ? `voz ${vi + 1}` : "",
            ]
              .filter(Boolean)
              .join(", ");
            const msg = fillMessage(bar, content, capacity);
            issues.push({ over: content > capacity, text: where ? `${msg} (${where})` : msg });
          });
          if (!issues.length) continue;
          const fb = bar.voices[0]?.beats[0];
          const bb = fb ? bl.findBeat(fb) : null;
          if (!bb) continue; // sin posición (aún sin maquetar)
          const vb = bb.barBounds.visualBounds;
          boxes.push({
            x: vb.x,
            y: vb.y,
            w: vb.w,
            h: vb.h,
            over: issues.some((i) => i.over),
            text: issues.map((i) => i.text).join("\n"),
          });
        }
      }
    }
    setFillBoxes(boxes);
  }
  // Dibuja el cursor: caja sobre el beat + caret/nota o cabeza fantasma de colocación.
  function updateCursorOverlay() {
    const api = apiRef.current;
    const beat = cursorRef.current.beat;
    const bl = (api as any)?.renderer?.boundsLookup;
    if (!api || !beat || !bl) {
      setOverlay(null);
      return;
    }
    const bb = bl.findBeat(beat);
    if (!bb) {
      setOverlay(null);
      return;
    }
    const staff = bb.barBounds.visualBounds;
    const vb = bb.visualBounds;
    const info = caretInfo(beat, cursorRef.current.string);
    let ghost: { x: number; y: number; r: number } | null = null;
    let caretY = staff.y + staff.h / 2; // 3ª línea por defecto
    if (info.note) {
      const head = bb.notes?.find((n: any) => n.note === info.note)?.noteHeadBounds;
      caretY = head ? head.y + head.h / 2 : vb.y + vb.h / 2;
    } else if (info.placement && info.geom && caretStepRef.current != null) {
      // Cabeza fantasma en su línea/espacio, medida sobre el propio pentagrama.
      const g = info.geom;
      const gy = g.top + (g.topStep - caretStepRef.current) * g.half;
      caretY = gy;
      ghost = { x: vb.x + vb.w / 2, y: gy, r: g.half };
    }
    setOverlay({
      box: { x: vb.x, y: staff.y, w: Math.max(vb.w, 6), h: staff.h },
      caretX: vb.x - 2,
      caretY,
      caretW: Math.max(vb.w, 14) + 4,
      ghost,
    });
  }
  // Nombre de la pista si `beat` pertenece a una pista con candado (si no, null).
  function lockedBeat(beat: Beat | null | undefined): string | null {
    const track = (beat as any)?.voice?.bar?.staff?.track as alphaTab.model.Track | undefined;
    if (!track || !lockedRef.current.has(track.index)) return null;
    return track.name || `Pista ${track.index + 1}`;
  }
  // Quita la selección (cursor, rango y caret).
  function clearSelection() {
    if (document.querySelector('[role="dialog"]')) return; // Esc ya cierra el diálogo
    caretStepRef.current = null;
    dragStartRef.current = null;
    cursorRef.current = { beat: null, string: cursorRef.current.string };
    setSel([]);
    updateSelection();
  }
  function toggleLock(index: number) {
    const locking = !lockedTracks.includes(index);
    setLockedTracks((prev) => (locking ? [...prev, index].sort((a, b) => a - b) : prev.filter((i) => i !== index)));
    const next = new Set(lockedRef.current);
    if (locking) next.add(index);
    else next.delete(index);
    lockedRef.current = next;
  }
  // Las pistas con candado admiten anotaciones (acorde, texto, letra, sección) pero no
  // cambios en sus notas: las operaciones que las tocan empiezan por aquí.
  function blockLocked(): boolean {
    const name = lockedBeat(cursorRef.current.beat) ?? multiBeatsRef.current.map(lockedBeat).find(Boolean) ?? null;
    if (!name) return false;
    showToast(`«${name}» está bloqueada: solo admite anotaciones (acordes, textos, letra)`);
    return true;
  }
  function selectNote(note: Note) {
    caretStepRef.current = null;
    cursorRef.current = { beat: note.beat, string: note.string };
    updateSelection();
  }
  function selectBeat(beat: Beat) {
    caretStepRef.current = null;
    let s = Math.min(Math.max(cursorRef.current.string, 1), maxStrings(beat));
    // Si la cuerda actual está vacía pero el beat tiene notas, salta a una nota
    // real (la primera) para que el cursor caiga sobre algo editable, no en
    // "posición vacía". Mejora clicar un compás sin acertar la cabeza exacta.
    if (!noteAt(beat, s) && beat.notes?.length) s = beat.notes[0].string;
    cursorRef.current = { beat, string: s };
    // En posición de colocación, el tono lo fija la ALTURA del clic (línea/espacio).
    if (!noteAt(beat, s) && isPitched(beat) && clickClientYRef.current != null) {
      const g = staffGeometry(beat);
      const wrap = containerRef.current?.parentElement;
      if (g && wrap) {
        const canvasY = clickClientYRef.current - wrap.getBoundingClientRect().top;
        caretStepRef.current = Math.round(g.topStep - (canvasY - g.top) / g.half);
      }
    }
    clickClientYRef.current = null;
    updateSelection();
  }
  // Tras una edición: recalcula (finish) y re-renderiza. Usamos el RENDER PARCIAL
  // de AlphaTab: con `firstChangedMasterBar` solo se re-maqueta desde ese compás y
  // con `reuseViewport` se reutilizan los chunks del DOM ya pintados → sin parpadeo
  // ni salto de scroll. El audio se regenera de forma diferida (hasta pulsar play).
  // Reafirma la posición de scroll durante ~6 frames tras una edición, para
  // contrarrestar el reflow que provoca el lazy-loading de chunks posteriores.
  function pinScroll(top: number, left: number) {
    const vp = viewportRef.current;
    if (!vp) return;
    let n = 0;
    const tick = () => {
      if (!viewportRef.current) return;
      viewportRef.current.scrollTop = top;
      viewportRef.current.scrollLeft = left;
      if (++n < 6) requestAnimationFrame(tick);
    };
    tick();
  }
  // `full`: render completo (reconstruye TODO el boundsLookup). Necesario en cambios
  // ESTRUCTURALES (añadir/quitar compases): el render parcial con `firstChangedMasterBar`
  // solo limpia el lookup desde ese compás, pero si el compás es nuevo cae a re-layout
  // completo dejando bounds viejos → `findBeat` devolvería posiciones erróneas.
  function refresh(changedBeat?: Beat | null, opts?: { full?: boolean }) {
    const api = apiRef.current;
    if (!api?.score) return;
    const vp = viewportRef.current;
    if (vp) scrollSaveRef.current = { top: vp.scrollTop, left: vp.scrollLeft };
    const beat = changedBeat ?? cursorRef.current.beat;
    const barIdx = (beat as any)?.voice?.bar?.masterBar?.index;
    try {
      // Los grupos de repetición (inicio/fin, vueltas) que usa la reproducción no se
      // recalculan solos al editar: sin esto, una repetición añadida no sonaba hasta
      // recargar. Es barato (un recorrido por los compases).
      api.score.rebuildRepeatGroups();
      sanitizeLinks(api.score);
      api.score.finish(api.settings);
      if (!opts?.full && typeof barIdx === "number" && barIdx >= 0) {
        api.render({ firstChangedMasterBar: barIdx, reuseViewport: true });
      } else {
        api.render();
      }
      midiDirtyRef.current = true;
    } catch (err) {
      console.error("[edit] refresh", err);
    }
    markDirty();
    for (const cb of editListenersRef.current) {
      try {
        cb(beat ?? null);
      } catch (err) {
        console.error("[edit] onEdit", err);
      }
    }
  }
  // Antes de recalcular tras una edición: quita los enlaces entre notas que apuntan a
  // notas que ya no están (borradas, pegadas encima…) y deja a cero los que AlphaTab
  // deriva en `finish` (hammer/pull, slides, arcos de efecto) para que se recalculen
  // con lo que hay ahora; `finish` los crea pero nunca los borra, así que un H/P
  // quitado seguiría dibujándose y sonando. Además, al guardar, el JSON referenciaría
  // ids inexistentes y al recargar fallaría el enlace.
  function sanitizeLinks(score: alphaTab.model.Score) {
    const live = new Set<Note>();
    const beats: Beat[] = [];
    for (const t of score.tracks)
      for (const st of t.staves)
        for (const b of st.bars)
          for (const v of b.voices)
            for (const bt of v.beats) {
              beats.push(bt);
              for (const n of bt.notes) live.add(n);
            }
    const gone = (n: Note | null) => !!n && !live.has(n);
    for (const n of live) {
      if (gone(n.slurDestination)) n.slurDestination = null;
      if (gone(n.slurOrigin)) n.slurOrigin = null;
      if (n.isSlurDestination && !n.slurOrigin) n.isSlurDestination = false;
      if (gone(n.tieOrigin)) n.tieOrigin = null;
      if (gone(n.tieDestination)) n.tieDestination = null;
      n.hammerPullOrigin = null;
      n.hammerPullDestination = null;
      n.slideTarget = null;
      n.slideOrigin = null;
      n.isEffectSlurOrigin = false;
      n.hasEffectSlur = false;
      n.effectSlurOrigin = null;
      n.effectSlurDestination = null;
      (n as any).effectSlur = null;
    }
    for (const b of beats) {
      b.isEffectSlurOrigin = false;
      b.effectSlurOrigin = null;
      b.effectSlurDestination = null;
    }
  }
  function setFret(value: number) {
    if (blockLocked()) return;
    const { beat, string } = cursorRef.current;
    if (!beat) return;
    snapshot();
    const v = clampFret(value);
    const existing = noteAt(beat, string);
    if (existing) {
      existing.fret = v;
    } else {
      const note = new alphaTab.model.Note();
      note.id = maxNoteId() + 1;
      note.string = string;
      note.fret = v;
      if (beat.isRest) {
        beat.duration = placeDurationRef.current; // figura elegida
        beat.dots = placeDotsRef.current;
      }
      try {
        beat.isEmpty = false; // voz de relleno (GP): con nota ya es contenido
        beat.addNote(note);
      } catch (err) {
        console.error("[edit] addNote", err);
        return;
      }
    }
    updateSelection();
    refresh();
  }
  function fretDigit(d: number) {
    if (!cursorRef.current.beat) return;
    const now = Date.now();
    const buf = fretBufRef.current;
    const combined = now - buf.t < 900 ? buf.value * 10 + d : d;
    const v = combined <= MAX_FRET ? combined : d;
    fretBufRef.current = { value: v, t: now };
    setFret(v);
  }
  // Supr: sobre una NOTA la quita (si era la única, el beat queda en silencio).
  // Sobre un SILENCIO: si el compás solo tiene silencios, borra el compás (en todas las
  // pistas); si no, elimina la posición (el beat). Con selección múltiple, ver
  // deleteSelection. Sin diálogos: Ctrl+Z deshace.
  function deleteAtCursor() {
    if (blockLocked()) return;
    if (multiBeatsRef.current.length > 1) {
      deleteSelection();
      return;
    }
    const { beat, string } = cursorRef.current;
    if (!beat) return;
    const note = noteAt(beat, string);
    if (note) {
      snapshot();
      try {
        beat.removeNote(note);
      } catch (err) {
        console.error("[edit] removeNote", err);
      }
      updateSelection();
      refresh(beat);
      return;
    }
    const voice = (beat as any).voice;
    const bar = voice?.bar;
    const score = apiRef.current?.score;
    // Compás sin notas (solo silencios o vacío) → borrar el compás entero.
    if (bar && score && barIsRestOnly(bar)) {
      const why = masterBarBlocker(bar.index);
      if (!why) {
        snapshot();
        deleteMasterBars([bar.index]);
        showToast("Compás borrado · Ctrl+Z para deshacer");
        return;
      }
      if (voice.beats.length <= 1) {
        showToast(why);
        return;
      }
    }
    // silencio → eliminar la posición
    const beats: Beat[] = voice?.beats ?? [];
    if (beats.length <= 1) return; // único beat del compás: no dejamos el compás sin posiciones
    snapshot();
    const idx = (beat as any).index;
    beats.splice(idx, 1);
    beats.forEach((b, i) => (b.index = i));
    caretStepRef.current = null;
    cursorRef.current = { beat: beats[Math.max(0, idx - 1)], string };
    updateSelection();
    refresh(undefined, { full: true }); // cambio estructural
  }
  // ¿El compás (todas sus voces) solo tiene silencios?
  function barIsRestOnly(bar: alphaTab.model.Bar): boolean {
    return bar.voices.every((v) => v.beats.every((b) => !b.notes?.length));
  }
  // Motivo por el que no se puede borrar el compás `index` de la partitura (o null):
  // queda al menos un compás, y no se borran notas de otras pistas sin avisar.
  function masterBarBlocker(index: number): string | null {
    const score = apiRef.current?.score;
    if (!score || score.masterBars.length <= 1) return "La partitura necesita al menos un compás";
    for (const t of score.tracks)
      for (const st of t.staves) {
        const b = st.bars[index];
        if (b && !barIsRestOnly(b)) return `El compás ${index + 1} tiene notas en otra pista`;
      }
    return null;
  }
  // Supr con selección múltiple, en dos tiempos: 1º vacía lo seleccionado (las notas
  // pasan a silencios; un compás seleccionado entero queda como silencio de compás);
  // 2º, si ya no había notas, borra los compases que han quedado vacíos.
  function deleteSelection() {
    if (blockLocked()) return;
    const sel = multiBeatsRef.current;
    if (sel.length < 2) return;
    snapshot();
    if (sel.some((b) => b.notes?.length)) {
      const fresh = clearBeats(sel);
      setSel(fresh);
      cursorRef.current = { beat: fresh[0], string: cursorRef.current.string };
      dragStartRef.current = fresh[0];
      updateSelection();
      refresh(fresh[0], { full: true });
      showToast("Selección vaciada · Supr otra vez borra los compases vacíos");
      return;
    }
    const bars = [...new Set(sel.map((b) => (b as any).voice.bar as alphaTab.model.Bar))];
    const candidates = bars.filter(barIsRestOnly).map((b) => b.index);
    const blocked = candidates.filter((i) => masterBarBlocker(i)?.includes("otra pista"));
    let del = candidates.filter((i) => !blocked.includes(i));
    const total = apiRef.current?.score?.masterBars.length ?? 0;
    if (del.length >= total) del = del.slice(1); // al menos un compás
    if (!del.length) {
      undoRef.current.pop();
      setUndoCount(undoRef.current.length);
      showToast(blocked.length ? "Los compases tienen notas en otras pistas" : "No hay compases vacíos que borrar");
      return;
    }
    setSel([]);
    dragStartRef.current = null;
    deleteMasterBars(del);
    const kept = blocked.length ? ` · ${blocked.length} con notas en otras pistas se conservan` : "";
    showToast(`${del.length === 1 ? "Compás borrado" : `${del.length} compases borrados`}${kept} · Ctrl+Z para deshacer`);
  }
  // Vacía los beats dados (misma voz): un compás seleccionado entero queda con un
  // silencio de compás completo; en los demás, cada beat pasa a silencio de su misma
  // figura. Devuelve los beats que ocupan ahora la selección.
  function clearBeats(beats: Beat[]): Beat[] {
    const M = alphaTab.model;
    let nextId = maxBeatId() + 1;
    const out: Beat[] = [];
    const byBar = new Map<any, Beat[]>();
    for (const b of beats) {
      const v = (b as any).voice;
      byBar.set(v, [...(byBar.get(v) ?? []), b]);
    }
    for (const [voice, list] of byBar) {
      const whole = list.length === voice.beats.length;
      const make = (src: Beat | null) => {
        const r = new M.Beat();
        r.id = nextId++;
        if (src) {
          r.duration = src.duration;
          r.dots = src.dots;
          r.tupletNumerator = src.tupletNumerator;
          r.tupletDenominator = src.tupletDenominator;
        } else r.duration = M.Duration.Whole;
        return r;
      };
      const made: Beat[] = [];
      const repl: Beat[] = whole
        ? [make(null)]
        : voice.beats.flatMap((b: Beat) => {
            if (!list.includes(b)) return [b];
            // Las notas de adorno no ocupan tiempo: se quitan sin dejar silencio.
            if (b.graceType !== M.GraceType.None) return [];
            const r = make(b);
            made.push(r);
            return [r];
          });
      voice.beats.splice(0, voice.beats.length);
      for (const b of repl) {
        b.voice = voice;
        voice.beats.push(b);
      }
      voice.beats.forEach((b: Beat, i: number) => (b.index = i));
      out.push(...(whole ? repl : made));
    }
    // Solo había notas de adorno: queda el primer beat de la primera voz tocada.
    if (!out.length) out.push((beats[0] as any).voice.beats[0]);
    return out;
  }
  // ── Copiar, cortar y pegar ─────────────────────────────────────
  // Copia la selección (o el beat del cursor) con sus notas y efectos. Devuelve el
  // texto para el portapapeles del sistema; también queda en memoria. `cut`: además
  // vacía lo copiado (como el primer Supr), en un solo paso de deshacer.
  function copySelection(cut: boolean): string | null {
    if (cut && blockLocked()) return null;
    const beats = targetBeats();
    if (!beats.length) return null;
    const clip = copyBeats(beats);
    clipRef.current = clip;
    const n = beats.length;
    const what = n === 1 ? "1 posición" : `${n} posiciones`;
    if (cut && beats.some((b) => b.notes?.length)) {
      snapshot();
      const fresh = clearBeats(beats);
      if (n > 1) {
        setSel(fresh);
        dragStartRef.current = fresh[0];
      }
      caretStepRef.current = null;
      cursorRef.current = { beat: fresh[0], string: cursorRef.current.string };
      updateSelection();
      refresh(fresh[0], { full: true });
      showToast(`${what} ${n === 1 ? "cortada" : "cortadas"} · Ctrl+V pega en el cursor`);
    } else {
      showToast(`${what} ${n === 1 ? "copiada" : "copiadas"} · Ctrl+V pega en el cursor`);
    }
    return clipToText(clip);
  }
  // Pega desde el texto del portapapeles del sistema (si es de Musix) o, si está
  // vacío, desde la copia en memoria. Cualquier otro texto se ignora.
  function pasteFromText(text: string | null) {
    let clip = parseClipText(text);
    if (!clip) {
      if (text && text.trim()) {
        showToast("El portapapeles no contiene notas de Musix");
        return;
      }
      clip = clipRef.current;
    }
    if (!clip) {
      showToast("Nada que pegar: copia antes con Ctrl+C");
      return;
    }
    if (!cursorRef.current.beat) {
      showToast("Elige dónde pegar: clic en un compás");
      return;
    }
    pasteClip(clip);
  }
  // Pega en el cursor SOBRESCRIBIENDO hacia delante (como Guitar Pro): lo pegado ocupa
  // su duración desde el beat del cursor, reparte los beats por los compases (crea
  // compases al final si hace falta) y rellena con silencios los huecos que quedan
  // (final de compás que no admite el beat siguiente, resto de un beat a medio pisar).
  // En cuerda recalcula cuerda/traste con la afinación de destino; lo que no cabe se
  // omite y se avisa. Un solo paso de deshacer.
  function pasteClip(clip: Clip) {
    if (blockLocked()) return;
    const cur = cursorRef.current.beat;
    const score = apiRef.current?.score;
    if (!cur || !score) return;
    const M = alphaTab.model;
    const startVoice = (cur as any).voice;
    const voiceIdx: number = startVoice.index;
    const staff = startVoice.bar.staff as alphaTab.model.Staff;
    snapshot();
    let nextBeatId = maxBeatId() + 1;
    let nextNoteId = maxNoteId() + 1;
    const { beats: built, skipped } = buildBeats(clip, {
      staff,
      maxFret: MAX_FRET,
      nextBeatId: () => nextBeatId++,
      nextNoteId: () => nextNoteId++,
    });
    // Acordes que el pentagrama de destino aún no conoce.
    for (const cb of clip.beats) {
      if (!cb.chord || staff.chords?.get(cb.chord.id)) continue;
      const chord = new M.Chord();
      chord.name = cb.chord.name;
      chord.showName = true;
      chord.showDiagram = false;
      chord.showFingering = false;
      chord.strings = [];
      staff.addChord(cb.chord.id, chord);
    }
    const rest = (ticks: number): Beat[] =>
      splitTicks(ticks).map((f) => {
        const r = new M.Beat();
        r.id = nextBeatId++;
        r.duration = f.duration;
        r.dots = f.dots;
        return r;
      });
    // Cola de beats a colocar con su duración. Un silencio de compás completo copiado
    // vale lo que su compás de origen: se escribe con figuras que sumen eso.
    const queue: { beat: Beat; ticks: number; pasted: boolean }[] = [];
    built.forEach((b, i) => {
      const ticks = clip.beats[i].ticks;
      const own = durationTicks(b.duration as number, b.dots, b.tupletNumerator, b.tupletDenominator);
      if (!b.notes.length && own !== ticks) for (const r of rest(ticks)) queue.push({ beat: r, ticks: beatTicksOf(r), pasted: true });
      else queue.push({ beat: b, ticks, pasted: true });
    });
    const ensureVoice = (bar: alphaTab.model.Bar) => {
      while (bar.voices.length <= voiceIdx) {
        const v = new M.Voice();
        const b = new M.Beat();
        b.id = nextBeatId++;
        b.duration = M.Duration.Whole;
        b.isEmpty = true;
        v.addBeat(b);
        bar.addVoice(v);
      }
      return bar.voices[voiceIdx];
    };
    // Desfase (ticks) del cursor dentro de su compás.
    let pos = 0;
    for (const b of startVoice.beats as Beat[]) {
      if (b === cur) break;
      pos += beatTicks(b);
    }
    let bar: alphaTab.model.Bar | null = startVoice.bar;
    const placed: Beat[] = [];
    while (queue.length) {
      if (!bar) {
        appendBar(voiceIdx);
        bar = staff.bars[staff.bars.length - 1];
      }
      const cap = bar.masterBar.calculateDuration(false);
      const voice = ensureVoice(bar);
      const here: Beat[] = [];
      let end = pos;
      while (queue.length) {
        const q = queue[0];
        // Cabe en lo que queda del compás; o es más largo que un compás entero y
        // empieza en un compás vacío (se coloca igual: queda marcado como excedido).
        if (end + q.ticks <= cap || (end === 0 && !here.length)) {
          here.push(q.beat);
          if (q.pasted) placed.push(q.beat);
          end += q.ticks;
          queue.shift();
          if (end >= cap) break;
        } else break;
      }
      // Lo siguiente no cabe en este compás: silencio hasta la barra y al siguiente.
      if (queue.length && end < cap) {
        here.push(...rest(cap - end));
        end = cap;
      }
      replaceSpan(voice, pos, end, here, cap, rest);
      bar = bar.nextBar;
      pos = 0;
    }
    // Cursor: justo después de lo pegado, para que pegar otra vez continúe detrás. Si
    // lo pegado llega al final de la partitura, se crea un compás (como → al final).
    const last = placed[placed.length - 1];
    const lv = (last as any)?.voice;
    let after: Beat | null = lv?.beats[(last as any).index + 1] ?? lv?.bar?.nextBar?.voices?.[voiceIdx]?.beats?.[0];
    if (!after && last) after = appendBar(voiceIdx);
    after ??= last ?? cur;
    setSel([]);
    dragStartRef.current = null;
    caretStepRef.current = null;
    cursorRef.current = { beat: after, string: cursorRef.current.string };
    updateSelection();
    refresh(placed[0] ?? after, { full: true });
    const n = clip.beats.length;
    const kindMismatch = (clip.kind === "percussion") !== staff.isPercussion;
    const omit = skipped
      ? ` · ${skipped} ${skipped === 1 ? "nota omitida" : "notas omitidas"} (${
          kindMismatch ? "percusión y altura no se mezclan" : "no caben en la afinación"
        })`
      : "";
    showToast(`${n === 1 ? "1 posición pegada" : `${n} posiciones pegadas`}${omit} · Ctrl+Z para deshacer`);
  }
  // Ticks de un beat recién creado (aún sin `finish`).
  function beatTicksOf(b: Beat): number {
    return durationTicks(b.duration as number, b.dots, b.tupletNumerator, b.tupletDenominator);
  }
  // Sustituye en `voice` lo que suena en [a, b) por `beats`. Lo anterior y lo posterior
  // se conservan; un beat a medio pisar se sustituye por silencios en la parte que no
  // se pisa. Un silencio de compás completo cuenta como todo el compás.
  function replaceSpan(
    voice: alphaTab.model.Voice,
    a: number,
    b: number,
    beats: Beat[],
    cap: number,
    rest: (ticks: number) => Beat[],
  ) {
    const old = voice.beats.slice();
    const fullRest = old.length === 1 && !old[0].notes.length;
    const before: Beat[] = [];
    const after: Beat[] = [];
    let head = 0;
    let tail = 0;
    let t = 0;
    for (const ob of old) {
      const d = fullRest ? cap : beatTicks(ob);
      const s0 = t;
      const e0 = t + d;
      t = e0;
      if (e0 <= a) before.push(ob);
      else if (s0 >= b) after.push(ob);
      else {
        if (s0 < a) head += a - s0;
        if (e0 > b) tail += e0 - b;
      }
    }
    const list = [...before, ...rest(head), ...beats, ...rest(tail), ...after];
    voice.beats.splice(0, voice.beats.length);
    list.forEach((x, i) => {
      x.voice = voice;
      x.index = i;
      voice.beats.push(x);
    });
  }

  // ↑↓: sobre una NOTA la mueven una línea/espacio (paso diatónico con la armadura del
  // compás); con Mayús, un semitono (cromático). Sobre una posición VACÍA mueven el
  // caret por paso diatónico mostrando la cabeza fantasma; Enter coloca la nota.
  // Con selección múltiple, mueven todas las notas seleccionadas.
  function changePitch(delta: 1 | -1, chromatic = false) {
    if (blockLocked()) return;
    if (multiBeatsRef.current.length > 1) {
      const notes = multiBeatsRef.current.flatMap((b) => b.notes ?? []).filter((n) => !n.isPercussion);
      if (!notes.length) return;
      snapshot();
      for (const n of notes) {
        if (chromatic) shiftNote(n, delta);
        else stepNote(n, delta);
      }
      updateSelection();
      refresh(multiBeatsRef.current[0]);
      return;
    }
    const { beat, string } = cursorRef.current;
    if (!beat) return;
    const note = noteAt(beat, string);
    if (!note) {
      if (isPitched(beat)) moveCaretStep(delta);
      return;
    }
    if (note.isPercussion) return;
    snapshot();
    const moved = chromatic ? (shiftNote(note, delta), true) : stepNote(note, delta);
    if (!moved) {
      undoRef.current.pop(); // sin cambio (fuera del mástil)
      setUndoCount(undoRef.current.length);
      return;
    }
    // La nota puede haber cambiado de cuerda: el cursor la sigue.
    cursorRef.current = { beat, string: note.isStringed ? note.string : string };
    updateSelection();
    refresh();
  }
  // Mueve una nota un paso diatónico (línea↔espacio) según la armadura. En cuerda se
  // queda en su cuerda si la nueva altura cabe en ella; si no, pasa a la cuerda libre
  // más cercana donde quepa. Devuelve false si no cabe en ninguna.
  function stepNote(note: Note, delta: 1 | -1): boolean {
    const beat = note.beat;
    const bar = (beat as any).voice?.bar;
    const staff = bar?.staff;
    if (!staff || note.isPercussion) return false;
    const keySig = bar.keySignature as number;
    const off = writtenOffset(beat);
    const real = note.calculateRealValue(true, false);
    const target = midiFromDiatonicStep(diatonicStepFromMidi(real + off, keySig) + delta, keySig) - off;
    if (note.isStringed && staff.tuning?.length) {
      const taken = new Set(beat.notes.filter((n) => n !== note).map((n) => n.string));
      const [s] = assignStrings(staff, [{ pitch: target, pref: note.string }], MAX_FRET, taken);
      if (s == null) return false;
      setNotePitch(note, staff, target, s);
    } else {
      setNotePitch(note, staff, target, null);
    }
    return true;
  }
  // Mueve el caret de colocación por paso diatónico (no altera el modelo).
  function moveCaretStep(delta: 1 | -1) {
    if (caretStepRef.current == null) caretStepRef.current = defaultCaretStep(cursorRef.current.beat!);
    caretStepRef.current += delta;
    updateSelection();
  }
  // IDs únicos para elementos nuevos. La deserialización conserva los ids del fichero
  // (que llegan más alto que el contador interno de AlphaTab), así que `new Beat()`/
  // `new Note()` reciben ids que COLISIONAN con los existentes → el boundsLookup
  // (indexado por id) devuelve posiciones erróneas. Asignamos ids por encima del máximo.
  function maxBeatId(): number {
    let m = -1;
    const s = apiRef.current?.score;
    if (s)
      for (const t of s.tracks) for (const st of t.staves) for (const b of st.bars) for (const v of b.voices) for (const bt of v.beats) if (bt.id > m) m = bt.id;
    return m;
  }
  function maxNoteId(): number {
    let m = -1;
    const s = apiRef.current?.score;
    if (s)
      for (const t of s.tracks) for (const st of t.staves) for (const b of st.bars) for (const v of b.voices) for (const bt of v.beats) for (const n of bt.notes) if (n.id > m) m = n.id;
    return m;
  }
  // Coloca una nota en el beat actual a la altura del caret. En pentagrama de cuerda
  // elige la cuerda (preferente la del cursor) y calcula el traste (con cejilla y
  // transposición); si no hay, octave/tone.
  function placeNoteAtCaret() {
    if (blockLocked()) return;
    const { beat, string } = cursorRef.current;
    if (!beat || noteAt(beat, string) || !isPitched(beat)) return;
    const bar = (beat as any).voice.bar;
    const staff = bar.staff;
    const keySig = bar.keySignature as number;
    if (caretStepRef.current == null) caretStepRef.current = defaultCaretStep(beat);
    const realValue = midiFromDiatonicStep(caretStepRef.current, keySig) - writtenOffset(beat);
    const note = new alphaTab.model.Note();
    note.id = maxNoteId() + 1;
    if (staff.tuning?.length > 0) {
      // Cuerda del cursor si la nota cabe en ella; si no, la libre más cercana.
      const taken = new Set<number>(beat.notes.map((n) => n.string));
      const pref = Math.min(Math.max(string, 1), staff.tuning.length);
      const [s] = assignStrings(staff, [{ pitch: realValue, pref }], MAX_FRET, taken);
      if (s == null) {
        showToast(`${midiToName(realValue + writtenOffset(beat))} no cabe en el mástil`);
        return; // fuera del rango del instrumento
      }
      setNotePitch(note, staff, realValue, s);
    } else {
      setNotePitch(note, staff, realValue, null);
    }
    snapshot();
    beat.duration = placeDurationRef.current; // figura elegida en la barra (no redonda)
    beat.dots = placeDotsRef.current;
    try {
      beat.isEmpty = false; // voz de relleno (GP): con nota ya es contenido
      beat.addNote(note);
    } catch (err) {
      console.error("[edit] placeNote", err);
      return;
    }
    // El cursor queda sobre la nota colocada (↑↓ la mueven); en pentagramas sin
    // cuerdas las notas tienen cuerda -1.
    cursorRef.current = { beat, string: note.string };
    caretStepRef.current = null;
    updateSelection();
    refresh(beat);
  }
  // Añade un compás vacío al final de la partitura: un MasterBar (hereda compás/
  // tonalidad del último) + un Bar por cada staff de cada pista, con tantas voces
  // como el último compás, cada una con un beat vacío (silencio de compás completo).
  // Devuelve el primer beat del nuevo compás en la voz indicada (para navegar a él).
  function appendBar(voiceIndex = 0): Beat | null {
    const api = apiRef.current;
    const score = api?.score;
    if (!score || score.masterBars.length === 0) return null;
    const M = alphaTab.model;
    const lastMb = score.masterBars[score.masterBars.length - 1];
    const mb = new M.MasterBar();
    mb.timeSignatureNumerator = lastMb.timeSignatureNumerator;
    mb.timeSignatureDenominator = lastMb.timeSignatureDenominator;
    mb.timeSignatureCommon = lastMb.timeSignatureCommon;
    mb.tripletFeel = lastMb.tripletFeel;
    score.addMasterBar(mb);

    let nextBeatId = maxBeatId() + 1;
    let firstBeatInVoice: Beat | null = null;
    for (const track of score.tracks) {
      for (const staff of track.staves) {
        const prev = staff.bars[staff.bars.length - 1];
        const bar = new M.Bar();
        if (prev) {
          bar.clef = prev.clef;
          bar.clefOttava = prev.clefOttava;
          bar.keySignature = prev.keySignature;
          bar.keySignatureType = prev.keySignatureType;
        }
        const voiceCount = Math.max(1, prev?.voices.length ?? 1);
        for (let v = 0; v < voiceCount; v++) {
          const voice = new M.Voice();
          // Silencio de compás completo (como Guitar Pro): un beat de silencio con
          // duración de redonda → AlphaTab lo dibuja como silencio centrado de compás.
          const beat = new M.Beat();
          beat.id = nextBeatId++; // id único (evita colisión con beats del fichero)
          beat.duration = M.Duration.Whole;
          beat.isEmpty = v > 0; // las voces 2+ quedan vacías (no se pinta su silencio)
          voice.addBeat(beat);
          bar.addVoice(voice);
          if (v === voiceIndex) firstBeatInVoice = beat;
        }
        staff.addBar(bar);
      }
    }
    return firstBeatInVoice;
  }
  // Crea un compás al final y deja el cursor en su primer beat.
  function appendBarAndSelect() {
    const voiceIdx = (cursorRef.current.beat as any)?.voice?.index ?? 0;
    snapshot();
    const beat = appendBar(voiceIdx);
    if (!beat) return;
    cursorRef.current = { beat, string: cursorRef.current.string };
    updateSelection();
    refresh(beat, { full: true }); // cambio estructural → render completo
  }
  // Re-enlaza masterBars y bars (índices, prev/next) y reconstruye los grupos de
  // repetición tras una inserción/eliminación. `Score.finish` NO hace esto, así que
  // lo hacemos a mano antes de refrescar (que llama a finish).
  function relinkBars(score: alphaTab.model.Score) {
    const mbs = score.masterBars;
    mbs.forEach((mb, i) => {
      mb.index = i;
      mb.previousMasterBar = i > 0 ? mbs[i - 1] : null;
      mb.nextMasterBar = i < mbs.length - 1 ? mbs[i + 1] : null;
    });
    score.rebuildRepeatGroups();
    for (const track of score.tracks) {
      for (const staff of track.staves) {
        staff.bars.forEach((bar, i) => {
          bar.index = i;
          bar.previousBar = i > 0 ? staff.bars[i - 1] : null;
          bar.nextBar = i < staff.bars.length - 1 ? staff.bars[i + 1] : null;
        });
      }
    }
  }
  // Inserta un compás vacío en la posición `index` (0..len). Copia métrica/clave/
  // armadura del compás de referencia. Devuelve el masterBar nuevo, ya enlazado.
  // Recoloca los saltos de línea forzados (`track.lineBreaks`) tras insertar/borrar compases.
  function shiftLineBreaks(score: alphaTab.model.Score, map: (i: number) => number | null) {
    for (const t of score.tracks) {
      if (!t.lineBreaks?.size) continue;
      const next = new Set<number>();
      for (const i of t.lineBreaks) {
        const n = map(i);
        if (n != null && n >= 0) next.add(n);
      }
      t.lineBreaks = next.size ? next : undefined;
    }
  }
  function insertMasterBarAt(index: number): alphaTab.model.MasterBar | null {
    const score = apiRef.current?.score;
    if (!score || score.masterBars.length === 0) return null;
    const M = alphaTab.model;
    const at = Math.max(0, Math.min(index, score.masterBars.length));
    const ref = score.masterBars[Math.min(at, score.masterBars.length - 1)];
    const mb = new M.MasterBar();
    mb.score = score; // lo asigna addMasterBar; aquí insertamos a mano
    mb.timeSignatureNumerator = ref.timeSignatureNumerator;
    mb.timeSignatureDenominator = ref.timeSignatureDenominator;
    mb.timeSignatureCommon = ref.timeSignatureCommon;
    mb.tripletFeel = ref.tripletFeel;
    score.masterBars.splice(at, 0, mb);
    shiftLineBreaks(score, (i) => (i >= at ? i + 1 : i));

    let nextBeatId = maxBeatId() + 1;
    for (const track of score.tracks) {
      for (const staff of track.staves) {
        const refBar = staff.bars[Math.min(at, staff.bars.length - 1)];
        const bar = new M.Bar();
        bar.staff = staff; // lo asigna addBar; aquí insertamos a mano
        if (refBar) {
          bar.clef = refBar.clef;
          bar.clefOttava = refBar.clefOttava;
          bar.keySignature = refBar.keySignature;
          bar.keySignatureType = refBar.keySignatureType;
        }
        const voiceCount = Math.max(1, refBar?.voices.length ?? 1);
        for (let v = 0; v < voiceCount; v++) {
          const voice = new M.Voice();
          const beat = new M.Beat();
          beat.id = nextBeatId++;
          beat.duration = M.Duration.Whole;
          beat.isEmpty = v > 0; // las voces 2+ quedan vacías (no se pinta su silencio)
          voice.addBeat(beat);
          bar.addVoice(voice);
        }
        staff.bars.splice(at, 0, bar);
      }
    }
    relinkBars(score);
    return mb;
  }
  // Inserta un compás antes/después del compás actual y deja el cursor en su 1er beat.
  function insertBarRelative(where: "before" | "after") {
    const bar = (cursorRef.current.beat as any)?.voice?.bar;
    const score = apiRef.current?.score;
    if (!bar || !score) return;
    const voiceIdx = (cursorRef.current.beat as any)?.voice?.index ?? 0;
    const at = where === "before" ? bar.index : bar.index + 1;
    snapshot();
    const mb = insertMasterBarAt(at);
    if (!mb) return;
    // Cursor al primer beat del compás nuevo en la pista/voz actual.
    const trackIdx = bar.staff?.track?.index ?? 0;
    const staffIdx = bar.staff?.index ?? 0;
    const newBar = score.tracks[trackIdx]?.staves[staffIdx]?.bars[at];
    const beat = newBar?.voices[voiceIdx]?.beats[0] ?? newBar?.voices[0]?.beats[0] ?? null;
    if (beat) cursorRef.current = { beat, string: cursorRef.current.string };
    updateSelection();
    refresh(beat, { full: true });
  }
  // Elimina el compás actual de TODAS las pistas (mínimo un compás en la partitura).
  // Es el botón explícito: borra aunque tenga notas (Ctrl+Z deshace).
  function deleteCurrentBar() {
    const bar = (cursorRef.current.beat as any)?.voice?.bar;
    const score = apiRef.current?.score;
    if (!bar || !score || score.masterBars.length <= 1) return;
    const locked = score.tracks.find(
      (t) => lockedRef.current.has(t.index) && t.staves.some((st) => st.bars[bar.index] && !barIsRestOnly(st.bars[bar.index])),
    );
    if (locked) {
      showToast(`El compás tiene notas en «${locked.name}», que está bloqueada`);
      return;
    }
    snapshot();
    deleteMasterBars([bar.index]);
    showToast("Compás borrado · Ctrl+Z para deshacer");
  }
  // Borra los compases `indices` (masterBar + el compás de cada pentagrama) sin
  // romper la estructura: lo que marcaba un compás borrado y afecta a lo demás pasa
  // al compás vecino que sobrevive (inicio de repetición, sección, cambio de tempo y
  // marcas de salto → al siguiente; fin de repetición → al anterior, si sigue dentro
  // de su repetición). El cursor va al compás que ocupa ahora esa posición. No hace
  // snapshot (lo hace quien llama).
  function deleteMasterBars(indices: number[]) {
    const score = apiRef.current?.score;
    if (!score) return;
    const mbs = score.masterBars;
    const del = new Set(indices.filter((i) => i >= 0 && i < mbs.length));
    if (!del.size || del.size >= mbs.length) return;
    const curBar = (cursorRef.current.beat as any)?.voice?.bar;
    const trackIdx = curBar?.staff?.track?.index ?? 0;
    const staffIdx = curBar?.staff?.index ?? 0;
    const voiceIdx = (cursorRef.current.beat as any)?.voice?.index ?? 0;
    const survivor = (i: number, dir: 1 | -1) => {
      for (let j = i + dir; j >= 0 && j < mbs.length; j += dir) if (!del.has(j)) return mbs[j];
      return null;
    };
    const sorted = [...del].sort((a, b) => a - b);
    for (const i of sorted) {
      const mb = mbs[i];
      const next = survivor(i, 1);
      const prev = survivor(i, -1);
      if (mb.isRepeatStart && next && !next.isRepeatStart) {
        // ¿sigue habiendo un fin de repetición tras el siguiente compás superviviente?
        let closes = false;
        for (let j = i; j < mbs.length; j++) {
          if (mbs[j].repeatCount > 0) {
            closes = !del.has(j) || mbs.indexOf(next) <= j;
            break;
          }
        }
        if (closes) next.isRepeatStart = true;
      }
      if (mb.repeatCount > 0 && prev && prev.repeatCount === 0) {
        let start = 0;
        for (let j = i; j >= 0; j--)
          if (mbs[j].isRepeatStart) {
            start = j;
            break;
          }
        if (mbs.indexOf(prev) >= start) prev.repeatCount = mb.repeatCount;
      }
      if (mb.section && next && !next.section) next.section = mb.section;
      if (mb.tempoAutomations?.length && next && !next.tempoAutomations.length) {
        const last = mb.tempoAutomations[mb.tempoAutomations.length - 1];
        last.ratioPosition = 0;
        next.tempoAutomations = [last];
      }
      if (mb.directions?.size) {
        const to = next ?? prev;
        if (to) for (const d of mb.directions) to.addDirection(d);
      }
    }
    // Los saltos de línea forzados siguen a su compás (los de compases borrados se van).
    shiftLineBreaks(score, (i) => (del.has(i) ? null : i - sorted.filter((d) => d < i).length));
    for (const i of [...sorted].reverse()) {
      mbs.splice(i, 1);
      for (const track of score.tracks)
        for (const staff of track.staves) if (staff.bars.length > i) staff.bars.splice(i, 1);
    }
    relinkBars(score);
    // Cursor al primer beat del compás que ocupa ahora esa posición (o el anterior).
    const bars = score.tracks[trackIdx]?.staves[staffIdx]?.bars ?? [];
    const target = bars[Math.min(sorted[0], bars.length - 1)];
    const beat = target?.voices[voiceIdx]?.beats[0] ?? target?.voices[0]?.beats[0] ?? null;
    caretStepRef.current = null;
    cursorRef.current = { beat, string: cursorRef.current.string };
    updateSelection();
    refresh(beat, { full: true });
  }
  // "Heredar" (quitar cambio): devuelve clave/armadura/métrica del compás actual al
  // valor del compás anterior, fusionando el cambio. No procede en el primer compás.
  function inheritClef() {
    if (blockLocked()) return;
    const prev = (cursorRef.current.beat as any)?.voice?.bar?.previousBar;
    if (prev) setClef(prev.clef);
  }
  function inheritKeySignature() {
    if (blockLocked()) return;
    const prev = (cursorRef.current.beat as any)?.voice?.bar?.previousBar;
    if (prev) setKeySignature(prev.keySignature as unknown as number);
  }
  function inheritTimeSignature() {
    const prev = (cursorRef.current.beat as any)?.voice?.bar?.masterBar?.previousMasterBar;
    if (prev) setTimeSignature(prev.timeSignatureNumerator, prev.timeSignatureDenominator);
  }
  // ¿El compás (voz) tiene ya los pulsos necesarios para su métrica?
  function isBarComplete(bar: any, voiceIdx: number): boolean {
    if (!bar?.voices?.[voiceIdx]) return false;
    const { content, capacity } = voiceFill(bar, voiceIdx);
    return capacity > 0 && content >= capacity;
  }
  // Inserta una posición de silencio (con la figura activa) después de `beat`.
  function insertRestAfter(beat: Beat): Beat {
    const voice = (beat as any).voice;
    const rest = new alphaTab.model.Beat();
    rest.id = maxBeatId() + 1;
    rest.duration = placeDurationRef.current;
    voice.insertBeat(beat, rest);
    voice.beats.forEach((b: Beat, i: number) => (b.index = i));
    return rest;
  }
  function moveBeat(dir: 1 | -1) {
    const { beat, string } = cursorRef.current;
    const voice = (beat as any)?.voice;
    const beats = voice?.beats;
    if (!beat || !beats) return;
    if (multiBeatsRef.current.length) setSel([]); // moverse sin Mayús suelta la selección
    dragStartRef.current = null;
    const idx = (beat as any).index;
    let target = beats[idx + dir] as Beat | undefined;
    if (target) {
      caretStepRef.current = null;
      cursorRef.current = { beat: target, string };
      updateSelection();
      return;
    }
    // ── Borde del compás ──────────────────────────────────────────
    const bar = voice.bar;
    if (dir < 0) {
      // hacia atrás: último beat del compás anterior
      const prev = bar?.previousBar;
      const pbeats = prev?.voices?.[voice.index ?? 0]?.beats ?? prev?.voices?.[0]?.beats;
      if (pbeats?.length) {
        caretStepRef.current = null;
        cursorRef.current = { beat: pbeats[pbeats.length - 1], string };
        updateSelection();
      }
      return;
    }
    // dir > 0 (→) en el último beat del compás:
    const beatIsEmptyRest = !beat.notes?.length;
    const complete = isBarComplete(bar, voice.index ?? 0);
    // Compás incompleto y la última posición YA tiene contenido → crear una posición
    // más para insertar otra figura (no saltar de compás todavía).
    if (!complete && !beatIsEmptyRest) {
      snapshot();
      const rest = insertRestAfter(beat);
      caretStepRef.current = null;
      cursorRef.current = { beat: rest, string };
      updateSelection();
      refresh(undefined, { full: true });
      return;
    }
    // Completo, o en una posición nueva vacía → ir al siguiente compás (o crearlo).
    const next = bar?.nextBar;
    if (next) {
      const nbeats = next.voices?.[voice.index ?? 0]?.beats ?? next.voices?.[0]?.beats;
      if (nbeats?.length) {
        caretStepRef.current = null;
        cursorRef.current = { beat: nbeats[0], string };
        updateSelection();
      }
      return;
    }
    appendBarAndSelect(); // final de la partitura
  }
  // Elige la figura activa de la barra (la que se coloca). Si hay una nota
  // seleccionada, también le aplica esa figura.
  function chooseDuration(value: alphaTab.model.Duration) {
    setPlaceDuration(value);
    const { beat, string } = cursorRef.current;
    if (beat && noteAt(beat, string)) setDuration(value);
  }
  function setDuration(value: alphaTab.model.Duration) {
    if (blockLocked()) return;
    const beat = cursorRef.current.beat;
    if (!beat) return;
    snapshot();
    beat.duration = value;
    refresh();
  }
  function cycleDuration(dir: 1 | -1) {
    const beat = cursorRef.current.beat;
    if (!beat) return;
    const idx = DURATIONS.findIndex((d) => d.value === beat.duration);
    const ni = Math.min(DURATIONS.length - 1, Math.max(0, (idx < 0 ? 2 : idx) + dir));
    setDuration(DURATIONS[ni].value);
  }
  // ── Herramientas: dinámica, tresillo, ligadura, clave, tonalidad, métrica ──────
  function toggleTriplet() {
    if (blockLocked()) return;
    const beat = cursorRef.current.beat;
    if (!beat) return;
    snapshot();
    if (beat.hasTuplet) {
      beat.tupletNumerator = -1;
      beat.tupletDenominator = -1;
    } else {
      beat.tupletNumerator = 3;
      beat.tupletDenominator = 2;
    }
    refresh(beat);
  }
  // Liga la nota seleccionada con el siguiente beat: la nota destino (misma cuerda/
  // altura) se marca como destino de ligadura. Si no existe, se crea con la misma altura.
  function toggleTie() {
    if (blockLocked()) return;
    const { beat, string } = cursorRef.current;
    const note = noteAt(beat, string);
    if (!beat || !note) return;
    const voice = (beat as any).voice;
    const next = voice?.beats?.[(beat as any).index + 1] as Beat | undefined;
    if (!next) return; // sin beat siguiente no se puede ligar
    snapshot();
    let target = noteAt(next, note.string);
    if (target?.isTieDestination) {
      target.isTieDestination = false; // quitar ligadura
    } else {
      if (!target) {
        target = new alphaTab.model.Note();
        target.id = maxNoteId() + 1;
        target.string = note.string;
        target.fret = note.fret;
        target.octave = note.octave;
        target.tone = note.tone;
        if (next.isRest) next.duration = beat.duration;
        next.addNote(target);
      }
      target.isTieDestination = true;
    }
    refresh(beat);
  }
  // Clave/tonalidad/métrica se propagan de este compás EN ADELANTE hasta el siguiente
  // cambio (convención musical), no solo al compás aislado.
  function setClef(value: alphaTab.model.Clef) {
    if (blockLocked()) return;
    const bar = (cursorRef.current.beat as any)?.voice?.bar;
    if (!bar) return;
    snapshot();
    const old = bar.clef;
    for (let b = bar; b && b.clef === old; b = b.nextBar) b.clef = value;
    refresh(cursorRef.current.beat, { full: true });
  }
  function setKeySignature(value: number) {
    if (blockLocked()) return;
    const bar = (cursorRef.current.beat as any)?.voice?.bar;
    if (!bar) return;
    snapshot();
    const old = bar.keySignature;
    for (let b = bar; b && b.keySignature === old; b = b.nextBar)
      b.keySignature = value as unknown as alphaTab.model.KeySignature;
    refresh(cursorRef.current.beat, { full: true });
  }
  function setTimeSignature(num: number, den: number) {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar;
    if (!mb || num < 1 || den < 1) return;
    snapshot();
    const oN = mb.timeSignatureNumerator;
    const oD = mb.timeSignatureDenominator;
    for (
      let m = mb;
      m && m.timeSignatureNumerator === oN && m.timeSignatureDenominator === oD;
      m = m.nextMasterBar
    ) {
      m.timeSignatureNumerator = num;
      m.timeSignatureDenominator = den;
    }
    refresh(cursorRef.current.beat, { full: true });
  }
  function setCrescendo(value: number) {
    if (blockLocked()) return;
    const beat = cursorRef.current.beat;
    if (!beat) return;
    snapshot();
    // toggle: si ya está ese tipo, lo quita
    const cur = beat.crescendo as unknown as number;
    beat.crescendo = (cur === value ? 0 : value) as unknown as alphaTab.model.CrescendoType;
    refresh(beat);
  }
  // Puntillo: cicla 0→1→2→0 en el beat señalado (tecla "." y botón).
  function cycleDots() {
    if (blockLocked()) return;
    const beat = cursorRef.current.beat;
    if (!beat) return;
    snapshot();
    beat.dots = (beat.dots + 1) % 3;
    refresh(beat);
  }
  function togglePlaceDot() {
    const next = placeDots ? 0 : 1;
    setPlaceDots(next);
    const { beat, string } = cursorRef.current;
    if (beat && noteAt(beat, string) && !blockLocked()) {
      snapshot();
      beat.dots = next;
      refresh(beat);
    }
  }
  function toggleRepeatStart() {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar;
    if (!mb) return;
    snapshot();
    mb.isRepeatStart = !mb.isRepeatStart;
    updateSelection();
    refresh(cursorRef.current.beat, { full: true });
  }
  function toggleRepeatEnd() {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar;
    if (!mb) return;
    snapshot();
    mb.repeatCount = mb.repeatCount > 0 ? 0 : 2; // 0 = sin fin; 2 = repetir una vez
    updateSelection();
    refresh(cursorRef.current.beat, { full: true });
  }
  function toggleEnding(bit: number) {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar;
    if (!mb) return;
    snapshot();
    mb.alternateEndings = (mb.alternateEndings ?? 0) ^ (1 << bit);
    updateSelection();
    refresh(cursorRef.current.beat, { full: true });
  }
  // Pone o quita una marca de salto del compás (puede haber varias a la vez);
  // `null` las quita todas.
  function toggleDirection(value: alphaTab.model.Direction | null) {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar as alphaTab.model.MasterBar | undefined;
    if (!mb) return;
    if (value == null && !mb.directions?.size) return;
    snapshot();
    if (value == null) {
      mb.directions = null;
    } else if (mb.directions?.has(value)) {
      mb.directions.delete(value);
      if (!mb.directions.size) mb.directions = null;
    } else {
      mb.addDirection(value);
    }
    updateSelection();
    refresh(cursorRef.current.beat, { full: true });
  }

  // ── Notación: ligadura de expresión, tempo, articulaciones, técnicas ──
  // Tempo vigente en un compás: el último cambio en él o antes (120 si no hay ninguno,
  // como AlphaTab).
  function tempoAt(mb: alphaTab.model.MasterBar): number {
    for (let m: alphaTab.model.MasterBar | null = mb; m; m = m.previousMasterBar) {
      const a = m.tempoAutomations;
      if (a?.length) return a[a.length - 1].value;
    }
    return 120;
  }
  // Indicación de tempo (♩ = BPM) desde el compás del cursor: un cambio de tempo en
  // el masterBar, que el MIDI (y con él la reproducción y el metrónomo) sigue en
  // cuanto se regenera.
  function setTempo(bpm: number) {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar as alphaTab.model.MasterBar | undefined;
    if (!mb || !Number.isFinite(bpm)) return;
    const v = Math.round(Math.min(400, Math.max(20, bpm)));
    const here = mb.tempoAutomations?.[0];
    if (here ? here.value === v : tempoAt(mb) === v && mb.index > 0) return; // sin cambio
    snapshot();
    if (here) here.value = v;
    else mb.tempoAutomations = [alphaTab.model.Automation.buildTempoAutomation(false, 0, v, 2)];
    updateSelection();
    refresh(cursorRef.current.beat, { full: true });
  }
  // Quita el cambio de tempo del compás (sigue el tempo anterior). El primero se queda.
  function removeTempo() {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar as alphaTab.model.MasterBar | undefined;
    if (!mb || mb.index === 0 || !mb.tempoAutomations?.length) return;
    snapshot();
    mb.tempoAutomations = [];
    updateSelection();
    refresh(cursorRef.current.beat, { full: true });
  }
  // Notas sobre las que actúa una marca: las de la selección múltiple; si no, en las
  // de tipo "nota" (técnicas) la del cursor y en las de tipo "beat" (articulaciones)
  // todas las del beat (un acorde lleva un solo staccato/acento).
  function markNotes(scope: "beat" | "note"): Note[] {
    const sel = multiBeatsRef.current;
    if (sel.length > 1) return sel.flatMap((b) => b.notes ?? []);
    const { beat, string } = cursorRef.current;
    if (!beat) return [];
    const n = scope === "note" ? noteAt(beat, string) : null;
    return n ? [n] : [...(beat.notes ?? [])];
  }
  // Pone o quita una marca: si todas las notas la tienen, se quita; si no, se pone.
  function toggleNoteMark(
    scope: "beat" | "note",
    has: (n: Note) => boolean,
    set: (n: Note, on: boolean) => void,
    only: (n: Note) => boolean = () => true,
  ) {
    if (blockLocked()) return;
    const notes = markNotes(scope).filter(only);
    if (!notes.length) {
      showToast("Selecciona una nota");
      return;
    }
    const on = !notes.every(has);
    snapshot();
    notes.forEach((n) => set(n, on));
    updateSelection();
    refresh(notes[0].beat);
  }
  const stringedOnly = (n: Note) => n.isStringed;
  function toggleStaccato() {
    toggleNoteMark("beat", (n) => n.isStaccato, (n, on) => (n.isStaccato = on));
  }
  function toggleAccent(type: alphaTab.model.AccentuationType) {
    const none = alphaTab.model.AccentuationType.None;
    toggleNoteMark("beat", (n) => n.accentuated === type, (n, on) => (n.accentuated = on ? type : none));
  }
  function toggleHammer() {
    toggleNoteMark("note", (n) => n.isHammerPullOrigin, (n, on) => (n.isHammerPullOrigin = on), stringedOnly);
  }
  function togglePalmMute() {
    toggleNoteMark("note", (n) => n.isPalmMute, (n, on) => (n.isPalmMute = on), stringedOnly);
  }
  function toggleVibrato() {
    const V = alphaTab.model.VibratoType;
    toggleNoteMark("note", (n) => n.vibrato !== V.None, (n, on) => (n.vibrato = on ? V.Slight : V.None));
  }
  // Slide: de entrada (desde abajo/arriba) o de salida (legato, shift, hacia abajo/arriba).
  function toggleSlide(dir: "in" | "out", type: number) {
    const key = dir === "in" ? "slideInType" : "slideOutType";
    toggleNoteMark(
      "note",
      (n) => (n[key] as number) === type,
      (n, on) => ((n as any)[key] = on ? type : 0),
      stringedOnly,
    );
  }
  // Bend simple: sube `value` cuartos de tono (2 = ½ tono, 4 = 1 tono) y se mantiene.
  function toggleBend(value: number) {
    if (blockLocked()) return;
    const M = alphaTab.model;
    toggleNoteMark(
      "note",
      (n) => n.hasBend && n.maxBendPoint?.value === value,
      (n, on) => {
        n.bendPoints = null;
        n.maxBendPoint = null;
        n.bendType = M.BendType.None;
        if (!on) return;
        n.addBendPoint(new M.BendPoint(0, 0));
        n.addBendPoint(new M.BendPoint(M.BendPoint.MaxPosition, value));
        n.bendType = M.BendType.Bend;
      },
      stringedOnly,
    );
  }
  // Calderón sobre el beat (todas las pistas: se guarda en el compás por su posición).
  function toggleFermata() {
    if (blockLocked()) return;
    const beats = targetBeats();
    const score = apiRef.current?.score;
    if (!beats.length || !score) return;
    const M = alphaTab.model;
    const mbOf = (b: Beat) => (b as any).voice.bar.masterBar as alphaTab.model.MasterBar;
    const on = !beats.every((b) => mbOf(b).fermata?.has(b.playbackStart));
    snapshot();
    for (const b of beats) {
      const mb = mbOf(b);
      const key = b.playbackStart;
      if (on) {
        if (mb.fermata?.has(key)) continue;
        const f = new M.Fermata();
        f.type = M.FermataType.Medium;
        mb.addFermata(key, f);
      } else if (mb.fermata?.has(key)) {
        const f = mb.fermata.get(key);
        mb.fermata.delete(key);
        // Los beats que la llevaban la volverían a registrar al recalcular.
        for (const t of score.tracks)
          for (const st of t.staves)
            for (const v of st.bars[mb.index]?.voices ?? []) for (const x of v.beats) if (x.fermata === f) x.fermata = null;
      }
    }
    updateSelection();
    refresh(beats[0]);
  }
  // Ligadura de expresión (legato) desde la nota señalada hasta la siguiente nota de la
  // voz; con selección múltiple, de la primera a la última nota seleccionadas. Si ya
  // empieza una, se quita.
  function toggleSlur() {
    if (blockLocked()) return;
    const sel = multiBeatsRef.current;
    const { beat, string } = cursorRef.current;
    if (!beat) return;
    let first: Beat | null;
    let last: Beat | null = null;
    if (sel.length > 1) {
      const withNotes = sel.filter((b) => b.notes?.length);
      first = withNotes[0] ?? null;
      last = withNotes.length > 1 ? withNotes[withNotes.length - 1] : null;
    } else first = beat.notes?.length ? beat : null;
    const from = first ? (first === beat ? noteAt(beat, string) : null) ?? first.notes[0] : null;
    if (!first || !from) {
      showToast("Selecciona una nota");
      return;
    }
    if (from.slurDestination) {
      snapshot();
      const d = from.slurDestination;
      from.slurDestination = null;
      d.slurOrigin = null;
      d.isSlurDestination = false;
      updateSelection();
      refresh(first);
      return;
    }
    if (!last) {
      for (let b = first.nextBeat; b; b = b.nextBeat) {
        if (b.notes?.length) {
          last = b;
          break;
        }
      }
    }
    if (!last) {
      showToast("No hay una nota siguiente que ligar");
      return;
    }
    // Destino: la nota de la misma cuerda o, si no, la de altura más cercana.
    const pitch = from.isPercussion ? 0 : from.realValue;
    const to =
      (from.isStringed ? last.notes.find((n) => n.string === from.string) : null) ??
      [...last.notes].sort((a, b) => Math.abs(a.realValue - pitch) - Math.abs(b.realValue - pitch))[0];
    snapshot();
    if (to.slurOrigin) {
      to.slurOrigin.slurDestination = null;
    }
    from.slurDestination = to;
    to.slurOrigin = from;
    to.isSlurDestination = true;
    updateSelection();
    refresh(first);
  }

  // ── Texto y acordes por beat ───────────────────────────────────
  // Frase/anotación de texto sobre el beat (beat.text, nativo de AlphaTab).
  function setBeatText(text: string) {
    const beat = cursorRef.current.beat;
    if (!beat) return;
    const trimmed = text.trim();
    if ((beat.text ?? "") === trimmed) return; // sin cambios
    snapshot();
    beat.text = trimmed ? trimmed : null;
    updateSelection();
    bumpLyrics();
    refresh(beat, { full: true });
  }
  // Letra del beat (beat.lyrics, nativo de AlphaTab). Editamos el primer segmento
  // (una sílaba/palabra por pulso); vacío la borra. Se ve tanto en el pentagrama
  // como en la vista de letra.
  function setBeatLyric(text: string) {
    const beat = cursorRef.current.beat;
    if (!beat) return;
    const trimmed = text.trim();
    if ((beat.lyrics?.[0] ?? "") === trimmed) return; // sin cambios
    snapshot();
    beat.lyrics = trimmed ? [trimmed] : null;
    updateSelection();
    bumpLyrics();
    refresh(beat, { full: true });
  }
  // Pista que muestra la vista de letra: en edición, la del beat seleccionado; si no,
  // la que tenga más letra (cae a la primera visible / pista 0).
  function pickLyricsTrack(): alphaTab.model.Track | null {
    const sc = apiRef.current?.score;
    if (!sc?.tracks.length) return null;
    if (selection && selection.track >= 0 && sc.tracks[selection.track]) {
      return sc.tracks[selection.track];
    }
    let best: alphaTab.model.Track | null = null;
    let bestCount = -1;
    for (const t of sc.tracks) {
      let n = 0;
      for (const bar of t.staves?.[0]?.bars ?? [])
        for (const b of bar.voices?.[0]?.beats ?? []) if (b.lyrics?.[0]) n++;
      if (n > bestCount) {
        bestCount = n;
        best = t;
      }
    }
    if (bestCount > 0) return best;
    const firstVisible = [...selectedTracks].sort((a, b) => a - b)[0];
    return sc.tracks[firstVisible ?? 0] ?? sc.tracks[0];
  }
  // Clic en un pulso de la vista de letra: lo selecciona (para editar con T) y, si no
  // está sonando, sitúa la reproducción en él.
  function pickBeatFromLyrics(beat: Beat) {
    selectBeat(beat);
    const api = apiRef.current;
    if (api && !playing) {
      ensureMidiFresh();
      const start = api.tickCache?.getBeatStart(beat);
      seekTo(start || beat.absolutePlaybackStart);
    }
  }
  // Asigna (o quita) un acorde al beat. El acorde se guarda en staff.chords con su
  // id codificado; el nombre mostrado se calcula según la notación actual.
  function applyChord(id: string | null) {
    const beat = cursorRef.current.beat;
    const staff = (beat as any)?.voice?.bar?.staff;
    if (!beat || !staff) return;
    snapshot();
    if (!id) {
      beat.chordId = null;
    } else {
      const name = chordDisplay(id, chordNotation);
      const existing = staff.chords?.get(id);
      if (existing) {
        existing.name = name;
      } else {
        const chord = new alphaTab.model.Chord();
        chord.name = name;
        chord.showName = true;
        chord.showDiagram = false;
        chord.showFingering = false;
        chord.strings = [];
        staff.addChord(id, chord);
      }
      beat.chordId = id;
    }
    updateSelection();
    bumpLyrics();
    refresh(beat, { full: true });
  }
  // Cambia la notación de acordes y reescribe el nombre de TODOS los acordes
  // conocidos de la partitura (los personalizados no se traducen).
  function changeChordNotation(n: ChordNotation) {
    setChordNotation(n);
    const score = apiRef.current?.score;
    if (score) {
      for (const t of score.tracks)
        for (const st of t.staves) {
          if (!st.chords) continue;
          for (const [id, chord] of st.chords) {
            if (parseChordId(id)?.kind === "known") chord.name = chordDisplay(id, n);
          }
        }
      refresh(cursorRef.current.beat, { full: true });
      markDirty();
    }
  }

  // ── Cronograma de pistas ───────────────────────────────────────
  const colorOf = (index: number) => trackColors[index] ?? TRACK_PALETTE[index % TRACK_PALETTE.length];
  function setTrackColor(index: number, color: string) {
    setTrackColors((prev) => ({ ...prev, [index]: color }));
  }
  // ¿La pista tiene contenido (alguna nota, no solo silencios) en ese compás?
  function barHasContent(track: alphaTab.model.Track, mbIndex: number): boolean {
    for (const st of track.staves) {
      const bar = st.bars[mbIndex];
      if (!bar) continue;
      for (const v of bar.voices) for (const b of v.beats) if (b.notes?.length) return true;
    }
    return false;
  }

  // ── Selección múltiple (operaciones en lote) ───────────────────
  // ¿Dos beats de la misma voz del mismo pentagrama? (la selección no cruza voces)
  function sameVoice(a: Beat, b: Beat): boolean {
    const va = (a as any).voice;
    const vb = (b as any).voice;
    return !!va && !!vb && va.index === vb.index && va.bar?.staff === vb.bar?.staff;
  }
  // Mayús+←/→: amplía (o reduce) la selección un beat desde el ancla, cruzando compases.
  function extendSelection(dir: 1 | -1) {
    const cur = cursorRef.current.beat;
    if (!cur) return;
    const anchor = multiBeatsRef.current.length > 1 && dragStartRef.current ? dragStartRef.current : cur;
    const next = dir > 0 ? cur.nextBeat : cur.previousBeat;
    if (!next || !sameVoice(anchor, next)) return;
    dragStartRef.current = anchor;
    caretStepRef.current = null;
    cursorRef.current = { beat: next, string: cursorRef.current.string };
    updateSelection();
    setSel(next === anchor ? [] : beatsBetween(anchor, next));
  }
  // Todos los beats del mismo voice entre `a` y `b` (en orden), inclusive.
  function beatsBetween(a: Beat, b: Beat): Beat[] {
    const vi = (a as any).voice?.index ?? 0;
    const ka = [(a as any).voice.bar.index, (a as any).index];
    const kb = [(b as any).voice.bar.index, (b as any).index];
    const [start, end] = ka[0] < kb[0] || (ka[0] === kb[0] && ka[1] <= kb[1]) ? [a, b] : [b, a];
    const sBar = (start as any).voice.bar.index;
    const sIdx = (start as any).index;
    const eBar = (end as any).voice.bar.index;
    const eIdx = (end as any).index;
    const res: Beat[] = [];
    for (let bar = (start as any).voice.bar; bar; bar = bar.nextBar) {
      const beats: Beat[] = bar.voices?.[vi]?.beats ?? bar.voices?.[0]?.beats ?? [];
      for (const bt of beats) {
        const idx = (bt as any).index;
        const afterStart = bar.index > sBar || (bar.index === sBar && idx >= sIdx);
        const beforeEnd = bar.index < eBar || (bar.index === eBar && idx <= eIdx);
        if (afterStart && beforeEnd) res.push(bt);
      }
      if (bar.index >= eBar) break;
    }
    return res;
  }
  // Lee la selección del ref: se llama también tras cada render (desde el efecto de
  // creación, cuyo cierre vería siempre la selección inicial vacía).
  function updateMultiBoxes() {
    const bl = (apiRef.current as any)?.renderer?.boundsLookup;
    const sel = multiBeatsRef.current;
    if (!bl || sel.length < 2) {
      setMultiBoxes([]);
      return;
    }
    const boxes: { x: number; y: number; w: number; h: number }[] = [];
    for (const bt of sel) {
      const bb = bl.findBeat(bt);
      if (!bb) continue;
      const sb = bb.barBounds.visualBounds;
      const vb = bb.visualBounds;
      boxes.push({ x: vb.x, y: sb.y, w: Math.max(vb.w, 6), h: sb.h });
    }
    setMultiBoxes(boxes);
  }
  // Beats sobre los que actúa una operación: la selección múltiple o, si no, el cursor.
  function targetBeats(): Beat[] {
    const sel = multiBeatsRef.current;
    if (sel.length > 1) return sel;
    return cursorRef.current.beat ? [cursorRef.current.beat] : [];
  }
  // Aplica `fn` a cada beat objetivo con un único snapshot y un refresh final.
  function applyToTargets(fn: (b: Beat) => void, full = false) {
    if (blockLocked()) return;
    const beats = targetBeats();
    if (!beats.length) return;
    snapshot();
    beats.forEach(fn);
    updateSelection();
    refresh(beats[0], { full });
  }
  // Desplaza la altura de una nota `delta` semitonos (sirve para ±1 y para transponer).
  function shiftNote(note: Note, delta: number) {
    if (note.isStringed) {
      note.fret = clampFret(note.fret + delta);
    } else {
      const midi = note.octave * 12 + note.tone + delta;
      note.octave = Math.floor(midi / 12);
      note.tone = ((midi % 12) + 12) % 12;
    }
  }
  function transposeSelection(delta: 1 | -1) {
    if (blockLocked()) return;
    if (multiBeatsRef.current.length > 1) {
      applyToTargets((b) => b.notes?.forEach((n) => shiftNote(n, delta)));
    } else {
      changePitch(delta, true); // nota única, cromático (incluye mover caret si vacío)
    }
  }
  // Tresillo / dinámica en lote (sobre selección múltiple). En single delega en los toggles.
  function applyTripletAll() {
    applyToTargets((b) => {
      b.tupletNumerator = 3;
      b.tupletDenominator = 2;
    }, true);
  }
  function applyDynamicsAll(value: number) {
    applyToTargets((b) => {
      b.dynamics = value as unknown as alphaTab.model.DynamicValue;
    });
  }
  // Ligadura en lote: liga cada beat con el siguiente del voice.
  function applyTieAll() {
    if (blockLocked()) return;
    const beats = targetBeats();
    if (!beats.length) return;
    snapshot();
    for (const beat of beats) {
      const note = beat.notes?.[0];
      const voice = (beat as any).voice;
      const next = voice?.beats?.[(beat as any).index + 1] as Beat | undefined;
      if (!note || !next) continue;
      let target = next.notes?.find((n) => n.string === note.string) ?? null;
      if (!target) {
        target = new alphaTab.model.Note();
        target.id = maxNoteId() + 1;
        target.string = note.string;
        target.fret = note.fret;
        target.octave = note.octave;
        target.tone = note.tone;
        if (next.isRest) next.duration = beat.duration;
        next.addNote(target);
      }
      target.isTieDestination = true;
    }
    updateSelection();
    refresh(beats[0], { full: true });
  }

  // ── Texto, acordes, sección (anotaciones) ──────────────────────
  function setSection(text: string) {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar;
    if (!mb) return;
    snapshot();
    const trimmed = text.trim();
    if (!trimmed) {
      mb.section = null;
    } else {
      const s = new alphaTab.model.Section();
      s.text = trimmed;
      s.marker = "";
      mb.section = s;
    }
    updateSelection();
    bumpLyrics();
    refresh(cursorRef.current.beat, { full: true });
  }

  useShortcuts({
    onPlayPause: playPause,
    // Con algo seleccionado, las teclas editan; sin selección, mueven la reproducción.
    onSpeedUp: () => (cursorRef.current.beat ? cycleDuration(1) : changeSpeed(speed + SPEED_STEP)),
    onSpeedDown: () => (cursorRef.current.beat ? cycleDuration(-1) : changeSpeed(speed - SPEED_STEP)),
    onArrowLeft: (shift) =>
      cursorRef.current.beat ? (shift ? extendSelection(-1) : moveBeat(-1)) : seekBars(-1),
    onArrowRight: (shift) =>
      cursorRef.current.beat ? (shift ? extendSelection(1) : moveBeat(1)) : seekBars(1),
    onArrowUp: (shift) => changePitch(1, shift),
    onArrowDown: (shift) => changePitch(-1, shift),
    onHome: () => apiRef.current && (apiRef.current.tickPosition = 0),
    onToggleMetronome: toggleMetronome,
    onToggleInstruments: () => hasScore && toggleInstruments(),
    onToggleLoop: toggleLoop,
    onEscape: clearSelection,
    onCommandPalette: () => hasScore && setPaletteOpen(true),
    onContextMenuKey: () => hasScore && openMenuForSelection(),
    onTrackStep: (dir) => hasScore && svc.run(dir > 0 ? "track.next" : "track.prev"),
    onGoToBar: () => hasScore && svc.run("song.goToBar"),
    onDigit: (d) => fretDigit(d),
    onDelete: () => deleteAtCursor(),
    onPlace: () => placeNoteAtCaret(),
    onDot: () => cycleDots(),
    onUndo: undo,
    onRedo: redo,
    onSave: onSave && hasScore ? handleSave : undefined,
    onEditLyric: () => {
      if (!cursorRef.current.beat) return;
      setLyricDraft(cursorRef.current.beat.lyrics?.[0] ?? "");
      setAnnotModal("lyric");
    },
  });

  // Copiar/cortar/pegar (Ctrl/Cmd+C, X, V) en modo edición. Se atienden los eventos
  // nativos copy/cut/paste: así se escribe y se lee el portapapeles del sistema sin
  // pedir permisos (y funciona entre pestañas y proyectos). Si el navegador no los
  // lanza (sin foco editable en algunos navegadores), un respaldo tras la tecla usa la
  // API asíncrona o la copia en memoria. Escribiendo en un campo, nada cambia.
  const clipHandlersRef = useRef({ copy: copySelection, paste: pasteFromText });
  clipHandlersRef.current = { copy: copySelection, paste: pasteFromText };
  useEffect(() => {
    let pending: string | null = null;
    // Texto seleccionado FUERA de la partitura (p. ej. en un panel): se copia ese texto.
    const pageText = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) return false;
      return !containerRef.current?.contains(sel.anchorNode);
    };
    const active = (target: EventTarget | null) =>
      !!apiRef.current?.score && !isTyping(target) && !pageText();
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat) return;
      const k = e.key.toLowerCase();
      if ((k !== "c" && k !== "x" && k !== "v") || !active(e.target)) return;
      pending = k;
      window.setTimeout(() => {
        if (pending !== k) return; // ya lo atendió el evento nativo
        pending = null;
        const h = clipHandlersRef.current;
        if (k === "v") {
          const read = navigator.clipboard?.readText?.();
          if (read) read.then((t) => h.paste(t), () => h.paste(null));
          else h.paste(null);
        } else {
          const text = h.copy(k === "x");
          if (text) navigator.clipboard?.writeText?.(text).catch(() => {});
        }
      }, 0);
    };
    const onCopy = (cut: boolean) => (e: ClipboardEvent) => {
      if (!active(e.target)) return;
      pending = null;
      const text = clipHandlersRef.current.copy(cut);
      if (!text) return;
      e.clipboardData?.setData("text/plain", text);
      e.preventDefault();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (!active(e.target)) return;
      pending = null;
      e.preventDefault();
      clipHandlersRef.current.paste(e.clipboardData?.getData("text/plain") ?? null);
    };
    const copy = onCopy(false);
    const cut = onCopy(true);
    window.addEventListener("keydown", onKey);
    document.addEventListener("copy", copy);
    document.addEventListener("cut", cut);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("copy", copy);
      document.removeEventListener("cut", cut);
      document.removeEventListener("paste", onPaste);
    };
  }, []);

  // Aplica el conjunto de pistas visibles al render.
  function renderTrackSet(next: Set<number>) {
    if (next.size === 0) return;
    setSelectedTracks(next);
    const api = apiRef.current;
    if (!api?.score) return;
    api.renderTracks(api.score.tracks.filter((t) => next.has(t.index)));
  }
  // Eye/visibilidad y alt+click: añade o quita una pista de la vista (multipista).
  function toggleTrack(index: number) {
    const next = new Set(selectedTracks);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    renderTrackSet(next);
  }
  // Clic simple en la fila: mostrar SOLO esa pista.
  function showOnlyTrack(index: number) {
    renderTrackSet(new Set([index]));
  }
  // Mostrar todas las pistas (vista multipista completa).
  function showAllTracks() {
    renderTrackSet(new Set(tracks.map((t) => t.index)));
  }
  // Renombrar una pista (modelo + lista del panel).
  function renameTrack(index: number, name: string) {
    const track = apiRef.current?.score?.tracks[index];
    if (!track) return;
    track.name = name;
    setTracks((ts) => ts.map((t) => (t.index === index ? { ...t, name } : t)));
    markDirty();
  }
  // Qué se dibuja en cada staff de la pista (partitura, tablatura, slash, numerada).
  type StaffFlag = "showStandardNotation" | "showTablature" | "showSlash" | "showNumbered";
  function staffFlag(index: number, flag: StaffFlag): boolean {
    const track = apiRef.current?.score?.tracks[index];
    return track ? track.staves.some((s) => s[flag]) : false;
  }
  function setStaffFlag(index: number, flag: StaffFlag, value: boolean) {
    const track = apiRef.current?.score?.tracks[index];
    if (!track) return;
    for (const s of track.staves) s[flag] = value;
    setStaffRev((r) => r + 1);
    markDirty();
    apiRef.current?.render();
  }
  const trackIsStringed = (index: number) =>
    apiRef.current?.score?.tracks[index]?.staves.some((s) => s.isStringed) ?? false;
  function staffNumber(index: number, key: "capo" | "displayTranspositionPitch"): number {
    return apiRef.current?.score?.tracks[index]?.staves[0]?.[key] ?? 0;
  }
  function setStaffNumber(index: number, key: "capo" | "displayTranspositionPitch", value: number) {
    const track = apiRef.current?.score?.tracks[index];
    if (!track) return;
    for (const s of track.staves) s[key] = value;
    setStaffRev((r) => r + 1);
    markDirty();
    apiRef.current?.render();
  }
  function toggleMute(index: number) {
    const api = apiRef.current;
    const track = api?.score?.tracks[index];
    if (!track) return;
    const next = new Set(mutedTracks);
    const mute = !next.has(index);
    mute ? next.add(index) : next.delete(index);
    setMutedTracks(next);
    api!.changeTrackMute([track], mute);
  }
  function toggleSolo(index: number) {
    const api = apiRef.current;
    const track = api?.score?.tracks[index];
    if (!track) return;
    const solo = soloTrack !== index;
    setSoloTrack(solo ? index : null);
    // limpia solos previos y aplica el nuevo
    if (api?.score) api.changeTrackSolo(api.score.tracks, false);
    if (solo) api!.changeTrackSolo([track], true);
  }
  // Volumen master de la reproducción (0 = silencio, 1 = 100%).
  function changeMasterVolume(v: number) {
    setMasterVol(v);
    masterVolRef.current = v;
    if (apiRef.current) apiRef.current.masterVolume = v;
  }
  // Volumen de una pista (multiplicador relativo a su volumen original; 1 = 100%).
  function changeTrackVolume(index: number, v: number) {
    setTrackVolumes((m) => ({ ...m, [index]: v }));
    const track = apiRef.current?.score?.tracks[index];
    if (track) apiRef.current!.changeTrackVolume([track], v);
  }
  // Pitch global de REPRODUCCIÓN: transpone el sonido de todas las pistas N semitonos
  // sin tocar la notación (método de player, additivo a la transposición del modelo).
  function changePlaybackPitch(delta: number) {
    const next = Math.min(24, Math.max(-24, playbackPitch + delta));
    if (next === playbackPitch) return;
    setPlaybackPitch(next);
    playbackPitchRef.current = next;
    const api = apiRef.current;
    if (api?.score) api.changeTrackTranspositionPitch(api.score.tracks, next);
  }
  // Transposición REAL (modifica la partitura y el sonido): suma N semitonos a la
  // transposición de cada pista indicada. Reversible (se guarda en el modelo).
  function openTranspose() {
    setTransposeTargets(new Set(tracks.map((t) => t.index).filter((i) => !lockedTracks.includes(i))));
    setTransposeSemis(0);
    setTransposeOpen(true);
  }
  function transposeTracks(indices: number[], semitones: number) {
    const api = apiRef.current;
    if (!api?.score || semitones === 0 || indices.length === 0) return;
    snapshot();
    for (const i of indices) {
      const track = api.score.tracks[i];
      if (!track || lockedRef.current.has(i)) continue;
      for (const s of track.staves) s.transpositionPitch += semitones;
    }
    setStaffRev((r) => r + 1);
    markDirty();
    midiDirtyRef.current = true;
    api.render();
  }

  // ── Escalas / tonalidades ──────────────────────────────────────
  // Rango de compases (0-based) señalado en la partitura: de la selección múltiple
  // o de la selección simple. null si no hay nada señalado.
  function selectedBarRange(): { start: number; end: number } | null {
    if (multiBeats.length > 1) {
      const idxs = multiBeats
        .map((b) => (b as any).voice?.bar?.masterBar?.index)
        .filter((n) => typeof n === "number") as number[];
      if (idxs.length) return { start: Math.min(...idxs), end: Math.max(...idxs) };
    }
    if (selection?.bar != null) return { start: selection.bar - 1, end: selection.bar - 1 };
    return null;
  }
  // Ámbito efectivo de la asignación: toda la pieza o los compases señalados.
  function effectiveScope(): { start: number; end: number; whole: boolean } {
    const last = (apiRef.current?.score?.masterBars.length ?? 1) - 1;
    const sel = selectedBarRange();
    if (scopeMode === "selection" && sel) return { ...sel, whole: false };
    return { start: 0, end: Math.max(0, last), whole: true };
  }
  function assignScaleToScope() {
    const { start, end } = effectiveScope();
    setScaleAssignments((prev) => setScaleRange(prev, start, end, scalePicker.tonic, scalePicker.mode));
    markDirty();
  }
  function removeScaleZone(bar: number) {
    setScaleAssignments((prev) => prev.filter((a) => !(bar >= a.startBar && bar <= a.endBar)));
    markDirty();
  }
  // Calcula y propone la transposición de la zona hacia la escala del selector.
  function startScaleTranspose() {
    const { start, end, whole } = effectiveScope();
    const source = scaleAt(scaleAssignments, start);
    const fromTonic = source ? source.tonic : 0;
    const delta = shortestTranspose(fromTonic, scalePicker.tonic);
    setScaleTranspose({
      start,
      end,
      delta,
      fromLabel: source
        ? scaleDisplay(source.tonic, source.mode, chordNotation, { full: true })
        : `${scaleDisplay(0, "ionian", chordNotation, { full: true })} (por defecto)`,
      toLabel: scaleDisplay(scalePicker.tonic, scalePicker.mode, chordNotation, { full: true }),
      target: { ...scalePicker },
      wholePiece: whole,
    });
  }
  // Aplica la transposición confirmada: reescribe notas, ajusta la armadura de la zona
  // y reasigna la escala a la objetivo.
  function applyScaleTranspose() {
    const t = scaleTranspose;
    const api = apiRef.current;
    if (!t || !api?.score) {
      setScaleTranspose(null);
      return;
    }
    snapshot();
    const keySig = keySignatureFor(t.target.tonic, t.target.mode);
    for (const track of api.score.tracks) {
      if (lockedRef.current.has(track.index)) continue; // las pistas con candado no cambian
      for (const staff of track.staves) {
        // Guarda la armadura del compás siguiente a la zona para conservar el borde.
        const afterBar = staff.bars[t.end + 1];
        const afterKey = afterBar ? afterBar.keySignature : null;
        for (let i = t.start; i <= t.end; i++) {
          const bar = staff.bars[i];
          if (!bar) continue;
          if (t.delta !== 0) {
            for (const voice of bar.voices)
              for (const beat of voice.beats) beat.notes?.forEach((n) => shiftNote(n, t.delta));
          }
          bar.keySignature = keySig as unknown as alphaTab.model.KeySignature;
        }
        // Si tras la zona no había un cambio explícito, restablece para no propagar.
        if (afterBar && afterKey != null) afterBar.keySignature = afterKey;
      }
    }
    setScaleAssignments((prev) => setScaleRange(prev, t.start, t.end, t.target.tonic, t.target.mode));
    setScaleTranspose(null);
    setStaffRev((r) => r + 1);
    refresh(undefined, { full: true });
  }
  // Des-colapsa SOLO la barra (lateral o inferior) que contiene una sección cuando un
  // evento dispara su visibilidad (p. ej. activar "Escalas"). No toca el resto.
  function revealRegion(region: Region) {
    if (region === "left") setLeftCollapsed(false);
    else if (region === "right") setRightCollapsed(false);
    else if (region === "bottom") setBottomCollapsed(false);
  }
  // Recalcula las cajas de color de las zonas de escala (overlay sobre la partitura).
  function updateScaleOverlay() {
    const api = apiRef.current;
    const bl = (api as any)?.renderer?.boundsLookup;
    const staff = api?.tracks?.[0]?.staves?.[0];
    if (!scalesMode || !api || !bl || !staff || view.mode === "lyrics") {
      setScaleBoxes((b) => (b.length ? [] : b));
      return;
    }
    const boxes: { x: number; y: number; w: number; h: number; color: string; label?: string }[] = [];
    for (const a of scaleAssignments) {
      const color = scaleColor(a.tonic, a.mode);
      const label = scaleDisplay(a.tonic, a.mode, chordNotation, { full: true });
      for (let i = a.startBar; i <= a.endBar; i++) {
        const fb = staff.bars[i]?.voices?.[0]?.beats?.[0];
        if (!fb) continue;
        const bb = bl.findBeat(fb);
        if (!bb) continue; // no renderizado (lazy)
        const vb = bb.barBounds.visualBounds;
        boxes.push({ x: vb.x, y: vb.y, w: vb.w, h: vb.h, color, label: i === a.startBar ? label : undefined });
      }
    }
    setScaleBoxes(boxes);
  }

  // Asigna un instrumento (programa General MIDI) a una pista. Se guarda en el
  // score (playbackInfo.program) → afecta a la previsualización y a los exports
  // (MIDI/MP3). El audio se regenera de forma diferida (al pulsar play).
  function setTrackInstrument(index: number, program: number) {
    const track = apiRef.current?.score?.tracks[index];
    if (!track) return;
    track.playbackInfo.program = program;
    // El program-change del MIDI sale de una AUTOMACIÓN de instrumento en el primer
    // beat (la crea finish() desde playbackInfo.program la primera vez). Si ya existe,
    // cambiar playbackInfo no basta: hay que actualizar esa automación.
    const M = alphaTab.model;
    for (const staff of track.staves) {
      const firstBeat = staff.bars?.[0]?.voices?.[0]?.beats?.[0];
      if (!firstBeat) continue;
      const autom = firstBeat.getAutomation(M.AutomationType.Instrument);
      if (autom) autom.value = program;
      else firstBeat.automations.push(M.Automation.buildInstrumentAutomation(false, 0, program));
    }
    setTrackPrograms((p) => ({ ...p, [index]: program }));
    midiDirtyRef.current = true;
    markDirty();
  }
  // Elige el instrumento de render de una pista desde el selector (valor codificado:
  // "P:<programa>" = SF2/General MIDI, "I:<id>" = instrumento SFZ del catálogo).
  function chooseInstrument(index: number, value: string) {
    if (value.startsWith("P:")) {
      const program = Number(value.slice(2));
      setTrackInstrument(index, program); // actualiza el score (preview + export SF2)
      setTrackInstruments((m) => ({ ...m, [index]: { engine: "sf2", program } }));
    } else if (value.startsWith("I:")) {
      setTrackInstruments((m) => ({ ...m, [index]: { engine: "sfz", id: value.slice(2) } }));
    }
  }

  // ── Configuración del proyecto (modal) ─────────────────────────
  function openSettings() {
    setMetaTitle(projectTitle ?? "");
    setMetaDesc(projectDescription ?? "");
    setImportMsg(null);
    setSettingsOpen(true);
  }
  async function saveMeta() {
    if (!onUpdateMeta) return;
    setMetaSaving(true);
    try {
      await onUpdateMeta({ title: metaTitle.trim(), description: metaDesc });
      setScoreTitle(metaTitle.trim() || scoreTitle);
    } finally {
      setMetaSaving(false);
    }
  }
  // Combina las pistas de un fichero importado con las del Score actual: se añaden
  // a continuación (no reemplazan). Igualamos el nº de compases (rellenando con
  // compases vacíos) y reasignamos ids para no colisionar con los existentes; al
  // final recargamos por round-trip JSON para dejar el modelo consistente.
  async function importTracksFromFile(file: File) {
    const api = apiRef.current;
    if (!api) return;
    // Fichero Musix (.mu6 / .musix.json) o JSON de partitura: ABRE el proyecto
    // (reemplaza), restaurando partitura + preferencias embebidas. No es "añadir pistas".
    if (/\.(mu6|musix|json)$/i.test(file.name)) {
      setImporting(true);
      setImportMsg(null);
      try {
        const text = new TextDecoder().decode(new Uint8Array(await file.arrayBuffer()));
        const parsed = JSON.parse(text);
        const isWrapper = parsed && parsed.format === "musix" && parsed.score;
        const scoreJson = isWrapper ? JSON.stringify(parsed.score) : text;
        if (api.score) snapshot();
        freshLoadRef.current = false;
        pendingPrefsRef.current = isWrapper && parsed.prefs ? parsed.prefs : null;
        api.renderScore(alphaTab.model.JsonConverter.jsonToScore(scoreJson));
        midiDirtyRef.current = true;
        markDirty();
        setImportMsg({ ok: true, text: isWrapper ? "Proyecto Musix cargado. Recuerda guardar." : "Partitura JSON cargada." });
      } catch (err) {
        console.error("[import] JSON/Musix", err);
        setImportMsg({ ok: false, text: "JSON no válido o ilegible." });
      } finally {
        setImporting(false);
      }
      return;
    }
    // Proyecto vacío (sin score todavía): cargamos el fichero como partitura inicial.
    if (!api.score || api.score.tracks.length === 0) {
      setImporting(true);
      setImportMsg(null);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        snapshot();
        freshLoadRef.current = false;
        api.load(bytes);
        midiDirtyRef.current = true;
        markDirty();
        setImportMsg({ ok: true, text: "Fichero cargado. Recuerda guardar." });
      } catch (err) {
        console.error("[import] load inicial", err);
        setImportMsg({ ok: false, text: "No se pudo leer el fichero." });
      } finally {
        setImporting(false);
      }
      return;
    }
    setImporting(true);
    setImportMsg(null);
    try {
      const M = alphaTab.model;
      let imported: alphaTab.model.Score;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        imported = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, api.settings);
      } catch (err) {
        console.error("[import] loadScoreFromBytes", err);
        setImportMsg({ ok: false, text: "No se pudo leer el fichero." });
        return;
      }
      if (!imported.tracks.length) {
        setImportMsg({ ok: false, text: "El fichero no contiene pistas." });
        return;
      }
      const score = api.score;
      snapshot();
      // 1. Igualar nº de compases (si el importado tiene más, ampliamos el actual).
      while (score.masterBars.length < imported.masterBars.length) appendBar();
      const barCount = score.masterBars.length;
      // 2. Reasignar ids e incorporar cada pista, rellenando barras a barCount.
      let beatId = maxBeatId() + 1;
      let noteId = maxNoteId() + 1;
      const names: string[] = [];
      for (const t of imported.tracks) {
        for (const st of t.staves) {
          for (const b of st.bars)
            for (const v of b.voices)
              for (const bt of v.beats) {
                bt.id = beatId++;
                for (const n of bt.notes) n.id = noteId++;
              }
          while (st.bars.length < barCount) {
            const prev = st.bars[st.bars.length - 1];
            const bar = new M.Bar();
            if (prev) {
              bar.clef = prev.clef;
              bar.keySignature = prev.keySignature;
            }
            const voice = new M.Voice();
            const beat = new M.Beat();
            beat.id = beatId++;
            beat.duration = M.Duration.Whole;
            voice.addBeat(beat);
            bar.addVoice(voice);
            st.addBar(bar);
          }
          if (st.bars.length > barCount) st.bars.length = barCount;
        }
        score.addTrack(t);
        names.push(t.name || `Pista ${score.tracks.length}`);
      }
      // 3. Recarga limpia (round-trip) → refresca lista de pistas vía scoreLoaded.
      freshLoadRef.current = false;
      score.finish(api.settings);
      const json = alphaTab.model.JsonConverter.scoreToJson(score);
      const added = score.tracks.slice(score.tracks.length - names.length).map((t) => t.index);
      renderKeeping(alphaTab.model.JsonConverter.jsonToScore(json), [...selectedTracks, ...added]);
      midiDirtyRef.current = true;
      markDirty();
      setImportMsg({
        ok: true,
        text: `Añadida${names.length > 1 ? "s" : ""}: ${names.join(", ")}`,
      });
    } catch (err) {
      console.error("[import] merge", err);
      setImportMsg({ ok: false, text: "No se pudieron combinar las pistas." });
    } finally {
      setImporting(false);
    }
  }

  // Arrastrar-y-soltar un fichero sobre el lienzo o el área de importación.
  function onFileDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(false);
    const f = e.dataTransfer.files?.[0];
    if (f && !importing) importTracksFromFile(f);
  }

  // ── Persistencia / export ──────────────────────────────────────
  // Cualquier cambio en la partitura: marca "sin guardar" y (re)programa el
  // guardado automático para cuando pasen AUTOSAVE_MS sin más cambios.
  function markDirty() {
    revRef.current++;
    setDirty(true);
    if (!inFlightRef.current) retryRef.current = 0;
    scheduleAutosave(AUTOSAVE_MS);
  }
  function scheduleAutosave(delay: number) {
    window.clearTimeout(autoTimerRef.current);
    if (!autosaveOnRef.current || conflictRef.current) return;
    autoTimerRef.current = window.setTimeout(() => void runSave("auto"), delay);
  }
  // Guarda la partitura. `auto`: guardado automático (sin diálogos; un conflicto lo
  // pausa); `manual`: botón o Ctrl+S; `force`: el usuario eligió sobrescribir la
  // versión del servidor. Nunca hay dos guardados a la vez: si se pide uno durante
  // otro, se repite al terminar (con lo que haya cambiado mientras).
  async function runSave(mode: "auto" | "manual" | "force") {
    const api = apiRef.current;
    const save = onSaveRef.current;
    if (!api?.score || !save) return;
    if (mode === "auto" && (!autosaveOnRef.current || conflictRef.current)) return;
    if (inFlightRef.current) {
      const prev = pendingSaveRef.current;
      const rank = { auto: 0, manual: 1, force: 2 } as const;
      if (!prev || rank[mode] > rank[prev]) pendingSaveRef.current = mode;
      return;
    }
    window.clearTimeout(autoTimerRef.current);
    const rev = revRef.current;
    if (mode === "auto" && rev === savedRevRef.current) return; // nada nuevo
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(alphaTab.model.JsonConverter.scoreToJson(api.score));
    } catch (err) {
      console.error("[guardar] serializar", err);
      setSaveIssue("error");
      return;
    }
    setSaving(true);
    const task = (async () => {
      try {
        await save(json, { auto: mode === "auto", force: mode === "force" });
        savedRevRef.current = rev;
        retryRef.current = 0;
        conflictRef.current = false;
        setSaveIssue(null);
        const dt = new Date();
        setSavedAt(`${dt.getHours()}:${String(dt.getMinutes()).padStart(2, "0")}`);
        if (revRef.current === rev) setDirty(false);
      } catch (err) {
        // El motivo lo muestra la página (aviso de conflicto, error de red…); aquí
        // la partitura sigue "sin guardar".
        console.warn("[guardar]", err);
        if (isConflict(err)) {
          conflictRef.current = true;
          setSaveIssue("conflict");
        } else {
          setSaveIssue("error");
          // Sin red o fallo del servidor: reintento automático con espera creciente.
          if (isRetryable(err) && autosaveOnRef.current) {
            const delay = Math.min(AUTOSAVE_RETRY_MAX_MS, 2000 * 2 ** retryRef.current);
            retryRef.current++;
            scheduleAutosave(delay);
          }
        }
      }
    })();
    inFlightRef.current = task;
    await task;
    inFlightRef.current = null;
    setSaving(false);
    // Guardado pedido durante este: se hace ahora, con lo que haya cambiado mientras.
    const again = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (again === "force" || (again && revRef.current !== savedRevRef.current)) void runSave(again);
  }
  const runSaveRef = useRef(runSave);
  runSaveRef.current = runSave;
  function handleSave() {
    void runSave("manual");
  }
  // La página puede pedir un guardado (p. ej. «Guardar mi versión» tras un conflicto).
  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = { save: (o) => runSaveRef.current(o?.force ? "force" : "manual") };
    return () => {
      controlRef.current = null;
    };
  }, [controlRef]);
  // Activar/desactivar el guardado automático (preferencia de este navegador).
  function toggleAutosave() {
    const next = !autosaveOn;
    setAutosaveOn(next);
    autosaveOnRef.current = autosave && next;
    try {
      localStorage.setItem(AUTOSAVE_PREF_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
    if (next && revRef.current !== savedRevRef.current) scheduleAutosave(AUTOSAVE_MS);
    if (!next) window.clearTimeout(autoTimerRef.current);
  }
  // Aviso del navegador al cerrar/recargar con cambios sin guardar o en vuelo.
  useEffect(() => {
    if (!onSave || !(dirty || saving)) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty, saving, onSave]);
  function download(name: string, data: BlobPart, type = "application/octet-stream") {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }
  function exportGp() {
    const api = apiRef.current;
    if (!api?.score) return;
    const bytes = new alphaTab.exporter.Gp7Exporter().export(api.score, api.settings);
    download(`${title}.gp`, bytes as unknown as BlobPart);
  }
  function exportMscz() {
    const api = apiRef.current;
    if (!api?.score) return;
    const bytes = new alphaTab.exporter.MuseScoreExporter().export(api.score, api.settings);
    download(`${title}.mscz`, bytes as unknown as BlobPart);
  }
  // Formato Musix AUTOCONTENIDO: la partitura completa (modelo AlphaTab, superset
  // de lo que cabe en un .gp) + las preferencias propias de la app (colores,
  // instrumentos SFZ/SF2, descripciones, notación de acordes, pitch). Reabrir este
  // fichero restaura el proyecto entero, no solo la partitura.
  function exportJson() {
    const api = apiRef.current;
    if (!api?.score) return;
    const musix = {
      format: "musix",
      version: 1,
      app: "Musix",
      savedAt: new Date().toISOString(),
      prefs: {
        trackColors,
        chordNotation,
        instruments: trackInstruments,
        descriptions: trackDescriptions,
        playbackPitch,
        scales: scaleAssignments,
        visualizers,
        lockedTracks,
      },
      score: JSON.parse(alphaTab.model.JsonConverter.scoreToJson(api.score)),
    };
    download(`${title}.mu6`, JSON.stringify(musix), "application/json");
  }

  // ── Instrumentos animados ──────────────────────────────────────
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const instrumentTracks = useMemo(
    () => (hasScore && apiRef.current?.score ? summarizeTracks(apiRef.current.score, trackColors) : []),
    // postRenderTick: tras cada edición se vuelve a renderizar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasScore, trackColors, postRenderTick],
  );
  const instrumentFrames = useInstrumentFrames({
    api: apiRef.current,
    configs: visualizers ?? [],
    enabled: instrumentsUi.open && hasScore && view.mode === "score",
    playing,
    editBeat: selection ? cursorRef.current.beat : null,
    notation: chordNotation,
    trackColors,
    scales: scaleAssignments,
    scoreRev: postRenderTick,
  });
  const showInstruments = instrumentsUi.open && hasScore && view.mode === "score";
  const instrumentDock = (side: "bottom" | "right") =>
    showInstruments && (
      <InstrumentDock
        side={side}
        configs={visualizers ?? []}
        frames={instrumentFrames}
        tracks={instrumentTracks}
        notation={chordNotation}
        onChange={updateVisualizer}
        onRemove={removeVisualizer}
        onSettings={setInstrumentFocus}
        compact={narrow}
      />
    );

  // Botón de icono cuadrado, coherente en toda la barra.
  const iconBtn =
    "flex h-8 w-8 items-center justify-center rounded-md text-slate-300 transition-colors hover:bg-ink-600 disabled:opacity-40 disabled:hover:bg-transparent";
  const wrapperStyle =
    view.frame === "folio"
      ? { width: pageDims(view.orientation).width }
      : view.frame === "custom"
        ? { maxWidth: view.frameWidth }
        : undefined;
  // Marco ajustable: arrastrar un borde lo ensancha por los dos lados (va centrado).
  // Mientras se arrastra solo cambia el CSS; la partitura se recoloca al soltar.
  function startFrameResize(e: React.PointerEvent<HTMLDivElement>, side: 1 | -1) {
    const frame = frameRef.current;
    if (!frame) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = frame.getBoundingClientRect().width;
    const avail = frame.parentElement?.clientWidth ?? Infinity;
    let w = w0;
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.min(FRAME_WIDTH.max, avail, Math.max(FRAME_WIDTH.min, w0 + 2 * side * (ev.clientX - x0))));
      frame.style.maxWidth = `${w}px`;
      setFrameDragW(w);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      setFrameDragW(null);
      setView((v) => ({ ...v, frameWidth: w }));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  }

  // ── Bloques de panel (ubicables por región) ────────────────────
  // Bloque "Herramientas": Edición (figura/compases) + propiedades del beat/compás.
  // ── Editor ampliable: servicios para las extensiones (editor/) ──
  // Abren los diálogos de anotación con lo que ya tiene el beat del cursor.
  function openTextAnnot() {
    const beat = cursorRef.current.beat;
    if (!beat) return;
    setTextDraft(beat.text ?? "");
    setAnnotModal("text");
  }
  function openLyricAnnot() {
    const beat = cursorRef.current.beat;
    if (!beat) return;
    setLyricDraft(beat.lyrics?.[0] ?? "");
    setAnnotModal("lyric");
  }
  function openChordAnnot() {
    const beat = cursorRef.current.beat;
    if (!beat) return;
    const s = parseChordId(beat.chordId ?? null);
    setChordDraft(s?.kind === "known" ? { root: s.root, quality: s.quality } : { root: null, quality: "maj" });
    setCustomDraft(s?.kind === "custom" ? s.text : "");
    setAnnotModal("chord");
  }
  function openSectionAnnot() {
    const mb = (cursorRef.current.beat as any)?.voice?.bar?.masterBar;
    if (!mb) return;
    setSectionDraft(mb.section?.text ?? "");
    setAnnotModal("section");
  }
  function editorSelection(): EditorSelection {
    const { beat, string } = cursorRef.current;
    const bar = (beat as any)?.voice?.bar as alphaTab.model.Bar | undefined;
    const track = bar?.staff?.track ?? null;
    const beats = multiBeatsRef.current.length > 1 ? multiBeatsRef.current : [];
    let barRange: EditorSelection["barRange"] = null;
    if (beats.length) {
      const idx = beats.map((b) => (b as any).voice.bar.index as number);
      barRange = { start: Math.min(...idx), end: Math.max(...idx) };
    } else if (bar) barRange = { start: bar.index, end: bar.index };
    return {
      beat,
      note: beat ? noteAt(beat, string) : null,
      string,
      beats,
      barIndex: bar?.index ?? null,
      barRange,
      track,
      locked: !!track && lockedRef.current.has(track.index),
    };
  }
  // La lista de pistas cambió (añadir/borrar/mover): reindexa lo guardado por pista y
  // recarga. Las prefs se escriben ya en localStorage porque scoreLoaded las relee.
  function tracksChanged(map: (oldIndex: number) => number | null, copies: Record<number, number> = {}) {
    const api = apiRef.current;
    if (!api?.score) return;
    function remapRec<T>(rec: Record<number, T>): Record<number, T> {
      const out: Record<number, T> = {};
      for (const [k, v] of Object.entries(rec)) {
        const n = map(Number(k));
        if (n != null) out[n] = v;
      }
      return out;
    }
    const colors = remapRec(trackColors);
    const instruments = remapRec(trackInstruments);
    const descriptions = remapRec(trackDescriptions);
    // Las copias heredan sonido y descripción (el color, no: así se distinguen).
    for (const [n, o] of Object.entries(copies)) {
      if (trackInstruments[o] != null) instruments[Number(n)] = trackInstruments[o];
      if (trackDescriptions[o] != null) descriptions[Number(n)] = trackDescriptions[o];
    }
    const locked = lockedTracks.map(map).filter((n): n is number => n != null).sort((a, b) => a - b);
    const vis =
      visualizers?.map((v) => ({
        ...v,
        sources: v.sources
          .map((src) => ({ ...src, track: map(src.track) }))
          .filter((src): src is typeof src & { track: number } => src.track != null),
      })) ?? null;
    setTrackColors(colors);
    setTrackInstruments(instruments);
    setTrackDescriptions(descriptions);
    setLockedTracks(locked);
    lockedRef.current = new Set(locked);
    setVisualizers(vis);
    setMutedTracks((prev) => new Set([...prev].map(map).filter((n): n is number => n != null)));
    setSoloTrack((prev) => (prev == null ? null : map(prev)));
    try {
      localStorage.setItem(
        prefsKey(projectId),
        JSON.stringify({ ...loadPrefs(projectId), trackColors: colors, instruments, descriptions, lockedTracks: locked, visualizers: vis }),
      );
    } catch {
      /* ignore */
    }
    freshLoadRef.current = false;
    api.score.finish(api.settings);
    // Se siguen viendo las que se veían (con su índice nuevo) y las pistas nuevas.
    const oldCount = tracks.length;
    const images = new Set(Array.from({ length: oldCount }, (_, i) => map(i)).filter((n): n is number => n != null));
    const fresh = api.score.tracks.map((t) => t.index).filter((i) => !images.has(i));
    const kept = [...selectedTracks].map(map).filter((n): n is number => n != null);
    const multiRest = api.score.stylesheet.perTrackMultiBarRest;
    if (multiRest) {
      // El conjunto guarda índices viejos de pista: pasan a los nuevos.
      const next = new Set<number>();
      for (const i of multiRest) {
        const n = map(i);
        if (n != null) next.add(n);
      }
      api.score.stylesheet.perTrackMultiBarRest = next.size ? next : null;
    }
    tracksVersionRef.current = Date.now();
    const json = alphaTab.model.JsonConverter.scoreToJson(api.score);
    renderKeeping(alphaTab.model.JsonConverter.jsonToScore(json), [...kept, ...fresh]);
    midiDirtyRef.current = true;
    markDirty();
  }
  // Objeto estable (las extensiones lo guardan); sus métodos se renuevan en cada render.
  const svcRef = useRef<EditorServices | null>(null);
  const editListenersRef = useRef(new Set<(beat: Beat | null) => void>());
  const svc: EditorServices = (svcRef.current ??= {} as EditorServices);
  Object.assign(svc, {
    api: () => apiRef.current,
    score: () => apiRef.current?.score ?? null,
    selection: editorSelection,
    isLocked: (i: number) => lockedRef.current.has(i),
    trackUi: (i: number) => ({
      visible: selectedTracks.has(i),
      muted: mutedTracks.has(i),
      solo: soloTrack === i,
      locked: lockedRef.current.has(i),
      color: colorOf(i),
    }),
    notation: () => chordNotation,
    snapshot,
    commit: (opts?: { beat?: Beat | null; full?: boolean }) => {
      refresh(opts?.beat ?? null, { full: opts?.full });
      updateSelection();
      // Las extensiones pueden cambiar los datos de la canción (título incluido).
      const t = apiRef.current?.score?.title;
      if (t != null) setScoreTitle(t || "Sin título");
    },
    tracksChanged,
    select: (beat: Beat, string?: number) => {
      setSel([]);
      dragStartRef.current = beat;
      clickClientYRef.current = null;
      selectBeat(beat);
      if (string != null) {
        cursorRef.current = { beat, string };
        updateSelection();
      }
    },
    selectRange: (a: Beat, b: Beat) => {
      dragStartRef.current = a;
      selectBeat(b);
      setSel(a === b ? [] : beatsBetween(a, b));
    },
    clearSelection,
    seekTo: (beat: Beat) => {
      const api = apiRef.current;
      if (!api) return;
      ensureMidiFresh();
      seekTo(api.tickCache?.getBeatStart(beat) || beat.absolutePlaybackStart);
    },
    toast: showToast,
    openDialog: (o: { title: string; width?: number; render: (close: () => void) => ReactNode }) => setExtDialog(o),
    showTab: (t: EditorTab) => setEditorTab(t),
    run: (id: string) => {
      const a = editorActionsRef.current.find((x) => x.id === id);
      if (a) runAction(a, { svc, sel: editorSelection() });
    },
    ops: {
      insertBar: insertBarRelative,
      appendBar: appendBarAndSelect,
      deleteBar: deleteCurrentBar,
      setDuration,
      toggleDot: cycleDots,
      toggleTriplet: () => (multiBeatsRef.current.length > 1 ? applyTripletAll() : toggleTriplet()),
      toggleTie: () => (multiBeatsRef.current.length > 1 ? applyTieAll() : toggleTie()),
      setDynamics: applyDynamicsAll,
      transposeSelection,
      deleteAtCursor,
      placeNote: placeNoteAtCaret,
      copy: () => {
        const t = copySelection(false);
        if (t) navigator.clipboard?.writeText?.(t).catch(() => {});
      },
      cut: () => {
        const t = copySelection(true);
        if (t) navigator.clipboard?.writeText?.(t).catch(() => {});
      },
      paste: () => {
        const read = navigator.clipboard?.readText?.();
        if (read) read.then((t) => pasteFromText(t), () => pasteFromText(null));
        else pasteFromText(null);
      },
      openChord: openChordAnnot,
      openText: openTextAnnot,
      openLyric: openLyricAnnot,
      openSection: openSectionAnnot,
      openTrackSettings: (i: number) => setTrackModal(i),
      openProjectSettings: openSettings,
      showOnlyTrack,
      toggleTrackVisible: toggleTrack,
      toggleMute,
      toggleSolo,
      toggleLock,
      toggleLoop,
      setClef,
      setKeySignature,
      setTimeSignature,
      setTempo,
      toggleRepeatStart,
      toggleRepeatEnd,
      toggleEnding,
      applyToBeats: (fn: (b: Beat) => void, opts?: { full?: boolean }) => applyToTargets(fn, opts?.full),
      applyToNotes: (fn: (n: Note) => void, opts?: { scope?: "beat" | "note"; full?: boolean }) => {
        if (blockLocked()) return;
        const notes = markNotes(opts?.scope ?? "beat");
        if (!notes.length) return;
        snapshot();
        notes.forEach(fn);
        updateSelection();
        refresh(cursorRef.current.beat, { full: opts?.full || multiBeatsRef.current.length > 1 });
      },
      playPause,
      setSpeed: changeSpeed,
    },
    speed: () => speed,
    onEdit: (cb: (beat: Beat | null) => void) => {
      editListenersRef.current.add(cb);
      return () => editListenersRef.current.delete(cb);
    },
  } satisfies EditorServices);
  const editorActions = useMemo(() => EXTENSIONS.flatMap((e) => e.actions?.(svc) ?? []), [svc]);
  const editorActionsRef = useRef(editorActions);
  editorActionsRef.current = editorActions;
  const editorSections = useMemo(() => EXTENSIONS.flatMap((e) => e.sections ?? []), []);

  // Pestaña que sigue a la selección (clic izquierdo en la partitura), salvo fijada.
  function followTab(clientX: number, clientY: number) {
    const api = apiRef.current;
    const surf = containerRef.current;
    if (tabPinnedRef.current || !api?.score || !surf) return;
    const hit = hitTest(api, surf, clientX, clientY);
    const tab: Partial<Record<HitTarget["kind"], EditorTab>> = {
      note: "note",
      beat: "note",
      selection: "note",
      bar: "bar",
      trackName: "track",
      title: "song",
    };
    const t = tab[hit.kind];
    if (t) setEditorTab(t);
  }
  // Clic derecho: selecciona lo que hay debajo (salvo dentro de la selección múltiple)
  // y abre el menú de ese sitio.
  function onScoreContextMenu(e: React.MouseEvent) {
    const api = apiRef.current;
    const surf = containerRef.current;
    if (!api?.score || !surf) return;
    e.preventDefault();
    const hit = hitTest(api, surf, e.clientX, e.clientY, multiBeatsRef.current);
    if (hit.kind === "note" && hit.note) {
      setSel([]);
      dragStartRef.current = hit.note.beat;
      selectNote(hit.note);
    } else if ((hit.kind === "beat" || hit.kind === "bar") && hit.beat) {
      setSel([]);
      dragStartRef.current = hit.beat;
      clickClientYRef.current = hit.kind === "beat" ? e.clientY : null; // altura del clic → nota a colocar
      selectBeat(hit.beat);
    }
    openMenuFor(hit);
  }
  function openMenuFor(hit: HitTarget) {
    const sel = editorSelection();
    const items = buildMenu(editorActions, { svc, sel, target: hit });
    if (!items.length) return;
    const trackLabel = (i?: number) => (i != null ? tracks.find((t) => t.index === i)?.name : undefined);
    const title =
      hit.kind === "trackName"
        ? trackLabel(hit.trackIndex)
        : hit.kind === "title"
          ? "Partitura"
          : hit.kind === "selection"
            ? `${sel.beats.length} posiciones`
            : hit.barIndex != null
              ? [`Compás ${hit.barIndex + 1}`, trackLabel(hit.trackIndex)].filter(Boolean).join(" · ")
              : undefined;
    setCtxMenu({ x: hit.clientX, y: hit.clientY, items, title });
  }
  // Tecla Menú o Mayús+F10: el menú de la selección actual, junto al cursor.
  function openMenuForSelection() {
    const surf = containerRef.current;
    if (!surf) return;
    const r = surf.getBoundingClientRect();
    const sel = editorSelection();
    const box = overlay?.box;
    const x = box ? r.left + box.x + box.w : r.left + 40;
    const y = box ? r.top + box.y + box.h / 2 : r.top + 40;
    const kind: HitTarget["kind"] = sel.beats.length > 1 ? "selection" : sel.note ? "note" : sel.beat ? "beat" : "page";
    openMenuFor({ kind, beat: sel.beat, note: sel.note, barIndex: sel.barIndex ?? undefined, trackIndex: sel.track?.index, clientX: x, clientY: y });
  }

  // Pestañas del panel de edición: lo propio del visor; las extensiones añaden secciones.
  const selectionInfo = (
    <>
        {multiBeats.length > 1 ? (
          <p className="mb-2 flex items-center justify-between gap-2 rounded bg-accent/15 px-2 py-1 text-xs text-accent-soft ring-1 ring-accent/40">
            <span>
              <b>{multiBeats.length}</b> posiciones seleccionadas
            </span>
            <button className="text-slate-400 hover:text-accent" onClick={() => setSel([])}>
              limpiar
            </button>
          </p>
        ) : selection ? (
          <p className="mb-2 text-xs text-slate-300">
            Compás <b>{selection.bar ?? "—"}</b> · {selection.label}
          </p>
        ) : (
          <p className="mb-2 text-xs text-slate-500">
            Clic en una nota o compás. Arrastra para seleccionar varias.
          </p>
        )}
    </>
  );
  const editHelp = (
        <div className="flex justify-end">
          <Tooltip wide label="Clic en línea/espacio fija la altura · ↑↓ línea/espacio (Mayús: semitono) · Enter coloca · Supr quita nota → posición; en un compás sin notas, lo borra · Mayús+clic o Mayús+←/→ selecciona (también compases enteros) · Ctrl+C/X/V copia, corta y pega en el cursor · . puntillo · → añade posición si el compás no está completo, si no pasa/crea compás · Clic derecho o tecla Menú: opciones de lo que hay debajo · Ctrl+K busca cualquier acción · Ctrl+G va a un compás · Ctrl+↑/↓ cambia de pista · Esc quita la selección">
            <span className="flex h-5 w-5 cursor-help items-center justify-center rounded-full border border-ink-600 text-[10px] text-slate-500">
              ?
            </span>
          </Tooltip>
        </div>
  );
  const noteTabContent = (
    <div className="px-3 py-3">
      {selectionInfo}
        <div className="mb-2">
          <ToolLabel>Figura a colocar</ToolLabel>
          <div className="flex flex-wrap gap-1">
            {DURATIONS.map((d) => (
              <ToolButton
                key={d.label}
                title={d.title}
                desc={`Figura de 1/${d.label}`}
                active={d.value === placeDuration}
                onClick={() => chooseDuration(d.value)}
              >
                <MusicGlyph name={d.glyph} size={22} />
              </ToolButton>
            ))}
            <ToolButton
              title="Puntillo"
              desc="Alarga la figura la mitad de su valor (tecla .)"
              active={!!placeDots}
              onClick={togglePlaceDot}
            >
              <MusicGlyph name="dotted" size={22} />
            </ToolButton>
          </div>
        </div>
      {selection?.hasBeat && (
        <>
          <div className="mb-2">
            <ToolLabel>Dinámica</ToolLabel>
            <div className="flex flex-wrap gap-1">
              {DYNAMICS.map((d) => (
                <ToolButton
                  key={d.label}
                  title={d.label}
                  desc={d.desc}
                  active={selection.dynamics === d.value}
                  onClick={() => applyDynamicsAll(d.value)}
                >
                  <span className="text-xs font-semibold italic">{d.label}</span>
                </ToolButton>
              ))}
              <ToolButton
                title="Crescendo"
                desc="Aumenta la intensidad progresivamente"
                active={selection.crescendo === 1}
                onClick={() => setCrescendo(1)}
              >
                <MusicGlyph name="crescendo" size={16} />
              </ToolButton>
              <ToolButton
                title="Diminuendo"
                desc="Reduce la intensidad progresivamente"
                active={selection.crescendo === 2}
                onClick={() => setCrescendo(2)}
              >
                <MusicGlyph name="diminuendo" size={16} />
              </ToolButton>
            </div>
          </div>

          <div className="mb-2">
            <ToolLabel>Articulación</ToolLabel>
            <div className="flex flex-wrap items-center gap-1">
              <ToolButton
                title="Tresillo"
                desc={multiBeats.length > 1 ? "Aplica tresillo a la selección" : "Tres figuras en el espacio de dos"}
                active={selection.triplet && multiBeats.length <= 1}
                onClick={() => (multiBeats.length > 1 ? applyTripletAll() : toggleTriplet())}
              >
                <MusicGlyph name="triplet" size={16} />
              </ToolButton>
              <ToolButton
                title="Ligadura"
                desc={multiBeats.length > 1 ? "Liga las notas de la selección" : "Liga con la nota siguiente"}
                active={selection.tie && multiBeats.length <= 1}
                onClick={() => (multiBeats.length > 1 ? applyTieAll() : toggleTie())}
              >
                <MusicGlyph name="tie" size={16} />
              </ToolButton>
              <ToolButton
                title="Puntillo"
                desc="Alarga la figura señalada la mitad de su valor (tecla .)"
                active={selection.dots > 0}
                onClick={cycleDots}
              >
                <MusicGlyph name="dotted" size={16} />
                {selection.dots > 1 && <span className="ml-0.5 text-[10px]">×{selection.dots}</span>}
              </ToolButton>
              <PlusMinus
                title="Semitono"
                descMinus="Baja la selección un semitono"
                descPlus="Sube la selección un semitono"
                onMinus={() => transposeSelection(-1)}
                onPlus={() => transposeSelection(1)}
                center={<Icon name="music" size={12} />}
              />
            </div>
          </div>

          <div className="mb-2">
            <ToolLabel>Expresión</ToolLabel>
            <div className="flex flex-wrap items-center gap-1">
              <ToolButton
                title="Ligadura de expresión"
                desc={
                  multiBeats.length > 1
                    ? "Legato de la primera a la última nota de la selección"
                    : "Legato hasta la nota siguiente (otra vez la quita)"
                }
                active={selection.slur}
                onClick={toggleSlur}
              >
                <MusicGlyph name="slur" size={18} />
              </ToolButton>
              <ToolButton
                title="Staccato"
                desc="Nota corta y separada"
                active={selection.staccato}
                onClick={toggleStaccato}
              >
                <MusicGlyph name="staccato" size={18} />
              </ToolButton>
              <ToolButton
                title="Acento"
                desc="Nota acentuada (más fuerte)"
                active={selection.accent === 1}
                onClick={() => toggleAccent(alphaTab.model.AccentuationType.Normal)}
              >
                <MusicGlyph name="accent" size={18} />
              </ToolButton>
              <ToolButton
                title="Acento fuerte"
                desc="Marcato: acento más marcado"
                active={selection.accent === 2}
                onClick={() => toggleAccent(alphaTab.model.AccentuationType.Heavy)}
              >
                <MusicGlyph name="marcato" size={18} />
              </ToolButton>
              <ToolButton
                title="Calderón"
                desc="Fermata: sostener la posición (en todas las pistas)"
                active={selection.fermata}
                onClick={toggleFermata}
              >
                <MusicGlyph name="fermata" size={18} />
              </ToolButton>
              <ToolButton
                title="Vibrato"
                desc="Vibrato ligero en la nota"
                active={selection.vibrato}
                onClick={toggleVibrato}
              >
                <MusicGlyph name="vibrato" size={18} />
              </ToolButton>
            </div>
          </div>

          {selection.stringed && (
            <div className="mb-2">
              <ToolLabel>Técnicas de cuerda</ToolLabel>
              <div className="flex flex-wrap items-center gap-1">
                <ToolButton
                  title="Hammer-on / pull-off"
                  desc="Ligado a la nota siguiente de la misma cuerda (H o P según suba o baje)"
                  active={selection.hammer}
                  onClick={toggleHammer}
                >
                  <span className="text-[11px] font-semibold">H/P</span>
                </ToolButton>
                <Menu
                  align="left"
                  width={220}
                  trigger={
                    <Tooltip label="Slide" desc="Deslizamiento de entrada o de salida">
                      <button
                        type="button"
                        aria-label="Slide"
                        className={`flex h-8 items-center gap-0.5 rounded px-1.5 ${
                          selection.slideIn || selection.slideOut
                            ? "bg-accent text-ink-900"
                            : "bg-ink-700 text-slate-300 hover:bg-ink-600"
                        }`}
                      >
                        <MusicGlyph name="slide" size={18} />
                        <Icon name="chevronDown" size={12} />
                      </button>
                    </Tooltip>
                  }
                >
                  {(close) => (
                    <div role="menu" aria-label="Slides de la nota">
                      {SLIDES.map((o) => {
                        const on = (o.dir === "in" ? selection.slideIn : selection.slideOut) === o.value;
                        return (
                          <button
                            key={o.label}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={on}
                            onClick={() => {
                              toggleSlide(o.dir, o.value);
                              close();
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-slate-200 hover:bg-ink-700"
                          >
                            <span className={`flex h-4 w-4 items-center justify-center ${on ? "text-accent" : "text-transparent"}`}>
                              <Icon name="check" size={14} />
                            </span>
                            {o.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </Menu>
                <ToolButton
                  title="Palm mute"
                  desc="Apagado con la palma (P.M.)"
                  active={selection.palmMute}
                  onClick={togglePalmMute}
                >
                  <span className="text-[11px] font-semibold">P.M.</span>
                </ToolButton>
                <ToolButton
                  title="Bend ½"
                  desc="Estira la cuerda medio tono"
                  active={selection.bend === 2}
                  onClick={() => toggleBend(2)}
                >
                  <MusicGlyph name="bend" size={16} />
                  <span className="text-[10px] font-semibold">½</span>
                </ToolButton>
                <ToolButton
                  title="Bend 1"
                  desc="Estira la cuerda un tono (full)"
                  active={selection.bend === 4}
                  onClick={() => toggleBend(4)}
                >
                  <MusicGlyph name="bend" size={16} />
                  <span className="text-[10px] font-semibold">1</span>
                </ToolButton>
              </div>
            </div>
          )}
          <div>
            <ToolLabel>Anotaciones</ToolLabel>
            <div className="flex flex-wrap gap-1">
              <ToolButton
                title="Texto"
                desc="Frase o indicación sobre la posición"
                active={!!selection.text}
                onClick={() => {
                  setTextDraft(selection.text);
                  setAnnotModal("text");
                }}
              >
                <Icon name="text" size={16} />
              </ToolButton>
              <ToolButton
                title="Letra"
                desc="Sílaba o palabra del pulso (tecla T)"
                active={!!selection.lyric}
                onClick={() => {
                  setLyricDraft(selection.lyric);
                  setAnnotModal("lyric");
                }}
              >
                <Icon name="lyrics" size={16} />
              </ToolButton>
              <ToolButton
                title={selection.chordId ? `Acorde: ${chordDisplay(selection.chordId, chordNotation)}` : "Acorde"}
                desc="Acorde mostrado sobre la posición"
                active={!!selection.chordId}
                onClick={() => {
                  const s = parseChordId(selection.chordId);
                  setChordDraft(s?.kind === "known" ? { root: s.root, quality: s.quality } : { root: null, quality: "maj" });
                  setCustomDraft(s?.kind === "custom" ? s.text : "");
                  setAnnotModal("chord");
                }}
              >
                <Icon name="chord" size={16} />
              </ToolButton>
              <ToolButton
                title="Sección"
                desc="Título de parte (Estrofa, Estribillo, Puente…)"
                active={!!selection.section}
                onClick={() => {
                  setSectionDraft(selection.section);
                  setAnnotModal("section");
                }}
              >
                <Icon name="section" size={16} />
              </ToolButton>
            </div>
          </div>
        </>
      )}
      {editHelp}
    </div>
  );
  const barTabContent = (
    <div className="px-3 py-3">
      {selectionInfo}
        <div className="mb-2">
          <ToolLabel>Compases</ToolLabel>
          <div className="flex flex-wrap gap-1">
            <ToolButton
              title="Insertar compás antes"
              desc="Nuevo compás vacío justo antes del actual"
              disabled={!selection?.hasBeat}
              onClick={() => insertBarRelative("before")}
            >
              <Icon name="barInsertBefore" size={18} />
            </ToolButton>
            <ToolButton
              title="Insertar compás después"
              desc="Nuevo compás vacío justo después del actual"
              disabled={!selection?.hasBeat}
              onClick={() => insertBarRelative("after")}
            >
              <Icon name="barInsertAfter" size={18} />
            </ToolButton>
            <ToolButton
              title="Añadir compás al final"
              desc="Crea un compás vacío al final (también con → en el último pulso)"
              onClick={appendBarAndSelect}
            >
              <Icon name="barAppend" size={18} />
            </ToolButton>
            <ToolButton
              title="Eliminar el compás actual"
              desc="Borra el compás en todas las pistas"
              disabled={!selection?.hasBeat}
              onClick={deleteCurrentBar}
            >
              <Icon name="trash" size={17} />
            </ToolButton>
          </div>
          {selection?.hasBeat && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              <Tooltip label="Clave" desc="Cambia la clave desde este compás. «Heredar» quita el cambio.">
                <span className="inline-flex items-center gap-1 rounded bg-ink-700 pl-1.5">
                  <Icon name="clef" size={14} className="text-slate-400" />
                  <select
                    aria-label="Clave"
                    className="rounded bg-ink-700 py-1 pr-1 text-xs text-slate-200"
                    value={selection.clef}
                    onChange={(e) => (e.target.value === "inherit" ? inheritClef() : setClef(Number(e.target.value)))}
                  >
                    {CLEFS.map((c) => (
                      <option key={c.label} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                    {selection.bar !== 1 && <option value="inherit">↺ heredar</option>}
                  </select>
                </span>
              </Tooltip>
              <Tooltip label="Armadura" desc="Tonalidad (sostenidos/bemoles) desde este compás. «Heredar» quita el cambio.">
                <span className="inline-flex items-center gap-1 rounded bg-ink-700 pl-1.5">
                  <Icon name="keySignature" size={14} className="text-slate-400" />
                  <select
                    aria-label="Armadura"
                    className="rounded bg-ink-700 py-1 pr-1 text-xs text-slate-200"
                    value={selection.keySig}
                    onChange={(e) =>
                      e.target.value === "inherit" ? inheritKeySignature() : setKeySignature(Number(e.target.value))
                    }
                  >
                    {KEYS.map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                    {selection.bar !== 1 && <option value="inherit">↺ heredar</option>}
                  </select>
                </span>
              </Tooltip>
              <Tooltip label="Compás (métrica)" desc="Numerador/denominador desde este compás.">
                <span className="inline-flex items-center gap-1 rounded bg-ink-700 px-1.5 py-0.5">
                  <Icon name="meter" size={14} className="text-slate-400" />
                  <input
                    type="number"
                    min={1}
                    max={32}
                    aria-label="Numerador del compás"
                    value={selection.timeNum}
                    onChange={(e) => setTimeSignature(Number(e.target.value), selection.timeDen)}
                    className="w-9 rounded bg-ink-800 px-1 py-0.5 text-center text-xs text-slate-200"
                  />
                  <span className="text-slate-500">/</span>
                  <select
                    aria-label="Denominador del compás"
                    className="rounded bg-ink-800 px-1 py-0.5 text-xs text-slate-200"
                    value={selection.timeDen}
                    onChange={(e) => setTimeSignature(selection.timeNum, Number(e.target.value))}
                  >
                    {[1, 2, 4, 8, 16, 32].map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </span>
              </Tooltip>
              {selection.bar !== 1 && (
                <ToolButton
                  title="Heredar métrica anterior"
                  desc="Quita el cambio de compás (vuelve a la métrica previa)"
                  onClick={inheritTimeSignature}
                >
                  <Icon name="undo" size={15} />
                </ToolButton>
              )}
            </div>
          )}
        </div>
      {selection?.hasBeat && (
        <>
          <div className="mb-2">
            <ToolLabel>Estructura</ToolLabel>
            <div className="flex flex-wrap items-center gap-1">
              <ToolButton
                title="Inicio de repetición"
                desc="Marca el comienzo de un fragmento que se repite"
                active={selection.repeatStart}
                onClick={toggleRepeatStart}
              >
                <MusicGlyph name="repeatStart" size={16} />
              </ToolButton>
              <ToolButton
                title="Fin de repetición"
                desc="Marca el final de la repetición"
                active={selection.repeatEnd}
                onClick={toggleRepeatEnd}
              >
                <MusicGlyph name="repeatEnd" size={16} />
              </ToolButton>
              <ToolButton
                title="Primera vuelta"
                desc="Casilla de 1ª vez sobre el compás"
                active={!!(selection.endings & 1)}
                onClick={() => toggleEnding(0)}
              >
                <span className="text-xs font-semibold">1.</span>
              </ToolButton>
              <ToolButton
                title="Segunda vuelta"
                desc="Casilla de 2ª vez sobre el compás"
                active={!!(selection.endings & 2)}
                onClick={() => toggleEnding(1)}
              >
                <span className="text-xs font-semibold">2.</span>
              </ToolButton>
              <Menu
                align="left"
                width={230}
                trigger={
                  <Tooltip
                    label="Marcas de salto"
                    desc="Segno, Coda, Fine, To Coda, D.C., D.S… Un compás puede llevar varias."
                  >
                    <button
                      type="button"
                      aria-label="Marcas de salto"
                      className={`flex h-8 max-w-[150px] items-center gap-1 rounded px-1.5 text-xs ${
                        selection.directions.length
                          ? "bg-accent/20 text-accent"
                          : "bg-ink-700 text-slate-300 hover:bg-ink-600"
                      }`}
                    >
                      <span className="truncate">
                        {selection.directions.length
                          ? DIRECTIONS.filter((d) => selection.directions.includes(d.value))
                              .map((d) => d.label)
                              .join(", ")
                          : "Saltos"}
                      </span>
                      <Icon name="chevronDown" size={12} />
                    </button>
                  </Tooltip>
                }
              >
                {(close) => (
                  <div role="menu" aria-label="Marcas de salto del compás">
                    {DIRECTIONS.map((d) => {
                      const on = selection.directions.includes(d.value);
                      return (
                        <button
                          key={d.value}
                          type="button"
                          role="menuitemcheckbox"
                          aria-checked={on}
                          title={d.desc}
                          onClick={() => toggleDirection(d.value)}
                          className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-slate-200 hover:bg-ink-700"
                        >
                          <span className={`flex h-4 w-4 items-center justify-center ${on ? "text-accent" : "text-transparent"}`}>
                            <Icon name="check" size={14} />
                          </span>
                          {d.label}
                        </button>
                      );
                    })}
                    <div className="my-1 h-px bg-ink-600" />
                    <MenuItem
                      onClick={() => {
                        toggleDirection(null);
                        close();
                      }}
                    >
                      Quitar todas
                    </MenuItem>
                  </div>
                )}
              </Menu>
              <Tooltip
                label="Tempo"
                desc="Pulsaciones por minuto (negra) desde este compás. Enter o salir del campo lo aplica."
              >
                <span
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                    selection.tempoHere ? "bg-accent/20" : "bg-ink-700"
                  }`}
                >
                  <MusicGlyph name="quarter" size={16} className="text-slate-400" />
                  <span className="text-xs text-slate-500">=</span>
                  <input
                    key={`${selection.bar}-${selection.tempo}`}
                    type="number"
                    min={20}
                    max={400}
                    aria-label="Tempo (BPM)"
                    defaultValue={selection.tempo}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v && Number(v) > 0) setTempo(Number(v));
                      else e.target.value = String(selection.tempo); // vacío: se deja como estaba
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                    className="w-12 rounded bg-ink-800 px-1 py-0.5 text-center text-xs text-slate-200"
                  />
                </span>
              </Tooltip>
              {selection.tempoHere && selection.bar !== 1 && (
                <ToolButton title="Quitar cambio de tempo" desc="Este compás sigue el tempo anterior" onClick={removeTempo}>
                  <Icon name="undo" size={15} />
                </ToolButton>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
  const trackTabContent = (() => {
    const t = selection && selection.track >= 0 ? tracks.find((x) => x.index === selection.track) : undefined;
    if (!t) return <p className="px-3 py-3 text-xs text-slate-500">Selecciona una nota de una pista, o clic derecho en su nombre.</p>;
    const locked = lockedTracks.includes(t.index);
    return (
      <div className="px-3 py-3">
        <p className="mb-2 flex items-center gap-2 text-sm text-slate-100">
          <span className="h-3 w-3 shrink-0 rounded-sm ring-1 ring-black/20" style={{ background: colorOf(t.index) }} />
          <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
        </p>
        <div className="flex flex-wrap gap-1">
          <ToolButton title="Configurar pista" desc="Nombre, color y descripción" onClick={() => setTrackModal(t.index)}>
            <Icon name="settings" size={15} />
          </ToolButton>
          <ToolButton
            title={locked ? "Desbloquear" : "Bloquear"}
            desc="Con candado solo se admiten anotaciones (acordes, textos, letra)"
            active={locked}
            onClick={() => toggleLock(t.index)}
          >
            <Icon name={locked ? "lock" : "unlock"} size={15} />
          </ToolButton>
          <ToolButton title="Ver solo esta pista" onClick={() => showOnlyTrack(t.index)}>
            <Icon name="eye" size={15} />
          </ToolButton>
        </div>
      </div>
    );
  })();
  const songTabContent = (
    <div className="px-3 py-3">
      <p className="mb-1 truncate text-sm font-medium text-slate-100">{scoreTitle}</p>
      <button className="text-xs text-slate-400 hover:text-accent" onClick={openSettings}>
        Título y descripción del proyecto…
      </button>
    </div>
  );
  const toolsBlockContent = (
    <EditorPanel
      tab={editorTab}
      onTab={setEditorTab}
      pinned={tabPinned}
      onPin={setTabPinned}
      builtIn={{ song: songTabContent, track: trackTabContent, bar: barTabContent, note: noteTabContent }}
      sections={editorSections}
      svc={svc}
      sel={svc.selection()}
      rev={postRenderTick}
    />
  );

  // Bloque "Pistas": vista en lista (controles) o cronograma (cuadrados por compás).
  const score = apiRef.current?.score;
  const barCount = score?.masterBars.length ?? 0;
  const barIdx = Array.from({ length: barCount }, (_, i) => i);
  // Estado de guardado que se muestra junto al botón Guardar.
  const autoActive = autosave && autosaveOn;
  const saveStatus: { key: string; label: string; dot: string; hint: string } = saving
    ? { key: "saving", label: "Guardando…", dot: "bg-sky-400 animate-pulse", hint: "Guardando los cambios…" }
    : saveIssue === "conflict"
      ? {
          key: "conflict",
          label: "Sin guardar",
          dot: "bg-amber-400",
          hint: "La partitura ha cambiado fuera de este editor. Elige qué hacer en el aviso de arriba; mientras, no se guarda automáticamente.",
        }
      : saveIssue === "error" && dirty
        ? {
            key: "error",
            label: "Error al guardar",
            dot: "bg-red-500",
            hint: autoActive
              ? "No se pudo guardar. Se reintentará automáticamente; también puedes pulsar Guardar."
              : "No se pudo guardar. Comprueba la conexión y vuelve a intentarlo.",
          }
        : dirty
          ? {
              key: "dirty",
              label: "Sin guardar",
              dot: "bg-amber-400",
              hint: autoActive
                ? "Hay cambios sin guardar: se guardarán solos en unos segundos."
                : "Hay cambios sin guardar. El guardado automático está desactivado.",
            }
          : {
              key: "saved",
              label: "Guardado",
              dot: "bg-emerald-500",
              hint: savedAt
                ? `Guardado a las ${savedAt}.${autoActive ? " Los cambios se guardan automáticamente." : ""}`
                : autoActive
                  ? "Los cambios se guardan automáticamente."
                  : "Sin cambios pendientes.",
            };
  const setTracksView = (v: "list" | "timeline") => setLayout({ ...layout, tracksView: v });
  const tracksBlockContent = (
    <div className="px-3 py-3">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Pistas</h4>
        <div className="flex items-center gap-2">
          <Tooltip label="Colocar el panel de pistas" desc="Izquierda, derecha o abajo">
            <button
              aria-label="Colocar el panel de pistas"
              className="flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-ink-600 hover:text-slate-200"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                const place = (region: Region) => setLayout({ ...layout, placement: { ...layout.placement, tracks: region } });
                setCtxMenu({
                  x: r.left,
                  y: r.bottom + 4,
                  title: "Panel de pistas",
                  items: REGION_OPTIONS.map((o) => ({
                    kind: "item" as const,
                    id: `tracks.place.${o.value}`,
                    label: o.value === "hidden" ? "Ocultar (vuelve desde Vista)" : o.label,
                    checked: layout.placement.tracks === o.value,
                    enabled: true,
                    run: () => place(o.value),
                  })),
                });
              }}
            >
              <Icon name="view" size={13} />
            </button>
          </Tooltip>
          <span className="whitespace-nowrap text-[10px] text-slate-600" title="Pistas visibles">{selectedTracks.size}/{tracks.length}</span>
          <Tooltip label="Mostrar todas (multipista)">
            <button
              aria-label="Vista multipista (todas)"
              className="rounded bg-ink-700/60 px-1.5 py-1 text-[10px] text-slate-300 hover:bg-ink-600 disabled:opacity-40"
              onClick={showAllTracks}
              disabled={selectedTracks.size === tracks.length}
            >
              Todas
            </button>
          </Tooltip>
          <div className="flex items-center rounded bg-ink-700/60">
            <Tooltip label="Vista de lista">
              <button
                aria-label="Vista de lista"
                className={`flex h-6 w-6 items-center justify-center rounded ${
                  layout.tracksView === "list" ? "bg-accent text-ink-900" : "text-slate-400 hover:bg-ink-600"
                }`}
                onClick={() => setTracksView("list")}
              >
                <Icon name="list" size={14} />
              </button>
            </Tooltip>
            <Tooltip label="Cronograma de compases">
              <button
                aria-label="Cronograma de compases"
                className={`flex h-6 w-6 items-center justify-center rounded ${
                  layout.tracksView === "timeline" ? "bg-accent text-ink-900" : "text-slate-400 hover:bg-ink-600"
                }`}
                onClick={() => setTracksView("timeline")}
              >
                <Icon name="grid" size={14} />
              </button>
            </Tooltip>
          </div>
        </div>
      </div>

      {layout.tracksView === "list" ? (
        <>
        <p className="mb-1.5 text-[10px] leading-snug text-slate-600">
          Clic: ver solo esa · Alt+clic: añadir/quitar · Doble clic: ajustes
        </p>
        <ul
          className={
            layout.placement.tracks === "bottom"
              ? "grid gap-1 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]"
              : "space-y-0.5"
          }
        >
          {tracks.map((t) => {
            const visible = selectedTracks.has(t.index);
            const muted = mutedTracks.has(t.index);
            const locked = lockedTracks.includes(t.index);
            return (
              <li
                key={t.index}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMenuFor({ kind: "trackName", trackIndex: t.index, clientX: e.clientX, clientY: e.clientY });
                }}
                className={`rounded px-1.5 py-1 ${
                  visible ? "bg-accent/10 ring-1 ring-accent/30" : "hover:bg-ink-700"
                }`}
              >
                <div className="flex items-center gap-1">
                  <div
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 select-none"
                    onClick={(e) => (e.altKey ? toggleTrack(t.index) : showOnlyTrack(t.index))}
                    onDoubleClick={() => setTrackModal(t.index)}
                    title="Clic: ver solo esta · Alt+clic: añadir/quitar · Doble clic: configurar"
                  >
                    <span
                      className="h-3 w-3 shrink-0 rounded-sm ring-1 ring-black/20"
                      style={{ background: colorOf(t.index) }}
                    />
                    <span className={`min-w-0 flex-1 truncate text-sm ${visible ? "text-slate-100" : "text-slate-500"}`}>{t.name}</span>
                  </div>
                  <Tooltip label="Configurar pista">
                    <button
                      aria-label={`Configurar ${t.name}`}
                      className="flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-ink-600 hover:text-accent"
                      onClick={() => setTrackModal(t.index)}
                    >
                      <Icon name="settings" size={14} />
                    </button>
                  </Tooltip>
                  <Tooltip label={visible ? "Quitar de la vista" : "Añadir a la vista"}>
                    <button
                      className={`flex h-6 w-6 items-center justify-center rounded ${
                        visible ? "text-accent hover:bg-ink-600" : "text-slate-600 hover:bg-ink-600"
                      }`}
                      onClick={() => toggleTrack(t.index)}
                    >
                      <Icon name={visible ? "eye" : "eyeOff"} size={15} />
                    </button>
                  </Tooltip>
                  <Tooltip label={soloTrack === t.index ? "Quitar solo" : "Solo"}>
                    <button
                      className={`flex h-6 w-6 items-center justify-center rounded text-[10px] font-bold ${
                        soloTrack === t.index ? "bg-accent text-ink-900" : "text-slate-500 hover:bg-ink-600"
                      }`}
                      onClick={() => toggleSolo(t.index)}
                    >
                      S
                    </button>
                  </Tooltip>
                  <Tooltip label={muted ? "Activar sonido" : "Silenciar"}>
                    <button
                      className={`flex h-6 w-6 items-center justify-center rounded ${
                        muted ? "text-red-400 hover:bg-ink-600" : "text-slate-400 hover:bg-ink-600"
                      }`}
                      onClick={() => toggleMute(t.index)}
                    >
                      <Icon name={muted ? "volumeOff" : "volume"} size={15} />
                    </button>
                  </Tooltip>
                  <Tooltip label={locked ? "Desbloquear (permitir editar)" : "Bloquear (no editar)"}>
                    <button
                      aria-label={locked ? `Desbloquear ${t.name}` : `Bloquear ${t.name}`}
                      aria-pressed={locked}
                      className={`flex h-6 w-6 items-center justify-center rounded ${
                        locked ? "text-amber-400 hover:bg-ink-600" : "text-slate-600 hover:bg-ink-600 hover:text-slate-300"
                      }`}
                      onClick={() => toggleLock(t.index)}
                    >
                      <Icon name={locked ? "lock" : "unlock"} size={14} />
                    </button>
                  </Tooltip>
                </div>
                <div className="mt-1 flex items-center gap-1.5 pl-0.5">
                  <Icon name="volume" size={12} className="shrink-0 text-slate-500" />
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.01}
                    value={trackVolumes[t.index] ?? 1}
                    onChange={(e) => changeTrackVolume(t.index, Number(e.target.value))}
                    title="Volumen de la pista"
                    aria-label={`Volumen de ${t.name}`}
                    className="h-1 flex-1 accent-accent"
                  />
                  <span className="w-8 shrink-0 text-right text-[10px] tabular-nums text-slate-500">
                    {Math.round((trackVolumes[t.index] ?? 1) * 100)}%
                  </span>
                </div>
                <select
                  className="mt-1 w-full rounded bg-ink-700 px-1.5 py-1 text-[11px] text-slate-300"
                  value={
                    trackInstruments[t.index]?.engine === "sfz"
                      ? `I:${(trackInstruments[t.index] as { id: string }).id}`
                      : `P:${trackPrograms[t.index] ?? 0}`
                  }
                  onChange={(e) => chooseInstrument(t.index, e.target.value)}
                  title="Instrumento"
                >
                  {sfzCatalog.length > 0 &&
                    Array.from(new Set(sfzCatalog.map((s) => s.family))).map((fam) => (
                      <optgroup key={`sfz-${fam}`} label={`◆ ${fam}`}>
                        {sfzCatalog.filter((s) => s.family === fam).map((s) => (
                          <option key={s.id} value={`I:${s.id}`}>
                            {s.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  {GM_FAMILY_ORDER.map((fam) => (
                    <optgroup key={fam} label={fam}>
                      {GM_INSTRUMENTS.filter((g) => g.family === fam).map((g) => (
                        <option key={g.program} value={`P:${g.program}`}>
                          {g.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
        </>
      ) : (
        // Cronograma: una fila por pista, un cuadrado por compás (coloreado si la
        // pista suena en ese compás). Número de compás cada 4. Scroll horizontal.
        <div className="overflow-x-auto pb-1">
          <div className="inline-block min-w-full">
            {/* cabecera de números de compás */}
            <div className="flex">
              <div className="w-24 shrink-0" />
              {barIdx.map((i) => (
                <div key={i} className="w-3.5 shrink-0 pr-px text-center text-[7px] leading-none text-slate-500">
                  {(i + 1) % 4 === 0 ? i + 1 : ""}
                </div>
              ))}
            </div>
            {tracks.map((t) => {
              const track = score?.tracks[t.index];
              return (
                <div key={t.index} className="mb-px flex items-center">
                  <div className="flex w-24 shrink-0 items-center gap-1 pr-1">
                    <input
                      type="color"
                      value={colorOf(t.index)}
                      onChange={(e) => setTrackColor(t.index, e.target.value)}
                      title="Color de la pista"
                      className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded-sm border-0 bg-transparent p-0"
                    />
                    <span
                      className={`min-w-0 flex-1 cursor-pointer truncate text-[10px] select-none ${
                        selectedTracks.has(t.index) ? "text-slate-100" : "text-slate-500"
                      }`}
                      onClick={(e) => (e.altKey ? toggleTrack(t.index) : showOnlyTrack(t.index))}
                      onDoubleClick={() => setTrackModal(t.index)}
                      title="Clic: ver solo esta · Alt+clic: añadir/quitar · Doble clic: configurar"
                    >
                      {t.name}
                    </span>
                  </div>
                  {barIdx.map((i) => {
                    const has = track ? barHasContent(track, i) : false;
                    return (
                      <button
                        key={i}
                        title={`Compás ${i + 1}`}
                        onClick={() => seekToBar(i)}
                        className="h-3.5 w-3.5 shrink-0 pr-px"
                      >
                        <span
                          className="block h-full w-full rounded-[2px]"
                          style={{ background: has ? colorOf(t.index) : "#3f3f46" }}
                        />
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  const scalesBlockContent = scalesMode ? (
    <ScalesPanel
      notation={chordNotation}
      assignments={scaleAssignments}
      selection={selectedBarRange()}
      scopeMode={scopeMode}
      onScopeModeChange={setScopeMode}
      picker={scalePicker}
      onPickerChange={setScalePicker}
      onAssign={assignScaleToScope}
      onRemove={removeScaleZone}
      onOpenCircle={() => setCircleOpen(true)}
      onTranspose={startScaleTranspose}
      onEditRow={(a) => {
        setScalePicker({ tonic: a.tonic, mode: a.mode });
        setScopeMode("selection");
      }}
    />
  ) : null;
  const blockContent: Record<BlockId, ReactNode> = {
    tools: toolsBlockContent,
    tracks: tracksBlockContent,
    scales: scalesBlockContent,
  };
  // Bloques (con contenido) asignados a una región, en orden estable.
  // En las barras laterales, «Edición» ocupa lo que sobra y tiene su propio scroll; los
  // demás bloques (Pistas…) quedan debajo, siempre visibles, con scroll propio si crecen.
  function regionChildren(region: Region) {
    const blocks = BLOCK_ORDER.filter((b) => layout.placement[b] === region && blockContent[b]);
    const hasTools = blocks.includes("tools");
    return blocks.map((b) => (
      <div
        key={b}
        data-block={b}
        className={
          region === "bottom"
            ? "min-w-0 flex-1 overflow-auto"
            : b === "tools"
              ? "min-h-0 w-full flex-1 overflow-y-auto"
              : hasTools
                ? "max-h-[50%] min-h-0 w-full shrink-0 overflow-y-auto"
                : "min-h-0 w-full shrink overflow-y-auto"
        }
      >
        {blockContent[b]}
      </div>
    ));
  }
  const leftChildren = regionChildren("left");
  const rightChildren = regionChildren("right");
  const bottomChildren = regionChildren("bottom");

  return (
    <div className="flex h-full flex-col">
      {/* Barra de herramientas superior */}
      <div className="flex flex-wrap items-center gap-1 border-b border-ink-600 bg-ink-800 px-3 py-2">
        <Tooltip label={playing ? "Pausa (Espacio)" : "Reproducir (Espacio)"}>
          <button
            className="flex h-8 w-8 items-center justify-center rounded-md bg-accent text-ink-900 transition-colors hover:brightness-110 disabled:opacity-40"
            disabled={!ready}
            onClick={playPause}
          >
            <Icon name={playing ? "pause" : "play"} size={18} />
          </button>
        </Tooltip>
        <Tooltip label="Detener">
          <button className={iconBtn} disabled={!ready} onClick={() => apiRef.current?.stop()}>
            <Icon name="stop" size={16} />
          </button>
        </Tooltip>

        <div className="mx-1 h-5 w-px bg-ink-600" />
        <SpeedSlider value={speed} onChange={changeSpeed} disabled={!ready} />

        <div className="mx-1 h-5 w-px bg-ink-600" />
        <MetronomeSettings
          enabled={metroOn}
          onToggle={toggleMetronome}
          config={metroCfg}
          onChange={setMetroCfg}
          getMeters={scoreMeters}
          disabled={!ready}
        />
        <Tooltip label="Repetir selección (L)">
          <button
            className={`${iconBtn} ${looping ? "bg-accent text-ink-900 hover:bg-accent" : ""}`}
            onClick={toggleLoop}
            disabled={!ready}
          >
            <Icon name="loop" size={16} />
          </button>
        </Tooltip>

        <div className="mx-1 h-5 w-px bg-ink-600" />
        <div className="flex items-center gap-1.5">
          <Tooltip label={masterVol === 0 ? "Activar sonido" : "Silenciar"}>
            <button
              className={iconBtn}
              onClick={() => changeMasterVolume(masterVol === 0 ? 1 : 0)}
              disabled={!ready}
              aria-label="Volumen general"
            >
              <Icon name={masterVol === 0 ? "volumeOff" : "volume"} size={16} />
            </button>
          </Tooltip>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.01}
            value={masterVol}
            onChange={(e) => changeMasterVolume(Number(e.target.value))}
            disabled={!ready}
            title="Volumen general"
            aria-label="Volumen general"
            className="h-1 w-20 accent-accent disabled:opacity-40"
          />
          <span className="w-9 text-right text-xs tabular-nums text-slate-400">{Math.round(masterVol * 100)}%</span>
        </div>

        <div className="mx-1 h-5 w-px bg-ink-600" />
        {/* Pitch global de reproducción (no toca la partitura) */}
        <div
          className="flex items-center gap-0.5"
          title="Pitch de reproducción: traspone el SONIDO N semitonos sin tocar la partitura"
        >
          <button className={iconBtn} onClick={() => changePlaybackPitch(-1)} disabled={!hasScore} aria-label="Bajar pitch de reproducción">
            <Icon name="minus" size={14} />
          </button>
          <span className={`min-w-[4.2rem] text-center text-xs tabular-nums ${playbackPitch !== 0 ? "text-accent" : "text-slate-400"}`}>
            Pitch {playbackPitch > 0 ? `+${playbackPitch}` : playbackPitch}
          </span>
          <button className={iconBtn} onClick={() => changePlaybackPitch(1)} disabled={!hasScore} aria-label="Subir pitch de reproducción">
            <Icon name="plus" size={14} />
          </button>
        </div>
        <Tooltip label="Transponer pistas (modifica la partitura)">
          <button className={iconBtn} onClick={openTranspose} disabled={!hasScore} aria-label="Transponer pistas">
            <Icon name="music" size={16} />
          </button>
        </Tooltip>

        <div className="mx-1 h-5 w-px bg-ink-600" />
        <Tooltip label="Deshacer (Ctrl+Z)">
          <button className={iconBtn} onClick={undo} disabled={undoCount === 0}>
            <Icon name="undo" size={16} />
          </button>
        </Tooltip>
        <Tooltip label="Rehacer (Ctrl+Shift+Z)">
          <button className={iconBtn} onClick={redo} disabled={redoCount === 0}>
            <Icon name="redo" size={16} />
          </button>
        </Tooltip>

        <div className="mx-1 h-5 w-px bg-ink-600" />
        <Tooltip label="Escalas" desc="Asigna tonalidades a la pieza o a zonas, colorea las zonas y permite transponer.">
          <button
            className={`${iconBtn} ${scalesMode ? "bg-accent text-ink-900 hover:bg-accent" : ""}`}
            onClick={() => {
              const next = !scalesMode;
              setScalesMode(next);
              if (next) {
                // Asegura que el panel sea visible: región lateral válida + des-colapsada.
                let region = layout.placement.scales;
                if (region !== "left" && region !== "right" && region !== "bottom") {
                  region = "right";
                  setLayout({ ...layout, placement: { ...layout.placement, scales: "right" } });
                }
                revealRegion(region);
              }
            }}
            disabled={!hasScore}
            aria-label="Escalas"
          >
            <Icon name="scale" size={17} />
          </button>
        </Tooltip>
        <Tooltip label="Buscar acción (Ctrl+K)" desc="Cualquier acción del editor por su nombre">
          <button
            className={iconBtn}
            aria-label="Buscar acción"
            disabled={!hasScore}
            onClick={() => setPaletteOpen(true)}
          >
            <Icon name="search" size={17} />
          </button>
        </Tooltip>
        <InstrumentsPanel
          open={instrumentsUi.open}
          onToggle={toggleInstruments}
          configs={visualizers ?? []}
          onChange={setVisualizers}
          tracks={instrumentTracks}
          notation={chordNotation}
          availableAnnotations={(c) =>
            apiRef.current?.score ? availableAnnotations(apiRef.current.score, c, scaleAssignments) : ["names"]
          }
          focusId={instrumentFocus}
          onFocusHandled={() => setInstrumentFocus(null)}
          disabled={!hasScore}
        />
        <ViewSettings view={view} onChange={setView} layout={layout} onLayoutChange={setLayout} disabled={!hasScore} />
        <div className="flex items-center rounded-md bg-ink-700/60">
          <Tooltip label="Alejar">
            <button className={iconBtn} onClick={() => changeZoom(-0.1)} disabled={!hasScore}>
              <Icon name="minus" size={16} />
            </button>
          </Tooltip>
          <span className="w-9 text-center text-xs tabular-nums text-slate-400">{Math.round(zoom * 100)}%</span>
          <Tooltip label="Acercar">
            <button className={iconBtn} onClick={() => changeZoom(0.1)} disabled={!hasScore}>
              <Icon name="plus" size={16} />
            </button>
          </Tooltip>
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          {onSave && (
            <>
              <Tooltip label="Guardar ahora (Ctrl+S)">
                <button className={iconBtn} onClick={handleSave} disabled={!hasScore || saving} aria-label="Guardar">
                  <Icon name="save" size={17} />
                </button>
              </Tooltip>
              {hasScore && (
                <Menu
                  width={230}
                  trigger={
                    <button
                      type="button"
                      data-testid="save-status"
                      data-status={saveStatus.key}
                      title={saveStatus.hint}
                      className="flex h-8 items-center gap-1.5 rounded-md px-1.5 text-xs text-slate-400 hover:bg-ink-700"
                    >
                      <span className={`h-2 w-2 shrink-0 rounded-full ${saveStatus.dot}`} />
                      <span className="whitespace-nowrap" role="status" aria-live="polite">
                        {saveStatus.label}
                      </span>
                    </button>
                  }
                >
                  {(close) => (
                    <>
                      <p className="px-2.5 pb-1.5 pt-1 text-xs leading-snug text-slate-400">{saveStatus.hint}</p>
                      <MenuItem
                        onClick={() => {
                          handleSave();
                          close();
                        }}
                      >
                        <Icon name="save" size={14} />
                        Guardar ahora
                        <span className="ml-auto text-[11px] text-slate-500">Ctrl+S</span>
                      </MenuItem>
                      {autosave && (
                        <button
                          type="button"
                          role="menuitemcheckbox"
                          aria-checked={autosaveOn}
                          onClick={toggleAutosave}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-slate-200 hover:bg-ink-700"
                        >
                          <span className={`flex h-4 w-4 items-center justify-center ${autosaveOn ? "text-accent" : "text-transparent"}`}>
                            <Icon name="check" size={14} />
                          </span>
                          Guardado automático
                        </button>
                      )}
                    </>
                  )}
                </Menu>
              )}
            </>
          )}
          <Menu
            width={150}
            trigger={
              <Tooltip label="Exportar">
                <button className={iconBtn} disabled={!hasScore} aria-label="Exportar">
                  <Icon name="export" size={17} />
                </button>
              </Tooltip>
            }
          >
            {(close) => (
              <>
                <MenuItem onClick={() => { setPdfModalOpen(true); close(); }}>PDF (avanzado)…</MenuItem>
                <MenuItem onClick={() => { setLyricsPdfOpen(true); close(); }}>Letra (PDF)…</MenuItem>
                <MenuItem onClick={() => { exportGp(); close(); }}>Guitar Pro (.gp)</MenuItem>
                <MenuItem onClick={() => { exportMscz(); close(); }}>MuseScore (.mscz)</MenuItem>
                <MenuItem onClick={() => { exportJson(); close(); }}>Musix (proyecto completo)</MenuItem>
                <MenuItem onClick={() => { setMidiModalOpen(true); close(); }}>MIDI (avanzado)…</MenuItem>
                {canRenderAudio && (
                  <MenuItem onClick={() => { setMp3ModalOpen(true); close(); }}>MP3 (audio)…</MenuItem>
                )}
              </>
            )}
          </Menu>

          <div className="mx-1 h-5 w-px bg-ink-600" />
          <Tooltip label="Configuración del proyecto" side="left">
            <button className={iconBtn} onClick={openSettings} aria-label="Configuración del proyecto">
              <Icon name="settings" size={17} />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Título / estado */}
      <div className="flex items-center gap-3 border-b border-ink-600 bg-ink-800/60 px-4 py-1.5 text-xs">
        <span className="truncate font-medium text-slate-300">{scoreTitle}</span>
        {!ready && (source || scoreData) && <span className="ml-auto text-slate-500">Cargando sonido…</span>}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Región izquierda */}
        {leftChildren.length > 0 && (
          <RegionPanel
            side="left"
            size={leftWidth}
            onResize={setLeftWidth}
            collapsed={leftCollapsed}
            onCollapsedChange={setLeftCollapsed}
          >
            {leftChildren}
          </RegionPanel>
        )}

        {/* Columna central: lienzo + región inferior */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            ref={viewportRef}
            style={{ background: "rgb(var(--score-bg))" }}
            className={`min-h-0 flex-1 overflow-auto cursor-pointer`}
          >
            {!source && !hasScore && (
              <div
                className="flex h-full flex-col items-center justify-center p-8"
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target) setDragActive(false);
                }}
                onDrop={onFileDrop}
              >
                <input
                  ref={emptyInputRef}
                  type="file"
                  accept=".gp3,.gp4,.gp5,.gpx,.gp,.xml,.musicxml,.cap,.mscz,.mscx,.json,.mu6,.musix"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) importTracksFromFile(f);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => emptyInputRef.current?.click()}
                  disabled={importing}
                  className={`flex w-full max-w-md flex-col items-center gap-3 rounded-xl border-2 border-dashed px-8 py-12 text-center transition-colors ${
                    dragActive
                      ? "border-accent bg-accent/10 text-accent-soft"
                      : "border-ink-500 text-slate-400 hover:border-accent/60 hover:text-slate-200"
                  } disabled:opacity-50`}
                >
                  <Icon name="upload" size={32} className="opacity-80" />
                  <span className="text-sm font-medium">
                    {importing ? "Cargando…" : "Arrastra un fichero aquí o haz clic para subirlo"}
                  </span>
                  <span className="text-xs text-slate-500">Guitar Pro (.gp, .gp5, .gpx…), MuseScore (.mscz), MusicXML o Capella</span>
                </button>
                {importMsg && (
                  <p className={`mt-3 text-xs ${importMsg.ok ? "text-emerald-400" : "text-red-400"}`}>{importMsg.text}</p>
                )}
              </div>
            )}
            {/* Vista de letra: lee el modelo (acordes + letra), no el SVG de AlphaTab.
                El lienzo de AlphaTab se mantiene montado (oculto) para no perder el audio. */}
            {view.mode === "lyrics" && hasScore && (
              <div className="min-h-full bg-[#fbfaf7]">
                <LyricsView
                  track={pickLyricsTrack()}
                  notation={chordNotation}
                  config={view.lyrics}
                  onConfigChange={(lyrics) => setView({ ...view, lyrics })}
                  playedBeat={playedBeat}
                  version={lyricsVersion}
                  onPickBeat={pickBeatFromLyrics}
                />
              </div>
            )}
            <div
              ref={frameRef}
              className={`${frameClass(view)} ${view.mode === "lyrics" ? "hidden" : ""}`}
              style={wrapperStyle}
            >
              {view.frame === "custom" &&
                ([-1, 1] as const).map((side) => (
                  <div
                    key={side}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Ancho del marco"
                    title="Arrastra para cambiar el ancho"
                    onPointerDown={(e) => startFrameResize(e, side)}
                    className={`group absolute inset-y-0 z-10 flex w-3 cursor-col-resize touch-none ${side < 0 ? "left-0 justify-start" : "right-0 justify-end"}`}
                  >
                    <div className="h-full w-1 rounded bg-black/5 transition-colors group-hover:bg-accent/70" />
                  </div>
                ))}
              {frameDragW != null && (
                <div className="pointer-events-none sticky top-2 z-20 mx-auto -mb-6 w-fit rounded bg-ink-900/80 px-2 py-0.5 font-mono text-xs text-slate-100">
                  {frameDragW} px
                </div>
              )}
              <div className="musix-editing relative" onContextMenu={onScoreContextMenu}>
                <div ref={containerRef} />
                {scalesMode &&
                  scaleBoxes.map((b, i) => (
                    <div
                      key={`s${i}`}
                      className="pointer-events-none absolute rounded-sm"
                      style={{
                        left: b.x,
                        top: b.y,
                        width: b.w,
                        height: b.h,
                        backgroundColor: `${b.color}22`,
                        boxShadow: `inset 0 0 0 1.5px ${b.color}99`,
                      }}
                    >
                      {b.label && (
                        <span
                          className="absolute left-0 top-0 rounded-br-sm px-1 py-0.5 text-[10px] font-semibold leading-none text-ink-900"
                          style={{ backgroundColor: b.color }}
                        >
                          {b.label}
                        </span>
                      )}
                    </div>
                  ))}
                {fillBoxes.map((b, i) => (
                    <div
                      key={`f${i}`}
                      data-testid="bar-fill-issue"
                      data-kind={b.over ? "over" : "under"}
                      className={`pointer-events-none absolute rounded-sm border ${
                        b.over ? "border-red-500/60 bg-red-500/10" : "border-amber-400/60 bg-amber-400/10"
                      }`}
                      style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
                    >
                      {/* Distintivo con el detalle al pasar el ratón (la caja no captura clics). */}
                      <span
                        className={`pointer-events-auto absolute -top-2 right-0.5 flex h-4 min-w-[1rem] cursor-help items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none text-ink-900 shadow ${
                          b.over ? "bg-red-500" : "bg-amber-400"
                        }`}
                        title={b.text}
                        aria-label={b.text}
                      >
                        {b.over ? "+" : "−"}
                      </span>
                    </div>
                  ))}
                {multiBoxes.map((b, i) => (
                    <div
                      key={`m${i}`}
                      className="pointer-events-none absolute rounded-sm bg-accent/25 ring-1 ring-accent/60"
                      style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
                    />
                  ))}
                {overlay && (
                  <>
                    <div
                      className="pointer-events-none absolute rounded-sm border border-accent/70 bg-accent/10"
                      style={{ left: overlay.box.x, top: overlay.box.y, width: overlay.box.w, height: overlay.box.h }}
                    />
                    <div
                      className="pointer-events-none absolute bg-accent"
                      style={{ left: overlay.caretX, top: overlay.caretY - 1, width: overlay.caretW, height: 2 }}
                    />
                    {overlay.ghost && (
                      <div
                        className="pointer-events-none absolute rounded-full border-2 border-accent bg-accent/30"
                        style={{
                          left: overlay.ghost.x - overlay.ghost.r,
                          top: overlay.ghost.y - overlay.ghost.r,
                          width: overlay.ghost.r * 2,
                          height: overlay.ghost.r * 2,
                        }}
                      />
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
          {instrumentDock("bottom")}
          {bottomChildren.length > 0 && (
            <RegionPanel
              side="bottom"
              size={bottomHeight}
              onResize={setBottomHeight}
              collapsed={bottomCollapsed}
              onCollapsedChange={setBottomCollapsed}
            >
              {bottomChildren}
            </RegionPanel>
          )}
        </div>

        {instrumentDock("right")}
        {/* Región derecha */}
        {rightChildren.length > 0 && (
          <RegionPanel
            side="right"
            size={rightWidth}
            onResize={setRightWidth}
            collapsed={rightCollapsed}
            onCollapsedChange={setRightCollapsed}
          >
            {rightChildren}
          </RegionPanel>
        )}
      </div>


      <Modal open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Configuración del proyecto">
        <div className="space-y-5">
          <div className="space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">
                Nombre del proyecto
              </span>
              <input
                type="text"
                value={metaTitle}
                onChange={(e) => setMetaTitle(e.target.value)}
                className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">
                Descripción
              </span>
              <textarea
                value={metaDesc}
                onChange={(e) => setMetaDesc(e.target.value)}
                rows={3}
                placeholder="Notas, intérpretes, contexto…"
                className="w-full resize-y rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
              />
            </label>
            <div className="flex justify-end">
              <button
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 transition-colors hover:brightness-110 disabled:opacity-40"
                onClick={saveMeta}
                disabled={metaSaving || !onUpdateMeta}
              >
                {metaSaving ? "Guardando…" : "Guardar datos"}
              </button>
            </div>
          </div>

          <div className="border-t border-ink-700 pt-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">
                Notación de acordes
              </span>
              <select
                value={chordNotation}
                onChange={(e) => changeChordNotation(e.target.value as ChordNotation)}
                className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
              >
                {NOTATION_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-[11px] leading-snug text-slate-500">
                Cambia el nombre de todos los acordes de la partitura (los personalizados no se
                traducen).
              </span>
            </label>
          </div>

          <div className="border-t border-ink-700 pt-4">
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">
              {hasScore ? "Añadir pistas" : "Cargar partitura"}
            </div>
            <p className="mb-2 text-xs leading-snug text-slate-400">
              {hasScore
                ? "Sube un fichero (Guitar Pro, MusicXML…). Sus pistas se añaden a las del proyecto actual; no lo reemplazan."
                : "Este proyecto está vacío. Sube un fichero (Guitar Pro, MusicXML…) para empezar."}
            </p>
            <input
              ref={importInputRef}
              type="file"
              accept=".gp3,.gp4,.gp5,.gpx,.gp,.xml,.musicxml,.cap,.mscz,.mscx,.json,.mu6,.musix"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) importTracksFromFile(f);
                e.target.value = "";
              }}
            />
            <button
              className={`flex w-full items-center justify-center gap-2 rounded-md border-2 border-dashed px-3 py-3 text-sm transition-colors disabled:opacity-40 ${
                dragActive
                  ? "border-accent bg-accent/10 text-accent-soft"
                  : "border-ink-600 bg-ink-700 text-slate-200 hover:border-accent/60 hover:bg-ink-600"
              }`}
              onClick={() => importInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={onFileDrop}
              disabled={importing}
            >
              <Icon name="upload" size={16} />
              {importing
                ? hasScore
                  ? "Combinando pistas…"
                  : "Cargando…"
                : hasScore
                  ? "Subir o arrastrar fichero para añadir pistas"
                  : "Subir o arrastrar fichero"}
            </button>
            {importMsg && (
              <p className={`mt-2 text-xs ${importMsg.ok ? "text-emerald-400" : "text-red-400"}`}>
                {importMsg.text}
              </p>
            )}
          </div>
        </div>
      </Modal>

      {/* Modal: texto sobre la posición */}
      <Modal open={annotModal === "text"} onClose={() => setAnnotModal(null)} title="Texto sobre la posición" width={420}>
        <textarea
          autoFocus
          rows={3}
          value={textDraft}
          onChange={(e) => setTextDraft(e.target.value)}
          placeholder="Frase, indicación, letra…"
          className="w-full resize-y rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
        />
        <div className="mt-3 flex justify-between">
          <button
            className="rounded-md bg-ink-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-ink-600 disabled:opacity-40"
            disabled={!selection?.text}
            onClick={() => {
              setBeatText("");
              setAnnotModal(null);
            }}
          >
            Quitar
          </button>
          <button
            className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110"
            onClick={() => {
              setBeatText(textDraft);
              setAnnotModal(null);
            }}
          >
            Guardar
          </button>
        </div>
      </Modal>

      {/* Modal: letra del pulso (beat.lyrics) */}
      <Modal open={annotModal === "lyric"} onClose={() => setAnnotModal(null)} title="Letra de la posición" width={420}>
        <p className="mb-2 text-xs leading-snug text-slate-400">
          Escribe la sílaba o palabra que cae en este pulso. Se ve en el pentagrama y en la vista de
          letra, alineada con el acorde. Atajo: <b>T</b>.
        </p>
        <input
          autoFocus
          type="text"
          value={lyricDraft}
          onChange={(e) => setLyricDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              setBeatLyric(lyricDraft);
              setAnnotModal(null);
            }
          }}
          placeholder="ej. ca-, -mi-, -no…"
          className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
        />
        <div className="mt-3 flex justify-between">
          <button
            className="rounded-md bg-ink-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-ink-600 disabled:opacity-40"
            disabled={!selection?.lyric}
            onClick={() => {
              setBeatLyric("");
              setAnnotModal(null);
            }}
          >
            Quitar
          </button>
          <button
            className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110"
            onClick={() => {
              setBeatLyric(lyricDraft);
              setAnnotModal(null);
            }}
          >
            Guardar
          </button>
        </div>
      </Modal>

      {/* Modal: título de sección */}
      <Modal open={annotModal === "section"} onClose={() => setAnnotModal(null)} title="Título de sección" width={420}>
        <p className="mb-2 text-xs leading-snug text-slate-400">
          Marca el inicio de una parte (Estrofa, Estribillo, Puente…). Se muestra en grande y negrita
          sobre el compás.
        </p>
        <input
          autoFocus
          type="text"
          value={sectionDraft}
          onChange={(e) => setSectionDraft(e.target.value)}
          placeholder="Estribillo, Estrofa, Puente…"
          className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
        />
        <div className="mt-3 flex justify-between">
          <button
            className="rounded-md bg-ink-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-ink-600 disabled:opacity-40"
            disabled={!selection?.section}
            onClick={() => {
              setSection("");
              setAnnotModal(null);
            }}
          >
            Quitar
          </button>
          <button
            className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110"
            onClick={() => {
              setSection(sectionDraft);
              setAnnotModal(null);
            }}
          >
            Guardar
          </button>
        </div>
      </Modal>

      {/* Modal: acorde (notas + modificadores como botones) */}
      <Modal open={annotModal === "chord"} onClose={() => setAnnotModal(null)} title="Acorde" width={460}>
        <div className="mb-3 flex gap-1">
          <button
            className={`flex-1 rounded-md px-3 py-1.5 text-sm ${
              chordMode === "known" ? "bg-ink-600 text-slate-100" : "bg-ink-700 text-slate-400 hover:bg-ink-600"
            }`}
            onClick={() => setChordMode("known")}
          >
            Predefinido
          </button>
          <button
            className={`flex-1 rounded-md px-3 py-1.5 text-sm ${
              chordMode === "custom" ? "bg-ink-600 text-slate-100" : "bg-ink-700 text-slate-400 hover:bg-ink-600"
            }`}
            onClick={() => setChordMode("custom")}
          >
            Personalizado
          </button>
        </div>

        {chordMode === "known" ? (
          <>
            <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">Nota</div>
            <div className="mb-3 grid grid-cols-6 gap-1">
              {Array.from({ length: 12 }, (_, r) => (
                <button
                  key={r}
                  className={`rounded px-1 py-1.5 text-xs ${
                    chordDraft.root === r ? "bg-accent text-ink-900" : "bg-ink-700 text-slate-200 hover:bg-ink-600"
                  }`}
                  onClick={() => setChordDraft((d) => ({ ...d, root: r }))}
                >
                  {rootName(r, chordNotation)}
                </button>
              ))}
            </div>
            <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">Modificador</div>
            <div className="grid grid-cols-4 gap-1">
              {QUALITIES.map((q) => (
                <button
                  key={q.key}
                  className={`rounded px-1 py-1.5 text-xs ${
                    chordDraft.quality === q.key ? "bg-accent text-ink-900" : "bg-ink-700 text-slate-200 hover:bg-ink-600"
                  }`}
                  onClick={() => setChordDraft((d) => ({ ...d, quality: q.key }))}
                >
                  {q.label}
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between">
              <span className="text-sm text-slate-400">
                {chordDraft.root != null ? (
                  <>
                    Acorde: <b className="text-slate-100">{chordDisplay(knownChordId(chordDraft.root, chordDraft.quality), chordNotation)}</b>
                  </>
                ) : (
                  "Elige una nota"
                )}
              </span>
              <button
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110 disabled:opacity-40"
                disabled={chordDraft.root == null}
                onClick={() => {
                  if (chordDraft.root != null) applyChord(knownChordId(chordDraft.root, chordDraft.quality));
                  setAnnotModal(null);
                }}
              >
                Aplicar
              </button>
            </div>
          </>
        ) : (
          <>
            <input
              autoFocus
              type="text"
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              placeholder="Texto libre (p. ej. N.C., Cadd9/E…)"
              className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
            />
            <p className="mt-1 text-[11px] text-slate-500">Un acorde personalizado no se traduce entre notaciones.</p>
            <div className="mt-3 flex justify-end">
              <button
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110 disabled:opacity-40"
                disabled={!customDraft.trim()}
                onClick={() => {
                  if (customDraft.trim()) applyChord(customChordId(customDraft.trim()));
                  setAnnotModal(null);
                }}
              >
                Aplicar
              </button>
            </div>
          </>
        )}

        {selection?.chordId && (
          <button
            className="mt-3 w-full rounded-md bg-ink-700 px-3 py-1.5 text-xs text-slate-400 hover:bg-ink-600"
            onClick={() => {
              applyChord(null);
              setAnnotModal(null);
            }}
          >
            Quitar acorde actual ({chordDisplay(selection.chordId, chordNotation)})
          </button>
        )}
      </Modal>

      <MidiExportModal
        open={midiModalOpen}
        onClose={() => setMidiModalOpen(false)}
        score={apiRef.current?.score ?? null}
        settings={apiRef.current?.settings ?? null}
        title={title}
      />
      <Mp3ExportModal
        open={mp3ModalOpen}
        onClose={() => setMp3ModalOpen(false)}
        score={apiRef.current?.score ?? null}
        settings={apiRef.current?.settings ?? null}
        title={title}
        trackInstruments={trackInstruments}
        sfzCatalog={sfzCatalog}
      />
      <PdfExportModal
        open={pdfModalOpen}
        onClose={() => setPdfModalOpen(false)}
        score={apiRef.current?.score ?? null}
        tracks={tracks}
        title={title}
      />

      <LyricsPdfModal
        open={lyricsPdfOpen}
        onClose={() => setLyricsPdfOpen(false)}
        track={pickLyricsTrack()}
        notation={chordNotation}
        config={view.lyrics}
        title={scoreTitle || title}
      />

      {/* Modal: círculo de quintas */}
      <Modal open={circleOpen} onClose={() => setCircleOpen(false)} title="Círculo de quintas" width={420}>
        <p className="mb-3 text-xs leading-snug text-slate-400">
          Elige la escala objetivo. El anillo amarillo punteado marca la escala actual de la zona.
        </p>
        <CircleOfFifths
          notation={chordNotation}
          selected={scalePicker}
          current={scaleAt(scaleAssignments, effectiveScope().start)}
          onSelect={(s) => setScalePicker(s)}
        />
        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            className="rounded-md bg-ink-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-ink-600"
            onClick={() => {
              assignScaleToScope();
              setCircleOpen(false);
            }}
          >
            Asignar a la zona
          </button>
          <button
            className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110"
            onClick={() => {
              setCircleOpen(false);
              startScaleTranspose();
            }}
          >
            <Icon name="music" size={15} /> Transponer aquí
          </button>
        </div>
      </Modal>

      {ctxMenu && <ContextMenu {...ctxMenu} onClose={() => setCtxMenu(null)} />}
      {paletteOpen && (
        <CommandPalette
          entries={paletteEntries(editorActions, { svc, sel: editorSelection() })}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      <Modal open={!!extDialog} onClose={() => setExtDialog(null)} title={extDialog?.title ?? ""} width={extDialog?.width}>
        {extDialog?.render(() => setExtDialog(null))}
      </Modal>

      {/* Modal: confirmar transposición por escala */}
      <Modal open={!!scaleTranspose} onClose={() => setScaleTranspose(null)} title="Transponer" width={440}>
        {scaleTranspose && (
          <>
            <p className="text-sm leading-relaxed text-slate-300">
              Vas a cambiar de <b className="text-slate-100">{scaleTranspose.fromLabel}</b> a{" "}
              <b className="text-accent-soft">{scaleTranspose.toLabel}</b>.
            </p>
            <p className="mt-2 text-sm text-slate-300">
              {scaleTranspose.delta === 0 ? (
                <>No hace falta mover ninguna nota (misma tónica); solo se ajustará la armadura.</>
              ) : (
                <>
                  La partitura se moverá{" "}
                  <b className="text-slate-100">
                    {Math.abs(scaleTranspose.delta)} semitono{Math.abs(scaleTranspose.delta) !== 1 ? "s" : ""}{" "}
                    {scaleTranspose.delta > 0 ? "hacia arriba ↑" : "hacia abajo ↓"}
                  </b>
                  .
                </>
              )}
            </p>
            <p className="mt-2 text-xs text-slate-500">
              Ámbito:{" "}
              {scaleTranspose.wholePiece
                ? "toda la pieza"
                : `compases ${scaleTranspose.start + 1}–${scaleTranspose.end + 1}`}
              . Se reescriben las notas y la armadura, y la zona queda asignada a la nueva escala.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                className="rounded-md bg-ink-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-ink-600"
                onClick={() => setScaleTranspose(null)}
              >
                Cancelar
              </button>
              <button
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110"
                onClick={applyScaleTranspose}
              >
                Transponer
              </button>
            </div>
          </>
        )}
      </Modal>

      {/* Modal: transponer pistas (modifica la partitura y el sonido) */}
      <Modal open={transposeOpen} onClose={() => setTransposeOpen(false)} title="Transponer pistas" width={460}>
        <p className="mb-3 text-xs leading-snug text-slate-400">
          Transpone la <strong>partitura</strong> (notación y sonido) de las pistas elegidas. Es
          reversible y se guarda con el proyecto. Para cambiar solo el tono de reproducción sin tocar
          la partitura, usa el control <em>Pitch</em> de la barra superior.
        </p>

        <div className="mb-1 flex items-center justify-between">
          <span className="text-[11px] uppercase tracking-wide text-slate-500">Pistas</span>
          <div className="flex gap-2 text-[11px]">
            <button className="text-slate-400 hover:text-accent" onClick={() => setTransposeTargets(new Set(tracks.map((t) => t.index).filter((i) => !lockedTracks.includes(i))))}>Todas</button>
            <button className="text-slate-400 hover:text-accent" onClick={() => setTransposeTargets(new Set())}>Ninguna</button>
          </div>
        </div>
        <div className="mb-4 max-h-[30vh] space-y-1 overflow-y-auto pr-1">
          {tracks.map((t) => {
            const locked = lockedTracks.includes(t.index);
            const checked = !locked && transposeTargets.has(t.index);
            return (
              <label
                key={t.index}
                className={`flex items-center gap-2 rounded-md border border-ink-600 bg-ink-900/60 px-2.5 py-1.5 ${locked ? "opacity-50" : "cursor-pointer"}`}
                title={locked ? "Pista bloqueada" : undefined}
              >
                <input
                  type="checkbox"
                  className="accent-accent"
                  disabled={locked}
                  checked={checked}
                  onChange={(e) =>
                    setTransposeTargets((prev) => {
                      const next = new Set(prev);
                      e.target.checked ? next.add(t.index) : next.delete(t.index);
                      return next;
                    })
                  }
                />
                <span className="h-3 w-3 shrink-0 rounded-sm ring-1 ring-black/20" style={{ background: colorOf(t.index) }} />
                <span className="min-w-0 flex-1 truncate text-sm text-slate-200">{t.name}</span>
                {locked && <Icon name="lock" size={13} className="shrink-0 text-amber-400" />}
              </label>
            );
          })}
        </div>

        <div className="mb-4">
          <span className="mb-1 block text-[11px] uppercase tracking-wide text-slate-500">Semitonos</span>
          <div className="flex items-center gap-2">
            <button className="rounded-md bg-ink-700 px-2 py-1.5 text-sm text-slate-200 hover:bg-ink-600" onClick={() => setTransposeSemis((s) => Math.max(-24, s - 1))}>
              <Icon name="minus" size={14} />
            </button>
            <span className={`w-16 text-center text-lg font-semibold tabular-nums ${transposeSemis !== 0 ? "text-accent" : "text-slate-300"}`}>
              {transposeSemis > 0 ? `+${transposeSemis}` : transposeSemis}
            </span>
            <button className="rounded-md bg-ink-700 px-2 py-1.5 text-sm text-slate-200 hover:bg-ink-600" onClick={() => setTransposeSemis((s) => Math.min(24, s + 1))}>
              <Icon name="plus" size={14} />
            </button>
            <div className="ml-2 flex gap-1">
              <button className="rounded bg-ink-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-ink-600" onClick={() => setTransposeSemis((s) => Math.max(-24, s - 12))}>−8va</button>
              <button className="rounded bg-ink-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-ink-600" onClick={() => setTransposeSemis((s) => Math.min(24, s + 12))}>+8va</button>
              <button className="rounded bg-ink-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-ink-600" onClick={() => setTransposeSemis(0)}>0</button>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-xs text-slate-500">{transposeTargets.size} pista(s) · {transposeSemis > 0 ? `+${transposeSemis}` : transposeSemis} st</span>
          <button
            className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110 disabled:opacity-40"
            disabled={transposeTargets.size === 0 || transposeSemis === 0}
            onClick={() => {
              transposeTracks([...transposeTargets], transposeSemis);
              setTransposeOpen(false);
            }}
          >
            Transponer
          </button>
        </div>
      </Modal>

      {/* Modal: configuración de una pista (doble clic en el panel) */}
      <Modal
        open={trackModal !== null}
        onClose={() => setTrackModal(null)}
        title="Configuración de pista"
        width={460}
      >
        {trackModal !== null && (() => {
          const idx = trackModal;
          const name = tracks.find((t) => t.index === idx)?.name ?? "";
          const stringed = trackIsStringed(idx);
          // staffRev fuerza la relectura de las opciones tras cambiarlas.
          void staffRev;
          const DISPLAY: { flag: StaffFlag; label: string; hint?: string }[] = [
            { flag: "showStandardNotation", label: "Partitura (pentagrama)" },
            { flag: "showTablature", label: "Tablatura", hint: stringed ? undefined : "(solo instrumentos de cuerda)" },
            { flag: "showSlash", label: "Rítmica (slash)" },
            { flag: "showNumbered", label: "Numerada" },
          ];
          return (
            <div className="space-y-4">
              <label className="block">
                <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Nombre</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => renameTrack(idx, e.target.value)}
                  className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
                />
              </label>

              <div className="flex items-center gap-3">
                <label className="flex items-center gap-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Color</span>
                  <input
                    type="color"
                    value={colorOf(idx)}
                    onChange={(e) => setTrackColor(idx, e.target.value)}
                    className="h-7 w-10 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                </label>
              </div>

              <label className="block">
                <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Instrumento</span>
                <select
                  className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
                  value={
                    trackInstruments[idx]?.engine === "sfz"
                      ? `I:${(trackInstruments[idx] as { id: string }).id}`
                      : `P:${trackPrograms[idx] ?? 0}`
                  }
                  onChange={(e) => chooseInstrument(idx, e.target.value)}
                >
                  {sfzCatalog.length > 0 &&
                    Array.from(new Set(sfzCatalog.map((s) => s.family))).map((fam) => (
                      <optgroup key={`sfz-${fam}`} label={`◆ ${fam}`}>
                        {sfzCatalog.filter((s) => s.family === fam).map((s) => (
                          <option key={s.id} value={`I:${s.id}`}>{s.name}</option>
                        ))}
                      </optgroup>
                    ))}
                  {GM_FAMILY_ORDER.map((fam) => (
                    <optgroup key={fam} label={fam}>
                      {GM_INSTRUMENTS.filter((g) => g.family === fam).map((g) => (
                        <option key={g.program} value={`P:${g.program}`}>{g.name}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>

              <div>
                <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Qué mostrar</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {DISPLAY.map((d) => (
                    <label
                      key={d.flag}
                      className="flex items-center gap-2 rounded-md border border-ink-600 bg-ink-900/60 px-2.5 py-1.5 text-sm text-slate-200"
                    >
                      <input
                        type="checkbox"
                        className="accent-accent"
                        checked={staffFlag(idx, d.flag)}
                        onChange={(e) => setStaffFlag(idx, d.flag, e.target.checked)}
                      />
                      <span className="min-w-0 flex-1">
                        {d.label}
                        {d.hint && <span className="block text-[10px] text-slate-500">{d.hint}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              {stringed && (
                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Cejilla (capo)</span>
                    <input
                      type="number"
                      min={0}
                      max={24}
                      value={staffNumber(idx, "capo")}
                      onChange={(e) => setStaffNumber(idx, "capo", Number(e.target.value))}
                      className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Transp. visual (semitonos)</span>
                    <input
                      type="number"
                      min={-24}
                      max={24}
                      value={staffNumber(idx, "displayTranspositionPitch")}
                      onChange={(e) => setStaffNumber(idx, "displayTranspositionPitch", Number(e.target.value))}
                      className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
                    />
                  </label>
                </div>
              )}

              <label className="block">
                <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Descripción</span>
                <textarea
                  rows={2}
                  value={trackDescriptions[idx] ?? ""}
                  onChange={(e) => setTrackDescriptions((m) => ({ ...m, [idx]: e.target.value }))}
                  placeholder="Notas sobre esta pista…"
                  className="w-full resize-y rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent"
                />
              </label>

              <div className="flex justify-end">
                <button
                  className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110"
                  onClick={() => setTrackModal(null)}
                >
                  Hecho
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Aviso breve (borrado, copiar/pegar…): no bloquea ni roba el foco. */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          data-testid="editor-toast"
          className="pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-md bg-ink-700 px-3 py-2 text-sm text-slate-100 shadow-lg ring-1 ring-ink-500"
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
