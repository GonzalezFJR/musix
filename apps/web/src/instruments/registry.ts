// Catálogo de instrumentos. Cada paquete define el suyo en su carpeta; aquí solo se
// reúnen (no hace falta tocar este fichero al implementar un instrumento).
import { banjoDefinition, bassDefinition, guitarDefinition, mandolinDefinition, ukuleleDefinition } from "./fretted";
import { pianoDefinition } from "./piano";
import type { InstrumentDefinition, InstrumentKind } from "./types";
import { recorderDefinition, whistleDefinition } from "./winds";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDefinition = InstrumentDefinition<any>;

export const INSTRUMENTS: Record<InstrumentKind, AnyDefinition> = {
  piano: pianoDefinition,
  guitar: guitarDefinition,
  bass: bassDefinition,
  banjo: banjoDefinition,
  mandolin: mandolinDefinition,
  ukulele: ukuleleDefinition,
  recorder: recorderDefinition,
  whistle: whistleDefinition,
};
