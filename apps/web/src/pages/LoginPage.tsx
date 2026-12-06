import { useEffect } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import LoginForm from "../components/LoginForm";
import AuthLayout from "../components/ui/AuthLayout";
import { usePublicConfig } from "../config/PublicConfigContext";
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
  const { user } = useAuth();
  const { registration_enabled } = usePublicConfig();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  useEffect(() => {
    if (user) navigate(takeReturnTo(), { replace: true });
  }, [user, navigate]);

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
            <Link to="/editor" className="text-accent hover:underline">
              Abrir el editor
            </Link>
          </>
        )
      }
    >
      {/* Al entrar, el efecto de arriba redirige (cambia `user`). */}
      <LoginForm initialError={GOOGLE_ERRORS[params.get("error") ?? ""] ?? null} />
    </AuthLayout>
  );
}
