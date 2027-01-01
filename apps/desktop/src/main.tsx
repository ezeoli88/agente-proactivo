import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { isTauriEnv, tauriCurrentWindowLabel } from "./lib/tauri";
import "./styles.css";

const App = lazy(() => import("./App").then((m) => ({ default: m.App })));
const FloatingSphere = lazy(() => import("./components/FloatingSphere"));

async function boot() {
  const label = isTauriEnv() ? await tauriCurrentWindowLabel() : null;
  const floating = label === "sphere";
  if (floating) document.documentElement.classList.add("floating");

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Suspense fallback={null}>
        {floating ? <FloatingSphere /> : <App />}
      </Suspense>
    </StrictMode>,
  );
}

void boot();
