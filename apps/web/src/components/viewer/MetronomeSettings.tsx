import { useState } from "react";

import {
  defaultGrouping,
  meterGrouping,
  meterKey,
  parseGrouping,
  type AccentPattern,
  type MetronomeConfig,
  type Subdivision,
} from "../../lib/metronome";
import Icon from "../ui/Icon";
import Tooltip from "../ui/Tooltip";
import Popover, { OptionGroup } from "./Popover";

interface Meter {
  numerator: number;
  denominator: number;
}

interface Props {
  enabled: boolean;
  onToggle: () => void;
  config: MetronomeConfig;
  onChange: (c: MetronomeConfig) => void;
  /** Métricas de la partitura (se leen al abrir el panel). */
  getMeters: () => Meter[];
  disabled?: boolean;
}

// Solo tiene sentido agrupar métricas de 5 o más figuras (6/8, 7/8, 5/4, 12/8…).
const groupable = (m: Meter) => m.numerator >= 5;

export default function MetronomeSettings({ enabled, onToggle, config, onChange, getMeters, disabled }: Props) {
  return (
    <div className="flex items-center">
      <Tooltip label="Metrónomo (M)">
        <button
          className={`flex h-8 w-8 items-center justify-center rounded-l-md transition-colors disabled:opacity-40 ${
            enabled ? "bg-accent text-ink-900" : "text-slate-300 hover:bg-ink-600"
          }`}
          onClick={onToggle}
          disabled={disabled}
        >
          <Icon name="metronome" size={16} />
        </button>
      </Tooltip>
      <div className="-ml-px">
        <Popover label={<Icon name="chevronDown" size={12} />} title="Opciones del metrónomo" disabled={disabled}>
          <OptionGroup<Subdivision>
            label="Marcar"
            value={config.subdivision}
            onChange={(subdivision) => onChange({ ...config, subdivision })}
            options={[
              { value: "beat", label: "Pulso" },
              { value: "half", label: "Blancas" },
              { value: "quarter", label: "Negras" },
              { value: "eighth", label: "Corcheas" },
              { value: "triplet", label: "Tresillos" },
              { value: "sixteenth", label: "Semicorcheas" },
            ]}
          />
          <p className="-mt-1.5 mb-3 text-[11px] leading-snug text-slate-500">
            <b className="text-slate-400">Pulso</b> sigue la métrica: 4/4 en negras, 2/2 en blancas, 6/8 en dos
            pulsos de negra con puntillo. Con una figura, los clics que caen en un pulso suenan más fuertes.
          </p>
          <OptionGroup<AccentPattern>
            label="Acentos"
            value={config.accent}
            onChange={(accent) => onChange({ ...config, accent })}
            options={[
              { value: "none", label: "Sin acento" },
              { value: "first", label: "1er pulso" },
              { value: "first-third", label: "1º y 3º" },
            ]}
          />
          <Groupings config={config} onChange={onChange} meters={getMeters().filter(groupable)} />
          <p className="mt-3 text-xs leading-snug text-slate-500">
            Sigue la reproducción: cambios de tempo y de compás, repeticiones, saltos y bucle.
          </p>
        </Popover>
      </div>
    </div>
  );
}

// Agrupación del pulso de cada métrica de la partitura («3+3», «2+2+3»…).
function Groupings({ config, onChange, meters }: { config: MetronomeConfig; onChange: (c: MetronomeConfig) => void; meters: Meter[] }) {
  if (!meters.length) return null;
  return (
    <div className="mb-3">
      <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Agrupación del pulso</div>
      <div className="space-y-1.5">
        {meters.map((m) => (
          <GroupingRow key={meterKey(m.numerator, m.denominator)} meter={m} config={config} onChange={onChange} />
        ))}
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-slate-500">
        En figuras del denominador: «3+3» son dos pulsos; «1+1+1+1+1+1», uno por figura.
      </p>
    </div>
  );
}

function GroupingRow({ meter, config, onChange }: { meter: Meter; config: MetronomeConfig; onChange: (c: MetronomeConfig) => void }) {
  const key = meterKey(meter.numerator, meter.denominator);
  const current = meterGrouping(meter.numerator, meter.denominator, config.groupings);
  const [text, setText] = useState(current.join("+"));
  const parsed = parseGrouping(text, meter.numerator);
  const custom = key in config.groupings;

  function commit(value: string) {
    setText(value);
    const g = parseGrouping(value, meter.numerator);
    if (!g) return;
    const groupings = { ...config.groupings };
    // La agrupación por defecto no se guarda: así sigue las mejoras del valor por defecto.
    if (g.join("+") === defaultGrouping(meter.numerator, meter.denominator).join("+")) delete groupings[key];
    else groupings[key] = g;
    onChange({ ...config, groupings });
  }

  return (
    <label className="flex items-center gap-2 text-xs text-slate-400">
      <span className="w-10 font-mono text-slate-300">{key}</span>
      <input
        value={text}
        onChange={(e) => commit(e.target.value)}
        className={`w-24 rounded-md border bg-ink-800 px-2 py-1 font-mono ${parsed ? "border-ink-500" : "border-red-500/70"}`}
        aria-label={`Agrupación de ${key}`}
      />
      <span className="flex-1 text-[11px] text-slate-500">
        {parsed ? `${parsed.length} ${parsed.length === 1 ? "pulso" : "pulsos"}` : `debe sumar ${meter.numerator}`}
      </span>
      {custom && (
        <button
          type="button"
          className="text-[11px] text-slate-400 hover:text-accent"
          title="Volver a la agrupación habitual"
          onClick={(e) => {
            e.preventDefault();
            commit(defaultGrouping(meter.numerator, meter.denominator).join("+"));
          }}
        >
          ↺
        </button>
      )}
    </label>
  );
}
