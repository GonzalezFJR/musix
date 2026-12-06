import * as alphaTab from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import type { Score } from "../types";
import {
  canToggleView,
  createEmptyTrack,
  duplicateTrack,
  freeChannels,
  insertTrack,
  moveTrack,
  neighborTrackBeat,
  nextIds,
  previewRetune,
  removeTrack,
  retuneTrack,
  toggleView,
} from "./ops";

const settings = new alphaTab.Settings();
const J = alphaTab.model.JsonConverter;

function tex(src: string): Score {
  const imp = new alphaTab.importer.AlphaTexImporter();
  imp.initFromString(src, settings);
  return imp.readScore();
}

// Guitarra (tab) con un acorde y una nota ligada; piano en 3/4 con cambio de armadura.
const SRC = `\\title "Prueba"
\\track "Guitarra" \\staff{tabs} \\tuning e4 b3 g3 d3 a2 e2
. (0.1 1.2 0.3).4 3.6.4 -.6.4 5.5.4 | 7.4.2 r.2
\\track "Piano" \\instrument 0
. c4.4 d4 e4 f4 | \\ks D g4.1`;

/** Ida y vuelta por JSON (como hace el visor al recargar): el modelo debe seguir íntegro. */
const roundTrip = (s: Score) => {
  s.finish(settings);
  return J.jsonToScore(J.scoreToJson(s), settings);
};
const allIds = (s: Score) => {
  const beats: number[] = [];
  const notes: number[] = [];
  for (const t of s.tracks)
    for (const st of t.staves)
      for (const b of st.bars) for (const v of b.voices) for (const bt of v.beats) beats.push(bt.id), notes.push(...bt.notes.map((n) => n.id));
  return { beats, notes };
};
const unique = (xs: number[]) => new Set(xs).size === xs.length;
const sounding = (s: Score, t = 0) => {
  const out: number[] = [];
  for (const b of s.tracks[t].staves[0].bars) for (const v of b.voices) for (const bt of v.beats) for (const n of bt.notes) out.push(n.realValue);
  return out;
};

describe("canales MIDI", () => {
  it("elige dos libres y nunca el 9", () => {
    const s = tex(SRC);
    expect(freeChannels(s)).toEqual([4, 5]);
    s.tracks[1].playbackInfo.primaryChannel = 4;
    s.tracks[1].playbackInfo.secondaryChannel = 8;
    expect(freeChannels(s)).toEqual([2, 3]);
    for (let i = 0; i < 16; i++) {
      if (i === 9) continue;
      const t = createEmptyTrack(s, { program: 0 });
      insertTrack(s, t);
      expect(t.playbackInfo.primaryChannel).not.toBe(9);
      expect(t.playbackInfo.secondaryChannel).not.toBe(9);
    }
    expect(freeChannels(s, true)).toEqual([9, 9]);
  });
});

describe("añadir pista vacía", () => {
  it("un silencio por compás, armadura de la canción e ids nuevos", () => {
    const s = tex(SRC);
    const before = nextIds(s);
    const t = createEmptyTrack(s, { name: "  Bajo ", program: 33 });
    const map = insertTrack(s, t, 1);
    expect(map(0)).toBe(0);
    expect(map(1)).toBe(2);
    expect(s.tracks.map((x) => x.name)).toEqual(["Guitarra", "Bajo", "Piano"]);
    expect(s.tracks.map((x) => x.index)).toEqual([0, 1, 2]);
    const st = t.staves[0];
    expect(st.bars.length).toBe(s.masterBars.length);
    expect(st.bars.every((b) => b.voices[0].beats.length === 1 && b.voices[0].beats[0].notes.length === 0)).toBe(true);
    expect(st.bars[0].clef).toBe(alphaTab.model.Clef.F4);
    expect(st.tuning).toEqual([43, 38, 33, 28]);
    expect(st.showTablature).toBe(true);
    expect(st.bars[0].voices[0].beats[0].id).toBeGreaterThanOrEqual(before.beat);
    // La armadura sigue a la de la primera pista en cada compás.
    expect(st.bars.map((b) => b.keySignature)).toEqual(s.tracks[0].staves[0].bars.map((b) => b.keySignature));

    const r = roundTrip(s);
    expect(r.tracks.length).toBe(3);
    expect(r.tracks[1].name).toBe("Bajo");
    expect(r.tracks[1].staves[0].bars[0].voices[0].beats[0].isFullBarRest).toBe(true);
    expect(unique(allIds(r).beats)).toBe(true);
  });
  it("sin nombre usa el del instrumento; piano sin tablatura", () => {
    const s = tex(SRC);
    const t = createEmptyTrack(s, { program: 0 });
    expect(t.name).toBe("Piano de cola");
    expect(t.staves[0].tuning).toEqual([]);
    expect(t.staves[0].showTablature).toBe(false);
  });
});

describe("duplicar, eliminar y mover", () => {
  it("duplica debajo con ids únicos, ligaduras y canales propios", () => {
    const s = tex(SRC);
    const map = duplicateTrack(s, 0, settings);
    expect(map(0)).toBe(0);
    expect(map(1)).toBe(2);
    expect(s.tracks.map((t) => t.name)).toEqual(["Guitarra", "Guitarra (copia)", "Piano"]);
    const [a, b] = [s.tracks[0], s.tracks[1]];
    expect(b.playbackInfo.primaryChannel).not.toBe(a.playbackInfo.primaryChannel);
    const r = roundTrip(s);
    const ids = allIds(r);
    expect(unique(ids.beats)).toBe(true);
    expect(unique(ids.notes)).toBe(true);
    expect(sounding(r, 1)).toEqual(sounding(r, 0));
    // La ligadura de la copia apunta a notas de la copia.
    const tied = r.tracks[1].staves[0].bars[0].voices[0].beats[2].notes[0];
    expect(tied.isTieDestination).toBe(true);
    expect(tied.tieOrigin?.beat.voice.bar.staff.track.index).toBe(1);
  });
  it("elimina (nunca la última) y reindexa", () => {
    const s = tex(SRC);
    const map = removeTrack(s, 0)!;
    expect(map(0)).toBeNull();
    expect(map(1)).toBe(0);
    expect(s.tracks.map((t) => [t.index, t.name])).toEqual([[0, "Piano"]]);
    expect(removeTrack(s, 0)).toBeNull();
    expect(roundTrip(s).tracks.length).toBe(1);
  });
  it("mueve arriba y abajo con su mapa", () => {
    const s = tex(SRC);
    expect(moveTrack(s, 0, -1)).toBeNull();
    const map = moveTrack(s, 0, 1)!;
    expect([map(0), map(1)]).toEqual([1, 0]);
    expect(s.tracks.map((t) => [t.index, t.name])).toEqual([
      [0, "Piano"],
      [1, "Guitarra"],
    ]);
    expect(moveTrack(s, 1, 1)).toBeNull();
    const r = roundTrip(s);
    expect(r.tracks[1].staves[0].bars[0].voices[0].beats[0].notes.length).toBe(3);
  });
});

describe("afinación y cejilla", () => {
  const DROP_D = [64, 59, 55, 50, 45, 38];
  it("conservar alturas: suena igual y recoloca cuerda/traste", () => {
    const s = tex(SRC);
    const before = sounding(s);
    const res = retuneTrack(s.tracks[0], { tuning: DROP_D, capo: 2, keepPitches: true });
    expect(s.tracks[0].staves[0].tuning).toEqual(DROP_D);
    expect(s.tracks[0].staves[0].capo).toBe(2);
    expect(s.tracks[0].staves[0].stringTuning.name).toBe("Drop D (DADGBE)");
    expect(res.unplaced).toBe(0);
    expect(res.moved).toBeGreaterThan(0);
    expect(sounding(s)).toEqual(before);
    // Las notas de un acorde no comparten cuerda.
    const chord = s.tracks[0].staves[0].bars[0].voices[0].beats[0].notes.map((n) => n.string);
    expect(new Set(chord).size).toBe(chord.length);
    // Las ligadas siguen a su origen.
    const tied = s.tracks[0].staves[0].bars[0].voices[0].beats[2].notes[0];
    expect([tied.string, tied.fret]).toEqual([tied.tieOrigin!.string, tied.tieOrigin!.fret]);
    expect(sounding(roundTrip(s))).toEqual(before);
  });
  it("sin conservar: misma cuerda y traste, cambia el sonido", () => {
    const s = tex(SRC);
    const frets = s.tracks[0].staves[0].bars[0].voices[0].beats[1].notes.map((n) => [n.string, n.fret]);
    const before = sounding(s);
    retuneTrack(s.tracks[0], { tuning: DROP_D, capo: 1, keepPitches: false });
    expect(s.tracks[0].staves[0].bars[0].voices[0].beats[1].notes.map((n) => [n.string, n.fret])).toEqual(frets);
    // Cejilla 1: todo sube un semitono; la 6ª (Mi → Re) baja dos y sube uno.
    const after = sounding(s);
    expect(after[0]).toBe(before[0] + 1);
    expect(after[3]).toBe(before[3] - 1);
  });
  it("cambiar el nº de cuerdas recalcula siempre; lo que no cabe se cuenta", () => {
    const s = tex(SRC);
    const before = sounding(s);
    const res = retuneTrack(s.tracks[0], { tuning: [64, 59, 55, 50, 45, 40, 35], capo: 0, keepPitches: false });
    expect(res.unplaced).toBe(0);
    expect(sounding(s)).toEqual(before);
    // Un ukelele no llega a las notas graves de la guitarra.
    const s2 = tex(SRC);
    const preview = previewRetune(s2.tracks[0], { tuning: [69, 64, 60, 67], capo: 0, keepPitches: true }, settings);
    expect(preview.unplaced).toBeGreaterThan(0);
    expect(s2.tracks[0].staves[0].tuning).toEqual([64, 59, 55, 50, 45, 40]); // la vista previa no toca la pista
    retuneTrack(s2.tracks[0], { tuning: [69, 64, 60, 67], capo: 0, keepPitches: true });
    for (const b of s2.tracks[0].staves[0].bars)
      for (const bt of b.voices[0].beats) for (const n of bt.notes) expect(n.string).toBeLessThanOrEqual(4);
  });
});

describe("qué se ve", () => {
  it("no deja el pentagrama sin ninguna notación; tab solo en cuerda", () => {
    const s = tex(SRC);
    const piano = s.tracks[1].staves[0];
    expect(canToggleView(piano, "showTablature")).toBe("Solo en instrumentos de cuerda");
    expect(canToggleView(piano, "showStandardNotation")).not.toBe(true);
    expect(toggleView(piano, "showSlash")).toBe(true);
    expect(toggleView(piano, "showStandardNotation")).toBe(true);
    expect(toggleView(piano, "showSlash")).toBe(false);
    const gtr = s.tracks[0].staves[0];
    gtr.showStandardNotation = true;
    expect(toggleView(gtr, "showTablature")).toBe(true);
    expect(gtr.showTablature).toBe(false);
  });
});

describe("pista anterior / siguiente", () => {
  it("mismo compás en la vecina seleccionable", () => {
    const s = tex(SRC);
    s.addTrack(createEmptyTrack(s, { program: 40 }));
    const from = s.tracks[0].staves[0].bars[1].voices[0].beats[1];
    const next = neighborTrackBeat(s, from, 1, () => true)!;
    expect(next.voice.bar.staff.track.index).toBe(1);
    expect(next.voice.bar.index).toBe(1);
    expect(next.index).toBe(0);
    // Saltando la oculta o con candado.
    const skip = neighborTrackBeat(s, from, 1, (i) => i !== 1)!;
    expect(skip.voice.bar.staff.track.index).toBe(2);
    expect(neighborTrackBeat(s, from, -1, () => true)).toBeNull();
  });
});
