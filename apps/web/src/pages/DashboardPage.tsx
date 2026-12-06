import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import NewProjectModal from "../components/NewProjectModal";
import Icon from "../components/ui/Icon";
import Tooltip from "../components/ui/Tooltip";
import { api, ApiError, type Folder, type ProjectSummary, type TrashedProject } from "../lib/api";

const DRAG_KEY = "application/x-musix-project";

export default function DashboardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [folders, setFolders] = useState<Folder[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentFolder, setCurrentFolder] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | "root" | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  // Papelera: proyectos borrados que aún se pueden recuperar.
  const [trash, setTrash] = useState<TrashedProject[] | null>(null);

  async function openTrash() {
    setTrash(await api.listTrash());
  }

  async function restoreFromTrash(id: string) {
    await api.restoreProject(id);
    await Promise.all([openTrash(), refresh()]);
  }

  async function purgeFromTrash(p: TrashedProject) {
    if (!confirm(`¿Borrar "${p.title}" para siempre? Esto no se puede deshacer.`)) return;
    await api.purgeProject(p.id);
    await openTrash();
  }

  async function refresh() {
    try {
      const [f, p] = await Promise.all([api.listFolders(), api.listProjects()]);
      setFolders(f);
      setProjects(p);
    } catch (e) {
      // Sesión caducada o revocada: al login, en vez de quedarse en «Cargando…».
      if (e instanceof ApiError && e.status === 401) {
        logout();
        navigate("/login", { replace: true });
        return;
      }
      throw e;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  // Mapa de hijos por carpeta padre para renderizar el árbol.
  const childFolders = useMemo(() => {
    const map = new Map<string | null, Folder[]>();
    for (const f of folders) {
      const key = f.parent_id;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(f);
    }
    return map;
  }, [folders]);

  const visibleProjects = projects.filter((p) => p.folder_id === currentFolder);
  const subFolders = childFolders.get(currentFolder) ?? [];

  // Ruta de migas hasta la carpeta actual.
  const breadcrumb = useMemo(() => {
    const path: Folder[] = [];
    let id = currentFolder;
    const byId = new Map(folders.map((f) => [f.id, f]));
    while (id != null) {
      const f = byId.get(id);
      if (!f) break;
      path.unshift(f);
      id = f.parent_id;
    }
    return path;
  }, [currentFolder, folders]);

  async function createFolder() {
    const name = window.prompt("Nombre de la carpeta:");
    if (!name?.trim()) return;
    await api.createFolder(name.trim(), currentFolder);
    refresh();
  }

  async function renameFolder(folder: Folder) {
    const name = window.prompt("Renombrar carpeta:", folder.name);
    if (!name?.trim() || name === folder.name) return;
    await api.updateFolder(folder.id, { name: name.trim() });
    refresh();
  }

  async function removeFolder(folder: Folder) {
    if (!confirm(`¿Eliminar la carpeta "${folder.name}"? Sus proyectos pasarán a la raíz.`)) return;
    await api.deleteFolder(folder.id);
    if (currentFolder === folder.id) setCurrentFolder(folder.parent_id);
    refresh();
  }

  async function removeProject(id: string) {
    if (!confirm("¿Mover este proyecto a la papelera? Podrás recuperarlo durante 30 días.")) return;
    await api.deleteProject(id);
    refresh();
  }

  async function moveProject(projectId: string, folderId: string | null) {
    await api.moveProject(projectId, folderId);
    refresh();
  }

  // ── Drag & drop ───────────────────────────────────────────────
  function onDragStart(e: React.DragEvent, projectId: string) {
    e.dataTransfer.setData(DRAG_KEY, String(projectId));
    e.dataTransfer.effectAllowed = "move";
  }
  function onDropTo(e: React.DragEvent, folderId: string | null) {
    e.preventDefault();
    setDropTarget(null);
    const raw = e.dataTransfer.getData(DRAG_KEY);
    if (raw) moveProject(raw, folderId);
  }
  function allowDrop(e: React.DragEvent) {
    if (e.dataTransfer.types.includes(DRAG_KEY)) e.preventDefault();
  }

  // Render recursivo del árbol de carpetas en la barra lateral.
  function FolderTree({ parentId, depth }: { parentId: string | null; depth: number }) {
    const items = childFolders.get(parentId) ?? [];
    return (
      <ul className={depth > 0 ? "ml-3 border-l border-ink-600 pl-2" : ""}>
        {items.map((f) => {
          const active = currentFolder === f.id;
          const isDrop = dropTarget === f.id;
          return (
            <li key={f.id}>
              <div
                className={`group flex items-center gap-1 rounded-md px-2 py-1 text-sm transition-colors ${
                  active ? "bg-ink-600 text-white" : "text-slate-300 hover:bg-ink-700"
                } ${isDrop ? "ring-2 ring-accent" : ""}`}
                onClick={() => {
                  setTrash(null);
                  setCurrentFolder(f.id);
                }}
                onDragOver={(e) => {
                  allowDrop(e);
                  setDropTarget(f.id);
                }}
                onDragLeave={() => setDropTarget((t) => (t === f.id ? null : t))}
                onDrop={(e) => onDropTo(e, f.id)}
              >
                <span className="truncate">📁 {f.name}</span>
                <span className="ml-auto hidden gap-1 group-hover:flex">
                  <button
                    className="text-xs text-slate-500 hover:text-accent"
                    onClick={(e) => {
                      e.stopPropagation();
                      renameFolder(f);
                    }}
                    title="Renombrar"
                  >
                    ✎
                  </button>
                  <button
                    className="text-xs text-slate-500 hover:text-red-400"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeFolder(f);
                    }}
                    title="Eliminar"
                  >
                    ✕
                  </button>
                </span>
              </div>
              <FolderTree parentId={f.id} depth={depth + 1} />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Barra superior: marca + acciones + cuenta. */}
      <header className="flex flex-wrap items-center gap-3 border-b border-ink-700 bg-ink-800 px-6 py-3">
        <Link to="/landing" className="text-lg font-bold text-white transition-opacity hover:opacity-80">
          Mu<span className="text-accent">six</span>
        </Link>

        <div className="ml-2 flex items-center gap-2">
          <button
            className="flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-ink-900 shadow-sm transition-colors hover:bg-accent-soft"
            onClick={() => setNewProjectOpen(true)}
          >
            <Icon name="plus" size={16} /> Nuevo proyecto
          </button>
          <button
            className="flex items-center gap-2 rounded-full bg-ink-700 px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-ink-600"
            onClick={createFolder}
          >
            <Icon name="folderPlus" size={16} /> Nueva carpeta
          </button>
        </div>

        <div className="ml-auto flex items-center gap-1">
          {user?.role === "admin" && (
            <Tooltip label="Panel de administración" side="bottom">
              <Link
                to="/adminpanel"
                aria-label="Panel de administración"
                className="flex h-9 w-9 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-ink-700 hover:text-accent"
              >
                <Icon name="shield" size={18} />
              </Link>
            </Tooltip>
          )}
          {user?.experimental && (
            <Tooltip label="Audio Lab (experimental)" side="bottom">
              <Link
                to="/audiolab"
                aria-label="Audio Lab"
                className="flex h-9 w-9 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-ink-700 hover:text-accent"
              >
                <Icon name="music" size={18} />
              </Link>
            </Tooltip>
          )}
          <Tooltip label="Ajustes" side="bottom">
            <Link
              to="/settings"
              aria-label="Ajustes"
              className="flex h-9 w-9 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-ink-700 hover:text-accent"
            >
              <Icon name="settings" size={18} />
            </Link>
          </Tooltip>
          <span className="ml-3 hidden font-medium text-slate-200 sm:inline">{user?.display_name}</span>
          <Tooltip label="Salir" side="bottom">
            <button
              onClick={logout}
              aria-label="Salir"
              className="ml-1 flex h-9 w-9 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-ink-700 hover:text-red-400"
            >
              <Icon name="logout" size={18} />
            </button>
          </Tooltip>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Barra lateral: árbol de carpetas. */}
        <aside className="w-60 shrink-0 overflow-auto border-r border-ink-700 bg-ink-800/50 p-3">
          <div className="mb-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Carpetas
            </span>
          </div>
          <div
            className={`mb-1 cursor-pointer rounded-md px-2 py-1 text-sm transition-colors ${
              currentFolder === null ? "bg-ink-600 text-white" : "text-slate-300 hover:bg-ink-700"
            } ${dropTarget === "root" ? "ring-2 ring-accent" : ""}`}
            onClick={() => {
              setTrash(null);
              setCurrentFolder(null);
            }}
            onDragOver={(e) => {
              allowDrop(e);
              setDropTarget("root");
            }}
            onDragLeave={() => setDropTarget((t) => (t === "root" ? null : t))}
            onDrop={(e) => onDropTo(e, null)}
          >
            🏠 Todos los proyectos
          </div>
          <FolderTree parentId={null} depth={0} />
          <div
            className={`mt-3 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors ${
              trash ? "bg-ink-600 text-white" : "text-slate-400 hover:bg-ink-700"
            }`}
            onClick={() => void openTrash()}
          >
            <Icon name="trash" size={15} /> Papelera
          </div>
        </aside>

        {/* Panel central: proyectos de la carpeta actual. */}
        <main className="min-w-0 flex-1 overflow-auto px-6 py-5">
          {/* Migas de pan. */}
          <nav className="mb-4 flex items-center gap-1 text-sm text-slate-400">
            <button className="hover:text-accent" onClick={() => setCurrentFolder(null)}>
              Inicio
            </button>
            {breadcrumb.map((f) => (
              <span key={f.id} className="flex items-center gap-1">
                <span className="text-slate-600">/</span>
                <button className="hover:text-accent" onClick={() => setCurrentFolder(f.id)}>
                  {f.name}
                </button>
              </span>
            ))}
          </nav>

          {trash ? (
            <section>
              <h2 className="mb-1 text-lg font-semibold text-white">Papelera</h2>
              <p className="mb-4 text-sm text-slate-400">
                Los proyectos borrados se guardan aquí 30 días, con su historial; después se eliminan del todo.
              </p>
              {trash.length === 0 ? (
                <p className="text-slate-400">La papelera está vacía.</p>
              ) : (
                <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {trash.map((p) => (
                    <li key={p.id} className="card p-5">
                      <h3 className="truncate font-semibold text-white">{p.title}</h3>
                      <p className="truncate text-sm text-slate-400">{p.artist || "—"}</p>
                      <p className="mt-3 text-xs text-slate-500">
                        Se borrará el {new Date(p.purge_at).toLocaleDateString("es-ES")}
                      </p>
                      <div className="mt-3 flex gap-3 text-xs">
                        <button className="text-accent hover:underline" onClick={() => void restoreFromTrash(p.id)}>
                          Recuperar
                        </button>
                        <button className="text-slate-500 hover:text-red-400" onClick={() => void purgeFromTrash(p)}>
                          Borrar para siempre
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : loading ? (
            <p className="text-slate-400">Cargando…</p>
          ) : (
            <>
              {/* Subcarpetas de la carpeta actual (navegables y drop targets). */}
              {subFolders.length > 0 && (
                <ul className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {subFolders.map((f) => (
                    <li
                      key={f.id}
                      className={`card flex cursor-pointer items-center gap-2 p-4 transition-colors hover:border-accent/60 ${
                        dropTarget === f.id ? "ring-2 ring-accent" : ""
                      }`}
                      onClick={() => setCurrentFolder(f.id)}
                      onDragOver={(e) => {
                        allowDrop(e);
                        setDropTarget(f.id);
                      }}
                      onDragLeave={() => setDropTarget((t) => (t === f.id ? null : t))}
                      onDrop={(e) => onDropTo(e, f.id)}
                    >
                      <span className="text-xl">📁</span>
                      <span className="truncate font-medium text-white">{f.name}</span>
                    </li>
                  ))}
                </ul>
              )}

              {visibleProjects.length === 0 && subFolders.length === 0 ? (
                <p className="text-slate-400">
                  Esta carpeta está vacía. Crea un proyecto o arrastra uno aquí.
                </p>
              ) : (
                <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {visibleProjects.map((p) => (
                    <li
                      key={p.id}
                      draggable
                      onDragStart={(e) => onDragStart(e, p.id)}
                      className="card group cursor-grab p-5 transition-colors hover:border-accent/60 active:cursor-grabbing"
                    >
                      <Link to={`/projects/${p.id}`} className="block">
                        <h3 className="truncate font-semibold text-white">{p.title}</h3>
                        <p className="truncate text-sm text-slate-400">{p.artist || "—"}</p>
                        <p className="mt-3 text-xs text-slate-500">
                          {p.original_filename ? `📄 ${p.original_filename}` : p.has_score ? "♪ Partitura" : "Vacío"}
                        </p>
                      </Link>
                      <button
                        className="mt-3 text-xs text-slate-500 opacity-0 transition-opacity hover:text-red-400 group-hover:opacity-100"
                        onClick={() => removeProject(p.id)}
                      >
                        Eliminar
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </main>
      </div>

      <NewProjectModal
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        folderId={currentFolder}
        onCreated={(id) => navigate(`/projects/${id}`)}
      />
    </div>
  );
}
