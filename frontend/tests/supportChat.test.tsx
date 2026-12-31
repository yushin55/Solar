import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SupportChat, { loadChats } from "../src/SupportChat";
import { api } from "../src/api";

vi.mock("../src/api", async importOriginal => ({ ...await importOriginal<typeof import("../src/api")>(), api: vi.fn() }));
afterEach(() => { cleanup(); vi.mocked(api).mockReset(); localStorage.clear(); });
const target = { projectId: "p", candidateId: "old-site", designId: "old-design",
  beforeApply: async () => {}, onApplied: vi.fn() };
const LABEL = "후보지·설계 파일, 설치 조건 문서 또는 계량 파일";

it("previews a CSV, sends only its summary, and keeps it available for follow-up questions", async () => {
  const props = { open: true, screen: "validation" as const, title: "실적 CSV 대조", target, onClose: vi.fn() };
  const chat = render(<SupportChat {...props} />);
  vi.mocked(api).mockResolvedValueOnce({ kind: "measurement", headers: ["timestamp", "value", "plant_id"], row_count: 1 })
    .mockResolvedValue({ answer: "열을 선택하세요.", source: "gemini" });
  fireEvent.change(screen.getByLabelText(LABEL), { target: {
    files: [new File(["timestamp,value,plant_id\n2026-01-01,1,private-identifier"], "실적.csv")],
  } });
  await screen.findByRole("button", { name: "첨부 취소" });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText("열을 선택하세요.");
  expect(vi.mocked(api).mock.calls[0][0]).toBe("/support/file-preview");
  expect(vi.mocked(api).mock.calls[1][1]?.body).not.toContain("private-identifier");
  chat.rerender(<SupportChat {...props} open={false} />);
  chat.rerender(<SupportChat {...props} />);
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "단위는요?" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  const payload = JSON.parse(String(vi.mocked(api).mock.calls[2][1]?.body));
  expect(payload.history[0].csv).toEqual({ headers: ["timestamp", "value", "plant_id"], row_count: 1 });
});

it("preserves a failed question for retry", async () => {
  render(<SupportChat open screen="start" title="시작" target={target} onClose={vi.fn()} />);
  vi.mocked(api).mockRejectedValueOnce(new Error("Failed to fetch"))
    .mockResolvedValueOnce({ answer: "기본 안내입니다.", source: "guide" });
  fireEvent.click(screen.getByRole("button", { name: "처음 시작할 때 어떤 파일이 필요한가요?" }));
  await screen.findByRole("alert");
  expect((screen.getByLabelText("챗봇 질문") as HTMLTextAreaElement).value).toContain("어떤 파일");
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText("기본 안내입니다.");
});

it("applies a single-row file on attachment and selects the saved design", async () => {
  const candidate = { id: "new-site", name: "남부" };
  const design = { id: "new-design", name: "지붕형", equipment: { capacity_mode: "capacity", target_capacity_kw: 80, module_power_w: 550 } };
  const values = { name: "남부", target_capacity_kw: "80" };
  vi.mocked(api).mockResolvedValueOnce({ kind: "sites", rows: [{ location: "CSV · 2행", values }] })
    .mockResolvedValueOnce({ kind: "applied", candidate, design });
  render(<SupportChat open screen="step1" title="후보지" target={target} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(LABEL), { target: { files: [new File(["..."], "조건.xlsx")] } });
  await waitFor(() => expect(target.onApplied).toHaveBeenCalledWith(candidate, design));
  expect(vi.mocked(api).mock.calls[1][0]).toBe("/projects/p/support/apply");
  expect(JSON.parse(String(vi.mocked(api).mock.calls[1][1]?.body))).toMatchObject({ values, candidate_id: "old-site" });
  expect(screen.getByText(/목표 용량 80 kW/)).toBeTruthy();
});

it("reads a document without a site, asks where to build, and analyzes at the place typed in the chat", async () => {
  target.onApplied.mockClear();
  const candidate = { id: "doc-site", name: "예당저수지" };
  const design = { id: "doc-design", name: "조건서 · 파일 설계", equipment: { capacity_mode: "capacity", target_capacity_kw: 1200, module_power_w: 640, tilt_mode: "manual", tilt: 12 } };
  const values = { site_type: "floating", target_capacity_kw: "1200", tilt: "12" };
  vi.mocked(api).mockResolvedValueOnce({ kind: "sites", source: "document", reader: "gemini", rows: [{
    location: "문서 · 1번 조건", values, summary: "설치장소 유형 floating · 설비용량(kW) 1200 · 경사각 12", evidence: "설비용량 1.2MW",
  }] }).mockResolvedValueOnce({ kind: "applied", candidate, design });
  render(<SupportChat open screen="step1" title="후보지" target={target} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(LABEL), { target: { files: [new File(["%PDF"], "조건서.pdf")] } });
  expect(await screen.findByText(/어느 부지에서 발전량과 사업성을 분석할까요/)).toBeTruthy();
  expect(screen.getByText(/문서에서 읽은 조건: 설치장소 유형 floating/)).toBeTruthy();
  expect(target.onApplied).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "예산군 예당저수지에 설치해줘" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await waitFor(() => expect(target.onApplied).toHaveBeenCalledWith(candidate, design, expect.objectContaining({ signal: expect.any(AbortSignal) })));
  expect(vi.mocked(api).mock.calls[1][0]).toBe("/projects/p/support/document");
  expect(JSON.parse(String(vi.mocked(api).mock.calls[1][1]?.body))).toMatchObject({ candidate_id: "", design_id: "",
    values, question: "예산군 예당저수지에 설치해줘" });
  expect(await screen.findByText(/‘예당저수지’ 후보지를 선택하고/)).toBeTruthy();
  expect(screen.queryByText("설치할 장소 이름이나 주소를 아래 입력창에 적어 보내세요.")).toBeNull();
});

it("applies a waiting document to the site picked on the map", async () => {
  const onApplied = vi.fn();
  const ensureSite = vi.fn(async () => ({ candidateId: "picked-site", designId: "picked-design" }));
  const candidate = { id: "picked-site", name: "옥상" };
  const design = { id: "d", name: "조건서 · 파일 설계", equipment: { capacity_mode: "area", module_power_w: 640, tilt_mode: "guideline" } };
  vi.mocked(api).mockResolvedValueOnce({ kind: "sites", source: "document", rows: [{ location: "문서 · 1번 조건", values: { tilt: "20" }, summary: "경사각 20" }] })
    .mockResolvedValueOnce({ kind: "applied", candidate, design });
  render(<SupportChat open screen="step1" title="후보지" target={{ ...target, onApplied, ensureSite }} onClose={vi.fn()}
    getView={() => [126.4, 36.3, 126.6, 36.5]} />);
  fireEvent.change(screen.getByLabelText(LABEL), { target: { files: [new File(["x"], "조건.docx")] } });
  fireEvent.click(await screen.findByRole("button", { name: "선택한 부지에 적용" }));
  await waitFor(() => expect(onApplied).toHaveBeenCalledWith(candidate, design, expect.objectContaining({ onProgress: expect.any(Function) })));
  const request = JSON.parse(String(vi.mocked(api).mock.calls[1][1]?.body));
  expect(request).toMatchObject({ candidate_id: "picked-site", design_id: "picked-design" });
  expect(request).not.toHaveProperty("view");
});

it("asks one question at a time and shows the computed feasibility after the analysis completes", async () => {
  let finish!: (result: unknown) => void;
  const completed = new Promise(resolve => { finish = resolve; });
  const onApplied = vi.fn(async (_candidate, _design, { onProgress }) => {
    onProgress("발전량과 사업성을 계산하고 있습니다.");
    return completed;
  });
  const filename = "태양광에너지_표준설계모델_가이드라인.pdf";
  const values = { name: "예당저수지", site_type: "floating", latitude: "36.6", longitude: "126.81" };
  const size = { key: "target_capacity_kw", label: "설비용량", message: "목표 설비용량은 몇 kW인가요?", choices: [] };
  const tilt = { key: "tilt", label: "경사각", message: "경사각은 몇 도인가요?", choices: [["가이드라인", "가이드라인 권장 경사각"]] };
  const candidate = { id: "site", name: "예당저수지" };
  const design = { id: "design", name: "파일 설계", equipment: { capacity_mode: "capacity", target_capacity_kw: 500, module_power_w: 450, tilt_mode: "guideline" } };
  vi.mocked(api).mockResolvedValueOnce({ kind: "reference", source: "document", rows: [], notes: "K-water 가이드라인을 확인했습니다." })
    .mockResolvedValueOnce({ kind: "questions", fields: [size, tilt], values })
    .mockResolvedValueOnce({ kind: "questions", fields: [tilt], values: { ...values, target_capacity_kw: "500" } })
    .mockResolvedValueOnce({ kind: "applied", candidate, design });
  render(<SupportChat open screen="step1" title="후보지" target={{ ...target, onApplied }} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(LABEL), { target: { files: [new File(["%PDF"], filename)] } });
  expect(await screen.findByText(/K-water 가이드라인을 확인했습니다/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "예당저수지 발전량과 사업성을 분석해줘" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText(/목표 설비용량은 몇 kW인가요/);
  expect(screen.queryByText(/경사각은 몇 도인가요/)).toBeNull();
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "500 kW" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await waitFor(() => expect(vi.mocked(api).mock.calls).toHaveLength(3));
  expect(JSON.parse(String(vi.mocked(api).mock.calls[2][1]?.body))).toMatchObject({ filename, values, question: "500 kW", missing: ["target_capacity_kw"] });
  expect(onApplied).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "가이드라인 권장 경사각" }));
  await screen.findByText("발전량과 사업성을 계산하고 있습니다.");
  expect(onApplied).toHaveBeenCalledExactlyOnceWith(candidate, design, expect.objectContaining({ onProgress: expect.any(Function) }));
  expect(JSON.parse(String(vi.mocked(api).mock.calls[3][1]?.body))).toMatchObject({ filename,
    values: { ...values, target_capacity_kw: "500", tilt: "가이드라인" }, missing: ["tilt"] });
  expect(screen.queryByText(/비용 대비 편익/)).toBeNull();
  await act(async () => finish({ status: "completed", snapshot: { design: { finance: { years: 20, discount_pct: 4.5 } } },
    result: { annual_kwh: 620000, capacity_dc_kw: 500, economics: { capex: 600000000, first_year_revenue: 93000000,
      bc: 1.14, npv: 84000000, irr_pct: 6.3, required_price_per_kwh: 136, effective_price_per_kwh: 150 } } }));
  expect((await screen.findByText(/연간 예상 발전량 620\.0 MWh/)).textContent).toContain("비용 대비 편익(B/C) 1.14");
  expect(loadChats("p")[0].exchanges.at(-1)?.answer).toContain("손익분기 판매단가 136.0원/kWh");
});

it("asks for a site and keeps going when asked to analyze without an attachment", async () => {
  const onApplied = vi.fn();
  vi.mocked(api).mockResolvedValueOnce({ answer: "어느 부지를 분석할까요?", source: "guide", analysis: { use_current: true } })
    .mockResolvedValueOnce({ kind: "questions", fields: [{ key: "location", label: "설치 위치", message: "어느 부지에서 분석할까요?", choices: [] }], values: {} })
    .mockResolvedValueOnce({ kind: "questions", fields: [{ key: "target_capacity_kw", label: "설비용량", message: "설비용량은 몇 kW인가요?", choices: [] }], values: {} });
  render(<SupportChat open screen="step1" title="후보지" target={{ ...target, candidateId: "", onApplied }} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "사업성 예측까지 해줘" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText(/어느 부지에서 분석할까요/);
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "예산군 예당저수지" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText("설비용량은 몇 kW인가요?");
  expect(vi.mocked(api).mock.calls[2][0]).toBe("/projects/p/support/document");
  expect(JSON.parse(String(vi.mocked(api).mock.calls[2][1]?.body))).toMatchObject({ question: "예산군 예당저수지", missing: ["location"] });
});

it("saves the design the chatbot chose on the site picked on the map and reports it", async () => {
  const onApplied = vi.fn();
  const ensureSite = vi.fn(async () => ({ candidateId: "picked-site", designId: "picked-design" }));
  const candidate = { id: "picked-site", name: "대원콤비프라자" };
  const design = { id: "chat-design", name: "챗봇 추천안" };
  vi.mocked(api).mockResolvedValueOnce({ answer: "저장합니다.", source: "gemini", design: { mode: "recommend", values: {} } })
    .mockResolvedValueOnce({ kind: "applied", candidate, design, summary: "경사각 30° (표 3-19) · 방위각 180° 정남" });
  render(<SupportChat open screen="step1" title="후보지" target={{ ...target, onApplied, ensureSite }} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "알아서 괜찮은 조건으로 설정해줘" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await waitFor(() => expect(onApplied).toHaveBeenCalledWith(candidate, design, expect.objectContaining({ onProgress: expect.any(Function) })));
  expect(vi.mocked(api).mock.calls[1][0]).toBe("/projects/p/support/design");
  expect(JSON.parse(String(vi.mocked(api).mock.calls[1][1]?.body)))
    .toEqual({ candidate_id: "picked-site", design_id: "picked-design", mode: "recommend", values: {} });
  expect(await screen.findByText(/경사각 30° \(표 3-19\)/)).toBeTruthy();
  expect(screen.getByText("설계 조건 설정")).toBeTruthy();
});

it("explains when there is no site for the chatbot's design", async () => {
  vi.mocked(api).mockResolvedValueOnce({ answer: "저장합니다.", source: "guide", design: { mode: "recommend", values: {} } });
  render(<SupportChat open screen="step1" title="후보지" target={{ ...target, ensureSite: async () => null }} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "알아서 설정해줘" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  expect(await screen.findByText(/부지가 아직 없습니다/)).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(1);
});

it("rejects unsupported attachments before uploading", async () => {
  render(<SupportChat open screen="step1" title="후보지" target={target} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(LABEL), { target: { files: [new File(["x"], "사진.png")] } });
  expect((await screen.findByRole("alert")).textContent).toContain("PDF·한글·워드");
  expect(api).not.toHaveBeenCalled();
});

it("moves the map to a place the chatbot found and lets the user pick another result", async () => {
  const places = [
    { id: "a", label: "한신아파트 · 안양시 만안구", latitude: 37.39, longitude: 126.91, bbox: [126.9, 37.38, 126.92, 37.4], source: "kakao", kind: "place" },
    { id: "b", label: "한신아파트 · 다른 동", latitude: 37.4, longitude: 126.92, bbox: [126.91, 37.39, 126.93, 37.41], source: "kakao", kind: "place" },
  ];
  vi.mocked(api).mockResolvedValueOnce({ answer: "지도를 옮깁니다.", source: "gemini",
    place: { query: "박달2동 한신아파트", results: places, warning: null } });
  const onPlace = vi.fn().mockReturnValue(null);
  render(<SupportChat open screen="step1" title="후보지" target={target} onClose={vi.fn()} onPlace={onPlace} />);
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "박달2동 한신아파트 찾아줘" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText("지도를 옮깁니다.");
  expect(onPlace).toHaveBeenCalledWith(places[0]);
  expect(screen.getByRole("button", { name: "한신아파트 · 안양시 만안구" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "한신아파트 · 다른 동" }));
  expect(onPlace).toHaveBeenLastCalledWith(places[1]);
  expect(screen.getByRole("button", { name: "한신아파트 · 다른 동" }).getAttribute("aria-pressed")).toBe("true");
});

it("keeps conversations per project so they can be continued, reopened, or deleted", async () => {
  const props = { open: true, screen: "start" as const, title: "시작", target, onClose: vi.fn() };
  vi.mocked(api).mockResolvedValueOnce({ answer: "첫 답변입니다.", source: "gemini" })
    .mockResolvedValueOnce({ answer: "이어진 답변입니다.", source: "gemini" })
    .mockResolvedValueOnce({ answer: "새 대화 답변입니다.", source: "gemini" });
  const first = render(<SupportChat {...props} />);
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "첫 질문" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText("첫 답변입니다.");
  first.unmount();

  // Reopening the app continues the latest conversation, and its turns go to the model as history.
  render(<SupportChat {...props} />);
  expect(screen.getByText("첫 답변입니다.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "이어서 질문" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText("이어진 답변입니다.");
  expect(JSON.parse(String(vi.mocked(api).mock.calls[1][1]?.body)).history[0].question).toBe("첫 질문");

  fireEvent.click(screen.getByRole("button", { name: "새 대화" }));
  expect(screen.queryByText("첫 답변입니다.")).toBeNull();
  fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "다른 주제" } });
  fireEvent.click(screen.getByRole("button", { name: "보내기" }));
  await screen.findByText("새 대화 답변입니다.");
  expect(loadChats("p").map(chat => chat.title)).toEqual(["다른 주제", "첫 질문"]);
  expect(loadChats("other")).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "이전 대화" }));
  fireEvent.click(screen.getByText("첫 질문"));
  expect(screen.getByText("이어진 답변입니다.")).toBeTruthy();
  expect(screen.queryByText("새 대화 답변입니다.")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "이전 대화" }));
  fireEvent.click(screen.getByRole("button", { name: "‘다른 주제’ 대화 삭제" }));
  expect(loadChats("p").map(chat => chat.title)).toEqual(["첫 질문"]);
});

it("tells the chatbot which site is open, preferring one just picked on the map", async () => {
  const picked = { name: "운동장", latitude: 37.26, longitude: 127.03, site_type: "land" as const,
    geometry: { type: "Polygon" as const, coordinates: [[[127, 37], [127.1, 37], [127.1, 37.1], [127, 37]] as [number, number][]] } };
  let site: typeof picked | null = null;
  render(<SupportChat open screen="step6" title="" target={{ ...target, pickedSite: () => site }} onClose={vi.fn()} />);
  vi.mocked(api).mockResolvedValue({ answer: "확인된 위험입니다.", source: "site" });
  const ask = async (count: number) => {
    fireEvent.change(screen.getByLabelText("챗봇 질문"), { target: { value: "이 후보지 위험은?" } });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(screen.getAllByText("열린 후보지 검토").length).toBe(count));
    return JSON.parse(String(vi.mocked(api).mock.calls[count - 1][1]?.body));
  };
  expect(await ask(1)).toMatchObject({ candidate_id: "old-site", design_id: "old-design" });
  site = picked;
  const second = await ask(2);
  expect(second.site).toEqual(picked);
  expect(second.candidate_id).toBeUndefined();
});
