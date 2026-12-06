import * as alphaTab from "@coderline/alphatab";
import { describe, expect, it } from "vitest";

import { coreExtension } from "../core";
import { availability, buildMenu, type MenuNode } from "../registry";
import type { ActionContext, Beat, EditorSelection, EditorServices, Note, Score } from "../types";
import { noteActions } from "./actions";

const M = alphaTab.model;
const settings = new alphaTab.Settings();
function tex(src: string): Score {
  const imp = new alphaTab.importer.AlphaTexImporter();
  imp.initFromString(src, settings);
  return imp.readScore();
}

/** Servicios mínimos: aplican sobre la selección como el visor y cuentan los commits. */
function fakeSvc(score: Score, getSel: () => EditorSelection, locked = false) {
  const log = { snapshots: 0, commits: 0 };
  const beatsOf = () => (getSel().beats.length > 1 ? getSel().beats : getSel().beat ? [getSel().beat!] : []);
  const svc = {
    score: () => score,
    isLocked: () => locked,
    snapshot: () => log.snapshots++,
    commit: () => {
      score.finish(settings);
      log.commits++;
    },
    toast: () => {},
    ops: {
      setDynamics: (v: number) => beatsOf().forEach((b) => (b.dynamics = v as alphaTab.model.DynamicValue)),
      applyToBeats: (fn: (b: Beat) => void) => {
        if (locked) return;
        log.snapshots++;
        beatsOf().forEach(fn);
        score.finish(settings);
      },
      applyToNotes: (fn: (n: Note) => void, o?: { scope?: "beat" | "note" }) => {
        if (locked) return;
        const s = getSel();
        const ns =
          s.beats.length > 1 ? s.beats.flatMap((b) => b.notes) : o?.scope === "note" && s.note ? [s.note] : s.beat?.notes ?? [];
        log.snapshots++;
        ns.forEach(fn);
        score.finish(settings);
      },
    },
  } as unknown as EditorServices;
  return { svc, log };
}

function setup(src: string, locked = false) {
  const score = tex(src);
  const beat = score.tracks[0].staves[0].bars[0].voices[0].beats[0];
  const sel: EditorSelection = {
    beat,
    note: beat.notes[0] ?? null,
    string: beat.notes[0]?.string ?? 1,
    beats: [],
    barIndex: 0,
    barRange: null,
    track: score.tracks[0],
    locked,
  };
  const { svc, log } = fakeSvc(score, () => sel, locked);
  const actions = [...coreExtension.actions!(svc), ...noteActions(svc)];
  const byId = new Map(actions.map((a) => [a.id, a]));
  const c: ActionContext = { svc, sel, target: { kind: "note", note: sel.note, beat, clientX: 0, clientY: 0, trackIndex: 0 } };
  return { score, beat, sel, svc, log, actions, byId, c };
}
const PIANO = '\\track "Piano" \\instrument piano\n C#4.4 D4 E4 F4';
const GUITAR = '\\track "Guitarra" \\instrument 25 \\tuning (E4 B3 G3 D3 A2 E2)\n 3.3.4 5.2.4 7.1.4 0.6.4';

const labels = (nodes: MenuNode[]) => nodes.map((n) => (n.kind === "separator" ? "|" : n.label));
const submenu = (nodes: MenuNode[], label: string) => {
  const s = nodes.find((n) => n.kind === "submenu" && n.label === label);
  return s && s.kind === "submenu" ? labels(s.items) : null;
};

describe("noteActions", () => {
  it("ids únicos con prefijo de área", () => {
    const { actions } = setup(PIANO);
    const ids = actions.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(noteActions(setup(PIANO).svc).every((a) => a.id.startsWith("note."))).toBe(true);
  });

  it("menú de una nota de piano: sin efectos de cuerda, con pedal; ppp y fff en Dinámica", () => {
    const { actions, c } = setup(PIANO);
    const menu = buildMenu(actions, c);
    expect(submenu(menu, "Efectos")).toBeNull();
    expect(submenu(menu, "Armónico")).toBeNull();
    expect(submenu(menu, "Pedal")).toEqual(["Pisar el pedal aquí", "Soltar el pedal aquí"]);
    const dyn = submenu(menu, "Dinámica")!;
    expect(dyn[0]).toBe("ppp");
    expect(dyn[dyn.length - 1]).toBe("fff");
    expect(submenu(menu, "Figura")).toContain("Garrapatea");
    expect(submenu(menu, "Digitación (mano izquierda)")).toEqual([
      "1 (pulgar)",
      "2 (índice)",
      "3 (medio)",
      "4 (anular)",
      "5 (meñique)",
    ]);
    expect(labels(menu)).toContain("Enarmonía: Do♯ → Re♭");
  });

  it("menú de una nota de guitarra: efectos de cuerda y armónicos, sin pedal", () => {
    const { actions, c } = setup(GUITAR);
    const menu = buildMenu(actions, c);
    expect(submenu(menu, "Efectos")).toContain("Dejar sonar");
    expect(submenu(menu, "Armónico")).toContain("Natural");
    expect(submenu(menu, "Pedal")).toBeNull();
  });

  it("alteración imposible: desactivada con motivo", () => {
    const { byId, score, sel, c } = setup(PIANO);
    const d = score.tracks[0].staves[0].bars[0].voices[0].beats[1]; // Re
    sel.beat = d;
    sel.note = d.notes[0];
    const av = availability(byId.get("note.accidental.sharp")!, c);
    expect(av).toMatchObject({ visible: true, enabled: false });
    expect(av.reason).toContain("Re");
    expect(availability(byId.get("note.accidental.doubleSharp")!, c).enabled).toBe(true); // Do𝄪
  });

  it("on/off: segunda vez quita; checked refleja el modelo", () => {
    const { byId, c, beat } = setup(GUITAR);
    const a = byId.get("note.letRing")!;
    a.run(c);
    expect(beat.notes[0].isLetRing).toBe(true);
    expect(a.checked!(c)).toBe(true);
    a.run(c);
    expect(beat.notes[0].isLetRing).toBe(false);
    const t = byId.get("note.tuplet.5")!;
    t.run(c);
    expect([beat.tupletNumerator, beat.tupletDenominator]).toEqual([5, 4]);
  });

  it("con candado: los efectos se bloquean, la digitación (anotación) no", () => {
    const { byId, c, beat, log } = setup(GUITAR, true);
    expect(availability(byId.get("note.ghost")!, c).enabled).toBe(false);
    const f = byId.get("note.finger.left.middle")!;
    expect(availability(f, c).enabled).toBe(true);
    f.run(c);
    expect(beat.notes[0].leftHandFinger).toBe(M.Fingers.MiddleFinger);
    expect(log.commits).toBe(1);
  });

  it("pedal: pisar y soltar con un punto de deshacer cada vez", () => {
    const { byId, c, score, log } = setup(PIANO);
    score.finish(settings);
    byId.get("note.pedal.down")!.run(c);
    expect(byId.get("note.pedal.down")!.checked!(c)).toBe(true);
    byId.get("note.pedal.down")!.run(c);
    expect(byId.get("note.pedal.down")!.checked!(c)).toBe(false);
    expect(log.snapshots).toBe(2);
  });
});
