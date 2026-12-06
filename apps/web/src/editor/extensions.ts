// Extensiones activas del editor, en orden. Cada paquete añade aquí la suya (una línea).
import { coreExtension } from "./core";
import { songExtension } from "./song";
import type { EditorExtension } from "./types";

export const EXTENSIONS: EditorExtension[] = [coreExtension, songExtension];
