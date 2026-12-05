// Autotest del sidecar: compone, valida, round-trip y comprueba errores.
// Ejecutar: npm run selftest  (o: node src/selftest.mjs)
import assert from "node:assert";
import { newScore, toJsonObject, fromJsonObject, finish } from "./build.mjs";
import { scoreToIr } from "./ir.mjs";
import { applyOps } from "./ops.mjs";
import { overview, readBars } from "./read.mjs";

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

console.log(`\nOK — ${n} grupos de aserciones pasados`);
