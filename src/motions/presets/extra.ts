/**
 * 뒤에 들어온 모션 프리셋. 모션그래픽의 단골인데 카탈로그에 없던 것들이다.
 *
 *   등장        떨어져 튕기며 / 돌면서 / 흐릿했다 또렷해지며
 *   사라짐      톡 줄어들며 / 커지며 / 돌면서 / 아래로 떨어지며 / 흐려지며
 *   계속 움직이기  둥실둥실 / 빙글 돌기
 *   시선 끌기    통통 튀기 / 매달려 흔들 / 심장 박동 / 짜잔 / 고무줄 튕김
 *
 * A~E 의 규칙을 그대로 지킨다. 결과는 전부 키프레임이고 모디파이어도 이펙트도 내지
 * 않는다. 그래야 적용한 뒤에 그래프 에디터로 이어서 손댈 수 있다.
 *
 * 포물선과 원은 이징 하나로 그릴 수 없다. 팔레트에 감속(ease-out)은 있어도 그 짝인
 * 순한 가속(ease-in)이 없어서 떨어지는 반쪽이 어색해진다. 그런 곡선은 함수를 촘촘히
 * 찍어 직선으로 잇는다 (sampled). 두세 프레임짜리 직선은 곡선과 구별되지 않는다.
 */

import type { MotionPreset, PresetEmission } from '@/motions/types.ts'
import {
  REST_PARAM,
  arriveFrame,
  buildKeys,
  clamp,
  emitDuration,
  gainOf,
  lastFrame,
  limitCycles,
  loopFor,
  num,
  resolveSpan,
  spread,
  str,
  track,
  withRest,
  type KeyPoint,
} from './shared.ts'

const TAU = Math.PI * 2

/**
 * 구간 비율로 적은 키를 프레임에 앉힌다.
 *
 * 길이가 짧으면 두 키가 같은 프레임으로 반올림된다. buildKeys 는 그럴 때 뒤 키를
 * 한 칸 미는데, 그러면 마지막 키가 구간 밖으로 나가 길이가 늘어난다. 여기서는
 * 겹친 키를 버린다. 마지막 키만은 값을 덮어써서 끝 값이 반드시 지켜지게 한다.
 */
function fracPoints(end: number, pts: readonly (readonly [frac: number, v: number])[]): KeyPoint[] {
  const out: KeyPoint[] = []
  for (let i = 0; i < pts.length; i += 1) {
    const [frac, v] = pts[i]!
    const f = Math.round(clamp(frac, 0, 1) * end)
    const prev = out[out.length - 1]
    if (prev && f <= prev.f) {
      if (i === pts.length - 1) prev.v = v
      continue
    }
    out.push({ f, v })
  }
  return out
}

/** u ∈ [0,1] 의 함수를 n 칸으로 찍는다. 프레임보다 촘촘하게는 찍지 않는다. */
function sampled(end: number, n: number, fn: (u: number) => number): KeyPoint[] {
  const frames = spread(end, clamp(Math.round(n), 1, Math.max(1, end)))
  return frames.map((f) => ({ f, v: fn(f / end) }))
}

// ---------------------------------------------------------------------------
// 계속 움직이기
// ---------------------------------------------------------------------------

/** 둥실둥실. 물에 뜬 것처럼 오르내리며 살짝 기운다. */
const floatBob: MotionPreset = {
  id: 'float.bob',
  label: '둥실둥실',
  hint: '물에 뜬 것처럼 천천히 오르내린다.',
  category: 'move',
  tags: ['move', 'rotate'],
  loopSafe: 'seamless',
  overscan: 'required',
  easy: true,
  size: 'light',
  defaultDurationMs: 2000,
  params: [
    { key: 'amount', label: '오르내리는 폭', type: 'number', min: 1, max: 15, step: 0.5, unit: '%', default: 3 },
    { key: 'tilt', label: '기우는 정도', type: 'number', min: 0, max: 10, step: 0.5, unit: '도', default: 1.5 },
    { key: 'cycles', label: '왕복 횟수', type: 'number', min: 1, max: 4, step: 1, unit: '회', default: 1 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 2000)
    const end = lastFrame(span, 'seamless')
    const gain = gainOf(ctx.strength)
    const amp = clamp(num(ctx.params, 'amount', 3) * gain, 0.3, 25)
    const tilt = clamp(num(ctx.params, 'tilt', 1.5) * gain, 0, 20)
    const cycles = limitCycles(end, num(ctx.params, 'cycles', 1), 2, 2)

    const frames = spread(end, cycles * 2)
    const tracks = [
      track(
        'translateY',
        'percentOfCanvas',
        buildKeys(frames.map((f, i) => ({ f, v: i % 2 === 0 ? amp : -amp })), 'easeInOutSine'),
      ),
      track('rotate', 'deg', buildKeys(frames.map((f, i) => ({ f, v: i % 2 === 0 ? -tilt : tilt })), 'easeInOutSine')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('seamless') }
  },
}

/** 빙글 돌기. 그림은 돌지 않고 자리만 작은 원을 그린다. */
const orbitCircle: MotionPreset = {
  id: 'orbit.circle',
  label: '빙글 돌기',
  hint: '제자리에서 작은 원을 그리며 떠돈다.',
  category: 'move',
  tags: ['move'],
  loopSafe: 'seamless',
  overscan: 'required',
  easy: false,
  size: 'light',
  defaultDurationMs: 2000,
  params: [
    { key: 'radius', label: '원의 크기', type: 'number', min: 1, max: 15, step: 0.5, unit: '%', default: 3 },
    {
      key: 'direction',
      label: '도는 방향',
      type: 'select',
      options: [
        { value: 'cw', label: '시계 방향' },
        { value: 'ccw', label: '반시계 방향' },
      ],
      default: 'cw',
    },
    { key: 'turns', label: '바퀴 수', type: 'number', min: 1, max: 3, step: 1, unit: '바퀴', default: 1 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 2000)
    const end = lastFrame(span, 'seamless')
    const r = clamp(num(ctx.params, 'radius', 3) * gainOf(ctx.strength), 0.3, 25)
    const sign = str(ctx.params, 'direction', 'cw') === 'ccw' ? -1 : 1
    const turns = limitCycles(end, num(ctx.params, 'turns', 1), 8, 1)

    // 끝 값은 계산하지 않고 첫 값을 그대로 쓴다. sin(2π) 은 정확히 0 이 아니다.
    const close = (pts: KeyPoint[]): KeyPoint[] => {
      pts[pts.length - 1]!.v = pts[0]!.v
      return pts
    }
    // 프레임마다 찍을 수 있으면 그렇게 한다. 칸이 길면 직선이 원 안쪽으로 파고든다.
    const n = turns * 32
    const tracks = [
      track('translateX', 'percentOfCanvas', buildKeys(close(sampled(end, n, (u) => r * Math.cos(TAU * turns * u))), 'linear')),
      track('translateY', 'percentOfCanvas', buildKeys(close(sampled(end, n, (u) => sign * r * Math.sin(TAU * turns * u))), 'linear')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('seamless') }
  },
}

// ---------------------------------------------------------------------------
// 시선 끌기
// ---------------------------------------------------------------------------

/**
 * 통통 튀기. 포물선으로 뛰고 바닥에서 납작해진다.
 *
 * 기준점을 바닥 가운데로 옮긴다. 가운데 그대로 두고 납작하게 누르면 발이 바닥에서
 * 뜬다. 눌릴 때 발이 붙어 있어야 무게가 느껴진다.
 */
const bounceHop: MotionPreset = {
  id: 'bounce.hop',
  label: '통통 튀기',
  hint: '공처럼 뛰어올랐다가 바닥에서 납작해진다.',
  category: 'attention',
  tags: ['move', 'scale'],
  loopSafe: 'seamless',
  overscan: 'required',
  easy: true,
  size: 'light',
  defaultDurationMs: 960,
  params: [
    { key: 'height', label: '뛰는 높이', type: 'number', min: 2, max: 30, step: 1, unit: '%', default: 10 },
    { key: 'squash', label: '눌리는 정도', type: 'number', min: 0, max: 25, step: 1, unit: '%', default: 10 },
    { key: 'cycles', label: '뛰는 횟수', type: 'number', min: 1, max: 4, step: 1, unit: '회', default: 1 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 960)
    const end = lastFrame(span, 'seamless')
    const gain = gainOf(ctx.strength)
    const h = clamp(num(ctx.params, 'height', 10) * gain, 1, 45)
    const q = clamp(num(ctx.params, 'squash', 10) * gain, 0, 35) / 100
    const cycles = limitCycles(end, num(ctx.params, 'cycles', 1), 8, 1)

    // 한 번 뛰는 것을 여덟 칸으로 나눈다. 길이가 모자라면 넷, 둘로 줄인다. 칸이
    // 프레임보다 많으면 키가 뒤로 밀려 길이가 늘어난다.
    const segs = [8, 4, 2].find((n) => cycles * n <= end) ?? 2
    const frames = spread(end, cycles * segs)
    // 한 번 뛰는 동안의 진행. 0 이 바닥, 0.5 가 꼭대기다.
    const at = (i: number): number => (i % segs) / segs
    // 바닥에서 납작(+1), 뜨는 순간과 떨어지는 순간에 길쭉(-0.45), 공중에서는 제 모양.
    const press = (p: number): number => {
      const d = Math.min(p, 1 - p) * 8
      if (d <= 1) return 1 - 1.45 * d
      if (d <= 2) return -0.45 * (2 - d)
      return 0
    }

    const tracks = [
      track(
        'translateY',
        'percentOfCanvas',
        buildKeys(frames.map((f, i) => ({ f, v: -h * 4 * at(i) * (1 - at(i)) })), 'linear'),
      ),
      track('scaleX', 'ratio', buildKeys(frames.map((f, i) => ({ f, v: 1 + q * press(at(i)) })), 'linear')),
      track('scaleY', 'ratio', buildKeys(frames.map((f, i) => ({ f, v: 1 - q * press(at(i)) })), 'linear')),
    ]
    return {
      tracks,
      anchor: [0.5, 1],
      durationFrames: emitDuration(span, tracks),
      suggestedLoop: loopFor('seamless'),
    }
  },
}

/**
 * 매달려 흔들. 위쪽에 매달린 것처럼 흔들린다. 간판, 그네, 풍경.
 *
 * 기준점을 위로 옮기지 않고 회전에 좌우 이동을 더해 만든다. 기준점이 그림 가장자리에
 * 있으면 담기가 풀리지 않는다. 가장자리의 점은 돌면 반드시 밖으로 나가는데, 그 점을
 * 축으로 줄여서는 다시 안으로 들일 수 없기 때문이다.
 *
 * 줄에 매달린 물체의 중심은 줄 길이 L 인 호를 그린다. 시계 방향으로 θ 만큼 기울면
 * 중심은 왼쪽으로 L·sin θ 만큼 간다. 위아래 움직임(L·(1 - cos θ))은 작아서 뺀다.
 */
const swingPendulum: MotionPreset = {
  id: 'swing.pendulum',
  label: '매달려 흔들',
  hint: '위에 매달린 간판처럼 좌우로 흔들린다.',
  category: 'attention',
  tags: ['rotate', 'move'],
  loopSafe: 'seamless',
  overscan: 'required',
  easy: false,
  size: 'light',
  defaultDurationMs: 1600,
  params: [
    { key: 'angle', label: '흔들리는 각도', type: 'number', min: 1, max: 30, step: 1, unit: '도', default: 8 },
    { key: 'length', label: '줄 길이', type: 'number', min: 0, max: 60, step: 1, unit: '%', default: 25 },
    { key: 'cycles', label: '왕복 횟수', type: 'number', min: 1, max: 4, step: 1, unit: '회', default: 1 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 1600)
    const end = lastFrame(span, 'seamless')
    const amp = clamp(num(ctx.params, 'angle', 8) * gainOf(ctx.strength), 0.5, 45)
    const length = clamp(num(ctx.params, 'length', 25), 0, 80)
    const cycles = limitCycles(end, num(ctx.params, 'cycles', 1), 2, 2)
    const reach = length * Math.sin((amp * Math.PI) / 180)

    const frames = spread(end, cycles * 2)
    const tracks = [
      track('rotate', 'deg', buildKeys(frames.map((f, i) => ({ f, v: i % 2 === 0 ? -amp : amp })), 'easeInOutSine')),
      track(
        'translateX',
        'percentOfCanvas',
        buildKeys(frames.map((f, i) => ({ f, v: i % 2 === 0 ? reach : -reach })), 'easeInOutSine'),
      ),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('seamless') }
  },
}

/**
 * 심장 박동. 쿵-쿵 하고 두 번 뛰고 쉰다.
 * 두근두근(고른 숨)과 다르다. 박자가 치우쳐 있어야 심장처럼 들린다.
 * 크기가 1 아래로 내려가지 않아 솔버가 개입하지 않는다.
 */
const heartBeat: MotionPreset = {
  id: 'heart.beat',
  label: '심장 박동',
  hint: '쿵쿵 두 번 뛰고 잠깐 쉰다.',
  category: 'attention',
  tags: ['scale'],
  loopSafe: 'seamless',
  overscan: 'auto',
  easy: true,
  size: 'light',
  defaultDurationMs: 1000,
  params: [
    { key: 'amount', label: '커지는 정도', type: 'number', min: 2, max: 40, step: 1, unit: '%', default: 14 },
    { key: 'cycles', label: '박동 횟수', type: 'number', min: 1, max: 3, step: 1, unit: '회', default: 1 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 1000)
    const end = lastFrame(span, 'seamless')
    const a = clamp(num(ctx.params, 'amount', 14) * gainOf(ctx.strength), 0.5, 60) / 100
    const cycles = limitCycles(end, num(ctx.params, 'cycles', 1), 5, 2)

    const beat: [number, number][] = [
      [0.14, 1 + a],
      [0.28, 1 + a * 0.2],
      [0.42, 1 + a * 0.7],
      [0.64, 1],
      [1, 1],
    ]
    const pts: [number, number][] = [[0, 1]]
    for (let c = 0; c < cycles; c += 1) {
      for (const [u, v] of beat) pts.push([(c + u) / cycles, v])
    }
    const tracks = [track('scale', 'ratio', buildKeys(fracPoints(end, pts), 'easeInOutSine'))]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('seamless') }
  },
}

/** 짜잔. 살짝 움츠렸다가 커지면서 좌우로 까딱거린다. */
const tada: MotionPreset = {
  id: 'attn.tada',
  label: '짜잔',
  hint: '움츠렸다가 커지며 좌우로 까딱거린다.',
  category: 'attention',
  tags: ['scale', 'rotate'],
  loopSafe: 'seamless',
  overscan: 'required',
  easy: false,
  size: 'light',
  defaultDurationMs: 1300,
  params: [
    { key: 'amount', label: '커지는 정도', type: 'number', min: 2, max: 30, step: 1, unit: '%', default: 10 },
    { key: 'angle', label: '까딱이는 각도', type: 'number', min: 1, max: 15, step: 1, unit: '도', default: 3 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 1300)
    const end = lastFrame(span, 'seamless')
    const gain = gainOf(ctx.strength)
    const a = clamp(num(ctx.params, 'amount', 10) * gain, 0.5, 45) / 100
    const r = clamp(num(ctx.params, 'angle', 3) * gain, 0.3, 25)

    const tracks = [
      track(
        'scale',
        'ratio',
        buildKeys(fracPoints(end, [[0, 1], [0.12, 1 - a], [0.24, 1 - a], [0.38, 1 + a], [0.78, 1 + a], [1, 1]]), 'easeInOutSine'),
      ),
      track(
        'rotate',
        'deg',
        buildKeys(
          // 까딱임은 갈수록 잦아든다. 같은 폭으로 여덟 번 흔들면 한 번이 두 프레임이라
          // 떨림으로 읽히고, 잦아들어야 "짜잔" 하고 멈춰 서는 것으로 읽힌다.
          fracPoints(end, [[0, 0], [0.12, -r], [0.24, -r], [0.38, r], [0.52, -r * 0.8], [0.66, r * 0.55], [0.8, -r * 0.3], [1, 0]]),
          'easeInOutSine',
        ),
      ),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('seamless') }
  },
}

/** 고무줄 튕김. 옆으로 쭉 늘어났다가 출렁이며 돌아온다. */
const rubberBand: MotionPreset = {
  id: 'attn.rubber',
  label: '고무줄 튕김',
  hint: '옆으로 쭉 늘어났다가 출렁이며 제 모양으로 돌아온다.',
  category: 'attention',
  tags: ['scale'],
  loopSafe: 'seamless',
  overscan: 'required',
  easy: false,
  size: 'light',
  defaultDurationMs: 1100,
  params: [
    { key: 'amount', label: '늘어나는 정도', type: 'number', min: 5, max: 40, step: 1, unit: '%', default: 22 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 1100)
    const end = lastFrame(span, 'seamless')
    const a = clamp(num(ctx.params, 'amount', 22) * gainOf(ctx.strength), 1, 60) / 100

    // 한 번 출렁일 때마다 진폭이 줄어든다. 가로가 늘면 세로가 준다.
    // 출렁임 간격을 고르게 둔다. 늘어난 직후 0.1 만에 반대로 꺾으면 두 프레임에
    // 전체 폭을 오가서 튕기는 것이 아니라 깜빡이는 것으로 보인다.
    const wave: [number, number][] = [[0, 0], [0.22, 1], [0.4, -0.75], [0.56, 0.45], [0.72, -0.2], [0.86, 0.08], [1, 0]]
    const tracks = [
      track('scaleX', 'ratio', buildKeys(fracPoints(end, wave.map(([u, w]) => [u, 1 + a * w])), 'easeInOutSine')),
      track('scaleY', 'ratio', buildKeys(fracPoints(end, wave.map(([u, w]) => [u, 1 - a * w])), 'easeInOutSine')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('seamless') }
  },
}

// ---------------------------------------------------------------------------
// 등장
// ---------------------------------------------------------------------------

/**
 * 떨어지는 공의 높이. 0 이 바닥, 1 이 처음 높이다.
 * 떨어지고, 튕길 때마다 높이가 줄어든다. 구간마다 포물선이다.
 */
function bounceHeight(u: number, bounce: number): number {
  // [시작, 끝, 꼭대기 높이]. 첫 구간은 꼭대기에서 떨어지기만 하는 반쪽이다.
  if (u < 0.36) {
    const k = u / 0.36
    return 1 - k * k
  }
  const arcs: [number, number, number][] = [
    [0.36, 0.66, bounce],
    [0.66, 0.86, bounce * bounce],
    [0.86, 1, bounce * bounce * bounce],
  ]
  for (const [a, b, top] of arcs) {
    if (u <= b) {
      const k = (u - a) / (b - a)
      return top * 4 * k * (1 - k)
    }
  }
  return 0
}

/** 떨어져 튕기며 등장. 위에서 떨어져 바닥에 두어 번 튕기고 앉는다. */
const dropBounceIn: MotionPreset = {
  id: 'drop.bounceIn',
  label: '떨어져 튕기며 등장',
  hint: '위에서 떨어져 두어 번 튕기고 자리를 잡는다.',
  category: 'appear',
  tags: ['move', 'fade'],
  loopSafe: 'once',
  overscan: 'allowEmpty',
  easy: true,
  size: 'light',
  defaultDurationMs: withRest(900),
  params: [
    { key: 'distance', label: '떨어지는 높이', type: 'number', min: 5, max: 80, step: 1, unit: '%', default: 40 },
    { key: 'bounce', label: '튕기는 정도', type: 'number', min: 0, max: 0.6, step: 0.02, default: 0.3 },
    REST_PARAM,
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, withRest(900))
    const end = arriveFrame(span, ctx)
    const d = clamp(num(ctx.params, 'distance', 40) * gainOf(ctx.strength), 2, 120)
    const b = clamp(num(ctx.params, 'bounce', 0.3), 0, 0.7)

    const fall = sampled(end, 28, (u) => -d * bounceHeight(u, b))
    fall[fall.length - 1]!.v = 0
    const fadeEnd = clamp(Math.round(end * 0.2), 1, end)
    const tracks = [
      track('translateY', 'percentOfCanvas', buildKeys(fall, 'linear')),
      track('opacity', 'ratio', buildKeys([{ f: 0, v: 0 }, { f: fadeEnd, v: 1 }], 'easeOutQuad')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('once') }
  },
}

/** 돌면서 등장. 작게 돌며 들어와 살짝 넘쳤다가 멈춘다. */
const spinIn: MotionPreset = {
  id: 'spin.in',
  label: '돌면서 등장',
  hint: '빙글 돌면서 커져 제자리에 멈춘다.',
  category: 'appear',
  tags: ['rotate', 'scale', 'fade'],
  loopSafe: 'once',
  overscan: 'required',
  easy: false,
  size: 'light',
  defaultDurationMs: withRest(820),
  params: [
    { key: 'angle', label: '도는 각도', type: 'number', min: 30, max: 720, step: 15, unit: '도', default: 180 },
    {
      key: 'direction',
      label: '도는 방향',
      type: 'select',
      options: [
        { value: 'cw', label: '시계 방향' },
        { value: 'ccw', label: '반시계 방향' },
      ],
      default: 'cw',
    },
    { key: 'from', label: '시작 크기', type: 'number', min: 0.05, max: 0.9, step: 0.05, default: 0.3 },
    REST_PARAM,
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, withRest(820))
    const end = arriveFrame(span, ctx)
    const gain = gainOf(ctx.strength)
    const sign = str(ctx.params, 'direction', 'cw') === 'ccw' ? -1 : 1
    const angle = clamp(num(ctx.params, 'angle', 180) * gain, 10, 1080)
    const from = clamp(1 - (1 - num(ctx.params, 'from', 0.3)) * gain, 0.03, 0.95)

    const fadeEnd = clamp(Math.round(end * 0.4), 1, end)
    const tracks = [
      // 끝 각도가 0 이어야 한다. 그래야 다 들어온 그림이 바로 서 있다.
      track('rotate', 'deg', buildKeys([{ f: 0, v: -angle * sign }, { f: end, v: 0 }], 'chewIn')),
      track('scale', 'ratio', buildKeys([{ f: 0, v: from }, { f: end, v: 1 }], 'chewPop')),
      track('opacity', 'ratio', buildKeys([{ f: 0, v: 0 }, { f: fadeEnd, v: 1 }], 'easeOutQuad')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('once') }
  },
}

/**
 * 흐릿했다 또렷해지며 등장. 초점이 맞아 들어오는 느낌이다.
 * 크기는 1 보다 큰 데서 내려오므로 솔버가 개입하지 않는다.
 */
const blurIn: MotionPreset = {
  id: 'blur.in',
  label: '또렷해지며 등장',
  hint: '초점이 맞듯 흐릿한 데서 또렷해진다.',
  category: 'appear',
  tags: ['blur', 'fade'],
  loopSafe: 'once',
  overscan: 'auto',
  easy: true,
  size: 'normal',
  defaultDurationMs: withRest(800),
  params: [
    { key: 'blur', label: '흐린 정도', type: 'number', min: 2, max: 40, step: 1, unit: 'px', default: 14 },
    { key: 'zoom', label: '당겨지는 정도', type: 'number', min: 0, max: 30, step: 1, unit: '%', default: 6 },
    REST_PARAM,
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, withRest(800))
    const end = arriveFrame(span, ctx)
    const gain = gainOf(ctx.strength)
    const blur = clamp(num(ctx.params, 'blur', 14) * gain, 0.5, 60)
    const zoom = clamp(num(ctx.params, 'zoom', 6) * gain, 0, 45) / 100

    const fadeEnd = clamp(Math.round(end * 0.6), 1, end)
    const tracks = [
      track('blur', 'px', buildKeys([{ f: 0, v: blur }, { f: end, v: 0 }], 'chewSoft')),
      track('scale', 'ratio', buildKeys([{ f: 0, v: 1 + zoom }, { f: end, v: 1 }], 'chewSoft')),
      track('opacity', 'ratio', buildKeys([{ f: 0, v: 0 }, { f: fadeEnd, v: 1 }], 'easeOutQuad')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('once') }
  },
}

// ---------------------------------------------------------------------------
// 사라짐
// ---------------------------------------------------------------------------

/** 톡 줄어들며 사라지기. 톡 튀며 등장의 짝이다. 살짝 부풀었다가 쏙 들어간다. */
const popOut: MotionPreset = {
  id: 'zoom.popOut',
  label: '톡 줄어들며 사라지기',
  hint: '살짝 부풀었다가 쏙 줄어들며 사라진다.',
  category: 'disappear',
  tags: ['scale', 'fade'],
  loopSafe: 'once',
  overscan: 'required',
  easy: true,
  size: 'light',
  defaultDurationMs: 560,
  params: [
    { key: 'to', label: '끝 크기', type: 'number', min: 0.05, max: 0.95, step: 0.05, default: 0.5 },
    { key: 'swell', label: '부푸는 정도', type: 'number', min: 0, max: 20, step: 1, unit: '%', default: 6 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 560)
    const end = lastFrame(span, 'once')
    const gain = gainOf(ctx.strength)
    const to = clamp(1 - (1 - num(ctx.params, 'to', 0.5)) * gain, 0.03, 0.97)
    const swell = clamp(num(ctx.params, 'swell', 6) * gain, 0, 30) / 100

    const tracks = [
      track(
        'scale',
        'ratio',
        buildKeys(fracPoints(end, [[0, 1], [0.3, 1 + swell], [1, to]]), 'easeInOutSine'),
      ),
      track('opacity', 'ratio', buildKeys(fracPoints(end, [[0, 1], [0.4, 1], [1, 0]]), 'easeInOutSine')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('once') }
  },
}

/** 커지며 사라지기. 화면 쪽으로 다가오며 흩어진다. 크기가 1 아래로 내려가지 않는다. */
const zoomUpOut: MotionPreset = {
  id: 'zoom.upOut',
  label: '커지며 사라지기',
  hint: '화면 쪽으로 다가오듯 커지며 옅어진다.',
  category: 'disappear',
  tags: ['scale', 'fade'],
  loopSafe: 'once',
  overscan: 'auto',
  easy: true,
  size: 'light',
  defaultDurationMs: 600,
  params: [
    { key: 'amount', label: '커지는 정도', type: 'number', min: 5, max: 100, step: 5, unit: '%', default: 35 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 600)
    const end = lastFrame(span, 'once')
    const amount = clamp(num(ctx.params, 'amount', 35) * gainOf(ctx.strength), 1, 170) / 100

    const tracks = [
      track('scale', 'ratio', buildKeys([{ f: 0, v: 1 }, { f: end, v: 1 + amount }], 'easeOutQuad')),
      track('opacity', 'ratio', buildKeys([{ f: 0, v: 1 }, { f: end, v: 0 }], 'easeOutQuad')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('once') }
  },
}

/** 돌면서 사라지기. 돌면서 등장의 짝이다. */
const spinOut: MotionPreset = {
  id: 'spin.out',
  label: '돌면서 사라지기',
  hint: '빙글 돌면서 작아져 사라진다.',
  category: 'disappear',
  tags: ['rotate', 'scale', 'fade'],
  loopSafe: 'once',
  overscan: 'required',
  easy: false,
  size: 'light',
  defaultDurationMs: 720,
  params: [
    { key: 'angle', label: '도는 각도', type: 'number', min: 30, max: 720, step: 15, unit: '도', default: 180 },
    {
      key: 'direction',
      label: '도는 방향',
      type: 'select',
      options: [
        { value: 'cw', label: '시계 방향' },
        { value: 'ccw', label: '반시계 방향' },
      ],
      default: 'cw',
    },
    { key: 'to', label: '끝 크기', type: 'number', min: 0.05, max: 0.9, step: 0.05, default: 0.3 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 720)
    const end = lastFrame(span, 'once')
    const gain = gainOf(ctx.strength)
    const sign = str(ctx.params, 'direction', 'cw') === 'ccw' ? -1 : 1
    const angle = clamp(num(ctx.params, 'angle', 180) * gain, 10, 1080)
    const to = clamp(1 - (1 - num(ctx.params, 'to', 0.3)) * gain, 0.03, 0.95)

    const fadeStart = clamp(Math.round(end * 0.4), 1, Math.max(1, end - 1))
    const tracks = [
      track('rotate', 'deg', buildKeys([{ f: 0, v: 0 }, { f: end, v: angle * sign }], 'chewOut')),
      track('scale', 'ratio', buildKeys([{ f: 0, v: 1 }, { f: end, v: to }], 'chewOut')),
      track('opacity', 'ratio', buildKeys([{ f: 0, v: 1 }, { f: fadeStart, v: 1 }, { f: end, v: 0 }], 'easeInQuad')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('once') }
  },
}

/** 아래로 떨어지며 사라지기. 못이 빠진 액자처럼 한쪽으로 기울며 떨어진다. */
const dropOut: MotionPreset = {
  id: 'drop.out',
  label: '떨어지며 사라지기',
  hint: '한쪽으로 기울며 아래로 뚝 떨어진다.',
  category: 'disappear',
  tags: ['move', 'rotate', 'fade'],
  loopSafe: 'once',
  overscan: 'allowEmpty',
  easy: false,
  size: 'light',
  defaultDurationMs: 700,
  params: [
    { key: 'distance', label: '떨어지는 거리', type: 'number', min: 10, max: 120, step: 5, unit: '%', default: 60 },
    { key: 'tilt', label: '기우는 각도', type: 'number', min: -45, max: 45, step: 1, unit: '도', default: 12 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 700)
    const end = lastFrame(span, 'once')
    const gain = gainOf(ctx.strength)
    const d = clamp(num(ctx.params, 'distance', 60) * gain, 2, 180)
    const tilt = clamp(num(ctx.params, 'tilt', 12) * gain, -80, 80)

    const fadeStart = clamp(Math.round(end * 0.5), 1, Math.max(1, end - 1))
    const tracks = [
      // 중력 가속. 거리는 시간의 제곱에 비례한다.
      track('translateY', 'percentOfCanvas', buildKeys(sampled(end, 12, (u) => d * u * u), 'linear')),
      track('rotate', 'deg', buildKeys(sampled(end, 12, (u) => tilt * u * u), 'linear')),
      track('opacity', 'ratio', buildKeys([{ f: 0, v: 1 }, { f: fadeStart, v: 1 }, { f: end, v: 0 }], 'easeInOutSine')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('once') }
  },
}

/** 흐려지며 사라지기. 초점이 풀리며 옅어진다. 또렷해지며 등장의 짝이다. */
const blurOut: MotionPreset = {
  id: 'blur.out',
  label: '흐려지며 사라지기',
  hint: '초점이 풀리듯 흐려지며 옅어진다.',
  category: 'disappear',
  tags: ['blur', 'fade'],
  loopSafe: 'once',
  overscan: 'auto',
  easy: false,
  size: 'normal',
  defaultDurationMs: 700,
  params: [
    { key: 'blur', label: '흐린 정도', type: 'number', min: 2, max: 40, step: 1, unit: 'px', default: 14 },
    { key: 'zoom', label: '커지는 정도', type: 'number', min: 0, max: 30, step: 1, unit: '%', default: 6 },
  ],
  emit(ctx): PresetEmission {
    const span = resolveSpan(ctx, 700)
    const end = lastFrame(span, 'once')
    const gain = gainOf(ctx.strength)
    const blur = clamp(num(ctx.params, 'blur', 14) * gain, 0.5, 60)
    const zoom = clamp(num(ctx.params, 'zoom', 6) * gain, 0, 45) / 100

    const fadeStart = clamp(Math.round(end * 0.3), 1, Math.max(1, end - 1))
    const tracks = [
      track('blur', 'px', buildKeys([{ f: 0, v: 0 }, { f: end, v: blur }], 'easeInOutSine')),
      track('scale', 'ratio', buildKeys([{ f: 0, v: 1 }, { f: end, v: 1 + zoom }], 'easeInOutSine')),
      track('opacity', 'ratio', buildKeys([{ f: 0, v: 1 }, { f: fadeStart, v: 1 }, { f: end, v: 0 }], 'easeInOutSine')),
    ]
    return { tracks, durationFrames: emitDuration(span, tracks), suggestedLoop: loopFor('once') }
  },
}

export const EXTRA_APPEAR_PRESETS: MotionPreset[] = [dropBounceIn, spinIn, blurIn]
export const EXTRA_DISAPPEAR_PRESETS: MotionPreset[] = [popOut, zoomUpOut, spinOut, dropOut, blurOut]
export const EXTRA_MOVE_PRESETS: MotionPreset[] = [floatBob, orbitCircle]
export const EXTRA_ATTENTION_PRESETS: MotionPreset[] = [bounceHop, swingPendulum, heartBeat, tada, rubberBand]
