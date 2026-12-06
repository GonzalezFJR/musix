import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import NewProjectModal from "../components/NewProjectModal";
import Icon from "../components/ui/Icon";
import Tooltip from "../components/ui/Tooltip";
import { api, ApiError, type Folder, type ProjectSummary, type TrashedProject } from "../lib/api";

const DRAG_KEY = "application/x-musix-project";
// Ficheros que se pueden soltar (o elegir) para crear un proyecto. Los convierte el servidor.
const IMPORT_ACCEPT =
  ".gp,.gp3,.gp4,.gp5,.gpx,.musicxml,.mxl,.xml,.mscz,.mscx,.cap,.capx,.mid,.midi,.atex,.alphatex,.tex,.mu6,.json";
const isFileDrag = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");

export default function DashboardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [folders, setFolders] = useState<Folder[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentFolder, setCurrentFolder] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | "root" | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  // Importación de ficheros (soltados en la página o elegidos con el botón).
  const [fileDrag, setFileDrag] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const importInputRef = useRef<HTMLInputElement>(null);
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

  // ── Importar ficheros ─────────────────────────────────────────
  // Uno a uno (el servidor limita las conversiones por minuto). Con un solo fichero
  // se abre el proyecto; con varios se quedan en la carpeta y se avisa de los fallos.
  async function importFiles(files: File[], folderId: string | null) {
    if (!files.length || importing) return;
    setImportErrors([]);
    const errors: string[] = [];
    let last: string | null = null;
    for (const [i, file] of files.entries()) {
      setImporting(files.length > 1 ? `Importando ${i + 1} de ${files.length}: ${file.name}…` : `Importando ${file.name}…`);
      try {
        last = (await api.importProject(file, folderId)).id;
      } catch (e) {
        errors.push(`${file.name}: ${e instanceof ApiError ? e.message : "no se pudo importar"}`);
      }
    }
    setImporting(null);
    if (files.length === 1 && last) {
      navigate(`/projects/${last}`);
      return;
    }
    setImportErrors(errors);
    setTrash(null);
    setCurrentFolder(folderId);
    await refresh();
  }

  // ── Drag & drop ───────────────────────────────────────────────
  function onDragStart(e: React.DragEvent, projectId: string) {
    e.dataTransfer.setData(DRAG_KEY, String(projectId));
    e.dataTransfer.effectAllowed = "move";
  }
  // Soltar sobre una carpeta: mover un proyecto o importar ficheros dentro de ella.
  function onDropTo(e: React.DragEvent, folderId: string | null) {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    setFileDrag(false);
    if (isFileDrag(e)) {
      void importFiles(Array.from(e.dataTransfer.files), folderId);
      return;
    }
    const raw = e.dataTransfer.getData(DRAG_KEY);
    if (raw) moveProject(raw, folderId);
  }
  function allowDrop(e: React.DragEvent) {
    if (e.dataTransfer.types.includes(DRAG_KEY) || isFileDrag(e)) e.preventDefault();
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
                <span className="flex min-w-0 items-center gap-2">
                  <Icon name="folder" size={15} className="shrink-0 text-slate-400" />
                  <span className="truncate">{f.name}</span>
                </span>
                <span className="ml-auto hidden gap-1 group-hover:flex">
                  <button
                    className="text-xs text-slate-500 hover:text-accent"
                    onClick={(e) => {
                      e.stopPropagation();
                      renameFolder(f);
                    }}
                    title="Renombrar"
                  >
                    <Icon name="edit" size={13} />
                  </button>
                  <button
                    className="text-xs text-slate-500 hover:text-red-400"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeFolder(f);
                    }}
                    title="Eliminar"
                  >
                    <Icon name="close" size={13} />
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
    <div
      className="relative flex h-full flex-col"
      // Ficheros soltados en cualquier punto de la página: a la carpeta abierta.
      onDragOver={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setFileDrag(true);
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget as Node)) setFileDrag(false);
      }}
      onDrop={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setFileDrag(false);
        void importFiles(Array.from(e.dataTransfer.files), trash ? null : currentFolder);
      }}
    >
      {fileDrag && (
        <div className="pointer-events-none absolute inset-2 z-40 flex items-end justify-center rounded-2xl border-2 border-dashed border-accent bg-accent/5 pb-10">
          <span className="flex items-center gap-2 rounded-full bg-ink-800 px-5 py-2.5 text-sm font-medium text-white shadow-lg">
            <Icon name="fileImport" size={18} className="text-accent" />
            Suelta para importar (Guitar Pro, MusicXML, MuseScore, MIDI, .mu6…)
          </span>
        </div>
      )}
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
          <button
            className="flex items-center gap-2 rounded-full bg-ink-700 px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-ink-600 disabled:opacity-50"
            onClick={() => importInputRef.current?.click()}
            disabled={!!importing}
          >
            <Icon name="fileImport" size={16} /> Importar
          </button>
          <input
            ref={importInputRef}
            type="file"
            multiple
            accept={IMPORT_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void importFiles(files, trash ? null : currentFolder);
            }}
          />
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
            <span className="flex items-center gap-2">
              <Icon name="library" size={15} className="shrink-0" /> Todos los proyectos
            </span>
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

          {(importing || importErrors.length > 0) && (
            <div
              className={`mb-4 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${
                importing ? "border-accent/40 bg-accent/10 text-slate-200" : "border-red-500/40 bg-red-500/10 text-slate-200"
              }`}
            >
              <Icon name={importing ? "fileImport" : "close"} size={16} className={importing ? "mt-0.5 text-accent" : "mt-0.5 text-red-400"} />
              <div className="min-w-0 flex-1">
                {importing ?? (
                  <>
                    <p className="font-medium">{importErrors.length === 1 ? "No se pudo importar el fichero:" : `No se pudieron importar ${importErrors.length} ficheros:`}</p>
                    <ul className="mt-1 space-y-0.5 text-slate-400">
                      {importErrors.map((m) => (
                        <li key={m} className="break-words">{m}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
              {!importing && (
                <button className="text-xs text-slate-400 hover:text-accent" onClick={() => setImportErrors([])}>
                  Cerrar
                </button>
              )}
            </div>
          )}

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
                      <Icon name="folder" size={20} className="shrink-0 text-accent" />
                      <span className="truncate font-medium text-white">{f.name}</span>
                    </li>
                  ))}
                </ul>
              )}

              {visibleProjects.length === 0 && subFolders.length === 0 ? (
                <p className="text-slate-400">
                  Esta carpeta está vacía. Crea un proyecto, arrastra uno aquí o suelta un fichero
                  (Guitar Pro, MusicXML, MuseScore, MIDI…) para importarlo.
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
                          {p.original_filename ? (
                            <span className="flex items-center gap-1.5">
                              <Icon name="file" size={13} className="shrink-0" />
                              <span className="truncate">{p.original_filename}</span>
                            </span>
                          ) : p.has_score ? (
                            <span className="flex items-center gap-1.5">
                              <Icon name="music" size={13} className="shrink-0" /> Partitura
                            </span>
                          ) : (
                            "Vacío"
                          )}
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
