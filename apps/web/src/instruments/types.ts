// Contratos de los instrumentos animados (ver docs/PLAN-INSTRUMENTOS.md, sección 3).
// Los usan todos los paquetes (piano, mástil, lógica de cuerdas, vientos): no se
// cambian sin avisar a todos.
import type { ComponentType } from "react";

import type { ChordNotation } from "../lib/chords";

export type InstrumentKind =
  | "piano"
  | "guitar"
  | "bass"
  | "banjo"
  | "mandolin"
  | "ukulele"
  | "recorder"
  | "whistle";

export const INSTRUMENT_KINDS: InstrumentKind[] = [
  "piano",
  "guitar",
  "bass",
  "banjo",
  "mandolin",
  "ukulele",
  "recorder",
  "whistle",
];

/** Dónde va en el dock: abajo (grande o pequeño) o a la derecha en vertical. */
export type DockPlacement = "bottom-large" | "bottom-small" | "right";

export type Hand = "right" | "left";

/** Una nota que suena ahora (o bajo el cursor en pausa). */
export interface ActiveNote {
  /** Altura que SUENA (MIDI, note.realValue), sin el «Pitch» global de reproducción. */
  midi: number;
  /**
   * Cuerda, 1 = la más aguda (= tuning[0]), como en la tablatura. OJO: en el modelo de
   * AlphaTab note.string va al revés (1 = la más grave); frames.ts ya lo convierte.
   */
  string?: number;
  /** Traste escrito en la tablatura (sin sumar la cejilla). Solo en pistas de cuerda. */
  fret?: number;
  /** Digitación de la partitura: 0 pulgar … 4 meñique (mano izquierda en cuerdas). */
  finger?: number;
  /** Piano: mano a la que va la nota. */
  hand?: Hand;
  /** Fuente de la que viene (índice en VisualizerConfig.sources). */
  source: number;
  /** Color resuelto (de la pista o de la mano). CSS. */
  color: string;
  /**
   * Identificador del ataque (id del beat). Cambia en cada nota nueva aunque se repita
   * la altura: sirve de `key` para reanimar la pulsación.
   */
  attack: number;
  /** Continúa una ligadura: sigue sonando pero no es un ataque nuevo. */
  tied: boolean;
  /** Nota apagada (x). */
  dead: boolean;
  ghost: boolean;
}

/** De dónde salen las notas de un instrumento. */
export interface NoteSource {
  track: number;
  /** Si se omite, todos los pentagramas de la pista. */
  staff?: number;
  /** Si se omite, todas las voces. */
  voice?: number;
  /** Piano: a qué mano va esta fuente. */
  hand?: Hand;
  /** Piano con una sola fuente: las notas por debajo de este MIDI van a la mano izquierda. */
  splitBelow?: number;
}

/** Afinación y cejilla de la pista de origen (si es de cuerda). */
export interface TrackStringInfo {
  /** MIDI de cada cuerda al aire; [0] = cuerda 1 (la más aguda), como staff.tuning de AlphaTab. */
  tuning: number[];
  capo: number;
}

/** Datos de una pista que ven la asignación automática y los ajustes. */
export interface TrackSummary {
  index: number;
  name: string;
  /** Programa General MIDI (0-127). */
  program: number;
  staffCount: number;
  isPercussion: boolean;
  /** Solo si el primer pentagrama es de cuerda (tiene tablatura). */
  strings: TrackStringInfo | null;
  /** Rango de alturas que suenan en la pista (MIDI), o null si está vacía. */
  range: { min: number; max: number } | null;
  color: string;
}

export interface ChordInfo {
  /** Nombre ya en la notación elegida (C / Do). */
  name: string;
  /** Clases de altura (0-11) del acorde; vacío si el acorde es texto libre. */
  pitchClasses: number[];
  /** Fundamental (0-11) si se conoce. */
  root: number | null;
  /** Diagrama de Guitar Pro, si la partitura lo trae. strings[0] = cuerda 1 (aguda); -1 = no se toca. */
  diagram?: { strings: number[]; firstFret: number; barreFrets: number[] };
}

export interface ScaleInfo {
  tonic: number;
  pitchClasses: number[];
  name: string;
}

/** Lo que suena en un instante para un instrumento concreto. */
export interface InstrumentFrame {
  notes: ActiveNote[];
  chord: ChordInfo | null;
  scale: ScaleInfo | null;
  playing: boolean;
  /** Afinación y cejilla de la pista (primera fuente) si es de cuerda. */
  trackStrings: TrackStringInfo | null;
  /** Todas las alturas de las fuentes en la pieza (para ajustar rango/octava). */
  sourceRange: { min: number; max: number } | null;
  /**
   * Toda la música de las fuentes en orden de partitura (un elemento por beat con
   * notas). El MISMO objeto mientras no se edite la partitura: sirve de clave de
   * memoización (p. ej. la digitación automática de cuerdas se calcula una vez).
   */
  sequence: SourceSequence;
}

export interface SequenceStep {
  /** id del beat (= ActiveNote.attack). */
  attack: number;
  /** Índice de compás. */
  bar: number;
  notes: { midi: number; string?: number; fret?: number; source: number }[];
}
export type SourceSequence = readonly SequenceStep[];

/** Capas de anotación que se pueden superponer a las posiciones. */
export type AnnotationLayer = "names" | "fingers" | "chord" | "scale";

/** Una instancia visible (un piano, una guitarra…) con su configuración. */
export interface VisualizerConfig<O = Record<string, unknown>> {
  id: string;
  kind: InstrumentKind;
  visible: boolean;
  placement: DockPlacement;
  /** Piano: hasta 2 (mano derecha / izquierda). Resto: 1. */
  sources: NoteSource[];
  annotations: AnnotationLayer[];
  /** Ajustes propios del instrumento (afinación, cejilla, colores…). */
  options: O;
}

/** Lo que recibe cada componente de instrumento. */
export interface InstrumentViewProps<O = Record<string, unknown>> {
  frame: InstrumentFrame;
  options: O;
  /** horizontal = dock inferior; vertical = dock derecho. */
  orientation: "horizontal" | "vertical";
  size: "large" | "small";
  annotations: AnnotationLayer[];
  notation: ChordNotation;
  /** Px disponibles: el dibujo debe adaptarse (SVG con viewBox). */
  width: number;
  height: number;
}

export interface InstrumentSettingsProps<O = Record<string, unknown>> {
  options: O;
  onChange: (o: O) => void;
  /** Pista de la primera fuente (para ofrecer «la afinación de la pista», etc.). */
  track: TrackSummary | null;
  notation: ChordNotation;
}

/** Entrada del catálogo. Cada paquete exporta la suya desde su carpeta (index.tsx). */
export interface InstrumentDefinition<O = Record<string, unknown>> {
  kind: InstrumentKind;
  /** Nombre en español («Guitarra»). */
  label: string;
  /** Posiciones permitidas en el dock (el piano: solo abajo). */
  placements: DockPlacement[];
  defaultOptions: O;
  /** Capas que el instrumento sabe dibujar. */
  annotations: AnnotationLayer[];
  /** Número de fuentes que admite (piano 2, resto 1). */
  maxSources: number;
  View: ComponentType<InstrumentViewProps<O>>;
  Settings: ComponentType<InstrumentSettingsProps<O>>;
  /** Miniatura para el panel «Añadir» (SVG pequeño). */
  Thumbnail: ComponentType<{ className?: string }>;
  /** 0–1: cuánto encaja una pista con este instrumento (asignación automática). */
  matchTrack(track: TrackSummary): number;
  /** Altura aproximada (px) que pide en el dock inferior. */
  dockHeight: { large: number; small: number };
  /** Ancho aproximado (px) que pide en el dock derecho (si admite "right"). */
  dockWidth?: number;
}
