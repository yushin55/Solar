// /video — SolarTech walkthrough video, played in the browser from real app screenshots.
// ?t=12.5 (freeze on a frame) · ?clean=1 (stage only) · ?autoplay=0
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Circle, Maximize, Pause, Play, RotateCcw, Square } from "lucide-react";
import { APP_END, CHAPTERS, CHAPTER_STARTS, INTRO, SHOTS, STARTS, TOTAL, type Shot } from "./flow";
import { clamp, easeInOut, lerp, prog, rise } from "./motion";
import "./video.css";

const W = 1920, H = 1080;
const FONT = "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css";
const src = (shot: Shot) => `/video/flow/${shot.img}.jpg`;
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Interpolate keyframes [t, ...values] with ease-in-out between neighbours. */
function track(keys: number[][], t: number): number[] {
  if (t <= keys[0][0]) return keys[0].slice(1);
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [a, b] = [keys[i - 1], keys[i]];
      const p = easeInOut((t - a[0]) / Math.max(0.001, b[0] - a[0]));
      return a.slice(1).map((v, k) => lerp(v, b[k + 1], p));
    }
  }
  return keys[keys.length - 1].slice(1);
}

function camera(shot: Shot, t: number) {
  const [cx, cy, s0] = track(shot.cam, t);
  const s = Math.max(1, s0);
  const hgt = shot.h ?? H;
  const x = clamp(cx, W / 2 / s, W - W / 2 / s);
  const y = clamp(cy, H / 2 / s, Math.max(H / 2 / s, hgt - H / 2 / s));
  return { s, tx: W / 2 - x * s, ty: H / 2 - y * s };
}

// Cursor waypoints continue from where the previous shot left the pointer.
const CURSOR_START: number[][] = [];
SHOTS.forEach((_shot, i) => {
  if (!i) { CURSOR_START.push([1500, 760]); return; }
  const prev = SHOTS[i - 1].cursor;
  CURSOR_START.push(prev?.length ? prev[prev.length - 1].slice(1) : CURSOR_START[i - 1]);
});

function cursorAt(i: number, t: number) {
  const pts = SHOTS[i].cursor ?? [];
  const keys: number[][] = [[0, ...CURSOR_START[i]], ...pts];
  // Hold still, then travel for about a second to the first target.
  if (pts.length && pts[0][0] > 1.0) keys.splice(1, 0, [pts[0][0] - 1.0, ...CURSOR_START[i]]);
  return track(keys, t);
}

function Layer({ shot, t, opacity }: { shot: Shot; t: number; opacity: number }) {
  const { s, tx, ty } = camera(shot, t);
  return (
    <div className="fv-layer" style={{ opacity }}>
      <img src={src(shot)} alt="" style={{ height: shot.h ?? H, transform: `translate(${tx}px, ${ty}px) scale(${s})` }} />
      {shot.focus?.map((f, k) => {
        const on = prog(t, f.at, 0.35) * (f.until ? 1 - prog(t, f.until, 0.3) : 1);
        if (on <= 0) return null;
        return (
          <span key={k} className="fv-focus" style={{
            left: f.x * s + tx - 6, top: f.y * s + ty - 6, width: f.w * s + 12, height: f.h * s + 12,
            opacity: on, transform: `scale(${lerp(1.08, 1, on)})`,
          }} />
        );
      })}
    </div>
  );
}

function Pointer({ i, t }: { i: number; t: number }) {
  const shot = SHOTS[i];
  const { s, tx, ty } = camera(shot, t);
  const [x, y] = cursorAt(i, t);
  const click = (shot.clicks ?? []).map((c) => (t - c) / 0.55).find((p) => p >= 0 && p < 1);
  const press = click !== undefined && click < 0.25;
  return (
    <div className="fv-cursor" style={{ left: x * s + tx, top: y * s + ty }}>
      {click !== undefined && <span className="fv-ripple" style={{ transform: `translate(-50%,-50%) scale(${lerp(0.3, 2.4, click)})`, opacity: 1 - click }} />}
      <svg width="38" height="38" viewBox="0 0 24 24" style={{ transform: `scale(${press ? 0.82 : 1})` }}>
        <path d="M4 2l16 9.5-7 1.6-3.6 6.9z" fill="#111827" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function Caption({ i, t, time }: { i: number; t: number; time: number }) {
  const shot = SHOTS[i];
  const chapterAt = time - CHAPTER_STARTS[shot.chapter];
  const chapterLen = (CHAPTER_STARTS[shot.chapter + 1] ?? APP_END) - CHAPTER_STARTS[shot.chapter];
  const sameText = i > 0 && SHOTS[i - 1].title === shot.title && SHOTS[i - 1].sub === shot.sub;
  const textIn = sameText ? 1 : prog(t, 0.05, 0.45);
  const cardIn = prog(time - INTRO, 0.1, 0.5);
  const cardOut = 1 - prog(time, APP_END - 0.5, 0.4);
  // Slide between the bottom and top positions when a shot asks for the other one.
  const was = i > 0 && SHOTS[i - 1].top ? 0 : 1;
  const now = shot.top ? 0 : 1;
  const place = lerp(was, now, prog(t, 0, 0.5, easeInOut));
  return (
    <div className="fv-caption" style={{
      opacity: cardIn * cardOut,
      transform: `translate(-50%, ${place * (H - 2 * 30 - 144) + (1 - cardIn) * 40}px)`,
    }}>
      <div className="fv-chapters">
        {CHAPTERS.map((c, k) => (
          <span key={c} className={k < shot.chapter ? "done" : k === shot.chapter ? "on" : ""}>
            <i><u style={{ width: k < shot.chapter ? "100%" : k === shot.chapter ? `${clamp(chapterAt / chapterLen) * 100}%` : 0 }} /></i>
            {c}
          </span>
        ))}
      </div>
      <div className="fv-text" style={{ opacity: textIn, transform: `translateY(${(1 - textIn) * 12}px)` }}>
        <b>{shot.chapter < 6 ? `${shot.chapter + 1}단계` : shot.chapter === 6 ? "도우미" : "정리"}</b>
        <div>
          <strong>{shot.title}</strong>
          <p>{shot.sub}</p>
        </div>
      </div>
      {shot.badge && <em className="fv-badge">{shot.badge}</em>}
    </div>
  );
}

function Intro({ time }: { time: number }) {
  const out = prog(time, INTRO - 0.6, 0.6);
  return (
    <div className="fv-card" style={{ opacity: 1 - out }}>
      <img src="/solartech-logo.png" alt="SolarTech" style={{ ...rise(time, 0.2, 30, 0.7), width: 760 }} />
      <p style={rise(time, 0.8, 20)}>태양광 입지·사업성 분석 플랫폼</p>
      <small style={rise(time, 1.3, 14)}>부지 선택부터 사업성 보고서까지, 실제 화면으로 따라가 봅니다</small>
    </div>
  );
}

function Outro({ time }: { time: number }) {
  const t = time - APP_END;
  return (
    <div className="fv-card" style={{ opacity: prog(t, 0, 0.6) }}>
      <img src="/solartech-logo.png" alt="SolarTech" style={{ ...rise(t, 0.3, 30, 0.7), width: 760 }} />
      <p style={rise(t, 0.9, 20)}>지도에서 고르고, 실측으로 예측하고, 숫자로 판단합니다</p>
      <small style={rise(t, 1.4, 14)}>K-water 운영실적 · ERA5 기상 이력 · 표준설계모델 가이드라인 기반</small>
    </div>
  );
}

function shotAt(time: number) {
  const i = STARTS.findIndex((s, k) => time >= s && time < s + SHOTS[k].dur);
  return i >= 0 ? i : time < INTRO ? 0 : SHOTS.length - 1;
}

function Frame({ time }: { time: number }) {
  if (time < INTRO - 0.6) return <Intro time={time} />;
  const i = shotAt(time);
  const t = Math.max(0, time - STARTS[i]);
  const shot = SHOTS[i];
  const fadeIn = i > 0 ? prog(t, 0, shot.fade ?? 0.35, (p) => p) : 1;
  return (
    <>
      {i > 0 && fadeIn < 1 && <Layer shot={SHOTS[i - 1]} t={SHOTS[i - 1].dur} opacity={1} />}
      <Layer shot={shot} t={t} opacity={fadeIn} />
      <Pointer i={i} t={t} />
      <Caption i={i} t={t} time={time} />
      {time < INTRO && <Intro time={time} />}
      {time > APP_END && <Outro time={time} />}
    </>
  );
}

export default function PromoVideo() {
  const params = new URLSearchParams(location.search);
  const frozen = params.has("t") ? Number(params.get("t")) : null;
  const clean = params.get("clean") === "1";
  const autoplay = frozen === null && params.get("autoplay") !== "0";
  const [time, setTime] = useState(frozen ?? 0);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [scale, setScale] = useState(1);
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState("");
  const viewport = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    document.title = "SolarTech 소개 영상";
    if (!document.querySelector(`link[href="${FONT}"]`)) {
      document.head.appendChild(Object.assign(document.createElement("link"), { rel: "stylesheet", href: FONT }));
    }
    // Load every screenshot before playing so no frame shows up blank (this matters when recording).
    const urls = [...SHOTS.map(src), "/solartech-logo.png"];
    let left = urls.length;
    urls.forEach((u) => {
      const im = new Image();
      im.onload = im.onerror = () => {
        if (--left === 0) { setReady(true); if (autoplay) setPlaying(true); }
      };
      im.src = u;
    });
  }, [autoplay]);

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const fit = () => setScale(Math.min(el.clientWidth / W, el.clientHeight / H));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      setTime((t) => {
        const next = t + dt;
        if (next >= TOTAL) {
          setPlaying(false);
          if (recorder.current?.state === "recording") setTimeout(() => recorder.current?.stop(), 400);
          return TOTAL;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const toggle = useCallback(() => {
    if (!ready) return;
    if (time >= TOTAL) setTime(0);
    setPlaying((p) => !p);
  }, [time, ready]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space") { e.preventDefault(); toggle(); }
      if (e.code === "ArrowRight") setTime((t) => Math.min(TOTAL, t + 2));
      if (e.code === "ArrowLeft") setTime((t) => Math.max(0, t - 2));
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [toggle]);

  async function record() {
    if (recording) { recorder.current?.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 60 }, audio: false, preferCurrentTab: true, selfBrowserSurface: "include",
      } as DisplayMediaStreamOptions);
      const [video] = stream.getVideoTracks();
      const Crop = (window as unknown as { CropTarget?: { fromElement(el: Element): Promise<unknown> } }).CropTarget;
      if (Crop && stage.current && "cropTo" in video) {
        await (video as unknown as { cropTo(t: unknown): Promise<void> }).cropTo(await Crop.fromElement(stage.current));
      }
      const type = ["video/mp4;codecs=avc1", "video/webm;codecs=vp9", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
      const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 16_000_000 });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        setRecording(false);
        const blob = new Blob(chunks, { type: rec.mimeType });
        Object.assign(document.createElement("a"), {
          href: URL.createObjectURL(blob),
          download: `SolarTech-소개영상.${rec.mimeType.includes("mp4") ? "mp4" : "webm"}`,
        }).click();
        setNotice("영상 파일을 저장했습니다.");
      };
      recorder.current = rec;
      setPlaying(false);
      setTime(0);
      setRecording(true);
      setNotice("");
      // Give the capture a moment to start so the first frame is not lost.
      setTimeout(() => { rec.start(250); setPlaying(true); }, 600);
    } catch {
      setNotice("녹화를 시작하지 못했습니다. 화면 공유에서 ‘이 탭’을 선택해 주세요.");
    }
  }

  const chapter = time < INTRO ? -1 : SHOTS[shotAt(time)].chapter;

  return (
    <div className={"pv-page" + (clean ? " clean" : "") + (recording ? " recording" : "")}>
      {!clean && (
        <header className="pv-top">
          <a href="/"><img src="/solartech-logo.png" alt="SolarTech" height="28" /></a>
          <span>서비스 소개 영상 · 실제 화면으로 보는 검토 흐름</span>
        </header>
      )}
      <div className="pv-viewport" ref={viewport} onClick={clean ? undefined : toggle}>
        <div className="pv-frame" style={{ width: W * scale, height: H * scale }} ref={stage}>
          <div className="pv-stage" style={{ width: W, height: H, transform: `scale(${scale})` }}>
            {ready ? <Frame time={time} /> : <div className="fv-card"><p>화면을 불러오는 중…</p></div>}
          </div>
        </div>
      </div>
      {!clean && (
        <footer className="pv-controls">
          <button className="pv-play" onClick={toggle} aria-label={playing ? "일시정지" : "재생"} disabled={!ready}>
            {playing ? <Pause size={22} /> : <Play size={22} />}
          </button>
          <button onClick={() => { setTime(0); setPlaying(true); }} aria-label="처음부터" disabled={!ready}><RotateCcw size={20} /></button>
          <div className="pv-scrub">
            <input type="range" min={0} max={TOTAL} step={0.01} value={time} aria-label="재생 위치"
              onChange={(e) => { setPlaying(false); setTime(Number(e.target.value)); }} />
            <div className="pv-marks">
              {CHAPTERS.map((c, k) => (
                <button key={c} className={k === chapter ? "on" : ""} style={{ left: `${(CHAPTER_STARTS[k] / TOTAL) * 100}%` }}
                  onClick={() => setTime(CHAPTER_STARTS[k] + 0.001)}>{c}</button>
              ))}
            </div>
          </div>
          <span className="pv-time">{fmt(time)} / {fmt(TOTAL)}</span>
          <button onClick={() => viewport.current?.requestFullscreen()} aria-label="전체 화면"><Maximize size={20} /></button>
          <button className={"pv-rec" + (recording ? " on" : "")} onClick={record} disabled={!ready}>
            {recording ? <><Square size={16} />녹화 중지</> : <><Circle size={16} fill="currentColor" />영상 파일로 저장</>}
          </button>
          {notice && <span className="pv-notice" role="status">{notice}</span>}
        </footer>
      )}
    </div>
  );
}
