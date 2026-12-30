// SolarTech walkthrough — one continuous pass through the real app.
// Every frame is a screenshot of the running app (대전 한국수자원공사 본사 건물 옥상 · 지도 선택 기본안
// 308 kW, analysed 2026-12-06). Coordinates are in screenshot pixels (1920 wide); the camera pans/zooms
// over them and the cursor clicks where the real button was. Numbers in captions are the ones on those
// screens. Shots 04a and 05 stay zoomed past x≈590/640: the side panel there still shows another saved
// site (04a) or the pre-analysis capture (05).

export type Cam = [t: number, cx: number, cy: number, s: number];
export type Point = [t: number, x: number, y: number];
export type Focus = { x: number; y: number; w: number; h: number; at: number; until?: number };

export type Shot = {
  img: string;
  dur: number;
  h?: number;
  cam: Cam[];
  cursor?: Point[];
  clicks?: number[];
  chapter: number;
  title: string;
  sub: string;
  focus?: Focus[];
  badge?: string;
  fade?: number;
  /** Put the caption at the top when the action happens near the bottom of the screen. */
  top?: boolean;
};

export const CHAPTERS = ["후보지 선택", "설계 조건", "발전량 예측", "공사비", "예상 수익", "사업성 결과", "AI 챗봇", "비교·보고서"];

const STEP_X = [431, 692, 953, 1214, 1475, 1736];
const STEP_Y = 237;

export const INTRO = 3.2;
export const OUTRO = 4;

export const SHOTS: Shot[] = [
  {
    img: "01-start", dur: 3, chapter: 0,
    title: "지도에서 시작합니다", sub: "건축물 옥상 · 지상 부지 · 수면 경계를 위성지도 위에서 바로 고릅니다",
    cam: [[0, 960, 540, 1], [1.8, 960, 540, 1], [3, 1000, 420, 1.2]],
    cursor: [[0, 1500, 900], [2.3, 735, 100]], clicks: [2.6], fade: 0.6,
  },
  {
    img: "02-typed", dur: 1.9, chapter: 0,
    title: "가고 싶은 곳을 검색하고", sub: "‘대전 한국수자원공사’ — 장소 이름이나 위도·경도로 찾습니다",
    cam: [[0, 1000, 420, 1.2], [1.9, 1000, 385, 1.4]],
    cursor: [[1.1, 894, 100]], clicks: [1.5], fade: 0.25,
  },
  {
    img: "03-results", dur: 1.8, chapter: 0,
    title: "가고 싶은 곳을 검색하고", sub: "‘대전 한국수자원공사’ — 장소 이름이나 위도·경도로 찾습니다",
    cam: [[0, 1000, 385, 1.4], [1.0, 1190, 380, 1.6]],
    cursor: [[1.0, 764, 150]], clicks: [1.35], fade: 0.2,
  },
  {
    img: "04a-area", dur: 2.8, chapter: 0,
    title: "건물 하나를 클릭하면", sub: "하늘색 외곽선이 누를 수 있는 건축물 · 한국수자원공사 본사 건물을 고릅니다",
    cam: [[0, 1190, 380, 1.6], [1.2, 1250, 560, 1.6]],
    cursor: [[1.7, 1225, 540]], clicks: [2.2], focus: [{ x: 1178, y: 493, w: 152, h: 113, at: 1.0, until: 2.4 }], fade: 0.4,
  },
  {
    img: "04-picked", dur: 6, chapter: 0,
    title: "옥상 잠재량이 바로 나옵니다", sub: "지도상 지붕 면적 4,372 m² · 잠재 설치용량 312.8 kW · 연간 377.7 MWh · 월별 잠재 발전량",
    cam: [[0, 1250, 560, 1.6], [1.3, 960, 540, 1], [2.4, 960, 540, 1], [3.8, 440, 710, 1.75], [5, 440, 730, 1.75], [6, 1280, 560, 1.5]],
    cursor: [[1.2, 1500, 700], [3.6, 445, 560], [5.7, 1600, 880]], focus: [{ x: 300, y: 425, w: 285, h: 245, at: 3.9 }], fade: 0.25,
  },
  {
    img: "05-panel", dur: 2.1, chapter: 0,
    title: "고른 건물로 설계를 시작합니다", sub: "‘다음 · 설계 조건 입력’",
    cam: [[0, 1280, 560, 1.5], [1.0, 1280, 700, 1.5]],
    cursor: [[1.1, 1670, 969]], clicks: [1.5], fade: 0.35, top: true,
  },
  {
    img: "10-step2", dur: 3, chapter: 1,
    title: "가이드라인 기본값이 채워진 설계 조건", sub: "모듈 · 설비용량 · 인버터 구성을 K-water 표준설계모델 가이드라인 기준으로",
    cam: [[0, 960, 540, 1], [1.6, 760, 600, 1.35]],
    cursor: [[2.2, 459, 681]], clicks: [2.6], fade: 0.5,
  },
  {
    img: "12-angles", dur: 3.4, chapter: 1,
    title: "구조물·경사각·방위각도 가이드라인대로", sub: "고정형 · 지역별 최적경사각 자동 · 정남 180° · 발전용(전력 판매)",
    cam: [[0, 760, 600, 1.35], [1.2, 760, 820, 1.4], [2.4, 1200, 860, 1.25], [3.4, 1300, 860, 1.2]],
    cursor: [[2.5, 1800, 1047]], clicks: [3.0],
    focus: [{ x: 296, y: 800, w: 1074, h: 100, at: 0.9, until: 2.4 }], fade: 0.25, top: true,
  },
  {
    img: "13-running", dur: 1.4, chapter: 2,
    title: "저장하고 분석", sub: "ERA5 기상 이력과 K-water 운영실적 보정 모델로 계산합니다",
    cam: [[0, 1300, 860, 1.2], [1.4, 960, 600, 1.05]], fade: 0.25, top: true, badge: "실제 계산 시간은 줄여서 보여드립니다",
  },
  {
    img: "13b-running", dur: 1.8, chapter: 2,
    title: "저장하고 분석", sub: "ERA5 기상 이력과 K-water 운영실적 보정 모델로 계산합니다",
    cam: [[0, 960, 540, 1], [1.8, 960, 500, 1.08]], fade: 0.35, badge: "실제 계산 시간은 줄여서 보여드립니다",
  },
  {
    img: "14-step3", h: 3662, dur: 7.2, chapter: 2,
    title: "설치용량과 발전량 예측", sub: "모듈 700장 · 308 kW · 경사각·방위각별 발전량 비교 · 월별 예측과 범위",
    cam: [[0, 960, 540, 1], [1.4, 960, 730, 1.15], [3.0, 1000, 1150, 1.2], [4.2, 1000, 1150, 1.2], [6.0, 960, 2900, 1.15], [7.2, 960, 2960, 1.15]],
    focus: [{ x: 1122, y: 1172, w: 240, h: 72, at: 3.2, until: 4.6 }], fade: 0.5,
  },
  {
    img: "15-step4", h: 1642, dur: 5, chapter: 3,
    title: "개략공사비 자동 산정", sub: "가이드라인 단가로 항목별 공사비 · 총 3.6억 원 (kW당 117만 원)",
    cam: [[0, 960, 540, 1], [1.6, 960, 540, 1], [3.6, 1000, 1150, 1.15], [5, 1000, 1180, 1.15]],
    cursor: [[0.4, STEP_X[3], STEP_Y]], clicks: [0.6], fade: 0.45,
  },
  {
    img: "16-step5", h: 1933, dur: 4.8, chapter: 4,
    title: "판매·재무 조건으로 예상 수익", sub: "1차년 매출 0.58억 원 · 판매단가 시나리오별 B/C · NPV",
    cam: [[0, 960, 540, 1], [1.3, 960, 540, 1], [3.4, 1000, 1150, 1.15], [4.8, 1000, 1250, 1.15]],
    cursor: [[0.4, STEP_X[4], STEP_Y]], clicks: [0.6], fade: 0.45,
  },
  {
    img: "17-step6", h: 3500, dur: 5.6, chapter: 5,
    title: "사업성 결과를 한눈에", sub: "B/C 1.47 · NPV 2.30억 원 · IRR 11.4% · 필요 판매단가 102.2원/kWh",
    cam: [[0, 960, 540, 1], [1.2, 960, 540, 1], [2.6, 1180, 700, 1.3], [5.6, 1200, 740, 1.3]],
    cursor: [[0.4, STEP_X[5], STEP_Y]], clicks: [0.6],
    focus: [{ x: 1092, y: 618, w: 386, h: 135, at: 2.3, until: 3.2 }, { x: 1494, y: 618, w: 386, h: 135, at: 3.3, until: 4.2 }, { x: 1650, y: 842, w: 207, h: 120, at: 4.3 }],
    fade: 0.45,
  },
  {
    img: "18-chat-open", dur: 2.4, chapter: 6,
    title: "막히면 챗봇에게 물어보세요", sub: "지금 보고 있는 단계와 결과를 기준으로 설명합니다",
    cam: [[0, 1080, 600, 1.3], [1.0, 960, 540, 1], [2.4, 1500, 600, 1.3]],
    cursor: [[0.1, 1840, 52], [1.9, 1720, 942]], clicks: [0.3, 2.1], fade: 0.3,
  },
  {
    img: "19-chat-typed", dur: 2.2, chapter: 6,
    title: "막히면 챗봇에게 물어보세요", sub: "“이 후보지 사업성 결과를 쉽게 설명해줘”",
    cam: [[0, 1500, 600, 1.3], [1.6, 1560, 700, 1.5], [2.2, 1580, 620, 1.55]],
    cursor: [[0.9, 1860, 1003]], clicks: [1.25], fade: 0.25,
  },
  {
    img: "20-chat-answer", dur: 4.6, chapter: 6,
    title: "막히면 챗봇에게 물어보세요", sub: "B/C · NPV · IRR 뜻과 다음 할 일까지 · 조건 문서(PDF·한글·워드)도 읽습니다",
    cam: [[0, 1580, 620, 1.55], [1.0, 1600, 400, 1.6], [3.4, 1640, 330, 1.75], [4.6, 960, 540, 1]],
    cursor: [[3.8, 123, 170]], clicks: [4.3], fade: 0.3,
  },
  {
    img: "22-compare", h: 2205, dur: 5, chapter: 7,
    title: "저장한 대안을 나란히 비교", sub: "아산정수장 기존 설비와 한국수자원공사 옥상 · 연간 발전량 · B/C · NPV를 한 표로",
    cam: [[0, 960, 540, 1], [1.4, 1000, 560, 1.1], [2.8, 1000, 900, 1.15], [4.4, 1000, 1500, 1.15]],
    cursor: [[4.4, 123, 214]], fade: 0.4,
  },
  {
    img: "21-report", h: 3000, dur: 5.6, chapter: 7,
    title: "검토 보고서로 정리", sub: "결론 · 핵심 지표 · 월별 발전량 · 가이드라인 6단계 근거 · 인쇄/PDF 저장",
    cam: [[0, 960, 540, 1], [1.2, 1056, 600, 1.35], [4.4, 1056, 1500, 1.35], [5.6, 1056, 1650, 1.35]],
    cursor: [[0.1, 123, 214], [1.4, 1400, 420]], clicks: [0.3], fade: 0.4,
  },
];

export const STARTS = SHOTS.reduce<number[]>((acc, _s, i) => [...acc, i ? acc[i - 1] + SHOTS[i - 1].dur : INTRO], []);
export const APP_END = STARTS[STARTS.length - 1] + SHOTS[SHOTS.length - 1].dur;
export const TOTAL = APP_END + OUTRO;
export const CHAPTER_STARTS = CHAPTERS.map((_c, i) => STARTS[SHOTS.findIndex((s) => s.chapter === i)]);
