import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, WifiOff } from "lucide-react";
import { ThemeProvider } from "./context/ThemeContext";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { LangProvider, useLang } from "./context/LangContext";
import { CourseProvider, useCourse } from "./context/CourseContext";
import { StudyProvider } from "./context/StudyContext";
import { TestProvider } from "./context/TestContext";
import { Auth } from "./pages/Auth";
import { Today } from "./pages/Today";
import { Subjects } from "./pages/Subjects";
import { Progress } from "./pages/Progress";
import { NotesIndex } from "./pages/NotesIndex";
import { NoteEditor } from "./pages/NoteEditor";
import { Test } from "./pages/Test";
import { TestRunner } from "./pages/TestRunner";
import { Evento } from "./pages/Evento";
import { LitHub } from "./pages/LitHub";
import { IQ } from "./pages/IQ";
import { CreateCoursePage } from "./pages/CreateCoursePage";
import { AdminPanel } from "./pages/AdminPanel";
import { PWAUpdater } from "./components/PWAUpdater";
import { PWAInstallProvider } from "./context/PWAInstallContext";
import { AdminProvider } from "./context/AdminContext";
import { ContentProtectionGuard } from "./components/ContentProtectionGuard";
import { hideAppShell } from "./lib/appShell";
import { BrandedLoadingScreen } from "./components/BrandedLoadingScreen";
import { Toaster, toast } from "sonner";
import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import { handleBackOverlay } from "./lib/backHandler";
import { hasPendingUserWrites, isOfflineActionPopupOpen, useSaveStatus } from "./lib/saveStatus";

// Branded full-screen loader shown whenever auth/course data is still being
// fetched (e.g. right after a page reload). Reuses the same animated
// entrance (logo slide + fade → title fade → spinner fade) as the
// post-login transition in Auth.tsx, so app-open and post-login feel identical.
function LoadingScreen() {
  return <BrandedLoadingScreen className="fixed inset-0 z-50" />;
}

type ConnectionState = "checking" | "online" | "offline";

async function hasInternetConnection(): Promise<boolean> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return false;

  // If running on localhost or loopback in desktop/dev browser (not Capacitor Android), treat as online
  if (
    !Capacitor.isNativePlatform() &&
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "0.0.0.0")
  ) {
    return true;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 6000);

  try {
    // navigator.onLine can remain true on Android WebView when returning from
    // Recents or when Wi-Fi/data has no internet access. A no-cors reachability
    // check verifies actual internet connectivity.
    await fetch("https://www.gstatic.com/generate_204", {
      method: "GET",
      mode: "no-cors",
      cache: "no-store",
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function OfflineScreen({
  checking = false,
  onRetry,
  overlay = false,
}: {
  checking?: boolean;
  onRetry?: () => void;
  overlay?: boolean;
}) {
  const [isReloading, setIsReloading] = useState(false);

  const reload = () => {
    if (isReloading || checking) return;
    setIsReloading(true);
    if (onRetry) {
      window.setTimeout(() => {
        setIsReloading(false);
        onRetry();
      }, 400);
      return;
    }
    window.setTimeout(() => window.location.reload(), 700);
  };

  return (
    <main
      className={
        overlay
          ? "fixed inset-0 z-[9999] min-h-[100dvh] flex items-center justify-center bg-gradient-to-br from-indigo-50 via-white to-purple-50 px-6 py-10"
          : "min-h-[100dvh] flex items-center justify-center bg-gradient-to-br from-indigo-50 via-white to-purple-50 px-6 py-10"
      }
    >
      <div className="w-full max-w-md rounded-3xl border border-indigo-200/90 bg-gradient-to-br from-indigo-100/95 via-purple-50 to-sky-100/90 p-8 text-center shadow-xl shadow-indigo-900/10 backdrop-blur-sm">
        <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-3xl bg-indigo-600/15 text-indigo-700">
          <WifiOff size={40} strokeWidth={1.8} aria-hidden="true" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          {checking ? "ইন্টারনেট সংযোগ পরীক্ষা করা হচ্ছে..." : "ইন্টারনেট সংযোগ নেই"}
        </h1>
        <p className="mt-3 text-base font-semibold text-slate-800">
          {checking ? "Checking your internet connection..." : "Please connect your internet and try again."}
        </p>
        <p className="mt-2 text-sm leading-relaxed text-slate-700">
          {checking
            ? "অনুগ্রহ করে অপেক্ষা করুন।"
            : "আপনার ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন। সংযোগ ফিরে এলে নিচের বাটনে চাপ দিন।"}
        </p>
        <button
          type="button"
          onClick={reload}
          disabled={isReloading || checking}
          className="mt-7 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-indigo-600 px-5 py-3.5 font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70"
        >
          <RefreshCw size={18} className={isReloading || checking ? "animate-spin" : ""} aria-hidden="true" />
          {checking
            ? "সংযোগ পরীক্ষা হচ্ছে... / Checking..."
            : isReloading
              ? "লোড হচ্ছে... / Loading..."
              : "Reload / পুনরায় লোড করুন"}
        </button>
      </div>
    </main>
  );
}

function OfflineGuard({ children }: { children: React.ReactNode }) {
  const { offlineActionBlocked } = useSaveStatus();
  const [connection, setConnection] = useState<ConnectionState>(() =>
    typeof navigator === "undefined"
      ? "checking"
      : navigator.onLine
        ? "checking"
        : "offline",
  );
  const prevPopupOpenRef = useRef(offlineActionBlocked);
  const hasMountedAppRef = useRef(false);
  if (connection === "online") {
    hasMountedAppRef.current = true;
  }

  const verifyInFlightRef = useRef(false);

  const verifyConnection = useCallback(async (showChecking = false) => {
    if (!navigator.onLine) {
      if (!hasPendingUserWrites() && !isOfflineActionPopupOpen()) {
        setConnection("offline");
      }
      return;
    }
    if (verifyInFlightRef.current) return;
    verifyInFlightRef.current = true;
    try {
      if (showChecking) setConnection("checking");
      let reachable = await hasInternetConnection();
      // On slow mobile connections, a single 6s probe can occasionally time out.
      // Confirm with a second probe before showing OfflineScreen while navigator.onLine is true.
      if (!reachable && navigator.onLine) {
        await new Promise(resolve => window.setTimeout(resolve, 1500));
        if (navigator.onLine) {
          reachable = await hasInternetConnection();
        }
      }
      if (!reachable && (hasPendingUserWrites() || isOfflineActionPopupOpen())) {
        return;
      }
      setConnection(reachable ? "online" : "offline");
    } finally {
      verifyInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      void verifyConnection(false);
    };
    const handleOffline = () => {
      // If a sync/save is in progress or the offline popup is already shown,
      // keep the app visible so the user sees the small OfflineActionPopup first.
      if (hasPendingUserWrites() || isOfflineActionPopupOpen()) {
        return;
      }
      setConnection("offline");
    };
    const handleVisibilityOrFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void verifyConnection(false);
      }
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    void verifyConnection(true);

    // Periodic check catches cases where Android WebView/browser drops internet
    // without firing a window 'offline' event (e.g. Recents resume or Wi-Fi without net).
    const intervalId = window.setInterval(() => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "visible" &&
        !hasPendingUserWrites() &&
        !isOfflineActionPopupOpen()
      ) {
        void verifyConnection(false);
      }
    }, 15000);

    let appStateHandle: { remove: () => Promise<void> } | undefined;
    let active = true;
    if (Capacitor.isNativePlatform()) {
      CapacitorApp.addListener("appStateChange", ({ isActive }) => {
        if (isActive) {
          void verifyConnection(false);
        }
      }).then((listener) => {
        if (active) appStateHandle = listener;
        else listener.remove();
      });
    }

    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      appStateHandle?.remove();
    };
  }, [verifyConnection]);

  // After the user clicks OK on the OfflineActionPopup:
  // - If still offline -> transition to the full-screen OfflineScreen.
  // - If back online -> remain in the app normally.
  useEffect(() => {
    const wasOpen = prevPopupOpenRef.current;
    prevPopupOpenRef.current = offlineActionBlocked;
    if (wasOpen && !offlineActionBlocked) {
      void verifyConnection(false);
    }
  }, [offlineActionBlocked, verifyConnection]);

  useEffect(() => {
    if (connection !== "checking") {
      hideAppShell();
    }
  }, [connection]);

  if (!hasMountedAppRef.current) {
    if (connection !== "online") {
      return <OfflineScreen checking={connection === "checking"} />;
    }
    return <>{children}</>;
  }

  // Once the app has opened, keep children mounted in memory (e.g. active TestRunner question)
  // and render OfflineScreen as a full-screen overlay when connection drops.
  return (
    <>
      {children}
      {connection !== "online" && (
        <OfflineScreen
          overlay
          checking={connection === "checking"}
          onRetry={() => void verifyConnection(true)}
        />
      )}
    </>
  );
}

function ProtectedRoute({ component: Component }: { component: React.ComponentType }) {
  const { user, loading } = useAuth();
  const { needsCourseCreation, coursesLoaded, courseLoadOfflineError } = useCourse();
  const [location, setLocation] = useLocation();

  useEffect(() => {
    if (!loading && !user && location !== '/auth') {
      setLocation('/auth');
    }
  }, [user, loading, location, setLocation]);

  useEffect(() => {
    if (!loading && coursesLoaded) {
      hideAppShell();
    }
  }, [loading, coursesLoaded]);

  if (loading || !coursesLoaded) {
    return <LoadingScreen />;
  }

  if (!user) return null;

  if (courseLoadOfflineError) {
    return <OfflineScreen checking={false} />;
  }

  if (needsCourseCreation) {
    return <CreateCoursePage />;
  }

  return <Component />;
}

// ── Route persistence: remember last visited page across PWA reloads ──────────
const LAST_ROUTE_KEY = '@study_last_route';
const RESTORABLE_ROUTES = ['/today', '/subjects', '/notes', '/test', '/evento', '/lithub', '/iq', '/progress', '/profile'];

function RouteTracker() {
  const { user } = useAuth();
  const [location] = useLocation();
  useEffect(() => {
    // Reset scroll on every route change so sticky section headers (Today,
    // Subjects, Progress, Notes) always start recalculated from the top
    // instead of inheriting a stale offset that makes content appear to
    // slide under the header.
    window.scrollTo(0, 0);
  }, [location]);
  useEffect(() => {
    if (user && RESTORABLE_ROUTES.includes(location)) {
      try {
        sessionStorage.setItem(LAST_ROUTE_KEY, location);
      } catch { /* ignore */ }
    }
  }, [location, user]);
  return null;
}

function Redirect({ to }: { to: string }) {
  const [, setLocation] = useLocation();
  useEffect(() => {
    setLocation(to);
  }, [to, setLocation]);
  return null;
}

function AndroidBackButtonHandler() {
  const [location, setLocation] = useLocation();
  const { lang } = useLang();
  const locationRef = useRef(location);
  const prevLocationRef = useRef(location);
  const navDepthRef = useRef(0);
  const goingBackRef = useRef(false);
  const lastBackPressRef = useRef(0);
  const langRef = useRef(lang);
  langRef.current = lang;

  useEffect(() => {
    locationRef.current = location;
    if (goingBackRef.current) {
      goingBackRef.current = false;
      navDepthRef.current = Math.max(0, navDepthRef.current - 1);
    } else if (location !== prevLocationRef.current) {
      const prev = prevLocationRef.current;
      // Do not count initial entry redirects as user back-stack depth.
      if (prev !== '/' && prev !== '/tabs' && prev !== '/auth') {
        navDepthRef.current += 1;
      }
    }
    prevLocationRef.current = location;
  }, [location]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let handle: { remove: () => Promise<void> } | undefined;
    let active = true;

    CapacitorApp.addListener('backButton', () => {
      // 1. Close topmost open modal / search / note editor overlay
      if (handleBackOverlay()) return;

      const current = locationRef.current;

      // 2. Navigate back through in-app history if any
      if (navDepthRef.current > 0) {
        goingBackRef.current = true;
        window.history.back();
        return;
      }

      // 3. If launched directly on another tab/page, go to Today home tab first
      if (current !== '/today' && current !== '/auth' && current !== '/' && current !== '/tabs') {
        goingBackRef.current = true;
        setLocation('/today');
        return;
      }

      // 4. Double-press within 2s on root screen to exit
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        CapacitorApp.exitApp();
      } else {
        lastBackPressRef.current = now;
        toast(
          langRef.current === 'bn'
            ? 'অ্যাপ থেকে বের হতে আবার ব্যাক চাপুন'
            : 'Press back again to exit',
          { duration: 1800 }
        );
      }
    }).then((listener) => {
      if (active) {
        handle = listener;
      } else {
        listener.remove();
      }
    });

    return () => {
      active = false;
      handle?.remove();
    };
  }, [setLocation]);

  return null;
}

function Router() {
  const { user, loading } = useAuth();
  const [restored, setRestored] = useState(false);

  // On first authenticated load, go back to the current session's route on reload,
  // or /today when launched fresh (e.g. after swiping the app away from Recents).
  const savedRoute = !loading && user && !restored
    ? (() => {
        setRestored(true);
        try {
          const r = sessionStorage.getItem(LAST_ROUTE_KEY);
          return r && RESTORABLE_ROUTES.includes(r) ? r : '/today';
        } catch {
          return '/today';
        }
      })()
    : null;

  useEffect(() => {
    if (!loading && !user) {
      hideAppShell();
    }
  }, [loading, user]);

  if (loading) {
    return <LoadingScreen />;
  }

  return (
    <>
      <Toaster richColors position="top-center" />
      <RouteTracker />
      <AndroidBackButtonHandler />
      <Switch>
        <Route path="/auth">
          {user ? <Redirect to={savedRoute ?? '/today'} /> : <Auth />}
        </Route>

        <Route path="/today"><ProtectedRoute component={Today} /></Route>
        <Route path="/subjects"><ProtectedRoute component={Subjects} /></Route>
        <Route path="/profile">{() => <ProtectedRoute component={() => <Progress mode="profile" />} />}</Route>
        <Route path="/progress">{() => <ProtectedRoute component={() => <Progress mode="progress" />} />}</Route>
        <Route path="/admin"><ProtectedRoute component={AdminPanel} /></Route>
        <Route path="/notes/:id"><ProtectedRoute component={NoteEditor} /></Route>
        <Route path="/notes"><ProtectedRoute component={NotesIndex} /></Route>
        <Route path="/test/run"><ProtectedRoute component={TestRunner} /></Route>
        <Route path="/test"><ProtectedRoute component={Test} /></Route>
        <Route path="/evento"><ProtectedRoute component={Evento} /></Route>
        <Route path="/lithub"><ProtectedRoute component={LitHub} /></Route>
        <Route path="/iq"><ProtectedRoute component={IQ} /></Route>
        <Route path="/">
          <Redirect to={user ? (savedRoute ?? '/today') : '/auth'} />
        </Route>
        <Route path="/tabs">
          <Redirect to={user ? (savedRoute ?? '/today') : '/auth'} />
        </Route>

        <Route>
          <Redirect to="/" />
        </Route>
      </Switch>
    </>
  );
}

function App() {
  return (
    <OfflineGuard>
      <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
        <ThemeProvider>
          <LangProvider>
            <AuthProvider>
              <PWAInstallProvider>
                <CourseProvider>
                  <StudyProvider>
                    <TestProvider>
                      <AdminProvider>
                        <ContentProtectionGuard />
                        <Router />
                        <PWAUpdater />
                      </AdminProvider>
                    </TestProvider>
                  </StudyProvider>
                </CourseProvider>
              </PWAInstallProvider>
            </AuthProvider>
          </LangProvider>
        </ThemeProvider>
      </WouterRouter>
    </OfflineGuard>
  );
}

export default App;
