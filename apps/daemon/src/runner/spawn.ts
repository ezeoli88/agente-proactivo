export interface CommandOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  stdin?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 512 * 1024;

/**
 * Resolves a command across Windows (.exe / .cmd / .bat) and POSIX safely.
 * On Windows, .cmd/.bat shims (common for npm/bun-installed CLIs like claude.cmd)
 * must be invoked through cmd.exe with windowsHide=true to prevent flashing console windows.
 */
export function resolveSpawnCommand(
  binary: string,
  args: string[],
): string[] {
  const resolved = Bun.which(binary) ?? binary;

  if (
    process.platform === "win32" &&
    /\.(cmd|bat)$/i.test(resolved)
  ) {
    return ["cmd.exe", "/d", "/s", "/c", resolved, ...args];
  }

  return [resolved, ...args];
}

export async function runCommand(
  binary: string,
  args: string[],
  options: CommandOptions = {},
): Promise<CommandResult> {
  const startedAt = Date.now();
  const cmd = resolveSpawnCommand(binary, args);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_BYTES;

  const proc = Bun.spawn(cmd, {
    cwd: options.cwd,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    stdin: options.stdin !== undefined ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  if (options.stdin !== undefined && proc.stdin && typeof proc.stdin !== "number") {
    try {
      proc.stdin.write(options.stdin);
      void proc.stdin.end();
    } catch {
      // ignore closed pipe
    }
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore if already exited
    }
  }, timeoutMs);

  const onAbort = () => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const [stdoutRaw, stderrRaw, exitCode] = await Promise.all([
      readStreamCapped(proc.stdout, maxBytes),
      readStreamCapped(proc.stderr, maxBytes),
      proc.exited,
    ]);

    return {
      exitCode,
      stdout: stdoutRaw,
      stderr: stderrRaw,
      timedOut,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

export async function streamCommandLines(
  binary: string,
  args: string[],
  callbacks: {
    onStdoutLine?: (line: string) => void;
    onStderrLine?: (line: string) => void;
  },
  options: CommandOptions = {},
): Promise<{ exitCode: number; timedOut: boolean; durationMs: number }> {
  const startedAt = Date.now();
  const cmd = resolveSpawnCommand(binary, args);
  const timeoutMs = options.timeoutMs ?? 300_000;

  const proc = Bun.spawn(cmd, {
    cwd: options.cwd,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    stdin: options.stdin !== undefined ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  if (options.stdin !== undefined && proc.stdin && typeof proc.stdin !== "number") {
    try {
      proc.stdin.write(options.stdin);
      void proc.stdin.end();
    } catch {
      // ignore closed pipe
    }
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  const onAbort = () => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const [exitCode] = await Promise.all([
      proc.exited,
      pumpLines(proc.stdout, callbacks.onStdoutLine),
      pumpLines(proc.stderr, callbacks.onStderrLine),
    ]);

    return {
      exitCode,
      timedOut,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

async function readStreamCapped(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string> {
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total < maxBytes) {
        const remaining = maxBytes - total;
        chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
        total += Math.min(value.byteLength, remaining);
      }
    }
  } finally {
    reader.releaseLock();
  }

  return new TextDecoder().decode(concatBytes(chunks, total));
}

async function pumpLines(
  stream: ReadableStream<Uint8Array> | null,
  onLine?: (line: string) => void,
): Promise<void> {
  if (!stream || !onLine) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.length > 0) onLine(line);
      }
    }
    const tail = buffer.trim();
    if (tail) onLine(tail);
  } finally {
    reader.releaseLock();
  }
}

function concatBytes(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
