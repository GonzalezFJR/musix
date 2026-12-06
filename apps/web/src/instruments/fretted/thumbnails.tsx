// Miniaturas line-art (40×40, trazo currentColor) de los instrumentos de mástil.
import type { ComponentType, ReactNode } from "react";

import type { FrettedKind } from "../stringLogic";

function Svg({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 40 40"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

/** Clavijas a los dos lados de la pala, en las alturas dadas. */
const pegs = (ys: number[], left: number, right: number) => (
  <path d={ys.map((y) => `M${left} ${y}h-2M${right} ${y}h2`).join("")} />
);

function Guitar({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M17.4 2.2h5.2l-.5 5.4h-4.2z" />
      {pegs([3.6, 5.1, 6.6], 17.5, 22.5)}
      <path d="M18.6 7.6v9.9M21.4 7.6v9.9" />
      <path d="M20 17.5c4.5 0 6.5 2 6 5-.4 2.1-1.4 3.1-.2 4.7 2.8 2.2 3 6.4 1 8.7-2.2 2.5-11.4 2.5-13.6 0-2-2.3-1.8-6.5 1-8.7 1.2-1.6.2-2.6-.2-4.7-.5-3 1.5-5 6-5z" />
      <circle cx="20" cy="25.6" r="2.6" />
      <path d="M17 32.6h6" />
    </Svg>
  );
}

function Bass({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M18.7 1.6h3.4l.6 1.2v6.8l-.9.8h-3.1z" />
      <path d="M22.7 2.9h2.2M22.7 4.7h2.2M22.7 6.5h2.2M22.7 8.3h2.2" />
      <path d="M18.8 10.4v11.4M21.2 10.4v11.4" />
      <path d="M18.8 21.8c-1.3-1.5-3.2-3.4-4.8-2.4-1.2.8-.4 3 .2 4.6-2.2 1.8-3 5.8-1.6 9.4 1.6 4 6.4 5.2 10 4.2 3.8-1 6-4.6 5.2-8.2-.5-2.2-2-3.4-1.9-5 .1-1.8 1.7-4 .1-5.2-1.4-1-3.4.9-4.8 2.6" />
      <rect x="16.6" y="27.6" width="6.8" height="2.4" rx="1" />
      <path d="M16.8 33.8h6.4" />
    </Svg>
  );
}

function Banjo({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M17.4 2.2h5.2l-.5 5.2h-4.2z" />
      {pegs([3.6, 5.1, 6.6], 17.5, 22.5)}
      <path d="M18.8 7.4v12.7M21.2 7.4v12.7" />
      {/* Clavija de la 5ª cuerda, a media altura del mástil. */}
      <path d="M21.2 13.2h1.4" />
      <circle cx="24" cy="13.2" r="1.3" />
      <circle cx="20" cy="29" r="9" />
      <circle cx="20" cy="29" r="6.6" strokeWidth="1" />
      <path d="M17.6 31.4h4.8M20 33.6v3.4" />
    </Svg>
  );
}

function Mandolin({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M17.4 2.2h5.2l-.4 5.6h-4.4z" />
      {pegs([3.5, 4.9, 6.3], 17.5, 22.5)}
      <path d="M18.8 7.8v10M21.2 7.8v10" />
      <path d="M20 17c5.5 2.5 8.6 8.5 8.1 13.6-.5 5-3.9 7.7-8.1 7.7s-7.6-2.7-8.1-7.7c-.5-5.1 2.6-11.1 8.1-13.6z" />
      <ellipse cx="20" cy="27.4" rx="2" ry="2.8" />
      <path d="M17.6 33.2h4.8" />
    </Svg>
  );
}

function Ukulele({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M17.6 7.6h4.8l-.4 4.4h-4z" />
      {pegs([9, 10.8], 17.7, 22.3)}
      <path d="M18.8 12v9M21.2 12v9" />
      <path d="M20 21c3.4 0 5 1.5 4.6 3.8-.3 1.6-1 2.4-.2 3.6 2.2 1.6 2.3 4.8.8 6.6-1.7 1.9-8.7 1.9-10.4 0-1.5-1.8-1.4-5 .8-6.6.8-1.2.1-2-.2-3.6-.4-2.3 1.2-3.8 4.6-3.8z" />
      <circle cx="20" cy="27" r="2" />
      <path d="M17.8 32.4h4.4" />
    </Svg>
  );
}

export const THUMBNAILS: Record<FrettedKind, ComponentType<{ className?: string }>> = {
  guitar: Guitar,
  bass: Bass,
  banjo: Banjo,
  mandolin: Mandolin,
  ukulele: Ukulele,
};
