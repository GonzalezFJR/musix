// P1 «Pista»: organizar pistas (añadir, duplicar, eliminar, mover), afinación y cejilla,
// qué se ve (pentagrama, tablatura, barras) y pista anterior/siguiente.
// Ver docs/PLAN-EDITOR.md, secciones 2 y 4.
import type { ActionContext, EditorAction, EditorExtension } from "../types";
import { confirmDelete, duplicate, goNeighbor, move, openAddTrack, openTuning, setView } from "./commands";
import { VIEW_FLAGS, canToggleView, isStringTrack } from "./ops";
import { OrganizeSection, TuningSection, ViewSection } from "./sections";

/** Pista sobre la que actúa la acción: la del clic derecho o la de la selección. */
const trackOf = (c: ActionContext) => c.target?.trackIndex ?? c.sel.track?.index ?? null;
const hasTrack = (c: ActionContext) => trackOf(c) != null;

export const trackExtension: EditorExtension = {
  id: "track",
  actions: (svc): EditorAction[] => {
    const track = (c: ActionContext) => {
      const i = trackOf(c);
      return i != null ? (svc.score()?.tracks[i] ?? null) : null;
    };
    const count = () => svc.score()?.tracks.length ?? 0;
    return [
      // ── Organizar ──────────────────────────────────────────────
      {
        id: "track.add",
        label: (c) => (c.target?.kind === "trackName" ? "Añadir pista debajo…" : "Añadir pista…"),
        keywords: "nueva pista instrumento crear",
        icon: "plus",
        effect: "track",
        menus: [
          { target: "trackName", section: "organize", order: 1 },
          { target: "page", section: "insert", order: 2 },
        ],
        when: () => !!svc.score(),
        run: (c) => openAddTrack(svc, c.target?.kind === "page" ? null : trackOf(c)),
      },
      {
        id: "track.duplicate",
        label: "Duplicar pista",
        keywords: "copiar clonar",
        effect: "track",
        menus: [{ target: "trackName", section: "organize", order: 2 }],
        when: hasTrack,
        run: (c) => duplicate(svc, trackOf(c)!),
      },
      {
        id: "track.moveUp",
        label: "Mover pista arriba",
        keywords: "subir orden reordenar",
        effect: "track",
        menus: [{ target: "trackName", section: "organize", order: 3 }],
        when: (c) => (hasTrack(c) ? trackOf(c)! > 0 || "Ya es la primera" : false),
        run: (c) => move(svc, trackOf(c)!, -1),
      },
      {
        id: "track.moveDown",
        label: "Mover pista abajo",
        keywords: "bajar orden reordenar",
        effect: "track",
        menus: [{ target: "trackName", section: "organize", order: 4 }],
        when: (c) => (hasTrack(c) ? trackOf(c)! < count() - 1 || "Ya es la última" : false),
        run: (c) => move(svc, trackOf(c)!, 1),
      },
      {
        id: "track.delete",
        label: "Eliminar pista…",
        keywords: "borrar quitar",
        icon: "trash",
        // Con candado no se borra: se perderían sus notas.
        effect: "notes",
        menus: [{ target: "trackName", section: "organize", order: 9 }],
        when: (c) => (hasTrack(c) ? count() > 1 || "Es la única pista" : false),
        run: (c) => confirmDelete(svc, trackOf(c)!),
      },
      // ── Afinación y cejilla ────────────────────────────────────
      {
        id: "track.tuning",
        label: "Afinación y cejilla…",
        keywords: "afinar cuerdas capo cejilla drop",
        effect: "notes",
        menus: [{ target: "trackName", section: "track", order: 3 }],
        when: (c) => isStringTrack(track(c)),
        run: (c) => openTuning(svc, trackOf(c)!),
      },
      // ── Qué se ve ──────────────────────────────────────────────
      ...VIEW_FLAGS.map(
        (f): EditorAction => ({
          id: `track.view.${f.flag.replace(/^show/, "").toLowerCase()}`,
          label: f.label,
          keywords: `ver mostrar ocultar ${f.desc}`,
          effect: "none",
          menus: [{ target: "trackName", section: "view", submenu: "Mostrar", order: 10 }],
          when: (c) => {
            const t = track(c);
            if (!t) return false;
            if (f.flag === "showTablature" && !t.staves.some((s) => s.isStringed)) return false;
            const why = t.staves.map((s) => canToggleView(s, f.flag)).find((r) => r !== true);
            return t.staves.some((s) => canToggleView(s, f.flag) === true) || (why ?? false);
          },
          checked: (c) => !!track(c)?.staves[0]?.[f.flag],
          run: (c) => setView(svc, track(c)!.staves, f.flag),
        }),
      ),
      // ── Navegación ─────────────────────────────────────────────
      {
        id: "track.prev",
        label: "Pista anterior",
        keywords: "subir ir pista arriba",
        shortcut: "Ctrl+↑",
        effect: "none",
        when: (c) => (c.sel.beat ? true : "Selecciona una nota o posición"),
        run: (c) => goNeighbor(svc, c.sel.beat!, -1),
      },
      {
        id: "track.next",
        label: "Pista siguiente",
        keywords: "bajar ir pista abajo",
        shortcut: "Ctrl+↓",
        effect: "none",
        when: (c) => (c.sel.beat ? true : "Selecciona una nota o posición"),
        run: (c) => goNeighbor(svc, c.sel.beat!, 1),
      },
    ];
  },
  sections: [
    { id: "track.organize", tab: "track", title: "Organizar", order: 110, Component: OrganizeSection },
    {
      id: "track.tuning",
      tab: "track",
      title: "Afinación y cejilla",
      order: 120,
      Component: TuningSection,
      when: (sel) => !sel.track || isStringTrack(sel.track),
    },
    { id: "track.view", tab: "track", title: "Qué se ve", order: 130, Component: ViewSection },
  ],
};
