import { useEffect, useState } from "react";
import { api } from "./api";
import { basisLabel } from "./energyBasis";
import type { Result, Run } from "./types";

type Comparison = { basis: string; mixed: boolean; results: Record<string, Partial<Result>>; unmatched: Record<string, string> };
export type CommonBasis = {
  /** 모델이 섞여 있어 공통 기준으로 바꿔 보여 주는 중인가 */
  mixed: boolean;
  loading: boolean;
  error: string;
  /** 공통 기준으로 바꾼 결과. 맞출 수 없는 결과는 그대로 둔다. */
  align: (run: Run) => Run;
  /** 공통 기준으로 맞추지 못한 이유(run id별) */
  unmatched: Record<string, string>;
};

/** 발전량 모델이 다르면 B/C를 바로 비교할 수 없다. 서버가 같은 v8 기준으로 다시 계산한 값을 받아 비교에만 쓴다. */
export function useCommonBasis(projectId: string, runs: Run[]): CommonBasis {
  const mixed = new Set(runs.map((run) => run.result?.energy_basis)).size > 1;
  const key = mixed ? `${projectId}:${runs.map((run) => run.id).sort().join(",")}` : "";
  const [loaded, setLoaded] = useState<{ key: string; data?: Comparison; error?: string } | null>(null);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const [project, ids] = key.split(":");
    void api<Comparison>(`/projects/${project}/comparison`, {
      method: "POST", signal: controller.signal, body: JSON.stringify({ run_ids: ids.split(",") }),
    }).then((data) => { if (!controller.signal.aborted) setLoaded({ key, data }); })
      .catch((reason) => { if (!controller.signal.aborted) setLoaded({ key, error: reason instanceof Error ? reason.message : "" }); });
    return () => controller.abort();
  }, [key]);
  const current = key && loaded?.key === key ? loaded : null;
  const results = current?.data?.results ?? {};
  const pending = Object.fromEntries(runs.map((run) => [run.id, "같은 기준으로 계산하지 못했습니다."]));
  return {
    mixed,
    loading: mixed && !current,
    error: current?.error ?? "",
    unmatched: !mixed ? {} : current?.data?.unmatched ?? pending,
    align: (run) => {
      const change = mixed && run.result ? results[run.id] : undefined;
      if (!change) return run;
      return { ...run, result: { ...run.result!, ...change },
        ...(run.result!.energy_basis !== change.energy_basis && { alignedFrom: basisLabel(run.result!) }) };
    },
  };
}
