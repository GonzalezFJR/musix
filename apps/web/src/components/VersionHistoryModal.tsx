// Historial de versiones de la partitura de un proyecto. Cada guardado (del editor,
// de un asistente conectado por MCP, de la Score API…) deja una versión; restaurar
// una crea otra nueva, así que también se puede deshacer.
import { useEffect, useState } from "react";

import { api, ApiError, type ScoreVersion } from "../lib/api";
import Modal from "./ui/Modal";

const SOURCE_LABELS: Record<string, string> = {
  editor: "Editor",
  mcp: "Asistente (MCP)",
  api: "Score API",
  restore: "Restauración",
  import: "Importación",
  previous: "Estado anterior",
};

function when(iso: string) {
  return new Date(iso).toLocaleString("es-ES", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface Props {
  open: boolean;
  projectId: string;
  // ETag que tiene el editor ahora: restaurar no pisa cambios de otro sitio.
  currentEtag: string | null;
  // Hay cambios sin guardar en el editor (se perderán al restaurar).
  dirty: boolean;
  onClose: () => void;
  onRestored: () => void;
}

export default function VersionHistoryModal({ open, projectId, currentEtag, dirty, onClose, onRestored }: Props) {
  const [versions, setVersions] = useState<ScoreVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setVersions(null);
    setError(null);
    api
      .listVersions(projectId)
      .then(setVersions)
      .catch(() => setError("No se pudo cargar el historial."));
  }, [open, projectId]);

  async function restore(v: ScoreVersion) {
    const warning = dirty ? "\n\nTienes cambios sin guardar en el editor: se perderán." : "";
    if (!window.confirm(`¿Volver a la versión del ${when(v.created_at)}?${warning}\n\nPodrás deshacerlo desde este mismo historial.`)) {
      return;
    }
    setBusy(v.id);
    setError(null);
    try {
      await api.restoreVersion(projectId, v.id, currentEtag);
      onRestored();
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409
          ? "La partitura ha cambiado en el servidor. Recarga el editor y vuelve a intentarlo."
          : "No se pudo restaurar la versión.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Historial de versiones" width={560}>
      <div className="space-y-3 p-5 text-sm">
        <p className="text-slate-400">
          Cada guardado deja una versión (los guardados seguidos del editor se agrupan). Se conservan las 50 últimas.
        </p>
        {error && <div className="rounded-md bg-red-900/40 px-3 py-2 text-red-300">{error}</div>}
        {versions === null && !error && <p className="text-slate-500">Cargando…</p>}
        {versions?.length === 0 && <p className="text-slate-500">Aún no hay versiones guardadas.</p>}
        <ul className="divide-y divide-ink-600 rounded-lg border border-ink-600">
          {versions?.map((v) => (
            <li key={v.id} className="flex items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-200">{when(v.created_at)}</span>
                  <span className="rounded bg-ink-700 px-1.5 py-0.5 text-xs text-slate-300">
                    {SOURCE_LABELS[v.source] ?? v.source}
                  </span>
                  {v.current && (
                    <span className="rounded bg-emerald-900/50 px-1.5 py-0.5 text-xs text-emerald-300">Actual</span>
                  )}
                </div>
                {v.label && <div className="truncate text-xs text-slate-500" title={v.label}>{v.label}</div>}
              </div>
              {!v.current && (
                <button
                  className="rounded-md border border-ink-500 px-2.5 py-1 text-xs text-slate-200 transition-colors hover:bg-ink-600 disabled:opacity-50"
                  onClick={() => restore(v)}
                  disabled={busy !== null}
                >
                  {busy === v.id ? "Restaurando…" : "Restaurar"}
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
