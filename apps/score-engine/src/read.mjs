// Lectura acotada de una partitura, pensada para clientes LLM (servidor MCP):
//   overview(score)        → resumen: metadatos, pistas, nº de compases, cambios de
//                            compás/tempo/armadura, secciones y repeticiones.
//   readBars(score, opts)  → un rango de compases de UNA pista, en alphaTex (compacto,
//                            ~290 caracteres por compás) o en la IR JSON.
// Nunca devuelve la partitura entera: un `.mu6` real pesa megas. Los índices de pista
// y compás son 0-based, como en la Score API.
import * as at from "@coderline/alphatab";
import { M, toJsonObject } from "./build.mjs";
import { barToIr, midiToName } from "./ir.mjs";

export const DEFAULT_MAX_CHARS = 20000;
const META_KEYS = ["album", "artist", "copyright", "instructions", "music", "notices", "subtitle", "title", "words", "tab"];
const LAYOUT_KEYS = ["style", "stylesheet", "systemslayout", "defaultsystemslayout"];

// Exportador con comentarios: los reescribimos como etiquetas `// bar N` absolutas.
const texSettings = new at.Settings();
texSettings.exporter.comments = true;
texSettings.exporter.indent = 1;

const MAJOR = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];
const MINOR = ["Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "F#m", "C#m", "G#m", "D#m", "A#m"];

function keyName(bar) {
  const i = (bar?.keySignature ?? 0) + 7;
  const names = bar?.keySignatureType === 1 ? MINOR : MAJOR;
  return names[i] ?? "C";
}

function barHasNotes(bar) {
  return bar.voices.some((v) => v.beats.some((b) => b.notes.length > 0));
}

// [[from, to], …] con los tramos de compases en los que la pista suena.
function activeRanges(track) {
  const count = track.staves[0]?.bars.length ?? 0;
  const ranges = [];
  let start = -1;
  for (let i = 0; i < count; i++) {
    const active = track.staves.some((st) => st.bars[i] && barHasNotes(st.bars[i]));
    if (active && start < 0) start = i;
    if (!active && start >= 0) { ranges.push([start, i - 1]); start = -1; }
  }
  if (start >= 0) ranges.push([start, count - 1]);
  return ranges;
}

function trackSummary(track, index) {
  const staff = track.staves[0];
  const tunings = staff?.stringTuning?.tunings ?? [];
  const percussion = Boolean(staff?.isPercussion) || track.playbackInfo.primaryChannel === 9;
  const out = {
    index,
    name: track.name,
    midiProgram: track.playbackInfo.program,
    notation: percussion ? "percussion" : staff?.showTablature && tunings.length ? "tab" : "standard",
    staves: track.staves.length,
    activeBars: activeRanges(track),
  };
  if (tunings.length && !percussion) {
    out.tuning = tunings.map(midiToName); // de la cuerda 1 (aguda) a la más grave
    if (staff.capo) out.capo = staff.capo;
  }
  return out;
}

function endings(mask) {
  const out = [];
  for (let i = 0; i < 8; i++) if (mask & (1 << i)) out.push(i + 1);
  return out;
}

export function overview(score) {
  const time = [], tempo = [], key = [], sections = [], repeats = [];
  const firstStaff = score.tracks[0]?.staves[0];
  let lastTime = "", lastTempo = null, lastKey = "";
  score.masterBars.forEach((mb, bar) => {
    const ts = `${mb.timeSignatureNumerator}/${mb.timeSignatureDenominator}`;
    if (ts !== lastTime) { time.push({ bar, time: ts }); lastTime = ts; }
    for (const a of mb.tempoAutomations ?? []) {
      if (a.value === lastTempo) continue;
      tempo.push(a.ratioPosition > 0 ? { bar, bpm: a.value, at: Number(a.ratioPosition.toFixed(3)) } : { bar, bpm: a.value });
      lastTempo = a.value;
    }
    const k = keyName(firstStaff?.bars[bar]);
    if (k !== lastKey) { key.push({ bar, key: k }); lastKey = k; }
    const text = [mb.section?.marker, mb.section?.text].map((s) => (s || "").trim()).filter(Boolean).join(" ");
    if (text) sections.push({ bar, text });
    const rep = {};
    if (mb.isRepeatStart) rep.start = true;
    if (mb.repeatCount > 0) rep.end = mb.repeatCount; // nº total de pasadas
    if (mb.alternateEndings) rep.endings = endings(mb.alternateEndings);
    if (Object.keys(rep).length) repeats.push({ bar, ...rep });
  });
  if (!tempo.length) tempo.push({ bar: 0, bpm: score.tempo });
  return {
    meta: {
      title: score.title || "",
      subtitle: score.subTitle || "",
      artist: score.artist || "",
      album: score.album || "",
      music: score.music || "",
      words: score.words || "",
    },
    bars: score.masterBars.length,
    tracks: score.tracks.map(trackSummary),
    time,
    tempo,
    key,
    sections,
    repeats,
  };
}

// Estado vigente al empezar el compás `from` (un extracto no lo trae si se fijó antes).
function contextAt(score, track, from) {
  let tempo = score.tempo, section = null;
  for (let i = 0; i <= from; i++) {
    const mb = score.masterBars[i];
    for (const a of mb.tempoAutomations ?? []) if (i < from || a.ratioPosition === 0) tempo = a.value;
    const text = [mb.section?.marker, mb.section?.text].map((s) => (s || "").trim()).filter(Boolean).join(" ");
    if (text) section = text;
  }
  const mb = score.masterBars[from];
  const out = {
    tempo,
    time: `${mb.timeSignatureNumerator}/${mb.timeSignatureDenominator}`,
    key: keyName(track.staves[0]?.bars[from]),
  };
  if (section) out.section = section;
  return out;
}

// Recorta el JSON de AlphaTab a una pista y un rango, y lo exporta a alphaTex.
// Las referencias a notas de fuera del rango (ligaduras, slides, hammer-on) se
// eliminan: AlphaTab no puede enlazarlas y `finish` fallaría.
export function sliceToTex(obj, t, from, to) {
  const o = { ...obj };
  o.masterbars = obj.masterbars.slice(from, to + 1).map(({ displayscale, displaywidth, ...mb }) => mb);
  // Fuera lo que solo es maquetación o cabecera: ruido para quien lee compases.
  for (const k of META_KEYS) o[k] = "";
  for (const k of LAYOUT_KEYS) delete o[k];
  const tr = { ...obj.tracks[t] };
  for (const k of LAYOUT_KEYS) delete tr[k];
  tr.staves = tr.staves.map((st) => ({ ...st, bars: structuredClone(st.bars.slice(from, to + 1)) }));
  o.tracks = [tr];
  for (const st of tr.staves) for (const bar of st.bars) { delete bar.displayscale; delete bar.displaywidth; }

  const notes = [];
  for (const st of tr.staves) for (const bar of st.bars) for (const v of bar.voices) for (const b of v.beats) for (const n of b.notes) notes.push(n);
  const ids = new Set(notes.map((n) => n.id));
  let tiedIn = 0;
  for (const n of notes) {
    for (const k of Object.keys(n)) {
      if (!k.endsWith("noteid") || ids.has(n[k])) continue;
      delete n[k];
      if (k === "tieoriginnoteid") { n.istiedestination = false; tiedIn++; }
      if (k === "sluroriginnoteid") n.isslurdestination = false;
    }
  }
  const sub = M.JsonConverter.jsonToScore(JSON.stringify(o), texSettings);
  sub.finish(texSettings);
  const raw = new at.exporter.AlphaTexExporter().exportToString(sub, texSettings);
  return { text: relabel(raw, from), tiedIn };
}

// El exportador numera los compases desde 1 y relativos al extracto ("// Bar 3 /
// Voice 1 contents"). Lo dejamos en una etiqueta por compás con el índice real.
function relabel(raw, from) {
  const out = [];
  let labelled = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    if (!text.startsWith("//")) {
      if (text.startsWith("\\staff")) labelled = new Set(); // cada pentagrama renumera
      out.push(line.trimEnd());
      continue;
    }
    const m = /^\/\/\s*(?:Masterbar|Bar)\s+(\d+)(?:\s*\/\s*Voice\s+(\d+))?/i.exec(text);
    if (!m) continue; // comentarios de relleno ("Track Properties", …)
    const bar = from + Number(m[1]) - 1;
    const voice = m[2] ? Number(m[2]) : 1;
    if (voice > 1) out.push(`// bar ${bar} voice ${voice}`);
    else if (!labelled.has(bar)) { labelled.add(bar); out.push(`// bar ${bar}`); }
  }
  return out.join("\n");
}

function sliceToIr(track, t, from, to, stringsFromTop) {
  const staff = track.staves[0];
  const bars = staff.bars.slice(from, to + 1).map((bar, i) => barToIr(bar, from + i));
  const count = staff.stringTuning?.tunings?.length ?? 0;
  if (stringsFromTop && count) {
    for (const bar of bars) for (const voice of bar.voices) for (const beat of voice) for (const n of beat.notes) {
      if (n.string != null) n.string = count - n.string + 1;
    }
  }
  return { text: JSON.stringify({ track: t, bars }), tiedIn: 0 };
}

function asIndex(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} debe ser un entero ≥ 0`);
  return n;
}

export function readBars(score, { track = 0, from = 0, to = null, format = "alphatex", maxChars = DEFAULT_MAX_CHARS, stringsFromTop = false } = {}) {
  const t = asIndex(track, "track");
  const tr = score.tracks[t];
  if (!tr) throw new Error(`No existe la pista ${t} (hay ${score.tracks.length})`);
  const total = score.masterBars.length;
  const start = asIndex(from, "from");
  if (start >= total) throw new Error(`No existe el compás ${start} (hay ${total}, índices 0..${total - 1})`);
  const wanted = Math.min(to === null || to === undefined ? total - 1 : asIndex(to, "to"), total - 1);
  if (wanted < start) throw new Error("`to` no puede ser menor que `from`");
  if (format !== "alphatex" && format !== "ir") throw new Error(`Formato no soportado: ${format} (alphatex | ir)`);
  const limit = Math.max(500, Number(maxChars) || DEFAULT_MAX_CHARS);

  const obj = format === "alphatex" ? toJsonObject(score) : null;
  const render = (end) => (format === "alphatex" ? sliceToTex(obj, t, start, end) : sliceToIr(tr, t, start, end, stringsFromTop));

  // Si el rango no cabe, se acorta hasta que quepa (siempre al menos un compás).
  let end = wanted;
  let res = render(end);
  while (res.text.length > limit && end > start) {
    const n = end - start + 1;
    const fit = Math.floor((n * limit * 0.9) / res.text.length);
    end = start + Math.max(1, Math.min(n - 1, fit)) - 1;
    res = render(end);
  }

  const out = {
    track: t,
    trackName: tr.name,
    from: start,
    to: end,
    bars: total,
    format,
    context: contextAt(score, tr, start),
    content: res.text,
  };
  if (end < wanted) out.truncated = true;
  if (end < total - 1) out.nextFrom = end + 1;
  if (res.tiedIn) out.tiedIn = res.tiedIn;
  return out;
}

