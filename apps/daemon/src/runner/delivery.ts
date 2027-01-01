import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  Mission,
  PullRequestSource,
  PullRequestDraft,
  VerificationReport,
  DeliveryRequest,
} from "@agente-proactivo/shared";
import { runCommand, type CommandOptions } from "./spawn";

export type Run = typeof runCommand;
export type Workspace = {
  dir: string;
  source: string;
  base: string;
  repo: string;
  branch: string;
  pr?: PullRequestSource;
};
const maxOutput = 64 * 1024;
const safeEnv = { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GIT_OPTIONAL_LOCKS: "0" };
const gitArgs = [
  "-c",
  process.platform === "win32" ? "core.hooksPath=NUL" : "core.hooksPath=/dev/null",
  "-c",
  "core.longpaths=true",
  "-c",
  "color.ui=false",
];
function interrupted(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Operación detenida.");
}
export function cleanOutput(value: string) {
  return value
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[oculto]@")
    .replace(/(?:gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]{12,}/g, "[oculto]")
    .replace(/((?:token|password|api[_-]?key|secret)\s*[:=]\s*)\S+/gi, "$1[oculto]");
}
async function checked(run: Run, binary: string, args: string[], opts: CommandOptions) {
  interrupted(opts.signal);
  const result = await run(binary, args, {
    timeoutMs: 30000,
    maxOutputBytes: maxOutput + 1,
    ...opts,
    env: { ...safeEnv, ...opts.env },
  });
  interrupted(opts.signal);
  if (result.timedOut) throw new Error(`${binary} superó el tiempo de espera.`);
  if (result.exitCode !== 0)
    throw new Error(
      cleanOutput(
        result.stderr.trim() || result.stdout.trim() || `Error de ${binary} (${result.exitCode}).`,
      ).slice(-800),
    );
  return result.stdout.trimEnd();
}
export function git(dir: string, args: string[], options: CommandOptions = {}) {
  return checked(runCommand, "git", [...gitArgs, ...args], { ...options, cwd: dir });
}
const sha = (s: string) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
const backupIdentity = ["-c", "user.name=Koda", "-c", "user.email=koda@localhost"];
const status = (dir: string) => git(dir, ["status", "--porcelain=v1", "--untracked-files=all"]);

// Like git add -A in a copy of the index. Neither the real index nor HEAD is moved.
export async function snapshot(dir: string) {
  const dirty = await status(dir);
  const head = await git(dir, ["rev-parse", "HEAD"]);
  if (!sha(head)) throw new Error("El repositorio no tiene un commit inicial.");
  if (!dirty)
    return { tree: await git(dir, ["rev-parse", "HEAD^{tree}"]), commit: head, ref: head };
  const temp = mkdtempSync(join(tmpdir(), "koda-index-"));
  try {
    const index = resolve(dir, await git(dir, ["rev-parse", "--git-path", "index"]));
    const env = { GIT_INDEX_FILE: join(temp, "index") };
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
    else await git(dir, ["read-tree", "HEAD"], { env });
    await git(dir, ["add", "-A", "--", "."], { env });
    const tree = await git(dir, ["write-tree"], { env });
    if (!sha(tree)) throw new Error("No se pudo capturar la versión local.");
    const commit = await git(dir, [
      ...backupIdentity,
      "commit-tree",
      tree,
      "-p",
      head,
      "-m",
      "backup: uncommitted work",
    ]);
    const ref = `refs/backup/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${randomUUID().slice(0, 8)}`;
    await git(dir, ["update-ref", ref, commit]);
    return { tree, commit, ref };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function workspace(m: Mission, root: string, source: string): Promise<Workspace> {
  const expected = join(root, m.id);
  if (
    !m.workspace ||
    !m.repo ||
    !m.watchId ||
    m.sourceThreadId ||
    m.simulated ||
    !/^ms_[a-f0-9-]{36}$/.test(m.id) ||
    m.branch !== `agente/${m.id}` ||
    resolve(m.workspace) !== resolve(expected) ||
    !existsSync(expected) ||
    lstatSync(expected).isSymbolicLink() ||
    realpathSync(expected) !== join(realpathSync(root), m.id) ||
    !lstatSync(join(expected, ".git")).isFile()
  )
    throw new Error("Se necesita el worktree aislado de esta misión.");
  const dir = realpathSync(expected);
  const common = async (path: string) =>
    realpathSync(resolve(path, await git(path, ["rev-parse", "--git-common-dir"])));
  if (
    (await common(dir)) !== (await common(source)) ||
    realpathSync(source) === dir ||
    (await git(dir, ["symbolic-ref", "--short", "HEAD"])) !== m.branch
  )
    throw new Error("El repositorio o la rama de la misión cambiaron.");
  const base = m.baseCommit ?? (await git(dir, ["rev-parse", "HEAD"]));
  if (!sha(base)) throw new Error("Base Git inválida.");
  await git(dir, ["merge-base", "--is-ancestor", base, "HEAD"]);
  if (m.origin?.pr && m.origin.pr.sha !== base)
    throw new Error("La base de la misión no coincide con el PR.");
  return { dir, base, repo: m.repo, source, branch: m.branch, pr: m.origin?.pr };
}

async function githubRemote(dir: string, repo: string) {
  const remote = await git(dir, ["remote", "get-url", "--push", "--all", "origin"]);
  const slug = remote.match(
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i,
  )?.[1];
  if (slug?.toLowerCase() !== repo.toLowerCase())
    throw new Error("El destino de origin no coincide con el repositorio de GitHub aprobado.");
  return remote;
}

async function currentPr(
  dir: string,
  repo: string,
  pr: PullRequestSource,
  run: Run,
  signal?: AbortSignal,
) {
  if (
    !Number.isSafeInteger(pr.number) ||
    pr.number < 1 ||
    !sha(pr.sha) ||
    !/^[\w][\w./-]{0,199}$/.test(pr.branch) ||
    !pr.base ||
    pr.branch === pr.base
  )
    throw new Error("Referencia de PR inválida.");
  await git(dir, ["check-ref-format", "--branch", pr.branch]);
  const result = await checked(
    run,
    "gh",
    [
      "pr",
      "view",
      String(pr.number),
      "--repo",
      "github.com/" + repo,
      "--json",
      "number,state,headRefName,baseRefName,headRefOid,isCrossRepository",
    ],
    { cwd: dir, signal },
  );
  const data = JSON.parse(result);
  if (
    data.number !== pr.number ||
    data.state !== "OPEN" ||
    data.isCrossRepository !== false ||
    data.headRefName !== pr.branch ||
    data.baseRefName !== pr.base
  )
    throw new Error("El PR se cerró, cambió de rama o pertenece a un fork. Revisalo en GitHub.");
  return data.headRefOid as string;
}

export async function loadPullRequest(
  dir: string,
  repo: string,
  pr: PullRequestSource,
  run: Run = runCommand,
) {
  const remote = await githubRemote(dir, repo);
  if ((await currentPr(dir, repo, pr, run)) !== pr.sha)
    throw new Error("El PR ya tiene otro commit. Creá una misión para la versión actual.");
  const hasCommit = () => git(dir, ["cat-file", "-t", pr.sha]).catch(() => "");
  if ((await hasCommit()) !== "commit") {
    await checked(
      run,
      "git",
      [
        ...gitArgs,
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        remote,
        "refs/heads/" + pr.branch,
      ],
      { cwd: dir, timeoutMs: 90000 },
    );
    if ((await hasCommit()) !== "commit") throw new Error("No se obtuvo la versión exacta del PR.");
  }
  return pr.sha;
}

async function inspect(w: Workspace, report: VerificationReport) {
  const point = await snapshot(w.dir);
  report.base = w.base;
  report.snapshot = point.commit;
  report.tree = point.tree;
  const range = [w.base, point.tree, "--"];
  const names = await git(w.dir, ["diff", "--name-only", "--no-renames", "-z", ...range]);
  if (!names) throw new Error("No hay cambios para verificar respecto a la base de la misión.");
  if (Buffer.byteLength(names) > maxOutput)
    throw new Error("Demasiados archivos para revisar en una sola entrega.");
  const sensitive = names
    .split("\0")
    .find(
      (p) =>
        /(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|credentials(?:\.json)?|id_rsa|id_ed25519|pairing\.json|[^/]+\.(?:key|pfx|p12|pem|jks|keystore))$/i.test(
          p,
        ) && !/\.env\.(example|sample|template)$/i.test(p),
    );
  if (sensitive)
    throw new Error(`Quitá el archivo potencialmente sensible antes de continuar · ${sensitive}`);
  const stat = await git(w.dir, ["diff", "--stat", "--no-ext-diff", ...range]);
  report.summary = stat.slice(0, 4500);
  const patch = await git(w.dir, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--unified=2",
    ...range,
  ]);
  if (
    /^\+.*(?:BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|github_pat_\w{16,}|ghp_\w{20,}|sk-[\w-]{24,})/m.test(
      patch,
    )
  )
    throw new Error("El diff contiene una posible credencial. Retirala antes de continuar.");
  report.diff =
    cleanOutput(patch) +
    (Buffer.byteLength(patch) > maxOutput
      ? "\n… Vista recortada. Revisá el diff completo en el worktree."
      : "");
  report.target =
    w.pr?.branch ??
    (await git(w.source, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
      .then((s) => s.replace(/^origin\//, ""))
      .catch(() => git(w.source, ["symbolic-ref", "--short", "HEAD"]).catch(() => "main")));
  return point;
}

type Command = [string, ...string[]];
export function checkCommands(dir: string): Command[] {
  const has = (name: string) => existsSync(join(dir, name));
  const commands: Command[] = [];
  if (has("package.json")) {
    const manifest = join(dir, "package.json");
    if (!lstatSync(manifest).isFile() || lstatSync(manifest).size > 2_000_000)
      throw new Error("package.json inválido.");
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    const bun =
      has("bun.lock") || has("bun.lockb") || String(pkg.packageManager ?? "").startsWith("bun@");
    const cli = bun ? "bun" : has("pnpm-lock.yaml") ? "pnpm" : "npm";
    const scripts = ["typecheck", "test", pkg.scripts?.build ? "build" : "build:web"].filter(
      (n) => typeof pkg.scripts?.[n] === "string",
    );
    if (scripts.length) {
      if (bun && (has("bun.lock") || has("bun.lockb")))
        commands.push(["bun", "install", "--frozen-lockfile", "--ignore-scripts"]);
      else if (cli === "pnpm")
        commands.push(["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"]);
      else if (has("package-lock.json") || has("npm-shrinkwrap.json"))
        commands.push(["npm", "ci", "--ignore-scripts", "--no-fund", "--no-audit"]);
      for (const s of scripts) commands.push([cli, "run", s]);
    }
  }
  if (has("Cargo.toml")) commands.push(["cargo", "test"], ["cargo", "build"]);
  if (has("go.mod")) commands.push(["go", "test", "./..."], ["go", "build", "./..."]);
  if (has("pytest.ini") || (has("pyproject.toml") && has("tests")))
    commands.push(["python", "-m", "pytest", "-q"]);
  return commands;
}

// All project commands run against an independent, disposable copy of the exact Git tree.
export async function verify(
  w: Workspace,
  report: VerificationReport,
  signal: AbortSignal,
  progress: () => void,
  run: Run = runCommand,
) {
  const point = await inspect(w, report);
  progress();
  async function check(cwd: string, command: Command, display?: string) {
    interrupted(signal);
    const [bin, ...args] = command;
    const name = display ?? command.join(" ");
    report.current = name;
    progress();
    const res = await run(bin, args, {
      cwd,
      signal,
      timeoutMs: 180000,
      maxOutputBytes: 30000,
      env: {
        ...safeEnv,
        CI: "true",
        AGENTE_DATA_DIR: join(cwd, ".agente-proactivo"),
        AGENTE_DB_PATH: join(cwd, ".agente-proactivo", "qa.db"),
        AGENTE_DEMO_MODE: "1",
        AGENTE_APK_NO_PAIRING: "1",
      },
    }).catch((err: unknown) => ({
      stderr: err instanceof Error ? err.message : String(err),
      stdout: "",
      exitCode: 127,
      timedOut: false,
      durationMs: 0,
    }));
    delete report.current;
    const output = cleanOutput([res.stdout, res.stderr].filter(Boolean).join("\n").trim()).slice(
      -3500,
    );
    report.checks.push({
      command: name,
      output,
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
    });
    progress();
    interrupted(signal);
    if (res.timedOut || res.exitCode !== 0)
      throw new Error(
        `${name} · ${res.timedOut ? "Tiempo agotado" : "Falló con código " + res.exitCode}`,
      );
  }
  await check(
    w.dir,
    ["git", ...gitArgs, "diff", "--check", w.base, point.tree, "--"],
    "git diff --check",
  );
  const temp = mkdtempSync(join(tmpdir(), "koda-verify-"));
  try {
    await git(temp, ["init", "--quiet"]);
    await status(temp);
    await git(temp, ["fetch", "--quiet", "--no-tags", "--depth=1", w.dir, point.ref], {
      signal,
      timeoutMs: 90000,
    });
    await git(temp, ["checkout", "--quiet", "--detach", point.commit], { signal });
    if ((await git(temp, ["rev-parse", "HEAD^{tree}"])) !== point.tree || (await status(temp)))
      throw new Error("La copia de prueba no coincide con los cambios.");
    const commands = checkCommands(temp);
    if (!commands.length)
      throw new Error(
        "No encontré pruebas ni compilaciones compatibles en la raíz. La entrega queda bloqueada.",
      );
    for (const cmd of commands) await check(temp, cmd);
    await check(
      temp,
      ["git", ...gitArgs, "diff", "--quiet", point.commit, "--"],
      "git diff · integridad tras las pruebas",
    );
    if ((await snapshot(w.dir)).tree !== point.tree)
      throw new Error("Los cambios variaron durante las pruebas. Volvé a verificar.");
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
}

export async function prepare(
  w: Workspace,
  report: VerificationReport,
  request: Extract<DeliveryRequest, { action: "prepare" }>,
  signal: AbortSignal,
): Promise<PullRequestDraft> {
  const { title, body, target } = request;
  if (w.pr && w.pr.branch !== target)
    throw new Error("La corrección debe actualizar la rama del PR original.");
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 150 ||
    /[\r\n\0]/.test(title) ||
    typeof body !== "string" ||
    !body.trim() ||
    body.length > 8000 ||
    body.includes("\0") ||
    typeof target !== "string" ||
    !/^[\w][\w./-]{0,199}$/.test(target)
  )
    throw new Error("Revisá el título, la descripción y la rama de destino.");
  await git(w.dir, ["check-ref-format", "--branch", target]);
  if (w.base !== report.base || (await snapshot(w.dir)).tree !== report.tree || !report.tree)
    throw new Error("El contenido cambió. Volvé a verificar antes de preparar la entrega.");
  interrupted(signal);
  const commit = await git(w.dir, ["commit-tree", report.tree, "-p", w.base, "-F", "-"], {
    stdin: title.trim() + "\n",
    signal,
  });
  const branch = `agente/entrega-${randomUUID().slice(0, 12)}`;
  await git(w.dir, ["update-ref", "refs/heads/" + branch, commit, "0".repeat(commit.length)], {
    signal,
  });
  return {
    branch,
    repo: w.repo,
    commit,
    target,
    title: title.trim(),
    body: body.trim(),
    approvalId: randomUUID(),
    ...(w.pr ? { updatePr: w.pr.number } : {}),
  };
}

export async function publish(
  w: Workspace,
  report: VerificationReport,
  draft: PullRequestDraft,
  signal: AbortSignal,
  save: () => void,
  run: Run = runCommand,
) {
  if (
    draft.repo !== w.repo ||
    !/^[\w.-]+\/[\w.-]+$/.test(w.repo) ||
    !sha(draft.commit) ||
    !/^agente\/entrega-[a-f0-9-]+$/.test(draft.branch)
  )
    throw new Error("Destino o commit inválido.");
  if (
    w.base !== report.base ||
    (await snapshot(w.dir)).tree !== report.tree ||
    (await git(w.dir, ["rev-parse", "refs/heads/" + draft.branch])) !== draft.commit ||
    (await git(w.dir, ["rev-parse", draft.commit + "^{tree}"])) !== report.tree
  )
    throw new Error("La versión aprobada cambió. Rechazá la entrega y volvé a verificar.");
  const remote = await githubRemote(w.dir, w.repo);
  const call = (bin: string, args: string[], stdin?: string) =>
    checked(run, bin, args, { cwd: w.dir, signal, stdin, timeoutMs: 90000 });
  const gh = (args: string[], stdin?: string) =>
    call("gh", ["pr", ...args, "--repo", "github.com/" + w.repo], stdin);
  if (draft.updatePr !== w.pr?.number) throw new Error("Cambió el PR aprobado.");
  if (w.pr) {
    const pr = w.pr;
    if (
      draft.target !== pr.branch ||
      w.base !== pr.sha ||
      (await git(w.dir, ["rev-list", "--parents", "-n", "1", draft.commit])) !==
        draft.commit + " " + pr.sha
    )
      throw new Error("La entrega no corresponde al commit original del PR.");
    const ref = "refs/heads/" + pr.branch;
    const head = await currentPr(w.dir, w.repo, pr, run, signal);
    const branchHead = async () =>
      (await call("git", ["ls-remote", "--heads", remote, ref])).trim();
    if ((head !== pr.sha && head !== draft.commit) || (await branchHead()) !== head + "\t" + ref)
      throw new Error("La rama del PR cambió. Revisá la nueva versión antes de enviar.");
    if (head !== draft.commit) {
      await call("git", [
        "push",
        "--no-follow-tags",
        "--recurse-submodules=no",
        remote,
        draft.commit + ":" + ref,
      ]);
    }
    draft.pushed = true;
    save();
    if (
      (await branchHead()) !== draft.commit + "\t" + ref ||
      (await currentPr(w.dir, w.repo, pr, run, signal)) !== draft.commit
    )
      throw new Error("GitHub aún no confirmó el commit en el PR. Comprobalo antes de reintentar.");
    draft.url = `https://github.com/${w.repo}/pull/${pr.number}`;
    return;
  }
  // A push also transfers ancestors. Never include local commits outside the reviewed diff.
  const targetRef = "refs/heads/" + draft.target;
  const targetHead = (await call("git", ["ls-remote", "--heads", remote, targetRef]))
    .split("\n")
    .find((line) => line.endsWith("\t" + targetRef))
    ?.split("\t")[0];
  if (!targetHead || !sha(targetHead))
    throw new Error("No se encontró la rama de destino en GitHub.");
  if (targetHead !== w.base) {
    try {
      await git(w.dir, ["merge-base", "--is-ancestor", w.base, targetHead], { signal });
    } catch {
      throw new Error(
        "No se pudo comprobar que la base de la misión esté en el destino. Actualizá las referencias locales antes de volver a aprobar.",
      );
    }
  }
  const ref = "refs/heads/" + draft.branch;
  const remoteHead = async () =>
    (await call("git", ["ls-remote", "--heads", remote, ref])).split(/\s+/)[0];
  const current = await remoteHead();
  if (current && current !== draft.commit)
    throw new Error("La rama remota ya tiene otra versión. No se sobrescribió.");
  if (!current) {
    await call("git", [
      "push",
      "--no-follow-tags",
      "--recurse-submodules=no",
      remote,
      draft.commit + ":" + ref,
    ]);
  }
  draft.pushed = true;
  save();
  if ((await remoteHead()) !== draft.commit)
    throw new Error("GitHub no confirmó la versión enviada.");
  const prs = JSON.parse(
    await gh([
      "list",
      "--state",
      "all",
      "--head",
      draft.branch,
      "--base",
      draft.target,
      "--json",
      "url,headRefOid",
    ]),
  );
  if (!Array.isArray(prs)) throw new Error("No se pudo comprobar si ya existe el PR.");
  const existing = prs.find((p) => p.headRefOid === draft.commit);
  const url =
    existing?.url ??
    (await gh(
      [
        "create",
        "--draft",
        "--head",
        draft.branch,
        "--base",
        draft.target,
        "--title",
        draft.title,
        "--body-file",
        "-",
      ],
      draft.body,
    ));
  const match =
    typeof url === "string" && url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/i);
  if (!match || match[1].toLowerCase() !== w.repo.toLowerCase())
    throw new Error("No se pudo confirmar el enlace del PR. Revisá GitHub antes de reintentar.");
  draft.url = url;
}
