import { useEffect } from "react";
import { HashRouter, Navigate, Route, Routes, useLocation } from "react-router";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout } from "./components/Layout";
import { useExternalLinks, useNativeRoutes } from "./lib/native";
import { countFeature, pageFeature } from "./lib/usage";
import { rememberPage } from "./lib/pageMemory";
import { Inbox } from "./screens/Inbox";
import { ReviewScreen } from "./screens/ReviewScreen";
import { SessionScreen, Sessions } from "./screens/Sessions";
import { Elements } from "./screens/Elements";
import { NEW_SESSION_PATH, NewSession } from "./components/NewSession";
import { WorkItems } from "./screens/WorkItems";
import { LiveProvider } from "./state/live";
import { SettingsProvider } from "./state/settings";
import { ToastProvider, useToast } from "./state/toasts";
import { TopBarProvider } from "./state/topbar";
import { WorkspaceProvider, useNewRepositoryToast, useWorkspace, useWorkspaceFollowsLinks } from "./state/workspace";

/** The History page is now a tab of the inbox: old links open it, with their filters. */
function ToHistoryTab() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set("tab", "history");
  return <Navigate to={{ pathname: "/", search: `?${params}` }} replace />;
}

function Shell() {
  useNativeRoutes();
  useExternalLinks();
  const { pathname, search } = useLocation();
  // every page reads its lists again for the workspace selected
  const workspace = useWorkspace().selected?.id ?? "all";
  // what is opened in another workspace switches to it
  const tell = useToast();
  useWorkspaceFollowsLinks(pathname, search, tell);
  // a repository seen for the first time, with the means to move it
  useNewRepositoryToast(tell);
  useEffect(() => {
    const page = pageFeature(pathname, search);
    if (page) countFeature(page);
    rememberPage(pathname, search);
  }, [pathname, search]);
  return (
    <Layout>
      <ErrorBoundary resetKey={pathname}>
        <Routes key={workspace}>
          <Route path="/" element={<Inbox />} />
          <Route path="/reviews/:id" element={<ReviewScreen />} />
          <Route path="/history" element={<ToHistoryTab />} />
          <Route path="/sessions" element={<Sessions />} />
          <Route path={NEW_SESSION_PATH} element={<NewSession />} />
          <Route path="/sessions/:agent/:id" element={<SessionScreen />} />
          <Route path="/projects" element={<Navigate to="/" replace state={{ settings: "projects" }} />} />
          <Route path="/items" element={<WorkItems />} />
          <Route path="/elements" element={<Elements />} />
          <Route path="/plugins" element={<Navigate to="/" replace state={{ settings: "plugins" }} />} />
        </Routes>
      </ErrorBoundary>
    </Layout>
  );
}

export function App() {
  return (
    <HashRouter>
      <LiveProvider>
        <TopBarProvider>
          <SettingsProvider>
            <WorkspaceProvider>
              <ToastProvider>
                <Shell />
              </ToastProvider>
            </WorkspaceProvider>
          </SettingsProvider>
        </TopBarProvider>
      </LiveProvider>
    </HashRouter>
  );
}
