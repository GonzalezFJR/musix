import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import AuthLayout from "../components/ui/AuthLayout";
import GoogleButton from "../components/ui/GoogleButton";
import { usePublicConfig } from "../config/PublicConfigContext";
import { ApiError } from "../lib/api";
import { takeReturnTo } from "../lib/returnTo";

// Códigos con los que el backend devuelve aquí un login con Google fallido.
const GOOGLE_ERRORS: Record<string, string> = {
  not_invited:
    "Esa cuenta de Google no tiene acceso. El registro es por invitación: pide una a un administrador.",
  email_not_verified: "Google no ha verificado ese email, así que no podemos usarlo para entrar.",
  google_failed: "No se pudo completar el inicio de sesión con Google. Inténtalo de nuevo.",
  google_cancelled: "Has cancelado el inicio de sesión con Google.",
};

export default function LoginPage() {
  const { login, user } = useAuth();
  const { registration_enabled } = usePublicConfig();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(
    GOOGLE_ERRORS[params.get("error") ?? ""] ?? null,
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) navigate(takeReturnTo(), { replace: true });
  }, [user, navigate]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password); // el efecto de arriba redirige al cambiar `user`
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Algo salió mal");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Inicia sesión"
      subtitle="Bienvenido de nuevo a Musix"
      footer={
        registration_enabled ? (
          <>
            ¿No tienes cuenta?{" "}
            <Link to="/register" className="text-accent hover:underline">
              Regístrate
            </Link>
          </>
        ) : (
          <>
            El acceso es por invitación.{" "}
            <Link to="/try" className="text-accent hover:underline">
              Probar sin cuenta
            </Link>
          </>
        )
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <input
          className="input"
          type="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          autoFocus
        />
        <input
          className="input"
          type="password"
          placeholder="Contraseña"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        {error && <p className="text-sm text-red-400">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? "…" : "Entrar"}
        </button>
      </form>

      <div className="mt-3 text-center">
        <Link to="/forgot-password" className="text-sm text-slate-400 hover:text-accent">
          ¿Olvidaste tu contraseña?
        </Link>
      </div>

      <div className="my-4 flex items-center gap-3 text-xs text-slate-500">
        <span className="h-px flex-1 bg-ink-600" />o<span className="h-px flex-1 bg-ink-600" />
      </div>
      <GoogleButton />
    </AuthLayout>
  );
}
