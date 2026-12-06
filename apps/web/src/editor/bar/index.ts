// Extensión «Compás» (P2). Acciones en ./actions.tsx, secciones del panel en
// ./sections.tsx y la lógica sobre el modelo en ./ops.ts.
import type { EditorExtension } from "../types";
import { barActions } from "./actions";
import { BarDurationSection, BarStructureSection } from "./sections";

export const barExtension: EditorExtension = {
  id: "bar",
  actions: barActions,
  sections: [
    { id: "bar.structure", tab: "bar", title: "Barras y repeticiones", order: 110, Component: BarStructureSection },
    { id: "bar.duration", tab: "bar", title: "Duración del compás", order: 120, Component: BarDurationSection },
  ],
};
