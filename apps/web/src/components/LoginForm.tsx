import { useState } from "react";
import { Link } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import { usePublicConfig } from "../config/PublicConfigContext";
import { ApiError } from "../lib/api";
import GoogleButton from "./ui/GoogleButton";

/** Formulario de inicio de sesión (email + contraseña, y Google). Lo usan la página
 *  /login y el modal del editor sin cuenta. `onSuccess` se llama tras entrar. */
export default function LoginForm({
  initialError = null,
  onSuccess,
}: {
  initialError?: string | null;
  onSuccess?: () => void;
}) {
  const { login } = useAuth();
  const { google_enabled } = usePublicConfig();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password);
      onSuccess?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Algo salió mal");
      setBusy(false);
    }
  }

  return (
    <>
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

      {google_enabled && (
        <>
          <div className="my-4 flex items-center gap-3 text-xs text-slate-500">
            <span className="h-px flex-1 bg-ink-600" />o<span className="h-px flex-1 bg-ink-600" />
          </div>
          <GoogleButton />
        </>
      )}
    </>
  );
}
