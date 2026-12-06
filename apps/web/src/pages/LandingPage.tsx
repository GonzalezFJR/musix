import { Link } from "react-router-dom";

import AnimatedLogo from "../components/brand/AnimatedLogo";

// Landing pública: solo la animación de µ6 y las dos entradas (el editor en el
// navegador y el login). Sin textos: el registro es por invitación.
export default function LandingPage() {
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-6">
      {/* Logo animado: µ6 → corchea y bemol (morph elástico) y vuelta. */}
      <AnimatedLogo className="mb-12 h-40 w-auto text-white" />
      <div className="flex w-56 flex-col gap-3">
        <Link to="/editor" className="btn-primary py-2.5 text-base">
          Entrar
        </Link>
        <Link to="/login" className="btn-ghost py-2.5 text-base">
          Iniciar sesión
        </Link>
      </div>
    </div>
  );
}
