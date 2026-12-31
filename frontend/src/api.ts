import type { Run } from "./types";

/** 서버 오류. `fields`는 값이 잘못된 입력 항목(키 → 안내 문장)이다. */
export class ApiError extends Error {
  constructor(message: string, readonly fields: Record<string, string> = {}) {
    super(message);
    this.name = "ApiError";
  }
}
/** FastAPI 검증 오류에서 항목 키를 찾는다: loc의 마지막 글자 항목 (예: ["finance", "stress_pcts", 0] → stress_pcts). */
function errorFields(detail: unknown): Record<string, string> {
  if (!Array.isArray(detail)) return {};
  return Object.fromEntries(detail.flatMap((item: { loc?: unknown[]; msg?: unknown }) => {
    const key = item?.loc?.filter((part): part is string => typeof part === "string").at(-1);
    // 칸 바로 아래에 붙이므로 '판매단가: ' 같은 항목 이름은 뺀다.
    return key ? [[key, String(item.msg ?? "").replace(/^Value error,\s*/, "").replace(/^[^:.]{1,30}: /, "")]] : [];
  }));
}
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch("/api" + path, {
    ...init,
    headers:
      init?.body instanceof FormData
        ? init.headers
        : { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    let detail;
    try {
      detail = (await response.json()).detail;
    } catch {
      detail = response.statusText;
    }
    throw new ApiError(errorText(response.status, detail), errorFields(detail));
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
/** 서버 오류를 화면에 보일 문장으로: FastAPI 검증 오류 목록은 msg만, 응답 본문이 없는 429·5xx는 상황 설명으로. */
function errorText(status: number, detail: unknown): string {
  if (Array.isArray(detail)) {
    const messages = detail.map((item) => String((item as { msg?: unknown })?.msg ?? item).replace(/^Value error,\s*/, ""));
    return [...new Set(messages)].join(" ");
  }
  if (typeof detail === "string" && detail && !/^(Too Many Requests|Bad Gateway|Service Unavailable|Gateway Timeout)$/i.test(detail)) return detail;
  if (status === 429) return "요청이 몰려 서버가 잠시 받지 않았습니다(429). 몇 초 뒤 다시 시도해 주세요.";
  if (status === 502 || status === 503 || status === 504)
    return `서버가 바쁘거나 다시 시작하는 중입니다(${status}). 30초쯤 뒤 다시 시도해 주세요.`;
  return typeof detail === "string" && detail ? detail : JSON.stringify(detail ?? status);
}
export function download(
  name: string,
  data: string,
  type = "text/plain;charset=utf-8",
) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const num = (value: number | null | undefined, digits = 0) =>
  value == null
    ? "—"
    : new Intl.NumberFormat("ko-KR", {
        maximumFractionDigits: digits,
        minimumFractionDigits: digits,
      }).format(value);
export const date = (value: string) =>
  new Date(value).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

export type WeatherStatus = {
  total_years: number;
  ready_years: number;
  complete: boolean;
  retry_after_s: number;
};

async function sleep(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export async function waitForRun(id: string, signal: AbortSignal): Promise<Run> {
  let run = await api<Run>(`/runs/${id}`, { signal });
  while (run.status === "pending" || run.status === "running") {
    await sleep(2000, signal);
    run = await api<Run>(`/runs/${id}`, { signal });
  }
  return run;
}

// New sites need 30 years of hourly weather from Open-Meteo, whose free API
// allows only so many calls a minute, so the server fetches it in short steps.
// Repeat the step (waiting when rate-limited) until the record is complete.
export async function prepareWeather(
  candidateId: string,
  onProgress?: (status: WeatherStatus) => void,
  maxSteps = 40,
  signal?: AbortSignal,
): Promise<WeatherStatus | null> {
  for (let step = 0; step < maxSteps; step++) {
    let status: WeatherStatus;
    try {
      status = await api<WeatherStatus>(`/candidates/${candidateId}/weather`, {
        method: "POST",
        signal,
      });
    } catch (e) {
      // A server without this step (older deployment) downloads during the
      // analysis itself, so there is nothing to prepare here.
      if (e instanceof Error && /not found/i.test(e.message)) return null;
      throw e;
    }
    if (!status || typeof status.complete !== "boolean") return null;
    if (status.complete) return status;
    onProgress?.(status);
    if (status.retry_after_s > 0)
      await sleep(Math.min(status.retry_after_s, 60) * 1000, signal);
  }
  throw new Error(
    "기상자료 준비가 오래 걸리고 있습니다. 받은 연도는 저장되었으니 잠시 후 다시 분석하세요.",
  );
}

// Start fetching a new site's weather in the background while the user sets
// up the design, so the first analysis does not wait for it.
export function warmWeather(candidateId: string) {
  void prepareWeather(candidateId).catch(() => undefined);
}
