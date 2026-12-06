import { describe, expect, it } from "vitest";

import { note } from "../samples";
import { ariaLabel } from "./PianoView";

describe("aria-label del piano", () => {
  it("dice lo que suena por manos", () => {
    const notes = [note(64, { hand: "right" }), note(60, { hand: "right" }), note(48, { hand: "left" })];
    expect(ariaLabel(notes, "spanish")).toBe("Piano: Do4 y Mi4 (mano derecha), Do3 (mano izquierda)");
    expect(ariaLabel(notes, "american")).toBe("Piano: C4 y E4 (mano derecha), C3 (mano izquierda)");
  });
  it("silencio y notas sin mano", () => {
    expect(ariaLabel([], "spanish")).toBe("Piano: en silencio");
    expect(ariaLabel([note(67), note(60), note(64)], "spanish")).toBe("Piano: Do4, Mi4 y Sol4");
  });
});
