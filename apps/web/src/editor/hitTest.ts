// Qué hay bajo el puntero en la partitura, a partir del boundsLookup de AlphaTab.
import type * as alphaTab from "@coderline/alphatab";

import type { Beat, HitTarget } from "./types";

/** Alto de la franja del nombre de pista (encima del primer pentagrama), en px. */
const TRACK_NAME_BAND = 30;

type Bounds = { x: number; y: number; w: number; h: number };
type BarBounds = alphaTab.rendering.BarBounds;
/** Compás del modelo de unos BarBounds (`bb.bar` no siempre viene relleno). */
const barOf = (bb: BarBounds): alphaTab.model.Bar | null =>
  (bb as { bar?: alphaTab.model.Bar }).bar ?? (bb.beats[0]?.beat as any)?.voice?.bar ?? null;
const inside = (b: Bounds, x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

/**
 * `surface`: elemento donde AlphaTab pinta (sus bounds son relativos a él).
 * `multi`: selección múltiple vigente (un clic dentro da destino "selection").
 */
export function hitTest(
  api: alphaTab.AlphaTabApi,
  surface: HTMLElement,
  clientX: number,
  clientY: number,
  multi: Beat[] = [],
): HitTarget {
  const base = { clientX, clientY };
  const lookup = api.renderer?.boundsLookup;
  const systems = lookup?.staffSystems ?? [];
  if (!lookup || !systems.length) return { kind: "page", ...base };
  const rect = surface.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;

  // Por encima del primer sistema: título, subtítulo, autores.
  if (y < systems[0].realBounds.y) {
    // …salvo la franja del nombre de pista del primer pentagrama.
    const tn = trackNameAt(systems[0], x, y);
    return tn != null ? { kind: "trackName", trackIndex: tn, ...base } : { kind: "title", ...base };
  }
  const sys = systems.find((s) => y >= s.realBounds.y && y <= s.realBounds.y + s.realBounds.h);
  if (!sys) return { kind: "page", ...base };
  if (sys.index === 0) {
    const tn = trackNameAt(sys, x, y);
    if (tn != null) return { kind: "trackName", trackIndex: tn, ...base };
  }
  const mb = sys.bars.find((m) => x >= m.realBounds.x && x <= m.realBounds.x + m.realBounds.w);
  if (!mb) return { kind: "page", ...base };
  // Pentagrama bajo el puntero (o el más cercano en vertical).
  let bb = mb.bars.find((b) => inside(b.realBounds, x, y)) ?? null;
  if (!bb) {
    let best = Infinity;
    for (const b of mb.bars) {
      const d = Math.min(Math.abs(y - b.realBounds.y), Math.abs(y - (b.realBounds.y + b.realBounds.h)));
      if (d < best) {
        best = d;
        bb = b;
      }
    }
  }
  const bar = bb ? barOf(bb) : null;
  if (!bb || !bar) return { kind: "page", ...base };
  const trackIndex = bar.staff.track.index;
  const barIndex = mb.index;
  // El beat se busca en ESTE pentagrama (getBeatAtPos de AlphaTab devuelve el de la
  // primera pista aunque se pinche en otra).
  const beat = beatInBar(bb, x);
  const note = beat ? lookup.getNoteAtPos(beat, x, y) : null;
  // Zona por encima de las líneas (número de compás, tempo, repeticiones): el compás,
  // salvo que haya una nota (las agudas se pintan ahí).
  if (!note && y < bb.visualBounds.y - 4) {
    const first = bar.voices[0]?.beats[0] ?? null;
    return { kind: "bar", barIndex, trackIndex, beat: first, ...base };
  }
  if (!beat) return { kind: "bar", barIndex, trackIndex, ...base };
  if (multi.length > 1 && multi.includes(beat)) return { kind: "selection", beat, barIndex, trackIndex, ...base };
  return { kind: note ? "note" : "beat", beat, note, barIndex, trackIndex, ...base };
}

/** Beat del pentagrama `bb` bajo la x (o el más cercano), de la 1ª voz con contenido. */
function beatInBar(bb: BarBounds, x: number): Beat | null {
  let best: Beat | null = null;
  let bestD = Infinity;
  for (const bt of bb.beats) {
    if (bt.beat.isEmpty) continue;
    const b = bt.realBounds;
    const d = x < b.x ? b.x - x : x > b.x + b.w ? x - (b.x + b.w) : 0;
    // Ante empate gana la voz más baja (la 1ª suele ser la que se edita).
    if (d < bestD || (d === bestD && best && bt.beat.voice.index < best.voice.index)) {
      bestD = d;
      best = bt.beat;
    }
  }
  return best;
}

/**
 * Pista cuyo nombre se pinchó (va encima del primer pentagrama de cada pista en el primer
 * sistema). Los bounds de AlphaTab no lo incluyen: se estima por la franja vertical libre
 * entre el pentagrama anterior (o el inicio del sistema) y este, y por el ancho del texto.
 */
function trackNameAt(sys: alphaTab.rendering.StaffSystemBounds, x: number, y: number): number | null {
  const mb = sys.bars[0];
  if (!mb) return null;
  let regionTop = sys.realBounds.y;
  for (const b of mb.bars) {
    const bar = barOf(b);
    const top = b.realBounds.y;
    if (bar && bar.staff.index === 0) {
      const name = bar.staff.track.name || "";
      const textW = Math.max(40, name.length * 9 + 12);
      // Debajo del nombre quedan el tempo y los números de compás: no se cuentan.
      const bandBottom = Math.min(regionTop + TRACK_NAME_BAND, top - 20);
      if (y >= regionTop && y < bandBottom && x >= b.realBounds.x - 30 && x <= b.realBounds.x + textW) {
        return bar.staff.track.index;
      }
    }
    regionTop = top + b.realBounds.h;
  }
  return null;
}
