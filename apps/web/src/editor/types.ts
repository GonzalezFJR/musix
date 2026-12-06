// Contratos del editor ampliable (ver docs/PLAN-EDITOR.md, sección 5).
//
// Cada área (pista, compás, nota, canción…) es una EXTENSIÓN: declara acciones y
// secciones del panel. Las acciones salen solas en el clic derecho, en la paleta de
// comandos (Ctrl+K) y, si la extensión quiere, en el panel; el candado de pista se
// aplica aquí, no en cada acción. Las extensiones no tocan ScoreViewer.tsx: hablan con
// el visor a través de `EditorServices`.
import type * as alphaTab from "@coderline/alphatab";
import type { ComponentType, ReactNode } from "react";

import type { IconName } from "../components/ui/Icon";
import type { ChordNotation } from "../lib/chords";

export type Score = alphaTab.model.Score;
export type Track = alphaTab.model.Track;
export type Bar = alphaTab.model.Bar;
export type MasterBar = alphaTab.model.MasterBar;
export type Beat = alphaTab.model.Beat;
export type Note = alphaTab.model.Note;

/** Pestañas del panel izquierdo. */
export type EditorTab = "song" | "track" | "bar" | "note";
export const EDITOR_TABS: { id: EditorTab; label: string }[] = [
  { id: "song", label: "Canción" },
  { id: "track", label: "Pista" },
  { id: "bar", label: "Compás" },
  { id: "note", label: "Nota" },
];

/** Qué hay bajo el puntero (o qué recibe el menú contextual). */
export type MenuTarget =
  | "title" // título / autores de la partitura
  | "trackName" // nombre de la pista sobre el primer sistema, o fila del panel de pistas
  | "bar" // número de compás o zona por encima del pentagrama
  | "note" // una nota
  | "beat" // silencio o posición sin nota
  | "selection" // dentro de una selección múltiple
  | "page"; // fondo, fuera de la partitura

export interface HitTarget {
  kind: MenuTarget;
  beat?: Beat | null;
  note?: Note | null;
  /** Índice del masterBar (0-based). */
  barIndex?: number;
  trackIndex?: number;
  /** Punto en coordenadas de ventana (para colocar el menú). */
  clientX: number;
  clientY: number;
}

/** Selección vigente del editor. */
export interface EditorSelection {
  /** Beat del cursor (null si no hay nada seleccionado). */
  beat: Beat | null;
  /** Nota bajo el cursor (en la cuerda/altura del cursor), si la hay. */
  note: Note | null;
  /** Cuerda del cursor (1 = la más grave en el modelo de AlphaTab). */
  string: number;
  /** Selección múltiple (vacía si solo hay cursor). Misma voz y pentagrama. */
  beats: Beat[];
  /** Compás (masterBar) del cursor, 0-based. */
  barIndex: number | null;
  /** Rango de compases señalado (selección múltiple o compás del cursor). */
  barRange: { start: number; end: number } | null;
  /** Pista del cursor. */
  track: Track | null;
  /** La pista del cursor tiene candado. */
  locked: boolean;
}

/**
 * Lo que toca una acción, para aplicar el candado:
 * - `notes`: notas, figuras, alteraciones, efectos, clave/armadura del pentagrama… → bloqueada con candado.
 * - `annotation`: acordes, textos, letra, secciones, digitación visible… → permitida con candado.
 * - `structure`: compases de toda la partitura (insertar, repeticiones, métrica, tempo) → permitida.
 * - `track`: propiedades de la pista (nombre, color, afinación…) → afinación/cejilla cambian notas: usan `notes`.
 * - `none`: vista, reproducción, selección, portapapeles (copiar).
 */
export type ActionEffect = "notes" | "annotation" | "structure" | "track" | "none";

/** Operaciones que ya existen en el visor, para reutilizarlas desde las extensiones. */
export interface CoreOps {
  insertBar(where: "before" | "after"): void;
  appendBar(): void;
  deleteBar(): void;
  setDuration(value: alphaTab.model.Duration): void;
  toggleDot(): void;
  toggleTriplet(): void;
  toggleTie(): void;
  setDynamics(value: number): void;
  transposeSelection(delta: 1 | -1): void;
  deleteAtCursor(): void;
  placeNote(): void;
  copy(): void;
  cut(): void;
  paste(): void;
  openChord(): void;
  openText(): void;
  openLyric(): void;
  openSection(): void;
  /** Diálogo de configuración de la pista (nombre, color, descripción). */
  openTrackSettings(trackIndex: number): void;
  /** Diálogo de configuración del proyecto (título, descripción…). */
  openProjectSettings(): void;
  showOnlyTrack(trackIndex: number): void;
  toggleTrackVisible(trackIndex: number): void;
  toggleMute(trackIndex: number): void;
  toggleSolo(trackIndex: number): void;
  toggleLock(trackIndex: number): void;
  toggleLoop(): void;
  // Compás (masterBar del cursor).
  setClef(value: alphaTab.model.Clef): void;
  setKeySignature(value: number): void;
  setTimeSignature(num: number, den: number): void;
  setTempo(bpm: number): void;
  toggleRepeatStart(): void;
  toggleRepeatEnd(): void;
  /** Vuelta n (0 = primera). */
  toggleEnding(bit: number): void;
  /**
   * Aplica `fn` a los beats objetivo (la selección múltiple o el beat del cursor) con un
   * solo punto de deshacer y un repintado; respeta el candado. `full`: repintado completo.
   */
  applyToBeats(fn: (b: Beat) => void, opts?: { full?: boolean }): void;
  /**
   * Igual con notas: las de la selección múltiple, o la nota del cursor (`scope: "note"`)
   * o todas las del beat del cursor (`scope: "beat"`, por defecto).
   */
  applyToNotes(fn: (n: Note) => void, opts?: { scope?: "beat" | "note"; full?: boolean }): void;
  playPause(): void;
  /** Velocidad de reproducción (0.25–4), con su control en la barra. */
  setSpeed(value: number): void;
}

export interface TrackUiState {
  visible: boolean;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  color: string;
}

export interface EditorServices {
  api(): alphaTab.AlphaTabApi | null;
  score(): Score | null;
  selection(): EditorSelection;
  isLocked(trackIndex: number): boolean;
  trackUi(trackIndex: number): TrackUiState;
  notation(): ChordNotation;
  /** Punto de deshacer: llamar ANTES de modificar el modelo. */
  snapshot(): void;
  /**
   * Tras modificar el modelo: recalcula y repinta (desde el compás de `beat`, o todo con
   * `full`, obligatorio si cambian compases o pistas) y marca «sin guardar».
   */
  commit(opts?: { beat?: Beat | null; full?: boolean }): void;
  /**
   * Cambió la LISTA de pistas (añadir, borrar, mover): reindexa todas las preferencias por
   * pista (colores, instrumentos, candados, visualizadores…) con `map(viejo) → nuevo | null`
   * y recarga la partitura. Llamar después de modificar `score.tracks` (sin `commit`).
   * `copies` (índice nuevo → índice viejo): pistas nuevas que heredan sonido y descripción
   * de otra (duplicar).
   */
  tracksChanged(map: (oldIndex: number) => number | null, copies?: Record<number, number>): void;
  select(beat: Beat, string?: number): void;
  selectRange(from: Beat, to: Beat): void;
  clearSelection(): void;
  /** Lleva la reproducción a este beat (sin arrancar). */
  seekTo(beat: Beat): void;
  toast(text: string): void;
  /** Abre un diálogo modal propio. */
  openDialog(opts: { title: string; width?: number; render: (close: () => void) => ReactNode }): void;
  /** Abre el panel izquierdo en esta pestaña. */
  showTab(tab: EditorTab): void;
  /** Velocidad de reproducción actual. */
  speed(): number;
  /** Avisa tras cada edición repintada (con el beat cambiado, si se sabe). Devuelve la baja. */
  onEdit(cb: (beat: Beat | null) => void): () => void;
  /** Ejecuta una acción registrada (respeta disponibilidad y candado). */
  run(id: string): void;
  ops: CoreOps;
}

export interface ActionContext {
  svc: EditorServices;
  sel: EditorSelection;
  /** Lo que se pinchó con el botón derecho (si viene del menú contextual). */
  target?: HitTarget;
}

export interface MenuPlacement {
  target: MenuTarget;
  /** Bloque del menú (separado por líneas). Ver SECTION_ORDER en registry.ts. */
  section?: string;
  /** Submenú (p. ej. "Figura"). */
  submenu?: string;
  order?: number;
}

export interface EditorAction {
  /** Único, con prefijo de área: "bar.insertAfter", "note.ghost"… */
  id: string;
  label: string | ((c: ActionContext) => string);
  /** Sinónimos para la paleta de comandos. */
  keywords?: string;
  /** Atajo que se muestra (el atajo en sí lo atiende quien corresponda). */
  shortcut?: string;
  icon?: IconName;
  effect: ActionEffect;
  menus?: MenuPlacement[];
  /** Aparece en la paleta de comandos (por defecto sí). */
  palette?: boolean;
  /**
   * Disponibilidad: `true`/undefined = sí; `false` = no aplica aquí (se oculta en los
   * menús); texto = no disponible ahora y por qué (se muestra desactivado con el motivo).
   */
  when?(c: ActionContext): boolean | string;
  /** Marca de verificación en el menú (opciones on/off). */
  checked?(c: ActionContext): boolean;
  run(c: ActionContext): void;
}

export interface PanelSectionProps {
  svc: EditorServices;
  sel: EditorSelection;
  /** Cambia con cada edición o cambio de selección (para recalcular). */
  rev: number;
}

export interface PanelSection {
  id: string;
  tab: EditorTab;
  title: string;
  /** Orden dentro de la pestaña (las secciones propias del visor van en 0–99). */
  order?: number;
  /** Si devuelve false, la sección no se muestra (p. ej. afinación en un piano). */
  when?: (sel: EditorSelection, svc: EditorServices) => boolean;
  Component: ComponentType<PanelSectionProps>;
}

export interface EditorExtension {
  id: string;
  actions?: (svc: EditorServices) => EditorAction[];
  sections?: PanelSection[];
}
