import * as alphaTab from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import {
  barIndices,
  beatTicks,
  describeTicks,
  fillState,
  fillWithRests,
  hasLineBreak,
  idSource,
  isMultiRest,
  maxBeatId,
  setLineBreak,
  setMultiRest,
  setSimile,
  splitDuration,
  tempoAt,
  toggleAll,
  trimExcess,
  voiceFill,
} from "./ops";

const D = alphaTab.model.Duration;
const tex = (s: string) => alphaTab.importer.ScoreLoader.loadAlphaTex(s);
const voice = (score: alphaTab.model.Score, bar: number, v = 0) => score.tracks[0].staves[0].bars[bar].voices[v];
/** Figuras de un reparto: "4" negra, "4." negra con puntillo, "8t" corchea de tresillo. */
const figs = (p: ReturnType<typeof splitDuration>) =>
  p?.map((x) => `${x.duration}${".".repeat(x.dots)}${x.tuplet ? "t" : ""}`).join(" ") ?? null;
const beatFigs = (v: alphaTab.model.Voice) =>
  v.beats.map((b) => `${b.duration}${".".repeat(b.dots)}${b.notes.length ? "n" : "r"}${b.notes.some((n) => n.isTieDestination) ? "~" : ""}`).join(" ");
/** Recalcula como lo hace el visor tras editar y comprueba que sobrevive al JSON. */
function roundTrip(score: alphaTab.model.Score): alphaTab.model.Score {
  score.finish(new alphaTab.Settings());
  return alphaTab.model.JsonConverter.jsonToScore(alphaTab.model.JsonConverter.scoreToJson(score));
}

describe("splitDuration", () => {
  const m44 = { num: 4, den: 4 };
  it("rellena alineando cada figura a su pulso", () => {
    expect(figs(splitDuration(0, 3840, m44))).toBe("1");
    expect(figs(splitDuration(960, 2880, m44))).toBe("4 2");
    expect(figs(splitDuration(480, 3360, m44))).toBe("8 4 2");
    expect(figs(splitDuration(1920, 1920, m44))).toBe("2");
    expect(figs(splitDuration(2880, 960, m44))).toBe("4");
  });
  it("en 3/4 no usa figuras que no existen", () => {
    expect(figs(splitDuration(0, 2880, { num: 3, den: 4 }))).toBe("2 4");
    expect(figs(splitDuration(960, 1920, { num: 3, den: 4 }))).toBe("4 4");
  });
  it("en compuesta usa el pulso con puntillo y no lo cruza", () => {
    const m68 = { num: 6, den: 8 };
    expect(figs(splitDuration(0, 2880, m68))).toBe("2.");
    expect(figs(splitDuration(1440, 1440, m68))).toBe("4.");
    expect(figs(splitDuration(480, 2400, m68))).toBe("8 8 4.");
    expect(figs(splitDuration(960, 1920, m68))).toBe("8 4.");
    expect(figs(splitDuration(0, 5760, { num: 12, den: 8 }))).toBe("1.");
  });
  it("cierra primero un tresillo sin terminar", () => {
    const t = { duration: D.Eighth, dots: 0, num: 3, den: 2 };
    expect(figs(splitDuration(640, 3200, m44, t))).toBe("8t 4 2");
  });
  it("devuelve null si no hay forma exacta", () => {
    expect(splitDuration(0, 50, m44)).toBeNull();
  });
});

describe("beatTicks / voiceFill", () => {
  it("cuenta puntillos, tresillos y no las notas de adorno", () => {
    const s = tex(":4 c4{d} :8 c4{tu 3} c4{tu 3} c4{tu 3} :4 c4");
    const v = voice(s, 0);
    expect(v.beats.map(beatTicks)).toEqual([1440, 320, 320, 320, 960]);
    expect(voiceFill(v)).toEqual({ content: 3360, capacity: 3840 });
  });
  it("un silencio de redonda llena cualquier métrica", () => {
    const s = tex("\\ts 3 4 . r.1");
    expect(fillState(voice(s, 0)).state).toBe("ok");
  });
});

describe("fillWithRests", () => {
  it("completa un compás corto con figuras correctas y sobrevive al JSON", () => {
    const s = tex(":4 c4 :8 d4 | :1 c4");
    const ids = idSource(s);
    const before = maxBeatId(s);
    const added = fillWithRests(voice(s, 0), ids)!;
    expect(added.map((b) => b.duration)).toEqual([D.Eighth, D.Half]);
    expect(added.every((b) => b.id > before)).toBe(true);
    const back = roundTrip(s);
    expect(beatFigs(voice(back, 0))).toBe("4n 8n 8r 2r");
    expect(fillState(voice(back, 0)).state).toBe("ok");
  });
  it("no toca un compás completo", () => {
    const s = tex(":2 c4 c4");
    expect(fillWithRests(voice(s, 0), idSource(s))).toEqual([]);
  });
});

describe("trimExcess", () => {
  it("quita lo que empieza fuera y acorta con ligadura lo que cruza", () => {
    const s = tex(":2 c4 d4{d} :4 e4"); // 2 + 3 + 1 negras en 4/4
    const v = voice(s, 0);
    expect(fillState(v)).toEqual({ state: "over", diff: 1920 });
    expect(trimExcess(v, idSource(s))).toBe(1920);
    const back = roundTrip(s);
    const bv = voice(back, 0);
    expect(beatFigs(bv)).toBe("2n 2n");
    expect(fillState(bv).state).toBe("ok");
  });
  it("una nota que cruza se parte en figuras ligadas", () => {
    const s = tex(":4 c4 :8 d4 :2 e4{d}"); // la blanca con puntillo empieza en 3/8
    const v = voice(s, 0);
    trimExcess(v, idSource(s));
    const back = roundTrip(s);
    const bv = voice(back, 0);
    expect(beatFigs(bv)).toBe("4n 8n 8n 2n~");
    expect(bv.beats[3].notes[0].tieOrigin?.beat).toBe(bv.beats[2]);
    expect(fillState(bv).state).toBe("ok");
  });
});

describe("símil", () => {
  it("vacía el compás, lo marca y al quitarlo deja un silencio", () => {
    const s = tex(":4 c4 d4 e4 f4 | :4 c4 d4 e4 f4");
    const bar = s.tracks[0].staves[0].bars[1];
    setSimile(bar, true, idSource(s));
    let back = roundTrip(s);
    let b1 = back.tracks[0].staves[0].bars[1];
    expect(b1.simileMark).toBe(alphaTab.model.SimileMark.Simple);
    expect(b1.voices[0].beats).toHaveLength(1);
    expect(b1.voices[0].beats[0].isEmpty).toBe(true);
    setSimile(b1, false, idSource(back));
    back = roundTrip(back);
    b1 = back.tracks[0].staves[0].bars[1];
    expect(b1.simileMark).toBe(alphaTab.model.SimileMark.None);
    expect(beatFigs(b1.voices[0])).toBe("1r");
  });
});

describe("salto de línea y multisilencio", () => {
  it("salto de línea en todas las pistas, ida y vuelta por JSON", () => {
    const s = tex("\\track \"A\" c4 | c4 | c4 \\track \"B\" c4 | c4 | c4");
    setLineBreak(s, 2, true);
    expect(hasLineBreak(s, 2)).toBe(true);
    let back = roundTrip(s);
    expect(hasLineBreak(back, 2)).toBe(true);
    setLineBreak(back, 2, false);
    back = roundTrip(back);
    expect(hasLineBreak(back, 2)).toBe(false);
  });
  it("multisilencio se guarda en la hoja de estilo", () => {
    const s = tex("c4 | r | r | r");
    setMultiRest(s, true);
    expect(isMultiRest(roundTrip(s))).toBe(true);
    setMultiRest(s, false);
    expect(isMultiRest(roundTrip(s))).toBe(false);
  });
});

describe("propiedades de compás", () => {
  it("doble barra, compás libre y anacrusa sobreviven al JSON", () => {
    const s = tex("c4 | c4 | c4");
    s.masterBars[0].isAnacrusis = true;
    toggleAll(s.masterBars.slice(1, 3), (m) => m.isDoubleBar, (m, on) => (m.isDoubleBar = on));
    s.masterBars[2].isFreeTime = true;
    const back = roundTrip(s);
    expect(back.masterBars.map((m) => [m.isAnacrusis, m.isDoubleBar, m.isFreeTime])).toEqual([
      [true, false, false],
      [false, true, false],
      [false, true, true],
    ]);
  });
  it("exportar a Guitar Pro conserva doble barra, compás libre, anacrusa y símil", () => {
    const s = tex(":4 c4 d4 e4 f4 | :4 c4 d4 e4 f4 | :4 c4 d4 e4 f4");
    s.masterBars[0].isAnacrusis = true;
    s.masterBars[1].isDoubleBar = true;
    s.masterBars[2].isFreeTime = true;
    setSimile(s.tracks[0].staves[0].bars[2], true, idSource(s));
    s.finish(new alphaTab.Settings());
    const bytes = new alphaTab.exporter.Gp7Exporter().export(s, new alphaTab.Settings());
    const back = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes);
    expect(back.masterBars[0].isAnacrusis).toBe(true);
    expect(back.masterBars[1].isDoubleBar).toBe(true);
    expect(back.masterBars[2].isFreeTime).toBe(true);
    expect(back.tracks[0].staves[0].bars[2].simileMark).toBe(alphaTab.model.SimileMark.Simple);
  });
  it("toggleAll quita si todos la tienen", () => {
    const xs = [{ on: true }, { on: false }];
    expect(toggleAll(xs, (x) => x.on, (x, v) => (x.on = v))).toBe(true);
    expect(toggleAll(xs, (x) => x.on, (x, v) => (x.on = v))).toBe(false);
    expect(xs.every((x) => !x.on)).toBe(true);
  });
  it("barIndices, tempoAt y describeTicks", () => {
    expect(barIndices({ start: 3, end: 1 }, null)).toEqual([1, 2, 3]);
    expect(barIndices(null, 4)).toEqual([4]);
    const s = tex("\\tempo 90 c4 | \\tempo 140 c4 | c4");
    expect(tempoAt(s.masterBars[2])).toBe(140);
    expect(describeTicks(960)).toBe("1 negra");
    expect(describeTicks(1440)).toBe("3 corcheas");
  });
});
