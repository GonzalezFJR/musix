// P4 «Canción y reproducción»: información de la canción (título, autores…), conteo de
// entrada, ir al compás N, oír la nota al editar y entrenador de velocidad.
import { useEffect, useReducer, useRef, useState } from "react";

import { ToolButton, ToolLabel } from "../../components/viewer/ToolControls";
import Icon from "../../components/ui/Icon";
import type {
  EditorAction,
  EditorExtension,
  EditorServices,
  PanelSectionProps,
} from "../types";
import { songController, type SongController } from "./controller";
import {
  applyMeta,
  firstBeatOfBar,
  META_FIELDS,
  type MetaKey,
  normalizeTrainer,
  parseBarNumber,
  pickTrack,
  readMeta,
  SPEED_MAX_PCT,
  SPEED_MIN_PCT,
  type TrainerConfig,
} from "./ops";

// ── Operaciones con el visor ──────────────────────────────────────
/** Guarda metadatos con un punto de deshacer. Devuelve si cambió algo. */
function saveMeta(svc: EditorServices, values: Partial<Record<MetaKey, string>>): boolean {
  const score = svc.score();
  if (!score) return false;
  const probe = { ...readMeta(score) };
  if (!applyMeta(probe, values).length) return false;
  svc.snapshot();
  applyMeta(score, values);
  svc.commit({ full: true });
  return true;
}

/** Lleva cursor y reproducción al primer beat del compás `barIndex` (0-based). */
function goToBar(svc: EditorServices, barIndex: number) {
  const score = svc.score();
  if (!score) return;
  const sel = svc.selection();
  const ti = pickTrack(score.tracks.length, sel.track?.index ?? null, (i) => svc.trackUi(i));
  const beat = firstBeatOfBar(score, barIndex, ti ?? 0);
  if (!beat) return;
  if (ti != null) svc.select(beat);
  svc.seekTo(beat);
  try {
    svc.api()?.scrollToCursor();
  } catch {
    /* sin cursor todavía */
  }
}

const barCount = (svc: EditorServices) => svc.score()?.masterBars.length ?? 0;
const hasScore = (svc: EditorServices) => () => (svc.score() ? true : "No hay partitura cargada");

// ── Diálogos ──────────────────────────────────────────────────────
const inputCls = "input py-1.5";

function MetaDialog({ svc, close }: { svc: EditorServices; close: () => void }) {
  const [values, setValues] = useState(() => readMeta(svc.score() ?? {}));
  const submit = () => {
    saveMeta(svc, values);
    close();
  };
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        {META_FIELDS.map((f) => (
          <label key={f.key} className={`block text-xs text-slate-400 ${f.multiline || f.key === "title" ? "col-span-2" : ""}`}>
            {f.label}
            {f.multiline ? (
              <textarea
                className={`${inputCls} mt-0.5 h-16 resize-y`}
                value={values[f.key]}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            ) : (
              <input
                className={`${inputCls} mt-0.5`}
                value={values[f.key]}
                autoFocus={f.key === "title"}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            )}
          </label>
        ))}
      </div>
      <p className="text-[11px] text-slate-500">
        Es la información de la partitura (se ve en la cabecera y se exporta). El nombre del proyecto se cambia en
        «Título y descripción del proyecto…».
      </p>
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className="btn-ghost" onClick={close}>
          Cancelar
        </button>
        <button type="submit" className="btn-primary">
          Guardar
        </button>
      </div>
    </form>
  );
}

function GoToBarDialog({ svc, close }: { svc: EditorServices; close: () => void }) {
  const count = barCount(svc);
  const cur = svc.selection().barIndex;
  const [text, setText] = useState(cur != null ? String(cur + 1) : "1");
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.select(), []);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const r = parseBarNumber(text, count);
        if (typeof r === "string") return setError(r);
        close();
        goToBar(svc, r);
      }}
    >
      <label className="block text-xs text-slate-400">
        Compás (1–{count})
        <input
          ref={ref}
          className={`${inputCls} mt-0.5`}
          inputMode="numeric"
          value={text}
          autoFocus
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
        />
      </label>
      {error && <p className="text-xs text-amber-300">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={close}>
          Cancelar
        </button>
        <button type="submit" className="btn-primary">
          Ir
        </button>
      </div>
    </form>
  );
}

function TrainerDialog({ ctl, close }: { ctl: SongController; close: () => void }) {
  const [cfg, setCfg] = useState<Record<keyof TrainerConfig, string>>(() => ({
    start: String(ctl.trainerCfg.start),
    max: String(ctl.trainerCfg.max),
    step: String(ctl.trainerCfg.step),
  }));
  const parsed = normalizeTrainer(cfg);
  const field = (k: keyof TrainerConfig, label: string, min: number, max: number) => (
    <label className="block text-xs text-slate-400">
      {label}
      <div className="mt-0.5 flex items-center gap-1">
        <input
          type="number"
          className={inputCls}
          min={min}
          max={max}
          value={cfg[k]}
          onChange={(e) => setCfg((c) => ({ ...c, [k]: e.target.value }))}
        />
        <span className="text-slate-500">%</span>
      </div>
    </label>
  );
  const save = (activate: boolean | null) => {
    ctl.setTrainerConfig(parsed);
    if (activate != null && activate !== ctl.trainerOn) ctl.setTrainer(activate);
    close();
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save(true);
      }}
    >
      <p className="text-xs text-slate-400">
        Con el bucle activo, la velocidad sube en cada vuelta desde el inicio hasta el máximo.
      </p>
      <div className="grid grid-cols-3 gap-2">
        {field("start", "Inicio", SPEED_MIN_PCT, SPEED_MAX_PCT)}
        {field("max", "Máximo", SPEED_MIN_PCT, SPEED_MAX_PCT)}
        {field("step", "Por vuelta", 1, 50)}
      </div>
      <p className="text-[11px] text-slate-500">
        {parsed.start} % → {parsed.max} %, +{parsed.step} % por vuelta (
        {Math.max(0, Math.ceil((parsed.max - parsed.start) / parsed.step))} vueltas hasta el máximo).
      </p>
      <div className="flex justify-end gap-2">
        {ctl.trainerOn ? (
          <button type="button" className="btn-ghost" onClick={() => save(false)}>
            Desactivar
          </button>
        ) : (
          <button type="button" className="btn-ghost" onClick={() => save(null)}>
            Guardar
          </button>
        )}
        <button type="submit" className="btn-primary">
          {ctl.trainerOn ? "Guardar y reiniciar" : "Activar"}
        </button>
      </div>
    </form>
  );
}

const openMeta = (svc: EditorServices) =>
  svc.openDialog({ title: "Título y autores", width: 480, render: (close) => <MetaDialog svc={svc} close={close} /> });
const openGoTo = (svc: EditorServices) =>
  svc.openDialog({ title: "Ir al compás", width: 300, render: (close) => <GoToBarDialog svc={svc} close={close} /> });
const openTrainer = (svc: EditorServices) =>
  svc.openDialog({
    title: "Entrenador de velocidad",
    width: 380,
    render: (close) => <TrainerDialog ctl={songController(svc)} close={close} />,
  });

// ── Secciones del panel ───────────────────────────────────────────
/** Repinta al cambiar un conmutador del controlador. */
function useController(svc: EditorServices): SongController {
  const ctl = songController(svc);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => ctl.subscribe(bump), [ctl]);
  return ctl;
}

/** Campo con guardado al salir (o con Intro en los de una línea). */
function MetaInput({ svc, k, label, multiline, value }: { svc: EditorServices; k: MetaKey; label: string; multiline?: boolean; value: string }) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  // Sigue al modelo (deshacer, otra partitura…) mientras no se esté escribiendo.
  useEffect(() => {
    if (!focused.current) setText(value);
  }, [value]);
  const commit = () => {
    focused.current = false;
    if (!saveMeta(svc, { [k]: text })) setText(value);
  };
  const common = {
    "aria-label": label,
    placeholder: label,
    value: text,
    onFocus: () => (focused.current = true),
    onBlur: commit,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
    className:
      "w-full rounded border border-ink-600 bg-ink-800 px-1.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:border-accent focus:outline-none",
  };
  return (
    <label className="block">
      <span className="text-[10px] uppercase tracking-wide text-slate-500">{label}</span>
      {multiline ? (
        <textarea {...common} rows={2} className={`${common.className} resize-y`} />
      ) : (
        <input
          {...common}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setText(value);
              focused.current = false;
              requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
            }
          }}
        />
      )}
    </label>
  );
}

function InfoSection({ svc }: PanelSectionProps) {
  const score = svc.score();
  const [more, setMore] = useState(false);
  if (!score) return <p className="text-xs text-slate-500">Sin partitura.</p>;
  const meta = readMeta(score);
  // Los campos poco usados se ven si tienen algo o al desplegarlos.
  const hidden = META_FIELDS.filter((f) => f.more && !meta[f.key]);
  const shown = META_FIELDS.filter((f) => more || !hidden.includes(f));
  return (
    <div className="space-y-1.5" data-testid="song-info">
      {shown.map((f) => (
        <MetaInput key={f.key} svc={svc} k={f.key} label={f.label} multiline={f.multiline} value={meta[f.key]} />
      ))}
      {hidden.length > 0 && (
        <button
          type="button"
          className="text-left text-[11px] text-slate-400 hover:text-slate-200"
          onClick={() => setMore((m) => !m)}
        >
          {more ? "Menos campos" : `Más: ${hidden.map((f) => f.label.toLowerCase()).join(", ")}`}
        </button>
      )}
    </div>
  );
}

function PlaybackSection({ svc }: PanelSectionProps) {
  const ctl = useController(svc);
  const n = barCount(svc);
  const t = ctl.trainerCfg;
  return (
    <div className="space-y-2.5" data-testid="song-playback">
      <div>
        <ToolLabel>Ir a</ToolLabel>
        <div className="flex gap-1">
          <ToolButton title="Primer compás" desc="Lleva el cursor y la reproducción al compás 1." disabled={!n} onClick={() => goToBar(svc, 0)}>
            <Icon name="chevronLeft" size={14} />
            <Icon name="chevronLeft" size={14} className="-ml-2" />
          </ToolButton>
          <ToolButton title="Ir al compás…" desc="Elige el número de compás (Ctrl+G)." disabled={!n} onClick={() => openGoTo(svc)} className="flex-1 px-2 text-xs">
            Compás…
          </ToolButton>
          <ToolButton title="Último compás" desc={`Lleva el cursor y la reproducción al compás ${n || "final"}.`} disabled={!n} onClick={() => goToBar(svc, n - 1)}>
            <Icon name="chevronRight" size={14} />
            <Icon name="chevronRight" size={14} className="-ml-2" />
          </ToolButton>
        </div>
      </div>
      <div>
        <ToolLabel>Conteo de entrada</ToolLabel>
        <div className="flex items-center gap-1.5">
          <ToolButton
            title={ctl.countIn.on ? "Quitar el conteo de entrada" : "Conteo de entrada"}
            desc="Un compás de claqueta (1, 2, 3, 4…) antes de empezar a sonar."
            active={ctl.countIn.on}
            onClick={() => ctl.setCountIn({ on: !ctl.countIn.on })}
          >
            <Icon name="metronome" size={15} />
          </ToolButton>
          <input
            type="range"
            min={5}
            max={100}
            step={5}
            aria-label="Volumen del conteo de entrada"
            title={`Volumen de la claqueta: ${Math.round(ctl.countIn.volume * 100)} %`}
            className="min-w-0 flex-1 accent-accent disabled:opacity-40"
            disabled={!ctl.countIn.on}
            value={Math.round(ctl.countIn.volume * 100)}
            onChange={(e) => ctl.setCountIn({ volume: Number(e.target.value) / 100 })}
          />
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <ToolButton
          title="Oír al editar"
          desc="Toca la nota al colocarla o cambiarla (si no está sonando la partitura)."
          active={ctl.hear}
          onClick={() => ctl.setHear(!ctl.hear)}
        >
          <Icon name={ctl.hear ? "volume" : "volumeOff"} size={15} />
        </ToolButton>
        <span className="text-xs text-slate-400">Oír al editar</span>
      </div>
      <div>
        <ToolLabel>Entrenador de velocidad</ToolLabel>
        <div className="flex items-center gap-1.5">
          <ToolButton
            title={ctl.trainerOn ? "Parar el entrenador" : "Entrenador de velocidad"}
            desc={`Con el bucle activo, sube la velocidad en cada vuelta: ${t.start} % → ${t.max} %, +${t.step} %.`}
            active={ctl.trainerOn}
            onClick={() => ctl.setTrainer(!ctl.trainerOn)}
          >
            <Icon name="loop" size={15} />
          </ToolButton>
          <span className="flex-1 text-xs text-slate-400">
            {t.start}→{t.max} %, +{t.step}
          </span>
          <ToolButton title="Configurar el entrenador" desc="Velocidad de inicio, máximo y subida por vuelta." onClick={() => openTrainer(svc)}>
            <Icon name="settings" size={14} />
          </ToolButton>
        </div>
      </div>
    </div>
  );
}

// ── Extensión ─────────────────────────────────────────────────────
export const songExtension: EditorExtension = {
  id: "song",
  actions: (svc): EditorAction[] => {
    const ctl = songController(svc);
    const scoreOk = hasScore(svc);
    const toBar = (pick: (n: number) => number) => () => {
      const n = barCount(svc);
      if (n) goToBar(svc, pick(n));
    };
    return [
      // ── Información ─────────────────────────────────────────────
      {
        id: "song.meta",
        label: "Editar título y autores…",
        keywords: "título subtítulo artista álbum autor letra música compositor copyright información canción metadatos",
        icon: "edit",
        effect: "annotation",
        menus: [
          { target: "title", section: "edit", order: 2 },
          { target: "page", section: "view", order: 2 },
        ],
        when: scoreOk,
        run: () => openMeta(svc),
      },
      {
        id: "song.info",
        label: "Información de la canción",
        keywords: "panel canción título autores",
        effect: "none",
        menus: [{ target: "title", section: "edit", order: 3 }],
        run: () => svc.showTab("song"),
      },
      // ── Reproducción ────────────────────────────────────────────
      {
        id: "song.goToBar",
        label: "Ir al compás…",
        keywords: "saltar compás número buscar posición",
        shortcut: "Ctrl+G",
        effect: "none",
        menus: [{ target: "page", section: "playback", order: 5 }],
        when: scoreOk,
        run: () => openGoTo(svc),
      },
      {
        id: "song.firstBar",
        label: "Primer compás",
        keywords: "ir inicio principio comienzo",
        effect: "none",
        when: scoreOk,
        run: toBar(() => 0),
      },
      {
        id: "song.lastBar",
        label: "Último compás",
        keywords: "ir final fin",
        effect: "none",
        when: scoreOk,
        run: toBar((n) => n - 1),
      },
      {
        id: "song.countIn",
        label: "Conteo de entrada",
        keywords: "claqueta metrónomo contar antes de empezar preconteo count in",
        icon: "metronome",
        effect: "none",
        menus: [{ target: "page", section: "playback", order: 6 }],
        checked: () => ctl.countIn.on,
        run: () => {
          ctl.setCountIn({ on: !ctl.countIn.on });
          svc.toast(ctl.countIn.on ? "Conteo de entrada activado" : "Conteo de entrada desactivado");
        },
      },
      {
        id: "song.hearEdits",
        label: "Oír al editar",
        keywords: "sonar escuchar nota al colocar cambiar reproducir audio",
        icon: "volume",
        effect: "none",
        menus: [{ target: "page", section: "playback", order: 7 }],
        checked: () => ctl.hear,
        run: () => {
          ctl.setHear(!ctl.hear);
          svc.toast(ctl.hear ? "Oír al editar: activado" : "Oír al editar: desactivado");
        },
      },
      {
        id: "song.trainer",
        label: "Entrenador de velocidad",
        keywords: "tempo bucle subir velocidad practicar estudiar lento rápido",
        icon: "loop",
        effect: "none",
        menus: [
          { target: "page", section: "playback", order: 8 },
          { target: "selection", section: "playback", order: 2 },
        ],
        checked: () => ctl.trainerOn,
        when: scoreOk,
        run: () => ctl.setTrainer(!ctl.trainerOn),
      },
      {
        id: "song.trainerSettings",
        label: "Configurar el entrenador de velocidad…",
        keywords: "tempo bucle subir velocidad practicar estudiar inicio máximo",
        icon: "settings",
        effect: "none",
        run: () => openTrainer(svc),
      },
    ];
  },
  sections: [
    { id: "song.info", tab: "song", title: "Información", order: 110, Component: InfoSection },
    { id: "song.playback", tab: "song", title: "Reproducción", order: 120, Component: PlaybackSection },
  ],
};
