// Página de subida para un asistente conectado por MCP (fase M4). El asistente no
// puede mandar ficheros por el chat: crea un enlace de un solo uso y el usuario
// suelta aquí el fichero. No necesita sesión: el enlace (firmado, de vida corta)
// es la credencial. Una partitura se convierte en proyecto; un audio se encola
// para el engine que pidió el asistente.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import AuthLayout from "../components/ui/AuthLayout";

interface UploadInfo {
  purpose: "score" | "audio";
  status: "pending" | "processing" | "done" | "expired";
  expires_at: string;
  title: string;
  engine: string;
  accept: string[];
  max_mb: number;
  result?: { project_id?: string; title?: string; job_id?: string } | null;
  error?: string | null;
}

type Result = NonNullable<UploadInfo["result"]>;

function detailOf(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed.detail === "string") return parsed.detail;
  } catch {
    /* sin JSON */
  }
  return status === 413 ? "El fichero es demasiado grande." : "No se pudo subir el fichero.";
}

export default function UploadPage() {
  const { token = "" } = useParams();
  const [info, setInfo] = useState<UploadInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch(`/api/uploads/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const body = await res.text();
        if (!res.ok) throw new Error(detailOf(body, res.status));
        const data: UploadInfo = JSON.parse(body);
        setInfo(data);
        if (data.status === "done" && data.result) setResult(data.result);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [token]);

  const send = useCallback(
    (file: File) => {
      if (!info) return;
      setError(null);
      const ext = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")).toLowerCase() : "";
      if (!info.accept.includes(ext)) {
        setError(`Formato no admitido (${ext || "sin extensión"}). Admitidos: ${info.accept.join(", ")}`);
        return;
      }
      if (file.size > info.max_mb * 1024 * 1024) {
        setError(`El fichero supera el máximo de ${info.max_mb} MB.`);
        return;
      }
      // XHR y no fetch: fetch no informa del progreso de subida.
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/uploads/${encodeURIComponent(token)}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(e.loaded / e.total);
      xhr.onload = () => {
        setProgress(null);
        if (xhr.status >= 200 && xhr.status < 300) {
          setResult(JSON.parse(xhr.responseText).result);
        } else {
          setError(detailOf(xhr.responseText, xhr.status));
        }
      };
      xhr.onerror = () => {
        setProgress(null);
        setError("Se cortó la conexión. Vuelve a intentarlo.");
      };
      const form = new FormData();
      form.append("file", file);
      setProgress(0);
      xhr.send(form);
    },
    [info, token],
  );

  const what = info?.purpose === "audio" ? "el audio" : "la partitura";
  const busy = progress !== null;

  return (
    <AuthLayout
      title={info?.purpose === "audio" ? "Subir audio para tu asistente" : "Subir una partitura"}
      footer={
        <Link to="/" className="text-accent hover:underline">
          Ir a Musix
        </Link>
      }
    >
      {loadError ? (
        <p className="text-center text-sm text-red-400">{loadError}</p>
      ) : !info ? (
        <p className="text-center text-sm text-slate-400">Comprobando el enlace…</p>
      ) : result ? (
        <div className="space-y-3 text-center text-sm text-slate-300">
          {result.project_id ? (
            <>
              <p>
                Listo: se ha creado el proyecto <b className="text-slate-100">{result.title}</b>.
              </p>
              <Link to={`/projects/${result.project_id}`} className="btn-primary inline-block">
                Abrir en el editor
              </Link>
            </>
          ) : (
            <p>Recibido. Tu asistente ya lo está procesando; vuelve a la conversación.</p>
          )}
          <p className="text-xs text-slate-500">Este enlace ya no se puede volver a usar.</p>
        </div>
      ) : info.status === "expired" ? (
        <p className="text-center text-sm text-red-400">
          Este enlace ha caducado. Pide uno nuevo a tu asistente.
        </p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-300">
            {info.purpose === "audio"
              ? `Tu asistente ha pedido un audio para procesarlo con ${info.engine}.`
              : info.title
                ? `Tu asistente creará el proyecto «${info.title}» con este fichero.`
                : "Tu asistente creará un proyecto nuevo con este fichero."}
          </p>
          <button
            type="button"
            className={`flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-sm transition-colors ${
              dragging ? "border-accent bg-ink-700 text-slate-100" : "border-ink-500 text-slate-400 hover:border-slate-400"
            }`}
            disabled={busy}
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files[0];
              if (file) send(file);
            }}
          >
            {busy ? (
              <>
                <span>Subiendo {what}… {Math.round((progress ?? 0) * 100)} %</span>
                <span className="h-1.5 w-full overflow-hidden rounded bg-ink-600">
                  <span className="block h-full bg-accent" style={{ width: `${(progress ?? 0) * 100}%` }} />
                </span>
              </>
            ) : (
              <>
                <span className="text-slate-200">Suelta aquí {what} o pulsa para elegir el fichero</span>
                <span className="text-xs">
                  {info.accept.join(" ")} · máx. {info.max_mb} MB
                </span>
              </>
            )}
          </button>
          <input
            ref={input}
            type="file"
            className="hidden"
            accept={info.accept.join(",")}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) send(file);
              e.target.value = "";
            }}
          />
          {(error || info.error) && <p className="text-sm text-red-400">{error || info.error}</p>}
          <p className="text-xs text-slate-500">
            Caduca el {new Date(info.expires_at).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" })}.
            {info.purpose === "score" && " El proyecto se guarda en tu cuenta de Musix."}
          </p>
        </div>
      )}
    </AuthLayout>
  );
}
