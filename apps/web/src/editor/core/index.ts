// Acciones que ya existían en el visor, registradas para el clic derecho y la paleta.
// Las nuevas de cada área viven en su propia extensión (editor/<área>/).
import * as alphaTab from "@coderline/alphatab";

import type { ActionContext, EditorAction, EditorExtension } from "../types";

const D = alphaTab.model.Duration;
const FIGURES: { label: string; value: alphaTab.model.Duration; key: string }[] = [
  { label: "Redonda", value: D.Whole, key: "1" },
  { label: "Blanca", value: D.Half, key: "2" },
  { label: "Negra", value: D.Quarter, key: "4" },
  { label: "Corchea", value: D.Eighth, key: "8" },
  { label: "Semicorchea", value: D.Sixteenth, key: "16" },
  { label: "Fusa", value: D.ThirtySecond, key: "32" },
];
const DYNAMICS = [
  { label: "pp", value: 1 },
  { label: "p", value: 2 },
  { label: "mp", value: 3 },
  { label: "mf", value: 4 },
  { label: "f", value: 5 },
  { label: "ff", value: 6 },
];

const hasBeat = (c: ActionContext) => (c.sel.beat ? true : "Selecciona una nota o posición");
const hasNote = (c: ActionContext) => !!c.sel.note;
const trackOf = (c: ActionContext) => c.target?.trackIndex ?? c.sel.track?.index ?? null;
const trackName = (c: ActionContext) => {
  const i = trackOf(c);
  const t = i != null ? c.svc.score()?.tracks[i] : null;
  return t ? t.name || `Pista ${t.index + 1}` : "la pista";
};

export const coreExtension: EditorExtension = {
  id: "core",
  actions: (svc): EditorAction[] => [
    // ── Nota / posición ────────────────────────────────────────────
    ...FIGURES.map(
      (f): EditorAction => ({
        id: `note.figure.${f.key}`,
        label: f.label,
        keywords: `figura duración ${f.key}`,
        effect: "notes",
        menus: [{ target: "beat", section: "edit", submenu: "Figura", order: 5 }],
        when: hasBeat,
        checked: (c) => c.sel.beat?.duration === f.value,
        run: () => svc.ops.setDuration(f.value),
      }),
    ),
    {
      id: "note.dot",
      label: "Puntillo",
      shortcut: ".",
      effect: "notes",
      menus: [{ target: "beat", section: "edit", order: 10 }],
      when: hasBeat,
      checked: (c) => (c.sel.beat?.dots ?? 0) > 0,
      run: () => svc.ops.toggleDot(),
    },
    {
      id: "note.triplet",
      label: "Tresillo",
      effect: "notes",
      menus: [{ target: "beat", section: "edit", order: 11 }],
      when: hasBeat,
      checked: (c) => c.sel.beat?.tupletNumerator === 3,
      run: () => svc.ops.toggleTriplet(),
    },
    {
      id: "note.tie",
      label: "Ligadura de unión",
      keywords: "ligar",
      effect: "notes",
      menus: [{ target: "note", section: "edit", order: 12 }],
      when: hasNote,
      checked: (c) => !!c.sel.note?.isTieOrigin,
      run: () => svc.ops.toggleTie(),
    },
    {
      id: "note.place",
      label: "Colocar nota aquí",
      shortcut: "Enter",
      effect: "notes",
      menus: [{ target: "beat", section: "edit", order: 1 }],
      when: (c) => (c.sel.beat ? !c.sel.note : false),
      run: () => svc.ops.placeNote(),
    },
    {
      id: "note.delete",
      label: "Borrar nota",
      shortcut: "Supr",
      effect: "notes",
      menus: [{ target: "note", section: "edit", order: 90 }],
      when: hasNote,
      run: () => svc.ops.deleteAtCursor(),
    },
    ...DYNAMICS.map(
      (d): EditorAction => ({
        id: `note.dynamics.${d.label}`,
        label: d.label,
        keywords: "dinámica volumen intensidad",
        effect: "notes",
        menus: [
          { target: "beat", section: "notation", submenu: "Dinámica" },
          { target: "selection", section: "notation", submenu: "Dinámica" },
        ],
        when: hasBeat,
        checked: (c) => c.sel.beat?.dynamics === d.value,
        run: () => svc.ops.setDynamics(d.value),
      }),
    ),
    // ── Anotaciones (permitidas con candado) ───────────────────────
    {
      id: "annot.chord",
      label: "Acorde…",
      effect: "annotation",
      menus: [{ target: "beat", section: "annotate", order: 1 }],
      when: hasBeat,
      run: () => svc.ops.openChord(),
    },
    {
      id: "annot.text",
      label: "Texto…",
      effect: "annotation",
      menus: [{ target: "beat", section: "annotate", order: 2 }],
      when: hasBeat,
      run: () => svc.ops.openText(),
    },
    {
      id: "annot.lyric",
      label: "Letra…",
      shortcut: "T",
      effect: "annotation",
      menus: [{ target: "beat", section: "annotate", order: 3 }],
      when: hasBeat,
      run: () => svc.ops.openLyric(),
    },
    {
      id: "annot.section",
      label: "Sección…",
      keywords: "estrofa estribillo puente parte",
      effect: "annotation",
      menus: [
        { target: "beat", section: "annotate", order: 4 },
        { target: "bar", section: "annotate", order: 4 },
      ],
      when: hasBeat,
      run: () => svc.ops.openSection(),
    },
    // ── Portapapeles ───────────────────────────────────────────────
    {
      id: "edit.copy",
      label: "Copiar",
      shortcut: "Ctrl+C",
      effect: "none",
      menus: [
        { target: "beat", section: "clipboard", order: 1 },
        { target: "selection", section: "clipboard", order: 1 },
      ],
      when: hasBeat,
      run: () => svc.ops.copy(),
    },
    {
      id: "edit.cut",
      label: "Cortar",
      shortcut: "Ctrl+X",
      effect: "notes",
      menus: [
        { target: "beat", section: "clipboard", order: 2 },
        { target: "selection", section: "clipboard", order: 2 },
      ],
      when: hasBeat,
      run: () => svc.ops.cut(),
    },
    {
      id: "edit.paste",
      label: "Pegar",
      shortcut: "Ctrl+V",
      effect: "notes",
      menus: [
        { target: "beat", section: "clipboard", order: 3 },
        { target: "selection", section: "clipboard", order: 3 },
      ],
      when: hasBeat,
      run: () => svc.ops.paste(),
    },
    {
      id: "edit.clear",
      label: "Vaciar selección",
      shortcut: "Supr",
      effect: "notes",
      menus: [{ target: "selection", section: "edit", order: 1 }],
      when: (c) => c.sel.beats.length > 1,
      run: () => svc.ops.deleteAtCursor(),
    },
    {
      id: "edit.transposeUp",
      label: "Subir un semitono",
      keywords: "transponer",
      effect: "notes",
      menus: [{ target: "selection", section: "edit", submenu: "Transponer", order: 1 }],
      when: hasBeat,
      run: () => svc.ops.transposeSelection(1),
    },
    {
      id: "edit.transposeDown",
      label: "Bajar un semitono",
      keywords: "transponer",
      effect: "notes",
      menus: [{ target: "selection", section: "edit", submenu: "Transponer", order: 2 }],
      when: hasBeat,
      run: () => svc.ops.transposeSelection(-1),
    },
    {
      id: "edit.deselect",
      label: "Quitar la selección",
      shortcut: "Esc",
      effect: "none",
      when: (c) => !!c.sel.beat,
      run: () => svc.clearSelection(),
    },
    // ── Compás ─────────────────────────────────────────────────────
    {
      id: "bar.insertBefore",
      label: "Insertar compás antes",
      effect: "structure",
      menus: [{ target: "bar", section: "insert", order: 1 }],
      when: hasBeat,
      run: () => svc.ops.insertBar("before"),
    },
    {
      id: "bar.insertAfter",
      label: "Insertar compás después",
      effect: "structure",
      menus: [{ target: "bar", section: "insert", order: 2 }],
      when: hasBeat,
      run: () => svc.ops.insertBar("after"),
    },
    {
      id: "bar.append",
      label: "Añadir compás al final",
      effect: "structure",
      menus: [
        { target: "bar", section: "insert", order: 3 },
        { target: "page", section: "insert", order: 1 },
      ],
      when: () => !!svc.score(),
      run: () => svc.ops.appendBar(),
    },
    {
      id: "bar.delete",
      label: "Borrar compás",
      keywords: "eliminar",
      effect: "structure",
      menus: [{ target: "bar", section: "insert", order: 9 }],
      when: hasBeat,
      run: () => svc.ops.deleteBar(),
    },
    // ── Pista ──────────────────────────────────────────────────────
    {
      id: "track.settings",
      label: (c) => `Configurar ${trackName(c)}…`,
      keywords: "renombrar nombre color descripción pista",
      effect: "track",
      menus: [{ target: "trackName", section: "track", order: 1 }],
      when: (c) => trackOf(c) != null,
      run: (c) => svc.ops.openTrackSettings(trackOf(c)!),
    },
    {
      id: "track.showOnly",
      label: "Ver solo esta pista",
      effect: "none",
      menus: [{ target: "trackName", section: "view", order: 1 }],
      when: (c) => trackOf(c) != null,
      run: (c) => svc.ops.showOnlyTrack(trackOf(c)!),
    },
    {
      id: "track.visible",
      label: "Visible en la partitura",
      effect: "none",
      menus: [{ target: "trackName", section: "view", order: 2 }],
      when: (c) => trackOf(c) != null,
      checked: (c) => svc.trackUi(trackOf(c)!).visible,
      run: (c) => svc.ops.toggleTrackVisible(trackOf(c)!),
    },
    {
      id: "track.mute",
      label: "Silenciar",
      effect: "none",
      menus: [{ target: "trackName", section: "playback", order: 1 }],
      when: (c) => trackOf(c) != null,
      checked: (c) => svc.trackUi(trackOf(c)!).muted,
      run: (c) => svc.ops.toggleMute(trackOf(c)!),
    },
    {
      id: "track.solo",
      label: "Solo",
      effect: "none",
      menus: [{ target: "trackName", section: "playback", order: 2 }],
      when: (c) => trackOf(c) != null,
      checked: (c) => svc.trackUi(trackOf(c)!).solo,
      run: (c) => svc.ops.toggleSolo(trackOf(c)!),
    },
    {
      id: "track.lock",
      label: (c) => (svc.trackUi(trackOf(c)!).locked ? "Desbloquear pista" : "Bloquear pista (solo anotaciones)"),
      keywords: "candado proteger",
      effect: "none",
      menus: [{ target: "trackName", section: "track", order: 5 }],
      when: (c) => trackOf(c) != null,
      run: (c) => svc.ops.toggleLock(trackOf(c)!),
    },
    // ── Canción ────────────────────────────────────────────────────
    {
      id: "song.settings",
      label: "Título y descripción del proyecto…",
      keywords: "renombrar nombre título canción",
      effect: "none",
      menus: [
        { target: "title", section: "edit", order: 1 },
        { target: "page", section: "view", order: 1 },
      ],
      run: () => svc.ops.openProjectSettings(),
    },
    // ── Reproducción ───────────────────────────────────────────────
    {
      id: "play.fromHere",
      label: "Reproducir desde aquí",
      effect: "none",
      menus: [
        { target: "beat", section: "playback", order: 1 },
        { target: "bar", section: "playback", order: 1 },
      ],
      when: hasBeat,
      run: (c) => {
        svc.seekTo(c.sel.beat!);
        svc.api()?.play();
      },
    },
    {
      id: "play.loopSelection",
      label: "Repetir la selección en bucle",
      shortcut: "L",
      effect: "none",
      menus: [{ target: "selection", section: "playback", order: 1 }],
      run: () => svc.ops.toggleLoop(),
    },
    // ── Paneles ────────────────────────────────────────────────────
    ...(["song", "track", "bar", "note"] as const).map(
      (t): EditorAction => ({
        id: `panel.${t}`,
        label: { song: "Panel: Canción", track: "Panel: Pista", bar: "Panel: Compás", note: "Panel: Nota" }[t],
        effect: "none",
        run: () => svc.showTab(t),
      }),
    ),
  ],
};
