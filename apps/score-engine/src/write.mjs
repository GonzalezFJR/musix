// Escritura por rangos desde alphaTex, pensada para clientes LLM (servidor MCP):
//   writeBars(score, {track, from, to?, alphatex}) → reescribe los compases from..to
//   de UNA pista con el contenido del texto.
//
// alphaTex no representa todo lo que guarda un `.mu6` (algunos efectos, articulaciones
// de percusión…), así que reemplazar el rango entero degradaría lo que el modelo no ha
// tocado. Por eso se hace un merge a tres bandas:
//   · base   = lo que devuelve read_bars para ese rango, reimportado;
//   · theirs = el texto que envía el cliente, importado;
//   · ours   = la partitura guardada.
// Solo cambia lo que difiere entre base y theirs: cada propiedad de compás o de
// master bar, y cada voz completa. Lo que el cliente devuelve tal cual lo leyó se
// queda exactamente como estaba en la partitura.
import * as at from "@coderline/alphatab";
import { M, finish, fromJsonObject, makeEmptyBar, makeMasterBar, toJsonObject } from "./build.mjs";
import { sliceToTex } from "./read.mjs";

const texSettings = new at.Settings();

// Propiedades que no se comparan ni se copian: identidad, posición calculada y maquetación.
const SKIP_MASTERBAR = new Set(["start", "displayscale", "displaywidth"]);
const SKIP_BAR = new Set(["id", "voices", "displayscale", "displaywidth"]);

const SEVERITY = ["hint", "warning", "error"];

function diagnosticsOf(importer) {
  const out = [];
  for (const bag of [importer.lexerDiagnostics, importer.parserDiagnostics, importer.semanticDiagnostics]) {
    for (const d of bag?.items ?? []) out.push(d);
  }
  return out;
}

function errorDiagnostics(err) {
  const out = [];
  for (let e = err; e; e = e.inner ?? e.cause) {
    if (typeof e.iterateDiagnostics === "function") for (const d of e.iterateDiagnostics()) out.push(d);
  }
  return out;
}

function describe(d, lineOffset) {
  const line = d.start?.line != null ? d.start.line - lineOffset : null;
  const where = line != null && line > 0 ? `línea ${line}, col ${d.start.col}: ` : "";
  return `${where}${d.message}`;
}

// Importa alphaTex. Errores → excepción con la lista de diagnósticos (líneas relativas
// al texto del cliente, no a la cabecera que añadimos).
function importTex(text, lineOffset = 0) {
  const importer = new at.importer.AlphaTexImporter();
  importer.initFromString(text, texSettings);
  let score;
  try {
    score = importer.readScore();
  } catch (err) {
    const diags = errorDiagnostics(err).filter((d) => SEVERITY[d.severity] === "error" || d.severity >= 2);
    const lines = (diags.length ? diags : errorDiagnostics(err)).slice(0, 8).map((d) => describe(d, lineOffset));
    const detail = lines.length ? lines.join("; ") : String(err?.message ?? err);
    throw new Error(`alphaTex no válido: ${detail}`);
  }
  const warnings = diagnosticsOf(importer)
    .filter((d) => d.severity === 1)
    .slice(0, 8)
    .map((d) => describe(d, lineOffset));
  return { score, warnings };
}

// ── Comparación ignorando identidades ───────────────────────────────
function stripIds(value) {
  if (Array.isArray(value)) return value.map(stripIds);
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      if (k === "id" || k.endsWith("noteid")) continue;
      out[k] = stripIds(value[k]);
    }
    return out;
  }
  return value;
}
const same = (a, b) => JSON.stringify(stripIds(a)) === JSON.stringify(stripIds(b));

// Copia en `ours` las propiedades que cambiaron de base a theirs. Sin base, todas.
function mergeProps(ours, base, theirs, skip) {
  const keys = new Set([...Object.keys(theirs), ...Object.keys(base ?? {})]);
  let changed = false;
  for (const k of keys) {
    if (skip.has(k)) continue;
    if (base && same(base[k], theirs[k])) continue;
    if (theirs[k] === undefined) delete ours[k];
    else ours[k] = structuredClone(theirs[k]);
    changed = true;
  }
  return changed;
}

// ── Identificadores ─────────────────────────────────────────────────
function maxIds(obj) {
  const max = { bar: -1, voice: -1, beat: -1, note: -1 };
  for (const tr of obj.tracks) for (const st of tr.staves) for (const bar of st.bars) {
    max.bar = Math.max(max.bar, bar.id ?? -1);
    for (const v of bar.voices) {
      max.voice = Math.max(max.voice, v.id ?? -1);
      for (const b of v.beats) {
        max.beat = Math.max(max.beat, b.id ?? -1);
        for (const n of b.notes) max.note = Math.max(max.note, n.id ?? -1);
      }
    }
  }
  return max;
}

// Desplaza los ids de lo que se injerta para que no choquen con los de la partitura.
// El desplazamiento es el mismo para todo lo injertado: las referencias entre notas
// injertadas (ligaduras de un compás nuevo al siguiente) siguen apuntando bien.
function shiftVoice(voice, off) {
  const v = structuredClone(voice);
  if (v.id != null) v.id += off.voice;
  for (const b of v.beats) {
    if (b.id != null) b.id += off.beat;
    for (const n of b.notes) {
      if (n.id != null) n.id += off.note;
      for (const k of Object.keys(n)) if (k.endsWith("noteid") && typeof n[k] === "number") n[k] += off.note;
    }
  }
  return v;
}

// Quita referencias a notas que ya no existen (estaban en voces reemplazadas o fuera
// del rango importado). Sin el id, AlphaTab busca el origen de la ligadura por sí mismo.
function dropDanglingRefs(obj) {
  const ids = new Set();
  const notes = [];
  for (const tr of obj.tracks) for (const st of tr.staves) for (const bar of st.bars) for (const v of bar.voices) {
    for (const b of v.beats) for (const n of b.notes) { ids.add(n.id); notes.push(n); }
  }
  for (const n of notes) {
    let dropped = false;
    for (const k of Object.keys(n)) {
      if (!k.endsWith("noteid") || ids.has(n[k])) continue;
      delete n[k];
      dropped = true;
      if (k === "sluroriginnoteid") n.isslurdestination = false;
    }
    // Con otras referencias aún presentes AlphaTab no busca el origen de la ligadura.
    if (dropped && n.istiedestination && n.tieoriginnoteid === undefined &&
        Object.keys(n).some((k) => k.endsWith("noteid"))) {
      n.istiedestination = false;
    }
  }
}

// Los beats injertados apuntan a acordes del pentagrama importado (`chordid`): se
// copian al pentagrama de destino. Si el id ya existe con otro acorde, se renombra.
// Un acorde que vuelve igual que se leyó (aunque alphaTex lo haya normalizado, p. ej.
// sin diagrama → "x x x x x x") se resuelve al original del mismo nombre.
function adoptChords(outStaff, theirsStaff, baseStaff, voice) {
  for (const b of voice.beats) {
    const id = b.chordid;
    if (id == null || !theirsStaff.chords?.[id]) continue;
    const chord = theirsStaff.chords[id];
    outStaff.chords ??= {};
    let existing = Object.keys(outStaff.chords).find((k) => same(outStaff.chords[k], chord));
    if (existing === undefined && Object.values(baseStaff?.chords ?? {}).some((c) => same(c, chord))) {
      existing = Object.keys(outStaff.chords).find((k) => outStaff.chords[k].name === chord.name);
    }
    if (existing !== undefined) { b.chordid = existing; continue; }
    let key = id;
    for (let n = 2; outStaff.chords[key]; n++) key = `${id}~${n}`;
    outStaff.chords[key] = structuredClone(chord);
    b.chordid = key;
  }
}

function countNotes(bar) {
  let c = 0;
  for (const v of bar.voices) for (const b of v.beats) c += b.notes.length;
  return c;
}

// Cabecera (\track, \staff, \tuning…) de la pista tal como la escribe read_bars.
function headerFor(obj, t, bar) {
  const { text } = sliceToTex(obj, t, bar, bar);
  const lines = text.split("\n");
  const end = lines.findIndex((l) => /^\s*\/\/ bar /.test(l));
  return (end < 0 ? lines : lines.slice(0, end)).join("\n");
}

function asIndex(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} debe ser un entero ≥ 0`);
  return n;
}

// Añade compases vacíos (en todas las pistas y pentagramas) hasta tener `count`.
function growScore(score, count) {
  while (score.masterBars.length < count) {
    const last = score.masterBars[score.masterBars.length - 1];
    score.addMasterBar(makeMasterBar(last?.timeSignatureNumerator ?? 4, last?.timeSignatureDenominator ?? 4));
    const idx = score.masterBars.length - 1;
    for (const track of score.tracks) for (const staff of track.staves) staff.addBar(makeEmptyBar(score, idx));
  }
}

export const MAX_WRITE_BARS = 64;

export function writeBars(score, { track = 0, from = 0, to = null, alphatex = "" } = {}) {
  const t = asIndex(track, "track");
  const target = score.tracks[t];
  if (!target) throw new Error(`No existe la pista ${t} (hay ${score.tracks.length})`);
  const total = score.masterBars.length;
  const start = asIndex(from, "from");
  if (start > total) throw new Error(`\`from\` (${start}) no puede pasar del final: la partitura tiene ${total} compases (puedes empezar en ${total} para añadir al final)`);
  const text = String(alphatex ?? "");
  if (!text.trim()) throw new Error("El texto alphaTex está vacío");

  // 1) theirs: el texto del cliente. Sin \track, le ponemos la cabecera de la pista
  //    para que trastes, afinación y pentagramas signifiquen lo mismo que al leer.
  const ours = toJsonObject(score);
  const headerBar = Math.min(start, total - 1);
  let source = text;
  let lineOffset = 0;
  if (!/^\s*\\track\b/m.test(text)) {
    const header = headerFor(ours, t, headerBar);
    source = `${header}\n${text}`;
    lineOffset = header.split("\n").length;
  }
  const { score: theirsScore, warnings } = importTex(source, lineOffset);
  const theirsTrack = theirsScore.tracks[0];
  if (theirsScore.tracks.length > 1) throw new Error("El texto trae varias pistas (\\track); escribe una sola");
  if (theirsTrack.staves.length > target.staves.length) {
    throw new Error(`El texto trae ${theirsTrack.staves.length} pentagramas y la pista ${t} tiene ${target.staves.length}`);
  }

  // 2) Rango y número de compases.
  const written = theirsScore.masterBars.length;
  const end = to === null || to === undefined ? start + written - 1 : asIndex(to, "to");
  if (end < start) throw new Error("`to` no puede ser menor que `from`");
  const count = end - start + 1;
  if (count > MAX_WRITE_BARS) throw new Error(`Como mucho ${MAX_WRITE_BARS} compases por escritura (pediste ${count})`);
  if (written > count) {
    throw new Error(`El texto trae ${written} compases y el rango ${start}..${end} tiene ${count}`);
  }
  // alphaTex descarta compases vacíos al final: los que falten quedan vacíos.
  growScore(theirsScore, count);
  finish(theirsScore);
  const theirs = toJsonObject(theirsScore);

  // 3) base: el mismo rango tal como lo leería el cliente, reimportado.
  let base = null;
  const baseEnd = Math.min(end, total - 1);
  if (start < total) {
    try {
      const baseScore = importTex(sliceToTex(ours, t, start, baseEnd).text).score;
      growScore(baseScore, baseEnd - start + 1); // también pierde los vacíos del final
      finish(baseScore);
      base = toJsonObject(baseScore);
    } catch {
      warnings.push("No se pudo comparar con el original: se reescriben todos los compases del rango");
    }
  }

  // 4) Si el rango pasa del final, la partitura crece (compases vacíos en las demás pistas).
  const added = Math.max(0, end + 1 - total);
  if (added) {
    growScore(score, end + 1);
    finish(score);
  }
  const out = added ? toJsonObject(score) : ours;

  // 5) Merge.
  const max = maxIds(out);
  const off = { voice: max.voice + 1, beat: max.beat + 1, note: max.note + 1 };
  const changedBars = new Set();
  const outTrack = out.tracks[t];
  for (let i = 0; i < count; i++) {
    const j = start + i;
    const inBase = base && j <= baseEnd ? i : -1;
    if (mergeProps(out.masterbars[j], inBase >= 0 ? base.masterbars[i] : null, theirs.masterbars[i], SKIP_MASTERBAR)) {
      changedBars.add(j);
    }
    theirs.tracks[0].staves.forEach((tStaff, s) => {
      const tBar = tStaff.bars[i];
      const oBar = outTrack.staves[s].bars[j];
      const bBar = inBase >= 0 ? base.tracks[0].staves[s]?.bars[i] : null;
      if (mergeProps(oBar, bBar, tBar, SKIP_BAR)) changedBars.add(j);
      const voices = Math.max(tBar.voices.length, bBar?.voices.length ?? 0);
      const merged = [];
      const inject = (tv) => {
        const voice = shiftVoice(tv, off);
        adoptChords(outTrack.staves[s], tStaff, base?.tracks[0].staves[s], voice);
        return voice;
      };
      for (let v = 0; v < voices; v++) {
        const tv = tBar.voices[v], bv = bBar?.voices[v], ov = oBar.voices[v];
        if (bv && tv && same(bv, tv) && ov) { merged.push(ov); continue; } // sin cambios
        if (!tv) { // el cliente quitó la voz
          if (!bv && ov) merged.push(ov);
          else changedBars.add(j);
          continue;
        }
        merged.push(inject(tv));
        changedBars.add(j);
      }
      // Voces que alphaTex no devolvió (no estaban ni en base ni en theirs): se quedan.
      for (let v = voices; v < oBar.voices.length; v++) merged.push(oBar.voices[v]);
      if (!merged.length) merged.push(inject(tBar.voices[0]));
      oBar.voices = merged;
    });
  }
  dropDanglingRefs(out);

  // 6) Validación: si AlphaTab no lo acepta, no se guarda nada.
  const result = fromJsonObject(out);
  finish(result);
  const notes = {};
  for (let i = 0; i < count; i++) {
    notes[start + i] = result.tracks[t].staves.reduce((acc, st) => acc + countNotes(st.bars[start + i]), 0);
  }
  return {
    score: result,
    summary: {
      track: t,
      from: start,
      to: end,
      bars: result.masterBars.length,
      changedBars: [...changedBars].sort((a, b) => a - b),
      addedBars: added,
      notes,
      ...(warnings.length ? { warnings } : {}),
    },
  };
}
