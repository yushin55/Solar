// Time-driven animation helpers. Every scene is a pure function of its local time, so the
// video can be paused, scrubbed, or frozen at any frame (?t=12.5) and looks the same each play.
import type { CSSProperties } from "react";

export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const easeOut = (p: number) => 1 - (1 - p) ** 3;
export const easeInOut = (p: number) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
export const easeBack = (p: number) => {
  const c = 1.9;
  return 1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2;
};

/** Progress 0..1 of a tween that starts at `at` and lasts `dur` seconds. */
export const prog = (t: number, at: number, dur = 0.5, ease = easeOut) => ease(clamp((t - at) / dur));

export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;

/** Fade + slide up. */
export function rise(t: number, at: number, dist = 40, dur = 0.55): CSSProperties {
  const p = prog(t, at, dur);
  return { opacity: p, transform: `translateY(${(1 - p) * dist}px)` };
}

/** Scale pop with overshoot. */
export function pop(t: number, at: number, dur = 0.5, from = 0.4, rotate = 0): CSSProperties {
  const p = prog(t, at, dur, easeBack);
  const o = prog(t, at, dur * 0.5);
  return { opacity: o, transform: `scale(${lerp(from, 1, p)}) rotate(${(1 - p) * rotate}deg)` };
}

/** Wipe reveal from left using clip-path. */
export function wipe(t: number, at: number, dur = 0.5): CSSProperties {
  const p = prog(t, at, dur, easeInOut);
  return { clipPath: `inset(0 ${(1 - p) * 100}% 0 0)` };
}

/** Fade everything out at the end of a scene. */
export function leave(t: number, at: number, dur = 0.35, dist = -30): CSSProperties {
  const p = prog(t, at, dur, easeInOut);
  return { opacity: 1 - p, transform: `translateY(${p * dist}px)` };
}

export function count(t: number, at: number, dur: number, value: number, digits = 0) {
  const v = value * prog(t, at, dur, easeOut);
  return v.toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Characters revealed so far for a typing effect. */
export function typed(text: string, t: number, at: number, cps = 16) {
  const chars = Array.from(text);
  return chars.slice(0, Math.max(0, Math.floor((t - at) * cps))).join("");
}
