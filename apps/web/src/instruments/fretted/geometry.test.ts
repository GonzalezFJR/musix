import { describe, expect, it } from "vitest";

import { autoWindow, computeLayout, fretCoord, fretDistance, preferredSpan, stringGauge, type LayoutInput } from "./geometry";

const base: LayoutInput = {
  orientation: "horizontal",
  width: 1000,
  height: 190,
  strings: 6,
  view: "tab",
  leftHanded: false,
  size: "large",
  maxSpacing: 34,
  edge: 0.55,
  title: false,
};

describe("regla de 2^(1/12)", () => {
  it("el traste 12 está a mitad del tiro y cada traste es 1/17,817 del resto", () => {
    expect(fretDistance(0)).toBe(0);
    expect(fretDistance(12)).toBeCloseTo(0.5, 10);
    expect(fretDistance(24)).toBeCloseTo(0.75, 10);
    const rest = 1 - fretDistance(4);
    expect((fretDistance(5) - fretDistance(4)) / rest).toBeCloseTo(1 / 17.817, 4);
  });
  it("los trastes se estrechan hacia el cuerpo", () => {
    const L = computeLayout(base);
    const win = { lo: 0, hi: 12 };
    const w1 = fretCoord(L, win, 1) - fretCoord(L, win, 0);
    const w12 = fretCoord(L, win, 12) - fretCoord(L, win, 11);
    expect(w1 / w12).toBeCloseTo(Math.pow(2, 11 / 12), 6);
    expect(fretCoord(L, win, 0)).toBeCloseTo(L.a0);
    expect(fretCoord(L, win, 12)).toBeCloseTo(L.a1);
  });
});

describe("disposición", () => {
  it("horizontal tablatura: cuerda 1 arriba; jugador: abajo; zurdo: cejuela a la derecha", () => {
    const tab = computeLayout(base);
    expect(tab.strings[0]).toBeLessThan(tab.strings[5]);
    expect(tab.a0).toBeLessThan(tab.a1);
    const player = computeLayout({ ...base, view: "player" });
    expect(player.strings[0]).toBeGreaterThan(player.strings[5]);
    const lefty = computeLayout({ ...base, leftHanded: true });
    expect(lefty.a0).toBeGreaterThan(lefty.a1);
  });
  it("vertical: cejuela arriba, cuerda grave a la izquierda (espejo si zurdo)", () => {
    const v = computeLayout({ ...base, orientation: "vertical", width: 200, height: 640 });
    expect(v.a0).toBeLessThan(v.a1);
    expect(v.strings[5]).toBeLessThan(v.strings[0]);
    const vl = computeLayout({ ...base, orientation: "vertical", width: 200, height: 640, leftHanded: true });
    expect(vl.strings[5]).toBeGreaterThan(vl.strings[0]);
  });
  it("no se sale de la caja", () => {
    for (const [w, h, o] of [
      [1000, 190, "horizontal"],
      [360, 110, "horizontal"],
      [200, 640, "vertical"],
    ] as const) {
      const L = computeLayout({ ...base, width: w, height: h, orientation: o });
      const across = o === "horizontal" ? h : w;
      expect(L.b0).toBeGreaterThanOrEqual(0);
      expect(L.b1).toBeLessThanOrEqual(across);
      for (const s of L.strings) expect(s > L.b0 && s < L.b1).toBe(true);
    }
  });
  it("el ukelele no ocupa más que su separación máxima", () => {
    const L = computeLayout({ ...base, strings: 4, maxSpacing: 30 });
    expect(L.spacing).toBe(30);
  });
});

describe("ventana automática", () => {
  it("incluye la cejuela con notas bajas o al aire", () => {
    expect(autoWindow([0, 1, 3], null, 7, 22)).toEqual({ lo: 0, hi: 7 });
    expect(autoWindow([0, 12], null, 7, 22)).toEqual({ lo: 0, hi: 13 });
  });
  it("se centra en lo que suena arriba del mástil", () => {
    const w = autoWindow([12, 14], null, 7, 22);
    expect(w.lo).toBeLessThanOrEqual(11);
    expect(w.hi).toBeGreaterThanOrEqual(14);
    expect(w.hi - w.lo).toBe(7);
  });
  it("no se mueve mientras todo quepa (sin saltos)", () => {
    const prev = { lo: 8, hi: 15 };
    expect(autoWindow([10, 12], prev, 7, 22)).toBe(prev);
    expect(autoWindow([], prev, 7, 22)).toBe(prev);
    expect(autoWindow([17], prev, 7, 22)).not.toBe(prev);
  });
  it("no pasa del último traste y se ensancha si hace falta", () => {
    expect(autoWindow([21, 22], null, 7, 22)).toEqual({ lo: 15, hi: 22 });
    expect(autoWindow([3, 15], null, 5, 22)).toEqual({ lo: 2, hi: 16 });
  });
  it("cabe más trastes en una caja grande que en el móvil", () => {
    const big = preferredSpan(computeLayout(base), 22);
    const phone = preferredSpan(computeLayout({ ...base, width: 360, height: 110, size: "small" }), 22);
    expect(big).toBeGreaterThan(phone);
    expect(phone).toBeGreaterThanOrEqual(5);
  });
});

describe("calibres", () => {
  it("la 6ª de guitarra es unas 4,6 veces la 1ª", () => {
    const g = { refMidi: 64, refGauge: 0.01, perOctave: 2.14 };
    expect(stringGauge(40, g) / stringGauge(64, g)).toBeCloseTo(4.58, 1);
  });
});
