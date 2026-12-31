import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { useCommonBasis } from "../src/commonBasis";
import { designInputSignature, rankCandidates } from "../src/mapData";
import type { Candidate, Design, Result, Run } from "../src/types";

vi.mock("../src/api", async importOriginal => ({ ...await importOriginal<typeof import("../src/api")>(), api: vi.fn() }));
afterEach(() => { cleanup(); vi.mocked(api).mockReset(); });

const site = (id: string) => ({ id, project_id: "p", name: id, latitude: 37.26, longitude: 127.03, geometry: null, exclusions: [],
  grid_point: null, cable_distance_m: null, water_depth_m: null, water_level_m: null }) as Candidate;
const design = (id: string) => ({ id: `d-${id}`, project_id: "p", candidate_id: id, name: id, equipment: {}, costs: {}, finance: {} }) as unknown as Design;
const run = (id: string, basis: string, bc: number) => ({ id: `r-${id}`, design_id: `d-${id}`, project_id: "p", status: "completed",
  created_at: "2026-12-01", error: null, snapshot: { candidate: site(id), design: design(id) },
  result: { energy_basis: basis, annual_kwh: 1000, economics: { bc, npv: bc - 1 } } }) as unknown as Run;
const runs = [run("a", "physics", 1.03), run("b", "v8", 0.94)];
const rank = (common: ReturnType<typeof useCommonBasis>) =>
  rankCandidates([site("a"), site("b")], [design("a"), design("b")], runs, common).map((r) => [r.candidate.id, r.rank]);

describe("common comparison basis", () => {
  it("re-ranks sites on v8 when their energy models differ", async () => {
    vi.mocked(api).mockResolvedValue({ basis: "v8", mixed: true, unmatched: {}, results: {
      "r-a": { energy_basis: "v8", annual_kwh: 835, economics: { bc: 0.86, npv: -0.14 } },
      "r-b": { energy_basis: "v8", annual_kwh: 1000, economics: { bc: 0.94, npv: -0.06 } } } });
    const { result } = renderHook(() => useCommonBasis("p", runs));
    expect(rank(result.current)).toEqual([["a", null], ["b", null]]); // 맞추기 전에는 순위를 매기지 않는다
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(JSON.parse(String(vi.mocked(api).mock.calls[0][1]?.body))).toEqual({ run_ids: ["r-a", "r-b"] });
    const aligned = result.current.align(runs[0]);
    expect(aligned.result!.economics.bc).toBe(0.86);
    expect(aligned.alignedFrom).toBe("물리 모델 단독");
    expect(result.current.align(runs[1]).alignedFrom).toBeUndefined();
    expect(runs[0].result!.economics.bc).toBe(1.03);
    expect(rank(result.current)).toEqual([["b", 1], ["a", 2]]);
  });

  it("leaves a site that cannot be aligned out of the ranking", async () => {
    vi.mocked(api).mockResolvedValue({ basis: "v8", mixed: true, unmatched: { "r-a": "물리 모델로만 검토합니다." }, results: {
      "r-b": { energy_basis: "v8", economics: { bc: 0.94, npv: -0.06 } } } });
    const { result } = renderHook(() => useCommonBasis("p", runs));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(rank(result.current)).toEqual([["b", 1], ["a", null]]);
  });

  it("does not ask the server when every result uses the same model", () => {
    const same = [run("a", "v8", 1), run("b", "v8", 2)];
    const { result } = renderHook(() => useCommonBasis("p", same));
    expect(api).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ mixed: false, loading: false, unmatched: {} });
  });
});

it("does not mark results saved before the land cost fields as changed", () => {
  const saved = design("a");
  const now = { ...saved, costs: { land_cost: 0, annual_rent: 0 } } as Design;
  expect(designInputSignature(now)).toBe(designInputSignature(saved));
  expect(designInputSignature({ ...now, costs: { ...now.costs, annual_rent: 1 } })).not.toBe(designInputSignature(saved));
});

describe("comparison labels and conditions", () => {
  const priced = (id: string, structure: number, type = "land", basis = "v8") => ({ ...run(id, basis, 0.94),
    snapshot: { candidate: site(id), design: { ...design(id), name: "지도 선택 기본안", costs: { structure_per_kw: structure, float_per_kw: 400000, mooring_per_kw: 100000 } } },
    result: { energy_basis: basis, capacity_dc_kw: 100, steps: { site: { site_type: type }, costs: {} },
      economics: { bc: 0.94, pv_inflow: 235e6, pv_outflow: 250e6 } } }) as unknown as Run;

  it("warns when a compared site has no structure cost and shows what adding it does", async () => {
    const { costMismatch, structureText } = await import("../src/energyBasis");
    const [note] = costMismatch([priced("운동장", 0), priced("홈플러스", 150000, "building"), priced("저수지", 0, "floating")]);
    expect(note).toContain("운동장 B/C 0.94 → 약 0.89"); // 235 / (250 + 15)
    expect(note).toContain("홈플러스와(과) 그대로 비교하면 안 됩니다");
    expect(note).not.toContain("저수지");
    expect(structureText(priced("운동장", 0))).toBe("0원 (빠짐)");
    expect(structureText(priced("저수지", 0, "floating"))).toBe("50만 원/kW (부유체·계류)");
  });

  it("warns about different unit prices but not about equal ones", async () => {
    const { costMismatch } = await import("../src/energyBasis");
    expect(costMismatch([priced("a", 150000), priced("b", 200000)])[0]).toContain("a 15만 원/kW, b 20만 원/kW");
    expect(costMismatch([priced("a", 150000), priced("b", 150000)])).toEqual([]);
  });

  it("puts the site name in the chart legend", async () => {
    const { runLabels } = await import("../src/energyBasis");
    expect(runLabels([priced("운동장", 0), priced("홈플러스", 0), priced("홈플러스", 0)]))
      .toEqual(["운동장 · 지도 선택 기본안", "홈플러스 · 지도 선택 기본안 (1)", "홈플러스 · 지도 선택 기본안 (2)"]);
  });

  it("names the station and past periods behind a v8 result instead of 30-year weather", async () => {
    const { v8Weather } = await import("../src/energyBasis");
    const v8 = { energy_basis: "v8", team_v8: { station: { name: "수원", distance_km: 3.21 },
      periods: [{ period: "2024-12 ~ 2025-11", energy_kwh: 1 }, { period: "2015-12 ~ 2016-11", energy_kwh: 1 }] } } as unknown as Result;
    expect(v8Weather(v8)).toBe("기상청 수원 관측소(3.2km) 과거 2개 기간(연속 12개월씩, 2015-12~2025-11)");
    expect(v8Weather({ ...v8, energy_basis: "physics" } as Result)).toBeNull();
  });
});

it("warns about a zero structure cost and an old range without model error", async () => {
  const { costGaps, energyBand } = await import("../src/energyBasis");
  const old = { ...run("a", "v8", 1), result: { energy_basis: "v8", steps: { site: { site_type: "land" }, costs: {} },
    team_v8: { annual_conservative_kwh: 1, annual_optimistic_kwh: 2, range_basis: "" } } } as unknown as Run;
  expect(costGaps(old)[0]).toContain("구조물비가 0원");
  expect(energyBand(old.result as Result)!.source).toContain("모델 오차 미포함");
});
