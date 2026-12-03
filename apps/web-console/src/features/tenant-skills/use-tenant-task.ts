import { useCallback, useEffect, useRef, useState } from "react";
import { ApiRequestError } from "../../api/client";
import { getErrorMessage } from "../../lib/errors/error-factory";

/** 限制单页请求生命周期；卸载时中止，身份失效统一交回认证门禁。 */
export function useTenantTask(onSessionInvalid: () => void) {
  const alive = useRef(false);
  const controllers = useRef(new Set<AbortController>());
  const writing = useRef<AbortController>();
  const invalid = useRef(onSessionInvalid); invalid.current = onSessionInvalid;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; writing.current = undefined; for (const controller of controllers.current) controller.abort(); controllers.current.clear(); };
  }, []);
  const run = useCallback(async (operation: (signal: AbortSignal) => Promise<void>, write = false) => {
    if (!alive.current || write && writing.current) return;
    const controller = new AbortController();
    if (write) { writing.current = controller; setBusy(true); }
    controllers.current.add(controller); setError("");
    try { await operation(controller.signal); }
    catch (reason) {
      if (alive.current && !controller.signal.aborted) {
        if (reason instanceof ApiRequestError && (reason.status === 401 || reason.code === "ORGANIZATION_CONTEXT_CHANGED")) invalid.current();
        else setError(getErrorMessage(reason));
      }
    } finally {
      controllers.current.delete(controller);
      if (write && writing.current === controller) { writing.current = undefined; if (alive.current) setBusy(false); }
    }
  }, []);
  return { run, busy, error, setError };
}
