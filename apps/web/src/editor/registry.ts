// Registro de acciones: disponibilidad (con el candado de pista), menús del clic
// derecho y lista para la paleta de comandos. Puro: sin React ni DOM.
import type { ActionContext, EditorAction, MenuTarget } from "./types";

export interface Availability {
  /** Se muestra (false = no aplica aquí: se oculta en menús y paleta). */
  visible: boolean;
  enabled: boolean;
  /** Motivo si no está disponible. */
  reason?: string;
}

/** Disponibilidad de una acción, aplicando el candado de la pista seleccionada. */
export function availability(a: EditorAction, c: ActionContext): Availability {
  let w: boolean | string = true;
  try {
    w = a.when ? a.when(c) : true;
  } catch {
    w = false;
  }
  if (w === false) return { visible: false, enabled: false };
  if (a.effect === "notes" && lockedName(c)) {
    return { visible: true, enabled: false, reason: `«${lockedName(c)}» está bloqueada (solo anotaciones)` };
  }
  if (typeof w === "string") return { visible: true, enabled: false, reason: w };
  return { visible: true, enabled: true };
}

/** Nombre de la pista con candado afectada por la selección (o null). */
function lockedName(c: ActionContext): string | null {
  const svc = c.svc;
  const idx = c.target?.trackIndex ?? c.sel.track?.index;
  if (idx != null && svc.isLocked(idx)) {
    const t = svc.score()?.tracks[idx];
    return t?.name || `Pista ${idx + 1}`;
  }
  for (const b of c.sel.beats) {
    const t = (b as any).voice?.bar?.staff?.track;
    if (t && svc.isLocked(t.index)) return t.name || `Pista ${t.index + 1}`;
  }
  return null;
}

export function actionLabel(a: EditorAction, c: ActionContext): string {
  return typeof a.label === "function" ? a.label(c) : a.label;
}

/** Ejecuta la acción si está disponible; si no, avisa del motivo. */
export function runAction(a: EditorAction, c: ActionContext): boolean {
  const av = availability(a, c);
  if (!av.enabled) {
    if (av.reason) c.svc.toast(av.reason);
    return false;
  }
  a.run(c);
  return true;
}

// ── Menús ─────────────────────────────────────────────────────────
export interface MenuEntry {
  kind: "item";
  id: string;
  label: string;
  shortcut?: string;
  checked?: boolean;
  enabled: boolean;
  reason?: string;
  run: () => void;
}
export interface MenuSubmenu {
  kind: "submenu";
  label: string;
  items: MenuNode[];
}
export interface MenuSeparator {
  kind: "separator";
}
export type MenuNode = MenuEntry | MenuSubmenu | MenuSeparator;

/**
 * Orden de los bloques de cada menú. Un bloque que no esté en la lista va al final,
 * antes de «zz». Así cada extensión elige su bloque sin conocer a las demás.
 */
export const SECTION_ORDER: string[] = [
  "select",
  "edit", // figura, puntillo, alteraciones, borrar…
  "notation", // dinámica, articulación, efectos
  "insert", // insertar/borrar compases
  "bar", // clave, armadura, métrica, tempo
  "structure", // repeticiones, vueltas, saltos, saltos de línea
  "annotate", // acorde, texto, letra, sección
  "track",
  "clipboard",
  "playback",
  "view",
  "zz",
];

/** Qué destinos se suman a cada menú (una nota también muestra lo del beat). */
const TARGET_INCLUDES: Record<MenuTarget, MenuTarget[]> = {
  note: ["note", "beat"],
  beat: ["beat"],
  selection: ["selection"],
  bar: ["bar"],
  trackName: ["trackName"],
  title: ["title"],
  page: ["page"],
};

/** Construye el menú contextual de `c.target` con las acciones registradas. */
export function buildMenu(actions: EditorAction[], c: ActionContext): MenuNode[] {
  const kind = c.target?.kind ?? "page";
  const targets = TARGET_INCLUDES[kind];
  type Placed = { a: EditorAction; section: string; submenu?: string; order: number; idx: number };
  const placed: Placed[] = [];
  actions.forEach((a, idx) => {
    const m = a.menus?.find((p) => targets.includes(p.target));
    if (!m) return;
    placed.push({ a, section: m.section ?? "zz", submenu: m.submenu, order: m.order ?? 100, idx });
  });
  const rank = (s: string) => {
    const i = SECTION_ORDER.indexOf(s);
    return i < 0 ? SECTION_ORDER.length - 1.5 : i;
  };
  placed.sort((x, y) => rank(x.section) - rank(y.section) || x.order - y.order || x.idx - y.idx);

  const out: MenuNode[] = [];
  let lastSection: string | null = null;
  const submenus = new Map<string, MenuSubmenu>();
  for (const p of placed) {
    const av = availability(p.a, c);
    if (!av.visible) continue;
    if (lastSection !== null && p.section !== lastSection) out.push({ kind: "separator" });
    if (p.section !== lastSection) submenus.clear();
    lastSection = p.section;
    const entry: MenuEntry = {
      kind: "item",
      id: p.a.id,
      label: actionLabel(p.a, c),
      shortcut: p.a.shortcut,
      checked: p.a.checked?.(c),
      enabled: av.enabled,
      reason: av.reason,
      run: () => runAction(p.a, c),
    };
    if (p.submenu) {
      let sm = submenus.get(p.submenu);
      if (!sm) {
        sm = { kind: "submenu", label: p.submenu, items: [] };
        submenus.set(p.submenu, sm);
        out.push(sm);
      }
      sm.items.push(entry);
    } else {
      out.push(entry);
    }
  }
  // Sin separadores colgando ni submenús vacíos.
  return out.filter((n, i, arr) => {
    if (n.kind === "submenu") return n.items.length > 0;
    if (n.kind === "separator") return i > 0 && i < arr.length - 1 && arr[i - 1].kind !== "separator";
    return true;
  });
}

/** Acciones para la paleta: visibles en el contexto actual (las no disponibles, con motivo). */
export function paletteEntries(actions: EditorAction[], c: ActionContext): (MenuEntry & { keywords: string })[] {
  const out: (MenuEntry & { keywords: string })[] = [];
  for (const a of actions) {
    if (a.palette === false) continue;
    const av = availability(a, c);
    if (!av.visible) continue;
    const sub = a.menus?.find((m) => m.submenu)?.submenu;
    const label = actionLabel(a, c);
    out.push({
      kind: "item",
      id: a.id,
      label: sub ? `${sub}: ${label}` : label,
      shortcut: a.shortcut,
      checked: a.checked?.(c),
      enabled: av.enabled,
      reason: av.reason,
      keywords: a.keywords ?? "",
      run: () => runAction(a, c),
    });
  }
  return out;
}

/** Normaliza para buscar sin tildes ni mayúsculas. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/** Puntuación de búsqueda: todas las palabras deben aparecer; prima el inicio. */
export function matchScore(query: string, text: string): number {
  const q = fold(query).trim();
  if (!q) return 1;
  const t = fold(text);
  let score = 0;
  for (const w of q.split(/\s+/)) {
    const i = t.indexOf(w);
    if (i < 0) return 0;
    score += i === 0 ? 3 : t[i - 1] === " " ? 2 : 1;
  }
  return score;
}
