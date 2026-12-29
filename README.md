# Agente Proactivo

App de escritorio para **Windows** (**Tauri v2 + Bun**) con un único bot orquestador esférico animado que vigila tus repositorios y Pull Requests de GitHub vía `gh`, delega tareas a CLIs locales (`claude`, `codex`, `agy`, `opencode`) en hilos paralelos (con descubrimiento dinámico de modelos disponibles desde cada CLI) y expone una API HTTP + WebSocket preparada para conectarse desde Android vía **Tailscale**.

## Arquitectura

```text
agente-proactivo/
├── packages/
│   └── shared/       # Tipos compartidos, catálogo de proveedores/modelos/esfuerzo y protocolo WS
└── apps/
    ├── daemon/       # Servidor Bun (HTTP + WebSocket :3742) · bun:sqlite · Poller gh ETag · Runner CLIs
    └── desktop/      # Tauri v2 (Windows System Tray + Toasts) · React 19 + Vite
```

- **Orquestador central:** la esfera animada y su píldora con nombre editable flotan arriba sobre el chat principal.
- **Panel derecho (`Hilos` / `Contexto`):** lista de hilos lanzados por el orquestador; al hacer clic en **Ver** se abre el chat propio de ese hilo dentro del panel derecho (`--resume <session_id>`) con selector independiente de proveedor, modelo y esfuerzo.
- **Seguridad en Windows:** los subprocesos corren ocultos (`windowsHide` / `CREATE_NO_WINDOW`), las tareas de código se aíslan con `git worktree`, y las acciones de escritura (`gh pr merge`, etc.) requieren aprobación explícita contra una allowlist.

## Requisitos en Windows

1. [Bun](https://bun.sh/) (`bun --version`)
2. [Rust](https://rustup.rs/) + MSVC Build Tools (solo para compilar Tauri v2 en Windows)
3. [GitHub CLI (`gh`)](https://cli.github.com/) autenticado con `gh auth login`
4. Al menos una CLI de IA instalada en tu `PATH`: `claude` (Claude Code), `codex`, `agy` (Antigravity CLI) u `opencode`

## Cómo correrlo en local

```bash
# 1. Instalar dependencias del monorepo
bun install

# 2. Terminal 1 — Levantar el daemon Bun (:3742)
bun run dev:daemon

# 3. Terminal 2 — Abrir la app de escritorio Tauri v2 (o solo web con bun run dev:web)
bun run dev:desktop
```

> **Modo demo sin CLIs instaladas:** puedes arrancar el daemon con `AGENTE_DEMO_MODE=1 bun run dev:daemon` para probar hilos y notificaciones sin ejecutar CLIs externas.

## Acceso remoto desde Android vía Tailscale

1. Instala y activa **Tailscale** en tu PC con Windows.
2. En la app, abre **Ajustes** (ícono de engranaje arriba a la derecha) y activa **Tailscale (acceso remoto Android)**.
3. Copia el JSON de emparejamiento (`url`, `wsUrl`, `token`). Las conexiones desde `127.0.0.1` funcionan directo; cualquier conexión remota desde tu Tailnet exige el token `Bearer`.

## Tests y verificación

```bash
bun run test
bun run typecheck
bun run build:web
```
