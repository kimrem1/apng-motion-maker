/**
 * 프리셋을 문서에 앉히기 위한 순수 계산부.
 *
 * 여기서 하는 일은 "무엇을 쓸지" 를 정하는 것뿐이다. 실제로 스토어 액션을 호출하는
 * 쪽은 state/presetActions.ts 다. 둘을 나눈 이유는 두 가지다.
 *   1. 미리보기는 문서를 건드리면 안 된다. 같은 계산으로 임시 문서만 만들어야 한다.
 *   2. 이 파일은 window / document / React 를 참조하지 않는다. 테스트가 쉬워진다.
 *
 * 레지스트리와 주고받는 값의 모양은 아래 두 어댑터에만 가둔다.
 *
 *   toEmitContext()   아는 값을 넉넉히 담아 넘긴다 (여분 필드는 무시된다)
 *   readEmission()    결과에서 tracks / modifiers / durationFrames / loop 만 읽는다
 *
 * 프리셋이 새 필드를 내기 시작하면 이 두 함수만 고치면 된다.
 */

import {
  FRAMES_MAX,
  MOTION_FRAMES_MAX,
  GIF_EXACT_FPS,
  SPEED_MAX,
  SPEED_MIN,
  type CharAnimSpec,
  type EffectInstance,
  type EffectParam,
  type Layer,
  type LoopMode,
  type Modifier,
  type MotionProject,
  type RevealSpec,
  type Track,
} from '@/core/types.ts'
import { cycleOffsets, tileTrack } from '@/core/timeTile.ts'
import { hasOwnClock, layerClock } from '@/core/clock.ts'
import { hasMediaLayers } from '@/core/media.ts'
import { solveLayerContain } from '@/core/overscan.ts'
import { normalizeRevealSpec } from '@/core/reveal.ts'
import { normalizeCharAnimSpec } from '@/core/charAnim.ts'
import { layerIntrinsicSize } from '@/core/shape.ts'
import type { EmitContext, MotionPreset, PresetEmission, PresetNotice } from './types.ts'
import { MOTION_PRESET_BY_ID, applyPreset, resolveParams } from './registry.ts'
import { REST_DEFAULT, REST_PARAM, restFraction } from './presets/shared.ts'
import {
  mergePresetAnchor,
  mergePresetCharAnim,
  mergePresetEffects,
  mergePresetPerspective,
  mergePresetReveal,
  mergePresetTracks,
  ownershipFor,
  presetOwnershipRecord,
} from './merge.ts'

// ---------------------------------------------------------------------------
// 공개 타입
// ---------------------------------------------------------------------------

export interface PresetApplyArgs {
  doc: MotionProject
  layerId: string
  presetId: string
  /** 0 ~ 1. 진폭 축. */
  strength: number
  /** 0.5 ~ 2. 시간 축. 값이 클수록 짧아진다. */
  speed: number
  /** 프리셋 고유 파라미터 오버라이드. 생략하면 프리셋 기본값. */
  params?: Record<string, unknown>
}

export interface PresetApplyResult {
  tracks: Track[]
  modifiers: Modifier[]
  durationFrames: number
  /**
   * 속도 1 기준 재생 시간(초). PresetRef.baseSec 으로 들어간다.
   * emit 결과가 아니라 요청한 기준선이다. 이유는 PresetRef.baseSec 주석.
   */
  baseSec: number
  /** 속도 1 일 때의 fps. PresetRef.baseFps 로 들어간다. 속도 유도 fps 의 천장이다. */
  baseFps: number
  /**
   * 속도 때문에 확정된 fps. suggestedFps 와 물리적으로 다른 필드다.
   *
   * suggestedFps 는 "프리셋이 이 fps 를 권한다" 이고 첫 적용에서만 반영된다.
   * 사용자가 프리셋을 갈아탄다고 맞춰 둔 fps 를 덮으면 안 되기 때문이다.
   * 이쪽은 "이 속도로 이 길이를 내려면 fps 가 이만큼이어야 한다" 이고, 사용자가
   * 방금 요구한 결과 그 자체라 항상 반영한다. 같은 필드에 태우면 재적용 경로에서
   * 통째로 지워져 속도 슬라이더가 어느 지점부터 아무 일도 안 하게 된다.
   */
  forcedFps?: number
  /**
   * 이 프리셋은 일부러 프레임 밖으로 나간다 (슬라이드 등장 / 사라짐).
   * 담기 솔버가 개입하면 빠져나가야 할 그림이 가장자리에 붙어 멈춘다.
   */
  allowExit: boolean
  /** 프리셋이 사용자에게 알리려는 말 (점멸 경고, 그림이 더 필요함 등). */
  notices?: PresetNotice[]
  /**
   * 세기 최대치 기준 담기 배율. Layer.containScale 로 들어간다.
   * 담기가 필요 없는 모션이면 없다.
   */
  containScale?: number
  /**
   * 프리셋이 요구하는 글자 등장 모양. Layer.charAnim 으로 들어간다.
   */
  charAnim?: CharAnimSpec
  /**
   * 프리셋이 요구하는 가리기 모양. Layer.reveal 로 들어간다.
   *
   * 이펙트와 달리 undefined 와 "비움" 을 구별하지 않는다. 호출부가 언제나 통째로
   * 대체하므로 값이 없으면 앞 프리셋의 경계선이 지워진다 (motions/types.ts 주석).
   */
  reveal?: RevealSpec
  /** 3D 회전에 쓰는 카메라 거리. 없으면 기본값으로 되돌아간다. */
  perspective?: number
  /** 프리셋이 옮긴 기준점. Layer.anchor 로 들어간다. 경첩 계열만 낸다. */
  anchor?: [number, number]
  /** 프리셋이 요구하는 반복 방식. 없으면 현재 설정을 유지한다. */
  suggestedLoop?: LoopMode
  /**
   * 프리셋이 요구하는 이펙트 스택 전체.
   *
   * undefined 와 빈 배열은 다르다. undefined 는 "이 프리셋은 이펙트를 정의하지
   * 않는다" 이고 레이어의 기존 스택을 그대로 둔다. 빈 배열이면 스택을 비운다.
   * A~E 와 흔들기처럼 이펙트를 안 쓰는 프리셋을 빈 배열로 바꿔 버리면, 사용자가
   * 직접 쌓아 둔 이펙트가 프리셋을 갈아탈 때마다 날아간다.
   */
  effects?: EffectInstance[]
  /**
   * 프리셋이 권장하는 fps.
   *
   * 지지직은 매 프레임 노이즈가 달라 델타 압축 효율이 0 에 수렴한다. 해상도와
   * 프레임 수만 조여도 fps 축이 빠지면 파일이 그대로 커진다. 없으면 현재 fps 를 쓴다.
   */
  suggestedFps?: number
}

/**
 * 프리셋을 갈아탈 때도 살아남는 공통 노브.
 *
 * "톡 튀기" 를 강하게/느리게 맞춰 두고 "지지직" 을 눌렀을 때 강도와 속도가 기본값으로
 * 돌아가면 사용자는 조정값을 잃는다. 반대로 프리셋 고유 파라미터(방향, 진폭 px,
 * 블록 크기 등)는 프리셋마다 의미가 달라 그대로 옮기면 엉뚱한 값이 된다.
 * 그래서 공통 노브만 화이트리스트로 통과시킨다.
 */
export const COMMON_KNOB_KEYS = ['strength', 'speed', 'loop', 'loopMode', 'repeat'] as const

const COMMON_KNOB_SET = new Set<string>(COMMON_KNOB_KEYS)

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

// ---------------------------------------------------------------------------
// 파라미터 물려받기
// ---------------------------------------------------------------------------

/**
 * 프리셋 교체 시 남길 파라미터를 고른다.
 *
 * 계약:
 *   - 같은 프리셋이면 오버라이드를 전부 유지한다 (강도만 바꾼 재적용).
 *   - 다른 프리셋이면 공통 노브만 유지하고 나머지는 버린다. 버린 자리는
 *     새 프리셋의 기본값(resolveParams)이 채운다.
 */
export function carryOverParams(args: {
  fromPresetId: string | null
  toPresetId: string
  params: Readonly<Record<string, unknown>>
}): Record<string, unknown> {
  if (args.fromPresetId === args.toPresetId) return { ...args.params }

  const kept: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args.params)) {
    if (COMMON_KNOB_SET.has(key)) kept[key] = value
  }
  return kept
}

// ---------------------------------------------------------------------------
// 시드
// ---------------------------------------------------------------------------

/**
 * 결정론 시드. Math.random / Date.now 를 쓰면 같은 조작이 다른 결과를 낸다.
 * FNV-1a 32bit 로 문자열을 접는다.
 */
export function seedFor(...parts: string[]): number {
  let h = 0x811c9dc5
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1) {
      h ^= part.charCodeAt(i)
      h = Math.imul(h, 0x01000193)
    }
  }
  return h >>> 0
}

// ---------------------------------------------------------------------------
// 레지스트리 어댑터 (여기에만 구조적 가정을 가둔다)
// ---------------------------------------------------------------------------

type Loose = Record<string, unknown>

function asRecord(value: unknown): Loose {
  return typeof value === 'object' && value !== null ? (value as Loose) : {}
}

function readNumber(source: Loose, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const v = source[key]
    if (typeof v === 'number' && Number.isFinite(v)) return v
  }
  return undefined
}

const LOOP_MODES: readonly string[] = ['once', 'loop', 'pingPong', 'loopWithHold']

function readLoopMode(source: Loose, keys: readonly string[]): LoopMode | undefined {
  for (const key of keys) {
    const v = source[key]
    if (typeof v === 'string' && LOOP_MODES.includes(v)) return v as LoopMode
  }
  return undefined
}

function toEmitContext(args: {
  doc: MotionProject
  layer: Layer
  strength: number
  speed: number
  params: Record<string, number | string | boolean>
  seed: number
  /** 이 계산에서 확정한 fps. 느린 속도에서는 문서의 fps 보다 낮다. */
  fps: number
  /** 속도 1 기준 재생 시간(초). */
  baseSec: number
  /** 한 주기의 천장(프레임). 길이를 못박은 길에서만 넘긴다. */
  spanMax?: number
}): EmitContext {
  const { doc, layer } = args
  const ctx = {
    doc,
    layer,
    layerId: layer.id,
    canvas: { w: doc.canvas.w, h: doc.canvas.h },
    canvasW: doc.canvas.w,
    canvasH: doc.canvas.h,
    fps: args.fps,
    baseSec: args.baseSec,
    // baseSec 을 못 읽는 옛 호출부를 위한 폴백. resolveSpan 은 baseSec 을 먼저 본다.
    durationFrames: Math.round(args.baseSec * args.fps),
    strength: args.strength,
    speed: args.speed,
    params: args.params,
    seed: args.seed,
    // 그림이 그려지는 레이어의 수. "한 장 더 필요하다" 같은 안내가 이걸 본다.
    layerCount: doc.layers.filter((l) => l.type !== 'group' && l.type !== 'audio').length,
    ...(args.spanMax !== undefined ? { spanMax: args.spanMax } : {}),
  }
  // 여분 필드는 무시되고 모자란 필드는 레지스트리 기본값이 채운다.
  return ctx as unknown as EmitContext
}

interface ReadEmission {
  tracks: Track[]
  modifiers: Modifier[]
  durationFrames?: number
  suggestedLoop?: LoopMode
  effects?: EffectInstance[]
  suggestedFps?: number
  reveal?: RevealSpec
  charAnim?: CharAnimSpec
  perspective?: number
  anchor?: [number, number]
  notices?: PresetNotice[]
}

/** [0,1] 두 개짜리 기준점만 통과시킨다. 범위 밖이면 없는 것으로 본다. */
function readAnchor(source: Loose): [number, number] | undefined {
  const raw = source['anchor']
  if (!Array.isArray(raw) || raw.length < 2) return undefined
  const [x, y] = raw
  if (typeof x !== 'number' || !Number.isFinite(x)) return undefined
  if (typeof y !== 'number' || !Number.isFinite(y)) return undefined
  return [clamp(x, 0, 1), clamp(y, 0, 1)]
}

function readEmission(emission: PresetEmission): ReadEmission {
  const e = asRecord(emission)
  const tracks = Array.isArray(e['tracks']) ? (e['tracks'] as Track[]) : []
  const modifiers = Array.isArray(e['modifiers']) ? (e['modifiers'] as Modifier[]) : []
  // 배열이 아니면(=필드가 없으면) undefined 로 남긴다. 여기서 [] 로 채우면
  // 이펙트를 안 쓰는 프리셋이 사용자의 이펙트 스택을 지우게 된다.
  const effects = Array.isArray(e['effects']) ? (e['effects'] as EffectInstance[]) : undefined
  const fps = readNumber(e, ['suggestedFps'])
  // 값 규칙은 core/reveal.ts 한 곳에만 있다. 'none' 은 가리기가 없는 것과 같다.
  const rawCharAnim = e['charAnim']
  const charAnim =
    rawCharAnim && typeof rawCharAnim === 'object'
      ? normalizeCharAnimSpec(rawCharAnim as Partial<CharAnimSpec>)
      : undefined
  const rawReveal = e['reveal']
  const reveal =
    typeof rawReveal === 'object' && rawReveal !== null
      ? normalizeRevealSpec(rawReveal as Partial<RevealSpec>)
      : undefined
  const perspective = readNumber(e, ['perspective'])
  const anchor = readAnchor(e)
  const notices = Array.isArray(e['notices'])
    ? (e['notices'] as PresetNotice[]).filter((n) => typeof n?.message === 'string')
    : []
  return {
    ...(notices.length > 0 ? { notices } : {}),
    tracks,
    modifiers,
    durationFrames: readNumber(e, ['durationFrames', 'frames']),
    suggestedLoop: readLoopMode(e, ['suggestedLoop', 'loopMode', 'loop']),
    effects,
    // 0 이하 fps 는 타임라인을 멈춘다. 읽지 않은 것과 같이 다룬다.
    ...(fps !== undefined && fps > 0 ? { suggestedFps: fps } : {}),
    ...(reveal && reveal.mode !== 'none' ? { reveal } : {}),
    ...(charAnim && charAnim.mode !== 'none' ? { charAnim } : {}),
    ...(perspective !== undefined && perspective >= 0 ? { perspective } : {}),
    ...(anchor ? { anchor } : {}),
  }
}

/**
 * 속도 1 일 때의 재생 시간(초). 속도 노브의 기준선이다.
 *
 * resolveSpan 은 기준선을 speed 로 나눈다. 기준선으로 지금 타임라인 길이를 그대로
 * 넘기면, 그 길이가 이미 직전 적용에서 나눈 결과라서 같은 프리셋을 세 번 누를 때마다
 * 계속 짧아진다. 누를 때마다 결과가 달라지는 버튼이 된다.
 *
 * 프레임이 아니라 초로 들고 있어야 한다. "지금 프레임 x 직전 속도" 로 되짚으면
 * 두 군데서 틀린다. 프레임은 상한 120 에 잘리므로 잘린 뒤에는 곱셈으로 되돌아오지
 * 않고(현재 120 / 직전 속도 0.1 이면 기준선이 6배 틀어진다), fps 가 바뀌면 같은
 * 프레임 수가 다른 시간을 뜻하게 된다.
 *
 * presetRef.baseSec 이 진실이다. 없으면 옛 프로젝트이거나 첫 적용이므로 지금
 * 타임라인에서 읽는다.
 */
export function baselineSec(doc: MotionProject): number {
  const stored = doc.presetRef?.baseSec
  if (typeof stored === 'number' && Number.isFinite(stored) && stored > 0) {
    return clamp(stored, MIN_BASE_SEC, MAX_BASE_SEC)
  }
  const fps = doc.timeline.fps > 0 ? doc.timeline.fps : 25
  return clamp(doc.timeline.durationFrames / fps, MIN_BASE_SEC, MAX_BASE_SEC)
}

/** 기준선의 범위. 상한은 최저 fps 로 프레임 상한을 채웠을 때의 시간이다. */
const MIN_BASE_SEC = 0.04
const MAX_BASE_SEC = MOTION_FRAMES_MAX / 10

/**
 * 속도 1 일 때의 fps. 속도 유도 fps 의 천장이다.
 * 없으면 지금 문서 fps 가 곧 사용자가 고른 값이다 (첫 적용).
 */
export function baselineFps(doc: MotionProject): number {
  const stored = doc.presetRef?.baseFps
  if (typeof stored === 'number' && Number.isFinite(stored) && stored > 0) return stored
  return doc.timeline.fps > 0 ? doc.timeline.fps : 25
}

/**
 * 이 재생 시간을 프레임 상한 안에 담을 수 있는 가장 높은 fps.
 *
 * 느린 모션은 fps 를 함께 내려야 성립한다. 120프레임 상한 때문에 25fps 에서는 4.8초가
 * 최대이고, 10fps 로 내려야 12초가 된다.
 *
 * 두 가지를 지킨다.
 *   1. 올리지 않는다. 사용자가 "느리게" 를 요구했는데 fps 가 25 에서 50 으로
 *      오르면 프레임 수와 파일 크기가 두 배가 된다.
 *   2. GIF 에서 정확한 fps 만 고른다. GIF 지연은 1/100초 정수라 12fps 는 실제로
 *      12.5fps 로, 30fps 는 33.3fps 로 재생된다. 자동으로 고르는 값이 어긋나면
 *      사용자가 고치지도 못한다.
 */
export function fpsForDuration(sec: number, currentFps: number): number {
  const cap = currentFps > 0 ? currentFps : 25
  // 지금 fps 로 담기면 그대로 둔다. 후보를 GIF 정확값에서만 고르면 24/30 같은
  // 비정확 fps 는 절대 반환되지 않아서, 속도 1 로 프리셋을 적용하기만 해도
  // 사용자가 고른 fps 가 소리 없이 강등된다. 내려야 할 때만 정확 사다리를 탄다.
  if (Math.round(sec * cap) <= MOTION_FRAMES_MAX) return cap
  let best = 0
  for (const f of GIF_EXACT_FPS) {
    if (f > cap + 1e-9) continue
    if (Math.round(sec * f) > MOTION_FRAMES_MAX) continue
    if (f > best) best = f
  }
  // 어느 값으로도 안 담기면 가장 낮은 fps 를 쓴다. 길이는 상한에서 잘린다.
  if (best === 0) {
    const lowest = Math.min(...GIF_EXACT_FPS.filter((f) => f <= cap + 1e-9))
    return Number.isFinite(lowest) ? lowest : cap
  }
  return best
}

/** 프리셋이 권장하는 지속시간(ms). 레지스트리가 안 주면 1200ms 를 쓴다. */
function presetDurationMs(preset: MotionPreset): number {
  return readNumber(asRecord(preset), ['durationMs', 'defaultDurationMs', 'duration']) ?? 1200
}

// ---------------------------------------------------------------------------
// 진입점
// ---------------------------------------------------------------------------

/**
 * 프리셋 하나를 레이어에 적용했을 때 문서가 어떤 모양이 되어야 하는지 계산한다.
 * 문서를 바꾸지 않는다. 미리보기와 확정 적용이 같은 결과를 쓰게 하려면 이래야 한다.
 *
 * 파라미터 계약:
 *   params 에는 이 프리셋 고유의 값만 넘긴다. 강도/속도/반복은 별도 인자이며
 *   프리셋을 갈아타도 유지된다. 교체 시 params 를 걸러 내는 규칙은 carryOverParams
 *   가 정의한다. 호출자는 반드시 그 함수를 거친 params 를 넘겨야 한다.
 */
export function applyPresetToLayer(args: PresetApplyArgs): PresetApplyResult {
  const preset = MOTION_PRESET_BY_ID.get(args.presetId)
  if (!preset) throw new Error(`모르는 프리셋입니다: ${args.presetId}`)

  const layer = args.doc.layers.find((l) => l.id === args.layerId)
  if (!layer) throw new Error('적용할 레이어를 찾지 못했습니다.')

  const strength = Number.isFinite(args.strength) ? clamp(args.strength, 0, 1) : 0.5
  const speed = Number.isFinite(args.speed) ? clamp(args.speed, SPEED_MIN, SPEED_MAX) : 1

  /*
   * 머무는 시간은 문서가 기억한다 (PresetRef.rest). 호출부가 따로 넘기지 않으면 그 값을
   * 쓴다. 세기와 속도처럼 프리셋을 갈아타도 따라가는 노브다.
   */
  const storedRest = args.doc.presetRef?.rest
  const params = resolveParams(preset, {
    ...(typeof storedRest === 'number' && Number.isFinite(storedRest) ? { [REST_PARAM.key]: storedRest } : {}),
    ...args.params,
  })

  /*
   * 길이를 못박은 문서(timeline.durationPinned)는 완전히 다른 길을 탄다.
   *
   * 사용자가 트랜스포트 바에 90 을 넣어 뒀는데 모션 속도를 올렸다고 길이가 70 으로
   * 바뀌면, "이 길이를 지켜 달라" 는 선언이 속도 노브 하나에 무너진다. 그래서
   * 못박은 문서에서는 속도가 길이 대신 **그 길이 안에서의 빠르기**를 정한다.
   * 도형 세트의 fitFrames 와 같은 철학이다 (shapes/shared.ts timingOf).
   */
  /*
   * 자기 시계를 가진 레이어(영상 편집의 클립)도 같은 길을 탄다. 클립 하나에 모션을
   * 걸었다고 문서 전체의 길이와 fps 가 바뀌면 다른 클립이 전부 어긋난다.
   */
  /*
   * 컷이 여러 개인 문서도 같다. 길이는 컷 길이의 합이고 길이 입력칸도 잠겨 있다.
   * 프리셋이 길이를 덮으면 뒤쪽 컷에 닿을 수 없게 되고 되돌릴 손잡이도 없다.
   */
  /*
   * 영상이나 소리가 든 문서도 같다. 길이는 영상이 정한다. 프리셋 길이로 덮으면
   * 4초짜리 영상이 열 프레임으로 잘리고, fps 까지 구간 재계산 없이 바뀐다.
   */
  if (
    args.doc.timeline.durationPinned === true ||
    hasOwnClock(layer) ||
    (args.doc.cuts?.length ?? 0) > 1 ||
    hasMediaLayers(args.doc)
  ) {
    return applyPresetPinned(args, preset, layer, strength, speed, params)
  }

  /*
   * 기준선(초) -> 목표 시간(초) -> fps -> 프레임 수. 이 순서를 지켜야 한다.
   *
   * 그 프리셋의 기준선이 문서에 없으면(첫 적용이거나 다른 프리셋으로 갈아탔으면)
   * 프리셋 권장 길이를 기준선으로 삼는다. 같은 프리셋을 다시 누르면 presetRef.baseSec 이
   * 진실이라 몇 번을 눌러도 같은 결과가 나온다.
   *
   * id 를 안 보면 처음 누른 카드 하나가 이후 모든 프리셋의 길이를 지배해
   * defaultDurationMs 가 문서당 1회만 읽힌다. 4초짜리 훑기 다음에 고른 0.5초짜리
   * 튀어오름이 4초 동안 늘어진다.
   */
  const stored = args.doc.presetRef?.baseSec
  const samePreset = args.doc.presetRef?.id === args.presetId
  const hasStored = samePreset && typeof stored === 'number' && Number.isFinite(stored) && stored > 0
  /*
   * 머무는 시간이 생기기 전에 저장한 문서의 기준선은 움직임 길이다. 그대로 쓰면
   * 같은 길이의 절반이 머무는 구간이 되어 등장이 두 배로 빨라진다. 머무는 몫만큼
   * 늘려 읽으면 움직임은 그대로이고 뒤에 머무는 구간만 붙는다 (PresetRef.restBase).
   */
  const legacyRest =
    hasStored &&
    args.doc.presetRef?.restBase !== true &&
    preset.params.some((p) => p.key === REST_PARAM.key)
  const baseSec = hasStored
    ? clamp(baselineSec(args.doc) / (legacyRest ? 1 - REST_DEFAULT / 100 : 1), MIN_BASE_SEC, MAX_BASE_SEC)
    : /*
       * 처음 거는 프리셋이다. 권장 길이는 기본 머무는 시간으로 적혀 있다. 노브가 다른
       * 값이면 움직임 길이는 그대로 두고 머무는 몫만 바꾼 길이로 시작한다.
       */
      clamp(
        (presetDurationMs(preset) / 1000) *
          (preset.params.some((p) => p.key === REST_PARAM.key)
            ? (1 - REST_DEFAULT / 100) / (1 - restFraction(params))
            : 1),
        MIN_BASE_SEC,
        MAX_BASE_SEC,
      )
  const targetSec = baseSec / speed
  // 천장은 지금 fps 가 아니라 사용자가 고른 fps 다. 지금 fps 를 천장으로 쓰면
  // 한 번 내려간 값이 영영 안 올라와 속도를 되돌려도 길이가 안 돌아온다.
  const baseFps = baselineFps(args.doc)
  /*
   * 등장은 fps 를 움직임 길이만 보고 고른다. 머무는 구간은 똑같은 프레임의 반복이라
   * 프레임 예산을 다툴 이유가 없다. 전체 길이로 고르면 느린 속도에서 머무는 프레임
   * 때문에 fps 가 반으로 내려가 정작 움직임이 뚝뚝 끊긴다. 머무는 구간은 남는 예산
   * 안에서만 준다 (presets/shared.ts arriveFrame).
   */
  const rests = preset.params.some((p) => p.key === REST_PARAM.key)
  const fps = fpsForDuration(rests ? targetSec * (1 - restFraction(params)) : targetSec, baseFps)

  const emission = applyPreset(
    preset,
    toEmitContext({
      doc: args.doc,
      layer,
      strength,
      speed,
      params,
      seed: seedFor(args.presetId, layer.id),
      fps,
      baseSec,
    }),
  )

  const read = readEmission(emission)

  // 레지스트리가 길이를 정해 주면 그대로 쓴다. 프리셋이 홀드 배수로 스냅한 결과가
  // 여기 들어오므로 그 값을 기준선으로 되먹이면 안 된다 (PresetRef.baseSec 주석).
  const derived = Math.round(targetSec * fps)
  const durationFrames = clamp(Math.round(read.durationFrames ?? derived), 2, MOTION_FRAMES_MAX)

  const allowExit = preset.overscan === 'allowEmpty'
  const result: PresetApplyResult = {
    tracks: read.tracks,
    modifiers: read.modifiers,
    durationFrames,
    baseSec,
    baseFps,
    allowExit,
    suggestedLoop: read.suggestedLoop,
  }
  // 속도 때문에 fps 를 내렸으면 그 사실을 별도 채널로 싣는다. suggestedFps 는
  // 재적용에서 통째로 지워지므로 여기에 태우면 속도 슬라이더가 먹지 않는다.
  if (fps !== args.doc.timeline.fps) result.forcedFps = fps
  // 프리셋이 이펙트를 정의했을 때만 키를 만든다. undefined 를 실어 보내는 것과
  // 키 자체가 없는 것은 여기서는 같지만, 호출부가 in 연산자를 쓰게 되면 갈린다.
  if (read.effects) result.effects = read.effects
  if (read.suggestedFps !== undefined) result.suggestedFps = read.suggestedFps
  if (read.reveal) result.reveal = read.reveal
  if (read.charAnim) result.charAnim = read.charAnim
  if (read.perspective !== undefined) result.perspective = read.perspective
  if (read.anchor) result.anchor = read.anchor
  if (read.notices) result.notices = read.notices
  if (!allowExit) {
    const reference = containReferenceScale({
      doc: args.doc,
      layer,
      preset,
      params,
      speed,
      durationFrames,
      fps,
    })
    if (reference !== undefined) result.containScale = reference
  }
  return result
}

// ---------------------------------------------------------------------------
// 길이 못박기
// ---------------------------------------------------------------------------

/**
 * 못박은 길이 안에서 프리셋을 앉힌다. 전체 길이와 fps 를 한 프레임도 바꾸지 않는다.
 *
 * 속도가 하는 일이 프리셋의 반복 안전성(loopSafe)에 따라 갈린다.
 *
 *   seamless      한 주기 길이를 속도로 정하고, 그 주기를 못박은 길이 안에 이어
 *                 붙인다 (core/timeTile.ts). 속도 2 면 두 배로 잘게 돈다.
 *                 도형 세트가 fitFrames 위에서 하는 것과 같은 동작이다.
 *   once/pingPong 한 번만 재생하고 남는 구간은 마지막 상태로 멈춘다. 등장을 반복해
 *                 다시 등장시키면 "빠르게" 가 아니라 "여러 번" 이 되기 때문이다.
 *                 속도는 그 한 번이 걸리는 시간을 정한다.
 *
 * 기준선(presetRef.baseSec)은 읽지 않는다. 못박은 길이 자체가 기준선이라, 같은
 * 속도로 몇 번을 다시 적용해도 타임라인에서만 계산하면 결과가 흘러가지 않는다.
 */
function applyPresetPinned(
  args: PresetApplyArgs,
  preset: MotionPreset,
  layer: Layer,
  strength: number,
  speed: number,
  params: Record<string, number | string | boolean>,
): PresetApplyResult {
  const doc = args.doc
  const docTotal = clamp(Math.round(doc.timeline.durationFrames), 2, FRAMES_MAX)
  // 모션을 앉힐 길이는 이 레이어의 한 바퀴다. 자기 시계가 없으면 문서 길이와 같다.
  const total = clamp(layerClock(layer, docTotal).frames, 2, FRAMES_MAX)
  const fps = doc.timeline.fps > 0 ? doc.timeline.fps : 25
  const totalSec = total / fps
  /*
   * 등장은 권장 길이의 일부가 "다 들어온 뒤 머무는 시간" 이다 (presets/shared.ts REST_PARAM).
   * 못박은 문서에서는 그 몫을 뺀다. 여기서는 모션이 끝난 뒤 남는 길이가 곧 머무는
   * 시간이기 때문이다. 빼지 않으면 16 프레임으로 못박은 문서에서 등장이 7 프레임
   * 만에 끝나고 나머지를 서 있는다. 길이를 직접 정한 사람이 원한 것은 그 반대다.
   */
  const rests = preset.params.some((p) => p.key === REST_PARAM.key)
  if (rests) params = { ...params, [REST_PARAM.key]: 0 }
  const naturalSec = Math.max(
    0.04,
    (presetDurationMs(preset) / 1000) * (rests ? 1 - REST_DEFAULT / 100 : 1),
  )
  const seamless = preset.loopSafe === 'seamless'

  let span: number
  let reps = 1
  if (seamless) {
    /*
     * 속도 1 에서 이 문서가 프리셋의 권장 주기를 몇 번 담는가가 기준이다.
     * 주기가 문서보다 길면 1 로 올린다. 문서 길이에 맞춰 한 번 도는 것이 속도 1 이다.
     * 주기 하나가 두 프레임보다 짧아지면 정수 격자에서 뭉개지므로 거기까지만 쪼갠다.
     */
    const repsAt1 = Math.max(1, Math.round(totalSec / naturalSec))
    reps = clamp(Math.round(repsAt1 * speed), 1, Math.max(1, Math.floor(total / 2)))
    span = Math.max(2, Math.round(total / reps))
  } else {
    span = clamp(Math.round((naturalSec / speed) * fps), 2, total)
  }

  const emission = applyPreset(
    preset,
    toEmitContext({
      doc,
      layer,
      strength,
      speed,
      params,
      seed: seedFor(args.presetId, layer.id),
      fps,
      // resolveSpan 은 baseSec / speed * fps 를 쓴다. 여기서 speed 를 미리 곱해
      // 두면 프리셋이 내는 한 주기가 정확히 span 프레임이 된다.
      baseSec: (span * speed) / fps,
      // 한 주기의 천장은 이 레이어의 길이다. 긴 문서에서는 120 프레임을 넘을 수 있다.
      spanMax: total,
    }),
  )
  const read = readEmission(emission)

  // 프리셋이 홀드 배수로 스냅한 길이가 있으면 그것이 실제 주기다.
  const cycle = clamp(Math.round(read.durationFrames ?? span), 2, total)
  let tracks = read.tracks
  let effects = read.effects
  let modifiers = read.modifiers
  if (seamless && reps > 1) {
    const offsets = cycleOffsets(total, reps)
    tracks = tracks.map((t) => tileTrack(t, cycle, offsets))
    effects = effects?.map((e) => retimeEffectForTile(e, cycle, offsets))
    modifiers = modifiers.map((m) => retimeModifierPinned(m, cycle, offsets))
  } else if (cycle < total) {
    /*
     * 한 번짜리 모션이 일찍 끝나는 경우에도 모디파이어의 박자는 지켜야 한다.
     * 모디파이어는 emit 이 잰 주기(cycle)가 아니라 **문서 전체**를 한 바퀴로
     * 평가되므로(core/evaluate.ts), 그대로 두면 빨리 하라고 한 흔들림이 도리어
     * 길게 늘어진다. 주기 수를 전체/주기 비율만큼 올려 초당 박자를 유지한다.
     * 포락선은 이미 cycle 에서 끝나므로 그 뒤는 알아서 잦아든다.
     */
    modifiers = modifiers.map((m) => retimeModifierPinned(m, cycle, cycleOffsets(total, 1)))
  }

  const allowExit = preset.overscan === 'allowEmpty'
  const result: PresetApplyResult = {
    tracks,
    modifiers,
    // 문서 길이는 그대로다. 레이어의 길이(total)와 다를 수 있다.
    durationFrames: docTotal,
    /*
     * baseSec / speed = 못박은 길이. setDurationFrames 가 되짚는 공식과 같은 값이라
     * 못박기를 풀어도 기준선이 지금 길이에서 이어진다.
     */
    baseSec: (docTotal / fps) * speed,
    baseFps: fps,
    allowExit,
    suggestedLoop: read.suggestedLoop,
  }
  if (effects) result.effects = effects
  // suggestedFps 는 싣지 않는다. 못박은 문서는 fps 도 함께 지킨다. forcedFps 도 없다.
  if (read.reveal) result.reveal = read.reveal
  if (read.charAnim) result.charAnim = read.charAnim
  if (read.perspective !== undefined) result.perspective = read.perspective
  if (read.anchor) result.anchor = read.anchor
  if (read.notices) result.notices = read.notices
  if (!allowExit) {
    const reference = containReferenceScale({
      doc,
      layer,
      preset,
      params,
      speed,
      // 담기 극단은 한 주기 안에 다 있다. 이어 붙인 전체가 아니라 주기로 잰다.
      durationFrames: cycle,
      fps,
    })
    if (reference !== undefined) result.containScale = reference
  }
  return result
}

/**
 * 못박은 길이 위에서 모디파이어의 박자를 지킨다.
 *
 * 모디파이어는 문서 전체를 한 바퀴로 평가된다 (core/evaluate.ts). emit 은 한 주기
 * (cycle) 기준으로 주기 수를 골랐으므로, 전체가 주기보다 길면 그 비율만큼 주기 수를
 * 올려야 초당 박자가 유지된다. sine 과 spring 은 정수 주기가 이음새의 근거라
 * 반올림을 지키고, loopNoise 의 cycles 는 노이즈 반지름이라 실수 그대로 늘린다.
 *
 * 포락선은 키프레임이므로 트랙과 같은 규칙으로 이어 붙인다. 이어 붙일 반복이
 * 없으면(offsets 가 두 칸) 원래 키를 그대로 두어, 한 번짜리 모션의 감쇠가
 * 주기 끝에서 잦아든 채 남게 한다.
 */
function retimeModifierPinned(
  modifier: Modifier,
  cycle: number,
  offsets: readonly number[],
): Modifier {
  const total = offsets[offsets.length - 1] ?? cycle
  if (total <= cycle) return modifier
  const factor = total / cycle
  const out: Modifier = { ...modifier }
  out.cycles =
    modifier.type === 'loopNoise'
      ? modifier.cycles * factor
      : Math.max(1, Math.round(modifier.cycles * factor))
  if (modifier.envelope && modifier.envelope.length > 0 && offsets.length > 2) {
    out.envelope = tileTrack(
      { id: `${modifier.id}:env`, prop: 'opacity', unit: 'ratio', keys: modifier.envelope },
      cycle,
      offsets,
    ).keys
  }
  return out
}

/**
 * 이어 붙인 트랙과 같은 시계를 타도록 이펙트를 다시 배치한다.
 *
 * 구간(range)은 주기 안 비율을 전체 길이로 편다. 노이즈류 이펙트는 연속이라 이걸로
 * 충분하다. 파라미터에 걸린 시간축 트랙(맥동 등)은 키프레임 트랙과 같은 규칙으로
 * 이어 붙인다. 닫히지 않은 트랙은 tileTrack 이 스스로 한 프레임 앞에서 끊는다.
 */
function retimeEffectForTile(
  effect: EffectInstance,
  cycle: number,
  offsets: readonly number[],
): EffectInstance {
  const total = offsets[offsets.length - 1] ?? cycle
  const reps = Math.max(1, offsets.length - 1)
  const out: EffectInstance = { ...effect }
  /*
   * 효과도 주기마다 되풀이한다 (EffectInstance.period).
   *
   * 예전에는 구간을 전체 길이로 늘이기만 했다. 그러면 흔들림은 여덟 번 튀는데 화면
   * 깨짐은 두 번만, 그것도 네 배 길게 나왔다. 물결과 주사선처럼 "루프당 몇 번" 으로
   * 도는 값은 문서 전체를 한 바퀴로 세어 속도 슬라이더가 아무 일도 하지 않았다.
   */
  const period = total / reps
  if (reps > 1 && period >= 2) {
    out.period = period
    if (effect.range) {
      const last = Math.max(0, Math.ceil(period) - 1)
      out.range = [
        clamp(Math.round((effect.range[0] * period) / cycle), 0, last),
        clamp(Math.round((effect.range[1] * period) / cycle), 0, last),
      ]
    }
  } else if (effect.range) {
    out.range = [
      clamp(Math.round((effect.range[0] * total) / cycle), 0, Math.max(0, total - 1)),
      clamp(Math.round((effect.range[1] * total) / cycle), 0, Math.max(0, total - 1)),
    ]
  }
  const params: Record<string, EffectParam> = {}
  for (const key of Object.keys(effect.params)) {
    const value = effect.params[key]
    if (value === undefined) continue
    params[key] =
      typeof value === 'object' && value !== null && Array.isArray(value.keys)
        ? tileTrack(value, cycle, offsets)
        : value
  }
  out.params = params
  return out
}

/**
 * 담기 기준값의 하한. 이보다 작게 잡지 않는다.
 *
 * 프레임의 60% 는 스티커가 아직 스티커로 보이는 크기다. 이 아래로 내려가면 사용자는
 * 모션을 고른 것이 아니라 이미지가 줄어든 것으로 읽는다.
 */
const CONTAIN_REFERENCE_FLOOR = 0.6

/**
 * 세기를 최대로 올렸을 때도 프레임 안에 담기는 배율.
 *
 * 지금 세기로 재면 안 되는 이유는 Layer.containScale 주석에 적었다. 요약하면,
 * 매번 다시 풀면 모션의 극단이 항상 프레임에 딱 맞아 세기 슬라이더가 화면에서
 * 아무 일도 안 하는 것처럼 보인다.
 *
 * 프리셋을 세기 1.0 으로 한 번 더 emit 해서 그 결과만 담긴 임시 문서를 만들고,
 * 거기에 담기 솔버를 돌린다. 문서 스토어는 건드리지 않는다.
 */
function containReferenceScale(args: {
  doc: MotionProject
  layer: Layer
  preset: MotionPreset
  params: Record<string, number | string | boolean>
  speed: number
  durationFrames: number
  /** 이 적용에서 확정된 fps. 문서의 fps 와 다를 수 있다. */
  fps: number
}): number | undefined {
  const { doc, layer, preset, params, speed, durationFrames, fps } = args
  // 도형에는 에셋이 없다. 자연 크기는 core/shape.ts 가 한 곳에서 정한다.
  const size = layerIntrinsicSize(layer, (assetId) => {
    const found = doc.assets.find((a) => a.id === assetId)
    return found ? { width: found.naturalW, height: found.naturalH } : undefined
  })
  if (!size || size.width <= 0 || size.height <= 0) return undefined

  let emission: PresetEmission
  try {
    emission = applyPreset(
      preset,
      toEmitContext({
        doc,
        layer,
        strength: 1,
        speed,
        params,
        seed: seedFor(preset.id, layer.id),
        // 기준 배율은 이 적용에서 확정된 길이 그대로 재야 한다. 다른 fps 로 재면
        // 홀드 배수가 달라져 담기 배율이 실제와 어긋난다.
        fps,
        baseSec: (durationFrames / fps) * speed,
      }),
    )
  } catch {
    // 기준값을 못 구해도 담기 자체는 문서 기반으로 계속 돈다. 조용히 포기한다.
    return undefined
  }

  const read = readEmission(emission)
  /*
   * 잴 레이어는 **적용이 끝난 뒤의 모습**이어야 한다.
   *
   * 예전에는 트랙과 모디파이어만 갈아끼우고 기준점 / 글자등장 / 가리기 / 원근은
   * `...layer` 로 앞 프리셋이 남긴 값을 그대로 들고 쟀다. 그런데 바로 그 값들을
   * 같은 적용의 뒷단(state/document.ts applyPresetTracks)이 새 프리셋 것으로 덮거나
   * 기본값으로 되돌린다. 즉 적용이 끝나면 존재하지 않을 상태에서 기준 배율을 재고,
   * 그 값이 Layer.containScale 로 문서에 남았다.
   *
   * 그래서 「경첩 열리며 등장」(기준점을 변으로 옮긴다) 다음에 「한 바퀴 회전」을
   * 누르면, 기준점은 한가운데로 돌아가는데 담기 배율만 변에서 돈 원 기준(0.6)으로
   * 박혀 그림이 60% 로 줄어든 채 돌았다. 깨끗한 레이어에 같은 프리셋만 누르면
   * 100% 다. A->B->A 가 원래 값으로 안 돌아오는 자리이기도 하다.
   *
   * 병합 규칙은 여기서 다시 적지 않는다. 확정 적용과 같은 헬퍼를 쓴다(merge.ts).
   */
  const owned = ownershipFor(doc, layer.id)
  const probeReveal = mergePresetReveal(layer.reveal, read.reveal, owned)
  const probeCharAnim = mergePresetCharAnim(layer.charAnim, read.charAnim, owned)
  const probePerspective = mergePresetPerspective(layer.perspective, read.perspective, owned)

  const probeLayer: Layer = {
    ...layer,
    tracks: read.tracks,
    modifiers: read.modifiers,
    anchor: mergePresetAnchor(layer.anchor, read.anchor, owned),
    // 부모 상속까지 재현할 필요는 없다. 기준값은 이 레이어 자신의 모션 크기다.
    parentId: null,
    fillsCanvas: false,
    keepInside: true,
    motionExitsFrame: false,
  }
  // 없으면 키 자체를 만들지 않는다. 문서 규칙과 같다(core/types.ts).
  if (probeReveal) probeLayer.reveal = probeReveal
  else delete probeLayer.reveal
  if (probeCharAnim) probeLayer.charAnim = probeCharAnim
  else delete probeLayer.charAnim
  if (probePerspective !== undefined) probeLayer.perspective = probePerspective
  else delete probeLayer.perspective
  const probeDoc: MotionProject = {
    ...doc,
    layers: [probeLayer],
    timeline: { ...doc.timeline, durationFrames, fps },
  }

  const need = solveLayerContain(probeDoc, probeLayer, size.width, size.height)
  if (need.correction >= 1) return undefined
  // 하한 아래로는 기준값을 쓰지 않는다. 세기를 끝까지 올려야 성립하는 프리셋(한 점으로
  // 파고드는 사진 훑기 같은 것)은 기준값이 33% 까지 내려가는데, 그러면 세기를 낮춰
  // 써도 스티커가 프레임 구석에 조그맣게 남는다. 하한에 걸리면 문서 기반 계산이
  // 대신 잡으므로 잘림은 그대로 막힌다. 대신 그 프리셋에서는 세기를 올릴 때
  // 그림이 조금 더 작아진다.
  return Math.max(CONTAIN_REFERENCE_FLOOR, need.correction)
}

/**
 * 권장 fps 까지 반영한 계산.
 *
 * allowFps 는 "이번 적용이 fps 를 바꿔도 되는가" 다. 반복 모드와 같은 규칙으로
 * **첫 적용에서만** true 다. 프리셋을 갈아탄다고 사용자가 맞춰 둔 fps 를 덮으면
 * 조정값을 날린다.
 *
 * fps 가 바뀌면 프리셋이 프레임으로 환산해 둔 값들(폭발 사건 구간 80ms, 점멸 상한)이
 * 달라진다. 그래서 바뀐 타임라인으로 한 번 더 계산한다. 한 번만 계산하고 fps 만 내리면
 * 25fps 로 잰 구간이 20fps 타임라인에 얹혀 사건이 길어진다.
 */
export function applyPresetWithFps(args: PresetApplyArgs, allowFps: boolean): PresetApplyResult {
  const first = applyPresetToLayer(args)
  const wanted = first.suggestedFps
  if (!allowFps || wanted === undefined || wanted === args.doc.timeline.fps) {
    // forcedFps 는 지우지 않는다. 그쪽은 사용자가 방금 고른 속도의 결과다.
    if (!allowFps) delete first.suggestedFps
    return first
  }

  const doc: MotionProject = {
    ...args.doc,
    timeline: { ...args.doc.timeline, fps: wanted },
  }
  const second = applyPresetToLayer({ ...args, doc })
  second.suggestedFps = wanted
  return second
}

/**
 * 이 적용이 문서에 심을 최종 fps.
 *
 * 권한이 둘이라 우선순위를 한 곳에서 정한다. 프리셋 권장 fps 는 용량 통제이고
 * 속도 유도 fps 는 길이 확보라, **둘 중 낮은 쪽**을 쓰면 두 요구가 모두 지켜진다.
 */
export function finalFps(result: PresetApplyResult, currentFps: number): number {
  const candidates = [result.forcedFps, result.suggestedFps].filter(
    (f): f is number => typeof f === 'number' && f > 0,
  )
  if (candidates.length === 0) return currentFps
  return Math.min(...candidates)
}

// ---------------------------------------------------------------------------
// 임시 문서 만들기 (호버 미리보기 / 카드 썸네일)
// ---------------------------------------------------------------------------

/**
 * 계산 결과를 문서 스냅샷에 얹는다. 원본은 건드리지 않는다.
 *
 * 병합 규칙은 motions/merge.ts 한 곳에만 있다. document.ts 의 applyPresetTracks 와
 * **같은 헬퍼를 써야** 호버 미리보기와 확정 적용이 같은 그림을 낸다. 여기서 규칙을
 * 다시 적으면 다시 갈라진다 (merge.ts 상단 주석).
 */
export function withPresetApplied(
  doc: MotionProject,
  layerId: string,
  result: PresetApplyResult,
): MotionProject {
  // 확정 적용(document.ts applyPresetTracks)과 같은 헬퍼여야 미리보기와 결과가 갈리지 않는다.
  const owned = ownershipFor(doc, layerId)
  // 소유권 기록도 확정 적용과 같은 함수로 만든다. 임시 문서가 "적용이 끝난 뒤의
  // 문서" 와 같은 모양이어야 그 위에서 하는 어떤 판단도 갈리지 않는다.
  const ownership = presetOwnershipRecord({
    tracks: result.tracks,
    effectIds: (result.effects ?? []).map((e) => e.id),
    reveal: result.reveal,
    charAnim: result.charAnim,
    perspective: result.perspective,
    anchor: result.anchor,
  })
  const layers = doc.layers.map((layer) =>
    layer.id === layerId
      ? {
          ...layer,
          tracks: mergePresetTracks(layer.tracks, result.tracks, owned),
          modifiers: result.modifiers,
          effects: mergePresetEffects(layer.effects, result.effects, owned),
          presetOwnership: ownership,
          // 담기 솔버가 미리보기와 확정 적용에서 같은 판단을 하도록 여기서도 심는다.
          // 빠뜨리면 슬라이드 사라짐이 호버 때만 가장자리에서 멈추고, 세기에 따라
          // 그림 크기가 미리보기에서만 달라진다.
          motionExitsFrame: result.allowExit,
          containScale: result.containScale,
          /*
           * 가리기와 원근도 미리보기에서 그대로 보여야 한다. 빼면 호버에서는
           * 경계선 없이 열려 있다가 클릭하는 순간 갑자기 잘린 그림이 나온다.
           * 소유권 규칙도 확정 적용과 **같은 헬퍼**를 써야 두 결과가 갈리지 않는다.
           */
          reveal: mergePresetReveal(layer.reveal, result.reveal, owned),
          charAnim: mergePresetCharAnim(layer.charAnim, result.charAnim, owned),
          perspective: mergePresetPerspective(layer.perspective, result.perspective, owned),
          anchor: mergePresetAnchor(layer.anchor, result.anchor, owned),
        }
      : layer,
  )

  const loop = result.suggestedLoop
    ? { ...doc.timeline.loop, mode: result.suggestedLoop }
    : doc.timeline.loop

  return {
    ...doc,
    layers,
    timeline: {
      ...doc.timeline,
      durationFrames: result.durationFrames,
      // 확정 적용이 fps 를 내리면 미리보기도 같은 fps 로 보여 줘야 한다.
      // 규칙은 finalFps 한 곳에만 둔다. 여기서 따로 고르면 호버와 클릭이 갈린다.
      fps: finalFps(result, doc.timeline.fps),
      loop,
    },
    // 기준선도 함께 얹어야 미리보기에서 속도를 두 번 바꿔도 길이가 흘러가지 않는다.
    presetRef: doc.presetRef
      ? { ...doc.presetRef, baseSec: result.baseSec, baseFps: result.baseFps, restBase: true }
      : doc.presetRef,
  }
}

/**
 * 호버 미리보기와 카드 썸네일이 쓰는 임시 문서.
 * 문서 스토어를 거치지 않으므로 undo 스택이 오염되지 않는다.
 */
export function buildPreviewDoc(args: PresetApplyArgs, allowFps = true): MotionProject {
  return withPresetApplied(args.doc, args.layerId, applyPresetWithFps(args, allowFps))
}
