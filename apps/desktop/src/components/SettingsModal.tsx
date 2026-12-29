import { useState } from "react";
import type {
  BotConfig,
  RemoteAccessInfo,
  SphereFinish,
} from "@agente-proactivo/shared";
import { getDaemonConnection, setDaemonConnection } from "../lib/api";

interface SettingsModalProps {
  config: BotConfig;
  remote: RemoteAccessInfo;
  onClose: () => void;
  onUpdateConfig: (patch: Partial<BotConfig>) => void;
  onRotateToken: () => void;
  onReconnect: () => void;
}

const FINISH_OPTIONS: Array<{ id: SphereFinish; label: string }> = [
  { id: "obsidiana", label: "Obsidiana" },
  { id: "porcelana", label: "Porcelana" },
  { id: "grafito", label: "Grafito" },
  { id: "aurora", label: "Aurora" },
];

export function SettingsModal({
  config,
  remote,
  onClose,
  onUpdateConfig,
  onRotateToken,
  onReconnect,
}: SettingsModalProps) {
  const currentConn = getDaemonConnection();
  const [daemonUrl, setDaemonUrl] = useState(currentConn.baseUrl);
  const [daemonToken, setDaemonToken] = useState(currentConn.token);
  const [copied, setCopied] = useState(false);

  const pairingPayload = JSON.stringify({
    url: remote.tailscaleUrl ?? remote.localUrl,
    wsUrl: remote.wsUrl ?? remote.localUrl.replace(/^http/, "ws") + "/ws",
    token: remote.token,
  });

  const handleCopyPairing = async () => {
    try {
      await navigator.clipboard.writeText(pairingPayload);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="popover-surface modal-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Ajustes</h2>
          <button
            type="button"
            className="btn-ghost"
            style={{ fontSize: 12, padding: "4px 8px" }}
            onClick={onClose}
          >
            Cerrar
          </button>
        </div>

        {/* Bot Identity */}
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <label
              htmlFor="settings-bot-name"
              style={{ fontSize: 12, color: "var(--ink-2)" }}
            >
              Nombre del bot orquestador
            </label>
            <input
              id="settings-bot-name"
              type="text"
              maxLength={18}
              value={config.name}
              onChange={(e) => onUpdateConfig({ name: e.target.value })}
              style={{
                width: "100%",
                padding: "8px 12px",
                borderRadius: 8,
                border: "1px solid var(--hairline-strong)",
                fontSize: 14,
                color: "var(--ink-1)",
                outline: "none",
              }}
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Acabado de la esfera
            </span>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, 1fr)",
                gap: 8,
              }}
            >
              {FINISH_OPTIONS.map((f) => {
                const active = config.finish === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => onUpdateConfig({ finish: f.id })}
                    style={{
                      padding: "8px 4px",
                      borderRadius: 8,
                      fontSize: 12,
                      cursor: "pointer",
                      background: active ? "var(--bg-soft)" : "#ffffff",
                      border: `1px solid ${active ? "rgba(24,24,27,0.38)" : "var(--hairline)"}`,
                      color: active ? "var(--ink-1)" : "var(--ink-3)",
                      fontWeight: active ? 500 : 400,
                    }}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Tailscale Remote Access (Android-ready) */}
        <div
          style={{
            borderTop: "1px solid var(--hairline)",
            paddingTop: 16,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 500 }}>
                Tailscale (acceso remoto Android)
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>
                Autoriza conexiones desde tu Tailnet con token Bearer.
              </div>
            </div>
            <button
              type="button"
              className={config.tailscaleEnabled ? "btn-primary" : "btn-outline"}
              style={{ padding: "6px 12px", flexShrink: 0 }}
              onClick={() =>
                onUpdateConfig({ tailscaleEnabled: !config.tailscaleEnabled })
              }
            >
              {config.tailscaleEnabled ? "Activo" : "Desactivado"}
            </button>
          </div>

          {config.tailscaleEnabled && (
            <div
              className="soft-surface"
              style={{
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 8,
                fontSize: 12,
              }}
            >
              <div className="mono" style={{ color: "var(--ink-1)", wordBreak: "break-all" }}>
                {remote.tailscaleUrl ?? "Instala/activa Tailscale en Windows (IP 100.x)"}
              </div>
              <div className="mono" style={{ color: "var(--ink-3)", wordBreak: "break-all" }}>
                Token: {remote.token}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn-outline"
                  style={{ padding: "5px 10px" }}
                  onClick={handleCopyPairing}
                >
                  {copied ? "Copiado ✓" : "Copiar JSON de emparejamiento"}
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ fontSize: 12, padding: "5px 10px" }}
                  onClick={onRotateToken}
                >
                  Rotar token
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Daemon endpoint override (useful when connecting client remotely) */}
        <div
          style={{
            borderTop: "1px solid var(--hairline)",
            paddingTop: 14,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <span style={{ fontSize: 12, color: "var(--ink-2)" }}>
            Conexión al daemon Bun
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              type="text"
              className="mono"
              value={daemonUrl}
              onChange={(e) => setDaemonUrl(e.target.value)}
              placeholder="http://127.0.0.1:3742"
              style={{
                flex: 1,
                fontSize: 12,
                padding: "7px 10px",
                borderRadius: 8,
                border: "1px solid var(--hairline)",
                outline: "none",
              }}
            />
            <button
              type="button"
              className="btn-outline"
              style={{ padding: "7px 12px" }}
              onClick={() => {
                setDaemonConnection(daemonUrl, daemonToken);
                onReconnect();
                onClose();
              }}
            >
              Aplicar
            </button>
          </div>
          {daemonUrl !== "http://127.0.0.1:3742" && (
            <input
              type="password"
              className="mono"
              value={daemonToken}
              onChange={(e) => setDaemonToken(e.target.value)}
              placeholder="Token Bearer de Tailscale"
              style={{
                width: "100%",
                fontSize: 12,
                padding: "7px 10px",
                borderRadius: 8,
                border: "1px solid var(--hairline)",
                outline: "none",
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
