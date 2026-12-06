// Opciones de la flauta dulce y del tin whistle (se reexportan desde index.tsx).

export type RecorderSize = "sopranino" | "soprano" | "alto" | "tenor" | "bass";
export type RecorderFingeringSystem = "baroque" | "german";
export type WhistleKey = "D" | "C" | "Bb" | "Eb" | "F" | "G" | "lowD";

export interface RecorderOptions {
  /** Soprano en Do por defecto. */
  size: RecorderSize;
  fingering: RecorderFingeringSystem;
  /** "auto": la octava que deja más notas dentro del rango; si no, desplazamiento en octavas. */
  octaveShift: "auto" | number;
}

export interface WhistleOptions {
  /** Re soprano por defecto. */
  key: WhistleKey;
  octaveShift: "auto" | number;
}

export const DEFAULT_RECORDER_OPTIONS: RecorderOptions = { size: "soprano", fingering: "baroque", octaveShift: "auto" };
export const DEFAULT_WHISTLE_OPTIONS: WhistleOptions = { key: "D", octaveShift: "auto" };
