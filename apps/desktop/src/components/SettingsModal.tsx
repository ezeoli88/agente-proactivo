import { useState } from "react";
import { isTauriEnv } from "../lib/tauri";
import { setSphereVisible, useSphereVisible } from "../lib/sphere";
import {
  effortLabel,
  findModelOption,
  type BotConfig,
  type ModelCatalogMap,
  type RemoteAccessInfo,
  type RuntimeState,
  type SphereFinish,
  type ThemeMode,
} from "@agente-proactivo/shared";
import {
  isAndroidApp,
  openAndroidPairingScreen,
} from "../lib/androidBridge";
import { getDaemonConnection, setDaemonConnection } from "../lib/api";
import { PickerStrip } from "./PickerStrip";
import { QrCodeSvg } from "./QrCodeSvg";

interface SettingsModalProps {
  config: BotConfig;
  models: ModelCatalogMap;
  runtime: RuntimeState;
  remote: RemoteAccessInfo;
  onClose: () => void;
  onUpdateConfig: (patch: Partial<BotConfig>) => void;
  onRefreshModels: () => Promise<void>;
  onRotateToken: () => void;
  onReconnect: () => void;
}

const FINISH_OPTIONS: Array<{ id: SphereFinish; label: string }> = [
  { id: "obsidiana", label: "Obsidiana" },
  { id: "porcelana", label: "Porcelana" },
  { id: "grafito", label: "Grafito" },
  { id: "aurora", label: "Aurora" },
];

const THEME_OPTIONS: Array<{ id: ThemeMode; label: string }> = [
  { id: "dark", label: "Oscuro" },
  { id: "light", label: "Claro" },
  { id: "system", label: "Sistema" },
];

export function SettingsModal({
  config,
  models,
  runtime,
  remote,
  onClose,
  onUpdateConfig,
  onRefreshModels,
  onRotateToken,
  onReconnect,
}: SettingsModalProps) {
  const currentConn = getDaemonConnection();
  const [daemonUrl, setDaemonUrl] = useState(currentConn.baseUrl);
  const [daemonToken, setDaemonToken] = useState(currentConn.token);
  const [qrMode, setQrMode] = useState<"install" | "pair">("install");
  const [copiedMode, setCopiedMode] = useState<"link" | "json" | null>(null);

  const sphereVisible = useSphereVisible();
  const mainModelOpt = findModelOption(config.provider, config.model, models);
  const mainModelLabel = mainModelOpt?.label ?? config.model;
  const mainHasEffort = !mainModelOpt || mainModelOpt.supportedEfforts.length > 0;
  const onAndroid = isAndroidApp();

  const pairingPayload = JSON.stringify({
    url: remote.tailscaleUrl ?? remote.localUrl,
    wsUrl: remote.wsUrl ?? remote.localUrl.replace(/^http/, "ws") + "/ws",
    token: remote.token,
  });

  const qrValue =
    qrMode === "install"
      ? remote.mobileInstallUrl ?? ""
      : remote.pairDeepLink ?? "";

  const apkSizeMb =
    remote.apkSizeBytes !== null
      ? `${(remote.apkSizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : null;

  const copyText = async (text: string, mode: "link" | "json") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      setTimeout(() => setCopiedMode(null), 1800);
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
                background: "var(--bg-elevated)",
                border: "1px solid var(--hairline-strong)",
                fontSize: 14,
                color: "var(--ink-1)",
                outline: "none",
              }}
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontSize: 12, color: "var(--ink-2)" }}>
              Tema de la interfaz
            </span>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: 8,
              }}
            >
              {THEME_OPTIONS.map((t) => {
                const active = (config.theme ?? "dark") === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onUpdateConfig({ theme: t.id })}
                    style={{
                      padding: "8px 4px",
                      borderRadius: 8,
                      fontSize: 12,
                      cursor: "pointer",
                      background: active ? "var(--bg-soft)" : "var(--bg-elevated)",
                      border: `1px solid ${active ? "var(--border-focus)" : "var(--hairline)"}`,
                      color: active ? "var(--ink-1)" : "var(--ink-3)",
                      fontWeight: active ? 500 : 400,
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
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
                      background: active ? "var(--bg-soft)" : "var(--bg-elevated)",
                      border: `1px solid ${active ? "var(--border-focus)" : "var(--hairline)"}`,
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

        {isTauriEnv() && (
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <div style={{flex:1}}>
              <strong style={{fontSize:13}}>Mini esfera flotante</strong>
              <div style={{fontSize:12,color:"var(--ink-2)"}}>
                Siempre visible sobre otras ventanas. Arrastrá la barra para moverla o soltá archivos sobre ella.
              </div>
            </div>
            <button type="button" className="btn-outline" style={{padding:"7px 12px"}}
              onClick={()=>void setSphereVisible(!sphereVisible)}>
              {sphereVisible ? "Ocultar" : "Mostrar"}
            </button>
          </div>
        )}

        {/* Thread Worker Model Defaults */}
        <div
          style={{
            borderTop: "1px solid var(--hairline)",
            paddingTop: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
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
                Modelo y esfuerzo para hilos
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>
                Por defecto los hilos heredan la configuración del agente principal.
              </div>
            </div>
            <button
              type="button"
              className={config.threadUseMainModel ? "btn-primary" : "btn-outline"}
              style={{ padding: "6px 12px", flexShrink: 0 }}
              onClick={() => {
                if (config.threadUseMainModel) {
                  onUpdateConfig({
                    threadUseMainModel: false,
                    threadProvider: config.provider,
                    threadModel: config.model,
                    threadEffort: config.effort,
                  });
                } else {
                  onUpdateConfig({ threadUseMainModel: true });
                }
              }}
            >
              {config.threadUseMainModel ? "Igual al principal" : "Personalizado"}
            </button>
          </div>

          {config.threadUseMainModel ? (
            <div
              className="soft-surface mono"
              style={{
                padding: "9px 12px",
                fontSize: 12,
                color: "var(--ink-2)",
              }}
            >
              {config.provider} / {mainModelLabel}
              {mainHasEffort ? ` · ${effortLabel(config.effort)}` : ""}
            </div>
          ) : (
            <div
              className="soft-surface"
              style={{
                padding: "8px 12px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <span style={{ fontSize: 12, color: "var(--ink-2)" }}>
                Hilos nuevos
              </span>
              <PickerStrip
                provider={config.threadProvider}
                model={config.threadModel}
                effort={config.threadEffort}
                catalogs={models}
                onRefreshModels={onRefreshModels}
                onChange={(next) =>
                  onUpdateConfig({
                    threadProvider: next.provider,
                    threadModel: next.model,
                    threadEffort: next.effort,
                  })
                }
              />
            </div>
          )}
        </div>

        {/* Governance & Resource Limits */}
        <div
          style={{
            borderTop: "1px solid var(--hairline)",
            paddingTop: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 500 }}>
            Gobernanza y límites
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 10,
            }}
          >
            <label
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                fontSize: 12,
                color: "var(--ink-2)",
              }}
            >
              <span>Máx. hilos simultáneos</span>
              <input
                type="number"
                min={1}
                max={12}
                className="mono"
                value={config.maxConcurrentThreads}
                onChange={(e) =>
                  onUpdateConfig({
                    maxConcurrentThreads: Math.max(
                      1,
                      Math.min(12, Number(e.target.value) || 1),
                    ),
                  })
                }
                style={{
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--hairline)",
                  fontSize: 12.5,
                  outline: "none",
                }}
              />
            </label>

            <label
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                fontSize: 12,
                color: "var(--ink-2)",
              }}
            >
              <span>
                Límite diario USD{" "}
                <span className="mono" style={{ color: "var(--ink-3)" }}>
                  (hoy ${runtime.todayCostUsd.toFixed(2)})
                </span>
              </span>
              <input
                type="number"
                min={0}
                step={0.5}
                className="mono"
                value={config.dailyBudgetUsd}
                onChange={(e) =>
                  onUpdateConfig({
                    dailyBudgetUsd: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                placeholder="0 = sin límite"
                style={{
                  padding: "7px 10px",
                  borderRadius: 8,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--hairline)",
                  fontSize: 12.5,
                  outline: "none",
                }}
              />
            </label>
          </div>
        </div>

        {/* Android App (.apk) + Tailscale QR */}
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
                App Android (.apk) · Tailscale
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>
                Escanea el QR desde tu celular para instalar el APK y vincularlo por Tailnet.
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
              {config.tailscaleEnabled ? "Activo" : "Activar"}
            </button>
          </div>

          {config.tailscaleEnabled ? (
            <div
              className="soft-surface"
              style={{
                padding: 14,
                display: "flex",
                flexDirection: "column",
                gap: 12,
                fontSize: 12,
              }}
            >
              {qrValue ? (
                <>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{
                          fontSize: 11.5,
                          padding: "4px 9px",
                          background:
                            qrMode === "install" ? "var(--bg-active)" : "transparent",
                          color:
                            qrMode === "install" ? "var(--ink-1)" : "var(--ink-3)",
                          fontWeight: qrMode === "install" ? 500 : 400,
                        }}
                        onClick={() => setQrMode("install")}
                      >
                        Instalar app
                      </button>
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{
                          fontSize: 11.5,
                          padding: "4px 9px",
                          background:
                            qrMode === "pair" ? "var(--bg-active)" : "transparent",
                          color:
                            qrMode === "pair" ? "var(--ink-1)" : "var(--ink-3)",
                          fontWeight: qrMode === "pair" ? 500 : 400,
                        }}
                        onClick={() => setQrMode("pair")}
                      >
                        Re-vincular
                      </button>
                    </div>
                    <span
                      className="mono"
                      style={{
                        fontSize: 11,
                        color: remote.apkAvailable
                          ? "var(--sig-ok)"
                          : "var(--sig-warn)",
                      }}
                    >
                      {remote.apkAvailable
                        ? `APK listo${apkSizeMb ? ` · ${apkSizeMb}` : ""}`
                        : "APK sin compilar"}
                    </span>
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 14,
                      flexWrap: "wrap",
                    }}
                  >
                    <QrCodeSvg
                      value={qrValue}
                      size={156}
                      alt={
                        qrMode === "install"
                          ? "QR para instalar y vincular app Android"
                          : "QR de emparejamiento rápido"
                      }
                    />
                    <div
                      style={{
                        flex: 1,
                        minWidth: 160,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div style={{ fontSize: 12, color: "var(--ink-2)", lineHeight: 1.45, whiteSpace: "pre-line" }}>
                        {qrMode === "install"
                          ? "1. Escanea con la cámara de Android.\n2. Descarga e instala el APK.\n3. Ábrela: ya entra conectada directo."
                          : "Solo si ya instalaste el APK y rotaste el token o cambiaste de IP."}
                      </div>
                      <div
                        className="mono"
                        style={{ fontSize: 11, color: "var(--ink-3)", wordBreak: "break-all" }}
                      >
                        {remote.tailscaleUrl}
                      </div>
                      {!remote.apkAvailable && (
                        <div className="mono" style={{ fontSize: 11, color: "var(--sig-warn)" }}>
                          Corre: bun run build:android
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <div className="mono" style={{ color: "var(--ink-2)" }}>
                  Instala o activa Tailscale en Windows (IP 100.x) para generar el QR.
                </div>
              )}

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {remote.mobileInstallUrl && (
                  <button
                    type="button"
                    className="btn-outline"
                    style={{ padding: "5px 10px" }}
                    onClick={() =>
                      void copyText(remote.mobileInstallUrl!, "link")
                    }
                  >
                    {copiedMode === "link" ? "Enlace copiado ✓" : "Copiar enlace QR"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-outline"
                  style={{ padding: "5px 10px" }}
                  onClick={() => void copyText(pairingPayload, "json")}
                >
                  {copiedMode === "json" ? "JSON copiado ✓" : "Copiar JSON"}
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
          ) : (
            <div
              className="soft-surface"
              style={{
                padding: "10px 12px",
                fontSize: 12,
                color: "var(--ink-3)",
              }}
            >
              Activa Tailscale para mostrar el código QR de instalación y vinculación en Android.
            </div>
          )}

          {onAndroid && (
            <button
              type="button"
              className="btn-outline"
              style={{ padding: "7px 12px", alignSelf: "flex-start" }}
              onClick={() => openAndroidPairingScreen()}
            >
              Cambiar servidor vinculado en Android
            </button>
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
                background: "var(--bg-elevated)",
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
                background: "var(--bg-elevated)",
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
