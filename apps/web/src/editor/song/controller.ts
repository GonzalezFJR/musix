// Estado en marcha de «Canción y reproducción», uno por visor (`EditorServices`):
// aplica el conteo de entrada a la API de AlphaTab (también cuando se crea otra),
// toca la nota al editar y lleva el entrenador de velocidad en cada vuelta del bucle.
import * as alphaTab from "@coderline/alphatab";

import type { Beat, EditorServices, Score } from "../types";
import {
  barFingerprints,
  beatMs,
  changedBars,
  type CountInPref,
  HEAR_MARGIN_MS,
  loadCountIn,
  loadHear,
  loadTrainer,
  saveCountIn,
  saveHear,
  saveTrainer,
  shouldHear,
  toPct,
  type TrainerConfig,
  trainerNext,
} from "./ops";

type Api = alphaTab.AlphaTabApi;

/** Cada cuánto se mira si el visor tiene otra API (se crea al montar el visor). */
const POLL_MS = 400;
/** Tras tantas comprobaciones seguidas sin API, se deja de mirar (visor desmontado). */
const IDLE_POLLS = 50;

export class SongController {
  countIn: CountInPref = loadCountIn();
  hear: boolean = loadHear();
  trainerCfg: TrainerConfig = loadTrainer();
  trainerOn = false;

  private api: Api | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private idle = 0;
  private offApi: (() => void) | null = null;
  private lastLap = 0;
  private reachedMax = false;
  /** Huella de compases antes de la próxima edición (solo con «Oír al editar»). */
  private prints: { score: Score; bars: string[] } | null = null;
  private listeners = new Set<() => void>();
  private busyUntil = 0;
  private pendingBeat: Beat | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private svc: EditorServices) {
    svc.onEdit((beat) => this.onEdit(beat));
    this.start();
  }

  /** Arranca (o reanuda) la vigilancia de la API. */
  start() {
    if (this.timer) return;
    this.idle = 0;
    this.check();
    this.timer = setInterval(() => this.check(), POLL_MS);
  }

  /** Suscripción para que los paneles se repinten al cambiar un conmutador. */
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private emit() {
    for (const cb of this.listeners) cb();
  }

  private check() {
    const api = this.svc.api();
    if (api !== this.api) this.attach(api);
    if (!api) {
      if (++this.idle >= IDLE_POLLS && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      return;
    }
    this.idle = 0;
    // Partitura nueva (carga, recarga tras cambiar pistas…): la huella vieja no sirve.
    if (this.hear && api.score && this.prints?.score !== api.score) this.rebaseline();
  }

  private attach(api: Api | null) {
    this.offApi?.();
    this.offApi = null;
    this.api = api;
    this.prints = null;
    if (!api) return;
    this.applyCountIn();
    const onFinished = () => this.onLap();
    api.playerFinished.on(onFinished);
    this.offApi = () => {
      try {
        api.playerFinished.off(onFinished);
      } catch {
        /* API ya destruida */
      }
    };
    if (this.hear) this.rebaseline();
  }

  // ── Conteo de entrada ───────────────────────────────────────────
  private applyCountIn() {
    const api = this.api;
    if (!api) return;
    try {
      api.countInVolume = this.countIn.on ? this.countIn.volume : 0;
    } catch (err) {
      console.warn("[canción] conteo de entrada", err);
    }
  }
  setCountIn(p: Partial<CountInPref>) {
    this.countIn = { ...this.countIn, ...p };
    saveCountIn(this.countIn);
    this.applyCountIn();
    this.emit();
  }

  // ── Oír al editar ───────────────────────────────────────────────
  setHear(on: boolean) {
    this.hear = on;
    saveHear(on);
    this.prints = null;
    if (on) this.rebaseline();
    this.emit();
  }
  private rebaseline() {
    const score = this.api?.score;
    this.prints = score ? { score, bars: barFingerprints(score) } : null;
  }
  private onEdit(beat: Beat | null) {
    if (!this.hear) return;
    const api = this.svc.api();
    const score = api?.score;
    if (!api || !score) return;
    const before = this.prints;
    const bars = barFingerprints(score);
    this.prints = { score, bars };
    if (!before || before.score !== score) return; // primera vez o partitura nueva: no suena
    const playing = api.playerState === alphaTab.synth.PlayerState.Playing;
    const beatBar = (beat as any)?.voice?.bar?.masterBar?.index ?? null;
    if (!shouldHear({ beat, beatBar, changed: changedBars(before.bars, bars), playing })) return;
    this.hearBeat(beat!);
  }
  /**
   * Toca un beat sin solapar con el anterior: si AlphaTab recibe otro `playBeat` mientras
   * suena uno, su salida de audio falla (InvalidStateError en la consola). Si está ocupado,
   * se guarda el último y suena al acabar.
   */
  private hearBeat(beat: Beat) {
    const now = Date.now();
    if (now < this.busyUntil) {
      this.pendingBeat = beat;
      if (!this.pendingTimer) this.pendingTimer = setTimeout(() => this.flushPending(), this.busyUntil - now);
      return;
    }
    const api = this.api;
    if (!api?.isReadyForPlayback || api.playerState === alphaTab.synth.PlayerState.Playing) return;
    try {
      const mb = (beat as any).voice?.bar?.masterBar;
      const bpm = mb?.tempoAutomations?.[0]?.value ?? api.score?.tempo ?? 120;
      api.playBeat(beat);
      this.busyUntil = now + beatMs(beat.playbackDuration, bpm, this.svc.speed()) + HEAR_MARGIN_MS;
    } catch (err) {
      console.warn("[canción] oír al editar", err);
    }
  }
  private flushPending() {
    this.pendingTimer = null;
    const beat = this.pendingBeat;
    this.pendingBeat = null;
    // Solo si sigue en la partitura actual y la opción sigue activa.
    if (beat && this.hear && (beat as any).voice?.bar?.staff?.track?.score === this.api?.score) this.hearBeat(beat);
  }

  // ── Entrenador de velocidad ─────────────────────────────────────
  setTrainerConfig(cfg: TrainerConfig) {
    this.trainerCfg = cfg;
    saveTrainer(cfg);
    this.emit();
  }
  /** Activa o desactiva el entrenador. Al activarlo pone la velocidad de inicio y el bucle. */
  setTrainer(on: boolean) {
    this.trainerOn = on;
    this.reachedMax = false;
    this.lastLap = 0;
    if (on) {
      const cfg = this.trainerCfg;
      this.svc.ops.setSpeed(cfg.start / 100);
      if (this.api && !this.api.isLooping) this.svc.ops.toggleLoop();
      this.svc.toast(`Entrenador de velocidad: ${cfg.start} % → ${cfg.max} % (+${cfg.step} % por vuelta)`);
    } else {
      this.svc.toast("Entrenador de velocidad desactivado");
    }
    this.emit();
  }
  /** Fin de una vuelta del bucle (o de la canción, si no hay bucle). */
  private onLap() {
    if (!this.trainerOn) return;
    const api = this.api;
    if (!api?.isLooping) return;
    const now = Date.now();
    if (now - this.lastLap < 300) return; // por si llega duplicado
    this.lastLap = now;
    const cur = toPct(this.svc.speed());
    const next = trainerNext(cur, this.trainerCfg);
    if (next !== cur) {
      this.svc.ops.setSpeed(next / 100);
      this.svc.toast(
        next >= this.trainerCfg.max ? `Velocidad ${next} % (máximo del entrenador)` : `Velocidad ${next} %`,
      );
    } else if (!this.reachedMax) {
      this.reachedMax = true;
      this.svc.toast(`Ya en la velocidad máxima del entrenador (${this.trainerCfg.max} %)`);
    }
  }
}

const controllers = new WeakMap<EditorServices, SongController>();

/** Controlador del visor `svc` (lo crea la primera vez y reanuda la vigilancia). */
export function songController(svc: EditorServices): SongController {
  let c = controllers.get(svc);
  if (!c) {
    c = new SongController(svc);
    controllers.set(svc, c);
  } else {
    c.start();
  }
  return c;
}
