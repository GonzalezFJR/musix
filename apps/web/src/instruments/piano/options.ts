// Opciones del piano (se guardan con el proyecto; las antiguas pueden venir incompletas).
export interface PianoOptions {
  /** Colores de cada mano (CSS). */
  rightColor: string;
  leftColor: string;
  /** "auto": abarca lo que suena en la pieza; "full": 88 teclas; "manual": low..high. */
  range: "auto" | "full" | "manual";
  low: number;
  high: number;
}

export const PIANO_DEFAULTS: PianoOptions = { rightColor: "#2dd4bf", leftColor: "#f59e0b", range: "auto", low: 48, high: 84 };

/** Completa con los valores por defecto lo que falte o no sea válido. */
export function withDefaults(o: Partial<PianoOptions> | null | undefined): PianoOptions {
  const v = { ...PIANO_DEFAULTS, ...(o ?? {}) };
  if (!["auto", "full", "manual"].includes(v.range)) v.range = "auto";
  if (typeof v.low !== "number" || !Number.isFinite(v.low)) v.low = PIANO_DEFAULTS.low;
  if (typeof v.high !== "number" || !Number.isFinite(v.high)) v.high = PIANO_DEFAULTS.high;
  if (typeof v.rightColor !== "string" || !v.rightColor) v.rightColor = PIANO_DEFAULTS.rightColor;
  if (typeof v.leftColor !== "string" || !v.leftColor) v.leftColor = PIANO_DEFAULTS.leftColor;
  return v;
}
