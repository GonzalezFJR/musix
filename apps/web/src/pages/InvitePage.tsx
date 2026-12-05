import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import AuthLayout from "../components/ui/AuthLayout";
import GoogleButton from "../components/ui/GoogleButton";
import { api, ApiError, type InvitationInfo } from "../lib/api";

const PASSWORD_MIN = 8;

/** Alta por invitación: el enlace del email trae `?email=…&token=…`. */
export default function InvitePage() {
  const { acceptInvitation, user } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const email = params.get("email") ?? "";
  const token = params.get("token") ?? "";

  const [info, setInfo] = useState<InvitationInfo | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) return; // con sesión abierta no se valida nada: se va al dashboard
    if (!email || !token) {
      setInvalid(true);
      return;
    }
    api
      .getInvitation(email, token)
      .then(setInfo)
      .catch(() => setInvalid(true));
  }, [email, token, user]);

  useEffect(() => {
    if (user) navigate("/", { replace: true });
  }, [user, navigate]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await acceptInvitation({ email, token, password, display_name: displayName });
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Algo salió mal");
    } finally {
      setBusy(false);
    }
  }

  if (invalid) {
    return (
      <AuthLayout
        title="Invitación no válida"
        subtitle="El enlace ha caducado o ya se ha usado"
        footer={
          <Link to="/login" className="text-accent hover:underline">
            Ir a iniciar sesión
          </Link>
        }
      >
        <p className="text-center text-sm text-slate-400">
          Pide a quien te invitó que te envíe una invitación nueva.
        </p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Crea tu cuenta"
      subtitle={info ? `Invitación para ${info.email}` : "Comprobando la invitación…"}
      footer={
        <>
          ¿Ya tienes cuenta?{" "}
          <Link to="/login" className="text-accent hover:underline">
            Inicia sesión
          </Link>
        </>
      }
    >
      {info && (
        <>
          <form onSubmit={submit} className="space-y-4">
            <input className="input opacity-70" type="email" value={info.email} readOnly aria-label="Email" />
            <input
              className="input"
              type="password"
              placeholder={`Contraseña (mínimo ${PASSWORD_MIN} caracteres)`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={PASSWORD_MIN}
              autoComplete="new-password"
              autoFocus
            />
            <input
              className="input"
              type="text"
              placeholder="Nombre para mostrar (opcional)"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            {error && <p className="text-sm text-red-400">{error}</p>}
            <button className="btn-primary w-full" disabled={busy}>
              {busy ? "…" : "Crear cuenta"}
            </button>
          </form>

          <div className="my-4 flex items-center gap-3 text-xs text-slate-500">
            <span className="h-px flex-1 bg-ink-600" />o<span className="h-px flex-1 bg-ink-600" />
          </div>
          {/* Con Google no hace falta contraseña: basta entrar con ese mismo email. */}
          <GoogleButton label={`Continuar con Google (${info.email})`} />
        </>
      )}
    </AuthLayout>
  );
}
