// Tablas de digitación de la flauta dulce y del tin whistle (datos + funciones puras).
//
// Fuentes:
// - Flauta dulce, digitación barroca (inglesa): tabla «Baroque/English Recorder Fingering
//   Chart» de Dolmetsch (https://www.dolmetsch.com/efingeringchart.pdf), la misma que
//   reproduce Wikipedia («Recorder (musical instrument)» → Basic fingering), contrastada
//   con el paquete LaTeX recorder-fingering de CTAN (tablas C y F, que coinciden nota a
//   nota en las dos octavas y un tono).
// - Flauta dulce, digitación alemana: «Soprano recorder (German) fingering chart» de
//   Yamaha (musical_instrument_guide/common/images/recorder/fingering_german.pdf). Cambia
//   respecto a la barroca en Fa y Fa# de las dos octavas, Sol#' y Re'' (la alemana deja
//   el 7 abierto).
// - Rangos sonoros: Wikipedia (nota más grave de cada tamaño: sopranino F5, soprano C5,
//   alto F4, tenor C4, bajo F3) y el rango nominal de «dos octavas y un tono» (soprano
//   C5–D7). Las tablas son relativas a la nota más grave, así que alto, bajo y sopranino
//   (en Fa) usan las mismas que soprano y tenor (en Do), trasladadas.
// - Tin whistle: paquete recorder-fingering de CTAN (tabla D) y Wikipedia («Tin whistle»
//   → Fingering and range: rango estándar D5–D7 en el whistle en Re; la 2ª octava se
//   digita igual que la 1ª soplando más fuerte; el Do natural es la horquilla OXX OOO y
//   también se puede hacer con medio agujero, ½OO OOO).
// - Nota más grave de cada tin whistle: los agudos (C, D, E♭, F, G) están en la octava 5
//   (Re soprano = D5 = 74, como dice Wikipedia); el Si♭ «agudo» es el que queda por
//   debajo del Do, B♭4 = 70; el Re grave (low D) suena una octava por debajo del
//   soprano, D4 = 62.
import type { RecorderFingeringSystem, RecorderOptions, RecorderSize, WhistleKey, WhistleOptions } from "./options";

/** 0 = abierto, 0.5 = medio (pulgar pinzado / medio agujero / uno de los dos de un agujero doble), 1 = tapado. */
export type HoleState = 0 | 0.5 | 1;

export type WindKind = "recorder" | "whistle";

/** Soplar más fuerte (2ª octava del whistle) o mucho más fuerte (3ª). */
export type Breath = "strong" | "veryStrong";

export interface Fingering {
  /**
   * Agujeros delanteros de arriba (boquilla) abajo: 7 en la flauta dulce (el 6 y el 7
   * son dobles: 0.5 = solo el orificio grande tapado), 6 en el whistle.
   */
  holes: HoleState[];
  /** Registro: 1 = octava grave, 2 = 2ª octava, 3 = 3ª (notas más agudas). */
  octave: 1 | 2 | 3;
  breath?: Breath;
  /** Flauta dulce: pulgar trasero (0.5 = pinzado, para la 2ª octava). */
  thumb?: HoleState;
  /** Flauta dulce: tapar la campana con la rodilla o el meñique (Do#''' barroco). */
  bell?: boolean;
  /** Semitonos sobre la nota más grave del instrumento. */
  step: number;
  /** Digitación alternativa documentada (p. ej. Do natural con medio agujero en el whistle). */
  alternative?: { holes: HoleState[]; thumb?: HoleState; note: string };
}

// ---------------------------------------------------------------------------
// Codificación compacta: x = tapado, o = abierto, h = medio, p = pulgar pinzado.
// Flauta dulce: «pulgar espacio 7 agujeros»; whistle: 6 agujeros.
const STATE: Record<string, HoleState> = { x: 1, o: 0, h: 0.5, p: 0.5 };
const parseHoles = (s: string) => [...s].map((c) => STATE[c]);

/** Barroca, relativa a la nota más grave (Do en soprano/tenor, Fa en sopranino/alto/bajo). */
const BAROQUE = [
  "x xxxxxxx", //  0 Do
  "x xxxxxxh", //  1 Do#  (7 doble: un orificio)
  "x xxxxxxo", //  2 Re
  "x xxxxxho", //  3 Re#  (6 doble: un orificio)
  "x xxxxxoo", //  4 Mi
  "x xxxxoxx", //  5 Fa   (horquilla)
  "x xxxoxxo", //  6 Fa#  (horquilla)
  "x xxxoooo", //  7 Sol
  "x xxoxxho", //  8 Sol# (horquilla + medio 6)
  "x xxooooo", //  9 La
  "x xoxxooo", // 10 La#  (horquilla)
  "x xoooooo", // 11 Si
  "x oxooooo", // 12 Do'
  "o xxooooo", // 13 Do#'
  "o oxooooo", // 14 Re'
  "o oxxxxxo", // 15 Re#'
  "p xxxxxoo", // 16 Mi'  (pulgar pinzado desde aquí)
  "p xxxxoxo", // 17 Fa'
  "p xxxoxoo", // 18 Fa#'
  "p xxxoooo", // 19 Sol'
  "p xxoxooo", // 20 Sol#'
  "p xxooooo", // 21 La'
  "p xxoxxxo", // 22 La#'
  "p xxoxxoo", // 23 Si'
  "p xooxxoo", // 24 Do''
  "p xoxxoxx", // 25 Do#'' (+ campana tapada)
  "p xoxxoxx", // 26 Re''
];

/** Alemana (Yamaha): solo cambian Fa, Fa#, Fa', Fa#', Sol#' y Re''. */
const GERMAN_DIFF: Record<number, string> = {
  5: "x xxxxooo", //  Fa   (sin horquilla: lo que da nombre al sistema)
  6: "x xxxoxxx", //  Fa#
  17: "p xxxxooo", // Fa'
  18: "p xxxoxox", // Fa#'
  20: "p xxxoxxx", // Sol#'
  26: "p xoxxoxo", // Re''  (7 abierto)
};
const GERMAN = BAROQUE.map((s, i) => GERMAN_DIFF[i] ?? s);

const RECORDER_TABLE: Record<RecorderFingeringSystem, string[]> = { baroque: BAROQUE, german: GERMAN };

export const RECORDER_SPAN = BAROQUE.length - 1; // 26 = dos octavas y un tono

/** Nota sonora más grave (MIDI) de cada tamaño. */
export const RECORDER_LOWEST: Record<RecorderSize, number> = {
  sopranino: 77, // F5
  soprano: 72, // C5
  alto: 65, // F4
  tenor: 60, // C4
  bass: 53, // F3
};

/** Whistle en Re, relativo a la tónica. */
const WHISTLE = [
  "xxxxxx", //  0 Re
  "xxxxxh", //  1 Re#  (medio agujero)
  "xxxxxo", //  2 Mi
  "xxxxho", //  3 Fa   (medio agujero)
  "xxxxoo", //  4 Fa#
  "xxxooo", //  5 Sol
  "xxhooo", //  6 Sol# (medio agujero)
  "xxoooo", //  7 La
  "xhoooo", //  8 La#  (medio agujero)
  "xooooo", //  9 Si
  "oxxooo", // 10 Do natural (horquilla; alternativa: ½OO OOO)
  "oooooo", // 11 Do#
];
export const WHISTLE_SPAN = 24; // dos octavas: D5–D7 en el Re soprano

export const WHISTLE_LOWEST: Record<WhistleKey, number> = {
  D: 74, // D5
  C: 72, // C5
  Bb: 70, // B♭4
  Eb: 75, // E♭5
  F: 77, // F5
  G: 79, // G5
  lowD: 62, // D4
};

// ---------------------------------------------------------------------------

export function recorderRange(o: Pick<RecorderOptions, "size">): { low: number; high: number } {
  const low = RECORDER_LOWEST[o.size] ?? RECORDER_LOWEST.soprano;
  return { low, high: low + RECORDER_SPAN };
}

export function whistleRange(o: Pick<WhistleOptions, "key">): { low: number; high: number } {
  const low = WHISTLE_LOWEST[o.key] ?? WHISTLE_LOWEST.D;
  return { low, high: low + WHISTLE_SPAN };
}

export function instrumentRange(kind: WindKind, o: RecorderOptions | WhistleOptions): { low: number; high: number } {
  return kind === "recorder" ? recorderRange(o as RecorderOptions) : whistleRange(o as WhistleOptions);
}

/** Digitación de la flauta dulce para un paso (0–26) sobre la nota más grave. */
export function recorderFingering(step: number, system: RecorderFingeringSystem = "baroque"): Fingering | null {
  if (!Number.isInteger(step) || step < 0 || step > RECORDER_SPAN) return null;
  const code = (RECORDER_TABLE[system] ?? BAROQUE)[step];
  const thumb = STATE[code[0]];
  return {
    thumb,
    holes: parseHoles(code.slice(2)),
    octave: step < 12 ? 1 : step < 24 ? 2 : 3,
    step,
    ...(system === "baroque" && step === 25 ? { bell: true } : {}),
  };
}

/** Digitación del whistle para un paso (0–24) sobre la tónica. */
export function whistleFingering(step: number): Fingering | null {
  if (!Number.isInteger(step) || step < 0 || step > WHISTLE_SPAN) return null;
  if (step === 24) {
    // Re de la 3ª octava: se ventila con el agujero 1 y se sopla mucho más fuerte.
    return { holes: parseHoles("oxxxxx"), octave: 3, breath: "veryStrong", step };
  }
  const base = step % 12;
  const second = step >= 12;
  const f: Fingering = { holes: parseHoles(WHISTLE[base]), octave: second ? 2 : 1, step };
  if (second) f.breath = "strong";
  if (base === 10) f.alternative = { holes: parseHoles("hooooo"), note: "Medio agujero en el 1" };
  if (step === 12) f.alternative = { holes: parseHoles("oxxxxx"), note: "Ventilando el agujero 1" };
  return f;
}

/** Digitación de una nota que SUENA (MIDI, ya desplazada de octava) o null si queda fuera de rango. */
export function fingeringFor(midi: number, kind: "recorder", o: Pick<RecorderOptions, "size" | "fingering">): Fingering | null;
export function fingeringFor(midi: number, kind: "whistle", o: Pick<WhistleOptions, "key">): Fingering | null;
export function fingeringFor(midi: number, kind: WindKind, o: RecorderOptions | WhistleOptions): Fingering | null;
export function fingeringFor(
  midi: number,
  kind: WindKind,
  o: Pick<RecorderOptions, "size" | "fingering"> | Pick<WhistleOptions, "key">,
): Fingering | null {
  if (kind === "recorder") {
    const r = o as RecorderOptions;
    return recorderFingering(midi - recorderRange(r).low, r.fingering);
  }
  return whistleFingering(midi - whistleRange(o as WhistleOptions).low);
}

/** Texto compacto de una digitación («Ø 123 456–», para depurar y para pruebas e2e). */
export function fingeringCode(f: Fingering): string {
  const c = (s: HoleState) => (s === 1 ? "x" : s === 0.5 ? "h" : "o");
  return (f.thumb != null ? (f.thumb === 0.5 ? "p" : c(f.thumb)) + " " : "") + f.holes.map(c).join("");
}
