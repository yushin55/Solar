import { useEffect, useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { api } from "./api";
import type { Candidate, Design, Polygon, Run, SiteType } from "./types";

export type CsvSummary = { headers: string[]; row_count: number };
export type ChatAnalysis = { signal: AbortSignal; onProgress: (message: string) => void };
export type ImportTarget = {
  projectId: string; candidateId: string; designId: string; loading?: boolean;
  beforeApply: () => Promise<void>;
  /** A site picked on the map but not saved yet: the chatbot answers about it. */
  pickedSite?: () => { name: string; latitude: number; longitude: number; geometry: Polygon; site_type: SiteType } | null;
  /** The site a chatbot design goes to: saves a site picked on the map first. */
  ensureSite?: () => Promise<{ candidateId: string; designId: string } | null>;
  /** With analysis options, wait for this design's analysis result. */
  onApplied: (candidate: Candidate, design: Design, analysis?: ChatAnalysis) => Promise<Run | undefined> | void;
};
type Row = { location: string; values: Record<string, string>; summary?: string; evidence?: string };
export type DocumentPreview = { kind: "sites" | "reference"; rows: Row[]; source: "document"; notes?: string };
type Preview = DocumentPreview | { kind: "sites"; rows: Row[]; source?: undefined }
  | ({ kind: "measurement"; rows?: Row[] } & CsvSummary);
const DOCUMENT = /\.(pdf|hwp|hwpx|docx|txt|md)$/i;
export type ImportField = { key: string; label: string; message: string; choices: [string, string][] };
export type AppliedDesign = { kind: "applied" | "selected"; candidate: Candidate; design: Design };
type Result = { kind: "questions"; fields: ImportField[] } | AppliedDesign;
type Attachment = { filename: string; rows: Row[]; index: number | null; candidateId: string; designId: string };

export function equipmentSummary(equipment: Design["equipment"]) {
  const size = equipment.capacity_mode === "capacity" ? `목표 용량 ${equipment.target_capacity_kw} kW` :
    equipment.capacity_mode === "count" ? `모듈 ${equipment.module_count}장` :
    equipment.capacity_mode === "site_area" ? `부지 ${equipment.site_area_m2} m²` : "경계 면적 기준";
  return `${size} · 모듈 ${equipment.module_power_w} W · ${equipment.tilt_mode === "manual" ? `경사각 ${equipment.tilt}°` : "가이드라인 경사각"}`;
}

export default function ChatAttachment({ target, disabled, onMeter, onResult, onBusy, onReplace, onDocument }: {
  target: ImportTarget; disabled: boolean;
  onMeter: (name: string, csv: CsvSummary) => void;
  onResult: (name: string, message: string) => void;
  onBusy: (busy: boolean) => void;
  onReplace: () => void;
  onDocument: (name: string, preview: DocumentPreview) => void;
}) {
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [fields, setFields] = useState<ImportField[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); onBusy(true); setError("");
    try {
      await work(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "파일을 처리할 수 없습니다.");
    } finally {
      request.current = null;
      onBusy(false);
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function apply(item: Attachment, fixes: Record<string, string>, signal: AbortSignal) {
    if (item.index === null) return;
    if (!target.projectId) throw new Error("프로젝트를 선택하거나 새 프로젝트를 만든 뒤 파일을 첨부하세요.");
    await target.beforeApply();
    if (signal.aborted) return;
    const { chosen_id = "", ...corrections } = fixes;
    const result = await api<Result>(`/projects/${target.projectId}/support/apply`, {
      method: "POST", signal,
      body: JSON.stringify({ filename: item.filename, values: { ...item.rows[item.index].values, ...corrections },
        candidate_id: item.candidateId, design_id: item.designId, chosen_id }),
    });
    if (signal.aborted) return;
    if (result.kind === "questions") {
      setFields(result.fields);
      return;
    }
    target.onApplied(result.candidate, result.design);
    onResult(item.filename, `‘${result.candidate.name}’ 후보지를 선택하고 ‘${result.design.name}’ 설계안을 ${result.kind === "applied" ? "저장했습니다" : "열었습니다"}.\n`
      + `${equipmentSummary(result.design.equipment)}\n2단계 설계 조건에서 파일에 없던 기본값도 확인할 수 있습니다.`);
    setAttachment(null); setFields([]); setAnswers({});
  }

  function upload(file: File) {
    onReplace();
    setAttachment(null); setFields([]); setAnswers({});
    void run(async signal => {
      const document = DOCUMENT.test(file.name);
      if (document ? file.size > 10 * 1024 * 1024 : !/\.(csv|xlsx)$/i.test(file.name) || file.size > 5 * 1024 * 1024)
        throw new Error(document ? "문서는 10 MB 이하로 첨부하세요."
          : "CSV·XLSX(5 MB 이하) 또는 PDF·한글·워드 문서(10 MB 이하)를 선택하세요.");
      const body = new FormData();
      body.append("file", file);
      setReading(document);
      let preview: Preview;
      try {
        preview = await api<Preview>("/support/file-preview", { method: "POST", body, signal });
      } finally {
        setReading(false);
      }
      if (signal.aborted) return;
      if (preview.kind !== "measurement" && preview.source === "document") {
        onDocument(file.name, preview);
        return;
      }
      if (preview.kind === "measurement") {
        onMeter(file.name, { headers: preview.headers.map(h => h.slice(0, 150)), row_count: preview.row_count });
        if (preview.rows?.length) {
          setAttachment({ filename: file.name, rows: preview.rows, index: null,
            candidateId: target.candidateId, designId: target.designId });
        }
        return;
      }
      const item = { filename: file.name, rows: preview.rows, index: preview.rows.length === 1 ? 0 : null,
        candidateId: target.candidateId, designId: target.designId };
      setAttachment(item);
      if (item.index !== null) await apply(item, {}, signal);
    });
  }

  return <div className="chat-upload">
    <input hidden ref={picker} type="file" accept=".csv,.xlsx,.pdf,.hwp,.hwpx,.docx,.txt,.md" aria-label="후보지·설계 파일, 설치 조건 문서 또는 계량 파일"
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) upload(file); }} />
    <button type="button" className="btn outline" disabled={disabled || busy || target.loading} onClick={() => picker.current?.click()}>
      <Paperclip size={15} aria-hidden="true" /> {reading ? "문서에서 조건 읽는 중…" : busy ? "파일 처리 중…" : target.loading ? "프로젝트 불러오는 중…" : "파일 첨부"}
    </button>
    {attachment && <div className="chat-import-fields">
      <b>{attachment.filename}</b>
      {(attachment.rows.length > 1 || attachment.index === null) && <label className="field">적용할 후보지·설계
        <select value={attachment.index ?? ""} disabled={busy} onChange={e => {
          const item = { ...attachment, index: Number(e.target.value) };
          setAttachment(item); setFields([]); setAnswers({}); void run(signal => apply(item, {}, signal));
        }}>
          <option value="" disabled>파일에서 항목 선택</option>
          {attachment.rows.map((r, i) => <option key={i} value={i}>{r.values.name || r.values.design_name || "설계 조건"} · {r.summary || r.location}</option>)}
        </select></label>}
      {fields.map(f => <label key={f.key} className="field"><span>{f.label} · {f.message}</span>
        {f.choices.length ? <select disabled={busy} value={answers[f.key] || ""} onChange={e => setAnswers({ ...answers, [f.key]: e.target.value })}>
          <option value="">선택하세요</option>{f.choices.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select> : <input disabled={busy} value={answers[f.key] ?? ""} onChange={e => setAnswers({ ...answers, [f.key]: e.target.value })} />}
      </label>)}
      {attachment.index !== null && (fields.length > 0 || error) && <button type="button" className="btn primary"
        disabled={busy || fields.some(f => !answers[f.key]?.trim())}
        onClick={() => void run(signal => apply(attachment, answers, signal))}>설계에 적용</button>}
      {!busy && <button type="button" className="link" onClick={() => { setAttachment(null); setError(""); }}>첨부 취소</button>}
    </div>}
    {error && <p className="support-error" role="alert">{error}</p>}
  </div>;
}
