import { describe, expect, it } from "vitest";

import {
  expandRange,
  followWindow,
  MIN_WHITE,
  PIANO_HIGH,
  PIANO_LOW,
  pianoRange,
  planKeyboard,
  whiteCount,
  whiteMidi,
  whitesBelow,
} from "./range";

const auto = { range: "auto" as const, low: 48, high: 84 };

describe("índices de blancas", () => {
  it("cuenta blancas y vuelve a MIDI", () => {
    expect(whitesBelow(60)).toBe(35); // Do4
    expect(whiteMidi(35)).toBe(60);
    expect(whiteMidi(whitesBelow(71))).toBe(71); // Si4
    // Do#4 queda en la frontera entre Do4 (35) y Re4 (36).
    expect(whitesBelow(61)).toBe(36);
    expect(whiteCount({ low: PIANO_LOW, high: PIANO_HIGH })).toBe(52);
    expect(whiteCount({ low: 48, high: 72 })).toBe(15);
  });
});

describe("pianoRange", () => {
  it("88 teclas en modo completo", () => {
    expect(pianoRange({ ...auto, range: "full" }, { min: 60, max: 62 })).toEqual({ low: 21, high: 108 });
  });

  it("automático: ajusta a Do por abajo y por arriba", () => {
    // Do3 … Sol5 → Do3 … Do6
    expect(pianoRange(auto, { min: 48, max: 79 })).toEqual({ low: 48, high: 84 });
    // Mi2 … Do5: el Do de arriba ya es Do
    expect(pianoRange(auto, { min: 40, max: 72 })).toEqual({ low: 36, high: 72 });
  });

  it("automático: mínimo dos octavas", () => {
    const r = pianoRange(auto, { min: 60, max: 64 });
    expect(r.high - r.low).toBeGreaterThanOrEqual(24);
    expect(r.low % 12).toBe(0);
    expect(r.low).toBeLessThanOrEqual(60);
    expect(r.high).toBeGreaterThanOrEqual(64);
  });

  it("automático: no se sale de La0–Do8", () => {
    const grave = pianoRange(auto, { min: 21, max: 23 });
    expect(grave.low).toBe(21);
    expect(grave.high - grave.low).toBeGreaterThanOrEqual(24);
    const agudo = pianoRange(auto, { min: 105, max: 108 });
    expect(agudo.high).toBe(108);
    expect(agudo.high - agudo.low).toBeGreaterThanOrEqual(24);
    const fuera = pianoRange(auto, { min: 10, max: 120 });
    expect(fuera).toEqual({ low: 21, high: 108 });
  });

  it("automático sin notas: Do3–Do6", () => {
    expect(pianoRange(auto, null)).toEqual({ low: 48, high: 84 });
  });

  it("manual: ordena, limita y termina en teclas blancas", () => {
    expect(pianoRange({ range: "manual", low: 72, high: 48 }, null)).toEqual({ low: 48, high: 72 });
    expect(pianoRange({ range: "manual", low: 49, high: 70 }, null)).toEqual({ low: 48, high: 71 });
    expect(pianoRange({ range: "manual", low: 0, high: 200 }, null)).toEqual({ low: 21, high: 108 });
    // Un rango ridículo se amplía a una octava.
    const r = pianoRange({ range: "manual", low: 60, high: 61 }, null);
    expect(r.high - r.low).toBeGreaterThanOrEqual(11);
  });
});

describe("expandRange y planKeyboard", () => {
  it("amplía por octavas sin salirse", () => {
    const r = expandRange({ low: 48, high: 72 }, 30);
    expect(whiteCount(r)).toBeGreaterThanOrEqual(29);
    expect(r.low).toBeGreaterThanOrEqual(PIANO_LOW);
    expect(r.high).toBeLessThanOrEqual(PIANO_HIGH);
    expect(expandRange({ low: 48, high: 72 }, 999)).toEqual({ low: 21, high: 108 });
  });

  it("en pantalla ancha, el automático gana teclas en vez de engordarlas", () => {
    const p = planKeyboard({ low: 48, high: 72 }, "auto", 1000, 150);
    expect(p.windowWhites).toBeNull();
    expect(whiteCount(p.extent)).toBeGreaterThan(15);
    expect(p.whiteWidth).toBeLessThanOrEqual(150 / 4.2 + 0.01);
  });

  it("88 teclas en móvil: ventana en vez de comprimir", () => {
    const p = planKeyboard({ low: 21, high: 108 }, "full", 360, 84);
    expect(p.windowWhites).not.toBeNull();
    expect(p.whiteWidth).toBeGreaterThanOrEqual(MIN_WHITE);
    expect(p.whiteWidth * p.windowWhites!).toBeCloseTo(360);
  });

  it("88 teclas en grande: se ven todas", () => {
    const p = planKeyboard({ low: 21, high: 108 }, "full", 1000, 150);
    expect(p.windowWhites).toBeNull();
    expect(p.whiteWidth * 52).toBeCloseTo(1000);
  });

  it("manual: nunca ventana; centra si sobra sitio", () => {
    const p = planKeyboard({ low: 60, high: 72 }, "manual", 1000, 150);
    expect(p.windowWhites).toBeNull();
    expect(p.offsetX).toBeGreaterThan(0);
    const q = planKeyboard({ low: 21, high: 108 }, "manual", 360, 84);
    expect(q.windowWhites).toBeNull();
  });
});

describe("followWindow", () => {
  const full = { low: 21, high: 108 };
  const first = whitesBelow(21);
  const last = whitesBelow(108);

  it("se centra en lo que suena", () => {
    const s = followWindow(full, 14, [60, 64, 67], null, 60);
    expect(s).toBeLessThanOrEqual(whitesBelow(60));
    expect(s + 13).toBeGreaterThanOrEqual(whitesBelow(67));
  });

  it("no se mueve si todo se ve", () => {
    const s = followWindow(full, 14, [60], null, 60);
    expect(followWindow(full, 14, [62, 64], s, 60)).toBe(s);
  });

  it("se mueve si una nota queda fuera o pegada al borde", () => {
    const s = followWindow(full, 14, [60], null, 60);
    const t = followWindow(full, 14, [84], s, 60);
    expect(t).toBeGreaterThan(s);
    expect(t + 13).toBeGreaterThanOrEqual(whitesBelow(84));
  });

  it("sin notas se queda donde estaba", () => {
    expect(followWindow(full, 14, [], 40, 60)).toBe(40);
  });

  it("no se sale del teclado", () => {
    expect(followWindow(full, 14, [21], null, 60)).toBe(first);
    expect(followWindow(full, 14, [108], null, 60)).toBe(last - 13);
    expect(followWindow(full, 14, [], 9999, 60)).toBe(last - 13);
  });

  it("las negras cuentan con sus dos blancas vecinas", () => {
    const s = followWindow(full, 10, [61], null, 61);
    expect(s).toBeLessThanOrEqual(whitesBelow(60));
    expect(s + 9).toBeGreaterThanOrEqual(whitesBelow(62));
  });
});
