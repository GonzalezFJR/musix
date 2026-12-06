// Importar y exportar ficheros de partitura con AlphaTab (fase M4 del MCP).
//
//   importBytes(bytes)            → Score (GP3-8, GPX, MusicXML, Capella, MuseScore…)
//   exportScore(score, format)    → {bytes, ext, mime}
//   trackMidis(score, tracks?)    → [{track, name, bytes}]  un MIDI por pista (render MP3)
//
// La web hace lo mismo en el navegador (ScoreViewer: import/export; lib/midi.ts:
// MIDI); aquí se replica para que el servidor pueda hacerlo sin navegador.
import * as at from "@coderline/alphatab";
import { M, settings } from "./build.mjs";

export const EXPORT_FORMATS = {
  gp: { ext: ".gp", mime: "application/octet-stream" },
  musescore: { ext: ".mscz", mime: "application/octet-stream" },
  midi: { ext: ".mid", mime: "audio/midi" },
  alphatex: { ext: ".atex", mime: "text/plain; charset=utf-8" },
};

export function importBytes(bytes) {
  let score;
  try {
    score = at.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
  } catch (err) {
    const why = err && err.message ? err.message : String(err);
    throw new Error(`No se pudo leer el fichero (formato no reconocido o dañado): ${why}`);
  }
  if (!score.tracks.length) throw new Error("El fichero no contiene pistas");
  return score;
}

// Copia por JSON, como hace la web: exportar no debe tocar la partitura original.
function cloneScore(score) {
  return M.JsonConverter.jsonToScore(M.JsonConverter.scoreToJson(score), settings);
}

function midiOf(score, includes) {
  const clone = cloneScore(score);
  const kept = clone.tracks.filter((t) => includes.has(t.index));
  for (const t of kept) {
    t.playbackInfo.isMute = false;
    t.playbackInfo.isSolo = false;
  }
  kept.forEach((t, i) => (t.index = i));
  clone.tracks = kept;
  const midi = new at.midi.MidiFile();
  midi.format = at.midi.MidiFileFormat.MultiTrack;
  const handler = new at.midi.AlphaSynthMidiFileHandler(midi, true);
  new at.midi.MidiFileGenerator(clone, settings, handler).generate();
  return midi.toBinary();
}

export function exportScore(score, format) {
  const spec = EXPORT_FORMATS[format];
  if (!spec) {
    throw new Error(`Formato de exportación desconocido: ${format}. Opciones: ${Object.keys(EXPORT_FORMATS).join(", ")}`);
  }
  let bytes;
  switch (format) {
    case "gp":
      bytes = new at.exporter.Gp7Exporter().export(cloneScore(score), settings);
      break;
    case "musescore":
      bytes = new at.exporter.MuseScoreExporter().export(cloneScore(score), settings);
      break;
    case "midi":
      bytes = midiOf(score, new Set(score.tracks.map((t) => t.index)));
      break;
    case "alphatex":
      bytes = new TextEncoder().encode(new at.exporter.AlphaTexExporter().exportToString(cloneScore(score), settings));
      break;
  }
  return { bytes, ...spec };
}

// Un MIDI por pista (cada uno con su volumen y balance), como el export MP3 de la
// web: el render sintetiza cada pista con su instrumento y luego las mezcla.
export function trackMidis(score, tracks = null) {
  const wanted = tracks && tracks.length ? tracks : score.tracks.map((t) => t.index);
  return wanted.map((i) => {
    if (!Number.isInteger(i) || i < 0 || i >= score.tracks.length) {
      throw new Error(`Pista ${i} fuera de rango (hay ${score.tracks.length})`);
    }
    return { track: i, name: score.tracks[i].name, bytes: midiOf(score, new Set([i])) };
  });
}
