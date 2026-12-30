/**
 * 엔진과 효과 파일이 함께 쓰는 타입과 좌표 헬퍼.
 *
 * engine.ts 한 파일에 있던 것을 옮겼다. 효과가 늘면서 렌더러를 여러 파일로 나누게
 * 됐는데, 효과 파일이 engine.ts 를 직접 가져오면 순환 import 가 된다 (engine 은
 * 효과 표를 모듈 평가 시점에 읽는다). 그래서 둘이 함께 쓰는 것만 여기 둔다.
 *
 * 이 파일에도 engine.ts 와 같은 불변 조건이 걸린다. Math.random / Date.now 금지.
 */
import type { ParticleSpec } from './types'
import type { SpriteCache } from './sprites'
import { clamp, smoothstep } from './util'

export type RGB = [number, number, number]

/** 모든 입자가 갖는 것. sr=크기 순위(0 멀리 … 1 가까이), ci/ti=색, bv=흐림 제비. */
export interface BaseP {
  sr: number
  ci: number
  ti: number
  bv: number
}

/** toward(정면 낙하) 뷰에서 쓰는 방사 좌표 */
export interface RadP {
  th: number
  r0: number
}

// ---------- 프레임 컨텍스트 ----------
export interface FrameK {
  W: number
  H: number
  t: number
  scale: number
  om: number
  lo: number
  hi: number
  ds: number
  view: string
  vx: number
  vy: number
  persp: number
  tilt: number
  diag: number
  hole: number
  dim: (sr: number) => number
  gustX: (sr: number) => number
  col: (p: BaseP) => string
  blurF: (p: BaseP) => number
  blurPx: (p: BaseP, px: number) => number
  haze: (hz: number, px: number) => number
}

export interface CausticBuf {
  buf: HTMLCanvasElement | null
  g: CanvasRenderingContext2D | null
  img: ImageData | null
  w: number
  h: number
}

export interface Env {
  S: ParticleSpec
  P: BaseP[]
  tints: RGB[]
  tintCss: string[]
  sp: SpriteCache
  caus: CausticBuf
  K: FrameK
}

export type Renderer = (ctx: CanvasRenderingContext2D, env: Env) => void

// ---------- 시점(원근) 변환 ----------
export interface TowardOut {
  x: number
  y: number
  g: number
  f: number
  hz: number
}

// toward: u 0(소실점=멀리) → 1(카메라 통과). 등속 접근의 원근 투영 = 지수 성장.
// 소실점 부근은 지수 곡선 탓에 입자가 한 점에 뭉친다. K.hole > 0 이면 그 둘레를
// 부드럽게 지우고(f), 지운 자리 바깥까지 초점이 덜 맞은 듯 번지게(hz) 한다.
export function towardAt(p: RadP, u: number, K: FrameK): TowardOut {
  const k = 2.4 + 5.2 * K.persp
  const g = Math.exp(k * (u - 1))
  const rad = K.diag * 0.82 * g * (0.40 + 0.60 * p.r0)
  const o: TowardOut = { x: K.vx + Math.cos(p.th) * rad, y: K.vy + Math.sin(p.th) * rad, g, f: 1, hz: 0 }
  if (K.hole > 0) {
    const R = K.hole * K.diag * 0.15 // 비워둘 반지름
    o.f = smoothstep(R * 0.28, R, rad) // 안쪽은 완전히 비고 가장자리에서 살아난다
    // 구멍 밖까지 번져 초점이 서서히 맞는다. 단계를 끊어 스프라이트를 나눠 쓰게 한다.
    o.hz = Math.round((1 - smoothstep(R * 0.5, R * 2.6, rad)) * 4) / 4
  }
  return o
}

// ground: gz 0(지평선) → 1(화면 앞). s = 화면상 축척.
// 가로는 vx를 중심으로 펼친다 — 0.5면 화면 한가운데다.
export function groundAt(gx: number, gz: number, K: FrameK): { x: number; y: number; s: number } {
  const hy = K.vy
  const gp = 0.35 + 2.2 * K.persp
  const s = Math.pow(clamp(gz, 0, 1), gp)
  return { x: K.vx + (gx - 0.5) * K.W, y: hy + (K.H - hy) * s, s: 0.05 + 0.95 * s }
}

// 가로로 순환하는 입자를 화면 경계에서 두 번 그려 끊김 방지
export function wrapDraw(
  ctx: CanvasRenderingContext2D,
  spr: HTMLCanvasElement,
  x: number,
  y: number,
  W: number,
  dw?: number,
  dh?: number,
): void {
  const w = dw || spr.width
  const h = dh || spr.height
  const hx = Math.max(w, h) / 2 + 1
  ctx.drawImage(spr, x - w / 2, y - h / 2, w, h)
  if (x < hx) ctx.drawImage(spr, x + W - w / 2, y - h / 2, w, h)
  else if (x > W - hx) ctx.drawImage(spr, x - W - w / 2, y - h / 2, w, h)
}

export const easeOutBack = (x: number): number => {
  const c1 = 1.70158
  const c3 = c1 + 1
  const q = x - 1
  return 1 + c3 * q * q * q + c1 * q * q
}

/** [0,1) 로 접는다. 음수도 받는다. */
export const frac = (v: number): number => v - Math.floor(v)

/**
 * 정수 두 개 → [0,1). 프레임 안에서 "입자 하나에 딸린 여러 조각"(불꽃 가닥, 번개 마디)을
 * 뽑을 때 쓴다. 입자 배열에 전부 넣으면 저장할 것도 아닌데 메모리만 먹는다.
 * 같은 입력이면 언제나 같은 값이다.
 */
export function hash2(a: number, b: number): number {
  let x = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b)) | 0
  x ^= x >>> 15
  x = Math.imul(x, 0x2c1b3c6d)
  x ^= x >>> 12
  x = Math.imul(x, 0x297a2d39)
  x ^= x >>> 15
  return (x >>> 0) / 4294967296
}

/**
 * 한 방향으로 화면을 가로지르는 흐름.
 *
 * 기존 낙하 효과(비/눈/꽃잎)는 세로로 떨어지고 가로로 되감는다. 방향이 아무 쪽이나
 * 될 수 있으면 되감기가 성립하지 않으므로, 진행 축과 그에 수직인 차선 축으로 좌표를
 * 다시 잡는다. prog 0 은 화면 한쪽 바깥, 1 은 반대쪽 바깥이다. 화면 안에서 생기거나
 * 사라지는 입자가 없다.
 */
export interface Flow {
  dx: number
  dy: number
  span: number
  lat: number
  cx: number
  cy: number
}

export function flowOf(W: number, H: number, rad: number, margin: number): Flow {
  const dx = Math.cos(rad)
  const dy = Math.sin(rad)
  return {
    dx,
    dy,
    span: Math.abs(W * dx) + Math.abs(H * dy) + 2 * margin,
    lat: Math.abs(W * dy) + Math.abs(H * dx) + 2 * margin,
    cx: W / 2,
    cy: H / 2,
  }
}

/** prog ∈ [0,1] 진행, lane ∈ [0,1] 차선, side = 차선 방향 추가 밀림(px). */
export function flowX(f: Flow, prog: number, lane: number, side: number): number {
  return f.cx + f.dx * (prog - 0.5) * f.span - f.dy * ((lane - 0.5) * f.lat + side)
}
export function flowY(f: Flow, prog: number, lane: number, side: number): number {
  return f.cy + f.dy * (prog - 0.5) * f.span + f.dx * ((lane - 0.5) * f.lat + side)
}
