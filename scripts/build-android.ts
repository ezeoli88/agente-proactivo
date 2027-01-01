import { Database } from "bun:sqlite";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";

const rootDir = resolve(import.meta.dir, "..");
const desktopDist = join(rootDir, "apps", "desktop", "dist");
const androidDir = join(rootDir, "apps", "android");
const assetsDir = join(androidDir, "app", "src", "main", "assets");
const wwwAssetsDir = join(assetsDir, "www");
const pairingAssetFile = join(assetsDir, "pairing.json");
const outDir = join(androidDir, "dist");
const outApk = join(outDir, "agente-proactivo.apk");

function isTailscaleIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function detectTailscaleIp(): string | null {
  if (process.env.AGENTE_TAILSCALE_IP) {
    return process.env.AGENTE_TAILSCALE_IP.trim();
  }
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal && isTailscaleIpv4(entry.address)) {
        return entry.address;
      }
    }
  }
  return null;
}

function readLocalPairingConfig(): { url: string; token: string } | null {
  if (process.env.AGENTE_APK_NO_PAIRING === "1") return null;

  const tailscaleIp = detectTailscaleIp();
  if (!tailscaleIp) return null;

  const dataDir =
    process.env.AGENTE_DATA_DIR || join(homedir(), ".agente-proactivo");
  const dbPath = process.env.AGENTE_DB_PATH || join(dataDir, "state.db");
  if (!existsSync(dbPath)) return null;

  let db: Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const row = db
      .query<{ remote_token: string }, []>(
        "SELECT remote_token FROM bot_config WHERE id = 1",
      )
      .get();
    const token = row?.remote_token?.trim();
    if (!token) return null;

    const port = Number(process.env.AGENTE_PORT || 3742);
    return {
      url: `http://${tailscaleIp}:${port}`,
      token,
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function findAndroidSdk(): string {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Android", "Sdk"),
    join(homedir(), "Library", "Android", "sdk"),
    join(homedir(), "Android", "Sdk"),
  ].filter(Boolean) as string[];

  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  throw new Error("Android SDK no encontrado. Configura ANDROID_HOME.");
}

function findGradleBinary(): string {
  const isWin = process.platform === "win32";
  const wrapper = join(androidDir, isWin ? "gradlew.bat" : "gradlew");
  if (existsSync(wrapper)) return wrapper;

  const onPath = Bun.which("gradle");
  if (onPath) return onPath;

  // Fallback to locally cached Gradle distributions in ~/.gradle/wrapper/dists
  const distsRoot = join(homedir(), ".gradle", "wrapper", "dists");
  if (existsSync(distsRoot)) {
    const preferred = ["gradle-8.13-bin", "gradle-8.14.3-bin", "gradle-8.11.1-bin"];
    for (const distName of preferred) {
      const distDir = join(distsRoot, distName);
      if (!existsSync(distDir)) continue;
      for (const hashDir of readdirSync(distDir)) {
        const inner = join(distDir, hashDir);
        try {
          for (const sub of readdirSync(inner)) {
            const bin = join(inner, sub, "bin", isWin ? "gradle.bat" : "gradle");
            if (existsSync(bin)) return bin;
          }
        } catch {
          // continue
        }
      }
    }
  }

  throw new Error("Gradle no encontrado en PATH ni en ~/.gradle/wrapper/dists.");
}

function runSync(cmd: string[], cwd: string, env?: Record<string, string | undefined>): void {
  const isWin = process.platform === "win32";
  const finalCmd =
    isWin && /\.(bat|cmd)$/i.test(cmd[0])
      ? ["cmd.exe", "/d", "/s", "/c", ...cmd]
      : cmd;

  const res = Bun.spawnSync(finalCmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "inherit",
    stderr: "inherit",
  });
  if (res.exitCode !== 0) {
    process.exit(res.exitCode);
  }
}

console.log("[android] 1/4 Compilando frontend web/móvil...");
runSync(["bun", "run", "build:web"], rootDir);

console.log("[android] 2/4 Copiando bundle web a assets/www...");
rmSync(wwwAssetsDir, { recursive: true, force: true });
mkdirSync(wwwAssetsDir, { recursive: true });
cpSync(desktopDist, wwwAssetsDir, { recursive: true });

const pairingConfig = readLocalPairingConfig();
if (pairingConfig) {
  writeFileSync(pairingAssetFile, JSON.stringify(pairingConfig, null, 2), "utf8");
  console.log(
    `[android] Vinculación automática embebida para ${pairingConfig.url} (token protegido).`,
  );
} else {
  rmSync(pairingAssetFile, { force: true });
  console.log(
    "[android] Sin Tailscale o DB local detectada; el APK pedirá vinculación al abrir.",
  );
}

const sdkDir = findAndroidSdk();
const escapedSdk = sdkDir.replace(/\\/g, "\\\\");
writeFileSync(join(androidDir, "local.properties"), `sdk.dir=${escapedSdk}\n`, "utf8");

const gradleBin = findGradleBinary();
const isDebug = process.env.AGENTE_ANDROID_DEBUG === "1";
const gradleTask = isDebug ? "assembleDebug" : "assembleRelease";
console.log(`[android] 3/4 Compilando APK (${isDebug ? "debug" : "release optimizado R8"}) con Gradle (${gradleBin})...`);
runSync([gradleBin, gradleTask, "--no-daemon"], androidDir, {
  ANDROID_HOME: sdkDir,
  ANDROID_SDK_ROOT: sdkDir,
});

const builtApk = join(
  androidDir,
  "app",
  "build",
  "outputs",
  "apk",
  isDebug ? "debug" : "release",
  isDebug ? "app-debug.apk" : "app-release.apk",
);
if (!existsSync(builtApk)) {
  throw new Error(`No se generó el APK esperado en ${builtApk}`);
}

mkdirSync(outDir, { recursive: true });
copyFileSync(builtApk, outApk);
const sizeMb = (statSync(outApk).size / (1024 * 1024)).toFixed(2);
console.log(`[android] 4/4 APK listo en ${outApk} (${sizeMb} MB)`);
