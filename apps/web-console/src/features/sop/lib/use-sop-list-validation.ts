import { useCallback, useEffect, useState } from "react";
import type { WorkflowDraft, WorkflowDraftValidation } from "@orbit/workflow-core";
import { fetchSopValidations } from "../../../api/index";
import { getErrorMessage } from "../../../lib/errors/error-factory";

/** 列表只展示服务端对同一 revision 的校验；离开列表后丢弃迟到响应。 */
export function useSopListValidation(active: boolean, drafts: WorkflowDraft[]) {
  const [items, setItems] = useState<WorkflowDraftValidation[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    setState("loading");
    setMessage("");
    void fetchSopValidations().then((next) => {
      if (disposed) return;
      setItems(next); setState("ready");
    }).catch((error) => {
      if (disposed) return;
      setState("error"); setMessage(getErrorMessage(error));
    });
    return () => { disposed = true; };
  }, [active, drafts, reload]);

  return { items, state, message, refresh };
}
