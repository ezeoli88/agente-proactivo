import { useState } from "react";
import type { CodeDelivery, DeliveryRequest, Mission } from "@agente-proactivo/shared";
import { daemonApi } from "../lib/api";

export const deliveryLabels: Record<CodeDelivery["status"], string> = {
  checking: "Verificando",
  failed: "Verificación fallida",
  verified: "Verificada",
  preparing: "Preparando commit",
  pending: "Esperando aprobación",
  publishing: "Publicando",
  published: "PR publicado",
};
export const checkHelp =
  "Se ejecutan pruebas, chequeos de tipos y compilaciones compatibles en una copia temporal. Puede instalar dependencias desde el archivo de bloqueo. Los scripts del proyecto corren con los permisos de tu PC.";

export function DeliveryPanel({
  m,
  onUpdate,
  locked,
  groupReady,
}: {
  m: Mission;
  onUpdate: (m: Mission) => void;
  locked: boolean;
  groupReady: boolean;
}) {
  const code = m.delivery;
  const report = code?.report;
  const draft = code?.draft;
  const pr = m.origin?.pr;
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [approval, setApproval] = useState("");
  const [title, setTitle] = useState(m.title.slice(0, 150));
  const [target, setTarget] = useState(pr?.branch ?? report?.target ?? "main");
  const [body, setBody] = useState(() =>
    [
      "## Resumen",
      m.objective,
      "",
      "## Verificación",
      ...(report?.checks ?? []).map((c) => "- " + c.command + " · OK"),
    ].join("\n"),
  );
  const running = code && ["checking", "preparing", "publishing"].includes(code.status);
  async function send(req: DeliveryRequest) {
    if (waiting) return;
    setError("");
    setWaiting(true);
    setApproval("");
    try {
      onUpdate(await daemonApi.deliver(m.id, req));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWaiting(false);
    }
  }
  return (
    <section className="ms-delivery" aria-label="Verificación y entrega">
      <div className="ms-line">
        <strong>Entrega de código</strong>
        <span
          className="ms-state"
          data-status={
            code?.status === "failed"
              ? "blocked"
              : code?.status === "published"
                ? "done"
                : "running"
          }
          role="status"
        >
          {pr && code?.status === "published"
            ? "PR actualizado"
            : code
              ? deliveryLabels[code.status]
              : "Sin verificar"}
        </span>
      </div>
      <small>
        {m.repo} · {m.baseCommit?.slice(0, 10) ?? "HEAD"}
      </small>
      {pr && (
        <strong>
          Corrección para PR #{pr.number} · {pr.branch}
        </strong>
      )}
      {report && (
        <>
          <small>
            {new Date(report.startedAt).toLocaleString("es-AR")}{" "}
            {report.tree && " · Árbol " + report.tree.slice(0, 10)}
          </small>
          {report.current && <strong role="status">Ejecutando {report.current}…</strong>}
          {report.summary && (
            <details>
              <summary>Archivos modificados</summary>
              <pre>{report.summary}</pre>
            </details>
          )}
          {report.diff && (
            <details>
              <summary>Inspeccionar cambios</summary>
              <pre className="ms-patch">
                {report.diff.split("\n").map((line, i) => (
                  <span
                    key={i}
                    className={
                      line.startsWith("+") ? "ms-plus" : line.startsWith("-") ? "ms-minus" : ""
                    }
                  >
                    {line}
                    {"\n"}
                  </span>
                ))}
              </pre>
            </details>
          )}
          {report.checks.map((c, i) => (
            <details key={i} open={c.timedOut || !!c.exitCode}>
              <summary>
                <span className={c.exitCode || c.timedOut ? "ms-minus" : "ms-plus"}>
                  {c.timedOut ? "Tiempo agotado" : c.exitCode ? "Error " + c.exitCode : "✓"}
                </span>{" "}
                {c.command} · {(c.durationMs / 1000).toFixed(1)} s
              </summary>
              <pre>{c.output || "Sin salida adicional."}</pre>
            </details>
          ))}
          {!!code?.previous?.length && (
            <details>
              <summary>Intentos anteriores</summary>
              {code.previous.map((a) => (
                <p key={a.at}>
                  {new Date(a.at).toLocaleString("es-AR")} · {a.message}
                </p>
              ))}
            </details>
          )}
        </>
      )}
      {code?.message && <p className="ms-note">{code.message}</p>}
      {locked && <small>Una entrega posterior depende de esta versión verificada.</small>}
      {!groupReady && m.status === "done" && (
        <small>La publicación se habilita al verificar todos los repositorios.</small>
      )}
      {error && (
        <div role="alert" className="ms-minus">
          {error}
        </div>
      )}
      {running && (
        <button
          disabled={waiting}
          className="btn-outline"
          onClick={() => void send({ action: "stop" })}
        >
          Detener operación
        </button>
      )}
      {(!code || code.status === "failed" || code.status === "verified") && (
        <>
          <small>{checkHelp}</small>
          <div className="ms-line">
            <button
              className={code?.status === "verified" ? "btn-outline" : "btn-primary"}
              disabled={waiting || locked}
              onClick={() => void send({ action: "verify" })}
            >
              {code ? "Volver a verificar" : "Ejecutar verificación"}
            </button>
            {code?.status === "failed" && (
              <button
                className="btn-outline"
                disabled={waiting}
                onClick={() => void send({ action: "repair" })}
              >
                Pedir corrección
              </button>
            )}
          </div>
        </>
      )}
      {code?.status === "verified" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send({ action: "prepare", target, title, body });
          }}
        >
          <h3>Preparar entrega local</h3>
          {!pr && (
            <label>
              Rama de destino
              <input
                required
                maxLength={200}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            </label>
          )}
          <label>
            {pr ? "Título del commit" : "Título del commit y del PR"}
            <input
              required
              maxLength={150}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          {!pr && (
            <label>
              Descripción del PR
              <textarea
                required
                maxLength={8000}
                rows={6}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
          )}
          <small>
            Se creará un commit en una rama local nueva. Podrás revisar todo antes de enviar a
            GitHub.
          </small>
          <button disabled={waiting} className="btn-primary">
            {pr ? "Preparar corrección" : "Preparar commit y PR"}
          </button>
        </form>
      )}
      {draft && (
        <>
          <div className="ms-path mono">
            <strong>{draft.repo}</strong>
            <br />
            {draft.branch} → {draft.target}
            <br />
            {draft.commit}
          </div>
          <strong>{draft.title}</strong>
          <p>{draft.body}</p>
          {draft.url && (
            <a href={draft.url} target="_blank" rel="noopener noreferrer">
              {draft.url}
            </a>
          )}
          {draft.pushed && !draft.url && <p>La rama ya se envió. Falta confirmar el PR.</p>}
          {code?.status === "pending" && (
            <>
              <label className="ms-consent">
                <input
                  type="checkbox"
                  checked={approval === draft.approvalId}
                  disabled={!groupReady}
                  onChange={(e) => setApproval(e.target.checked ? draft.approvalId : "")}
                />
                {draft.updatePr
                  ? `Autorizo subir este commit a ${draft.target} para actualizar el PR #${draft.updatePr} de ${draft.repo}. No se hará merge.`
                  : `Autorizo enviar este commit y crear un PR en borrador en ${draft.repo}. No se hará merge.`}
              </label>
              <div className="ms-line">
                <button
                  disabled={waiting}
                  className="btn-outline"
                  onClick={() =>
                    void send({
                      action: "reject",
                      commit: draft.commit,
                      approvalId: draft.approvalId,
                    })
                  }
                >
                  Rechazar
                </button>
                <button
                  disabled={waiting || !groupReady || approval !== draft.approvalId}
                  className="btn-primary"
                  onClick={() =>
                    void send({ action: "publish", commit: draft.commit, approvalId: approval })
                  }
                >
                  {draft.updatePr ? "Actualizar PR en GitHub" : "Publicar en GitHub"}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
