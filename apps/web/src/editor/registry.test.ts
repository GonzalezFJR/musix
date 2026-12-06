import { describe, expect, it } from "vitest";

import { availability, buildMenu, matchScore, paletteEntries } from "./registry";
import type { ActionContext, EditorAction, EditorSelection, EditorServices } from "./types";

function ctx(opts: { locked?: boolean; target?: ActionContext["target"]; beats?: unknown[] } = {}): ActionContext {
  const track = { index: 0, name: "Piano" } as unknown as EditorSelection["track"];
  const svc = {
    isLocked: (i: number) => !!opts.locked && i === 0,
    score: () => ({ tracks: [track] }),
    toast: () => {},
  } as unknown as EditorServices;
  const sel = {
    beat: {},
    note: null,
    string: 1,
    beats: (opts.beats ?? []) as EditorSelection["beats"],
    barIndex: 0,
    barRange: null,
    track,
    locked: !!opts.locked,
  } as unknown as EditorSelection;
  return { svc, sel, target: opts.target };
}
const act = (a: Partial<EditorAction> & Pick<EditorAction, "id">): EditorAction => ({
  label: a.id,
  effect: "none",
  run: () => {},
  ...a,
});

describe("availability", () => {
  it("el candado bloquea lo que cambia notas, no las anotaciones", () => {
    const c = ctx({ locked: true });
    expect(availability(act({ id: "n", effect: "notes" }), c)).toMatchObject({ visible: true, enabled: false });
    expect(availability(act({ id: "a", effect: "annotation" }), c).enabled).toBe(true);
    expect(availability(act({ id: "s", effect: "structure" }), c).enabled).toBe(true);
  });
  it("when: false oculta; texto desactiva con motivo", () => {
    expect(availability(act({ id: "x", when: () => false }), ctx()).visible).toBe(false);
    expect(availability(act({ id: "y", when: () => "porque no" }), ctx())).toEqual({
      visible: true,
      enabled: false,
      reason: "porque no",
    });
  });
});

describe("buildMenu", () => {
  const actions = [
    act({ id: "copy", menus: [{ target: "beat", section: "clipboard" }] }),
    act({ id: "fig.1", label: "Redonda", menus: [{ target: "beat", section: "edit", submenu: "Figura" }] }),
    act({ id: "fig.2", label: "Blanca", menus: [{ target: "beat", section: "edit", submenu: "Figura" }] }),
    act({ id: "del", menus: [{ target: "note", section: "edit", order: 90 }] }),
    act({ id: "hidden", menus: [{ target: "beat", section: "edit" }], when: () => false }),
    act({ id: "bar", menus: [{ target: "bar", section: "insert" }] }),
  ];
  it("una nota incluye lo del beat, en orden de bloques y con submenús", () => {
    const m = buildMenu(actions, ctx({ target: { kind: "note", clientX: 0, clientY: 0 } }));
    expect(m.map((n) => (n.kind === "separator" ? "|" : n.label))).toEqual(["del", "Figura", "|", "copy"]);
    const sub = m[1];
    expect(sub.kind === "submenu" && sub.items.map((i) => i.kind === "item" && i.label)).toEqual(["Redonda", "Blanca"]);
  });
  it("cada destino ve solo lo suyo", () => {
    const m = buildMenu(actions, ctx({ target: { kind: "bar", clientX: 0, clientY: 0 } }));
    expect(m.map((n) => n.kind === "item" && n.id)).toEqual(["bar"]);
  });
});

describe("paleta", () => {
  it("busca sin tildes y prioriza el comienzo", () => {
    expect(matchScore("compas", "Insertar compás después")).toBeGreaterThan(0);
    expect(matchScore("ins desp", "Insertar compás después")).toBeGreaterThan(matchScore("desp", "Insertar compás después"));
    expect(matchScore("xyz", "Insertar compás")).toBe(0);
  });
  it("el submenú da contexto a la etiqueta", () => {
    const e = paletteEntries([act({ id: "f", label: "Blanca", menus: [{ target: "beat", submenu: "Figura" }] })], ctx());
    expect(e[0].label).toBe("Figura: Blanca");
  });
});
