import * as alphaTab from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import type { Beat, EditorSelection, Score } from "../types";
import {
  canSpell,
  chromaOf,
  fingerOptions,
  hasTrill,
  isKeyboardBeat,
  isStringedBeat,
  naturalHarmonicValue,
  nextEnharmonic,
  pedalKindAt,
  preferredOffset,
  setBrush,
  setHarmonic,
  setPedalAtBeat,
  setPedalRange,
  setTrill,
  setTuplet,
  spellName,
  spelledOffset,
  targetBeats,
  targetNotes,
  tremoloMarks,
} from "./ops";

const M = alphaTab.model;
const AM = M.NoteAccidentalMode;
const settings = new alphaTab.Settings();

function tex(src: string): Score {
  const imp = new alphaTab.importer.AlphaTexImporter();
  imp.initFromString(src, settings);
  return imp.readScore();
}
const piano = () => tex('\\track "Piano" \\instrument piano\n C#4.4 D4 E4 F4 | C4.4 C4 C4 C4 | C4.1');
const guitar = () => tex('\\track "Guitarra" \\instrument 25 \\tuning (E4 B3 G3 D3 A2 E2)\n 3.3.4 5.2.4 7.1.4 0.6.4 | 3.3.1');
const beatsOf = (s: Score, bar = 0) => s.tracks[0].staves[0].bars[bar].voices[0].beats;
const finish = (s: Score) => s.finish(settings);
const roundTrip = (s: Score) => M.JsonConverter.jsonToScore(M.JsonConverter.scoreToJson(s));
const sel = (beat: Beat | null, extra: Partial<EditorSelection> = {}): EditorSelection => ({
  beat,
  note: beat?.notes[0] ?? null,
  string: beat?.notes[0]?.string ?? 1,
  beats: [],
  barIndex: 0,
  barRange: null,
  track: null,
  locked: false,
  ...extra,
});

describe("contexto", () => {
  it("cuerda y teclado según el pentagrama y el programa", () => {
    expect(isStringedBeat(beatsOf(guitar())[0])).toBe(true);
    expect(isKeyboardBeat(beatsOf(guitar())[0])).toBe(false);
    expect(isStringedBeat(beatsOf(piano())[0])).toBe(false);
    expect(isKeyboardBeat(beatsOf(piano())[0])).toBe(true);
  });
  it("objetivos: selección múltiple, nota del cursor o todo el beat", () => {
    const b = beatsOf(piano());
    expect(targetBeats(sel(b[0]))).toEqual([b[0]]);
    expect(targetBeats(sel(b[0], { beats: [b[0], b[1]] }))).toEqual([b[0], b[1]]);
    expect(targetNotes(sel(b[0]), "note")).toEqual([b[0].notes[0]]);
    expect(targetNotes(sel(b[0], { beats: [b[0], b[1]] }))).toHaveLength(2);
    expect(targetNotes(sel(null))).toEqual([]);
  });
});

describe("alteraciones y enarmonía", () => {
  it("grafías posibles y automática según la armadura", () => {
    expect(canSpell(1, 1)).toBe(true); // Do♯
    expect(canSpell(1, -1)).toBe(true); // Re♭
    expect(canSpell(2, 1)).toBe(false); // Re no admite ♯
    expect(canSpell(8, 2)).toBe(false); // Sol♯ no tiene doble ♯
    expect(preferredOffset(0, 1)).toBe(1); // Do mayor: Do♯
    expect(preferredOffset(-2, 1)).toBe(-1); // Si♭ mayor: Re♭
    expect(preferredOffset(-4, 1)).toBe(-1); // La♭ mayor: Re♭ en la armadura
    expect(preferredOffset(2, 6)).toBe(1); // Re mayor: Fa♯ en la armadura
    expect(spellName(1, 1)).toBe("Do♯");
    expect(spellName(1, -1)).toBe("Re♭");
    expect(spellName(5, 1)).toBe("Mi♯");
  });
  it("enarmonía Do♯ ↔ Re♭ y vuelta a la automática", () => {
    const toFlat = nextEnharmonic(0, 1, AM.Default);
    expect(toFlat).toBe(AM.ForceFlat);
    expect(spelledOffset(0, 1, toFlat)).toBe(-1);
    expect(nextEnharmonic(0, 1, toFlat)).toBe(AM.Default);
    // Mi ↔ Fa♭; Re → Do𝄪 → Mi𝄫 → Re
    expect(nextEnharmonic(0, 4, AM.Default)).toBe(AM.ForceFlat);
    expect(nextEnharmonic(0, 2, AM.Default)).toBe(AM.ForceDoubleSharp);
    expect(nextEnharmonic(0, 2, AM.ForceDoubleSharp)).toBe(AM.ForceDoubleFlat);
    expect(nextEnharmonic(0, 2, AM.ForceDoubleFlat)).toBe(AM.Default);
  });
  it("cambia la grafía, no el sonido, y sobrevive al JSON", () => {
    const s = piano();
    const n = beatsOf(s)[0].notes[0];
    expect(chromaOf(n)).toBe(1);
    const before = n.realValue;
    n.accidentalMode = nextEnharmonic(0, chromaOf(n), n.accidentalMode);
    finish(s);
    expect(n.realValue).toBe(before);
    const back = beatsOf(roundTrip(s))[0].notes[0];
    expect(back.accidentalMode).toBe(AM.ForceFlat);
    expect(back.realValue).toBe(before);
  });
});

describe("ritmo", () => {
  it("grupos irregulares y doble puntillo", () => {
    const s = piano();
    const [a, b] = beatsOf(s, 1);
    setTuplet(a, { num: 5, den: 4 });
    a.dots = 2;
    b.duration = M.Duration.SixtyFourth;
    finish(s);
    expect(a.hasTuplet).toBe(true);
    const back = beatsOf(roundTrip(s), 1);
    expect([back[0].tupletNumerator, back[0].tupletDenominator, back[0].dots]).toEqual([5, 4, 2]);
    expect(back[1].duration).toBe(M.Duration.SixtyFourth);
    setTuplet(a, null);
    expect(a.hasTuplet).toBe(false);
    expect(a.tupletGroup).toBeNull();
  });
});

describe("adornos y articulación", () => {
  it("trino, trémolo, octava, adorno, tenuto y fantasma sobreviven al JSON", () => {
    const s = piano();
    const [a, b, c, d] = beatsOf(s, 1);
    setTrill(a.notes[0], 2);
    expect(hasTrill(a.notes[0], 2)).toBe(true);
    expect(a.notes[0].trillValue).toBe(62); // Do4 = 60 → Re4
    b.tremoloSpeed = M.Duration.Sixteenth;
    c.ottava = M.Ottavia._8va;
    d.graceType = M.GraceType.BeforeBeat;
    b.notes[0].accentuated = M.AccentuationType.Tenuto;
    c.notes[0].isGhost = true;
    finish(s);
    const back = beatsOf(roundTrip(s), 1);
    expect(back[0].notes[0].trillValue).toBe(62);
    expect(tremoloMarks(back[1])).toBe(2);
    expect(back[2].ottava).toBe(M.Ottavia._8va);
    expect(back[3].graceType).toBe(M.GraceType.BeforeBeat);
    expect(back[1].notes[0].accentuated).toBe(M.AccentuationType.Tenuto);
    expect(back[2].notes[0].isGhost).toBe(true);
    setTrill(a.notes[0], null);
    expect(a.notes[0].isTrill).toBe(false);
  });
});

describe("efectos de cuerda", () => {
  it("armónicos, rasgueo, púa, dejar sonar, muerta, tap/slap/pop", () => {
    const s = guitar();
    const [a, b, c, d] = beatsOf(s);
    setHarmonic(a.notes[0], M.HarmonicType.Natural);
    expect(a.notes[0].harmonicValue).toBe(3.2); // armónico natural del traste 3
    setHarmonic(b.notes[0], M.HarmonicType.Pinch);
    setBrush(c, M.BrushType.BrushDown);
    expect(c.brushDuration).toBeGreaterThan(0);
    c.pickStroke = M.PickStroke.Up;
    d.notes[0].isLetRing = true;
    a.notes[0].isDead = true;
    b.slap = true;
    c.pop = true;
    d.tap = true;
    finish(s);
    const back = beatsOf(roundTrip(s));
    expect(back[0].notes[0].harmonicType).toBe(M.HarmonicType.Natural);
    expect(back[1].notes[0].harmonicType).toBe(M.HarmonicType.Pinch);
    expect(back[2].brushType).toBe(M.BrushType.BrushDown);
    expect(back[2].pickStroke).toBe(M.PickStroke.Up);
    expect(back[3].notes[0].isLetRing).toBe(true);
    expect(back[0].notes[0].isDead).toBe(true);
    expect([back[1].slap, back[2].pop, back[3].tap]).toEqual([true, true, true]);
    setBrush(c, M.BrushType.None);
    expect(c.brushDuration).toBe(0);
  });
  it("valor de armónico natural por traste", () => {
    expect(naturalHarmonicValue(7)).toBe(7);
    expect(naturalHarmonicValue(5)).toBe(5);
    expect(naturalHarmonicValue(10)).toBe(9.6);
  });
});

describe("pedal de sustain", () => {
  it("pisa y suelta en la posición del beat; el «Hold» se recalcula", () => {
    const s = piano();
    finish(s);
    const b0 = beatsOf(s, 0);
    setPedalAtBeat(b0[1], "down");
    finish(s);
    expect(pedalKindAt(b0[1])).toBe("down");
    // Sin soltar, los compases siguientes llevan una marca «Hold».
    const bar1 = s.tracks[0].staves[0].bars[1];
    expect(bar1.sustainPedals.length).toBe(1);
    // Soltar en el compás 2: el 3 ya no debe seguir con el pedal pisado.
    setPedalAtBeat(beatsOf(s, 1)[2], "up");
    finish(s);
    expect(pedalKindAt(beatsOf(s, 1)[2])).toBe("up");
    expect(s.tracks[0].staves[0].bars[2].sustainPedals.length).toBe(0);
    // Quitar la de soltar: vuelve a seguir hasta el final.
    setPedalAtBeat(beatsOf(s, 1)[2], null);
    finish(s);
    expect(s.tracks[0].staves[0].bars[2].sustainPedals.length).toBe(1);
    const back = roundTrip(s);
    expect(back.tracks[0].staves[0].bars[0].sustainPedals.map((m) => m.pedalType)).toEqual([
      M.SustainPedalMarkerType.Down,
    ]);
  });
  it("pedal en un rango: pisa al inicio y suelta al final del último", () => {
    const s = piano();
    finish(s);
    const b = beatsOf(s, 1);
    setPedalRange(b[0], b[1]);
    finish(s);
    const marks = s.tracks[0].staves[0].bars[1].sustainPedals;
    expect(marks.map((m) => [m.pedalType, m.ratioPosition])).toEqual([
      [M.SustainPedalMarkerType.Down, 0],
      [M.SustainPedalMarkerType.Up, 0.5],
    ]);
    expect(pedalKindAt(b[2])).toBe("up");
  });
});

describe("digitación", () => {
  it("símbolos según instrumento y mano", () => {
    expect(fingerOptions("left", false).map((o) => o.symbol)).toEqual(["0", "1", "2", "3", "4", "T"]);
    expect(fingerOptions("right", false).map((o) => o.symbol)).toEqual(["p", "i", "m", "a", "c"]);
    expect(fingerOptions("left", true).map((o) => o.symbol)).toEqual(["1", "2", "3", "4", "5"]);
  });
  it("sobrevive al JSON", () => {
    const s = guitar();
    const n = beatsOf(s)[0].notes[0];
    n.leftHandFinger = M.Fingers.MiddleFinger;
    n.rightHandFinger = M.Fingers.IndexFinger;
    const back = beatsOf(roundTrip(s))[0].notes[0];
    expect([back.leftHandFinger, back.rightHandFinger]).toEqual([M.Fingers.MiddleFinger, M.Fingers.IndexFinger]);
  });
});
