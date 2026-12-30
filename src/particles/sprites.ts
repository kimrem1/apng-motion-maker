/**
 * 스프라이트 캐시(LRU · 개수와 메모리 상한)와 입자 비트맵 공장.
 *
 * 크기·흐림을 잘게 나누면 입자마다 다른 스프라이트가 생겨 캐시가 매 프레임 뒤집힌다.
 * 작을 때는 절대 단계, 커지면 비율 단계(5.5%)로 사다리를 만들어 서로 나눠 쓰게 한다.
 * 큰 입자에서 5% 차이는 눈에 띄지 않지만 캐시 적중률은 수 배로 올라간다.
 * 키에 양자화된 파라미터가 전부 들어가므로 오래된 항목이 잘못 그려질 일은 없다 —
 * 지우는 것은 메모리 문제일 뿐이다.
 */
import { TAU, clamp } from './util'

const LQS = Math.log(1.055)
const qsize = (v: number, min: number): number =>
  v <= min * 8
    ? Math.round(v / min) * min
    : Math.round(Math.exp(Math.round(Math.log(v) / LQS) * LQS) * 100) / 100

// 흐림은 절대 픽셀이 아니라 '크기 대비 비율' 사다리로 스냅한다. 절대값으로 나누면
// 크기 사다리와 곱해져 조합이 폭발하지만, 비율로 묶으면 큰 입자와 작은 입자가 같은 칸을 쓴다.
const BRAT = [0, 0.05, 0.10, 0.16, 0.24, 0.34, 0.46, 0.60, 0.78, 1.00, 1.30, 1.70, 2.20]
function qblur(v: number, px: number): number {
  if (!(v > 0.15)) return 0
  const r = v / Math.max(px, 0.3)
  let b = 0
  let d = 1e9
  for (const br of BRAT) {
    const e = Math.abs(br - r)
    if (e < d) {
      d = e
      b = br
    }
  }
  const out = Math.round(b * px * 100) / 100
  return out > 0.15 ? out : 0
}

export function hexPath(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  rot: number,
): void {
  g.beginPath()
  for (let k = 0; k < 6; k++) {
    const a = rot + (k * Math.PI) / 3
    const X = cx + Math.cos(a) * r
    const Y = cy + Math.sin(a) * r
    if (k) g.lineTo(X, Y)
    else g.moveTo(X, Y)
  }
  g.closePath()
}

const ctx2d = (c: HTMLCanvasElement): CanvasRenderingContext2D => {
  const g = c.getContext('2d')
  if (!g) throw new Error('2d context unavailable')
  return g
}

// ---------- 실루엣 글리프 ----------
// 전부 반지름 1 인 단위 좌표에 그린다. 호출하는 쪽이 translate / scale 을 걸어 둔다.
// 난수는 (variant, 순번) 정수 해시뿐이라 같은 variant 는 언제나 같은 모양이다.

/** 실루엣 스프라이트. s 는 그릴 때 곱해야 하는 배율이다 (큰 것은 줄여서 만들어 둔다). */
export interface Spr {
  c: HTMLCanvasElement
  s: number
}

function gh(a: number, b: number): number {
  let x = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b)) | 0
  x ^= x >>> 15
  x = Math.imul(x, 0x2c1b3c6d)
  x ^= x >>> 12
  x = Math.imul(x, 0x297a2d39)
  x ^= x >>> 15
  return (x >>> 0) / 4294967296
}

function starPath(g: CanvasRenderingContext2D, n: number, ro: number, ri: number): void {
  g.beginPath()
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? ri : ro
    const a = (i * Math.PI) / n - Math.PI / 2
    const x = Math.cos(a) * r
    const y = Math.sin(a) * r
    if (i) g.lineTo(x, y)
    else g.moveTo(x, y)
  }
  g.closePath()
}

/** 새. 오른쪽(+x)을 보고 난다. f = -1(날개 내림) … 1(날개 올림). */
function birdPath(g: CanvasRenderingContext2D, f: number): void {
  const af = Math.abs(f)
  // 먼 쪽 날개: 조금 작고 앞으로 나가 있어 두 장이 겹쳐 보이지 않는다
  g.beginPath()
  g.moveTo(0.26, -0.02)
  g.quadraticCurveTo(0.34 - 0.04 * af, -0.52 * f, 0.16 - 0.10 * af, -0.82 * f)
  g.quadraticCurveTo(-0.02, -0.34 * f, -0.10, 0.02)
  g.closePath()
  g.fill()
  // 가까운 쪽 날개
  g.beginPath()
  g.moveTo(0.20, -0.03)
  g.quadraticCurveTo(0.14 - 0.06 * af, -0.62 * f, -0.30 - 0.12 * af, -0.98 * f)
  g.quadraticCurveTo(-0.34, -0.36 * f, -0.24, 0.03)
  g.closePath()
  g.fill()
  // 몸통
  g.beginPath()
  g.ellipse(0, 0, 0.44, 0.125, 0, 0, TAU)
  g.fill()
  // 머리와 부리
  g.beginPath()
  g.arc(0.43, -0.035, 0.115, 0, TAU)
  g.fill()
  g.beginPath()
  g.moveTo(0.50, -0.085)
  g.lineTo(0.76, -0.005)
  g.lineTo(0.50, 0.03)
  g.closePath()
  g.fill()
  // 꽁지
  g.beginPath()
  g.moveTo(-0.34, -0.07)
  g.lineTo(-0.92, -0.13)
  g.lineTo(-0.86, 0.10)
  g.lineTo(-0.34, 0.07)
  g.closePath()
  g.fill()
}

/** 박쥐. 정면에서 본 모양이라 좌우 대칭이다. */
function batPath(g: CanvasRenderingContext2D, f: number): void {
  for (const sx of [-1, 1]) {
    g.beginPath()
    g.moveTo(sx * 0.10, -0.10)
    g.quadraticCurveTo(sx * 0.45, -0.42 - 0.30 * f, sx * 1.0, -0.20 - 0.55 * f)
    g.quadraticCurveTo(sx * 0.86, 0.02 - 0.32 * f, sx * 0.74, 0.16 - 0.34 * f)
    g.quadraticCurveTo(sx * 0.62, -0.02 - 0.18 * f, sx * 0.48, 0.20 - 0.18 * f)
    g.quadraticCurveTo(sx * 0.36, 0.02 - 0.08 * f, sx * 0.20, 0.22)
    g.lineTo(sx * 0.06, 0.16)
    g.closePath()
    g.fill()
    // 귀
    g.beginPath()
    g.moveTo(sx * 0.02, -0.20)
    g.lineTo(sx * 0.12, -0.40)
    g.lineTo(sx * 0.15, -0.16)
    g.closePath()
    g.fill()
  }
  g.beginPath()
  g.ellipse(0, 0.02, 0.13, 0.22, 0, 0, TAU)
  g.fill()
  g.beginPath()
  g.arc(0, -0.17, 0.10, 0, TAU)
  g.fill()
}

/** 나비. 위에서 본 모양이고 위(-y)를 보고 난다. f 는 날개 벌어짐이다. */
function butterflyPath(g: CanvasRenderingContext2D, f: number): void {
  const w = 0.22 + 0.78 * ((f + 1) / 2)
  for (const sx of [-1, 1]) {
    g.beginPath()
    g.moveTo(0, -0.12)
    g.bezierCurveTo(sx * 0.30 * w, -1.05, sx * 1.05 * w, -0.86, sx * 0.86 * w, -0.24)
    g.bezierCurveTo(sx * 0.74 * w, 0.02, sx * 0.24 * w, 0.06, 0, 0.02)
    g.closePath()
    g.fill()
    g.beginPath()
    g.moveTo(0, 0.04)
    g.bezierCurveTo(sx * 0.50 * w, 0.02, sx * 0.80 * w, 0.42, sx * 0.50 * w, 0.78)
    g.bezierCurveTo(sx * 0.30 * w, 0.94, sx * 0.08 * w, 0.52, 0, 0.26)
    g.closePath()
    g.fill()
  }
  g.beginPath()
  g.ellipse(0, 0.06, 0.055, 0.46, 0, 0, TAU)
  g.fill()
}

/** 각진 조각. variant 마다 꼭짓점 수와 길쭉함이 다르다. */
function shardPath(g: CanvasRenderingContext2D, v: number): void {
  const n = 3 + (v % 3)
  const squash = 0.42 + 0.5 * gh(v * 31 + 7, 99)
  g.beginPath()
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.15 + 0.7 * gh(v * 31 + 7, i)) / n) * TAU
    const r = 0.5 + 0.5 * gh(v * 17 + 3, i)
    const x = Math.cos(a) * r
    const y = Math.sin(a) * r * squash
    if (i) g.lineTo(x, y)
    else g.moveTo(x, y)
  }
  g.closePath()
}

function featherPath(g: CanvasRenderingContext2D, v: number): void {
  const lean = (gh(v * 13 + 1, 0) - 0.5) * 0.16
  g.beginPath()
  g.moveTo(lean, -1)
  g.bezierCurveTo(0.46, -0.62, 0.40, 0.34, 0.05, 0.86)
  g.lineTo(0.02, 1)
  g.lineTo(-0.02, 1)
  g.lineTo(-0.05, 0.86)
  g.bezierCurveTo(-0.40, 0.34, -0.46, -0.62, lean, -1)
  g.closePath()
  g.fill()
  // 깃이 갈라진 자리. 매끈한 타원이면 깃털이 아니라 잎이다.
  g.save()
  g.globalCompositeOperation = 'destination-out'
  for (let i = 0; i < 3; i++) {
    const side = gh(v * 13 + 1, i + 1) < 0.5 ? -1 : 1
    const y = -0.55 + 0.42 * i + 0.16 * gh(v * 13 + 1, i + 5)
    g.beginPath()
    g.moveTo(side * 0.5, y - 0.02)
    g.lineTo(side * 0.07, y + 0.13)
    g.lineTo(side * 0.5, y + 0.07)
    g.closePath()
    g.fill()
  }
  g.restore()
}

/** 전경 가지. 가로로 긴 줄기에 곁가지가 붙는다. 흐려서 쓰는 것이라 대강의 덩어리면 된다. */
function branchPath(g: CanvasRenderingContext2D, v: number): void {
  const N = 7
  const xs: number[] = []
  const ys: number[] = []
  const ws: number[] = []
  for (let i = 0; i < N; i++) {
    const u = i / (N - 1)
    xs.push(-1 + 2 * u)
    ys.push((gh(v * 7 + 11, i) - 0.5) * 0.30 + (u - 0.5) * (gh(v * 7 + 11, 40) - 0.5) * 0.8)
    ws.push(0.17 * (1 - 0.72 * u) + 0.02)
  }
  g.beginPath()
  g.moveTo(xs[0]!, ys[0]! - ws[0]!)
  for (let i = 1; i < N; i++) g.lineTo(xs[i]!, ys[i]! - ws[i]!)
  for (let i = N - 1; i >= 0; i--) g.lineTo(xs[i]!, ys[i]! + ws[i]!)
  g.closePath()
  g.fill()
  const forks = 2 + (v % 3)
  for (let k = 0; k < forks; k++) {
    const i = 1 + ((gh(v * 7 + 11, 60 + k) * (N - 2)) | 0)
    const side = k % 2 ? 1 : -1
    const a = side * (0.45 + 0.75 * gh(v * 7 + 11, 70 + k))
    const len = 0.30 + 0.38 * gh(v * 7 + 11, 80 + k)
    const bw = ws[i]! * 0.62
    const ex = xs[i]! + Math.cos(a) * len
    const ey = ys[i]! + Math.sin(a) * len
    g.beginPath()
    g.moveTo(xs[i]! - bw, ys[i]!)
    g.lineTo(ex, ey)
    g.lineTo(xs[i]! + bw, ys[i]!)
    g.closePath()
    g.fill()
    if (gh(v * 7 + 11, 90 + k) < 0.6) {
      // 가지 끝의 잎
      g.beginPath()
      g.ellipse(ex, ey, 0.17, 0.065, a, 0, TAU)
      g.fill()
    }
  }
}

function bladePath(g: CanvasRenderingContext2D, v: number): void {
  const b1 = 0.30 + 0.26 * gh(v * 5 + 2, 0)
  const b2 = (gh(v * 5 + 2, 1) - 0.5) * 0.24
  g.beginPath()
  g.moveTo(-1, 0.02)
  g.quadraticCurveTo(-0.05, -b1 * 1.6, 1, 0.06)
  g.quadraticCurveTo(0.10, b2 + 0.10, -1, 0.02)
  g.closePath()
}

function blobPath(g: CanvasRenderingContext2D, v: number): void {
  const N = 9
  const px: number[] = []
  const py: number[] = []
  for (let i = 0; i < N; i++) {
    const a = (i / N) * TAU
    const r = 0.52 + 0.42 * gh(v * 3 + 9, i)
    px.push(Math.cos(a) * r)
    py.push(Math.sin(a) * r * 0.78)
  }
  g.beginPath()
  g.moveTo((px[N - 1]! + px[0]!) / 2, (py[N - 1]! + py[0]!) / 2)
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N
    g.quadraticCurveTo(px[i]!, py[i]!, (px[i]! + px[j]!) / 2, (py[i]! + py[j]!) / 2)
  }
  g.closePath()
}

/** 단위 좌표에 글리프 하나를 그린다. 호출 전에 중심 이동과 배율이 걸려 있어야 한다. */
function drawGlyph(g: CanvasRenderingContext2D, kind: string, v: number, css: string): void {
  const solid = 'rgba(' + css + ',1)'
  g.fillStyle = solid
  switch (kind) {
    case 'heart': {
      g.beginPath()
      g.moveTo(0, 0.86)
      g.bezierCurveTo(-1.18, 0.06, -0.76, -0.98, 0, -0.38)
      g.bezierCurveTo(0.76, -0.98, 1.18, 0.06, 0, 0.86)
      g.closePath()
      g.fill()
      // 볼록해 보이게 하는 작은 반사광
      g.fillStyle = 'rgba(255,255,255,0.30)'
      g.beginPath()
      g.ellipse(-0.36, -0.34, 0.20, 0.12, -0.6, 0, TAU)
      g.fill()
      return
    }
    case 'star': {
      starPath(g, 5, 0.98, 0.44)
      g.lineJoin = 'round'
      g.fill()
      return
    }
    case 'bubble': {
      const rg = g.createRadialGradient(0, 0, 0.35, 0, 0, 0.92)
      rg.addColorStop(0, 'rgba(' + css + ',0.03)')
      rg.addColorStop(0.8, 'rgba(' + css + ',0.16)')
      rg.addColorStop(1, 'rgba(' + css + ',0.42)')
      g.fillStyle = rg
      g.beginPath()
      g.arc(0, 0, 0.92, 0, TAU)
      g.fill()
      g.strokeStyle = 'rgba(' + css + ',0.85)'
      g.lineWidth = 0.055
      g.stroke()
      g.fillStyle = 'rgba(255,255,255,0.80)'
      g.beginPath()
      g.ellipse(-0.40, -0.44, 0.20, 0.10, -0.75, 0, TAU)
      g.fill()
      g.fillStyle = 'rgba(255,255,255,0.35)'
      g.beginPath()
      g.ellipse(0.46, 0.46, 0.10, 0.05, -0.75, 0, TAU)
      g.fill()
      return
    }
    case 'rect': {
      g.fillRect(-0.62, -0.88, 1.24, 1.76)
      // 종이의 접힌 결. 한쪽이 살짝 밝다.
      const lg = g.createLinearGradient(-0.62, 0, 0.62, 0)
      lg.addColorStop(0, 'rgba(255,255,255,0.22)')
      lg.addColorStop(0.5, 'rgba(255,255,255,0)')
      lg.addColorStop(1, 'rgba(0,0,0,0.16)')
      g.fillStyle = lg
      g.fillRect(-0.62, -0.88, 1.24, 1.76)
      return
    }
    case 'ribbon': {
      g.beginPath()
      const hw = 0.17
      for (let i = 0; i <= 12; i++) {
        const y = -1 + (2 * i) / 12
        const x = 0.26 * Math.sin(y * Math.PI * 1.2 + v) - hw
        if (i) g.lineTo(x, y)
        else g.moveTo(x, y)
      }
      for (let i = 12; i >= 0; i--) {
        const y = -1 + (2 * i) / 12
        g.lineTo(0.26 * Math.sin(y * Math.PI * 1.2 + v) + hw, y)
      }
      g.closePath()
      g.fill()
      return
    }
    case 'circle': {
      g.beginPath()
      g.arc(0, 0, 0.78, 0, TAU)
      g.fill()
      return
    }
    case 'tri': {
      g.beginPath()
      g.moveTo(0, -0.92)
      g.lineTo(0.86, 0.66)
      g.lineTo(-0.86, 0.66)
      g.closePath()
      g.fill()
      return
    }
    case 'shard': {
      shardPath(g, v)
      g.fill()
      return
    }
    case 'feather': {
      featherPath(g, v)
      return
    }
    case 'strip': {
      g.beginPath()
      g.moveTo(-0.07, -1)
      g.lineTo(0.13, -0.28)
      g.lineTo(0.05, 1)
      g.lineTo(-0.11, 0.36)
      g.closePath()
      g.fill()
      return
    }
    case 'bird': {
      birdPath(g, v / 4 - 1)
      return
    }
    case 'bat': {
      batPath(g, v / 4 - 1)
      return
    }
    case 'butterfly': {
      butterflyPath(g, v / 4 - 1)
      return
    }
    case 'branch': {
      branchPath(g, v)
      return
    }
    case 'blade': {
      bladePath(g, v)
      g.fill()
      return
    }
    default: {
      blobPath(g, v)
      g.fill()
    }
  }
}

// 큰 글리프를 제 크기로 만들면 4000px 캔버스에서 한 장이 수천만 픽셀이다.
// 흐린 것은 어차피 해상도가 필요 없으니 더 작게 만들어 늘여 그린다.
const GLYPH_CAP = 384
const GLYPH_CAP_SOFT = 144

// 개수만으로 끊으면 두 가지가 동시에 어긋난다. 작은 스프라이트는 한 프레임 분량이 상한을 넘겨
// 매 프레임 전부 다시 그려지고, 큰 스프라이트는 몇 백 장만으로 수 GB를 물고 있는다.
// 그래서 개수와 픽셀 총량을 함께 본다.
const SPRITE_MAX = 4096
const SPRITE_PX_MAX = 48e6

export class SpriteCache {
  private map = new Map<string, HTMLCanvasElement>()
  private px = 0

  clear(): void {
    this.map = new Map()
    this.px = 0
  }

  private get(k: string): HTMLCanvasElement | undefined {
    const v = this.map.get(k)
    if (v !== undefined) {
      this.map.delete(k)
      this.map.set(k, v)
    }
    return v
  }

  private set(k: string, v: HTMLCanvasElement): HTMLCanvasElement {
    this.map.set(k, v)
    this.px += v.width * v.height
    if (this.map.size > SPRITE_MAX || this.px > SPRITE_PX_MAX)
      for (const [ok, ov] of this.map) {
        if (this.map.size <= SPRITE_MAX * 0.85 && this.px <= SPRITE_PX_MAX * 0.85) break
        if (ok === k) continue // 방금 넣은 것은 곧바로 쓰이므로 남긴다
        this.map.delete(ok)
        this.px -= ov.width * ov.height
      }
    return v
  }

  /** 둥근 입자. soft 0=또렷한 원반(보케) … 1=부드러운 글로우. blur>0이면 아웃포커스. rim=조리개 테두리. */
  disc(
    px: number,
    soft: number,
    css: string,
    blur: number,
    shape: string,
    rim: number,
  ): HTMLCanvasElement {
    px = Math.max(0.3, qsize(px, 0.25))
    blur = qblur(blur || 0, px)
    soft = Math.round(clamp(soft, 0, 1) * 8) / 8
    rim = Math.round(clamp(rim || 0, 0, 1) * 4) / 4
    shape = shape || 'round'
    const key = 'd' + px + '|' + soft + '|' + blur + '|' + shape + '|' + rim + '|' + css
    const hit = this.get(key)
    if (hit) return hit
    const R = px
    const pad = Math.ceil(blur * 2.6) + 2
    const S = Math.max(3, Math.ceil(R * 2) + 2 + pad * 2)
    const c = document.createElement('canvas')
    c.width = c.height = S
    const g = ctx2d(c)
    const cx = S / 2
    if (blur > 0) g.filter = 'blur(' + blur + 'px)'
    if (shape === 'hex' && R >= 3) {
      hexPath(g, cx, cx, R, 0.26)
      const grd = g.createRadialGradient(cx, cx, 0, cx, cx, R)
      grd.addColorStop(0, 'rgba(' + css + ',' + (0.92 - 0.48 * soft).toFixed(3) + ')')
      grd.addColorStop(0.72, 'rgba(' + css + ',' + (0.88 - 0.44 * soft).toFixed(3) + ')')
      grd.addColorStop(1, 'rgba(' + css + ',' + (0.96 - 0.5 * soft).toFixed(3) + ')')
      g.fillStyle = grd
      g.fill()
      if (rim > 0) {
        g.strokeStyle = 'rgba(' + css + ',' + clamp(rim, 0, 1).toFixed(3) + ')'
        g.lineWidth = Math.max(0.7, R * 0.13)
        g.stroke()
      }
    } else if (shape === 'ring' && R >= 3) {
      g.strokeStyle = 'rgba(' + css + ',0.92)'
      g.lineWidth = Math.max(0.8, R * (0.30 - 0.15 * soft))
      g.beginPath()
      g.arc(cx, cx, R * 0.80, 0, TAU)
      g.stroke()
    } else {
      const c0 = clamp(1 - (0.05 + 0.62 * soft), 0.02, 0.97)
      const grd = g.createRadialGradient(cx, cx, 0, cx, cx, R)
      grd.addColorStop(0, 'rgba(' + css + ',0.97)')
      grd.addColorStop(c0, 'rgba(' + css + ',' + (0.95 - 0.58 * soft).toFixed(3) + ')')
      grd.addColorStop(1, 'rgba(' + css + ',0)')
      g.fillStyle = grd
      g.fillRect(0, 0, S, S)
      if (rim > 0 && R >= 3) {
        g.strokeStyle = 'rgba(' + css + ',' + clamp(rim * 0.85, 0, 1).toFixed(3) + ')'
        g.lineWidth = Math.max(0.7, R * 0.11)
        g.beginPath()
        g.arc(cx, cx, R * 0.93, 0, TAU)
        g.stroke()
      }
    }
    g.filter = 'none'
    return this.set(key, c)
  }

  /** 빗줄기: 위는 흐리고 아래(진행 방향)가 진함 */
  streak(wpx: number, lpx: number, css: string, blur: number): HTMLCanvasElement {
    const w = Math.max(0.75, qsize(wpx, 0.5))
    const l = Math.max(2, Math.round(qsize(lpx, 1)))
    const b = qblur(blur || 0, w)
    const key = 's' + w + '|' + l + '|' + b + '|' + css
    const hit = this.get(key)
    if (hit) return hit
    const bl = Math.max(0.4, w * 0.28) + b
    const pad = Math.ceil(bl * 2.6) + 2
    const c = document.createElement('canvas')
    c.width = Math.ceil(w + pad * 2)
    c.height = Math.ceil(l + pad * 2)
    const g = ctx2d(c)
    const grd = g.createLinearGradient(0, pad, 0, pad + l)
    grd.addColorStop(0, 'rgba(' + css + ',0)')
    grd.addColorStop(0.5, 'rgba(' + css + ',0.55)')
    grd.addColorStop(1, 'rgba(' + css + ',1)')
    g.filter = 'blur(' + bl.toFixed(2) + 'px)'
    g.fillStyle = grd
    g.beginPath()
    if (typeof g.roundRect === 'function') g.roundRect(pad, pad, w, l, w / 2)
    else g.rect(pad, pad, w, l)
    g.fill()
    g.filter = 'none'
    return this.set(key, c)
  }

  /**
   * 반짝임 별: 가늘고 긴 바늘 갈래 + 보조 갈래 + 흰 코어.
   * 다각형 하나로 채우면 골짜기까지 메워져 뭉툭해지므로, 갈래를 개별 그라데이션 삼각형으로 그린다.
   */
  sparkle(
    px: number,
    css: string,
    spikes: number,
    soft: number,
    ratio: number,
    blur: number,
  ): HTMLCanvasElement {
    px = Math.max(3, Math.round(qsize(px, 1)))
    soft = Math.round(clamp(soft, 0, 1) * 4) / 4
    spikes = spikes === 6 ? 6 : 4
    ratio = Math.round(clamp(ratio, 0, 0.8) * 8) / 8
    blur = qblur(blur || 0, px * 0.5)
    const key = 'k' + px + '|' + css + '|' + spikes + '|' + soft + '|' + ratio + '|' + blur
    const hit = this.get(key)
    if (hit) return hit
    const S0 = Math.max(10, px * 2 + 4)
    const pad = blur > 0 ? Math.ceil(blur * 2.6) + 2 : 0
    const S = S0 + pad * 2
    const c = document.createElement('canvas')
    c.width = c.height = S
    const g = ctx2d(c)
    const cx = S / 2
    const R = S0 / 2 - 2
    if (blur > 0) g.filter = 'blur(' + blur + 'px)'
    const gl = g.createRadialGradient(cx, cx, 0, cx, cx, R * (0.28 + 0.34 * soft)) // 중심 글로우
    gl.addColorStop(0, 'rgba(' + css + ',0.88)')
    gl.addColorStop(0.45, 'rgba(' + css + ',0.26)')
    gl.addColorStop(1, 'rgba(' + css + ',0)')
    g.fillStyle = gl
    g.fillRect(0, 0, S, S)
    const w0 = Math.max(0.55, R * (0.05 + 0.055 * soft))
    const spike = (ang: number, len: number, wid: number, a: number): void => {
      if (len < 1) return
      g.save()
      g.translate(cx, cx)
      g.rotate(ang)
      const lg = g.createLinearGradient(0, 0, len, 0)
      lg.addColorStop(0, 'rgba(' + css + ',' + a + ')')
      lg.addColorStop(0.16, 'rgba(' + css + ',' + (a * 0.5).toFixed(3) + ')')
      lg.addColorStop(1, 'rgba(' + css + ',0)')
      g.fillStyle = lg
      g.beginPath()
      g.moveTo(0, -wid)
      g.lineTo(len, 0)
      g.lineTo(0, wid)
      g.closePath()
      g.fill()
      g.restore()
    }
    for (let i = 0; i < spikes; i++) spike((i * TAU) / spikes, R, w0, 0.95) // 주 갈래
    if (ratio > 0)
      for (let i = 0; i < spikes; i++) spike(((i + 0.5) * TAU) / spikes, R * ratio, w0 * 0.7, 0.5) // 보조 갈래
    const co = g.createRadialGradient(cx, cx, 0, cx, cx, Math.max(0.9, R * 0.14)) // 흰 코어
    co.addColorStop(0, 'rgba(255,255,255,0.96)')
    co.addColorStop(0.45, 'rgba(' + css + ',0.8)')
    co.addColorStop(1, 'rgba(' + css + ',0)')
    g.fillStyle = co
    g.fillRect(0, 0, S, S)
    g.filter = 'none'
    return this.set(key, c)
  }

  /** 먼지 알갱이: 또렷한 심 + 넓고 옅은 후광(역광에 뜬 먼지의 특징) */
  dust(px: number, css: string, glow: number, soft: number, blur: number): HTMLCanvasElement {
    px = Math.max(0.3, qsize(px, 0.25))
    glow = Math.round(clamp(glow, 0, 1) * 4) / 4
    soft = Math.round(clamp(soft, 0, 1) * 4) / 4
    blur = qblur(blur || 0, px)
    const key = 'm' + px + '|' + glow + '|' + soft + '|' + blur + '|' + css
    const hit = this.get(key)
    if (hit) return hit
    const R = px * (1 + 2.4 * glow)
    const pad = Math.ceil(blur * 2.6) + 2
    const S = Math.max(3, Math.ceil(R * 2) + 2 + pad * 2)
    const c = document.createElement('canvas')
    c.width = c.height = S
    const g = ctx2d(c)
    const cx = S / 2
    if (blur > 0) g.filter = 'blur(' + blur + 'px)'
    if (glow > 0 && R > px) {
      const hg = g.createRadialGradient(cx, cx, 0, cx, cx, R)
      hg.addColorStop(0, 'rgba(' + css + ',' + (0.32 * glow).toFixed(3) + ')')
      hg.addColorStop(0.32, 'rgba(' + css + ',' + (0.11 * glow).toFixed(3) + ')')
      hg.addColorStop(1, 'rgba(' + css + ',0)')
      g.fillStyle = hg
      g.fillRect(0, 0, S, S)
    }
    const c0 = clamp(1 - (0.08 + 0.55 * soft), 0.05, 0.95)
    const cg = g.createRadialGradient(cx, cx, 0, cx, cx, Math.max(0.3, px))
    cg.addColorStop(0, 'rgba(' + css + ',0.98)')
    cg.addColorStop(c0, 'rgba(' + css + ',' + (0.92 - 0.5 * soft).toFixed(3) + ')')
    cg.addColorStop(1, 'rgba(' + css + ',0)')
    g.fillStyle = cg
    g.fillRect(0, 0, S, S)
    g.filter = 'none'
    return this.set(key, c)
  }

  /**
   * 실루엣 글리프. px 는 반지름이다. 돌려주는 s 를 곱해 그려야 제 크기가 된다.
   *
   * 큰 것과 흐린 것은 상한 크기로 한 번만 만들어 나눠 쓴다. 흐림은 크기 대비 비율이라
   * (qblur) 상한에 걸린 스프라이트는 크기가 달라도 같은 한 장이다.
   */
  glyph(kind: string, variant: number, px: number, css: string, blur: number): Spr {
    px = Math.max(1, qsize(px, 0.5))
    blur = qblur(blur || 0, px)
    const ratio = blur / px
    const cap = ratio >= 0.08 ? GLYPH_CAP_SOFT : GLYPH_CAP
    const capped = px > cap
    const R = capped ? cap : px
    const s = px / R
    const b = capped ? Math.round(ratio * cap * 100) / 100 : blur
    const key = 'g' + kind + '|' + variant + '|' + R + '|' + b + '|' + css
    const hit = this.get(key)
    if (hit) return { c: hit, s }
    const pad = Math.ceil(b * 2.6) + 2
    const S = Math.max(3, Math.ceil(R * 2) + 2 + pad * 2)
    const c = document.createElement('canvas')
    c.width = c.height = S
    const g = ctx2d(c)
    if (b > 0) g.filter = 'blur(' + b + 'px)'
    g.translate(S / 2, S / 2)
    g.scale(R, R)
    drawGlyph(g, kind, variant, css)
    g.filter = 'none'
    return { c: this.set(key, c), s }
  }

  /** 꽃잎 / 나뭇잎 */
  petal(px: number, blur: number, css: string, kind: string): HTMLCanvasElement {
    px = Math.max(2, Math.round(qsize(px, 1)))
    blur = qblur(blur || 0, px * 0.6)
    const key = 't' + px + '|' + blur + '|' + kind + '|' + css
    const hit = this.get(key)
    if (hit) return hit
    const leaf = kind === 'leaf'
    const w = Math.max(2, Math.round(px * (leaf ? 0.54 : 0.72)))
    const h = Math.max(3, Math.round(px))
    const pad = Math.ceil(blur * 2.6) + 3
    const c = document.createElement('canvas')
    c.width = w + pad * 2
    c.height = h + pad * 2
    const g = ctx2d(c)
    const cx = c.width / 2
    const top = pad
    const bot = pad + h
    const hw = w / 2
    if (blur > 0) g.filter = 'blur(' + blur + 'px)'
    g.beginPath()
    if (leaf) {
      // 잎: 밑동이 좁고 가운데가 넓으며 끝이 뾰족
      g.moveTo(cx, top)
      g.bezierCurveTo(cx + hw * 0.98, top + h * 0.28, cx + hw * 0.72, bot - h * 0.08, cx, bot)
      g.bezierCurveTo(cx - hw * 0.72, bot - h * 0.08, cx - hw * 0.98, top + h * 0.28, cx, top)
    } else {
      // 꽃잎: 밑동은 좁고 끝으로 갈수록 넓어지며 끝에 얕은 홈(벚꽃)
      const nt = h * 0.10
      g.moveTo(cx, bot)
      g.bezierCurveTo(cx + hw * 0.40, bot - h * 0.32, cx + hw, top + h * 0.32, cx + hw * 0.50, top + nt)
      g.quadraticCurveTo(cx + hw * 0.22, top - nt * 0.20, cx, top + nt)
      g.quadraticCurveTo(cx - hw * 0.22, top - nt * 0.20, cx - hw * 0.50, top + nt)
      g.bezierCurveTo(cx - hw, top + h * 0.32, cx - hw * 0.40, bot - h * 0.32, cx, bot)
    }
    g.closePath()
    // 길이 방향 음영: 밑동과 끝은 살짝 비치고 가운데가 진해 부피가 생긴다
    const lg = g.createLinearGradient(0, top, 0, bot)
    lg.addColorStop(0, 'rgba(' + css + ',0.70)')
    lg.addColorStop(0.42, 'rgba(' + css + ',1)')
    lg.addColorStop(1, 'rgba(' + css + ',0.74)')
    g.fillStyle = lg
    g.fill()
    g.save()
    g.clip() // 말린 결: 한쪽에 치우친 밝은 띠 + 반대쪽 그늘
    const cg = g.createLinearGradient(cx - hw, 0, cx + hw, 0)
    cg.addColorStop(0, 'rgba(255,255,255,0)')
    cg.addColorStop(0.34, 'rgba(255,255,255,' + (leaf ? 0.10 : 0.20) + ')')
    cg.addColorStop(0.64, 'rgba(0,0,0,0.05)')
    cg.addColorStop(1, 'rgba(0,0,0,' + (leaf ? 0.16 : 0.11) + ')')
    g.fillStyle = cg
    g.fillRect(cx - hw - 1, top - 1, w + 2, h + 2)
    g.restore()
    if (leaf && h > 9) {
      // 잎맥(중앙맥 + 곁맥)
      g.strokeStyle = 'rgba(255,255,255,0.20)'
      g.lineWidth = Math.max(0.5, w * 0.06)
      g.beginPath()
      g.moveTo(cx, top + h * 0.07)
      g.lineTo(cx, bot - h * 0.05)
      g.stroke()
      g.lineWidth = Math.max(0.4, w * 0.04)
      g.beginPath()
      for (let i = 1; i <= 3; i++) {
        const y = top + h * (0.16 + i * 0.20)
        const s = hw * 0.55 * (1 - i * 0.18)
        g.moveTo(cx, y)
        g.lineTo(cx + s, y + h * 0.10)
        g.moveTo(cx, y)
        g.lineTo(cx - s, y + h * 0.10)
      }
      g.stroke()
    }
    g.filter = 'none'
    return this.set(key, c)
  }
}
