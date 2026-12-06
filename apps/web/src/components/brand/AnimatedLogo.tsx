import { useEffect, useRef } from "react";

import { MARK_PARTS, MARK_STROKE, MARK_VIEWBOX, MU6, NOTE_FLAT, SIX_PARTS } from "./mark";

/**
 * µ6 animado («morph elástico»): los cinco trazos saltan a la vez a ♪♭ con un rebote
 * corto, la cabeza de la nota se rellena y la marca da un pulso con halo; después
 * vuelve a µ6. En bucle.
 *
 * Se pinta ya en reposo (µ6) y anime.js se carga bajo demanda, así que no pesa en la
 * primera descarga. Con «reducir movimiento» se queda quieto.
 */
export default function AnimatedLogo({ className = "h-36 w-auto" }: { className?: string }) {
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const root = svgRef.current;
    if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let cancelled = false;
    let stop: (() => void) | null = null;

    import("animejs").then(({ createTimeline }) => {
      if (cancelled) return;
      const q = (s: string) => root.querySelector(s) as SVGElement;
      const tl = createTimeline({ loop: true, loopDelay: 250 });
      MARK_PARTS.forEach((p, i) => {
        tl.add(q(`.${p}`), { d: NOTE_FLAT[p], duration: 1100, ease: "outElastic(1,.8)" }, 400 + i * 40);
      });
      tl.add(q(".bowl"), { fillOpacity: 1, duration: 420, ease: "outQuad" }, 620)
        .add(q(".halo"), { opacity: [{ to: 1, duration: 260 }, { to: 0, duration: 800 }], scale: [0.7, 1.25], ease: "outQuad" }, 900)
        .add(q(".mark"), { scale: [{ to: 1.05, duration: 220, ease: "outQuad" }, { to: 1, duration: 480, ease: "inOutSine" }] }, 900);
      MARK_PARTS.forEach((p, i) => {
        tl.add(q(`.${p}`), { d: MU6[p], duration: 800, ease: "inOutCubic" }, 3000 + i * 30);
      });
      tl.add(q(".bowl"), { fillOpacity: 0, duration: 300, ease: "outQuad" }, 3000);
      stop = () => tl.revert();
    });

    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  const origin = { transformBox: "fill-box", transformOrigin: "center" } as const;
  return (
    <svg ref={svgRef} viewBox={MARK_VIEWBOX} className={className} role="img" aria-label="Musix" overflow="visible">
      <defs>
        <radialGradient id="mu6-halo">
          <stop offset="0" stopColor="rgb(var(--accent))" stopOpacity=".3" />
          <stop offset="1" stopColor="rgb(var(--accent))" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle className="halo" cx="73" cy="64" r="52" fill="url(#mu6-halo)" opacity="0" style={origin} />
      <g className="mark" style={origin}>
        {MARK_PARTS.map((p) => (
          <path
            key={p}
            className={p}
            d={MU6[p]}
            strokeWidth={MARK_STROKE}
            strokeLinecap="round"
            strokeLinejoin="round"
            // La cabeza de la nota (el cuenco de la µ) se rellena al formarse.
            fill={p === "bowl" ? "currentColor" : "none"}
            fillOpacity={0}
            style={{ stroke: SIX_PARTS.has(p) ? "rgb(var(--accent))" : "currentColor" }}
          />
        ))}
      </g>
    </svg>
  );
}
