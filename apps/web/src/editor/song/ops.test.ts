import * as alphaTab from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import type { Score } from "../types";
import {
  applyMeta,
  barFingerprints,
  beatMs,
  changedBars,
  cleanMeta,
  firstBeatOfBar,
  META_FIELDS,
  normalizeTrainer,
  parseBarNumber,
  parseCountIn,
  pickTrack,
  readMeta,
  shouldHear,
  trainerNext,
} from "./ops";

function tex(src: string): Score {
  const settings = new alphaTab.Settings();
  const imp = new alphaTab.importer.AlphaTexImporter();
  imp.initFromString(src, settings);
  const score = imp.readScore();
  score.finish(settings);
  return score;
}
const roundTrip = (s: Score) => alphaTab.model.JsonConverter.jsonToScore(alphaTab.model.JsonConverter.scoreToJson(s));

describe("metadatos", () => {
  it("todos los campos existen en el modelo de AlphaTab", () => {
    const s = tex("3.3 |");
    for (const f of META_FIELDS) expect(typeof (s as any)[f.key]).toBe("string");
  });
  it("aplica solo lo que cambia y limpia espacios y saltos de línea", () => {
    const s = tex('\\title "Viejo" . 3.3 |');
    const changed = applyMeta(s, { title: "  Nuevo\n título ", artist: "Ana", album: "" });
    expect(changed).toEqual(["title", "artist"]);
    expect(s.title).toBe("Nuevo título");
    expect(s.artist).toBe("Ana");
    expect(applyMeta(s, { title: "Nuevo título" })).toEqual([]);
  });
  it("las notas admiten varias líneas", () => {
    expect(cleanMeta("notices", "a\r\nb\n")).toBe("a\nb");
    expect(cleanMeta("title", "a\nb")).toBe("a b");
  });
  it("sobreviven a la ida y vuelta JSON", () => {
    const s = tex("3.3 | 4.3 |");
    applyMeta(s, {
      title: "T",
      subTitle: "S",
      artist: "A",
      album: "Al",
      words: "W",
      music: "M",
      tab: "Tb",
      copyright: "C",
      notices: "N1\nN2",
      instructions: "I",
    });
    const back = readMeta(roundTrip(s));
    expect(back).toEqual(readMeta(s));
    expect(back.notices).toBe("N1\nN2");
  });
});

describe("ir al compás", () => {
  it("interpreta números, negativos y palabras", () => {
    expect(parseBarNumber("1", 8)).toBe(0);
    expect(parseBarNumber(" 8 ", 8)).toBe(7);
    expect(parseBarNumber("-1", 8)).toBe(7);
    expect(parseBarNumber("último", 8)).toBe(7);
    expect(parseBarNumber("primero", 8)).toBe(0);
    expect(parseBarNumber("9", 8)).toMatch(/8 compases/);
    expect(parseBarNumber("0", 8)).toMatch(/entre 1 y 8/);
    expect(parseBarNumber("abc", 8)).toMatch(/número/);
    expect(parseBarNumber("1", 0)).toMatch(/no tiene/);
  });
  it("elige la pista del cursor o la primera visible sin candado", () => {
    const ui = (locked: number[], hidden: number[] = []) => (i: number) => ({
      visible: !hidden.includes(i),
      locked: locked.includes(i),
    });
    expect(pickTrack(3, 2, ui([]))).toBe(2);
    expect(pickTrack(3, null, ui([0]))).toBe(1);
    expect(pickTrack(3, 0, ui([0], [1]))).toBe(2);
    expect(pickTrack(2, null, ui([0, 1]))).toBeNull();
  });
  it("primer beat del compás en la pista", () => {
    const s = tex("\\track \"A\" 3.3 3.3 3.3 3.3 | 5.3.2 5.3.2 | \\track \"B\" 1.1.1 | 2.1.1 |");
    expect(firstBeatOfBar(s, 1, 0)?.notes[0].fret).toBe(5);
    expect(firstBeatOfBar(s, 1, 1)?.notes[0].fret).toBe(2);
    expect(firstBeatOfBar(s, 5, 0)).toBeNull();
    expect(firstBeatOfBar(s, 0, 7)).toBeNull();
  });
});

describe("entrenador de velocidad", () => {
  it("sube por vueltas sin pasar del máximo", () => {
    const cfg = { start: 60, max: 100, step: 15 };
    expect(trainerNext(60, cfg)).toBe(75);
    expect(trainerNext(90, cfg)).toBe(100);
    expect(trainerNext(100, cfg)).toBe(100);
    expect(trainerNext(120, cfg)).toBe(120); // subida a mano: no se toca
  });
  it("normaliza la configuración", () => {
    expect(normalizeTrainer(null)).toEqual({ start: 60, max: 100, step: 5 });
    expect(normalizeTrainer({ start: "10", max: 50, step: 0 })).toEqual({ start: 25, max: 50, step: 1 });
    expect(normalizeTrainer({ start: 80, max: 70, step: 2.6 })).toEqual({ start: 80, max: 80, step: 3 });
    expect(normalizeTrainer({ start: 999, max: "x", step: 100 })).toEqual({ start: 400, max: 400, step: 50 });
  });
});

describe("oír al editar", () => {
  const src = "3.3 3.3 3.3 3.3 | 5.3 5.3 5.3 5.3 | 7.3 7.3 7.3 7.3 |";
  it("detecta el único compás cambiado", () => {
    const s = tex(src);
    const before = barFingerprints(s);
    s.tracks[0].staves[0].bars[1].voices[0].beats[2].notes[0].fret = 6;
    s.finish(new alphaTab.Settings());
    expect(changedBars(before, barFingerprints(s))).toEqual([1]);
  });
  it("una edición masiva cambia varios compases", () => {
    const s = tex(src);
    const before = barFingerprints(s);
    for (const bar of s.tracks[0].staves[0].bars) for (const b of bar.voices[0].beats) for (const n of b.notes) n.fret++;
    s.finish(new alphaTab.Settings());
    expect(changedBars(before, barFingerprints(s))).toEqual([0, 1, 2]);
  });
  it("cambiar solo metadatos no cambia compases", () => {
    const s = tex(src);
    const before = barFingerprints(s);
    s.title = "Otro";
    expect(changedBars(before, barFingerprints(s))).toEqual([]);
  });
  it("insertar un compás cuenta como varios", () => {
    expect(changedBars(["a", "b"], ["a", "x", "b"])).toEqual([1, 2]);
  });
  it("duración de un beat suelto", () => {
    expect(beatMs(960, 120, 1)).toBe(500);
    expect(beatMs(960, 120, 0.5)).toBe(1000);
    expect(beatMs(960, 120, 2)).toBe(500); // con > 1 no se acorta
    expect(beatMs(1920, 0, 1)).toBe(1000); // sin tempo: 120
  });
  it("decide cuándo suena", () => {
    const beat = { isRest: false, notes: [{}] } as any;
    expect(shouldHear({ beat, beatBar: 1, changed: [1], playing: false })).toBe(true);
    expect(shouldHear({ beat, beatBar: 1, changed: [1], playing: true })).toBe(false);
    expect(shouldHear({ beat, beatBar: 1, changed: [1, 2], playing: false })).toBe(false);
    expect(shouldHear({ beat, beatBar: 0, changed: [1], playing: false })).toBe(false);
    expect(shouldHear({ beat, beatBar: 1, changed: [], playing: false })).toBe(false);
    expect(shouldHear({ beat: { isRest: true, notes: [] } as any, beatBar: 1, changed: [1], playing: false })).toBe(false);
    expect(shouldHear({ beat: null, beatBar: null, changed: [1], playing: false })).toBe(false);
  });
});

describe("preferencias", () => {
  it("conteo de entrada", () => {
    expect(parseCountIn(null)).toEqual({ on: false, volume: 0.8 });
    expect(parseCountIn("1").on).toBe(true);
    expect(parseCountIn('{"on":true,"volume":0.3}')).toEqual({ on: true, volume: 0.3 });
    expect(parseCountIn('{"on":true,"volume":9}').volume).toBe(1);
    expect(parseCountIn("{roto")).toEqual({ on: false, volume: 0.8 });
  });
});
