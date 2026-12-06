// Extensiones activas del editor, en orden. Cada paquete añade aquí la suya (una línea).
import { coreExtension } from "./core";
import { noteExtension } from "./note";
import type { EditorExtension } from "./types";

export const EXTENSIONS: EditorExtension[] = [coreExtension, noteExtension];
