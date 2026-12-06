// Diálogos pequeños del área «Compás»: métrica libre, tempo y número de repeticiones.
import { useState, type ReactNode } from "react";

interface FormProps {
  close: () => void;
}

function Actions({ close, ok, disabled }: { close: () => void; ok: string; disabled?: boolean }) {
  return (
    <div className="mt-4 flex justify-end gap-2">
      <button type="button" className="rounded-md bg-ink-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-ink-600" onClick={close}>
        Cancelar
      </button>
      <button
        type="submit"
        disabled={disabled}
        className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-ink-900 hover:brightness-110 disabled:opacity-50"
      >
        {ok}
      </button>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-slate-400">
      {label}
      {children}
    </label>
  );
}

const DENOMINATORS = [1, 2, 4, 8, 16, 32];

/** Métrica a medida («Otra…»): numerador 1–32 y denominador potencia de dos. */
export function TimeSignatureForm({
  close,
  num,
  den,
  apply,
}: FormProps & { num: number; den: number; apply: (num: number, den: number) => void }) {
  const [n, setN] = useState(String(num));
  const [d, setD] = useState(den);
  const nv = Number(n);
  const valid = Number.isInteger(nv) && nv >= 1 && nv <= 32;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        apply(nv, d);
        close();
      }}
    >
      <div className="flex items-end gap-3">
        <Field label="Pulsos por compás">
          <input
            autoFocus
            aria-label="Numerador"
            type="number"
            min={1}
            max={32}
            value={n}
            onChange={(e) => setN(e.target.value)}
            className="input w-24"
          />
        </Field>
        <span className="pb-2 text-lg text-slate-500">/</span>
        <Field label="Figura del pulso">
          <select aria-label="Denominador" value={d} onChange={(e) => setD(Number(e.target.value))} className="input w-24">
            {DENOMINATORS.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="mt-2 text-xs text-slate-500">Se aplica desde este compás hasta el siguiente cambio de métrica.</p>
      <Actions close={close} ok="Aplicar" disabled={!valid} />
    </form>
  );
}

/** Tempo (negra = BPM) desde el compás del cursor. */
export function TempoForm({ close, bpm, apply }: FormProps & { bpm: number; apply: (bpm: number) => void }) {
  const [v, setV] = useState(String(bpm));
  const nv = Number(v);
  const valid = Number.isFinite(nv) && nv >= 20 && nv <= 400;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        apply(nv);
        close();
      }}
    >
      <Field label="Negras por minuto (20–400)">
        <input
          autoFocus
          aria-label="Tempo (BPM)"
          type="number"
          min={20}
          max={400}
          value={v}
          onChange={(e) => setV(e.target.value)}
          className="input w-28"
        />
      </Field>
      <p className="mt-2 text-xs text-slate-500">Rige desde este compás hasta el siguiente cambio de tempo.</p>
      <Actions close={close} ok="Aplicar" disabled={!valid} />
    </form>
  );
}

/** Veces que se toca el fragmento repetido (2 = se repite una vez). */
export function RepeatCountForm({
  close,
  count,
  apply,
}: FormProps & { count: number; apply: (count: number) => void }) {
  const [v, setV] = useState(String(Math.max(2, count)));
  const nv = Number(v);
  const valid = Number.isInteger(nv) && nv >= 2 && nv <= 99;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        apply(nv);
        close();
      }}
    >
      <Field label="Veces que se toca el fragmento">
        <input
          autoFocus
          aria-label="Veces"
          type="number"
          min={2}
          max={99}
          value={v}
          onChange={(e) => setV(e.target.value)}
          className="input w-24"
        />
      </Field>
      <p className="mt-2 text-xs text-slate-500">
        2 = se toca dos veces (se repite una). Este compás pasa a ser el fin de la repetición.
      </p>
      <Actions close={close} ok="Aplicar" disabled={!valid} />
    </form>
  );
}
