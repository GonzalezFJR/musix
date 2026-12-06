import { describe, expect, it } from "vitest";

import { frettedFromTuning } from "./detect";
import { positionsFor } from "./stringLogic";
import { frame, GUITAR_STANDARD, note } from "./samples";
import { proposeVisualizers, sanitizeVisualizers } from "./store";
import { chordPitchClasses, noteName, parseChordName } from "./theory";
import type { TrackSummary } from "./types";

describe("theory", () => {
  it("nombra notas en las dos notaciones", () => {
    expect(noteName(60, "american")).toBe("C4");
    expect(noteName(61, "spanish")).toBe("Do#4");
    expect(noteName(57, "spanish", false)).toBe("La");
  });
  it("interpreta nombres de acorde", () => {
    expect(parseChordName("Am7")).toEqual({ root: 9, quality: "m7" });
    expect(parseChordName("F#m")).toEqual({ root: 6, quality: "min" });
    expect(parseChordName("Bb")).toEqual({ root: 10, quality: "maj" });
    expect(parseChordName("Solm")).toEqual({ root: 7, quality: "min" });
    expect(parseChordName("C/G")).toEqual({ root: 0, quality: "maj" });
    expect(parseChordName("Intro")).toBeNull();
    expect(chordPitchClasses(2, "7")).toEqual([2, 6, 9, 0]);
  });
});

describe("detección por afinación", () => {
  it("reconoce los instrumentos de cuerda", () => {
    expect(frettedFromTuning([64, 59, 55, 50, 45, 40])?.kind).toBe("guitar");
    expect(frettedFromTuning([43, 38, 33, 28])?.kind).toBe("bass");
    expect(frettedFromTuning([62, 59, 55, 50, 67])?.kind).toBe("banjo");
    expect(frettedFromTuning([76, 69, 62, 55])?.kind).toBe("mandolin");
    expect(frettedFromTuning([69, 64, 60, 67])?.kind).toBe("ukulele");
  });
});

const track = (over: Partial<TrackSummary>): TrackSummary => ({
  index: 0,
  name: "Pista",
  program: 0,
  staffCount: 1,
  isPercussion: false,
  strings: null,
  range: { min: 48, max: 72 },
  color: "#fff",
  ...over,
});

describe("configuraciones", () => {
  it("propone instrumentos ocultos por pista", () => {
    const list = proposeVisualizers([
      track({ index: 0, program: 0, staffCount: 2 }),
      track({ index: 1, program: 25, strings: GUITAR_STANDARD }),
      track({ index: 2, program: 74 }),
      track({ index: 3, program: 52 }),
    ]);
    expect(list.map((v) => v.kind)).toEqual(["piano", "guitar", "recorder"]);
    expect(list.every((v) => !v.visible)).toBe(true);
    expect(list[0].sources).toEqual([
      { track: 0, staff: 0, hand: "right" },
      { track: 0, staff: 1, hand: "left" },
    ]);
  });
  it("sanea configuraciones guardadas", () => {
    const out = sanitizeVisualizers(
      [
        { id: "a", kind: "piano", placement: "right", sources: [{ track: 5 }], annotations: ["chord", "bogus"], options: {} },
        { id: "b", kind: "nope" },
      ],
      2,
    );
    expect(out).toHaveLength(1);
    expect(out[0].placement).toBe("bottom-large"); // el piano no va a la derecha
    expect(out[0].sources).toEqual([]);
    expect(out[0].annotations).toEqual(["chord"]);
  });
});

describe("posiciones (provisional)", () => {
  it("respeta la tablatura si la afinación coincide", () => {
    const f = frame([note(60, { string: 2, fret: 1 })], { trackStrings: GUITAR_STANDARD });
    expect(positionsFor(f, GUITAR_STANDARD.tuning, 0).map((p) => [p.string, p.fret])).toEqual([[2, 1]]);
  });
});
