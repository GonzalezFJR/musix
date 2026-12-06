import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";

import { useAuth } from "./auth/AuthContext";
import { usePublicConfig } from "./config/PublicConfigContext";
import LandingPage from "./pages/LandingPage";
import LoginPage from "./pages/LoginPage";

// El resto de páginas se cargan bajo demanda: la landing y el login no arrastran
// el editor (AlphaTab) ni el panel de admin en la primera descarga.
const AdminPanelPage = lazy(() => import("./pages/AdminPanelPage"));
const AudioLabPage = lazy(() => import("./pages/AudioLabPage"));
const AuthCallbackPage = lazy(() => import("./pages/AuthCallbackPage"));
const ContactPage = lazy(() => import("./pages/ContactPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const DocsPage = lazy(() => import("./pages/DocsPage"));
const EditorPage = lazy(() => import("./pages/EditorPage"));
const ForgotPasswordPage = lazy(() => import("./pages/ForgotPasswordPage"));
const GuestEditorPage = lazy(() => import("./pages/GuestEditorPage"));
const InvitePage = lazy(() => import("./pages/InvitePage"));
const OAuthAuthorizePage = lazy(() => import("./pages/OAuthAuthorizePage"));
const RegisterPage = lazy(() => import("./pages/RegisterPage"));
const ResetPasswordPage = lazy(() => import("./pages/ResetPasswordPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const UploadPage = lazy(() => import("./pages/UploadPage"));
// Banco de pruebas de los instrumentos animados (solo en desarrollo).
const DevInstrumentsPage = import.meta.env.DEV ? lazy(() => import("./instruments/DevInstrumentsPage")) : null;

function Loading() {
  return <div className="flex h-full items-center justify-center text-slate-400">Cargando…</div>;
}

function Protected({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  return user ? children : <Navigate to="/landing" replace />;
}

// En modo local sin login (auth_disabled), las pantallas de autenticación no
// tienen sentido: se entra directo como admin, así que redirigimos al dashboard.
function AuthRoute({ children }: { children: JSX.Element }) {
  const { auth_disabled } = usePublicConfig();
  return auth_disabled ? <Navigate to="/" replace /> : children;
}

// Solo accesible por administradores loggueados.
function AdminProtected({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/landing" replace />;
  return user.role === "admin" ? children : <Navigate to="/" replace />;
}

// Funciones experimentales de backend (Audio Lab…): de momento solo admins. El
// backend lo exige de verdad (403); aquí solo evitamos enseñar una pantalla inútil.
function ExperimentalProtected({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/landing" replace />;
  return user.experimental ? children : <Navigate to="/" replace />;
}

export default function App() {
  return (
    <Suspense fallback={<Loading />}>
    <Routes>
      {/* Públicas */}
      <Route path="/landing" element={<AuthRoute><LandingPage /></AuthRoute>} />
      <Route path="/login" element={<AuthRoute><LoginPage /></AuthRoute>} />
      <Route path="/register" element={<AuthRoute><RegisterPage /></AuthRoute>} />
      <Route path="/forgot-password" element={<AuthRoute><ForgotPasswordPage /></AuthRoute>} />
      <Route path="/reset-password" element={<AuthRoute><ResetPasswordPage /></AuthRoute>} />
      <Route path="/invite" element={<AuthRoute><InvitePage /></AuthRoute>} />
      {/* Editor sin cuenta: todo ocurre en el navegador, nada llega al servidor. */}
      <Route path="/editor" element={<GuestEditorPage />} />
      <Route path="/try" element={<Navigate to="/editor" replace />} />
      <Route path="/contact" element={<ContactPage />} />
      <Route path="/auth/callback" element={<AuthCallbackPage />} />
      {/* Consentimiento OAuth de clientes MCP (pide login si hace falta). */}
      <Route path="/oauth/authorize" element={<OAuthAuthorizePage />} />
      {/* Subida de ficheros para un asistente MCP: el enlace firmado es la credencial. */}
      <Route path="/upload/:token" element={<UploadPage />} />
      {DevInstrumentsPage && <Route path="/dev/instruments" element={<DevInstrumentsPage />} />}

      {/* Protegidas */}
      <Route
        path="/"
        element={
          <Protected>
            <DashboardPage />
          </Protected>
        }
      />
      <Route
        path="/projects/:id"
        element={
          <Protected>
            <EditorPage />
          </Protected>
        }
      />
      <Route
        path="/settings"
        element={
          <Protected>
            <SettingsPage />
          </Protected>
        }
      />
      <Route
        path="/audiolab"
        element={
          <ExperimentalProtected>
            <AudioLabPage />
          </ExperimentalProtected>
        }
      />
      <Route
        path="/docs"
        element={
          <AdminProtected>
            <DocsPage />
          </AdminProtected>
        }
      />
      <Route
        path="/adminpanel"
        element={
          <AdminProtected>
            <AdminPanelPage />
          </AdminProtected>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  );
}
