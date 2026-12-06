// Extensiones activas del editor, en orden. Cada paquete añade aquí la suya (una línea).
import { coreExtension } from "./core";
import { trackExtension } from "./track";
import type { EditorExtension } from "./types";

export const EXTENSIONS: EditorExtension[] = [coreExtension, trackExtension];
