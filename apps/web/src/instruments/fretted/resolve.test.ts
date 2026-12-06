import { describe, expect, it } from "vitest";

import { frame, note } from "../samples";
import { TUNINGS } from "../stringLogic";
import {
  fixedFrets,
  fretLabel,
  resolveCapo,
  resolveOctave,
  resolveSetup,
  resolveTuning,
  shiftFrame,
  type FrettedOptions,
} from "./resolve";

const opts = (o: Partial<FrettedOptions> = {}) => ({ tuning: "track", customTuning: [], capo: "track" as const, ...o });
const DROP_D = { tuning: [64, 59, 55, 50, 45, 38], capo: 2 };

describe("afinación", () => {
  it("usa la de la pista si es compatible", () => {
    expect(resolveTuning("guitar", opts(), DROP_D)).toEqual({ notes: DROP_D.tuning, source: "track" });
  });
  it("si la pista no es de cuerda o no encaja, usa la estándar del instrumento", () => {
    expect(resolveTuning("guitar", opts(), null).notes).toEqual(TUNINGS.guitar[0].notes);
    // Una pista de bajo de 4 cuerdas no vale para una guitarra…
    expect(resolveTuning("guitar", opts(), { tuning: [43, 38, 33, 28], capo: 0 }).source).toBe("preset");
    // …ni una de guitarra para un ukelele.
    expect(resolveTuning("ukulele", opts(), DROP_D).notes).toEqual(TUNINGS.ukulele[0].notes);
    // …ni una de guitarra para el banjo ni una de bajo de 6 para la guitarra.
    expect(resolveTuning("banjo", opts(), DROP_D).notes).toEqual(TUNINGS.banjo[0].notes);
    expect(resolveTuning("guitar", opts(), { tuning: [48, 43, 38, 33, 28, 23], capo: 0 }).source).toBe("preset");
    // Un bajo de 5 cuerdas sí vale para el bajo.
    expect(resolveTuning("bass", opts(), { tuning: [43, 38, 33, 28, 23], capo: 0 }).source).toBe("track");
  });
  it("preset por id y personalizada", () => {
    expect(resolveTuning("bass", opts({ tuning: "standard4" }), DROP_D).notes).toEqual([43, 38, 33, 28]);
    expect(resolveTuning("guitar", opts({ tuning: "no-existe" }), null).notes).toEqual(TUNINGS.guitar[0].notes);
    const custom = [62, 57, 55, 50, 45, 38];
    expect(resolveTuning("guitar", opts({ tuning: "custom", customTuning: custom }), null)).toEqual({ notes: custom, source: "custom" });
    // Personalizada vacía o con cuerdas de menos → estándar.
    expect(resolveTuning("guitar", opts({ tuning: "custom", customTuning: [60, 55] }), null).source).toBe("preset");
  });
});

describe("cejilla", () => {
  it("la de la pista, ninguna o un traste", () => {
    expect(resolveCapo(opts(), DROP_D)).toBe(2);
    expect(resolveCapo(opts(), null)).toBe(0);
    expect(resolveCapo(opts({ capo: 0 }), DROP_D)).toBe(0);
    expect(resolveCapo(opts({ capo: 5 }), null)).toBe(5);
    expect(resolveCapo(opts({ capo: 40 }), null)).toBe(12);
  });
  it("números de traste relativos o absolutos", () => {
    expect(fretLabel(5, 2, "relative")).toBe(3);
    expect(fretLabel(5, 2, "absolute")).toBe(5);
    expect(fretLabel(5, 0, "relative")).toBe(5);
  });
});

describe("montaje", () => {
  it("el banjo de 5 cuerdas lleva la 5ª corta; el de guitarra no", () => {
    expect(resolveSetup("banjo", opts(), null).stringStart).toEqual([0, 0, 0, 0, 5]);
    expect(resolveSetup("guitar", opts(), null).stringStart).toBeUndefined();
  });
  it("trastes fijos limitados al instrumento", () => {
    expect(fixedFrets("ukulele", 22)).toBe(15);
    expect(fixedFrets("guitar", 12)).toBe(12);
    expect(fixedFrets("guitar", "auto")).toBeNull();
  });
});

describe("octava", () => {
  const guitar = resolveSetup("guitar", opts(), null);
  const uke = resolveSetup("ukulele", opts(), null);
  it("no toca lo que ya cabe", () => {
    expect(resolveOctave("auto", { min: 48, max: 64 }, guitar)).toBe(0);
  });
  it("sube un acorde de guitarra al ukelele y baja una flauta a la guitarra si hace falta", () => {
    expect(resolveOctave("auto", { min: 48, max: 64 }, uke)).toBe(1);
    expect(resolveOctave("auto", { min: 28, max: 43 }, guitar)).toBe(1);
    expect(resolveOctave("auto", { min: 90, max: 98 }, guitar)).toBe(-1);
  });
  it("el usuario puede fijarla", () => {
    expect(resolveOctave(-1, { min: 48, max: 64 }, guitar)).toBe(-1);
  });
  it("desplaza el frame sin tablatura y con la secuencia memoizada", () => {
    const f = frame([note(48, { string: 5, fret: 3 })], { trackStrings: { tuning: [64, 59, 55, 50, 45, 40], capo: 0 } });
    expect(shiftFrame(f, 0)).toBe(f);
    const s = shiftFrame(f, 1);
    expect(s.notes[0].midi).toBe(60);
    expect(s.notes[0].string).toBeUndefined();
    expect(s.trackStrings).toBeNull();
    expect(shiftFrame(f, 1).sequence).toBe(s.sequence);
  });
});
