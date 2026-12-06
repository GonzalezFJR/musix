// Extensiones activas del editor, en orden. Cada paquete añade aquí la suya (una línea).
import { barExtension } from "./bar";
import { coreExtension } from "./core";
import { noteExtension } from "./note";
import { songExtension } from "./song";
import { trackExtension } from "./track";
import type { EditorExtension } from "./types";

export const EXTENSIONS: EditorExtension[] = [coreExtension, trackExtension, barExtension, noteExtension, songExtension];
