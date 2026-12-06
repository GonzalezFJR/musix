// Autotest del sidecar: compone, valida, round-trip y comprueba errores.
// Ejecutar: npm run selftest  (o: node src/selftest.mjs)
import assert from "node:assert";
import { M, makeEmptyBar, newScore, toJsonObject, fromJsonObject, finish } from "./build.mjs";
import { scoreToIr } from "./ir.mjs";
import { affectedBy, applyOps } from "./ops.mjs";
import { overview, readBars } from "./read.mjs";
import { writeBars } from "./write.mjs";
import { exportScore, importBytes, trackMidis } from "./transfer.mjs";

let n = 0;
const ok = (m) => { n++; console.log(`  ✓ ${m}`); };

// 1) new → partitura mínima válida
{
  const s = newScore({ title: "T", artist: "A", tempo: 100 });
  const ir = scoreToIr(s);
  assert.equal(ir.meta.title, "T");
  assert.equal(ir.meta.tempo, 100);
  assert.equal(ir.tracks.length, 1);
  assert.equal(ir.tracks[0].bars.length, 1);
  ok("new genera partitura mínima válida");
}

// 2) composición: melodía pitched, acorde, silencio, segundo compás 3/4, pista tab
{
  const s = newScore({ title: "Demo" });
  applyOps(s, [
    { op: "setMeta", tempo: 90, artist: "Claude" },
    { op: "addBeat", track: 0, bar: 0, duration: "quarter", notes: [{ pitch: "C4" }] },
    { op: "addBeat", track: 0, bar: 0, duration: "quarter", notes: [{ pitch: 64 }] },
    { op: "addBeat", track: 0, bar: 0, duration: "quarter", rest: true },
    { op: "appendBar", numerator: 3, denominator: 4 },
    { op: "addBeat", track: 0, bar: 1, duration: "half", notes: [{ pitch: 60 }, { pitch: 64 }, { pitch: 67 }] },
    { op: "addTrack", name: "Gtr", midiProgram: 25, tuning: [64, 59, 55, 50, 45, 40] },
    { op: "addBeat", track: 1, bar: 0, duration: "eighth", notes: [{ string: 1, fret: 3 }] },
  ]);
  finish(s);
  const ir = scoreToIr(s);
  const c0 = ir.tracks[0].bars[0].voices[0];
  assert.equal(c0.length, 3);
  assert.equal(c0[0].notes[0].pitch, 60, "C4 == MIDI 60");
  assert.equal(c0[0].notes[0].name, "C4");
  assert.equal(c0[1].notes[0].pitch, 64);
  assert.equal(c0[2].rest, true);
  assert.deepEqual(ir.tracks[0].bars[1].time, [3, 4]);
  assert.equal(ir.tracks[0].bars[1].voices[0][0].notes.length, 3, "acorde de 3 notas");
  assert.equal(ir.tracks.length, 2);
  assert.equal(ir.tracks[1].tuning.length, 6);
  ok("compone melodía + acorde + silencio + compás 3/4 + pista tab");
}

// 3) round-trip estable: score → json → score → json
{
  const s = newScore({ title: "RT" });
  applyOps(s, [{ op: "addBeat", track: 0, bar: 0, duration: "quarter", notes: [{ pitch: "A4" }] }]);
  finish(s);
  const j1 = JSON.stringify(toJsonObject(s));
  const s2 = fromJsonObject(JSON.parse(j1));
  finish(s2);
  const j2 = JSON.stringify(toJsonObject(s2));
  assert.equal(j1, j2, "round-trip idéntico");
  ok("round-trip score↔json estable");
}

// 4) errores claros
{
  assert.throws(() => applyOps(newScore({}), [{ op: "addBeat", track: 9, bar: 0 }]), /pista 9/);
  assert.throws(() => applyOps(newScore({}), [{ op: "noexiste" }]), /desconocida/);
  assert.throws(() => applyOps(newScore({}), [{ op: "addBeat", track: 0, bar: 0, duration: "tresillo" }]), /Duración/);
  ok("operaciones inválidas lanzan errores legibles");
}

// 5) edición: update/remove
{
  const s = newScore({});
  applyOps(s, [
    { op: "addBeat", track: 0, bar: 0, duration: "quarter", notes: [{ pitch: 60 }] },
    { op: "addBeat", track: 0, bar: 0, duration: "quarter", notes: [{ pitch: 62 }] },
    { op: "updateNote", track: 0, bar: 0, beat: 0, note: 0, pitch: 72 },
    { op: "removeBeat", track: 0, bar: 0, beat: 1 },
  ]);
  finish(s);
  const v = scoreToIr(s).tracks[0].bars[0].voices[0];
  assert.equal(v.length, 1);
  assert.equal(v[0].notes[0].pitch, 72);
  ok("updateNote / removeBeat funcionan");
}

// 6) lectura acotada (MCP): resumen y rangos en alphaTex / IR
{
  const s = newScore({ title: "Lectura", tempo: 100, tuning: [64, 59, 55, 50, 45, 40] });
  const ops = [{ op: "setMeta", tempo: 100 }];
  for (let b = 1; b < 12; b++) ops.push({ op: "appendBar", numerator: b === 6 ? 3 : 4, denominator: 4 });
  for (let b = 2; b < 10; b++) {
    for (let i = 0; i < 4; i++) ops.push({ op: "addBeat", track: 0, bar: b, duration: "quarter", notes: [{ string: 1 + (i % 3), fret: b }] });
  }
  applyOps(s, ops);
  finish(s);
  // Pasa por JSON como en producción (el sidecar siempre recibe el `.mu6`).
  const score = finish(fromJsonObject(toJsonObject(s)));

  const ov = overview(score);
  assert.equal(ov.bars, 12);
  assert.equal(ov.meta.title, "Lectura");
  assert.deepEqual(ov.tracks[0].activeBars, [[2, 9]]);
  assert.equal(ov.tracks[0].notation, "tab");
  assert.deepEqual(ov.tracks[0].tuning, ["E4", "B3", "G3", "D3", "A2", "E2"]);
  assert.deepEqual(ov.tempo, [{ bar: 0, bpm: 100 }]);
  assert.ok(ov.time.some((t) => t.bar === 6 && t.time === "3/4"), "cambio de compás en el resumen");
  ok("overview resume pistas, compases activos, tempo y cambios de compás");

  const r = readBars(score, { track: 0, from: 4, to: 6 });
  assert.equal(r.from, 4);
  assert.equal(r.to, 6);
  assert.equal(r.bars, 12);
  assert.equal(r.nextFrom, 7);
  assert.equal(r.context.tempo, 100);
  assert.equal(r.context.time, "4/4");
  assert.deepEqual(r.content.match(/^\/\/ bar \d+$/gm), ["// bar 4", "// bar 5", "// bar 6"]);
  // alphaTex numera las cuerdas desde la aguda (1); el modelo/IR, desde la grave.
  assert.ok(r.content.includes("4.6.4"), "traste.cuerda.duración en alphaTex");
  assert.ok(!r.content.includes("Lectura"), "sin cabecera de metadatos en cada lectura");
  ok("read devuelve el rango pedido en alphaTex con etiquetas de compás absolutas");

  const small = readBars(score, { track: 0, from: 0, maxChars: 500 });
  assert.ok(small.to < 11 && small.truncated && small.nextFrom === small.to + 1, "se acorta al límite");
  assert.ok(small.content.length <= 500 || small.to === small.from);
  ok("read acorta el rango para respetar maxChars");

  const ir = readBars(score, { track: 0, from: 2, to: 3, format: "ir" });
  const parsed = JSON.parse(ir.content);
  assert.deepEqual(parsed.bars.map((b) => b.index), [2, 3]);
  assert.equal(parsed.bars[0].voices[0][0].notes[0].fret, 2);
  ok("read en formato IR conserva los índices reales");

  assert.throws(() => readBars(score, { track: 3 }), /pista 3/);
  assert.throws(() => readBars(score, { track: 0, from: 40 }), /compás 40/);
  assert.throws(() => readBars(score, { track: 0, from: 5, to: 2 }), /menor/);
  ok("read rechaza pistas y rangos inexistentes");
}

// 7) write: escritura por rangos desde alphaTex
{
  const guitar = () => {
    const s = newScore({ title: "W", tempo: 90, tuning: [64, 59, 55, 50, 45, 40], trackName: "Gtr" });
    applyOps(s, [
      { op: "addTrack", name: "Bajo", midiProgram: 33, tuning: [43, 38, 33, 28] },
      { op: "appendBar" }, { op: "appendBar" }, { op: "appendBar" },
      { op: "addBeat", track: 0, bar: 1, duration: "half", notes: [{ string: 1, fret: 5 }] },
      { op: "addBeat", track: 0, bar: 1, duration: "half", notes: [{ string: 1, fret: 5, tie: true }] },
      { op: "addBeat", track: 0, bar: 2, duration: "whole", notes: [{ string: 1, fret: 5, tie: true }] },
    ]);
    return finish(s);
  };
  const reload = (s) => finish(fromJsonObject(toJsonObject(s)));

  // Sin cabecera: la pista pone afinación y pentagrama; cuerda 6 = la grave (E2).
  let s = reload(guitar());
  let w = writeBars(s, { track: 0, from: 0, alphatex: "3.6.4 0.6.4 3.6.4 5.5.4" });
  assert.deepEqual(w.summary.changedBars, [0]);
  assert.equal(w.summary.notes[0], 4);
  const first = w.score.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0];
  assert.equal(first.realValue, 43, "3.6 en guitarra estándar = G2");
  assert.equal(w.score.tracks[1].staves[0].bars.length, 4, "las demás pistas no cambian");
  ok("write sin cabecera usa la afinación de la pista y solo toca el compás escrito");

  // Escribir lo mismo que se lee no cambia nada (tampoco las ligaduras entre compases).
  s = reload(guitar());
  const before = JSON.stringify(toJsonObject(s));
  const r = readBars(s, { track: 0, from: 1, to: 2 });
  w = writeBars(s, { track: 0, from: 1, to: 2, alphatex: r.content });
  assert.deepEqual(w.summary.changedBars, []);
  assert.equal(JSON.stringify(toJsonObject(w.score)), before);
  ok("write de lo leído es la identidad exacta");

  // Reescribir el compás 1 mantiene la ligadura que entra en el 2 (se re-enlaza).
  s = reload(guitar());
  w = writeBars(s, { track: 0, from: 1, to: 1, alphatex: "5.6.2 5.6{t}.2" });
  const tied = w.score.tracks[0].staves[0].bars[2].voices[0].beats[0].notes[0];
  assert.ok(tied.isTieDestination && tied.tieOrigin, "la ligadura del compás 2 sigue enlazada");
  ok("write re-enlaza ligaduras que cruzan el borde del rango");

  // Pasado el final: la partitura crece; los compases vacíos del final se rellenan.
  s = reload(guitar());
  w = writeBars(s, { track: 0, from: 4, to: 6, alphatex: "0.6.1 |" });
  assert.equal(w.summary.addedBars, 3);
  assert.equal(w.score.masterBars.length, 7);
  for (const tr of w.score.tracks) assert.equal(tr.staves[0].bars.length, 7);
  assert.equal(w.summary.notes[4], 1);
  assert.equal(w.summary.notes[6], 0);
  ok("write más allá del final añade compases en todas las pistas");

  // Errores: texto inválido (línea relativa al texto del cliente), demasiados compases.
  s = reload(guitar());
  assert.throws(() => writeBars(s, { track: 0, from: 0, alphatex: "3.6.4 |\n3.6.4 3.6{zz" }), /línea 2/);
  assert.throws(() => writeBars(s, { track: 0, from: 0, to: 0, alphatex: "3.6.1 | 3.6.1" }), /2 compases/);
  assert.throws(() => writeBars(s, { track: 0, from: 9, alphatex: "3.6.1" }), /final/);
  assert.throws(() => writeBars(s, { track: 0, from: 0, alphatex: "  " }), /vacío/);
  ok("write rechaza texto inválido, rangos imposibles y textos vacíos");
}

// 8) ops: cuerdas desde la aguda (MCP), compases en pistas de varios pentagramas, afectados
{
  const s = newScore({ tuning: [64, 59, 55, 50, 45, 40] });
  applyOps(s, [{ op: "addBeat", track: 0, bar: 0, duration: "whole", notes: [{ string: 6, fret: 3 }] }], { stringsFromTop: true });
  finish(s);
  assert.equal(s.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0].realValue, 43);
  assert.throws(() => applyOps(s, [{ op: "addBeat", track: 0, bar: 0, notes: [{ string: 7, fret: 0 }] }], { stringsFromTop: true }), /Cuerda no válida/);
  const ir = JSON.parse(readBars(s, { track: 0, format: "ir", stringsFromTop: true }).content);
  assert.equal(ir.bars[0].voices[0][0].notes[0].string, 6);
  ok("stringsFromTop numera las cuerdas como alphaTex en ops e IR");

  const p = newScore({});
  const lower = new M.Staff();
  p.tracks[0].addStaff(lower);
  lower.addBar(makeEmptyBar(p, 0));
  finish(p);
  applyOps(p, [{ op: "appendBar" }, { op: "insertBar", at: 0 }, { op: "removeBar", index: 2 }]);
  finish(p);
  assert.deepEqual(p.tracks[0].staves.map((st) => st.bars.length), [2, 2]);
  ok("las operaciones de compás mantienen alineados todos los pentagramas");

  const ops = [
    { op: "addBeat", track: 0, bar: 3, notes: [] }, { op: "addBeat", track: 0, bar: 4 },
    { op: "addBeat", track: 0, bar: 7 }, { op: "setBarSection", index: 2, text: "Coro" },
  ];
  const a = affectedBy(ops, ops.map(() => ({})));
  assert.deepEqual(a.ranges, [{ masterBars: true, from: 2, to: 2 }, { track: 0, from: 3, to: 4 }, { track: 0, from: 7, to: 7 }]);
  assert.equal(a.structure, false);
  assert.equal(affectedBy([{ op: "appendBar" }], [{}]).structure, true);
  ok("affectedBy agrupa compases tocados por pista");
}

// ── Importar / exportar ficheros (M4) ────────────────────────────
{
  const base = newScore({ title: "Riff", tuning: [64, 59, 55, 50, 45, 40] });
  const s = writeBars(base, { track: 0, from: 0, alphatex: "3.6.4 5.6.4 3.6.4 0.6.4 | 5.5.2 3.5.2" }).score;
  for (const fmt of ["gp", "musescore", "alphatex"]) {
    const back = importBytes(exportScore(s, fmt).bytes);
    assert.equal(back.masterBars.length, 2, fmt);
    assert.equal(back.tracks[0].staves[0].bars[0].voices[0].beats.length, 4, fmt);
  }
  ok("exportar a GP, MuseScore y alphaTex y volver a importar conserva compases y notas");

  const midi = exportScore(s, "midi").bytes;
  assert.equal(String.fromCharCode(...midi.slice(0, 4)), "MThd");
  assert.deepEqual(trackMidis(s).map((t) => t.track), [0]);
  assert.throws(() => trackMidis(s, [3]), /fuera de rango/);
  assert.throws(() => importBytes(new TextEncoder().encode("esto no es una partitura {{{")), /No se pudo leer/);
  ok("MIDI completo y por pista; errores legibles");
}

console.log(`\nOK — ${n} grupos de aserciones pasados`);
