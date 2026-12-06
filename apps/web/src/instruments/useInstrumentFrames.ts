// Sigue al reproductor y calcula el frame de cada instrumento visible. Se actualiza
// en cada posición del reproductor (también en pausa y al saltar), con
// requestAnimationFrame y solo si cambió lo que suena (frameKey).
import type * as alphaTab from "@coderline/alphatab";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { ChordNotation } from "../lib/chords";
import type { ScaleAssignment } from "../lib/scales";
import { buildFrame, frameKey, positionAtTick, type FrameContext } from "./frames";
import type { InstrumentFrame, VisualizerConfig } from "./types";

interface Args {
  api: alphaTab.AlphaTabApi | null;
  configs: VisualizerConfig[];
  /** Activo (dock abierto). Cerrado no escucha al reproductor. */
  enabled: boolean;
  playing: boolean;
  /** Beat seleccionado en edición (manda en pausa). */
  editBeat: alphaTab.model.Beat | null;
  notation: ChordNotation;
  trackColors: Record<number, string>;
  scales: ScaleAssignment[];
  /** Cambia con cada edición/render de la partitura: vacía cachés. */
  scoreRev: number;
}

/**
 * Almacén de frames fuera de React: el visor (enorme) no se vuelve a renderizar en cada
 * nota; solo los docks suscritos, y dentro de ellos solo las tarjetas cuyo frame cambió.
 */
export interface FrameStore {
  get(): Record<string, InstrumentFrame>;
  subscribe(fn: () => void): () => void;
}
function createFrameStore() {
  let frames: Record<string, InstrumentFrame> = {};
  const subs = new Set<() => void>();
  return {
    get: () => frames,
    set(next: Record<string, InstrumentFrame>) {
      frames = next;
      subs.forEach((f) => f());
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

/** Lectura de los frames desde un componente (se re-renderiza solo al cambiar). */
export function useFrames(store: FrameStore): Record<string, InstrumentFrame> {
  return useSyncExternalStore(store.subscribe, store.get);
}

export function useInstrumentFrames(a: Args): FrameStore {
  const [store] = useState(createFrameStore);
  const argsRef = useRef(a);
  argsRef.current = a;
  const keysRef = useRef<Record<string, string>>({});
  const cacheRef = useRef<FrameContext["cache"]>(new Map());
  const tickRef = useRef(0);
  const rafRef = useRef(0);

  const compute = () => {
    rafRef.current = 0;
    const { api, configs, playing, editBeat, notation, trackColors, scales, enabled } = argsRef.current;
    const score = api?.score;
    if (!enabled || !score) return;
    const masterBars = api?.tickCache?.masterBars ?? [];
    const ctx: FrameContext = {
      score,
      pos: positionAtTick(masterBars, tickRef.current) ?? { bar: 0, offset: 0 },
      editBeat,
      playing,
      notation,
      trackColors,
      scales,
      cache: cacheRef.current,
    };
    const next: Record<string, InstrumentFrame> = {};
    const keys: Record<string, string> = {};
    let changed = false;
    for (const c of configs) {
      if (!c.visible) continue;
      const f = buildFrame(c, ctx);
      const k = frameKey(f) + `|${c.annotations.join()}`;
      keys[c.id] = k;
      next[c.id] = f;
      if (keysRef.current[c.id] !== k) changed = true;
    }
    if (Object.keys(keysRef.current).length !== Object.keys(keys).length) changed = true;
    if (!changed) return;
    keysRef.current = keys;
    // Conserva el objeto de los que no cambiaron (sus tarjetas no se repintan).
    const prev = store.get();
    const merged: Record<string, InstrumentFrame> = {};
    for (const id of Object.keys(next)) merged[id] = prev[id] && keysEqual(prev[id], next[id]) ? prev[id] : next[id];
    store.set(merged);
  };
  const schedule = () => {
    if (!rafRef.current) rafRef.current = requestAnimationFrame(compute);
  };

  // Escucha la posición del reproductor.
  useEffect(() => {
    const api = a.api;
    if (!api || !a.enabled) return;
    tickRef.current = api.tickPosition;
    const off1 = api.playerPositionChanged.on((e) => {
      tickRef.current = e.currentTick;
      schedule();
    });
    const off2 = api.midiLoad.on(() => schedule());
    schedule();
    return () => {
      off1();
      off2();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.api, a.enabled]);

  // Ediciones de la partitura: cachés fuera.
  useEffect(() => {
    cacheRef.current = new Map();
    keysRef.current = {};
    schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.scoreRev]);

  // Cambios de configuración, selección, notación…
  useEffect(() => {
    schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.configs, a.playing, a.editBeat, a.notation, a.trackColors, a.scales, a.enabled]);

  return store;
}

function keysEqual(a: InstrumentFrame, b: InstrumentFrame) {
  return frameKey(a) === frameKey(b) && a.sequence === b.sequence;
}
