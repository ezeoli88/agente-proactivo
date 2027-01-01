import { useEffect, useState } from "react";
import { isTauriEnv, tauriInvoke, tauriListen } from "./tauri";

export function useSphereVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!isTauriEnv()) return;
    let active = true;
    const events = tauriListen<boolean>("sphere-visibility", (e) => {
      if (active) setVisible(e.payload);
    });
    void tauriInvoke<boolean>("sphere_visible")
      .then((next) => {
        if (active) setVisible(next);
      })
      .catch(() => {
        if (active) setVisible(false);
      });
    return () => {
      active = false;
      void events.then((off) => off());
    };
  }, []);
  return visible;
}

export const setSphereVisible = (visible: boolean) =>
  tauriInvoke<void>("set_sphere_visible", { visible });
