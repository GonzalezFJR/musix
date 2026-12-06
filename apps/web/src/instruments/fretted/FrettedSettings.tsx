// Ajustes del mástil: afinación, cejilla, vista, zurdo, trastes visibles y números.
import type { ReactNode } from "react";

import { TUNINGS, type FrettedKind } from "../stringLogic";
import { noteName } from "../theory";
import type { InstrumentSettingsProps } from "../types";
import { MAX_CAPO, MAX_FRET, resolveCapo, resolveTuning, type FrettedOptions } from "./resolve";

const chip = (on: boolean) =>
  `rounded-md px-2 py-1 text-[11px] ${on ? "bg-accent text-ink-900" : "bg-ink-700 text-slate-300 hover:bg-ink-600"}`;
const select = "rounded-md border border-ink-500 bg-ink-800 px-2 py-1 text-xs";

/** Notas que se ofrecen en la afinación personalizada (MIDI), por instrumento. */
const NOTE_RANGE: Record<FrettedKind, [number, number]> = {
  guitar: [28, 76],
  bass: [16, 60],
  banjo: [38, 81],
  mandolin: [43, 88],
  ukulele: [45, 81],
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-medium text-slate-400">{label}</div>
      <div className="flex flex-wrap items-center gap-1">{children}</div>
    </div>
  );
}

export function makeFrettedSettings(kind: FrettedKind) {
  return function FrettedSettings({ options, onChange, track, notation }: InstrumentSettingsProps<FrettedOptions>) {
    const set = (patch: Partial<FrettedOptions>) => onChange({ ...options, ...patch });
    const trackStrings = track?.strings ?? null;
    const presets = TUNINGS[kind];
    const current = resolveTuning(kind, options, trackStrings);
    const capo = resolveCapo(options, trackStrings);
    const [lowNote, highNote] = NOTE_RANGE[kind];
    const notes = Array.from({ length: highNote - lowNote + 1 }, (_, i) => lowNote + i);
    const tuningValue = options.tuning === "track" || options.tuning === "custom" || presets.some((p) => p.id === options.tuning) ? options.tuning : presets[0].id;
    const maxFret = MAX_FRET[kind];
    const fretChoices = (["auto", 12, 15, 22] as const).filter((f) => f === "auto" || f <= maxFret || (f === 22 && maxFret > 15));
    const same = (a: FrettedOptions["frets"], b: FrettedOptions["frets"]) =>
      a === b || (typeof a === "number" && typeof b === "number" && Math.min(a, maxFret) === Math.min(b, maxFret));
    const fretText = (f: FrettedOptions["frets"]) => (f === "auto" ? "Auto" : String(Math.min(f, maxFret)));
    const trackTuning = trackStrings ? trackStrings.tuning.map((m) => noteName(m, notation, false)).reverse().join(" ") : null;

    return (
      <div className="space-y-3 text-xs text-slate-300" data-testid="fretted-settings">
        <Row label="Afinación">
          <select
            className={select}
            value={tuningValue}
            aria-label="Afinación"
            onChange={(e) => {
              const v = e.target.value;
              set(v === "custom" ? { tuning: v, customTuning: current.notes } : { tuning: v });
            }}
          >
            <option value="track">{trackTuning ? `La de la pista (${trackTuning})` : "La de la pista"}</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
            <option value="custom">Personalizada</option>
          </select>
          {options.tuning === "track" && current.source !== "track" && (
            <span className="text-[11px] text-slate-500">
              ({trackStrings ? "la afinación de la pista no es de este instrumento" : "la pista no es de cuerda"}: se usa la estándar)
            </span>
          )}
        </Row>
        {options.tuning === "custom" && (
          <div className="flex flex-wrap gap-1" data-testid="fretted-custom-tuning">
            {current.notes.map((m, i) => (
              <label key={i} className="flex items-center gap-1 text-[11px] text-slate-400">
                {i + 1}ª
                <select
                  className={select}
                  value={m}
                  aria-label={`Cuerda ${i + 1}`}
                  onChange={(e) => {
                    const next = [...current.notes];
                    next[i] = Number(e.target.value);
                    set({ tuning: "custom", customTuning: next });
                  }}
                >
                  {(notes.includes(m) ? notes : [...notes, m].sort((a, b) => a - b)).map((n) => (
                    <option key={n} value={n}>
                      {noteName(n, notation)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
        <Row label="Cejilla">
          <select
            className={select}
            value={String(options.capo)}
            aria-label="Cejilla"
            onChange={(e) => set({ capo: e.target.value === "track" ? "track" : Number(e.target.value) })}
          >
            <option value="track">{trackStrings ? `La de la pista (${trackStrings.capo ? `traste ${trackStrings.capo}` : "sin cejilla"})` : "La de la pista"}</option>
            <option value="0">Sin cejilla</option>
            {Array.from({ length: MAX_CAPO }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                Traste {n}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Vista">
          <button className={chip(options.view !== "player")} onClick={() => set({ view: "tab" })} title="Cuerda aguda arriba, como la tablatura">
            Tablatura
          </button>
          <button className={chip(options.view === "player")} onClick={() => set({ view: "player" })} title="Cuerda grave arriba, como al mirar el mástil">
            Jugador
          </button>
          <button className={chip(!!options.leftHanded)} onClick={() => set({ leftHanded: !options.leftHanded })} aria-pressed={!!options.leftHanded}>
            Zurdo
          </button>
        </Row>
        <Row label="Trastes visibles">
          {fretChoices.map((f) => (
            <button key={String(f)} className={chip(same(options.frets, f))} onClick={() => set({ frets: f })}>
              {fretText(f)}
            </button>
          ))}
        </Row>
        {capo > 0 && (
          <Row label="Números de traste">
            <button className={chip(options.fretNumbers === "relative")} onClick={() => set({ fretNumbers: "relative" })} title="Contando desde la cejilla">
              Desde la cejilla
            </button>
            <button className={chip(options.fretNumbers !== "relative")} onClick={() => set({ fretNumbers: "absolute" })} title="Trastes reales del mástil">
              Absolutos
            </button>
          </Row>
        )}
        <Row label="Octava">
          {(["auto", -2, -1, 0, 1, 2] as const).map((o) => (
            <button
              key={String(o)}
              className={chip((options.octave ?? "auto") === o)}
              onClick={() => set({ octave: o })}
              title={o === "auto" ? "Sube o baja las notas para que quepan en el mástil" : undefined}
            >
              {o === "auto" ? "Auto" : o > 0 ? `+${o}` : String(o)}
            </button>
          ))}
        </Row>
      </div>
    );
  };
}
