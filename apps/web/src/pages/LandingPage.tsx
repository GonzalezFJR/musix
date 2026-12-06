import { Link } from "react-router-dom";

// Landing pública: solo la animación de µ6 y las dos entradas (el editor en el
// navegador y el login). Sin textos: el registro es por invitación.
export default function LandingPage() {
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-6">
      {/* Logo animado: µ → corchea, 6 → bemol (transformación secuencial). */}
      <img
        src="/brand/musix-logo-animated.svg"
        alt="µ6"
        className="mb-12 h-36 w-auto"
        width={166}
        height={135}
      />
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
