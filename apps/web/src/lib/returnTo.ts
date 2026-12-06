// Adónde volver tras iniciar sesión (p. ej. la pantalla de consentimiento OAuth).
// Se guarda en sessionStorage para que sobreviva al viaje de ida y vuelta a Google.
const KEY = "musix-return-to";

export function rememberReturnTo(path: string) {
  sessionStorage.setItem(KEY, path);
}

/** Devuelve (y olvida) la ruta guardada; solo rutas internas. Por defecto, "/". */
export function takeReturnTo(): string {
  const value = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  return value && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}
