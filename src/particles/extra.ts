/**
 * 뒤에 들어온 파티클 효과 열여섯 종.
 *
 * engine.ts 와 같은 불변 조건을 지킨다.
 * 1) 결정론. Math.random / Date.now 금지. 입자는 넘겨받은 rnd() 로만 만들고,
 *    프레임 안에서 더 필요한 난수는 정수 해시(hash2)로 뽑는다.
 * 2) 정수 주기. t 에 곱해지는 값은 전부 정수라 render(0) 과 render(1⁻) 이 이어진다.
 *    한 번 지나가고 쉬는 효과(별똥별, 번개, 전경 스침)는 쉬는 구간에서 그리지 않으므로
 *    이음매에 걸리는 것이 없다.
 *
 * rnd() 호출 순서가 곧 파일 포맷이다. 필드를 더할 때는 **맨 뒤에** 더한다.
 *
 * 방향 규칙은 두 가지다.
 *   낙하 / 상승   0° 가 수직이고 음수가 왼쪽 (비 / 눈과 같다)
 *   가로지르기    0° 가 오른쪽, 90° 가 아래 (화면 좌표 그대로)
 */
import type { ParticleSpec } from './types'
import { TL } from './config'
import { TAU, clamp, lerp, smoothstep } from './util'
import {
  flowOf,
  flowX,
  flowY,
  frac,
  hash2,
  towardAt,
  type BaseP,
  type Env,
  type FrameK,
  type RadP,
  type Renderer,
} from './shared'

export type ExtraKey =
  | 'confetti' | 'firework' | 'float' | 'ember' | 'meteor' | 'rays' | 'speedline' | 'glitter'
  | 'lightning' | 'smoke' | 'lightleak' | 'swirl' | 'flock' | 'sweep' | 'shard' | 'inkline'

// REF(720) 기준 기본 픽셀 크기. 글리프는 반지름이다.
const CONFETTI_BASE = 11
const SHARD_BASE = 15
const FLOAT_BASE = 13
const EMBER_BASE = 3.4
const FIREWORK_BASE = 230
const GLITTER_BASE = 1.9
const SMOKE_BASE = 80
const SWIRL_BASE = 2.4
const FLOCK_BASE = 22
const INK_BASE = 9
const SWEEP_R = 0.42 // 화면 높이 대비

// ---------- 입자 타입 ----------
export interface TumbleP extends BaseP, RadP {
  lane: number; op: number; loops: number; phase: number; spanJ: number
  swayF: number; swayCyc: number; sphase: number
  spin0: number; spinCyc: number; flip0: number; flipCyc: number
  kind: number; vr: number; aj: number
}
export interface FireworkP extends BaseP {
  x0: number; y0: number; phase: number; cyc: number; sd: number; op: number; rot0: number
}
export interface FloatP extends BaseP {
  lane: number; op: number; loops: number; phase: number; spanJ: number
  swayF: number; swayCyc: number; sphase: number
  rot0: number; rotCyc: number; pulC: number; pulP: number; kind: number
}
export interface EmberP extends BaseP {
  lane: number; op: number; loops: number; phase: number
  swF: number; swC: number; swP: number; swF2: number; swC2: number; swP2: number
  flC: number; flP: number; life: number
}
export interface MeteorP extends BaseP {
  lane: number; phase: number; cyc: number; lj: number; op: number; aj: number
}
export interface RayP extends BaseP {
  a: number; w: number; op: number; cyc: number; ph: number; cyc2: number; ph2: number; len: number
}
export interface LineP extends BaseP {
  a: number; w: number; len: number; op: number; sd: number
  lane: number; phase: number; loops: number
}
export interface GlitterP extends BaseP {
  x0: number; y0: number; ft: number; pt: number; op: number; loops: number
  swF: number; swP: number
}
export interface BoltP extends BaseP {
  x0: number; y0: number; x1: number; y1: number; phase: number; cyc: number; sd: number; op: number
}
export interface SmokeP extends BaseP {
  lane: number; op: number; loops: number; phase: number; spanJ: number
  swF: number; swC: number; swP: number; grow: number
}
export interface LeakP extends BaseP {
  x0: number; y0: number; ax: number; ay: number; fx: number; fy: number
  px: number; py: number; pcyc: number; pph: number; op: number; rot: number
}
export interface SwirlP extends BaseP {
  th0: number; r0: number; loops: number; phase: number; turn: number
  op: number; ft: number; pt: number; yj: number
}
export interface FlockP extends BaseP, RadP {
  lane: number; op: number; loops: number; phase: number
  bobF: number; bobC: number; bobP: number; flapC: number; flapP: number; aj: number
}
export interface SweepP extends BaseP {
  lane: number; phase: number; cyc: number; op: number
  rot0: number; rotV: number; kind: number; vr: number; aj: number
}
export interface InkP extends BaseP {
  x0: number; y0: number; aj: number; len: number; phase: number; cyc: number
  k1: number; k2: number; a1: number; a2: number; p1: number; p2: number
  wc: number; wp: number; sd: number; op: number
}
export type ExtraParticle =
  | TumbleP | FireworkP | FloatP | EmberP | MeteorP | RayP | LineP | GlitterP
  | BoltP | SmokeP | LeakP | SwirlP | FlockP | SweepP | InkP

/** 루프당 반드시 정수 사이클이어야 하는 필드 (이음매 검증용) */
export const EXTRA_CYCLE_FIELDS: Record<ExtraKey, string[]> = {
  confetti: ['loops', 'swayCyc', 'spinCyc', 'flipCyc'],
  firework: ['cyc'],
  float: ['loops', 'swayCyc', 'rotCyc', 'pulC'],
  ember: ['loops', 'swC', 'swC2', 'flC'],
  meteor: ['cyc'],
  rays: ['cyc', 'cyc2'],
  speedline: ['loops'],
  glitter: ['ft', 'loops'],
  lightning: ['cyc'],
  smoke: ['loops', 'swC'],
  lightleak: ['fx', 'fy', 'pcyc'],
  swirl: ['loops', 'turn', 'ft'],
  flock: ['loops', 'bobC', 'flapC'],
  sweep: ['cyc'],
  shard: ['loops', 'swayCyc', 'spinCyc', 'flipCyc'],
  inkline: ['cyc', 'wc'],
}

export interface BuildHelpers {
  rnd: () => number
  N: number
  SR: () => number
  CI: () => number
  TI: () => number
  pick: (a: number[]) => number
  RAD: () => RadP
}

/** engine.ts 의 buildParticles 가 모르는 효과를 여기로 넘긴다. 모르는 키면 null. */
export function buildExtraParticles(spec: ParticleSpec, h: BuildHelpers): ExtraParticle[] | null {
  const { rnd, N, SR, CI, TI, pick, RAD } = h
  const E = spec.effect
  const sign = (): number => (rnd() < 0.5 ? -1 : 1)
  const seedInt = (): number => (rnd() * 0x7fffffff) | 0
  // 한 번 지나가고 쉬는 효과의 시작 시각. 완전 무작위면 몇이 한때에 몰리고 한참 빈다.
  // 칸을 나눠 칸 안에서만 흔든다. rnd() 는 그대로 한 번 쓴다.
  const spreadPhase = (i: number): number => (i + rnd()) / Math.max(1, N)
  const P: ExtraParticle[] = []

  if (E === 'confetti' || E === 'shard') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: TumbleP = {
        lane: rnd(), op: 0.75 + rnd() * 0.25,
        // 가까운(큰) 조각일수록 빨리 지나간다. 원근의 절반은 이 속도 차에서 온다.
        loops: clamp(1 + Math.round(sr * (E === 'shard' ? 2.6 : 1.4) + (rnd() - 0.5) * 0.9), 1, E === 'shard' ? 4 : 3),
        phase: rnd(), spanJ: 1 + rnd() * 0.12,
        swayF: 0.012 + rnd() * 0.05, swayCyc: pick([1, 2, 2, 3]), sphase: rnd() * TAU,
        spin0: rnd() * TAU, spinCyc: pick([1, 1, 2, 3]) * sign(),
        flip0: rnd() * TAU, flipCyc: pick([1, 2, 2, 3, 4]) * sign(),
        kind: (rnd() * 5) | 0, vr: (rnd() * 6) | 0, aj: rnd() * 2 - 1,
        sr, ci: CI(), ti: TI(), ...RAD(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'firework') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: FireworkP = {
        x0: 0.1 + rnd() * 0.8, y0: rnd(), phase: spreadPhase(i), cyc: pick([1, 1, 2]),
        sd: seedInt(), op: 0.8 + rnd() * 0.2, rot0: rnd() * TAU,
        sr, ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'float') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: FloatP = {
        lane: rnd(), op: 0.7 + rnd() * 0.3,
        loops: clamp(1 + Math.round(sr * 1.2 + (rnd() - 0.5) * 0.8), 1, 3),
        phase: rnd(), spanJ: 1 + rnd() * 0.12,
        swayF: 0.012 + rnd() * 0.04, swayCyc: pick([1, 2, 2, 3]), sphase: rnd() * TAU,
        rot0: rnd() * TAU, rotCyc: pick([1, 2, 2, 3]), pulC: pick([2, 3, 4, 5]), pulP: rnd() * TAU,
        kind: (rnd() * 3) | 0, sr, ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'ember') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: EmberP = {
        lane: rnd(), op: 0.55 + rnd() * 0.45,
        loops: clamp(1 + Math.round(sr * 1.8 + (rnd() - 0.5) * 0.9), 1, 4), phase: rnd(),
        swF: 0.008 + rnd() * 0.035, swC: pick([1, 2, 2, 3]), swP: rnd() * TAU,
        swF2: 0.004 + rnd() * 0.016, swC2: pick([3, 4, 5, 6]), swP2: rnd() * TAU,
        flC: pick([3, 4, 5, 7, 9]), flP: rnd() * TAU, life: 0.55 + rnd() * 0.45,
        sr, ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'meteor') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: MeteorP = {
        lane: rnd(), phase: spreadPhase(i), cyc: pick([1, 1, 2]), lj: rnd(), op: 0.7 + rnd() * 0.3,
        aj: rnd() * 2 - 1, sr, ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'rays') {
    for (let i = 0; i < N; i++) {
      // 줄기를 고르게 흩는다. 완전 무작위면 몇 가닥이 한쪽에 몰려 빈 자리가 생긴다.
      const q: RayP = {
        a: (i + 0.15 + rnd() * 0.7) / Math.max(1, N), w: rnd(), op: 0.35 + rnd() * 0.65,
        cyc: pick([1, 1, 2, 2, 3]), ph: rnd() * TAU, cyc2: pick([1, 2, 3]), ph2: rnd() * TAU,
        len: rnd(), sr: SR(), ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'speedline') {
    for (let i = 0; i < N; i++) {
      const q: LineP = {
        a: (i + rnd()) / Math.max(1, N), w: rnd(), len: rnd(), op: 0.7 + rnd() * 0.3, sd: seedInt(),
        lane: rnd(), phase: rnd(), loops: pick([2, 3, 3, 4, 5, 6]),
        sr: SR(), ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'glitter') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: GlitterP = {
        x0: rnd(), y0: rnd(), ft: pick([1, 2, 2, 3, 3, 4, 5]), pt: rnd(), op: 0.6 + rnd() * 0.4,
        loops: sr > 0.6 ? 2 : 1, swF: 0.004 + rnd() * 0.02, swP: rnd() * TAU,
        sr, ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'lightning') {
    for (let i = 0; i < N; i++) {
      const q: BoltP = {
        x0: rnd(), y0: rnd(), x1: rnd(), y1: rnd(), phase: spreadPhase(i), cyc: pick([1, 1, 2, 2, 3]),
        sd: seedInt(), op: 0.75 + rnd() * 0.25, sr: SR(), ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'smoke') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: SmokeP = {
        lane: rnd(), op: 0.14 + rnd() * 0.22, loops: pick([1, 1, 2]), phase: rnd(),
        spanJ: 0.8 + rnd() * 0.4, swF: 0.01 + rnd() * 0.05, swC: pick([1, 2, 2, 3]), swP: rnd() * TAU,
        grow: 0.75 + rnd() * 0.5, sr, ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'lightleak') {
    for (let i = 0; i < N; i++) {
      const u = rnd()
      const q: LeakP = {
        // 빛은 필름 가장자리로 샌다. 가운데 절반을 비우고 양옆으로 몬다.
        x0: u < 0.5 ? u * 0.5 : 1 - (1 - u) * 0.5, y0: rnd(),
        ax: 0.03 + rnd() * 0.12, ay: 0.03 + rnd() * 0.10, fx: pick([1, 1, 2]), fy: pick([1, 2, 2]),
        px: rnd() * TAU, py: rnd() * TAU, pcyc: pick([1, 1, 2, 3]), pph: rnd() * TAU,
        op: 0.35 + rnd() * 0.4, rot: rnd() * Math.PI, sr: SR(), ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'swirl') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: SwirlP = {
        th0: rnd() * TAU, r0: Math.sqrt(rnd()), loops: pick([1, 1, 2, 2, 3]), phase: rnd(),
        turn: pick([1, 1, 2]), op: 0.55 + rnd() * 0.45, ft: pick([1, 2, 3, 4, 5]), pt: rnd() * TAU,
        yj: rnd() * 2 - 1, sr, ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'flock') {
    for (let i = 0; i < N; i++) {
      const sr = SR()
      const q: FlockP = {
        lane: rnd(), op: 0.85 + rnd() * 0.15,
        loops: clamp(1 + Math.round(sr * 2.4 + (rnd() - 0.5) * 0.9), 1, 4), phase: rnd(),
        bobF: 0.006 + rnd() * 0.022, bobC: pick([1, 2, 2, 3]), bobP: rnd() * TAU,
        flapC: pick([6, 7, 8, 9, 10, 12]), flapP: rnd() * TAU, aj: rnd() * 2 - 1,
        sr, ci: CI(), ti: TI(), ...RAD(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'sweep') {
    for (let i = 0; i < N; i++) {
      const q: SweepP = {
        lane: rnd(), phase: spreadPhase(i), cyc: pick([1, 1, 2]), op: 0.9 + rnd() * 0.1,
        rot0: rnd() * TAU, rotV: rnd() * 2 - 1, kind: (rnd() * 3) | 0, vr: (rnd() * 6) | 0,
        aj: rnd() * 2 - 1, sr: SR(), ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  if (E === 'inkline') {
    for (let i = 0; i < N; i++) {
      const q: InkP = {
        x0: 0.15 + rnd() * 0.7, y0: 0.15 + rnd() * 0.7, aj: rnd() * 2 - 1, len: rnd(),
        phase: rnd(), cyc: pick([1, 1, 2]),
        k1: 0.6 + rnd() * 1.6, k2: 2 + rnd() * 3.5, a1: 0.05 + rnd() * 0.14, a2: 0.008 + rnd() * 0.03,
        p1: rnd() * TAU, p2: rnd() * TAU, wc: pick([1, 2, 2, 3]), wp: rnd() * TAU,
        sd: seedInt(), op: 1, sr: SR(), ci: CI(), ti: TI(), bv: 0,
      }
      P.push(q)
    }
    return P
  }
  return null
}

// ---------- 공용 ----------
const deg2rad = (d: number): number => (d * Math.PI) / 180

/** 팔레트 안에서 한 칸 옆의 틴트. 한 덩어리 안에 두 색을 섞을 때 쓴다. */
function altCol(env: Env, p: BaseP): string {
  const C = env.tintCss
  return C[(p.ci * TL + ((p.ti + 3) % TL)) % Math.max(1, C.length)] || env.K.col(p)
}

/** "무리 짓기". 0 이면 시작 시각이 고르게 흩어지고, 1 이면 거의 한꺼번에 출발한다. */
const clusterPhase = (phase: number, amt: number): number => phase * (1 - 0.86 * clamp(amt, 0, 1))

// ---------- 색종이 / 파편 (뒤집히며 날리는 조각) ----------
const CONFETTI_KINDS = ['rect', 'ribbon', 'circle', 'tri', 'star']
const SHARD_KINDS = ['shard', 'shard', 'feather', 'strip', 'shard']

interface TumbleOpts {
  base: number
  dir: number
  /** 입자마다 방향이 흩어지는 정도(라디안) */
  jit: number
  /** 차선 방향으로 흔들리는 정도 */
  sway: number
  cluster: number
  gust: boolean
  kindOf: (p: TumbleP) => string
}

function renderTumble(ctx: CanvasRenderingContext2D, env: Env, o: TumbleOpts): void {
  const { S, sp, K } = env
  const P = env.P as TumbleP[]
  const { W, H, t, scale, om, lo, hi, ds } = K
  const flip = S.ex1

  if (K.view === 'toward') {
    for (const p of P) {
      const u = frac(clusterPhase(p.phase, o.cluster) + p.loops * t)
      const q = towardAt(p, u, K)
      const a = p.op * om * smoothstep(0, 0.10, u) * (1 - smoothstep(0.90, 1, u)) * K.dim(p.sr) * q.f
      if (a < 0.004) continue
      const m = lo + p.sr * ds
      const px = Math.max(1.2, o.base * scale * m * (0.12 + 4.6 * q.g))
      const blur = S.bokeh * smoothstep(0.65, 1, q.g) * px * 0.45 + K.haze(q.hz, px) + K.blurPx(p, px)
      const spr = sp.glyph(o.kindOf(p), p.vr, px, K.col(p), blur)
      const fl = Math.abs(Math.cos(p.flip0 + TAU * p.flipCyc * t))
      const sx = flip > 0 ? clamp(1 - flip * 0.9 * (1 - fl), 0.06, 1) : 1
      const w = spr.c.width * spr.s * sx
      const h = spr.c.height * spr.s
      ctx.globalAlpha = clamp(a, 0, 1)
      ctx.save()
      ctx.translate(q.x, q.y)
      ctx.rotate(p.spin0 + TAU * p.spinCyc * t)
      ctx.drawImage(spr.c, -w / 2, -h / 2, w, h)
      ctx.restore()
    }
    return
  }

  const margin = o.base * scale * hi * 1.4 + 6
  const shared = o.jit > 0 ? null : flowOf(W, H, o.dir, margin)
  const unit = Math.min(W, H)
  for (const p of P) {
    const m = lo + p.sr * ds
    const px = Math.max(1.2, o.base * scale * m)
    const f = shared ?? flowOf(W, H, o.dir + p.aj * o.jit, margin)
    const prog = frac(clusterPhase(p.phase, o.cluster) + p.loops * t)
    const pp = prog * p.spanJ - (p.spanJ - 1) / 2
    const side = o.sway * p.swayF * unit * Math.sin(TAU * p.swayCyc * t + p.sphase)
    const x = flowX(f, pp, p.lane, side) + (o.gust ? K.gustX(p.sr) : 0)
    const y = flowY(f, pp, p.lane, side)
    const blur = S.bokeh * smoothstep(0.70, 1, p.sr) * px * 0.55 + K.blurPx(p, px)
    const spr = sp.glyph(o.kindOf(p), p.vr, px, K.col(p), blur)
    const fl = Math.abs(Math.cos(p.flip0 + TAU * p.flipCyc * t)) // 1=정면, 0=측면
    const sx = flip > 0 ? clamp(1 - flip * 0.9 * (1 - fl), 0.06, 1) : 1
    const w = spr.c.width * spr.s * sx
    const h = spr.c.height * spr.s
    // 옆으로 설 때 살짝 가라앉는다. 종잇조각의 앞뒤 명암을 알파로 흉내낸다.
    ctx.globalAlpha = clamp(p.op * om * K.dim(p.sr) * (0.72 + 0.28 * fl), 0, 1)
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(p.spin0 + TAU * p.spinCyc * t)
    ctx.drawImage(spr.c, -w / 2, -h / 2, w, h)
    ctx.restore()
  }
}

// ---------- 번개의 꺾인 길 ----------
function strokeJagged(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  segs: number,
  amp: number,
  seed: number,
  passes: [width: number, alpha: number, css: string][],
  baseAlpha: number,
): { xs: number[]; ys: number[] } {
  const dx = x1 - x0
  const dy = y1 - y0
  const len = Math.hypot(dx, dy) || 1
  const nx = -dy / len
  const ny = dx / len
  const xs: number[] = []
  const ys: number[] = []
  for (let i = 0; i <= segs; i++) {
    const u = i / segs
    // 양끝은 덜 흔들고 가운데를 크게 흔든다. 끝점이 튀면 줄기가 제자리를 못 찾는다.
    const off = (hash2(seed, i) - 0.5) * 2 * amp * (0.25 + 0.75 * Math.sin(Math.PI * u))
    xs.push(x0 + dx * u + nx * off)
    ys.push(y0 + dy * u + ny * off)
  }
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const [width, alpha, css] of passes) {
    const a = clamp(baseAlpha * alpha, 0, 1)
    if (a < 0.004) continue
    ctx.globalAlpha = a
    ctx.strokeStyle = 'rgb(' + css + ')'
    ctx.lineWidth = width
    ctx.beginPath()
    ctx.moveTo(xs[0]!, ys[0]!)
    for (let i = 1; i <= segs; i++) ctx.lineTo(xs[i]!, ys[i]!)
    ctx.stroke()
  }
  return { xs, ys }
}

// ---------- 효과별 렌더러 ----------
export const EXTRA_RENDER: Record<ExtraKey, Renderer> = {
  confetti(ctx, env) {
    const { S } = env
    renderTumble(ctx, env, {
      base: CONFETTI_BASE,
      // 0° 가 수직 낙하, 음수가 왼쪽
      dir: Math.PI / 2 - deg2rad(S.angle),
      jit: 0,
      sway: S.variation,
      cluster: 0,
      gust: true,
      kindOf: p => (S.shape === 'mix' ? CONFETTI_KINDS[p.kind % CONFETTI_KINDS.length]! : S.shape),
    })
  },

  shard(ctx, env) {
    const { S } = env
    renderTumble(ctx, env, {
      base: SHARD_BASE,
      dir: deg2rad(S.angle),
      jit: S.variation * 0.6,
      sway: 0.5,
      cluster: S.ex2,
      gust: false,
      kindOf: p => (S.shape === 'mix' ? SHARD_KINDS[p.kind % SHARD_KINDS.length]! : S.shape),
    })
  },

  firework(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as FireworkP[]
    const { W, H, t, scale, om, lo, ds } = K
    const M = clamp(Math.round(S.ex1), 3, 120)
    const kind = S.shape
    const pop = kind === 'pop'
    const willow = kind === 'willow'
    const ring = kind === 'ring'
    const LIFE = pop ? 0.55 : 0.80 // 나머지는 쉬는 시간. 쉬지 않으면 밤하늘이 아니라 벽지다.
    const sag = S.ex2 * (willow ? 1.8 : 1)
    const lag = pop ? 0.26 : willow ? 0.22 : 0.12
    ctx.lineCap = 'round'
    for (const p of P) {
      const u = frac(p.phase + p.cyc * t)
      if (u >= LIFE) continue
      const e = u / LIFE
      const m = lo + p.sr * ds
      const R = FIREWORK_BASE * scale * m * (willow ? 1.15 : pop ? 0.75 : 1)
      const cx = lerp(K.vx, p.x0 * W, S.variation)
      const cy = lerp(K.vy, (0.08 + 0.62 * p.y0) * H, S.variation)
      const A = clamp(p.op * om * K.dim(p.sr), 0, 1)
      const col = K.col(p)
      const col2 = altCol(env, p)
      const lw = Math.max(1, 2.8 * scale * Math.sqrt(m)) * (pop ? 1.7 : 1)
      // 퍼지는 동안은 밝게 버티고 뒤 절반에서 꺼진다. 처음부터 흐려지면 터진 줄도 모른다.
      const fade = pop ? 1 : 1 - smoothstep(0.5, 1, e)
      const tail = Math.max(0, e - lag)
      const dots = pop ? null : [sp.disc(lw * 1.5, 0.7, col, 0, 'round', 0), sp.disc(lw * 1.5, 0.7, col2, 0, 'round', 0)]

      if (!pop && e < 0.14) {
        // 터지는 순간의 섬광
        const fl = sp.disc(Math.max(2, R * 0.42), 1, col, 0, 'round', 0)
        ctx.globalAlpha = clamp(A * (1 - e / 0.14) * 0.7, 0, 1)
        ctx.drawImage(fl, cx - fl.width / 2, cy - fl.height / 2)
      }

      for (let j = 0; j < M; j++) {
        const hj = hash2(p.sd, j)
        const sj = ring ? 1 : pop ? 0.82 + 0.18 * hash2(p.sd, j + 7919) : 0.45 + 0.55 * hash2(p.sd, j + 7919)
        const ang = p.rot0 + ((j + (ring || pop ? 0 : (hj - 0.5) * 0.9)) / M) * TAU
        const ca = Math.cos(ang) * R * sj
        const sa = Math.sin(ang) * R * sj
        const at = (ee: number): [number, number] => {
          const k = 1 - Math.pow(1 - ee, pop ? 4 : 3)
          return [cx + ca * k, cy + sa * k + sag * R * 0.55 * ee * ee]
        }
        ctx.strokeStyle = 'rgb(' + (j % 2 ? col2 : col) + ')'
        if (pop) {
          // 머리와 꼬리가 같은 곡선을 시차를 두고 달린다. 끝에서 만나며 선이 0 으로 줄어든다.
          const [hx, hy] = at(e)
          const [tx, ty] = at(tail)
          if (Math.hypot(hx - tx, hy - ty) < 0.5) continue
          ctx.globalAlpha = A
          ctx.lineWidth = lw * (1 - 0.45 * e)
          ctx.beginPath()
          ctx.moveTo(tx, ty)
          ctx.lineTo(hx, hy)
          ctx.stroke()
          continue
        }
        // 꺼져 갈 때의 깜빡임. 시간이 아니라 수명(e)의 함수라 루프 이음매와 무관하다.
        const tw = e > 0.55 ? 0.55 + 0.45 * Math.sin(TAU * (e * 9 + hj * 7)) : 1
        const aa = A * fade * tw
        if (aa < 0.01) continue
        let [px, py] = at(tail)
        for (let k = 1; k <= 3; k++) {
          const [nx, ny] = at(tail + ((e - tail) * k) / 3)
          ctx.globalAlpha = clamp((aa * k) / 3, 0, 1)
          ctx.lineWidth = lw * (0.45 + 0.55 * (k / 3))
          ctx.beginPath()
          ctx.moveTo(px, py)
          ctx.lineTo(nx, ny)
          ctx.stroke()
          px = nx
          py = ny
        }
        // 가닥 끝의 불씨
        const dot = dots![j % 2]!
        ctx.globalAlpha = clamp(aa, 0, 1)
        ctx.drawImage(dot, px - dot.width / 2, py - dot.height / 2)
      }
    }
  },

  float(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as FloatP[]
    const { W, H, t, scale, om, lo, hi, ds } = K
    const KINDS = ['heart', 'bubble', 'star']
    const margin = FLOAT_BASE * scale * hi * 1.3 + 6
    // 0° 가 수직 상승, 음수가 왼쪽
    const f = flowOf(W, H, -Math.PI / 2 + deg2rad(S.angle), margin)
    const fadeEnd = 1 - 0.8 * S.ex1
    for (const p of P) {
      const prog = frac(p.phase + p.loops * t)
      const vis = S.ex1 > 0 ? 1 - smoothstep(fadeEnd - 0.28, fadeEnd, prog) : 1
      const a = p.op * om * K.dim(p.sr) * vis
      if (a < 0.004) continue
      const m = lo + p.sr * ds
      const px = Math.max(1.5, FLOAT_BASE * scale * m)
      const kind = S.shape === 'mix' ? KINDS[p.kind % 3]! : S.shape
      const pp = prog * p.spanJ - (p.spanJ - 1) / 2
      const side = p.swayF * W * S.variation * Math.sin(TAU * p.swayCyc * t + p.sphase)
      const x = flowX(f, pp, p.lane, side) + K.gustX(p.sr)
      const y = flowY(f, pp, p.lane, side)
      const blur = S.bokeh * smoothstep(0.72, 1, p.sr) * px * 0.5 + K.blurPx(p, px)
      const spr = sp.glyph(kind, 0, px, K.col(p), blur)
      // 두근거림은 스프라이트를 다시 만들지 않고 그리는 배율로만 준다
      const pulse = 1 + S.ex2 * 0.24 * Math.sin(TAU * p.pulC * t + p.pulP)
      const w = spr.c.width * spr.s * pulse
      ctx.globalAlpha = clamp(a, 0, 1)
      ctx.save()
      ctx.translate(x, y)
      // 하트는 돌면 하트가 아니다. 좌우로 갸웃거리기만 한다.
      ctx.rotate((kind === 'star' ? 0.9 : 0.3) * Math.sin(TAU * p.rotCyc * t + p.rot0))
      ctx.drawImage(spr.c, -w / 2, -w / 2, w, w)
      ctx.restore()
    }
  },

  ember(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as EmberP[]
    const { W, H, t, scale, om, lo, ds } = K
    const dir = -Math.PI / 2 + deg2rad(S.angle)
    const f = flowOf(W, H, dir, 14 * scale + 6)
    const unit = Math.min(W, H)
    for (const p of P) {
      const prog = frac(p.phase + p.loops * t)
      const life = clamp(S.ex1 * p.life, 0.05, 1)
      const alive = 1 - smoothstep(life * 0.55, life, prog)
      if (alive < 0.01) continue
      const m = lo + p.sr * ds
      const px = Math.max(0.5, EMBER_BASE * scale * m)
      const side =
        S.variation * unit * (0.3 + prog) *
        (p.swF * Math.sin(TAU * p.swC * t + p.swP) + p.swF2 * Math.sin(TAU * p.swC2 * t + p.swP2))
      const x = flowX(f, prog, p.lane, side) + K.gustX(p.sr) * prog
      const y = flowY(f, prog, p.lane, side)
      const flick = 0.55 + 0.45 * Math.sin(TAU * p.flC * t + p.flP)
      const a = clamp(p.op * om * K.dim(p.sr) * alive * flick, 0, 1)
      if (a < 0.006) continue
      const col = K.col(p)
      const sz = px * (0.5 + 0.5 * alive) // 타들어 가며 작아진다
      const blur = S.bokeh * smoothstep(0.72, 1, p.sr) * sz * 0.9 + K.blurPx(p, sz)
      if (S.ex2 > 0) {
        // 꼬리: 빗줄기 스프라이트는 진행 방향 끝이 진하다. 머리를 원점에 맞춰 돌려 그린다.
        const len = sz * (2 + 16 * S.ex2 * (0.35 + 0.65 * p.sr))
        const st = sp.streak(Math.max(0.75, sz * 1.3), len, col, blur)
        ctx.globalAlpha = clamp(a * 0.7, 0, 1)
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(dir - Math.PI / 2)
        ctx.drawImage(st, -st.width / 2, sz - st.height)
        ctx.restore()
      }
      const glow = sp.disc(sz * 2.8, 1, col, blur, 'round', 0)
      ctx.globalAlpha = clamp(a * 0.55, 0, 1)
      ctx.drawImage(glow, x - glow.width / 2, y - glow.height / 2)
      const core = sp.disc(Math.max(0.4, sz), 0.3, col, blur, 'round', 0)
      ctx.globalAlpha = a
      ctx.drawImage(core, x - core.width / 2, y - core.height / 2)
    }
  },

  meteor(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as MeteorP[]
    const { W, H, t, scale, om, lo, ds } = K
    const base = deg2rad(S.angle)
    const dur = clamp(S.ex2, 0.02, 1)
    for (const p of P) {
      const u = frac(p.phase + p.cyc * t)
      if (u >= dur) continue
      const e = u / dur
      const m = lo + p.sr * ds
      const wpx = Math.max(0.8, 2.4 * scale * m)
      const len = Math.max(wpx * 3, S.ex1 * H * (0.55 + 0.9 * p.lj) * (0.5 + 0.5 * m))
      const a = base + p.aj * S.variation * 0.9
      const f = flowOf(W, H, a, len + 12)
      const x = flowX(f, e, p.lane, 0)
      const y = flowY(f, e, p.lane, 0)
      const al = clamp(p.op * om * K.dim(p.sr) * smoothstep(0, 0.06, e) * (1 - smoothstep(0.9, 1, e)), 0, 1)
      if (al < 0.006) continue
      const col = K.col(p)
      const st = sp.streak(wpx, len, col, K.blurPx(p, wpx))
      ctx.globalAlpha = al
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(a - Math.PI / 2)
      ctx.drawImage(st, -st.width / 2, wpx - st.height)
      ctx.restore()
      // 머리의 빛. 꼬리만 있으면 그냥 선이다.
      const glow = sp.disc(wpx * 3.2, 1, col, 0, 'round', 0)
      ctx.globalAlpha = clamp(al * 0.8, 0, 1)
      ctx.drawImage(glow, x - glow.width / 2, y - glow.height / 2)
      const star = sp.sparkle(Math.max(3, Math.round(wpx * 6)), col, 4, S.soft, 0.3, 0)
      ctx.globalAlpha = al
      ctx.drawImage(star, x - star.width / 2, y - star.height / 2)
    }
  },

  rays(ctx, env) {
    const { S, K } = env
    const P = env.P as RayP[]
    const { t, om, lo, ds, diag } = K
    const sx = K.vx
    const sy = K.vy
    // 0° 가 아래, 양수가 오른쪽
    const th0 = Math.PI / 2 - deg2rad(S.angle)
    const spread = deg2rad(clamp(S.ex1, 1, 360))
    const L = S.ex2 * diag * 0.9
    const layers = 1 + Math.round(clamp(S.soft, 0, 1) * 2)
    ctx.globalAlpha = 1
    for (const p of P) {
      const th = th0 + (p.a - 0.5) * spread + S.variation * 0.07 * Math.sin(TAU * p.cyc2 * t + p.ph2)
      const fl = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(TAU * p.cyc * t + p.ph))
      const al = clamp(p.op * om * fl, 0, 1) / layers
      if (al < 0.004) continue
      const len = L * (0.55 + 0.45 * p.len)
      const hw = 0.010 + 0.034 * (lo + p.w * ds)
      const col = K.col(p)
      const ex = sx + Math.cos(th) * len
      const ey = sy + Math.sin(th) * len
      const lg = ctx.createLinearGradient(sx, sy, ex, ey)
      lg.addColorStop(0, 'rgba(' + col + ',' + (al * 0.9).toFixed(4) + ')')
      lg.addColorStop(0.55, 'rgba(' + col + ',' + (al * 0.3).toFixed(4) + ')')
      lg.addColorStop(1, 'rgba(' + col + ',0)')
      ctx.fillStyle = lg
      // 같은 쐐기를 폭만 줄여 겹친다. 가운데가 밝고 가장자리가 옅어져 빛처럼 보인다.
      for (let k = 0; k < layers; k++) {
        const w = hw * (1 - (k * 0.62) / layers)
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.lineTo(sx + Math.cos(th - w) * len, sy + Math.sin(th - w) * len)
        ctx.lineTo(sx + Math.cos(th + w) * len, sy + Math.sin(th + w) * len)
        ctx.closePath()
        ctx.fill()
      }
    }
  },

  speedline(ctx, env) {
    const { S, K } = env
    const P = env.P as LineP[]
    const { W, H, t, scale, om, lo, ds } = K
    if (S.shape === 'parallel') {
      const a = deg2rad(S.angle)
      const f = flowOf(W, H, a, W * 0.7)
      for (const p of P) {
        const prog = frac(p.phase + p.loops * t)
        const len = W * (0.10 + 0.55 * lerp(0.5, p.len, S.ex2))
        const th = Math.max(0.8, 2.2 * scale * (lo + p.w * ds))
        const x = flowX(f, prog, p.lane, 0)
        const y = flowY(f, prog, p.lane, 0)
        ctx.globalAlpha = clamp(p.op * om, 0, 1)
        ctx.fillStyle = 'rgb(' + K.col(p) + ')'
        ctx.beginPath()
        ctx.moveTo(x - f.dy * th * 0.5, y + f.dx * th * 0.5)
        ctx.lineTo(x + f.dy * th * 0.5, y - f.dx * th * 0.5)
        ctx.lineTo(x - f.dx * len, y - f.dy * len)
        ctx.closePath()
        ctx.fill()
      }
      return
    }
    const cx = K.vx
    const cy = K.vy
    const Rout = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy)) + 8
    const Rhole = S.ex1 * 0.5 * Math.min(W, H)
    // 만화 집중선은 흐르지 않고 "다시 그려진다". 루프를 정수 칸으로 끊어 칸마다 새로 뽑는다.
    const v = clamp(S.variation, 0, 1)
    const k = v > 0 ? Math.floor(frac(t) * 36) : 0
    for (const p of P) {
      const j1 = hash2(p.sd, k)
      const j2 = hash2(p.sd, k + 5003)
      const j3 = hash2(p.sd, k + 9001)
      if (v > 0 && j3 < 0.14 * v) continue // 칸마다 몇 가닥이 빠진다
      const ang = TAU * (p.a + (v * (j1 - 0.5) * 0.8) / Math.max(8, P.length))
      const rin = Rhole * (1 + S.ex2 * 1.3 * lerp(p.len, j2, v))
      if (rin >= Rout) continue
      const hw = (0.0025 + 0.0075 * (lo + lerp(p.w, j3, v * 0.6) * ds))
      ctx.globalAlpha = clamp(p.op * om, 0, 1)
      ctx.fillStyle = 'rgb(' + K.col(p) + ')'
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(ang) * rin, cy + Math.sin(ang) * rin)
      ctx.lineTo(cx + Math.cos(ang - hw) * Rout, cy + Math.sin(ang - hw) * Rout)
      ctx.lineTo(cx + Math.cos(ang + hw) * Rout, cy + Math.sin(ang + hw) * Rout)
      ctx.closePath()
      ctx.fill()
    }
  },

  glitter(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as GlitterP[]
    const { W, H, t, scale, om, lo, ds } = K
    const sharp = S.ex1 * 3
    const fall = S.variation > 0
    const mg = 6 * scale + 4
    const shape = S.shape
    for (const p of P) {
      const u = frac(p.pt + p.ft * t)
      const tw = u < 0.07 ? u / 0.07 : Math.pow(Math.max(0, 1 - (u - 0.07) / 0.93), sharp)
      const a = clamp(p.op * om * K.dim(p.sr) * (0.10 + 0.90 * tw), 0, 1)
      if (a < 0.02) continue
      const m = lo + p.sr * ds
      const px = Math.max(0.5, GLITTER_BASE * scale * m)
      let x = p.x0 * W
      let y = p.y0 * H
      if (fall) {
        y = frac(p.y0 + p.loops * t) * (H + 2 * mg) - mg
        x += S.variation * W * p.swF * Math.sin(TAU * p.loops * t + p.swP)
      }
      const r = px * (0.7 + 0.7 * tw)
      const col = K.col(p)
      ctx.globalAlpha = a
      ctx.fillStyle = 'rgb(' + col + ')'
      if (shape === 'round') {
        ctx.beginPath()
        ctx.arc(x, y, r, 0, TAU)
        ctx.fill()
      } else if (shape === 'square') {
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      } else {
        ctx.beginPath()
        ctx.moveTo(x, y - r * 1.25)
        ctx.lineTo(x + r, y)
        ctx.lineTo(x, y + r * 1.25)
        ctx.lineTo(x - r, y)
        ctx.closePath()
        ctx.fill()
      }
      if (tw > 0.5) {
        // 번쩍이는 순간 가운데가 하얗게 탄다
        ctx.globalAlpha = clamp(a * (tw - 0.5) * 1.6, 0, 1)
        ctx.fillStyle = '#fff'
        ctx.fillRect(x - r * 0.4, y - r * 0.4, r * 0.8, r * 0.8)
      }
      if (S.ex2 > 0 && tw > 0.35 && p.sr > 0.5) {
        const st = sp.sparkle(Math.max(3, Math.round(px * (5 + 10 * S.ex2))), col, 4, S.soft, 0, 0)
        ctx.globalAlpha = clamp(a * tw * S.ex2, 0, 1)
        ctx.drawImage(st, x - st.width / 2, y - st.height / 2)
      }
    }
  },

  lightning(ctx, env) {
    const { S, K } = env
    const P = env.P as BoltP[]
    const { W, H, t, scale, om, lo, ds } = K
    const dur = clamp(S.ex2, 0.02, 1)
    const spark = S.shape === 'spark'
    // 0° 가 아래, 양수가 오른쪽
    const a = deg2rad(S.angle)
    const dx = Math.sin(a)
    const dy = Math.cos(a)
    const span = Math.abs(W * dx) + Math.abs(H * dy)
    const lat = Math.abs(W * dy) + Math.abs(H * dx)
    for (const p of P) {
      const raw = p.phase + p.cyc * t
      const u = frac(raw)
      if (u >= dur) continue
      const e = u / dur
      // 번개는 한 번에 사라지지 않는다. 치고, 꺼졌다가, 다시 밝아지며 잦아든다.
      const flick = e < 0.18 ? 1 : e < 0.30 ? 0.25 : e < 0.48 ? 0.85 : 0.7 * Math.pow(1 - (e - 0.48) / 0.52, 1.5)
      const A = clamp(p.op * om * flick, 0, 1)
      if (A < 0.01) continue
      const m = lo + p.sr * ds
      const w = Math.max(1, 2.2 * scale * m)
      const col = K.col(p)
      // 칠 때마다 모양이 달라야 한다. 같은 줄기가 되풀이되면 번개가 아니라 네온사인이다.
      const strike = Math.floor(raw)
      const seed = (p.sd + Math.imul(strike, 7919)) | 0
      const passes: [number, number, string][] = [
        [w * 10, 0.09, col],
        [w * 5, 0.22, col],
        [w * 2.3, 0.55, col],
        [w * 0.9, 1, '255,255,255'],
      ]

      if (spark) {
        const th = p.x1 * TAU
        const len = (0.07 + 0.16 * p.y1) * Math.min(W, H) * (0.6 + 0.6 * m)
        const x0 = p.x0 * W
        const y0 = p.y0 * H
        strokeJagged(ctx, x0, y0, x0 + Math.cos(th) * len, y0 + Math.sin(th) * len, 7, len * 0.16 * S.variation, seed, passes, A)
        continue
      }

      if (S.ex1 > 0) {
        ctx.globalAlpha = clamp(S.ex1 * 0.22 * flick * p.op, 0, 1)
        ctx.fillStyle = 'rgb(' + col + ')'
        ctx.fillRect(0, 0, W, H)
      }
      const sx = W / 2 - dx * span * 0.5 - dy * (p.x0 - 0.5) * lat * 0.8
      const sy = H / 2 - dy * span * 0.5 + dx * (p.x0 - 0.5) * lat * 0.8
      const reach = span * (0.72 + 0.28 * p.y1)
      const ex = sx + dx * reach - dy * (p.x1 - 0.5) * lat * 0.45
      const ey = sy + dy * reach + dx * (p.x1 - 0.5) * lat * 0.45
      const SEG = 16
      const path = strokeJagged(ctx, sx, sy, ex, ey, SEG, span * 0.075 * S.variation, seed, passes, A)
      // 곁가지
      const nb = 2 + ((seed >>> 3) % 3)
      for (let b = 0; b < nb; b++) {
        const bi = 2 + ((hash2(seed, 300 + b) * (SEG - 5)) | 0)
        const bx = path.xs[bi]!
        const by = path.ys[bi]!
        const turn = (hash2(seed, 320 + b) < 0.5 ? -1 : 1) * (0.35 + 0.5 * hash2(seed, 340 + b))
        const bl = span * (0.10 + 0.20 * hash2(seed, 360 + b))
        const ca = Math.cos(turn)
        const sa = Math.sin(turn)
        strokeJagged(
          ctx, bx, by,
          bx + (dx * ca - dy * sa) * bl, by + (dx * sa + dy * ca) * bl,
          6, bl * 0.14 * S.variation, seed + 1000 + b,
          [[w * 5, 0.09, col], [w * 2.2, 0.3, col], [w * 0.55, 0.85, '255,255,255']],
          A,
        )
      }
    }
  },

  smoke(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as SmokeP[]
    const { W, H, t, scale, om, lo, ds } = K
    const ox = K.vx
    const oy = K.vy
    const rise = S.ex2 * H
    const lean = Math.tan(deg2rad(clamp(S.angle, -80, 80)))
    for (const p of P) {
      const prog = frac(p.phase + p.loops * t)
      const a = p.op * om * K.dim(p.sr) * smoothstep(0, 0.10, prog) * Math.pow(1 - prog, 1.4)
      if (a < 0.004) continue
      const m = lo + p.sr * ds
      const px = Math.max(2, SMOKE_BASE * scale * m * (0.6 + 1.3 * prog) * p.grow)
      const spread = W * S.ex1 * (0.5 + 1.1 * prog)
      const x =
        ox + (p.lane - 0.5) * spread +
        S.variation * W * p.swF * Math.sin(TAU * p.swC * t + p.swP) * (0.3 + prog) +
        lean * rise * prog + K.gustX(p.sr) * prog
      const y = oy - rise * prog * p.spanJ
      const spr = sp.disc(px, 1, K.col(p), K.blurPx(p, px), 'round', 0)
      ctx.globalAlpha = clamp(a, 0, 1)
      ctx.drawImage(spr, x - spr.width / 2, y - spr.height / 2)
    }
  },

  lightleak(ctx, env) {
    const { S, K } = env
    const P = env.P as LeakP[]
    const { W, H, t, om, lo, ds, diag } = K
    const stretch = 1 + S.ex1 * 2.2
    for (const p of P) {
      const m = lo + p.sr * ds
      const R = Math.max(4, 0.26 * diag * m)
      const x = p.x0 * W + S.variation * W * p.ax * Math.sin(TAU * p.fx * t + p.px)
      const y = p.y0 * H + S.variation * H * p.ay * Math.sin(TAU * p.fy * t + p.py)
      const pulse = 1 - S.ex2 * 0.6 * (0.5 + 0.5 * Math.sin(TAU * p.pcyc * t + p.pph))
      const A = clamp(p.op * om * pulse, 0, 1)
      if (A < 0.004) continue
      const col = K.col(p)
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(p.rot)
      ctx.scale(stretch, 1)
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, R)
      g.addColorStop(0, 'rgba(' + col + ',' + A.toFixed(4) + ')')
      g.addColorStop(0.42, 'rgba(' + col + ',' + (A * 0.42).toFixed(4) + ')')
      g.addColorStop(1, 'rgba(' + col + ',0)')
      ctx.globalAlpha = 1
      ctx.fillStyle = g
      ctx.fillRect(-R, -R, R * 2, R * 2)
      ctx.restore()
    }
  },

  swirl(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as SwirlP[]
    const { W, H, t, scale, om, lo, ds } = K
    const cx = K.vx
    const cy = K.vy
    const Rm = 0.52 * Math.min(W, H)
    const sq = 1 - clamp(S.variation, 0, 0.95)
    const mode = S.shape
    const orbit = mode === 'orbit'
    const trailN = Math.round(clamp(S.ex2, 0, 1) * 5)
    const DT = 0.007
    const at = (p: SwirlP, uu: number, tt: number): [number, number, number] => {
      const rr = orbit ? p.r0 : mode === 'out' ? 1 - Math.pow(1 - uu, 1.6) : Math.pow(1 - uu, 1.3)
      const rad = Rm * (0.05 + 0.95 * rr * (orbit ? 1 : 0.55 + 0.45 * p.r0))
      const ang = p.th0 + TAU * p.turn * tt + (orbit ? 0 : TAU * S.ex1 * uu)
      return [cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad * sq + p.yj * Rm * 0.05, Math.sin(ang)]
    }
    for (const p of P) {
      const u = frac(p.phase + p.loops * t)
      const fade = orbit ? 1 : smoothstep(0, 0.12, u) * (1 - smoothstep(0.82, 1, u))
      const tw = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(TAU * p.ft * t + p.pt))
      const [x, y, depth] = at(p, u, t)
      // 눕힌 고리에서는 뒤쪽이 어두워야 앞뒤가 읽힌다
      const back = sq < 0.98 ? 0.55 + 0.45 * (0.5 + 0.5 * depth) : 1
      const A = clamp(p.op * om * K.dim(p.sr) * fade * tw * back, 0, 1)
      if (A < 0.006) continue
      const m = lo + p.sr * ds
      const grow = orbit ? 1 : mode === 'out' ? 0.5 + 0.7 * u : 0.5 + 0.7 * (1 - u)
      const px = Math.max(0.5, SWIRL_BASE * scale * m * grow)
      const col = K.col(p)
      const core = sp.disc(px, clamp(S.soft * 0.6, 0, 1), col, K.blurPx(p, px), 'round', 0)
      for (let k = trailN; k >= 1; k--) {
        const uk = u - k * DT * p.loops
        if (!orbit && uk < 0) continue // 태어나기 전의 자리는 그리지 않는다
        const [qx, qy] = at(p, uk, t - k * DT)
        ctx.globalAlpha = clamp(A * 0.55 * (1 - k / (trailN + 1)), 0, 1)
        ctx.drawImage(core, qx - core.width / 2, qy - core.height / 2)
      }
      const glow = sp.disc(px * 2.8, 1, col, 0, 'round', 0)
      ctx.globalAlpha = clamp(A * 0.55, 0, 1)
      ctx.drawImage(glow, x - glow.width / 2, y - glow.height / 2)
      ctx.globalAlpha = A
      ctx.drawImage(core, x - core.width / 2, y - core.height / 2)
    }
  },

  flock(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as FlockP[]
    const { W, H, t, scale, om, lo, hi, ds } = K
    const kind = S.shape
    const base = deg2rad(S.angle)
    const unit = Math.min(W, H)
    const toward = K.view === 'toward'
    const margin = FLOCK_BASE * scale * hi * 1.3 + 6
    const draw = (p: FlockP, x: number, y: number, px: number, heading: number, a: number, blur: number): void => {
      const flaps = Math.max(1, Math.round(p.flapC * S.ex1))
      const fs = Math.round((Math.sin(TAU * flaps * t + p.flapP) + 1) * 4) // 날갯짓 9단계
      const spr = sp.glyph(kind, fs, px, K.col(p), blur)
      const w = spr.c.width * spr.s
      ctx.globalAlpha = clamp(a, 0, 1)
      ctx.save()
      ctx.translate(x, y)
      if (kind === 'bird') {
        ctx.rotate(heading)
        // 왼쪽으로 날 때 뒤집지 않으면 배를 위로 하고 난다
        if (Math.cos(heading) < 0) ctx.scale(1, -1)
      } else if (kind === 'butterfly') {
        ctx.rotate(heading + Math.PI / 2 + 0.25 * Math.sin(TAU * p.bobC * t + p.bobP))
      } else {
        ctx.rotate(0.22 * Math.sin(TAU * p.bobC * t + p.bobP))
      }
      ctx.drawImage(spr.c, -w / 2, -w / 2, w, w)
      ctx.restore()
    }
    if (toward) {
      for (const p of P) {
        const u = frac(clusterPhase(p.phase, S.ex2) + p.loops * t)
        const q = towardAt(p, u, K)
        const a = p.op * om * smoothstep(0, 0.10, u) * (1 - smoothstep(0.90, 1, u)) * K.dim(p.sr) * q.f
        if (a < 0.004) continue
        const m = lo + p.sr * ds
        const px = Math.max(1.5, FLOCK_BASE * scale * m * (0.10 + 4.2 * q.g))
        const blur = S.bokeh * smoothstep(0.5, 1, q.g) * px * 0.5 + K.haze(q.hz, px) + K.blurPx(p, px)
        draw(p, q.x, q.y, px, p.th + p.aj * S.variation * 0.5, a, blur)
      }
      return
    }
    for (const p of P) {
      const m = lo + p.sr * ds
      const px = Math.max(1.5, FLOCK_BASE * scale * m)
      const heading = base + p.aj * S.variation * 0.7
      const f = flowOf(W, H, heading, margin)
      const prog = frac(clusterPhase(p.phase, S.ex2) + p.loops * t)
      const lane = 0.5 + (p.lane - 0.5) * (1 - 0.45 * clamp(S.ex2, 0, 1))
      const bobA = TAU * p.bobC * t + p.bobP
      const side = p.bobF * unit * Math.sin(bobA)
      const x = flowX(f, prog, lane, side)
      const y = flowY(f, prog, lane, side)
      const blur = S.bokeh * smoothstep(0.55, 1, p.sr) * px * 0.55 + K.blurPx(p, px)
      // 오르내릴 때 고개도 같이 든다
      draw(p, x, y, px, heading + 0.18 * Math.cos(bobA), p.op * om * K.dim(p.sr), blur)
    }
  },

  sweep(ctx, env) {
    const { S, sp, K } = env
    const P = env.P as SweepP[]
    const { W, H, t, om, lo, ds } = K
    const KINDS = ['branch', 'blade', 'blob']
    const base = deg2rad(S.angle)
    const dur = clamp(S.ex1, 0.02, 1)
    for (const p of P) {
      const u = frac(p.phase + p.cyc * t)
      if (u >= dur) continue
      const e = u / dur
      const m = lo + p.sr * ds
      const R = Math.max(4, SWEEP_R * H * m)
      const a = base + p.aj * S.variation * 0.8
      const f = flowOf(W, H, a, R * 1.05)
      const lane = 0.5 + (p.lane - 0.5) * 0.8
      const x = flowX(f, e, lane, 0)
      const y = flowY(f, e, lane, 0)
      const kind = S.shape === 'mix' ? KINDS[p.kind % 3]! : S.shape
      // 흐림은 크기에 비례한다. 큰 것일수록 렌즈에 가까워 더 뭉개진다.
      const blur = S.bokeh * R * 0.16 + K.blurPx(p, R * 0.3)
      const spr = sp.glyph(kind, p.vr, R, K.col(p), blur)
      const w = spr.c.width * spr.s
      ctx.globalAlpha = clamp(p.op * om, 0, 1)
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(p.rot0 + S.ex2 * p.rotV * e * 2.4)
      ctx.drawImage(spr.c, -w / 2, -w / 2, w, w)
      ctx.restore()
    }
  },

  inkline(ctx, env) {
    const { S, K } = env
    const P = env.P as InkP[]
    const { W, H, t, scale, om, lo, ds, diag } = K
    const base = deg2rad(S.angle)
    const NS = 44
    const vari = clamp(S.ex1, 0, 1)
    const lx = new Float64Array(NS + 1)
    const ly = new Float64Array(NS + 1)
    const rx = new Float64Array(NS + 1)
    const ry = new Float64Array(NS + 1)
    for (const p of P) {
      const u = frac(p.phase + p.cyc * t)
      // 머리가 먼저 달려 나가고, 꼬리가 뒤따라 걷힌다. 보이는 것은 그 사이 구간이다.
      const head = smoothstep(0, 0.42, u)
      const tail = smoothstep(0.50, 0.98, u)
      if (head - tail < 0.004) continue
      const A = clamp(p.op * om, 0, 1)
      if (A < 0.004) continue
      const m = lo + p.sr * ds
      const wb = Math.max(0.8, INK_BASE * scale * m)
      const a = base + p.aj * 0.5
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      const L = S.ex2 * 0.55 * diag * (0.6 + 0.8 * p.len)
      const ox = p.x0 * W - ca * L * 0.5
      const oy = p.y0 * H - sa * L * 0.5
      const wig = S.variation * 0.9 * Math.sin(TAU * p.wc * t + p.wp)
      const px = (s: number): number => {
        const l = L * (p.a1 * Math.sin(TAU * p.k1 * s + p.p1 + wig) + p.a2 * Math.sin(TAU * p.k2 * s + p.p2 - wig * 1.7)) * (0.25 + 0.75 * s)
        return ox + ca * L * s - sa * l
      }
      const py = (s: number): number => {
        const l = L * (p.a1 * Math.sin(TAU * p.k1 * s + p.p1 + wig) + p.a2 * Math.sin(TAU * p.k2 * s + p.p2 - wig * 1.7)) * (0.25 + 0.75 * s)
        return oy + sa * L * s + ca * l
      }
      const width = (s: number): number => {
        const beat = Math.pow(Math.abs(Math.sin(TAU * (p.k1 * 1.3 + 0.7) * s + p.p2)), 1.6)
        return wb * (1 - vari + vari * (0.14 + 0.86 * beat)) * smoothstep(tail, tail + 0.07, s)
      }
      // 중심선을 따라 좌우로 벌린 윤곽을 한 번에 채운다. 마디마다 선을 그으면 겹친 자리가 진해진다.
      const span = head - tail
      const ds2 = Math.max(1e-4, span / NS)
      for (let i = 0; i <= NS; i++) {
        const s = tail + span * (i / NS)
        const x = px(s)
        const y = py(s)
        let tx = px(s + ds2) - px(s - ds2)
        let ty = py(s + ds2) - py(s - ds2)
        const tl = Math.hypot(tx, ty) || 1
        tx /= tl
        ty /= tl
        const hw = width(s) * 0.5
        lx[i] = x - ty * hw
        ly[i] = y + tx * hw
        rx[i] = x + ty * hw
        ry[i] = y - tx * hw
      }
      const col = 'rgb(' + K.col(p) + ')'
      ctx.globalAlpha = A
      ctx.fillStyle = col
      ctx.beginPath()
      ctx.moveTo(lx[0]!, ly[0]!)
      for (let i = 1; i <= NS; i++) ctx.lineTo(lx[i]!, ly[i]!)
      for (let i = NS; i >= 0; i--) ctx.lineTo(rx[i]!, ry[i]!)
      ctx.closePath()
      ctx.fill()
      // 머리의 방울. 달리는 동안만 맺혀 있고 다 뻗으면 줄기 굵기로 가라앉는다.
      const hr = Math.max(width(head) * 0.5, wb * (0.55 + 0.75 * vari) * (head < 1 ? 1 : 0.5))
      ctx.beginPath()
      ctx.arc(px(head), py(head), hr, 0, TAU)
      ctx.fill()
      // 줄기에 맺힌 방울과 튄 점
      for (let j = 0; j < 6; j++) {
        const s = hash2(p.sd, j)
        if (s <= tail + 0.02 || s >= head - 0.02) continue
        const big = j < 3
        const r = big ? wb * (0.7 + 1.3 * hash2(p.sd, j + 50)) * (0.4 + 0.6 * vari) : wb * (0.18 + 0.3 * hash2(p.sd, j + 50))
        if (r < 0.4) continue
        const off = big ? 0 : (hash2(p.sd, j + 90) - 0.5) * wb * 14
        ctx.beginPath()
        ctx.arc(px(s) - sa * off, py(s) + ca * off, r, 0, TAU)
        ctx.fill()
      }
    }
  },
}

/** 프레임 컨텍스트만으로 판정하는 헬퍼가 필요해지면 여기에 둔다. */
export type { FrameK }
