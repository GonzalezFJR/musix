import { describe, expect, it } from "vitest";

import type { SequenceStep } from "../types";
import { fingeringCode, fingeringFor, recorderRange, whistleRange, type Fingering } from "./fingerings";
import { autoOctaveShift, octaveBadge, resolveOctaveShift } from "./range";
import { describeFingering, topNote } from "./WindView";

const code = (f: Fingering | null) => (f ? fingeringCode(f) : null);
const soprano = { size: "soprano", fingering: "baroque" } as const;
const sopranoDe = { size: "soprano", fingering: "german" } as const;

describe("flauta dulce · barroca (Dolmetsch)", () => {
  it("escala de Do mayor en la soprano (C5–D7)", () => {
    const scale: [number, string][] = [
      [72, "x xxxxxxx"], // Do5
      [74, "x xxxxxxo"], // Re5
      [76, "x xxxxxoo"], // Mi5
      [77, "x xxxxoxx"], // Fa5 (horquilla)
      [79, "x xxxoooo"], // Sol5
      [81, "x xxooooo"], // La5
      [83, "x xoooooo"], // Si5
      [84, "x oxooooo"], // Do6
      [86, "o oxooooo"], // Re6
      [88, "p xxxxxoo"], // Mi6
      [89, "p xxxxoxo"], // Fa6
      [91, "p xxxoooo"], // Sol6
      [93, "p xxooooo"], // La6
      [95, "p xxoxxoo"], // Si6
      [96, "p xooxxoo"], // Do7
      [98, "p xoxxoxx"], // Re7
    ];
    for (const [midi, want] of scale) expect(code(fingeringFor(midi, "recorder", soprano)), String(midi)).toBe(want);
  });

  it("alteraciones con medio agujero y horquillas", () => {
    expect(code(fingeringFor(73, "recorder", soprano))).toBe("x xxxxxxh"); // Do#5: un orificio del 7
    expect(code(fingeringFor(75, "recorder", soprano))).toBe("x xxxxxho"); // Re#5: un orificio del 6
    expect(code(fingeringFor(78, "recorder", soprano))).toBe("x xxxoxxo"); // Fa#5
    expect(code(fingeringFor(80, "recorder", soprano))).toBe("x xxoxxho"); // Sol#5
    expect(code(fingeringFor(82, "recorder", soprano))).toBe("x xoxxooo"); // Sib5
    expect(code(fingeringFor(85, "recorder", soprano))).toBe("o xxooooo"); // Do#6
    expect(code(fingeringFor(87, "recorder", soprano))).toBe("o oxxxxxo"); // Re#6
    const cs7 = fingeringFor(97, "recorder", soprano)!;
    expect(code(cs7)).toBe("p xoxxoxx");
    expect(cs7.bell).toBe(true); // Do#7 con la campana tapada
  });

  it("registro y pulgar", () => {
    expect(fingeringFor(72, "recorder", soprano)!.octave).toBe(1);
    expect(fingeringFor(86, "recorder", soprano)!.octave).toBe(2);
    expect(fingeringFor(88, "recorder", soprano)!.thumb).toBe(0.5); // pinzado
    expect(fingeringFor(98, "recorder", soprano)!.octave).toBe(3);
  });

  it("fuera de rango → null", () => {
    expect(fingeringFor(71, "recorder", soprano)).toBeNull();
    expect(fingeringFor(99, "recorder", soprano)).toBeNull();
  });

  it("los tamaños en Fa trasladan la tabla", () => {
    expect(recorderRange({ size: "alto" })).toEqual({ low: 65, high: 91 }); // F4–G6
    expect(recorderRange({ size: "tenor" })).toEqual({ low: 60, high: 86 }); // C4–D6
    expect(recorderRange({ size: "sopranino" })).toEqual({ low: 77, high: 103 }); // F5–G7
    expect(recorderRange({ size: "bass" })).toEqual({ low: 53, high: 79 }); // F3–G5
    const alto = { size: "alto", fingering: "baroque" } as const;
    expect(code(fingeringFor(65, "recorder", alto))).toBe("x xxxxxxx"); // Fa4
    expect(code(fingeringFor(70, "recorder", alto))).toBe("x xxxxoxx"); // Sib4 (horquilla)
    expect(code(fingeringFor(72, "recorder", alto))).toBe("x xxxoooo"); // Do5
    expect(fingeringFor(64, "recorder", alto)).toBeNull();
  });
});

describe("flauta dulce · alemana (Yamaha)", () => {
  it("Fa sin horquilla y diferencias conocidas", () => {
    expect(code(fingeringFor(77, "recorder", sopranoDe))).toBe("x xxxxooo"); // Fa5
    expect(code(fingeringFor(78, "recorder", sopranoDe))).toBe("x xxxoxxx"); // Fa#5
    expect(code(fingeringFor(89, "recorder", sopranoDe))).toBe("p xxxxooo"); // Fa6
    expect(code(fingeringFor(90, "recorder", sopranoDe))).toBe("p xxxoxox"); // Fa#6
    expect(code(fingeringFor(92, "recorder", sopranoDe))).toBe("p xxxoxxx"); // Sol#6
    expect(code(fingeringFor(98, "recorder", sopranoDe))).toBe("p xoxxoxo"); // Re7
  });
  it("el resto coincide con la barroca", () => {
    for (const m of [72, 73, 74, 75, 76, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 91, 93, 94, 95, 96])
      expect(code(fingeringFor(m, "recorder", sopranoDe)), String(m)).toBe(code(fingeringFor(m, "recorder", soprano)));
    expect(fingeringFor(97, "recorder", sopranoDe)!.bell).toBeUndefined();
  });
});

describe("tin whistle", () => {
  const D = { key: "D" } as const;
  it("escala de Re en dos octavas", () => {
    const first = ["xxxxxx", "xxxxxo", "xxxxoo", "xxxooo", "xxoooo", "xooooo", "oooooo"];
    [74, 76, 78, 79, 81, 83, 85].forEach((m, i) => {
      const f = fingeringFor(m, "whistle", D)!;
      expect(code(f), String(m)).toBe(first[i]);
      expect(f.breath).toBeUndefined();
      const up = fingeringFor(m + 12, "whistle", D)!;
      expect(code(up), String(m + 12)).toBe(first[i]);
      expect(up.breath).toBe("strong");
      expect(up.octave).toBe(2);
    });
  });
  it("Do natural en horquilla (alternativa: medio agujero) y alteraciones", () => {
    const c = fingeringFor(84, "whistle", D)!;
    expect(code(c)).toBe("oxxooo");
    expect(c.alternative?.holes).toEqual([0.5, 0, 0, 0, 0, 0]);
    expect(code(fingeringFor(75, "whistle", D))).toBe("xxxxxh"); // Re#
    expect(code(fingeringFor(77, "whistle", D))).toBe("xxxxho"); // Fa natural
    expect(code(fingeringFor(80, "whistle", D))).toBe("xxhooo"); // Sol#
    expect(code(fingeringFor(82, "whistle", D))).toBe("xhoooo"); // Sib
  });
  it("Re agudo de la 3ª octava y fuera de rango", () => {
    const top = fingeringFor(98, "whistle", D)!;
    expect(top.octave).toBe(3);
    expect(top.breath).toBe("veryStrong");
    expect(fingeringFor(73, "whistle", D)).toBeNull();
    expect(fingeringFor(99, "whistle", D)).toBeNull();
  });
  it("afinaciones", () => {
    expect(whistleRange({ key: "D" })).toEqual({ low: 74, high: 98 });
    expect(whistleRange({ key: "C" }).low).toBe(72);
    expect(whistleRange({ key: "Bb" }).low).toBe(70);
    expect(whistleRange({ key: "Eb" }).low).toBe(75);
    expect(whistleRange({ key: "F" }).low).toBe(77);
    expect(whistleRange({ key: "G" }).low).toBe(79);
    expect(whistleRange({ key: "lowD" }).low).toBe(62);
    expect(code(fingeringFor(62, "whistle", { key: "lowD" }))).toBe("xxxxxx");
    expect(code(fingeringFor(77, "whistle", { key: "C" }))).toBe("xxxooo"); // Fa en el whistle en Do
  });
});

describe("ajuste de octava", () => {
  const seq = (midis: number[]): SequenceStep[] => midis.map((m, i) => ({ attack: i + 1, bar: 0, notes: [{ midi: m, source: 0 }] }));
  const soprano = recorderRange({ size: "soprano" }); // 72–98

  it("deja la melodía si ya cabe", () => {
    expect(autoOctaveShift(seq([72, 74, 76, 79]), soprano)).toBe(0);
  });
  it("sube una octava una melodía escrita en Do4", () => {
    expect(autoOctaveShift(seq([60, 62, 64, 65, 67, 69, 71, 72]), soprano)).toBe(1);
  });
  it("sube dos octavas una línea de bajo", () => {
    expect(autoOctaveShift(seq([48, 50, 52, 55]), soprano)).toBe(2);
  });
  it("baja una octava si es demasiado aguda", () => {
    expect(autoOctaveShift(seq([100, 102, 105]), soprano)).toBe(-1);
  });
  it("empate → menor |k|", () => {
    // k = 0 deja dentro 80; k = −1, 87; k = +1, 92: todos dejan una → gana 0.
    expect(autoOctaveShift(seq([80, 99]), soprano)).toBe(0);
    // ±1 empatan (una dentro cada uno) y ganan a 0: decide la cercanía al centro (85).
    expect(autoOctaveShift(seq([71, 100]), soprano)).toBe(-1); // −1: 59, 88 (media 73,5) · +1: 83, 112 (media 97,5)
  });
  it("cuenta solo la nota más aguda de cada paso", () => {
    const chords: SequenceStep[] = [{ attack: 1, bar: 0, notes: [{ midi: 48, source: 0 }, { midi: 74, source: 0 }] }];
    expect(autoOctaveShift(chords, soprano)).toBe(0);
  });
  it("memoiza por objeto secuencia y rango", () => {
    const s = seq([60, 62]);
    expect(autoOctaveShift(s, soprano)).toBe(1);
    expect(autoOctaveShift(s, soprano)).toBe(1);
    expect(autoOctaveShift(s, recorderRange({ size: "tenor" }))).toBe(0);
  });
  it("vacía → 0; un número se respeta", () => {
    expect(autoOctaveShift([], soprano)).toBe(0);
    expect(resolveOctaveShift(-1, seq([72]), soprano)).toBe(-1);
    expect(resolveOctaveShift(7, seq([72]), soprano)).toBe(2);
    expect(resolveOctaveShift("auto", seq([60]), soprano)).toBe(1);
  });
  it("insignias", () => {
    expect(octaveBadge(0)).toBeNull();
    expect(octaveBadge(1)).toBe("8va");
    expect(octaveBadge(-1)).toBe("8vb");
    expect(octaveBadge(2)).toBe("15ma");
  });
});

describe("vista (funciones puras)", () => {
  it("toma la nota más aguda que no esté apagada", () => {
    const n = (midi: number, dead = false) => ({ midi, source: 0, color: "#fff", attack: midi, tied: false, dead, ghost: false });
    expect(topNote([n(60), n(79), n(84, true)])?.midi).toBe(79);
    expect(topNote([])).toBeNull();
  });
  it("describe la digitación para lectores de pantalla", () => {
    expect(describeFingering(fingeringFor(74, "recorder", soprano)!)).toBe("pulgar tapado, agujeros 1–6 tapados");
    expect(describeFingering(fingeringFor(95, "recorder", soprano)!)).toBe("pulgar pinzado, agujeros 1, 2, 4 y 5 tapados");
    expect(describeFingering(fingeringFor(85, "whistle", { key: "D" })!)).toBe("todos los agujeros abiertos");
    expect(describeFingering(fingeringFor(87, "whistle", { key: "D" })!)).toBe("agujeros 1–5 tapados, medio 6, soplar más fuerte");
  });
});
