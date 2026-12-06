import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import LoginForm from "../components/LoginForm";
import ScoreViewer from "../components/ScoreViewer";
import Icon from "../components/ui/Icon";
import Modal from "../components/ui/Modal";
import Toggle from "../components/ui/Toggle";
import Tooltip from "../components/ui/Tooltip";
import { clearDraft, loadDraft, saveDraft } from "../lib/localDraft";

// Partitura en blanco (1 pista, 1 compás de 4/4), creada en el navegador.
async function blankScore(): Promise<Record<string, unknown>> {
  const at = await import("@coderline/alphatab");
  const score = at.importer.ScoreLoader.loadAlphaTex(
    '\\title "Sin título" \\tempo 90\n.\n\\track "Pista 1"\n\\clef G2 \\ts 4 4\n:4 r r r r |\n',
  );
  return JSON.parse(at.model.JsonConverter.scoreToJson(score));
}

/**
 * Editor sin cuenta (/editor). Todo ocurre en el navegador: abrir ficheros, editar,
 * reproducir y exportar. "Guardar" (y el guardado automático, unos segundos
 * después de cada cambio) escribe un único borrador en IndexedDB; no hay ninguna
 * llamada al backend (ni proyectos en la nube, ni render de audio).
 */
export default function GuestEditorPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  // Modal de inicio de sesión (botón arriba a la derecha). Al entrar, a los proyectos;
  // el borrador sigue en este navegador.
  const [loginOpen, setLoginOpen] = useState(false);
  const [scoreData, setScoreData] = useState<Record<string, unknown> | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [viewerHasScore, setViewerHasScore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cambiar la clave remonta el visor (para empezar de cero o descartar).
  const [viewerKey, setViewerKey] = useState(0);

  useEffect(() => {
    loadDraft()
      .then((draft) => {
        if (draft) {
          setScoreData(draft.score);
          setHasDraft(true);
        }
      })
      .catch(() => setError("Este navegador no permite guardar borradores locales."))
      .finally(() => setLoaded(true));
  }, []);

  async function handleSave(json: Record<string, unknown>) {
    try {
      await saveDraft(json);
      setHasDraft(true);
      setError(null);
    } catch (err) {
      setError("No se pudo guardar el borrador en este navegador. Exporta el fichero para no perderlo.");
      throw err;
    }
  }

  async function startBlank() {
    if (viewerHasScore && !window.confirm("¿Empezar una partitura en blanco? Se cerrará la actual.")) return;
    setScoreData(await blankScore());
    setViewerKey((k) => k + 1);
    setEditMode(true);
  }

  async function discard() {
    if (!window.confirm("¿Descartar el borrador guardado en este navegador?")) return;
    await clearDraft().catch(() => {});
    setHasDraft(false);
    setScoreData(null);
    setViewerHasScore(false);
    setEditMode(false);
    setViewerKey((k) => k + 1);
  }

  const hasContent = Boolean(scoreData) || viewerHasScore;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-4 border-b border-ink-600 bg-ink-900 px-5 py-3">
        <Tooltip label={user ? "Volver a tus proyectos" : "Volver al inicio"} side="bottom">
          <Link
            to={user ? "/" : "/landing"}
            aria-label="Volver"
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-ink-700 hover:text-slate-200"
          >
            <Icon name="arrowLeft" size={18} />
          </Link>
        </Tooltip>
        <div className="ml-auto flex items-center gap-3">
          <button className="btn-ghost py-1 text-sm" onClick={startBlank}>
            Partitura en blanco
          </button>
          {hasDraft && (
            <button className="btn-ghost py-1 text-sm" onClick={discard}>
              Descartar borrador
            </button>
          )}
          <Toggle checked={editMode} onChange={setEditMode} label="Modo edición" disabled={!hasContent} />
          {!user && (
            <button className="btn-primary py-1 text-sm" onClick={() => setLoginOpen(true)}>
              Iniciar sesión
            </button>
          )}
        </div>
      </header>

      <Modal open={loginOpen} onClose={() => setLoginOpen(false)} title="Inicia sesión" width={380}>
        <LoginForm onSuccess={() => navigate("/")} />
      </Modal>

      {error && <div className="bg-red-900/40 px-5 py-2 text-sm text-red-300">{error}</div>}

      <div className="min-h-0 flex-1">
        {loaded && (
          <ScoreViewer
            key={viewerKey}
            source={null}
            scoreData={scoreData}
            title="partitura"
            projectId="guest"
            onSave={handleSave}
            autosave
            editMode={editMode}
            onEditModeChange={setEditMode}
            onScoreLoadedChange={setViewerHasScore}
          />
        )}
      </div>
    </div>
  );
}
