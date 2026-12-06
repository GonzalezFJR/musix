import { MARK_PARTS, MARK_STROKE, MARK_VIEWBOX, MU6, SIX_PARTS } from "../brand/mark";

// Marca µ6 inline (SVG, diseño monolínea). La µ usa currentColor (hereda el color del
// texto, así se adapta al tema); el 6 usa el teal de marca del tema (--accent). Para
// variantes en archivo ver public/brand/; la versión animada es AnimatedLogo.
export default function Logo({ className = "h-7 w-auto" }: { className?: string }) {
  return (
    <svg viewBox={MARK_VIEWBOX} className={className} role="img" aria-label="Musix">
      {MARK_PARTS.map((p) => (
        <path
          key={p}
          d={MU6[p]}
          fill="none"
          strokeWidth={MARK_STROKE}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ stroke: SIX_PARTS.has(p) ? "rgb(var(--accent))" : "currentColor" }}
        />
      ))}
    </svg>
  );
}
