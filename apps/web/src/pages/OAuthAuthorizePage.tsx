import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import AuthLayout from "../components/ui/AuthLayout";
import { api, ApiError, type OAuthAuthorizeInfo } from "../lib/api";
import { rememberReturnTo } from "../lib/returnTo";

/**
 * Pantalla de consentimiento OAuth (`/oauth/authorize`): un cliente MCP (Claude,
 * ChatGPT…) pide acceso a la cuenta. Es el `authorization_endpoint` que anuncia el
 * backend; quien valida y emite el código es la API.
 */
export default function OAuthAuthorizePage() {
  const { user, loading, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [info, setInfo] = useState<OAuthAuthorizeInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      rememberReturnTo(location.pathname + location.search);
      navigate("/login", { replace: true });
      return;
    }
    api
      .oauthAuthorizeInfo(location.search)
      .then(setInfo)
      .catch((e) => setError(e instanceof ApiError ? e.message : "No se pudo validar la petición"));
  }, [user, loading, location.pathname, location.search, navigate]);

  async function decide(approve: boolean) {
    setBusy(true);
    setError(null);
    try {
      const params = Object.fromEntries(new URLSearchParams(location.search));
      const { redirect_to } = await api.oauthDecide(params, approve);
      window.location.assign(redirect_to);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Algo salió mal");
      setBusy(false);
    }
  }

  function switchAccount() {
    rememberReturnTo(location.pathname + location.search);
    logout();
    navigate("/login", { replace: true });
  }

  if (loading || (!info && !error)) {
    return <div className="flex h-full items-center justify-center text-slate-400">Cargando…</div>;
  }

  if (!info || !info.ok) {
    return (
      <AuthLayout title="No se puede conectar" subtitle="La petición de la aplicación no es válida">
        <p className="mb-4 text-sm text-red-300">{error ?? info?.error}</p>
        {info?.redirect_to ? (
          <button className="btn-primary w-full" onClick={() => window.location.assign(info.redirect_to!)}>
            Volver a la aplicación
          </button>
        ) : (
          <p className="text-sm text-slate-400">Puedes cerrar esta pestaña.</p>
        )}
      </AuthLayout>
    );
  }

  const name = info.client_name || "Una aplicación";
  return (
    <AuthLayout title="Conectar una aplicación" subtitle={`${name} quiere acceder a tu cuenta de Musix`}>
      <div className="space-y-4 text-sm">
        <div className="rounded-md border border-ink-600 px-4 py-3">
          <div className="font-medium text-white">{name}</div>
          {info.client_uri && (
            <a href={info.client_uri} target="_blank" rel="noreferrer" className="text-xs text-accent hover:underline">
              {info.client_uri}
            </a>
          )}
          {info.client_id.startsWith("https://") ? (
            <div className="mt-1 break-all text-xs text-slate-500">Identificada como {info.client_id}</div>
          ) : (
            // Registro dinámico: el nombre y la web los declara la propia aplicación.
            <div className="mt-1 text-xs text-slate-500">
              Nombre declarado por la propia aplicación, sin verificar. Permite el acceso solo si acabas de
              iniciar tú la conexión.
            </div>
          )}
        </div>

        <div>
          <div className="mb-1 text-slate-400">Podrá:</div>
          <ul className="list-disc space-y-1 pl-5 text-slate-200">
            {info.scopes.map((s) => (
              <li key={s.id}>{s.label}</li>
            ))}
          </ul>
        </div>

        <p className="text-slate-400">
          Entrarás como <span className="text-slate-200">{user?.email}</span>{" "}
          <button className="text-accent hover:underline" onClick={switchAccount}>
            (cambiar)
          </button>
          . Al permitirlo volverás a <span className="text-slate-200">{info.redirect_host}</span>. Puedes
          revocar el acceso cuando quieras en Ajustes → Aplicaciones conectadas.
        </p>

        {!info.allowed && (
          <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-200">
            Tu cuenta no tiene acceso por MCP. Si crees que debería, pídeselo al administrador de Musix.
          </p>
        )}
        {error && <p className="text-red-300">{error}</p>}

        <div className="flex gap-3">
          <button className="btn-ghost flex-1" disabled={busy} onClick={() => decide(false)}>
            Cancelar
          </button>
          {info.allowed && (
            <button className="btn-primary flex-1" disabled={busy} onClick={() => decide(true)}>
              {busy ? "Conectando…" : "Permitir"}
            </button>
          )}
        </div>
      </div>
    </AuthLayout>
  );
}
