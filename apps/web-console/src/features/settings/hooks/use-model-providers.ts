import { useEffect, useState } from "react";
import { fetchModelProviders, type ModelProviderSummary } from "../../../api/model-connections";

/** 加载框架接入目录，失败显式展示；重试和卸载后不接收旧请求结果。 */
export function useModelProviders() {
  const [providers, setProviders] = useState<ModelProviderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void fetchModelProviders().then((items) => {
      if (active) setProviders(items);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : "供应商目录加载失败。");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [revision]);
  return { providers, loading, error, retry: () => setRevision((current) => current + 1) };
}
