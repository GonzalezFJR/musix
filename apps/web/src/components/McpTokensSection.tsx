import { useEffect, useState } from "react";

import { useAuth } from "../auth/AuthContext";
import { api, ApiError, type ApiToken, type ApiTokenCreated } from "../lib/api";

// Caducidades que se ofrecen al crear un token (null = no caduca).
const EXPIRY_OPTIONS: { label: string; days: number | null }[] = [
  { label: "30 días", days: 30 },
  { label: "90 días", days: 90 },
  { label: "1 año", days: 365 },
  { label: "No caduca", days: null },
];

function fmtDate(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "—";
}

/**
 * Ajustes → Conexión MCP: tokens personales para que un cliente de IA (Claude Code,
 * etc.) lea los proyectos del usuario. El secreto se muestra una sola vez.
 */
export default function McpTokensSection() {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [name, setName] = useState("");
  const [days, setDays] = useState<number | null>(90);
  const [write, setWrite] = useState(true);
  const [audio, setAudio] = useState(false);
  // Trabajos de audio y render: solo cuentas con acceso a lo experimental.
  const canAudio = useAuth().user?.experimental ?? false;
  const [created, setCreated] = useState<ApiTokenCreated | null>(null);
  const [copied, setCopied] = useState<"token" | "command" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.tokens().then(setTokens).catch((e) => setError(messageOf(e)));
  }, []);

  function messageOf(e: unknown): string {
    return e instanceof ApiError ? e.message : String((e as Error)?.message ?? e);
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    setCopied(null);
    try {
      const token = await api.createToken(name.trim(), days, write, canAudio && audio);
      setCreated(token);
      setName("");
      setTokens((list) => [token, ...list]);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(token: ApiToken) {
    if (!confirm(`¿Revocar el token "${token.name}"? El cliente que lo use dejará de tener acceso.`)) return;
    setError(null);
    try {
      await api.revokeToken(token.id);
      setTokens((list) => list.filter((t) => t.id !== token.id));
      if (created?.id === token.id) setCreated(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }

  const command = created
    ? `claude mcp add --transport http musix ${created.mcp_url} --header "Authorization: Bearer ${created.token}"`
    : "";

  async function copy(what: "token" | "command") {
    if (!created) return;
    await navigator.clipboard.writeText(what === "token" ? created.token : command);
    setCopied(what);
  }

  return (
    <section className="card mb-6 p-6">
      <h2 className="mb-1 font-semibold text-white">
        Conexión MCP <span className="ml-1 text-xs font-normal text-slate-400">experimental</span>
      </h2>
      <p className="mb-4 text-sm text-slate-400">
        Conecta un cliente de IA (Claude, ChatGPT y otros compatibles con MCP) para que lea y, si lo
        permites, edite tus proyectos y partituras, y los importe o exporte. Cada cambio que haga queda en el historial de versiones del
        proyecto y se puede deshacer. Crea un token por cliente; puedes revocarlos cuando quieras.
      </p>

      {error && (
        <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 px-4 py-2 text-sm text-red-300">
          {error}
        </div>
      )}

      <form onSubmit={create} className="flex flex-wrap items-end gap-3">
        <label className="min-w-[12rem] flex-1">
          <span className="mb-1 block text-sm text-slate-400">Nombre del token</span>
          <input
            className="input"
            placeholder="p. ej. Claude Code del portátil"
            value={name}
            maxLength={60}
            required
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          <span className="mb-1 block text-sm text-slate-400">Caducidad</span>
          <select
            className="input"
            value={days ?? "never"}
            onChange={(e) => setDays(e.target.value === "never" ? null : Number(e.target.value))}
          >
            {EXPIRY_OPTIONS.map((o) => (
              <option key={o.label} value={o.days ?? "never"}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm text-slate-300">
          <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
          Permitir que edite
        </label>
        {canAudio && (
          <label className="flex items-center gap-2 pb-2 text-sm text-slate-300" title="Transcribir, analizar audio y generar MP3 en el servidor">
            <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
            Trabajos de audio
          </label>
        )}
        <button className="btn-primary" disabled={busy || !name.trim()}>
          {busy ? "Creando…" : "Crear token"}
        </button>
      </form>

      {created && (
        <div className="mt-4 rounded-md border border-accent/30 bg-accent/10 px-4 py-3 text-sm">
          <p className="text-slate-200">
            Token creado. <span className="text-slate-400">Cópialo ahora: no se volverá a mostrar.</span>
          </p>
          <div className="mt-2 flex items-center gap-2">
            <input
              className="input flex-1 py-1 font-mono text-xs"
              readOnly
              value={created.token}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Token personal"
            />
            <button type="button" className="btn-ghost py-1 text-sm" onClick={() => copy("token")}>
              {copied === "token" ? "Copiado" : "Copiar"}
            </button>
          </div>
          <p className="mt-3 text-slate-400">Para añadirlo a Claude Code:</p>
          <div className="mt-1 flex items-center gap-2">
            <input
              className="input flex-1 py-1 font-mono text-xs"
              readOnly
              value={command}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Comando para Claude Code"
            />
            <button type="button" className="btn-ghost py-1 text-sm" onClick={() => copy("command")}>
              {copied === "command" ? "Copiado" : "Copiar"}
            </button>
          </div>
        </div>
      )}

      {tokens.length > 0 && (
        <div className="mt-4 overflow-x-auto rounded-md border border-ink-700">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-ink-700 text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2 font-medium">Nombre</th>
                <th className="px-3 py-2 font-medium">Token</th>
                <th className="px-3 py-2 font-medium">Permisos</th>
                <th className="px-3 py-2 font-medium">Creado</th>
                <th className="px-3 py-2 font-medium">Caduca</th>
                <th className="px-3 py-2 font-medium">Último uso</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.id} className="border-b border-ink-800 last:border-0">
                  <td className="px-3 py-2 text-slate-200">{t.name}</td>
                  <td className="px-3 py-2 font-mono text-xs text-slate-400">{t.prefix}…</td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-400">
                    {t.scopes.includes("projects:write") ? "Leer y editar" : "Solo leer"}
                    {t.scopes.includes("audio:run") && " · audio"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-400">{fmtDate(t.created_at)}</td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-400">
                    {t.expires_at ? fmtDate(t.expires_at) : "Nunca"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-400">{fmtDate(t.last_used_at)}</td>
                  <td className="px-3 py-2 text-right">
                    <button className="text-sm text-red-300 hover:text-red-200" onClick={() => revoke(t)}>
                      Revocar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
