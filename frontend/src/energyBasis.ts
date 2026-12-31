import type { Result, Run } from "./types";

/**
 * The range behind the energy used for the business case, if any.
 * `p10` is always the low end and `p90` the high end; `name` says what the range means.
 */
export function energyBand(result: Result) {
  const v = result.team_v8;
  if (result.energy_basis === "v8" && v && v.annual_conservative_kwh != null && v.annual_optimistic_kwh != null) {
    return { p10: v.annual_conservative_kwh as number, p90: v.annual_optimistic_kwh as number, basis: v.range_basis,
             source: v.model_error_pct == null ? "과거 관측소 기상 · 모델 오차 미포함(다시 분석하면 반영)" : "과거 관측소 기상 + 모델 오차",
             outdated: v.model_error_pct == null, name: "보수적·낙관적 예상 발전량", low: "보수적 예상 P90" };
  }
  if (result.energy_basis === "team" && result.team_model) {
    const t = result.team_model;
    return { p10: t.annual_p10_kwh, p90: t.annual_p90_kwh, basis: t.band_basis, source: "팀 실측 보정식 검증",
             name: "P10–P90", low: "검증 하한 P10" };
  }
  if (result.energy_basis === "calibrated" && result.calibration) {
    const c = result.calibration;
    return { p10: c.annual_p10_kwh, p90: c.annual_p90_kwh, basis: c.band_basis, source: "K-water 운영실적 검증",
             name: "P10–P90", low: "검증 하한 P10" };
  }
  return null;
}

const NO_STRUCTURE = "구조물비가 0원입니다. 지상·지붕 설치에도 구조물이 필요하므로 실제 B/C는 이보다 낮습니다. 4단계에서 견적 단가를 입력하고 다시 분석하세요.";
/** 0원으로 남은 비용 안내. 이 안내가 생기기 전에 저장한 결과도 구조물비는 확인한다. */
export function costGaps(run: Run): string[] {
  const steps = run.result!.steps;
  if (steps.costs.gaps) return steps.costs.gaps;
  const type = steps.site.site_type;
  return (type === "land" || type === "building") && !Number(run.snapshot?.design?.costs?.structure_per_kw) ? [NO_STRUCTURE] : [];
}

/** 새 지상·건축물 설계의 구조물비 기본값(백엔드 STRUCTURE_PER_KW와 같은 값). */
const STRUCTURE_PER_KW = 150000;
const man = (won: number) => `${(won / 10000).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}만 원/kW`;
const structureCost = (run: Run) => Number(run.snapshot.design.costs.structure_per_kw) || 0;
const siteName = (run: Run) => run.snapshot.candidate.name;

/** 비교하는 결과들의 구조물비 조건이 다르거나 빠졌는지. 수상은 구조물 대신 부유체·계류장치를 쓰므로 제외한다. */
export function costMismatch(runs: Run[]): string[] {
  const completed = runs.filter((run) => run.result);
  const missing = completed.filter((run) => costGaps(run).some((text) => text.startsWith("구조물비")));
  const priced = completed.filter((run) => run.result!.steps.site.site_type !== "floating" && structureCost(run));
  const notes: string[] = [];
  if (missing.length) {
    // 공사비는 첫해에 한 번 들어가므로 비용의 현재가치에 그대로 더해진다.
    const estimates = missing.map((run) => {
      const { bc, pv_inflow, pv_outflow } = run.result!.economics;
      const after = pv_inflow / (pv_outflow + STRUCTURE_PER_KW * run.result!.capacity_dc_kw);
      return bc != null && Number.isFinite(after) ? `${siteName(run)} B/C ${bc.toFixed(2)} → 약 ${after.toFixed(2)}` : siteName(run);
    });
    notes.push(`구조물비가 0원인 결과가 있어 B/C가 실제보다 높게 나옵니다. ${man(STRUCTURE_PER_KW)}(가정)을 넣으면 ${[...new Set(estimates)].join(", ")}입니다.`
      + (priced.length ? ` 구조물비가 들어간 ${[...new Set(priced.map(siteName))].join(", ")}와(과) 그대로 비교하면 안 됩니다.` : "")
      + " 4단계에서 단가를 입력하고 다시 분석하세요.");
  }
  if (new Set(priced.map(structureCost)).size > 1)
    notes.push(`구조물비 단가가 서로 다릅니다: ${priced.map((run) => `${siteName(run)} ${man(structureCost(run))}`).join(", ")}. B/C 차이에 단가 차이가 섞여 있습니다.`);
  return notes;
}

/** 비교표의 구조물비 칸: 수상은 부유체와 계류장치. */
export function structureText(run: Run) {
  const { float_per_kw, mooring_per_kw } = run.snapshot.design.costs;
  if (run.result!.steps.site.site_type === "floating") return `${man((Number(float_per_kw) || 0) + (Number(mooring_per_kw) || 0))} (부유체·계류)`;
  return structureCost(run) ? man(structureCost(run)) : "0원 (빠짐)";
}

/** 그래프 범례·표 머리글: 설계 이름은 후보지마다 같은 경우가 많아 후보지 이름을 앞에 둔다. */
export function runLabels(runs: Run[]): string[] {
  const names = runs.map((run) => [run.snapshot?.candidate?.name, run.snapshot?.design?.name || run.design_id].filter(Boolean).join(" · "));
  return names.map((name, i) => (names.filter((other) => other === name).length > 1
    ? `${name} (${names.slice(0, i + 1).filter((other) => other === name).length})` : name));
}

/** v8이 쓴 관측소와 과거 기간. v8이 아니면 null (ERA5 장기 기상). `short`는 표의 좁은 칸용. */
export function v8Weather(result: Result, short = false): string | null {
  const v = result.team_v8;
  if (result.energy_basis !== "v8" || !v) return null;
  if (short) return `기상청 ${v.station.name} 관측소 · 과거 ${v.periods.length}개 기간`;
  const months = v.periods.flatMap((row) => row.period.split(" ~ ")).sort();
  return `기상청 ${v.station.name} 관측소(${v.station.distance_km.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}km) `
    + (months.length ? `과거 ${v.periods.length}개 기간(연속 12개월씩, ${months[0]}~${months.at(-1)})` : "같은 달 과거 관측 기상");
}

/** 미래 기상(과거 같은 달 기상)으로 예측할 때의 오차 %. 이 값이 없던 때 저장한 결과도 계수가 같아 같은 값을 쓴다. */
const FUTURE_WEATHER_WAPE = 16.67;
export const futureWeatherError = (v8: NonNullable<Result["team_v8"]>) => v8.validation.forecast_weather_wape_pct ?? FUTURE_WEATHER_WAPE;
/** 예전에 저장한 결과의 '검증 전' 문장을 지금 기록으로 바꾼다. */
export const currentNote = (text: string) =>
  text.replace(/미래 기상[^.]*검증 전입니다\./, `미래 기상으로 예측했을 때의 오차는 ${FUTURE_WEATHER_WAPE}%입니다(팀 검증 기록).`);

/** Short name of the energy basis shown next to annual energy. */
export function basisLabel(result: Result) {
  if (result.energy_basis === "v8") return "팀 v8 예측식";
  if (result.energy_basis === "team") return "팀 실측 보정식";
  if (result.energy_basis === "calibrated") return "운영실적 보정";
  return "물리 모델 단독";
}
