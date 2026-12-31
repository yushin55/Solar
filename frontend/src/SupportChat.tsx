import { useEffect, useRef, useState } from "react";
import { History, MapPin, MessageCircle, Paperclip, Send, SquarePen, Trash2, X } from "lucide-react";
import { api, num } from "./api";
import type { GuideKey } from "./Guide";
import ChatAttachment, { equipmentSummary } from "./ChatAttachment";
import type { AppliedDesign, CsvSummary, DocumentPreview, ImportField, ImportTarget } from "./ChatAttachment";
import type { SearchLocation } from "./MapSearch";
import type { Candidate, Design, Run } from "./types";

type PlaceSearch = { query: string; results: SearchLocation[]; warning: string | null };
type DesignAsk = { mode: "recommend" | "change"; values: Record<string, string> };
type Reply = { answer: string; source: "gemini" | "guide" | "site"; place?: PlaceSearch; design?: DesignAsk; analysis?: { use_current: boolean } };
type Question = { screen: GuideKey; question: string; csv?: CsvSummary };
type AnalysisAnswer = { answer: string; analyzed?: boolean };
type Exchange = Question & AnalysisAnswer & { source: Reply["source"] | "action"; filename?: string; place?: PlaceSearch; shown?: string; designed?: boolean };
type Conversation = { id: string; title: string; updated_at: string; exchanges: Exchange[] };
type AnalysisTask = {
  filename?: string; rows: DocumentPreview["rows"]; index: number | null;
  values: Record<string, string>; fields: ImportField[]; places?: SearchLocation[];
  site?: { candidateId: string; designId: string }; chosenId?: string;
};
type AnalysisInputsReply = AppliedDesign | { kind: "questions"; fields: ImportField[]; values: Record<string, string>; places?: SearchLocation[] };
type AnalysisChoice = { current: true } | { place: SearchLocation } | { key: string; value: string };
const STORE = "solartech.chat.";
const MAX_CHATS = 30;
const MAX_TURNS = 100;

/** Conversations kept in this browser, newest first, one list per project. */
export function loadChats(project: string): Conversation[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE + (project || "none")) || "[]");
    return Array.isArray(raw) ? raw.filter((c): c is Conversation => !!c && typeof c.id === "string"
      && typeof c.title === "string" && Array.isArray(c.exchanges)) : [];
  } catch {
    return [];
  }
}

function saveChats(project: string, chats: Conversation[]) {
  try {
    localStorage.setItem(STORE + (project || "none"), JSON.stringify(chats.slice(0, MAX_CHATS)));
  } catch {
    // Storage full or blocked: the conversation still works for this visit.
  }
}

const newId = () => `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const when = (iso: string) => new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const prompts = ["선택한 부지의 사업성을 분석해줘", "처음 시작할 때 어떤 파일이 필요한가요?", "규제요인의 입지 판정은 어떻게 보나요?"];

function analysisSummary(run: Run, candidate: Candidate, design: Design): string | null {
  if (run.status !== "completed" || !run.result) return null;
  const result = run.result;
  const e = result.economics;
  const finance = run.snapshot.design.finance;
  const discount = typeof finance.discount_pct === "number" ? finance.discount_pct : null;
  const money = (amount: number) => `${num(amount / 100_000_000, 2)}억 원`;
  const conclusion = e.bc == null ? "B/C를 산정할 수 없습니다."
    : e.bc >= 1 ? "현재 가정에서 할인한 편익이 비용 이상입니다." : "현재 가정에서 할인한 편익이 비용보다 작습니다.";
  return [
    `‘${candidate.name}’의 발전량·사업성 분석이 끝났습니다.`,
    `연간 예상 발전량 ${num(result.annual_kwh / 1000, 1)} MWh · 설치용량 ${num(result.capacity_dc_kw, 1)} kWp`,
    `초기 투자비 ${money(e.capex)} · 첫해 예상 수익 ${money(e.first_year_revenue)}`,
    `비용 대비 편익(B/C) ${num(e.bc, 2)} · 순현재가치(NPV) ${money(e.npv)} · 내부수익률(IRR) ${e.irr_pct == null ? "산정 불가" : `${num(e.irr_pct, 1)}%`}`,
    `손익분기 판매단가 ${e.required_price_per_kwh == null ? "산정 불가" : `${num(e.required_price_per_kwh, 1)}원/kWh`}`,
    `‘${design.name}’ 기준으로 사업기간 ${finance.years}년, 할인율 ${num(discount, 1)}%, 적용 판매단가 ${num(e.effective_price_per_kwh, 1)}원/kWh를 사용했습니다. ${conclusion}`,
  ].join("\n");
}

function documentRow(row: DocumentPreview["rows"][number]) {
  const details = [row.summary && `문서에서 읽은 조건: ${row.summary}`, row.evidence && `근거: “${row.evidence}”`].filter(Boolean);
  const hasLocation = row.values.address || row.values.name || (row.values.latitude && row.values.longitude);
  return [...details, hasLocation ? "이 조건으로 발전량과 사업성을 분석할까요?"
    : "어느 부지에서 발전량과 사업성을 분석할까요? 장소 이름, 주소 또는 위도·경도로 답해 주세요."].join("\n");
}

export default function SupportChat({ open: panelOpen, screen, title, target, onClose, onPlace, getView }: {
  open: boolean; screen: GuideKey; title: string; target: ImportTarget; onClose: () => void;
  /** Moves the step-1 map to the location; returns a message when it cannot. */
  onPlace?: (location: SearchLocation) => string | null;
  /** The step-1 map rectangle last shown, used to find places by name. */
  getView?: () => [number, number, number, number] | null;
}) {
  const project = target.projectId;
  const [exchanges, setExchanges] = useState<Exchange[]>(() => loadChats(project)[0]?.exchanges ?? []);
  const [chatId, setChatId] = useState(() => loadChats(project)[0]?.id ?? newId());
  const [history, setHistory] = useState<Conversation[] | null>(null);
  const exchangesRef = useRef(exchanges);
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<{name: string; csv: CsvSummary} | null>(null);
  const [importing, setImporting] = useState(false);
  const [analysisTask, setAnalysisTask] = useState<AnalysisTask | null>(null);
  const [pending, setPending] = useState<{ question: string; filename?: string; progress?: string } | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);
  // Another project has its own conversations: continue its latest one.
  const loadedProject = useRef(project);
  useEffect(() => {
    if (loadedProject.current === project) return;
    loadedProject.current = project;
    open(loadChats(project)[0] ?? null);
  }, [project]);
  function update(change: (items: Exchange[]) => Exchange[]) {
    const next = change(exchangesRef.current);
    exchangesRef.current = next;
    setExchanges(next);
    const first = next[0];
    if (first) saveChats(project, [{ id: chatId, title: (first.filename ? `${first.question} · ${first.filename}` : first.question).slice(0, 80),
      updated_at: new Date().toISOString(), exchanges: next.slice(-MAX_TURNS) },
    ...loadChats(project).filter(chat => chat.id !== chatId)]);
  }

  /** Shows a saved conversation, or a new empty one. */
  function open(chat: Conversation | null) {
    active.current?.abort();
    active.current = null;
    setPending(null);
    setError("");
    setFile(null);
    setAnalysisTask(null);
    setDraft("");
    setHistory(null);
    setChatId(chat?.id ?? newId());
    exchangesRef.current = chat?.exchanges ?? [];
    setExchanges(exchangesRef.current);
  }

  function remove(id: string) {
    const rest = loadChats(project).filter(chat => chat.id !== id);
    saveChats(project, rest);
    setHistory(rest);
    if (id === chatId) { open(null); setHistory(rest); }
  }
  useEffect(() => {
    if (!panelOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    input.current?.focus({ preventScroll: true });
    return () => opener?.focus({ preventScroll: true });
  }, [panelOpen]);
  useEffect(() => {
    if (panelOpen && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [panelOpen, exchanges, pending, error, history]);

  async function showAnalysis(candidate: Candidate, design: Design, summary: string, signal: AbortSignal): Promise<AnalysisAnswer> {
    try {
      const run = await target.onApplied(candidate, design, { signal, onProgress: progress => {
        if (!signal.aborted) setPending(current => current && { ...current, progress });
      } });
      const result = run && analysisSummary(run, candidate, design);
      if (result) return { answer: `${result}\n\n${summary}`, analyzed: true };
      return { answer: `${summary}\n분석을 완료하지 못했습니다. ${run?.error || "완료된 결과를 받지 못했습니다."}` };
    } catch (reason) {
      if (signal.aborted) return { answer: "" };
      return { answer: `${summary}\n분석 결과를 가져오지 못했습니다. ${reason instanceof Error ? reason.message : ""}`.trim() };
    }
  }

  async function applyDesign(ask: DesignAsk, signal: AbortSignal): Promise<AnalysisAnswer> {
    if (!target.projectId) return { answer: "어느 프로젝트에서 분석할까요? 프로젝트를 열고 다시 요청해 주세요." };
    try {
      await target.beforeApply();
      const site = target.ensureSite ? await target.ensureSite()
        : target.candidateId ? { candidateId: target.candidateId, designId: target.designId } : null;
      if (!site) return { answer: "선택한 부지가 아직 없습니다. 어느 부지에서 분석할까요? 장소 이름을 알려주시거나 지도에서 부지를 골라 주세요." };
      const result = await api<{ candidate: Candidate; design: Design; summary: string }>(
        `/projects/${target.projectId}/support/design`, { method: "POST", signal,
          body: JSON.stringify({ candidate_id: site.candidateId, design_id: site.designId, mode: ask.mode, values: ask.values }) });
      if (signal.aborted) return { answer: "" };
      return showAnalysis(result.candidate, result.design, result.summary, signal);
    } catch (reason) {
      return { answer: `설계 조건을 적용하지 못했습니다. ${reason instanceof Error ? reason.message : ""}`.trim() };
    }
  }

  function attachDocument(filename: string, preview: DocumentPreview) {
    const index = preview.rows.length > 1 ? null : 0;
    const row = preview.rows[0];
    setAnalysisTask({ filename, rows: preview.rows, index, values: index === 0 ? row?.values ?? {} : {}, fields: [] });
    const answer = preview.kind === "reference" ? `${preview.notes || "태양광 참고 문서를 첨부했습니다."}\n어느 부지에서 발전량과 사업성을 분석할까요? 장소 이름이나 주소로 답하거나 ‘선택한 부지에 적용’을 눌러 주세요.`
      : index === null ? "문서에서 여러 설치 조건을 읽었습니다. 어느 후보지·설계를 분석할까요?"
      : documentRow(row);
    update(items => [...items, { filename, question: "문서 첨부", answer, screen, source: "action" }]);
    input.current?.focus();
  }

  async function analyzeConditions(task: AnalysisTask, question: string, choice: AnalysisChoice | undefined, signal: AbortSignal,
    useCurrent = false): Promise<AnalysisAnswer> {
    if (!target.projectId) return { answer: "어느 프로젝트에서 분석할까요? 프로젝트를 열고 다시 요청해 주세요." };
    let { site, chosenId } = task;
    const values = { ...task.values };
    await target.beforeApply();
    if (signal.aborted) return { answer: "" };
    if (useCurrent || (choice && "current" in choice) || /(?:^|\s)(?:선택한|고른|현재|이|해당|내)\s+(?:부지|후보지|장소)/.test(question)) {
      site = (target.ensureSite ? await target.ensureSite()
        : target.candidateId ? { candidateId: target.candidateId, designId: target.designId } : null) ?? undefined;
      for (const key of ["name", "address", "latitude", "longitude"]) delete values[key];
      chosenId = undefined;
    }
    if (signal.aborted) return { answer: "" };
    if (choice && "place" in choice) {
      const { label, latitude, longitude } = choice.place;
      delete values.name;
      Object.assign(values, { address: label.slice(0, 120), latitude: String(latitude), longitude: String(longitude) });
      site = undefined; chosenId = undefined;
    } else if (choice && "key" in choice) {
      if (choice.key === "chosen_id") chosenId = choice.value;
      else values[choice.key] = choice.value;
    }
    const result = await api<AnalysisInputsReply>(`/projects/${target.projectId}/support/document`, { method: "POST", signal,
      body: JSON.stringify({ filename: task.filename, values, question: choice ? "" : question,
        missing: task.fields.map(field => field.key), candidate_id: site?.candidateId ?? "", design_id: site?.designId ?? "",
        chosen_id: chosenId ?? "", view: site ? undefined : getView?.() ?? undefined }),
    });
    if (signal.aborted) return { answer: "" };
    if (result.kind === "questions") {
      const [field] = result.fields;
      setAnalysisTask({ ...task, values: result.values, fields: [field], places: result.places, site, chosenId });
      return { answer: field.message.includes("?") ? field.message : `${field.message}\n‘${field.label}’ 값을 다시 알려주시겠어요?` };
    }
    setAnalysisTask(null);
    const summary = `‘${result.candidate.name}’ 후보지를 선택하고 ‘${result.design.name}’ 설계안을 ${result.kind === "applied" ? "저장했습니다" : "열었습니다"}.\n`
      + equipmentSummary(result.design.equipment);
    return showAnalysis(result.candidate, result.design, summary, signal);
  }

  async function send(text: string, choice?: AnalysisChoice) {
    const question = text.trim() || (analysisTask ? "이 조건으로 발전량과 사업성을 분석해줘" : file ? "첨부한 CSV의 열을 어떻게 매핑하나요?" : "");
    if (!question || active.current || importing || analysisTask?.index === null || (!text.trim() && analysisTask?.fields.length)) return;
    const controller = new AbortController();
    active.current = controller;
    const filename = analysisTask?.filename ?? file?.name;
    setError("");
    setPending({ question, filename });
    setDraft("");
    try {
      const turn: Question = { screen, question };
      if (file) turn.csv = file.csv;
      if (analysisTask) {
        const answer = await analyzeConditions(analysisTask, question, choice, controller.signal);
        if (controller.signal.aborted) return;
        update(previous => [...previous, { ...turn, filename, ...answer, source: "action" }]);
        return;
      }
      const history = exchanges.filter(turn => turn.source !== "action" || turn.analyzed).slice(-4).map(({ question, answer, screen, csv }) => (
        { question, answer: answer.slice(0, 6000), screen, csv }
      ));
      const site = target.pickedSite?.() ?? undefined;
      const reply = await api<Reply>("/support/chat", {
        method: "POST", body: JSON.stringify({ ...turn, history, view: getView?.() ?? undefined, site,
          candidate_id: site ? undefined : target.candidateId || undefined, design_id: site ? undefined : target.designId || undefined }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (reply.analysis) {
        const task = { rows: [], index: 0, values: {}, fields: [] };
        setAnalysisTask(task);
        const answer = await analyzeConditions(task, question, undefined, controller.signal, reply.analysis.use_current);
        if (controller.signal.aborted) return;
        update(previous => [...previous, { ...turn, ...answer, source: "action" }]);
        return;
      }
      if (reply.design) {
        const answer = await applyDesign(reply.design, controller.signal);
        if (controller.signal.aborted) return;
        update(previous => [...previous, { ...turn, filename, ...answer, source: reply.source, designed: true }]);
        setFile(null);
        return;
      }
      const first = reply.place?.results[0];
      const blocked = first && (onPlace ? onPlace(first) : "지도를 열 수 없습니다.");
      update(previous => [...previous, { ...turn, filename, ...reply,
        answer: blocked ? `${blocked} ${reply.answer}` : reply.answer, shown: first && !blocked ? first.id : undefined }]);
      setFile(null);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setDraft(question);
        const detail = reason instanceof Error ? reason.message : "";
        setError(detail && !/^(Failed to fetch|Load failed|NetworkError)/i.test(detail)
          ? detail : "서버에 연결할 수 없습니다. 연결을 확인한 뒤 다시 보내세요.");
      }
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setPending(null);
    }
  }

  return (
    <aside hidden={!panelOpen} id="support-chat" className="guide-panel support-chat" aria-label="서비스 챗봇"
      onKeyDown={e => { if (e.key === "Escape") onClose(); }}>
      <header className="guide-head">
        <div><span className="guide-where">{title}</span><h2>서비스 챗봇</h2></div>
        <div className="support-head-actions">
          <button type="button" className="close" aria-label="이전 대화" title="이전 대화" aria-pressed={!!history}
            disabled={!!pending || importing} onClick={() => setHistory(history ? null : loadChats(project))}><History size={17} /></button>
          <button type="button" className="close" aria-label="새 대화" title="새 대화" disabled={!!pending || importing}
            onClick={() => open(null)}><SquarePen size={17} /></button>
          <button className="close" aria-label="챗봇 닫기" onClick={onClose}><X size={18} /></button>
        </div>
      </header>
      {history && <div className="support-log support-history" aria-label="이전 대화 목록">
        <h3>이전 대화</h3>
        <p className="muted">이 브라우저에 프로젝트별로 최근 {MAX_CHATS}개 대화까지 저장됩니다. 대화를 누르면 이어서 질문할 수 있습니다.</p>
        {!history.length && <p className="muted">저장된 대화가 없습니다.</p>}
        <ul>{history.map(chat => <li key={chat.id} className={chat.id === chatId ? "active" : ""}>
          <button type="button" className="support-history-open" onClick={() => open(chat)}>
            <strong>{chat.title}</strong>
            <small>{when(chat.updated_at)} · 질문 {chat.exchanges.length}개{chat.id === chatId ? " · 지금 대화" : ""}</small>
          </button>
          <button type="button" className="close" aria-label={`‘${chat.title}’ 대화 삭제`} title="삭제"
            onClick={() => remove(chat.id)}><Trash2 size={15} /></button>
        </li>)}</ul>
      </div>}
      <div hidden={!!history} className="support-log" ref={log} role="log" aria-label="대화 내용" aria-live="polite">
        {!exchanges.length && !pending && <div className="support-start">
          <span className="support-icon"><MessageCircle size={23} aria-hidden="true" /></span>
          <h3>무엇을 도와드릴까요?</h3>
          <p>어느 부지의 발전량과 사업성을 분석할까요? 장소를 알려주시거나 설계 지침서·설치 조건 문서를 첨부해 주세요.</p>
          <div className="support-prompts">{prompts.map(prompt =>
            <button type="button" key={prompt} onClick={() => void send(prompt)}>{prompt}</button>
          )}</div>
        </div>}
        {exchanges.map((turn, i) => <div className="support-turn" key={i}>
          <p className="support-question">{turn.question}{turn.filename && <small>{turn.filename}</small>}</p>
          <p className="support-answer"><small>{turn.analyzed ? "발전량·사업성 분석 결과" : turn.designed ? "설계 조건 설정" : turn.place ? "지도 검색" : turn.source === "site" ? "열린 후보지 검토" : turn.source === "guide" ? "기본 사용 안내" : "서비스 챗봇"}</small>{turn.answer}</p>
          {!!turn.place?.results.length && <div className="support-places" aria-label="지도 검색 결과">
            {turn.place.results.map(location => <button type="button" key={location.id}
              className={location.id === turn.shown ? "active" : ""} aria-pressed={location.id === turn.shown}
              onClick={() => {
                const blocked = onPlace ? onPlace(location) : "지도를 열 수 없습니다.";
                if (blocked) setError(blocked);
                else { setError(""); update(items => items.map((item, n) => n === i ? { ...item, shown: location.id } : item)); }
              }}>
              <MapPin size={14} aria-hidden="true" /><span>{location.label}</span>
            </button>)}
          </div>}
          {turn.source === "action" && !analysisTask && i === exchanges.length - 1 && screen === "step2" &&
            <button className="btn outline" onClick={onClose}>설계 화면 보기</button>}
        </div>)}
        {analysisTask && !pending && !importing && <div className="support-places" aria-label="설치 조건 답변 선택">
          {analysisTask.places?.map(place => <button type="button" key={place.id} onClick={() => void send(place.label, { place })}>
            <MapPin size={14} aria-hidden="true" /><span>{place.label}</span>
          </button>)}
          {analysisTask.fields.flatMap(field => field.choices.map(([value, label]) => <button type="button"
            key={`${field.key}-${value}`} onClick={() => void send(label, { key: field.key, value })}>{label}</button>))}
        </div>}
        {pending && <div className="support-turn">
          <p className="support-question">{pending.question}{pending.filename && <small>{pending.filename}</small>}</p>
          <p className="muted">{pending.progress ?? "답변을 준비하고 있습니다…"}</p>
        </div>}
      </div>
      <ChatAttachment key={`${target.projectId}:${chatId}`} target={target} disabled={!!pending || !!history}
        onBusy={busy => { setImporting(busy); if (busy) { setFile(null); setError(""); } }}
        onMeter={(name, csv) => { setFile({ name, csv }); input.current?.focus(); }}
        onReplace={() => setAnalysisTask(null)} onDocument={attachDocument}
        onResult={(filename, answer) => update(items => [...items, { filename, question: "파일 조건 적용", answer, screen, source: "action" }])} />
      <form className="support-form" onSubmit={e => { e.preventDefault(); void send(draft); }}>
        {error && <p className="support-error" role="alert">{error}</p>}
        {analysisTask && <>
          {analysisTask.filename && <div className="support-file"><Paperclip size={14} /><span>{analysisTask.filename}</span>
            {!pending && <button type="button" aria-label="문서 첨부 취소" onClick={() => setAnalysisTask(null)}><X size={14} /></button>}
          </div>}
          {!analysisTask.filename && !pending && <button type="button" className="link" onClick={() => setAnalysisTask(null)}>분석 요청 취소</button>}
          {analysisTask.rows.length > 1 && <label className="field">적용할 후보지·설계
            <select disabled={!!pending} value={analysisTask.index ?? ""} onChange={e => {
              const index = Number(e.target.value);
              const row = analysisTask.rows[index];
              setAnalysisTask({ filename: analysisTask.filename, rows: analysisTask.rows, index, values: row.values, fields: [] });
              update(items => [...items, { question: "문서의 후보지·설계 선택", answer: documentRow(row), screen, source: "action" }]);
              input.current?.focus();
            }}>
              <option value="" disabled>문서에서 항목 선택</option>
              {analysisTask.rows.map((row, i) => <option key={i} value={i}>{row.summary || row.location}</option>)}
            </select>
          </label>}
          {analysisTask.index !== null && !analysisTask.site && (target.candidateId || target.ensureSite)
            && !(analysisTask.values.latitude && analysisTask.values.longitude) && <button type="button" className="btn outline"
              disabled={!!pending || importing} onClick={() => void send("선택한 부지에 적용", { current: true })}>선택한 부지에 적용</button>}
          {analysisTask.index !== null && !analysisTask.fields.length && analysisTask.rows.length > 0
            && (analysisTask.values.name || analysisTask.values.address || (analysisTask.values.latitude && analysisTask.values.longitude))
            && <button type="button" className="btn outline" disabled={!!pending || importing}
              onClick={() => void send("이 조건으로 발전량과 사업성을 분석해줘")}>이 조건으로 분석</button>}
        </>}
        {file && <div className="support-file"><Paperclip size={14} /><span>{file.name}</span>
          {!pending && <button type="button" aria-label="첨부 취소" onClick={() => setFile(null)}><X size={14} /></button>}
        </div>}
        <textarea ref={input} aria-label="챗봇 질문" rows={2} maxLength={2000} readOnly={!!pending}
          placeholder={analysisTask?.fields[0] ? `${analysisTask.fields[0].label}에 대한 답을 입력하세요`
            : analysisTask ? "예: 예산군 예당저수지에서 분석해줘" : "예: 선택한 부지의 사업성을 분석해줘"}
          value={draft} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault();
              void send(draft);
            }
          }} />
        <div className="support-actions">
          <button className="btn primary" disabled={!!pending || importing || analysisTask?.index === null
            || (!draft.trim() && !file && (!analysisTask || analysisTask.fields.length > 0))}>
            <Send size={15} aria-hidden="true" /> 보내기
          </button>
        </div>
        <small>CSV·엑셀은 서비스 서버에서 처리합니다. 일반 질문과 최근 대화, 열린 후보지의 이름·분석 요약, 계량 CSV의 열 이름·행 수, 조건 추출이 필요한 문서 내용은 Gemini에 전달될 수 있습니다.</small>
      </form>
    </aside>
  );
}
