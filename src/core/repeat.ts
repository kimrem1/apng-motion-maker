/**
 * 반복 배치 (리피터).
 *
 * 레이어 한 장을 여러 장으로 늘어놓는다. 복사본은 문서에 없고, 합성을 계산하는
 * 순간에만 만들어진다 (evaluate.ts resolveComposition).
 *
 * 한 가지 기능이 세 가지 일을 한다.
 *
 *   - 줄 / 바둑판 / 원형 배치. 같은 도형을 스무 장 복사해 늘어놓던 일이다.
 *   - 잔상(에코). stagger 로 시간을 늦추고 fade 로 흐리게 하면 지나간 자리가 남는다.
 *   - 차례로 나타나기. 등장 모션이 걸린 레이어에 stagger 를 주면 한 장씩 들어온다.
 *
 * 이 파일은 순수 함수만 둔다. 테스트가 그대로 부른다.
 */

import {
  REPEAT_COUNT_MAX,
  type Layer,
  type RepeatMode,
  type RepeatSpec,
  type ResolvedTransform,
} from './types.ts'

const MODES: readonly RepeatMode[] = ['line', 'grid', 'radial']

export const REPEAT_LIMITS = {
  count: { min: 2, max: REPEAT_COUNT_MAX },
  offset: { min: -4000, max: 4000 },
  columns: { min: 1, max: REPEAT_COUNT_MAX },
  rotate: { min: -360, max: 360 },
  scale: { min: 0.1, max: 2 },
  fade: { min: 0, max: 1 },
  stagger: { min: -120, max: 120 },
} as const

export const DEFAULT_REPEAT_SPEC: RepeatSpec = {
  count: 5,
  mode: 'line',
  dx: 60,
  dy: 0,
  columns: 5,
  rotate: 0,
  scale: 1,
  fade: 1,
  stagger: 0,
}

/** 이 레이어에 반복 배치를 걸 수 있는가. 폴더와 파티클과 소리는 안 된다. */
export function canRepeat(layer: Pick<Layer, 'type'>): boolean {
  return layer.type !== 'group' && layer.type !== 'particle' && layer.type !== 'audio'
}

/**
 * 저장된 값을 믿을 수 있는 모양으로 만든다. 한 장짜리(count < 2)면 null 이다.
 * null 이면 호출부가 키를 지운다.
 */
export function normalizeRepeatSpec(raw: unknown): RepeatSpec | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const num = (v: unknown, fallback: number, lo: number, hi: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback

  const count = Math.round(num(r.count, 1, 1, REPEAT_LIMITS.count.max))
  if (count < 2) return null
  return {
    count,
    mode: MODES.includes(r.mode as RepeatMode) ? (r.mode as RepeatMode) : 'line',
    dx: num(r.dx, DEFAULT_REPEAT_SPEC.dx, REPEAT_LIMITS.offset.min, REPEAT_LIMITS.offset.max),
    dy: num(r.dy, DEFAULT_REPEAT_SPEC.dy, REPEAT_LIMITS.offset.min, REPEAT_LIMITS.offset.max),
    columns: Math.round(
      num(r.columns, DEFAULT_REPEAT_SPEC.columns, REPEAT_LIMITS.columns.min, REPEAT_LIMITS.columns.max),
    ),
    rotate: num(r.rotate, 0, REPEAT_LIMITS.rotate.min, REPEAT_LIMITS.rotate.max),
    scale: num(r.scale, 1, REPEAT_LIMITS.scale.min, REPEAT_LIMITS.scale.max),
    fade: num(r.fade, 1, REPEAT_LIMITS.fade.min, REPEAT_LIMITS.fade.max),
    stagger: Math.round(num(r.stagger, 0, REPEAT_LIMITS.stagger.min, REPEAT_LIMITS.stagger.max)),
  }
}

/**
 * i 번째 복사본이 볼 프레임.
 *
 * 반복 재생하는 문서에서는 한 바퀴를 돌아 잇는다. 그래야 잔상이 이음새에서 끊기지
 * 않는다. 길이가 고정된 문서(영상 편집)에서는 처음이나 끝에 붙인다. 거기서 돌아
 * 이으면 영상이 시작하기도 전에 끝 장면의 잔상이 보인다.
 */
export function repeatFrame(
  spec: RepeatSpec,
  index: number,
  frame: number,
  durationFrames: number,
  wrap: boolean,
): number {
  if (spec.stagger === 0 || index === 0) return frame
  const total = Math.max(1, Math.round(durationFrames))
  const f = frame - index * spec.stagger
  if (wrap) return ((f % total) + total) % total
  return Math.min(total - 1, Math.max(0, f))
}

/**
 * i 번째 복사본의 변환. 받은 변환을 고쳐 쓴다.
 *
 * 자리는 캔버스 가운데를 원점으로 한 이동값에 더한다. 원형 배치는 그 이동값을
 * 원점 둘레로 돌린다. 그래서 가운데에서 떨어뜨려 놓은 레이어여야 원이 된다
 * (가운데에 있으면 제자리에서 돌기만 한다).
 */
export function applyRepeatOffset(spec: RepeatSpec, index: number, t: ResolvedTransform): void {
  if (index === 0) return
  if (spec.mode === 'radial') {
    const rad = (spec.rotate * index * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const x = t.translateX
    const y = t.translateY
    t.translateX = x * cos - y * sin
    t.translateY = x * sin + y * cos
    t.rotate += spec.rotate * index
  } else if (spec.mode === 'grid') {
    const columns = Math.max(1, spec.columns)
    t.translateX += (index % columns) * spec.dx
    t.translateY += Math.floor(index / columns) * spec.dy
    t.rotate += spec.rotate * index
  } else {
    t.translateX += spec.dx * index
    t.translateY += spec.dy * index
    t.rotate += spec.rotate * index
  }
  if (spec.scale !== 1) {
    const k = Math.pow(spec.scale, index)
    t.scaleX *= k
    t.scaleY *= k
  }
  if (spec.fade !== 1) t.opacity *= Math.pow(spec.fade, index)
}
