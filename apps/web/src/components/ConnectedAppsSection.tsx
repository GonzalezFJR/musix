import { useEffect, useState } from "react";

import { api, ApiError, type OAuthGrant } from "../lib/api";

function fmtDate(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "—";
}

/** Ajustes → Aplicaciones conectadas: clientes autorizados por OAuth (Claude, ChatGPT…). */
export default function ConnectedAppsSection({ show }: { show: boolean }) {
  const [grants, setGrants] = useState<OAuthGrant[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.oauthGrants().then(setGrants).catch(() => {});
  }, []);

  async function revoke(g: OAuthGrant) {
    if (!confirm(`¿Desconectar "${g.client_name}"? Perderá el acceso a tu cuenta al instante.`)) return;
    setError(null);
    try {
      await api.oauthRevokeGrant(g.id);
      setGrants((list) => list.filter((x) => x.id !== g.id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "No se pudo desconectar");
    }
  }

  if (!show && grants.length === 0) return null;
  return (
    <section className="card mb-6 p-6">
      <h2 className="mb-1 font-semibold text-white">Aplicaciones conectadas</h2>
      <p className="mb-4 text-sm text-slate-400">
        Clientes de IA a los que has dado acceso iniciando sesión desde ellos (p. ej. al añadir Musix como
        conector en Claude). Desconectarlos les quita el acceso al instante.
      </p>
      {error && <p className="mb-3 text-sm text-red-300">{error}</p>}
      {grants.length === 0 ? (
        <p className="text-sm text-slate-500">Ninguna por ahora.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-ink-700">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-ink-700 text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2 font-medium">Aplicación</th>
                <th className="px-3 py-2 font-medium">Conectada</th>
                <th className="px-3 py-2 font-medium">Último uso</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {grants.map((g) => (
                <tr key={g.id} className="border-b border-ink-800 last:border-0">
                  <td className="px-3 py-2">
                    <div className="text-slate-200">{g.client_name}</div>
                    <div className="text-xs text-slate-500">{g.scopes.join(", ")}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-400">{fmtDate(g.created_at)}</td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-400">{fmtDate(g.last_used_at)}</td>
                  <td className="px-3 py-2 text-right">
                    <button className="text-sm text-red-300 hover:text-red-200" onClick={() => revoke(g)}>
                      Desconectar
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
