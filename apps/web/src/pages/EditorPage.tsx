import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import ScoreViewer, { type SaveOptions, type ScoreViewerControl } from "../components/ScoreViewer";
import VersionHistoryModal from "../components/VersionHistoryModal";
import Icon from "../components/ui/Icon";
import Toggle from "../components/ui/Toggle";
import Tooltip from "../components/ui/Tooltip";
import { api, ApiError, type Project, type ScoreState } from "../lib/api";

// Cada cuánto se comprueba (con la pestaña visible) si la partitura cambió fuera.
const REMOTE_CHECK_MS = 60_000;

function remoteWho(state: ScoreState) {
  if (state.last_source === "mcp") return "un asistente conectado";
  if (state.last_source === "api") return "la Score API";
  return "otra pestaña o dispositivo";
}

export default function EditorPage() {
  const { id } = useParams();
  const projectId = id ?? "";
  const [project, setProject] = useState<Project | null>(null);
  const [source, setSource] = useState<ArrayBuffer | null>(null);
  const [scoreData, setScoreData] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);
  // El visor puede cargar una partitura por su cuenta (proyecto vacío + subida),
  // así que confiamos en su aviso además de en source/scoreData iniciales.
  const [viewerHasScore, setViewerHasScore] = useState(false);
  // ETag de la partitura tal como está en el servidor según este editor. Se envía
  // al guardar para no pisar cambios hechos desde otra pestaña o por la API.
  const etagRef = useRef<string | null>(null);
  // Cambios sin guardar en el visor, y versión del servidor distinta de la cargada.
  const [dirty, setDirty] = useState(false);
  const [remote, setRemote] = useState<ScoreState | null>(null);
  const ignoredEtagRef = useRef<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Un guardado (automático o cancelado) chocó con una versión más reciente del
  // servidor (409): no se pisa nada y el autoguardado queda en pausa hasta que el
  // usuario elija en el aviso.
  const [conflict, setConflict] = useState(false);
  const [resolving, setResolving] = useState(false);
  const viewerRef = useRef<ScoreViewerControl | null>(null);
  // Proyecto abierto ahora (un guardado que termina tarde no debe tocar otro).
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  async function load() {
    setConflict(false);
    const p = await api.getProject(projectId);
    setProject(p);
    etagRef.current = p.etag;
    // Prioridad: formato propio guardado > fichero original importado.
    if (p.score && Object.keys(p.score).length > 0) {
      setScoreData(p.score);
    } else if (p.original_filename) {
      try {
        setSource(await api.fetchFileBytes(projectId));
      } catch {
        setError("No se pudo cargar el fichero del proyecto.");
      }
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // ¿Alguien (otra pestaña, un asistente vía MCP…) cambió la partitura? Se mira al
  // volver a la pestaña y cada minuto mientras está visible. Solo se avisa: recargar
  // lo decide el usuario (podría tener cambios sin guardar).
  const checkRemote = useCallback(async () => {
    if (document.visibilityState !== "visible" || !projectId) return;
    const before = etagRef.current;
    try {
      const state = await api.projectState(projectId);
      // Si mientras tanto guardamos nosotros, la respuesta ya no vale (no es un cambio ajeno).
      if (etagRef.current !== before) return;
      const changed = state.etag !== null && state.etag !== etagRef.current;
      setRemote(changed && state.etag !== ignoredEtagRef.current ? state : null);
    } catch {
      /* sin red: se reintentará */
    }
  }, [projectId]);

  useEffect(() => {
    const onFocus = () => void checkRemote();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const timer = window.setInterval(onFocus, REMOTE_CHECK_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      window.clearInterval(timer);
    };
  }, [checkRemote]);

  async function reloadFromServer() {
    setRemote(null);
    setError(null);
    setConflict(false);
    await load();
  }

  async function handleSave(json: Record<string, unknown>, opts?: SaveOptions) {
    const pid = projectId;
    if (!opts?.auto) setError(null);
    let saved;
    try {
      saved = await api.updateProject(pid, {
        score: json,
        // `force`: el usuario eligió guardar su versión pese al cambio en el servidor.
        expected_etag: opts?.force ? undefined : etagRef.current,
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 409) {
        // El guardado automático muestra su estado junto al botón y reintenta solo.
        if (!opts?.auto) setError("No se pudo guardar. Comprueba la conexión y vuelve a intentarlo.");
        throw err;
      }
      if (projectIdRef.current !== pid) throw err;
      // La partitura cambió en el servidor desde que se abrió aquí. El guardado
      // automático nunca pisa ni pregunta: avisa y espera a que el usuario elija.
      if (opts?.auto) {
        setConflict(true);
        void checkRemote();
        throw err;
      }
      const overwrite = window.confirm(
        "Esta partitura se ha modificado en otro sitio (otra pestaña, un asistente conectado o la API) " +
          "desde que la abriste.\n\n" +
          "Aceptar: guardar tu versión. Lo de la otra queda en el historial de versiones.\n" +
          "Cancelar: no guardar todavía.",
      );
      if (!overwrite) {
        setConflict(true);
        void checkRemote();
        throw err;
      }
      saved = await api.updateProject(pid, { score: json });
    }
    if (projectIdRef.current !== pid) return;
    etagRef.current = saved.etag;
    setRemote(null);
    setConflict(false);
    setError(null);
    setProject((p) => (p ? { ...p, ...saved } : p));
  }

  // «Guardar mi versión» desde el aviso de conflicto: sobrescribe la del servidor
  // (que queda en el historial de versiones).
  async function saveMine() {
    setResolving(true);
    try {
      await viewerRef.current?.save({ force: true });
    } finally {
      setResolving(false);
    }
  }

  async function handleUpdateMeta(data: { title?: string; description?: string }) {
    const saved = await api.updateProject(projectId, data);
    setProject((p) => (p ? { ...p, ...saved } : p));
  }

  const hasContent = Boolean(scoreData || source) || viewerHasScore;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-4 border-b border-ink-600 bg-ink-900 px-5 py-3">
        <Tooltip label="Volver a todos tus proyectos" side="bottom">
          <Link
            to="/"
            aria-label="Volver a todos tus proyectos"
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-ink-700 hover:text-slate-200"
          >
            <Icon name="arrowLeft" size={18} />
          </Link>
        </Tooltip>
        <h1 className="truncate font-semibold text-white">{project?.title ?? "…"}</h1>
        <div className="ml-auto flex items-center gap-3">
          <Tooltip label="Historial de versiones" side="bottom">
            <button
              onClick={() => setHistoryOpen(true)}
              aria-label="Historial de versiones"
              disabled={!project?.has_score}
              className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-ink-700 hover:text-slate-200 disabled:opacity-40"
            >
              <Icon name="history" size={18} />
            </button>
          </Tooltip>
          <Toggle checked={editMode} onChange={setEditMode} label="Modo edición" disabled={!hasContent} />
        </div>
      </header>

      {conflict && (
        <div
          role="alert"
          data-testid="save-conflict"
          className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-amber-700/40 bg-amber-900/30 px-5 py-2 text-sm text-amber-200"
        >
          <span>
            No se ha guardado: esta partitura se ha cambiado fuera de este editor
            {remote ? `, desde ${remoteWho(remote)}${remote.last_label ? ` (${remote.last_label})` : ""}` : ""}. El
            guardado automático está en pausa hasta que elijas. Si guardas tu versión, la otra queda en el historial
            de versiones; si recargas, se perderán tus cambios sin guardar.
          </span>
          <span className="ml-auto flex gap-2">
            <button
              className="rounded-md bg-amber-500/90 px-3 py-1 font-medium text-ink-900 hover:bg-amber-400 disabled:opacity-50"
              disabled={resolving}
              onClick={() => void saveMine()}
            >
              Guardar mi versión
            </button>
            <button
              className="rounded-md px-3 py-1 text-amber-200 hover:bg-amber-900/50"
              disabled={resolving}
              onClick={() => void reloadFromServer()}
            >
              Recargar la del servidor
            </button>
            <button
              className="rounded-md px-3 py-1 text-amber-200 hover:bg-amber-900/50"
              onClick={() => setHistoryOpen(true)}
            >
              Ver historial
            </button>
          </span>
        </div>
      )}

      {remote && !conflict && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-amber-700/40 bg-amber-900/30 px-5 py-2 text-sm text-amber-200"
        >
          <span>
            Esta partitura se ha cambiado fuera de este editor, desde {remoteWho(remote)}
            {remote.last_label ? ` (${remote.last_label})` : ""}.
            {dirty && " Tienes cambios sin guardar: si recargas, se perderán (la versión anterior queda en el historial)."}
          </span>
          <span className="ml-auto flex gap-2">
            <button
              className="rounded-md bg-amber-500/90 px-3 py-1 font-medium text-ink-900 hover:bg-amber-400"
              onClick={() => void reloadFromServer()}
            >
              Recargar
            </button>
            <button
              className="rounded-md px-3 py-1 text-amber-200 hover:bg-amber-900/50"
              onClick={() => {
                ignoredEtagRef.current = remote.etag;
                setRemote(null);
              }}
            >
              Ignorar
            </button>
          </span>
        </div>
      )}

      {error && <div className="bg-red-900/40 px-5 py-2 text-sm text-red-300">{error}</div>}

      <VersionHistoryModal
        open={historyOpen}
        projectId={projectId}
        currentEtag={etagRef.current}
        dirty={dirty}
        onClose={() => setHistoryOpen(false)}
        onRestored={() => void reloadFromServer()}
      />

      <div className="min-h-0 flex-1">
        <ScoreViewer
          key={projectId}
          controlRef={viewerRef}
          autosave
          flushOnUnmount
          source={source}
          scoreData={scoreData}
          title={project?.title ?? "partitura"}
          projectId={projectId}
          onSave={handleSave}
          editMode={editMode}
          onEditModeChange={setEditMode}
          projectTitle={project?.title ?? ""}
          projectDescription={project?.description ?? ""}
          onUpdateMeta={handleUpdateMeta}
          onScoreLoadedChange={setViewerHasScore}
          onDirtyChange={setDirty}
        />
      </div>
    </div>
  );
}
