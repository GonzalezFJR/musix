"""HTML del visor de partituras para clientes MCP con la extensión MCP Apps.

El cliente lo pinta en un iframe aislado y le pasa el resultado de `show_score`
por `postMessage` (JSON-RPC). Todo corre en el navegador del usuario: AlphaTab
renderiza la partitura y la reproduce con su sintetizador en el hilo principal
(la CSP de los clientes no deja crear workers desde blob:). De `{base}` vienen
AlphaTab, la fuente Bravura, el SoundFont y la partitura (enlace firmado), todo
con CORS abierto. `{base}` y `{version}` los rellena `mcp_viewer.py`.
"""

TEMPLATE = r"""<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Musix</title>
<style>
  :root {
    --bg: var(--color-background-primary, #ffffff);
    --fg: var(--color-text-primary, #1f2328);
    --muted: var(--color-text-secondary, #59636e);
    --line: var(--color-border-primary, #d1d9e0);
    --accent: #14b8a6;
    color-scheme: light;
  }
  html.dark {
    --bg: var(--color-background-primary, #0f1117);
    --fg: var(--color-text-primary, #e6edf3);
    --muted: var(--color-text-secondary, #9198a1);
    --line: var(--color-border-primary, #30363d);
    color-scheme: dark;
  }
  html, body { margin: 0; background: var(--bg); color: var(--fg);
    font: 14px/1.4 var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif); }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px;
    border-bottom: 1px solid var(--line); }
  h1 { font-size: 15px; margin: 0; font-weight: 600; flex: 1 1 auto; min-width: 8rem;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  h1 small { color: var(--muted); font-weight: 400; margin-left: 6px; }
  button, select { font: inherit; color: inherit; background: transparent; border: 1px solid var(--line);
    border-radius: 6px; padding: 4px 10px; cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #062a26; font-weight: 600; }
  button:disabled { opacity: .5; cursor: default; }
  #status { padding: 8px 12px; color: var(--muted); font-size: 13px; }
  #status.error { color: #d1242f; }
  #wrap { position: relative; padding: 4px 8px 12px; }
  /* La partitura va siempre sobre blanco: AlphaTab pinta en negro. */
  #score { background: #fff; border-radius: 6px; }
  #cursor { position: absolute; background: rgba(20, 184, 166, .18); border-left: 2px solid var(--accent);
    pointer-events: none; display: none; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<header>
  <h1 id="title">Musix</h1>
  <select id="track" class="hidden" aria-label="Pista"></select>
  <button id="play" class="primary" disabled>▶ Reproducir</button>
  <button id="stop" disabled>■</button>
  <button id="open" class="hidden">Abrir en Musix</button>
</header>
<div id="status">Cargando la partitura…</div>
<div id="wrap"><div id="score"></div><div id="cursor"></div></div>
<script src="{base}/embed/alphaTab.min.js?v={version}"></script>
<script>
(function () {
  "use strict";
  var BASE = "{base}";
  var $ = function (id) { return document.getElementById(id); };
  var status = function (text, isError) {
    var el = $("status");
    el.textContent = text || "";
    el.className = isError ? "error" : "";
    el.classList.toggle("hidden", !text);
  };

  // ── JSON-RPC con el cliente (postMessage) ─────────────────────────
  var nextId = 1, pending = {}, handlers = {};
  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (!msg || msg.jsonrpc !== "2.0") return;
    if (msg.id != null && pending[msg.id]) {
      var p = pending[msg.id]; delete pending[msg.id];
      if (msg.error) p.reject(new Error(msg.error.message || "error")); else p.resolve(msg.result);
    } else if (msg.method) {
      if (handlers[msg.method]) handlers[msg.method](msg.params || {});
      // Peticiones del cliente (p. ej. ui/resource-teardown): se contestan siempre.
      if (msg.id != null) window.parent.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
    }
  });
  function request(method, params) {
    var id = nextId++;
    window.parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params || {} }, "*");
    return new Promise(function (resolve, reject) { pending[id] = { resolve: resolve, reject: reject }; });
  }
  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: "2.0", method: method, params: params || {} }, "*");
  }

  function applyContext(ctx) {
    if (!ctx) return;
    if (ctx.theme) document.documentElement.classList.toggle("dark", ctx.theme === "dark");
    var vars = ctx.styles && ctx.styles.variables;
    if (vars) Object.keys(vars).forEach(function (k) {
      if (vars[k]) document.documentElement.style.setProperty(k, vars[k]);
    });
  }

  // El tamaño lo decide el contenido: se avisa al cliente cuando cambia.
  var lastSize = "";
  function reportSize() {
    var w = Math.ceil(document.documentElement.scrollWidth);
    var h = Math.ceil(document.documentElement.scrollHeight);
    var key = w + "x" + h;
    if (key !== lastSize) { lastSize = key; notify("ui/notifications/size-changed", { width: w, height: h }); }
  }
  new ResizeObserver(reportSize).observe(document.body);

  // ── Partitura ─────────────────────────────────────────────────────
  var data = null, score = null, api = null, synth = null, tickLookup = null, playing = false;

  function settings() {
    var s = new alphaTab.Settings();
    s.core.useWorkers = false;                       // sin workers: la CSP no los deja
    s.core.fontDirectory = BASE + "/assets/alphatab/font/";
    s.core.engine = "svg";
    s.core.includeNoteBounds = false;
    s.player.playerMode = alphaTab.PlayerMode.Disabled;  // el audio va aparte (abajo)
    s.display.layoutMode = alphaTab.LayoutMode.Page;
    s.display.scale = 0.9;
    return s;
  }

  function visibleRange() {
    var bars = score.masterBars.length;
    var from = Math.max(0, Math.min(data.from_bar || 0, bars - 1));
    var to = data.to_bar == null ? bars - 1 : Math.max(from, Math.min(data.to_bar, bars - 1));
    return { from: from, to: to };
  }

  function render() {
    var range = visibleRange();
    var track = Number($("track").value || data.track || 0);
    if (!api) {
      api = new alphaTab.AlphaTabApi($("score"), settings());
      api.renderFinished.on(function () { status(""); reportSize(); });
      api.error.on(function (e) { status("No se pudo dibujar la partitura: " + (e && e.message || e), true); });
    }
    api.settings.display.startBar = range.from + 1;
    api.settings.display.barCount = range.to - range.from + 1;
    api.updateSettings();
    api.renderScore(score, [track]);
  }

  async function load(result) {
    data = result;
    $("title").innerHTML = "";
    $("title").textContent = data.title || "Partitura";
    if (data.artist) {
      var small = document.createElement("small"); small.textContent = data.artist; $("title").appendChild(small);
    }
    $("open").classList.toggle("hidden", !data.open_url);
    status("Cargando la partitura…");
    try {
      var res = await fetch(data.score_url);
      if (!res.ok) throw new Error(res.status === 404 ? "el enlace ha caducado; vuelve a pedirla" : "HTTP " + res.status);
      var doc = await res.json();
      score = alphaTab.model.JsonConverter.jsonToScore(JSON.stringify(doc.score), settings());
    } catch (e) {
      status("No se pudo cargar la partitura: " + e.message, true);
      return;
    }
    var select = $("track");
    select.innerHTML = "";
    score.tracks.forEach(function (t) {
      var o = document.createElement("option");
      o.value = t.index; o.textContent = t.name || ("Pista " + (t.index + 1));
      select.appendChild(o);
    });
    select.value = String(Math.min(data.track || 0, score.tracks.length - 1));
    select.classList.toggle("hidden", score.tracks.length < 2);
    stopPlayback();
    tickLookup = null;
    $("play").disabled = false;
    status("Dibujando…");
    render();
  }

  $("track").addEventListener("change", function () { if (score) render(); });
  $("open").addEventListener("click", function () {
    request("ui/open-link", { url: data.open_url }).catch(function () { window.open(data.open_url, "_blank"); });
  });

  // ── Reproducción en el navegador ──────────────────────────────────
  async function ensureSynth() {
    if (synth) return;
    status("Cargando el sonido…");
    var out = new alphaTab.synth.AlphaSynthScriptProcessorOutput();
    synth = new alphaTab.synth.AlphaSynth(out, 500);
    var buf = await (await fetch(BASE + "/assets/alphatab/soundfont/sonivox.sf2")).arrayBuffer();
    synth.loadSoundFont(new Uint8Array(buf), false);
    synth.positionChanged.on(function (e) { moveCursor(e.currentTick); });
    synth.stateChanged.on(function (e) {
      playing = e.state === alphaTab.synth.PlayerState.Playing;
      $("play").textContent = playing ? "❚❚ Pausa" : "▶ Reproducir";
      if (e.stopped) $("cursor").style.display = "none";
    });
    synth.finished.on(function () { stopPlayback(); });
  }

  function loadMidi() {
    var midi = new alphaTab.midi.MidiFile();
    var generator = new alphaTab.midi.MidiFileGenerator(score, api.settings,
      new alphaTab.midi.AlphaSynthMidiFileHandler(midi));
    generator.generate();
    tickLookup = generator.tickLookup;
    synth.loadMidiFile(midi);
    // Solo suenan los compases visibles.
    var range = visibleRange(), start = null, end = null;
    tickLookup.masterBars.forEach(function (mb) {
      var i = mb.masterBar.index;
      if (i >= range.from && i <= range.to) {
        if (start === null || mb.start < start) start = mb.start;
        if (end === null || mb.end > end) end = mb.end;
      }
    });
    if (start !== null) {
      var r = new alphaTab.synth.PlaybackRange(); r.startTick = start; r.endTick = end;
      synth.playbackRange = r;
      synth.tickPosition = start;
    }
  }

  function moveCursor(tick) {
    if (!tickLookup || !api || !api.boundsLookup) return;
    var found = null;
    for (var i = 0; i < tickLookup.masterBars.length; i++) {
      var mb = tickLookup.masterBars[i];
      if (tick >= mb.start && tick < mb.end) { found = mb; break; }
    }
    var bounds = found && api.boundsLookup.findMasterBarByIndex(found.masterBar.index);
    var cursor = $("cursor");
    if (!bounds) { cursor.style.display = "none"; return; }
    var b = bounds.visualBounds, frac = (tick - found.start) / Math.max(1, found.end - found.start);
    var scoreBox = $("score").getBoundingClientRect(), wrapBox = $("wrap").getBoundingClientRect();
    cursor.style.display = "block";
    cursor.style.left = (scoreBox.left - wrapBox.left + b.x + b.w * frac) + "px";
    cursor.style.top = (scoreBox.top - wrapBox.top + b.y) + "px";
    cursor.style.width = "3px";
    cursor.style.height = b.h + "px";
  }

  function stopPlayback() {
    if (synth && playing) synth.stop();
    playing = false;
    $("play").textContent = "▶ Reproducir";
    $("stop").disabled = true;
    $("cursor").style.display = "none";
  }

  $("play").addEventListener("click", async function () {
    if (!score) return;
    try {
      await ensureSynth();
      if (playing) { synth.pause(); return; }
      if (!tickLookup) loadMidi();
      status("");
      $("stop").disabled = false;
      if (!synth.play()) {
        // El SoundFont puede tardar un instante en estar listo.
        synth.readyForPlayback.on(function () { synth.play(); });
      }
    } catch (e) {
      status("No se puede reproducir aquí: " + e.message + ". Ábrela en Musix para escucharla.", true);
    }
  });
  $("stop").addEventListener("click", function () {
    stopPlayback();
    if (tickLookup && synth && synth.playbackRange) synth.tickPosition = synth.playbackRange.startTick;
  });

  // ── Arranque ──────────────────────────────────────────────────────
  handlers["ui/notifications/tool-result"] = function (params) {
    var sc = params.structuredContent;
    if (params.isError || !sc || !sc.score_url) {
      var text = (params.content || []).map(function (c) { return c.text || ""; }).join(" ");
      status(text || "No hay partitura que mostrar.", true);
      return;
    }
    load(sc);
  };
  handlers["ui/notifications/host-context-changed"] = applyContext;
  handlers["ui/notifications/tool-cancelled"] = function () { status("Cancelado.", true); };
  handlers["ui/resource-teardown"] = function () { stopPlayback(); };

  if (typeof alphaTab === "undefined") {
    status("No se pudo cargar el motor de partituras desde " + BASE + ".", true);
  }
  request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "Musix", version: "{version}" },
    appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] }
  }).then(function (result) {
    applyContext(result && result.hostContext);
    notify("ui/notifications/initialized", {});
    reportSize();
  }).catch(function () {
    notify("ui/notifications/initialized", {});
  });
})();
</script>
</body>
</html>
"""
