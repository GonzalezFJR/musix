// Miniaturas line-art (40×40, trazo currentColor) para el panel «Añadir» y las cabeceras.

export function RecorderThumb({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <g transform="rotate(35 20 20)">
        {/* Cabeza con pico y ventana */}
        <path d="M17.6 2.5 Q20 1.6 22.4 2.5 L22.6 11 L23.4 12.6 L23.4 14.2 L16.6 14.2 L16.6 12.6 L17.4 11 Z" />
        <path d="M19 6.2 H21" />
        {/* Cuerpo, pie y campana */}
        <path d="M17.6 14.2 L18 30.4 M22.4 14.2 L22 30.4" />
        <path d="M17.3 30.4 H22.7 L23.6 35.5 Q20 36.8 16.4 35.5 Z" />
        {/* Agujeros */}
        <circle cx="20" cy="17.2" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="20" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="22.8" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="25.8" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="28.4" r="0.8" fill="currentColor" stroke="none" />
        <circle cx="20.6" cy="33" r="0.8" fill="currentColor" stroke="none" />
      </g>
    </svg>
  );
}

export function WhistleThumb({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <g transform="rotate(35 20 20)">
        {/* Boquilla de plástico (con relleno tenue) y ventana */}
        <path d="M17.5 2.6 Q20 1.8 22.5 2.6 L22.6 11.8 L17.4 11.8 Z" fill="currentColor" fillOpacity={0.25} />
        <path d="M18.9 7.2 H21.1" />
        {/* Tubo metálico */}
        <path d="M18.2 11.8 V37.2 H21.8 V11.8" />
        <circle cx="20" cy="16.4" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="19.4" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="22.4" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="26.4" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="29.4" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="20" cy="32.4" r="0.9" fill="currentColor" stroke="none" />
      </g>
    </svg>
  );
}
