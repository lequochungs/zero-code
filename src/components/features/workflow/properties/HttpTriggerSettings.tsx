import { useEffect, useState } from "react";

export function HttpTriggerSettings({
  workflowId,
  dirty,
}: {
  workflowId: string;
  dirty: boolean;
}) {
  const id = encodeURIComponent(workflowId);
  const endpoint = `/api/workflows/${id}/http-token`;
  const [status, setStatus] = useState<{
    configured: boolean;
    active: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (dirty) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(endpoint, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load token status.");
        const data = await response.json();
        if (!controller.signal.aborted) {
          setStatus(data);
          setError("");
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(String(failure));
      }
    })();
    return () => controller.abort();
  }, [dirty, endpoint]);

  async function changeToken(method: "POST" | "DELETE") {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const response = await fetch(endpoint, {
        method,
        ...(method === "POST"
          ? { headers: { "Content-Type": "application/json" }, body: "null" }
          : {}),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || "Could not update the workflow token.");
      }
      const active = method === "POST";
      setToken(active ? (await response.json()).token : "");
      setStatus((previous) => ({ configured: !!previous?.configured, active }));
      setNotice(active ? "New token created." : "Token revoked.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="min-w-0 space-y-2 rounded border border-neutral-800 p-2 text-xs">
      <legend className="px-1 font-medium text-neutral-300">HTTP access</legend>
      <code className="block break-all text-sky-300">
        POST /hooks/http/{id}
      </code>
      <p className="text-neutral-400">
        Send a JSON object with <code>Authorization: Bearer &lt;token&gt;</code>
        . The workflow reads it through <code>trigger.data</code>.
      </p>
      {dirty || status?.configured === false ? (
        <p>Save the workflow to enable token management for this trigger.</p>
      ) : (
        status && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              className="rounded border border-neutral-700 px-2 py-1.5 hover:bg-neutral-800 disabled:opacity-50"
              onClick={() => void changeToken("POST")}
            >
              {status.active ? "Rotate token" : "Create token"}
            </button>
            {status.active && (
              <button
                type="button"
                disabled={busy}
                className="rounded border border-rose-500/30 px-2 py-1.5 text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"
                onClick={() => void changeToken("DELETE")}
              >
                Revoke token
              </button>
            )}
          </div>
        )
      )}
      {status?.active && (
        <p className="text-neutral-400">
          Rotating or revoking a token cuts off access to runs created with it.
        </p>
      )}
      {token && (
        <div className="space-y-1">
          <p>Copy this token now. Keep it on the calling server.</p>
          <code className="block select-all break-all rounded bg-neutral-950 p-2 text-neutral-100">
            {token}
          </code>
          <button
            type="button"
            className="rounded border border-neutral-700 px-2 py-1.5 hover:bg-neutral-800"
            onClick={() => setToken("")}
          >
            Hide token
          </button>
        </div>
      )}
      <p role="status" className="text-emerald-300">
        {notice}
      </p>
      {error && (
        <p role="alert" className="text-rose-400">
          {error}
        </p>
      )}
    </fieldset>
  );
}
