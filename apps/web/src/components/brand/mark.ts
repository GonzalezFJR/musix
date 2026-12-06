// Marca µ6, diseño «monolínea» (decidido el 6 dic 2026): un solo grosor, cuenco de
// la µ semicircular (r 16) y 6 = círculo (r 15) con espina tangente.
//
// Cada trazo de µ6 tiene su pareja en ♪♭ con el MISMO número de curvas cúbicas, así
// que la animación interpola número a número y cada trazo viaja directo a su forma
// (sin remuestrear ni retorcerse). Si se retoca un trazado, hay que mantener la misma
// estructura de comandos en las dos versiones. Generado con la geometría de la
// página de opciones (scratch), redondeado a centésimas.

export const MARK_VIEWBOX = "22 18 104 92";
export const MARK_STROKE = 7;

export type MarkPart = "stem" | "bowl" | "rstem" | "spine" | "loop";
export const MARK_PARTS: MarkPart[] = ["stem", "bowl", "rstem", "spine", "loop"];
// La µ va en el color del texto; el 6 en el teal de marca.
export const SIX_PARTS = new Set<MarkPart>(["spine", "loop"]);

/** µ6 en reposo. */
export const MU6: Record<MarkPart, string> = {
  stem: "M30,44 C30,54 30,64 30,74 C30,84 30,94 30,104",
  // Semicírculo + dos tramos colapsados en su extremo: al animar se abren y cierran la cabeza.
  bowl: "M30,64 C30,72.84 37.16,80 46,80 C54.84,80 62,72.84 62,64 C62,64 62,64 62,64 C62,64 62,64 62,64",
  rstem: "M62,44 C62,50 62,56 62,62 C62,68 62,74 62,80",
  spine: "M114,31 C110.5,27.5 104,26 98.25,30.38 C92.5,34.75 87.5,45 87,65",
  loop: "M87,65 C87,73.28 93.72,80 102,80 C110.28,80 117,73.28 117,65 C117,56.72 110.28,50 102,50 C93.72,50 87,56.72 87,65",
};

/** ♪♭: corchea (plica arriba, cabeza inclinada -20°) y bemol. */
export const NOTE_FLAT: Record<MarkPart, string> = {
  stem: "M56.28,26 C56.28,35.48 56.28,44.97 56.28,54.45 C56.28,63.93 56.28,73.41 56.28,82.9",
  bowl: "M33.72,91.1 C35.35,95.57 41.71,97.35 47.94,95.08 C54.17,92.81 57.9,87.36 56.28,82.9 C54.65,78.43 48.29,76.65 42.06,78.92 C35.83,81.19 32.1,86.64 33.72,91.1",
  rstem: "M56.28,26 C57.28,33 61.78,37.5 65.53,42.75 C69.28,48 72.28,54 70.28,64",
  spine: "M96,24 C96,33.67 96,43.33 96,53 C96,62.67 96,72.33 96,82",
  loop: "M96,82 C101,79.5 106,76.75 109.63,73.5 C113.25,70.25 115.5,66.5 115,62 C114.5,57.5 111.5,55.5 107.75,55.63 C104,55.75 99.5,58 96,62",
};
