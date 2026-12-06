#!/usr/bin/env node
// CLI del sidecar score-engine. Protocolo: `node src/index.mjs <command>`, lee un
// objeto JSON por stdin y escribe un objeto JSON por stdout. Pensado para invocarse
// como subprocess desde el backend Python (un proceso por operación, sin estado).
//
// Comandos:
//   new       stdin {meta?}                 → {ok, score, ir}
//   validate  stdin {score}                 → {ok, errors?, score, ir}
//   to-ir     stdin {score}                 → {ok, ir}
//   apply     stdin {score?, ops:[...]}     → {ok, score, ir, results} | {ok:false, error}
//   overview  stdin {score}                 → {ok, overview}   (resumen, sin compases)
//   read      stdin {score, track, from, to?, format?, maxChars?, stringsFromTop?} → {ok, ...rango}
//   write     stdin {score, track, from, to?, alphatex} → {ok, score, summary}
//   import    stdin {data: base64}          → {ok, score, summary}  (GP, MusicXML, MuseScore…)
//   export    stdin {score, format}         → {ok, data: base64, ext, mime}  (gp|musescore|midi|alphatex)
//   midi-tracks stdin {score, tracks?}      → {ok, tracks: [{track, name, data: base64}]}
//
// `apply` acepta además `view: "summary"` (no devuelve la IR entera, sino qué tocó
// y un extracto en alphaTex de lo afectado, hasta `previewChars`) y `stringsFromTop`
// (cuerdas numeradas desde la aguda, como en alphaTex).
//
// `score` es el JSON de AlphaTab (objeto). Si `apply` no recibe score, parte de una
// partitura nueva mínima. Salida siempre con exit code 0; el campo `ok` indica éxito.
import { finish, toJsonObject, fromJsonObject, newScore, settings } from "./build.mjs";
import { scoreToIr } from "./ir.mjs";
import { affectedBy, applyOps, OP_NAMES } from "./ops.mjs";
import { overview, readBars } from "./read.mjs";
import { writeBars } from "./write.mjs";
import { exportScore, importBytes, trackMidis } from "./transfer.mjs";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

// Extracto en alphaTex de lo que tocó un lote, repartiendo un tope de caracteres.
function previewOf(score, affected, budget) {
  const out = [];
  let left = budget;
  for (const r of affected.ranges) {
    if (r.track === undefined || left < 400) continue;
    if (r.track >= score.tracks.length || r.from >= score.masterBars.length) continue;
    const res = readBars(score, { track: r.track, from: r.from, to: r.to, maxChars: left });
    left -= res.content.length;
    out.push({ track: r.track, from: res.from, to: res.to, content: res.content, ...(res.truncated ? { truncated: true } : {}) });
  }
  return out;
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function loadScore(input) {
  // jsonToScore + finish: si AlphaTab lo acepta, es válido.
  const score = fromJsonObject(input.score);
  finish(score);
  return score;
}

async function main() {
  const cmd = process.argv[2];
  const input = await readStdin();

  switch (cmd) {
    case "ops":
      return out({ ok: true, ops: OP_NAMES });

    case "new": {
      const score = newScore(input.meta || {});
      return out({ ok: true, score: toJsonObject(score), ir: scoreToIr(score) });
    }

    case "validate": {
      const score = loadScore(input);
      return out({ ok: true, score: toJsonObject(score), ir: scoreToIr(score) });
    }

    case "to-ir": {
      const score = loadScore(input);
      return out({ ok: true, ir: scoreToIr(score) });
    }

    case "apply": {
      const score = input.score ? fromJsonObject(input.score) : newScore(input.meta || {});
      const ops = input.ops || [];
      const results = applyOps(score, ops, { stringsFromTop: input.stringsFromTop });
      finish(score); // valida el resultado
      if (input.view === "summary") {
        const affected = affectedBy(ops, results);
        const preview = affected.structure ? [] : previewOf(score, affected, Number(input.previewChars) || 6000);
        return out({
          ok: true, results, score: toJsonObject(score),
          summary: { bars: score.masterBars.length, tracks: score.tracks.length, ...affected, preview },
        });
      }
      return out({ ok: true, results, score: toJsonObject(score), ir: scoreToIr(score) });
    }

    case "write": {
      const { score: _score, ...opts } = input;
      const res = writeBars(loadScore(input), opts);
      return out({ ok: true, score: toJsonObject(res.score), summary: res.summary });
    }

    case "overview":
      return out({ ok: true, overview: overview(loadScore(input)) });

    case "import": {
      const score = importBytes(new Uint8Array(Buffer.from(input.data || "", "base64")));
      const ov = overview(score);
      return out({
        ok: true, score: toJsonObject(score),
        summary: { title: score.title, artist: score.artist, bars: ov.bars, tracks: ov.tracks.map((t) => t.name) },
      });
    }

    case "export": {
      const res = exportScore(loadScore(input), input.format);
      return out({ ok: true, data: b64(res.bytes), ext: res.ext, mime: res.mime });
    }

    case "midi-tracks": {
      const tracks = trackMidis(loadScore(input), input.tracks);
      return out({ ok: true, tracks: tracks.map((t) => ({ track: t.track, name: t.name, data: b64(t.bytes) })) });
    }

    case "read": {
      const { score: _score, ...opts } = input;
      return out({ ok: true, ...readBars(loadScore(input), opts) });
    }

    default:
      return out({ ok: false, error: `Comando desconocido: ${cmd}` });
  }
}

main().catch((err) => {
  out({ ok: false, error: String(err && err.message ? err.message : err) });
  process.exitCode = 0; // el error viaja en el cuerpo, no en el exit code
});
