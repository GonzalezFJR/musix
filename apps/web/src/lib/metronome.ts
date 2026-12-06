// Metrónomo propio (Web Audio). AlphaTab solo ofrece un clic por pulso sin
// acentos ni subdivisiones, así que generamos nuestro propio "click track".
//
// Sincronización: el metrónomo NO lleva un reloj libre. Recibe la línea de tiempo
// real de reproducción (compases en el orden en que suenan, con repeticiones y
// saltos, cada uno con su métrica y sus cambios de tempo: la tabla de ticks de
// AlphaTab) y la posición del reproductor (`sync`, en cada playerPositionChanged).
// Con eso calcula en qué tiempo de la canción cae cada clic y lo planifica en el
// reloj de audio. Al empezar a mitad de compás, al saltar (seek), al dar la vuelta
// en bucle o en una repetición, se re-ancla a la posición del reproductor, así que
// los acentos caen siempre en el 1 de cada compás. `offsetMs` permite ajustar el
// adelanto/retraso respecto al audio de AlphaTab.

export type Subdivision = "half" | "quarter" | "eighth" | "sixteenth";
export type AccentPattern = "none" | "first" | "first-third";

export interface MetronomeConfig {
  subdivision: Subdivision;
  accent: AccentPattern;
}

// Un compás tal como suena (ticks MIDI absolutos, 960 por negra).
export interface MetronomeBar {
  start: number;
  end: number;
  numerator: number;
  denominator: number;
  // Cambios de tempo dentro del compás (tick absoluto, BPM de negra).
  tempos: { tick: number; bpm: number }[];
  // Compás de anacrusa: sus pulsos se alinean al FINAL (p. ej. la negra de entrada).
  anacrusis?: boolean;
}

const QUARTER_TICKS = 960;
const WHOLE_TICKS = QUARTER_TICKS * 4;
// Denominador de la figura que se marca con cada subdivisión.
const SUBDIVISION_DEN: Record<Subdivision, number> = {
  half: 2,
  quarter: 4,
  eighth: 8,
  sixteenth: 16,
};

type ClickKind = "accent" | "beat" | "sub";
interface Click {
  ms: number; // tiempo de canción (a velocidad 1)
  kind: ClickKind;
}

export class MetronomeEngine {
  private ctx?: AudioContext;
  private timer?: number;
  private readonly lookahead = 25; // ms entre revisiones del planificador
  private readonly aheadTime = 0.12; // s de horizonte de planificación

  private bars: MetronomeBar[] = [];
  private tempoMap: { tick: number; bpm: number; ms: number }[] = [{ tick: 0, bpm: 120, ms: 0 }];
  private clicks: Click[] = [];
  private next = 0; // índice del próximo clic por planificar
  private lastScheduledMs = -Infinity;
  // Ancla: este tiempo de canción (ms) sonaba en este instante del reloj de audio.
  private anchor: { ms: number; audio: number } | null = null;
  private lastTick = 0; // última posición conocida del reproductor
  private startMs = 0; // posición (ms de canción) al arrancar
  private lateToleranceMs = 0; // clics atrasados que aún se tocan (tras arrancar/saltar)
  // Clics ya planificados en el reloj de audio (para cancelarlos al saltar o parar).
  private pending: { time: number; out: GainNode }[] = [];

  private _speed = 1;
  private _subdivision: Subdivision = "quarter";
  private _accent: AccentPattern = "first";
  offsetMs = 0; // ajuste fino de alineación con el audio

  get enabled() {
    return this.timer != null;
  }

  get speed() {
    return this._speed;
  }
  // Velocidad de reproducción: el reloj de canción avanza más rápido/lento.
  set speed(v: number) {
    if (v === this._speed) return;
    this.reanchor();
    this._speed = v;
  }
  get subdivision() {
    return this._subdivision;
  }
  set subdivision(v: Subdivision) {
    if (v === this._subdivision) return;
    this._subdivision = v;
    this.rebuildClicks();
  }
  get accent() {
    return this._accent;
  }
  set accent(v: AccentPattern) {
    if (v === this._accent) return;
    this._accent = v;
    this.rebuildClicks();
  }

  /** Línea de tiempo de reproducción (compases en orden de sonido). */
  setTimeline(bars: MetronomeBar[]) {
    this.bars = bars;
    // Mapa de tempo: tramos con BPM constante y su tiempo acumulado (a velocidad 1).
    const map: { tick: number; bpm: number; ms: number }[] = [];
    for (const bar of bars) {
      for (const t of bar.tempos) {
        const last = map[map.length - 1];
        if (!last) map.push({ tick: t.tick, bpm: t.bpm, ms: this.ticksToMs(t.tick, t.bpm) });
        else if (t.tick <= last.tick) last.bpm = t.bpm; // mismo tick: manda el último
        else map.push({ tick: t.tick, bpm: t.bpm, ms: last.ms + this.ticksToMs(t.tick - last.tick, last.bpm) });
      }
    }
    if (!map.length) map.push({ tick: 0, bpm: 120, ms: 0 });
    this.tempoMap = map;
    this.rebuildClicks();
  }

  /** Arranca el metrónomo con el reproductor en `tick`. */
  start(tick?: number) {
    this.stop();
    if (!this.ctx) this.ctx = new AudioContext();
    if (this.ctx.state === "suspended") void this.ctx.resume();
    if (tick != null) this.lastTick = tick;
    // El audio de AlphaTab arranca con algo de retardo: no se ancla hasta que llega
    // la primera posición real del reproductor (sync).
    this.anchor = null;
    this.startMs = this.msAt(this.lastTick);
    this.seekClicks(this.startMs);
    this.timer = window.setInterval(() => this.schedule(), this.lookahead);
  }

  stop() {
    if (this.timer != null) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.anchor = null;
    this.cancelPending();
  }

  // Silencia los clics planificados que aún no han sonado.
  private cancelPending() {
    const now = this.ctx?.currentTime ?? 0;
    for (const p of this.pending) if (p.time > now) p.out.disconnect();
    this.pending = [];
  }

  dispose() {
    this.stop();
    void this.ctx?.close();
    this.ctx = undefined;
  }

  /**
   * Posición del reproductor (playerPositionChanged). `isSeek`: salto explícito
   * (también la vuelta del bucle). Corrige el ancla si nos hemos desviado.
   */
  sync(tick: number, isSeek = false) {
    const prevTick = this.lastTick;
    this.lastTick = tick;
    if (!this.enabled || !this.ctx) return;
    const ms = this.msAt(tick);
    const now = this.ctx.currentTime;
    const expected = this.anchor ? this.anchor.ms + (now - this.anchor.audio) * 1000 * this._speed : NaN;
    if (isSeek) {
      // Salto pedido (también la vuelta del bucle): llega en cuanto se pide, antes
      // de que suene el destino; se espera a la primera posición real para anclar.
      this.startMs = ms;
      this.cancelPending();
      this.seekClicks(ms);
      this.anchor = null;
      return;
    }
    const jumped = tick < prevTick || !(Math.abs(ms - expected) < 250);
    if (!this.anchor || jumped) {
      // Arranque o salto: se ancla aquí. Las posiciones llegan cuando ya sonaron
      // unas muestras, así que se toleran clics algo atrasados (el 1 justo donde
      // empieza a sonar).
      if (this.anchor || Math.abs(ms - this.startMs) > 300) {
        this.cancelPending();
        this.seekClicks(ms - 100);
      }
      this.anchor = { ms, audio: now + this.offsetMs / 1000 };
      this.lateToleranceMs = 100;
    } else if (Math.abs(ms - expected) > 20) {
      // Deriva pequeña (latencias, cambios de velocidad): se re-ancla sin repetir clics.
      this.anchor = { ms, audio: now + this.offsetMs / 1000 };
    }
  }

  // ── Interno ────────────────────────────────────────────────────
  private ticksToMs(ticks: number, bpm: number) {
    return (ticks * 60000) / (bpm * QUARTER_TICKS);
  }

  private msAt(tick: number): number {
    const map = this.tempoMap;
    let lo = 0;
    let hi = map.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (map[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    const seg = map[lo];
    return seg.ms + this.ticksToMs(tick - seg.tick, seg.bpm);
  }

  private reanchor() {
    if (!this.anchor || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.anchor = { ms: this.anchor.ms + (now - this.anchor.audio) * 1000 * this._speed, audio: now };
  }

  private isAccented(beatInBar: number) {
    if (this._accent === "first") return beatInBar === 0;
    if (this._accent === "first-third") return beatInBar === 0 || beatInBar === 2;
    return false;
  }

  private rebuildClicks() {
    const clicks: Click[] = [];
    const subTicks = WHOLE_TICKS / SUBDIVISION_DEN[this._subdivision];
    for (const bar of this.bars) {
      const beatTicks = WHOLE_TICKS / Math.max(1, bar.denominator);
      const nominal = bar.numerator * beatTicks;
      const len = bar.end - bar.start;
      if (len <= 0) continue;
      // En la anacrusa los pulsos se cuentan desde el final del compás.
      const phase = bar.anacrusis && len < nominal ? nominal - len : 0;
      const first = Math.ceil(phase / subTicks) * subTicks;
      for (let p = first; p < Math.max(nominal, len + phase); p += subTicks) {
        const tick = bar.start + p - phase;
        if (tick >= bar.end) break;
        const onBeat = Math.abs(p % beatTicks) < 1e-6;
        const beatInBar = onBeat ? Math.round(p / beatTicks) : -1;
        const kind: ClickKind = onBeat ? (this.isAccented(beatInBar) ? "accent" : "beat") : "sub";
        clicks.push({ ms: this.msAt(tick), kind });
      }
    }
    this.clicks = clicks;
    // Mantén la posición de planificación coherente con la nueva lista.
    if (this.enabled) this.seekClicks(Math.max(this.lastScheduledMs + 0.5, this.currentSongMs()));
  }

  private currentSongMs() {
    if (!this.anchor || !this.ctx) return this.msAt(this.lastTick);
    return this.anchor.ms + (this.ctx.currentTime - this.anchor.audio) * 1000 * this._speed;
  }

  // Coloca el puntero en el primer clic con ms >= `ms` (con 1 ms de margen).
  private seekClicks(ms: number) {
    const c = this.clicks;
    let lo = 0;
    let hi = c.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (c[mid].ms < ms - 1) lo = mid + 1;
      else hi = mid;
    }
    this.next = lo;
    this.lastScheduledMs = -Infinity;
  }

  private schedule() {
    const ctx = this.ctx;
    const anchor = this.anchor;
    if (!ctx || !anchor) return;
    const now = ctx.currentTime;
    const nowMs = anchor.ms + (now - anchor.audio) * 1000 * this._speed;
    const horizonMs = nowMs + this.aheadTime * 1000 * this._speed;
    while (this.next < this.clicks.length && this.clicks[this.next].ms < horizonMs) {
      const click = this.clicks[this.next++];
      if (click.ms <= this.lastScheduledMs) continue; // ya sonó
      const at = anchor.audio + (click.ms - anchor.ms) / (1000 * this._speed);
      if (at < now - this.lateToleranceMs / 1000) continue; // demasiado tarde: se omite
      this.lastScheduledMs = click.ms;
      this.click(Math.max(at, now), click.kind);
    }
    this.lateToleranceMs = 0;
  }

  private click(time: number, kind: ClickKind) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = kind === "accent" ? 1600 : kind === "beat" ? 1000 : 760;
    const vol = kind === "accent" ? 0.5 : kind === "beat" ? 0.32 : 0.18;
    gain.gain.setValueAtTime(vol, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    osc.connect(gain).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.06);
    const now = ctx.currentTime;
    this.pending = this.pending.filter((p) => p.time > now);
    this.pending.push({ time, out: gain });
  }
}
