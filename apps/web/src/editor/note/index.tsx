// Extensión «Nota y efectos» (P3): acciones (actions.ts) y secciones de la pestaña «Nota».
// Los botones del panel ejecutan las mismas acciones del registro, así que respetan el
// candado y la disponibilidad igual que el clic derecho y la paleta.
import type { ReactNode } from "react";

import { ToolButton, ToolLabel } from "../../components/viewer/ToolControls";
import MusicGlyph from "../../components/ui/MusicGlyph";
import { actionLabel, availability, runAction } from "../registry";
import type { EditorExtension, EditorServices, EditorSelection, PanelSectionProps } from "../types";
import { noteActions, noteActionsById } from "./actions";
import {
  ACCIDENTALS,
  HARMONICS,
  OTTAVAS,
  TREMOLOS,
  TUPLETS,
  fingerOptions,
  isKeyboardBeat,
  isPercussionBeat,
  isStringedBeat,
  usesPianoFingering,
} from "./ops";

// ── Piezas del panel ──────────────────────────────────────────────

interface BtnProps {
  svc: EditorServices;
  sel: EditorSelection;
  id: string;
  desc?: string;
  /** Título del tooltip (por defecto, la etiqueta de la acción). */
  title?: string;
  children: ReactNode;
}

/** Botón de una acción registrada: activo si está marcada, desactivado con su motivo. */
function Act({ svc, sel, id, desc, title, children }: BtnProps) {
  const a = noteActionsById(svc).get(id);
  if (!a) return null;
  const c = { svc, sel };
  const av = availability(a, c);
  if (!av.visible) return null;
  return (
    <ToolButton
      title={title ?? actionLabel(a, c)}
      desc={av.reason ?? desc}
      active={!!a.checked?.(c)}
      disabled={!av.enabled}
      onClick={() => runAction(a, c)}
      className="px-1"
    >
      {children}
    </ToolButton>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mb-2 last:mb-0">
      <ToolLabel>{label}</ToolLabel>
      <div className="flex flex-wrap items-center gap-1">{children}</div>
    </div>
  );
}

const Txt = ({ children, italic }: { children: ReactNode; italic?: boolean }) => (
  <span className={`text-[11px] font-semibold leading-none ${italic ? "italic" : ""}`}>{children}</span>
);

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-[11px] text-slate-500">{children}</p>;
}

const anyBeat = (sel: EditorSelection) => sel.beat ?? sel.beats[0] ?? null;

// ── Secciones ─────────────────────────────────────────────────────

function RhythmPitch({ svc, sel }: PanelSectionProps) {
  if (!sel.beat) return <Hint>Selecciona una nota o posición.</Hint>;
  const p = { svc, sel };
  return (
    <>
      <Group label="Ritmo">
        <Act {...p} id="note.figure.64" desc="Figura de 1/64">
          <Txt>64</Txt>
        </Act>
        <Act {...p} id="note.doubleDot" desc="Alarga la figura tres cuartos de su valor">
          <MusicGlyph name="dotted" size={18} />
          <span className="-ml-1 text-[14px] leading-none">.</span>
        </Act>
        {TUPLETS.map((t) => (
          <Act key={t.num} {...p} id={`note.tuplet.${t.num}`} desc={`${t.num} figuras en el tiempo de ${t.den}`}>
            <Txt italic>{t.num}</Txt>
          </Act>
        ))}
      </Group>
      {!isPercussionBeat(sel.beat) && (
        <Group label="Alteración">
          {ACCIDENTALS.map((a) => (
            <Act key={a.key} {...p} id={`note.accidental.${a.key}`} desc="Escribe la misma altura con esta alteración">
              <span className="text-[16px] leading-none">{a.symbol}</span>
            </Act>
          ))}
          <Act {...p} id="note.accidental.auto" desc="La alteración que pida la armadura">
            <Txt>Auto</Txt>
          </Act>
          <Act {...p} id="note.enharmonic" desc="Cambia la grafía sin cambiar el sonido (Do♯ ↔ Re♭)">
            <Txt>♯⇄♭</Txt>
          </Act>
        </Group>
      )}
    </>
  );
}

function ArticulationOrnaments({ svc, sel }: PanelSectionProps) {
  if (!sel.beat) return <Hint>Selecciona una nota o posición.</Hint>;
  const p = { svc, sel };
  const pitched = !isPercussionBeat(sel.beat);
  return (
    <>
      <Group label="Dinámica y articulación">
        <Act {...p} id="note.dynamics.ppp" desc="Pianississimo: muy, muy suave">
          <Txt italic>ppp</Txt>
        </Act>
        <Act {...p} id="note.dynamics.fff" desc="Fortississimo: muy, muy fuerte">
          <Txt italic>fff</Txt>
        </Act>
        <Act {...p} id="note.tenuto" desc="Sostener la nota todo su valor">
          <span className="text-[15px] font-bold leading-none">–</span>
        </Act>
        <Act {...p} id="note.ghost" desc="Nota fantasma: entre paréntesis y más suave">
          <Txt>( )</Txt>
        </Act>
      </Group>
      <Group label="Adornos">
        <Act {...p} id="note.grace.before" desc="Se toca antes del pulso (roba tiempo a la anterior)">
          <MusicGlyph name="eighth" size={14} />
          <span className="text-[10px] leading-none">←</span>
        </Act>
        <Act {...p} id="note.grace.on" desc="Se toca en el pulso (roba tiempo a la principal)">
          <MusicGlyph name="eighth" size={14} />
          <span className="text-[10px] leading-none">↓</span>
        </Act>
        {pitched && (
          <>
            <Act {...p} id="note.trill.whole" desc="Alterna con la nota un tono por encima">
              <Txt italic>tr</Txt>
            </Act>
            <Act {...p} id="note.trill.half" desc="Alterna con la nota un semitono por encima">
              <Txt italic>tr½</Txt>
            </Act>
          </>
        )}
        {TREMOLOS.map((t) => (
          <Act key={t.marks} {...p} id={`note.tremolo.${t.marks}`} desc="Repetición rápida de la nota">
            <Txt>{"/".repeat(t.marks)}</Txt>
          </Act>
        ))}
        {pitched && (
          <>
            <Act {...p} id="note.arpeggioUp" desc="Acorde arpegiado de grave a agudo">
              <Txt>≀↑</Txt>
            </Act>
            <Act {...p} id="note.arpeggioDown" desc="Acorde arpegiado de agudo a grave">
              <Txt>≀↓</Txt>
            </Act>
          </>
        )}
      </Group>
      {pitched && (
        <Group label="Octava">
          {OTTAVAS.map((o) => (
            <Act key={o.key} {...p} id={`note.ottava.${o.key}`} desc="Se escribe desplazada; suena igual">
              <Txt italic>{o.key}</Txt>
            </Act>
          ))}
        </Group>
      )}
    </>
  );
}

function StringEffects({ svc, sel }: PanelSectionProps) {
  const b = anyBeat(sel);
  if (!b) return <Hint>Selecciona una nota.</Hint>;
  if (!isStringedBeat(b)) return <Hint>Solo en pistas de cuerda.</Hint>;
  const p = { svc, sel };
  return (
    <>
      <Group label="Técnica">
        <Act {...p} id="note.letRing" desc="La nota sigue sonando (let ring)">
          <Txt>L.R.</Txt>
        </Act>
        <Act {...p} id="note.dead" desc="Nota apagada, sin altura (×)">
          <Txt>×</Txt>
        </Act>
        <Act {...p} id="note.tap" desc="Tapping con la mano derecha (T)">
          <Txt>T</Txt>
        </Act>
        <Act {...p} id="note.slap" desc="Slap: golpe con el pulgar (S)">
          <Txt>S</Txt>
        </Act>
        <Act {...p} id="note.pop" desc="Pop: tirón de la cuerda (P)">
          <Txt>P</Txt>
        </Act>
      </Group>
      <Group label="Rasgueo y púa">
        <Act {...p} id="note.brushDown" desc="Rasgueo de la cuerda grave a la aguda">
          <Txt>↓</Txt>
        </Act>
        <Act {...p} id="note.brushUp" desc="Rasgueo de la cuerda aguda a la grave">
          <Txt>↑</Txt>
        </Act>
        <Act {...p} id="note.pickDown" desc="Golpe de púa hacia abajo">
          <Txt>⊓</Txt>
        </Act>
        <Act {...p} id="note.pickUp" desc="Golpe de púa hacia arriba">
          <Txt>V</Txt>
        </Act>
      </Group>
      <Group label="Armónico">
        {HARMONICS.map((h) => (
          <Act key={h.key} {...p} id={`note.harmonic.${h.key}`} title={`Armónico: ${h.label.toLowerCase()}`}>
            <Txt>{{ natural: "N", artificial: "A", pinch: "P", tap: "T", semi: "S" }[h.key]}</Txt>
          </Act>
        ))}
      </Group>
    </>
  );
}

function Keyboard({ svc, sel }: PanelSectionProps) {
  const b = anyBeat(sel);
  if (!b) return <Hint>Selecciona una posición.</Hint>;
  if (!isKeyboardBeat(b)) return <Hint>Solo en pistas de piano.</Hint>;
  const p = { svc, sel };
  return (
    <Group label="Pedal de resonancia">
      <Act {...p} id="note.pedal.down" desc="Pisa el pedal al empezar esta posición (Ped.)">
        <Txt italic>Ped.</Txt>
      </Act>
      <Act {...p} id="note.pedal.up" desc="Suelta el pedal al empezar esta posición (*)">
        <Txt>✱</Txt>
      </Act>
      {sel.beats.length > 1 && (
        <Act {...p} id="note.pedal.range" desc="Pisa al empezar la selección y suelta al terminarla">
          <Txt italic>Ped.…✱</Txt>
        </Act>
      )}
    </Group>
  );
}

function Fingering({ svc, sel }: PanelSectionProps) {
  const b = anyBeat(sel);
  if (!b || !(sel.note || sel.beats.some((x) => x.notes?.length))) return <Hint>Selecciona una nota.</Hint>;
  if (isPercussionBeat(b)) return <Hint>No aplica a la percusión.</Hint>;
  const piano = usesPianoFingering(b);
  const p = { svc, sel };
  const key = (f: number) => ({ 0: "thumb", 1: "index", 2: "middle", 3: "annular", 4: "little", [-1]: "open" })[f];
  return (
    <>
      {(["left", "right"] as const).map((hand) => (
        <Group key={hand} label={hand === "left" ? "Mano izquierda" : "Mano derecha"}>
          {fingerOptions(hand, piano).map((o) => (
            <Act key={o.finger} {...p} id={`note.finger.${hand}.${key(o.finger as number)}`}>
              <Txt>{o.symbol}</Txt>
            </Act>
          ))}
        </Group>
      ))}
      <Act {...p} id="note.finger.clear">
        <Txt>Quitar</Txt>
      </Act>
    </>
  );
}

/** Sección de un tipo de instrumento: sin selección se muestra; en otro instrumento, se oculta. */
function onlyIf(sel: EditorSelection, test: (b: NonNullable<ReturnType<typeof anyBeat>>) => boolean) {
  const b = anyBeat(sel);
  return !b || test(b);
}

export const noteExtension: EditorExtension = {
  id: "note",
  actions: noteActions,
  sections: [
    { id: "note.rhythmPitch", tab: "note", title: "Ritmo y altura", order: 110, Component: RhythmPitch },
    { id: "note.ornaments", tab: "note", title: "Articulación y adornos", order: 120, Component: ArticulationOrnaments },
    { id: "note.strings", tab: "note", title: "Efectos de cuerda", order: 130, Component: StringEffects, when: (sel) => onlyIf(sel, isStringedBeat) },
    { id: "note.keyboard", tab: "note", title: "Teclado", order: 140, Component: Keyboard, when: (sel) => onlyIf(sel, isKeyboardBeat) },
    { id: "note.fingering", tab: "note", title: "Digitación", order: 150, Component: Fingering },
  ],
};
