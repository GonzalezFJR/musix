import { useEffect, useRef } from "react";

export interface ShortcutHandlers {
  onPlayPause?: () => void;
  onSpeedUp?: () => void;
  onSpeedDown?: () => void;
  // `shift`: con Mayús (ampliar selección / cambio cromático).
  onArrowLeft?: (shift: boolean) => void;
  onArrowRight?: (shift: boolean) => void;
  onArrowUp?: (shift: boolean) => void;
  onArrowDown?: (shift: boolean) => void;
  onHome?: () => void;
  onToggleMetronome?: () => void;
  onToggleInstruments?: () => void;
  onToggleLoop?: () => void;
  /** Esc: quita la selección. */
  onEscape?: () => void;
  /** Ctrl+K: paleta de comandos. */
  onCommandPalette?: () => void;
  /** Tecla Menú o Mayús+F10: menú contextual de la selección. */
  onContextMenuKey?: () => void;
  /** Ctrl+↑/↓: pista anterior / siguiente. */
  onTrackStep?: (dir: 1 | -1) => void;
  /** Ctrl+G: ir al compás. */
  onGoToBar?: () => void;
  onDigit?: (d: number) => void;
  onDelete?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onPlace?: () => void;
  onDot?: () => void;
  onEditLyric?: () => void;
  onSave?: () => void;
}

export function isTyping(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  if (!node) return false;
  const tag = node.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable;
}

/** Atajos globales del editor de partitura. */
export function useShortcuts(handlers: ShortcutHandlers) {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const h = ref.current;

      // Guardar ya (Ctrl/Cmd+S), también escribiendo en un campo: nunca el
      // "Guardar página" del navegador.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "s" || e.key === "S")) {
        if (!h.onSave) return;
        e.preventDefault();
        if (!e.repeat) h.onSave();
        return;
      }
      // Paleta de comandos (también desde un campo de texto).
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "K")) {
        if (!h.onCommandPalette) return;
        e.preventDefault();
        h.onCommandPalette();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "g" || e.key === "G")) {
        if (!h.onGoToBar || isTyping(e.target)) return;
        e.preventDefault();
        h.onGoToBar();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (!h.onTrackStep || isTyping(e.target)) return;
        e.preventDefault();
        h.onTrackStep(e.key === "ArrowUp" ? -1 : 1);
        return;
      }
      if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && !isTyping(e.target)) {
        if (!h.onContextMenuKey) return;
        e.preventDefault();
        h.onContextMenuKey();
        return;
      }
      // Deshacer / rehacer (también funciona con foco en controles).
      if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) {
        if (isTyping(e.target)) return;
        e.preventDefault();
        if (e.shiftKey) h.onRedo?.();
        else h.onUndo?.();
        return;
      }
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key >= "0" && e.key <= "9") {
        h.onDigit?.(Number(e.key));
        return;
      }
      switch (e.key) {
        case " ":
          e.preventDefault();
          // Quita el foco de cualquier botón para que el espacio no lo "re-pulse"
          // y siga sirviendo para play/pausa en pulsaciones siguientes.
          (document.activeElement as HTMLElement | null)?.blur();
          h.onPlayPause?.();
          break;
        case "+":
        case "=":
          e.preventDefault();
          h.onSpeedUp?.();
          break;
        case "-":
        case "_":
          e.preventDefault();
          h.onSpeedDown?.();
          break;
        case "ArrowRight":
          e.preventDefault();
          h.onArrowRight?.(e.shiftKey);
          break;
        case "ArrowLeft":
          e.preventDefault();
          h.onArrowLeft?.(e.shiftKey);
          break;
        case "ArrowUp":
          e.preventDefault();
          h.onArrowUp?.(e.shiftKey);
          break;
        case "ArrowDown":
          e.preventDefault();
          h.onArrowDown?.(e.shiftKey);
          break;
        case "Home":
          e.preventDefault();
          h.onHome?.();
          break;
        case "Enter":
          e.preventDefault();
          h.onPlace?.();
          break;
        case ".":
          e.preventDefault();
          h.onDot?.();
          break;
        case "Delete":
        case "Backspace":
          h.onDelete?.();
          break;
        case "Escape":
          h.onEscape?.();
          break;
        case "m":
        case "M":
          h.onToggleMetronome?.();
          break;
        case "i":
        case "I":
          h.onToggleInstruments?.();
          break;
        case "l":
        case "L":
          h.onToggleLoop?.();
          break;
        case "t":
        case "T":
          h.onEditLyric?.();
          break;
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
