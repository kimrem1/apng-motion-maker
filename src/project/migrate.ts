/**
 * 프로젝트 스키마 마이그레이션과 복구.
 *
 * 두 가지 일을 한다.
 *   1. 옛 스키마를 현재 스키마로 올린다. 지금은 'motion-maker/1' 하나뿐이지만
 *      단계 목록(MIGRATIONS)의 구조를 지금 만들어 둔다. 나중에 스키마가 갈라질 때
 *      호출부를 건드리지 않고 단계만 얹으면 되게 하려는 것이다.
 *   2. 값을 검증하고 복구한다. 이쪽이 훨씬 중요하다.
 *
 * 복구 원칙:
 *   - 절대 던지지 않는다. 사용자 파일을 못 열면 그 작업은 사라진다.
 *   - 모르는 필드는 버리지 않는다. 앞으로 생길 필드를 옛 버전이 지워 버리면 안 된다.
 *   - 고칠 수 없는 것만 버리고, 버린 것은 전부 경고로 남긴다.
 *
 * DOM 을 참조하지 않는다.
 */

import {
  CANVAS_MAX,
  CANVAS_MIN,
  FPS_CHOICES,
  FRAMES_MAX,
  MOTION_FRAMES_MAX,
  MOTION_REPEAT_MAX,
  MOTION_REPEAT_MIN,
  SPEED_DEFAULT,
  SPEED_MAX,
  SPEED_MIN,
  PERSPECTIVE_MAX,
  RENDER_REVISION,
  SCHEMA_ID,
  type BackgroundType,
  BLEND_MODE_LIST,
  type BlendMode,
  type CompositeOp,
  type EffectInstance,
  type EffectParam,
  type FitMode,
  type Handle,
  type Interp,
  type Keyframe,
  type Layer,
  type LayerType,
  type LoopMode,
  type Modifier,
  type ModifierTarget,
  type ModifierType,
  type MotionProject,
  type PresetOwnershipRecord,
  type RevealSpec,
  type SafeZonePolicy,
  type CharAnimSpec,
  type CutSpec,
  type ShapeSpec,
  type SpringFit,
  type TextSpec,
  type MediaSpec,
  type SpringSpec,
  type Track,
  type TrackProp,
  type TrackUnit,
} from '@/core/types.ts'
import { TRACK_DEFAULTS, createEmptyProject } from '@/core/factory.ts'
import { normalizeShapeSpec } from '@/core/shape.ts'
import { normalizeRevealSpec } from '@/core/reveal.ts'
import { isMediaLayer, normalizeMediaSpec } from '@/core/media.ts'
import { canRepeat, normalizeRepeatSpec } from '@/core/repeat.ts'
import { normalizeTextSpec } from '@/core/text.ts'
import { normalizeCharAnimSpec } from '@/core/charAnim.ts'
import { CUT_FRAMES_MIN, cutRanges, cutsTotalFrames, normalizeCut } from '@/core/cuts.ts'
import { EFFECT_BY_ID } from '@/effects/registry.ts'
import { normalizeParticleSpec } from '@/particles/config.ts'

// ---------------------------------------------------------------------------
// 허용값 목록
// ---------------------------------------------------------------------------

const TRACK_PROPS = Object.keys(TRACK_DEFAULTS) as TrackProp[]
const TRACK_UNITS: TrackUnit[] = ['ratio', 'px', 'percentOfCanvas', 'deg', 'norm']
const INTERPS: Interp[] = ['bezier', 'linear', 'hold', 'spring', 'samples']
const COMPOSITES: CompositeOp[] = ['replace', 'add', 'multiply']
const MODIFIER_TYPES: ModifierType[] = ['sine', 'loopNoise', 'eventBurst', 'spring', 'audioEnvelope']
const MODIFIER_TARGETS: ModifierTarget[] = [
  'translateX',
  'translateY',
  'rotate',
  'scale',
  'opacity',
  'skewX',
  'skewY',
]
const LOOP_MODES: LoopMode[] = ['once', 'loop', 'pingPong', 'loopWithHold']
const BACKGROUND_TYPES: BackgroundType[] = ['alpha', 'solid', 'blurExtend', 'mirror']
const SAFE_POLICIES: SafeZonePolicy[] = ['autoFit', 'backgroundFill', 'warn', 'allowEmpty']
const FIT_MODES: FitMode[] = ['cover', 'contain', 'fill', 'none']
const BLEND_MODES: readonly BlendMode[] = BLEND_MODE_LIST
const LAYER_TYPES: LayerType[] = [
  'image',
  'solid',
  'group',
  'shape',
  'text',
  'particle',
  'video',
  'audio',
]
const SPRING_MODES: SpringSpec['mode'][] = ['physical', 'visual']
const SPRING_FITS: SpringFit[] = ['springDrivesDuration', 'fitToDuration']

/** 레지스트리는 Map 이라 그대로는 Set 자리에 못 들어간다. 키만 뽑아 한 번 만든다. */
const DEFAULT_EFFECT_TYPES: ReadonlySet<string> = new Set(EFFECT_BY_ID.keys())

/** 이 상한을 넘는 fps 는 사람이 만든 값이 아니다. 프레임 예산 계산이 무너진다. */
const FPS_MAX = 240

/** 목록 안의 가장 가까운 fps. 12.5 가 있어서 정수 반올림을 쓰면 안 된다. */
function pickFps(fps: number): number {
  let best: number = FPS_CHOICES[0]
  let gap = Infinity
  for (const choice of FPS_CHOICES) {
    const d = Math.abs(choice - fps)
    if (d < gap) { gap = d; best = choice }
  }
  return best
}

// ---------------------------------------------------------------------------
// 공개 타입
// ---------------------------------------------------------------------------

export interface MigrationResult {
  doc: MotionProject
  warnings: string[]
}

export interface MigrateOptions {
  /**
   * 알려진 이펙트 type 집합. 기본값은 이펙트 레지스트리다.
   * 테스트에서 레지스트리와 무관하게 규칙만 확인할 때 주입한다.
   */
  knownEffectTypes?: ReadonlySet<string>
}

// ---------------------------------------------------------------------------
// 경고 수집
// ---------------------------------------------------------------------------

/**
 * 같은 문장을 반복하지 않고 개수를 제한한다.
 * 키프레임 200개가 깨진 파일에서 경고 200줄을 띄우면 아무도 읽지 않는다.
 */
const MAX_WARNINGS = 12

class WarningBag {
  private readonly seen = new Set<string>()
  private readonly list: string[] = []
  private extra = 0

  add(message: string): void {
    if (this.seen.has(message)) return
    this.seen.add(message)
    if (this.list.length >= MAX_WARNINGS) {
      this.extra += 1
      return
    }
    this.list.push(message)
  }

  toArray(): string[] {
    if (this.extra === 0) return [...this.list]
    return [...this.list, `그 밖에 ${this.extra}가지 문제를 복구했습니다.`]
  }
}

// ---------------------------------------------------------------------------
// 원시 값 강제
// ---------------------------------------------------------------------------

type RawRecord = Record<string, unknown>

function isRecord(v: unknown): v is RawRecord {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

function num(v: unknown, fallback: number, lo = Number.NEGATIVE_INFINITY, hi = Number.POSITIVE_INFINITY): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return clamp(v, lo, hi)
}

function int(v: unknown, fallback: number, lo: number, hi: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return clamp(Math.round(v), lo, hi)
}

function str(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function pick<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
}

/** 값이 있고 허용 목록 밖일 때만 true. 없는 값은 경고 대상이 아니다. */
function isBadEnum(v: unknown, allowed: readonly string[]): boolean {
  return v !== undefined && v !== null && !(typeof v === 'string' && allowed.includes(v))
}

// ---------------------------------------------------------------------------
// 스키마 단계
// ---------------------------------------------------------------------------

interface Migration {
  readonly from: string
  readonly to: string
  run(raw: RawRecord, warn: (message: string) => void): RawRecord
}

/**
 * 옛 버전 -> 새 버전 변환기.
 *
 * 지금은 비어 있다. 스키마가 'motion-maker/2' 로 올라가면 여기에
 * { from: 'motion-maker/1', to: 'motion-maker/2', run } 을 하나 넣으면 끝난다.
 */
const MIGRATIONS: readonly Migration[] = []

const KNOWN_SCHEMAS: ReadonlySet<string> = new Set<string>([
  SCHEMA_ID,
  ...MIGRATIONS.map((m) => m.from),
])

function upgradeSchema(raw: RawRecord, from: string, bag: WarningBag): RawRecord {
  let current = raw
  let version = from
  const visited = new Set<string>()

  while (version !== SCHEMA_ID) {
    if (visited.has(version)) break
    visited.add(version)
    const step = MIGRATIONS.find((m) => m.from === version)
    if (!step) break
    current = step.run(current, (m) => bag.add(m))
    version = step.to
  }
  return current
}

// ---------------------------------------------------------------------------
// 정규화
// ---------------------------------------------------------------------------

function normalizeHandle(raw: unknown): Handle | undefined {
  if (!isRecord(raw)) return undefined
  // x 를 [0,1] 로 자르면 베지어 역산 실패가 구조적으로 불가능해진다.
  // y 는 자르지 않는다. 오버슈트를 허용해야 한다.
  return { x: num(raw.x, 0.33, 0, 1), y: num(raw.y, 0, -1e6, 1e6) }
}

function normalizeSpring(raw: unknown): SpringSpec | undefined {
  if (!isRecord(raw)) return undefined
  return {
    ...raw,
    mode: pick(raw.mode, SPRING_MODES, 'visual'),
    stiffness: num(raw.stiffness, 170, 0.01, 100000),
    damping: num(raw.damping, 26, 0, 100000),
    mass: num(raw.mass, 1, 0.001, 1000),
    visualDuration: num(raw.visualDuration, 0.5, 0.001, 60),
    bounce: num(raw.bounce, 0, -1, 1),
    fit: pick(raw.fit, SPRING_FITS, 'fitToDuration'),
    bakeSamples: int(raw.bakeSamples, 60, 2, 2048),
  } as SpringSpec
}

/**
 * 키프레임 목록.
 *
 * 정렬과 중복 프레임 제거가 핵심이다. 평가기는 키가 프레임 오름차순임을 전제하고,
 * 같은 프레임에 키가 둘이면 세그먼트 길이가 0 이 된다. evalTrack 에 방어가 있지만
 * 그래프 에디터와 키 이동은 중복을 가정하지 않는다.
 */
function normalizeKeys(raw: unknown, identity: number, bag: WarningBag): Keyframe[] {
  const out: Keyframe[] = []
  for (const item of asArray(raw)) {
    if (!isRecord(item)) {
      bag.add('키프레임 하나를 읽을 수 없어 건너뛰었습니다.')
      continue
    }
    const key: Keyframe = {
      ...item,
      f: int(item.f, 0, 0, FRAMES_MAX * 8),
      v: num(item.v, identity, -1e9, 1e9),
      interp: pick(item.interp, INTERPS, 'bezier'),
    } as Keyframe

    if (isBadEnum(item.interp, INTERPS)) bag.add('알 수 없는 보간 방식을 기본값으로 바꿨습니다.')

    const out0 = normalizeHandle(item.out)
    const in0 = normalizeHandle(item.in)
    if (out0) key.out = out0
    else delete key.out
    if (in0) key.in = in0
    else delete key.in

    const spring = normalizeSpring(item.spring)
    if (spring) key.spring = spring
    else delete key.spring

    if (typeof item.easingPreset !== 'string') delete key.easingPreset

    out.push(key)
  }

  out.sort((a, b) => a.f - b.f)

  const deduped: Keyframe[] = []
  for (const key of out) {
    const prev = deduped[deduped.length - 1]
    if (prev && prev.f === key.f) {
      bag.add('같은 위치에 겹친 키프레임을 정리했습니다.')
      continue
    }
    deduped.push(key)
  }
  return deduped
}

/** 이펙트 파라미터에 붙은 트랙. prop/unit 은 평가에 쓰이지 않으므로 그대로 둔다. */
function normalizeParamTrack(raw: RawRecord, bag: WarningBag): Track {
  return {
    ...raw,
    id: str(raw.id, ''),
    prop: pick(raw.prop, TRACK_PROPS, 'opacity'),
    unit: pick(raw.unit, TRACK_UNITS, 'ratio'),
    keys: normalizeKeys(raw.keys, 0, bag),
  } as Track
}

function normalizeTrack(raw: RawRecord, bag: WarningBag): Track | null {
  if (isBadEnum(raw.prop, TRACK_PROPS) || typeof raw.prop !== 'string') {
    bag.add('알 수 없는 속성의 트랙을 버렸습니다.')
    return null
  }
  const prop = raw.prop as TrackProp
  const defaults = TRACK_DEFAULTS[prop]
  const keys = normalizeKeys(raw.keys, defaults.identity, bag)
  if (keys.length === 0) {
    // 키가 없는 트랙은 아무 값도 만들지 못한다. 없는 것과 같으므로 버린다.
    bag.add('값이 비어 있는 트랙을 버렸습니다.')
    return null
  }

  const track: Track = {
    ...raw,
    id: str(raw.id, ''),
    prop,
    unit: pick(raw.unit, TRACK_UNITS, defaults.unit),
    keys,
  } as Track

  if (raw.composite === undefined) delete track.composite
  else track.composite = pick(raw.composite, COMPOSITES, 'replace')

  if (raw.animated === undefined) delete track.animated
  else track.animated = bool(raw.animated, keys.length > 1)

  return track
}

function normalizeModifier(raw: unknown, bag: WarningBag): Modifier | null {
  if (!isRecord(raw)) return null
  if (isBadEnum(raw.type, MODIFIER_TYPES) || typeof raw.type !== 'string') {
    bag.add('알 수 없는 흔들림 종류를 버렸습니다.')
    return null
  }
  if (isBadEnum(raw.target, MODIFIER_TARGETS) || typeof raw.target !== 'string') {
    bag.add('흔들림이 가리키는 속성을 알 수 없어 버렸습니다.')
    return null
  }

  const mod: Modifier = {
    ...raw,
    id: str(raw.id, ''),
    type: raw.type as ModifierType,
    target: raw.target as ModifierTarget,
    blendOp: pick(raw.blendOp, COMPOSITES, 'add'),
    // 프리셋이 심는 시드는 32비트 부호 없는 값이다. 2^31 에서 자르면 다시 열 때 무늬가 바뀐다.
    seed: int(raw.seed, 1, 0, 0xffffffff),
    amplitude: num(raw.amplitude, 0, -1e6, 1e6),
    // sine 은 정수 주기여야 심리스 루프가 된다.
    cycles: num(raw.cycles, 1, 0, 1000),
    octaves: int(raw.octaves, 1, 1, 8),
    persistence: num(raw.persistence, 0.5, 0, 1),
    lacunarity: num(raw.lacunarity, 2, 0.01, 16),
    holdFrames: int(raw.holdFrames, 1, 1, FRAMES_MAX),
    decay: num(raw.decay, 0, 0, 100),
  } as Modifier

  if (raw.envelope === undefined) delete mod.envelope
  else mod.envelope = normalizeKeys(raw.envelope, 0, bag)

  return mod
}

function normalizeEffect(
  raw: unknown,
  known: ReadonlySet<string>,
  takenIds: Set<string>,
  reservedIds: ReadonlySet<string>,
  bag: WarningBag,
): EffectInstance | null {
  if (!isRecord(raw)) return null
  const type = str(raw.type, '')
  if (type.length === 0) {
    bag.add('종류가 없는 효과를 버렸습니다.')
    return null
  }

  const params: Record<string, EffectParam> = {}
  const rawParams: RawRecord = isRecord(raw.params) ? raw.params : {}
  for (const [key, value] of Object.entries(rawParams)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      params[key] = value
      continue
    }
    if (isRecord(value) && Array.isArray(value.keys)) {
      params[key] = normalizeParamTrack(value, bag)
      continue
    }
    bag.add('효과의 값 하나를 읽을 수 없어 기본값으로 되돌렸습니다.')
  }

  const known0 = known.has(type)
  const fx: EffectInstance = {
    ...raw,
    id: claimId('e', str(raw.id, ''), takenIds, reservedIds),
    type,
    // 모르는 효과는 지우지 않는다. 껐다가, 나중 버전에서 그대로 다시 켤 수 있게 남긴다.
    enabled: known0 ? bool(raw.enabled, true) : false,
    seed: int(raw.seed, 1, 1, 0xffffffff),
    holdFrames: int(raw.holdFrames, 1, 1, FRAMES_MAX),
    requiresHistory: bool(raw.requiresHistory, false),
    params,
  } as EffectInstance

  if (!known0) bag.add(`이 버전이 모르는 효과(${type})를 꺼 두었습니다.`)

  const range = asArray(raw.range)
  if (range.length === 2) {
    const a = int(range[0], 0, 0, FRAMES_MAX * 8)
    const b = int(range[1], FRAMES_MAX, 0, FRAMES_MAX * 8)
    fx.range = [Math.min(a, b), Math.max(a, b)]
  } else {
    delete fx.range
  }

  // 한 바퀴 길이. 뜻 없는 값은 키를 남기지 않는다.
  const period = Number(raw.period)
  if (Number.isFinite(period) && period >= 2) fx.period = Math.min(period, FRAMES_MAX)
  else delete fx.period

  return fx
}

/**
 * 빈 id 를 채우고 중복 id 를 갈라 준다. 같은 id 가 둘이면 조회가 엉뚱한 것을 집는다.
 *
 * reserved 는 아직 처리하지 않은 뒤쪽 항목의 id 까지 포함한다. 이게 없으면 새로 만든
 * id 가 뒤에서 나올 진짜 id 와 부딪혀 문제를 한 칸 미루기만 한다.
 */
function claimId(prefix: string, wanted: string, taken: Set<string>, reserved: ReadonlySet<string>): string {
  if (wanted.length > 0 && !taken.has(wanted)) {
    taken.add(wanted)
    return wanted
  }
  let n = 1
  let candidate = `${prefix}${n}`
  while (taken.has(candidate) || reserved.has(candidate)) {
    n += 1
    candidate = `${prefix}${n}`
  }
  taken.add(candidate)
  return candidate
}

/** 목록에서 문자열 id 만 걷어 낸다. claimId 의 reserved 를 만들 때 쓴다. */
function collectIds(items: unknown[]): Set<string> {
  const out = new Set<string>()
  for (const item of items) {
    if (isRecord(item) && typeof item.id === 'string' && item.id.length > 0) out.add(item.id)
  }
  return out
}

/**
 * 레이어의 프리셋 소유권 기록.
 *
 * 아무것도 소유하지 않는 기록은 통째로 지운다. 빈 기록이 저장 파일에 남으면
 * 왕복 JSON 이 달라진다 (applyPresetTracks 는 빈 기록을 만들지 않는다).
 * 목록의 잘못된 항목만 걸러 내고 모르는 하위 필드는 스프레드로 살려 둔다.
 */
function normalizePresetOwnership(raw: unknown): PresetOwnershipRecord | undefined {
  if (!isRecord(raw)) return undefined
  const rec = { ...raw } as PresetOwnershipRecord & RawRecord

  if (Array.isArray(raw.props)) {
    const props = raw.props.filter(
      (p): p is TrackProp => typeof p === 'string' && (TRACK_PROPS as string[]).includes(p),
    )
    if (props.length > 0) rec.props = props
    else delete rec.props
  } else {
    delete rec.props
  }

  if (Array.isArray(raw.effectIds)) {
    const ids = raw.effectIds.filter((e): e is string => typeof e === 'string' && e.length > 0)
    if (ids.length > 0) rec.effectIds = ids
    else delete rec.effectIds
  } else {
    delete rec.effectIds
  }

  for (const key of ['ownsReveal', 'ownsPerspective', 'ownsCharAnim', 'ownsAnchor'] as const) {
    if (raw[key] === true) rec[key] = true
    else delete rec[key]
  }

  return Object.keys(rec).length > 0 ? rec : undefined
}

/**
 * 색 덧씌우기 검증. 색은 #rrggbb 꼴이어야 하고 양은 0 초과여야 한다.
 * 양이 0 이면 없는 것과 같은 그림이므로 유효하지 않은 것으로 본다 (키 삭제).
 * 1 을 넘는 양은 여기서 거르지 않고 normalizeTint 가 1 로 조인다.
 */
function isValidTint(v: unknown): v is { color: string; amount: number } {
  if (!isRecord(v)) return false
  const color = v.color
  const amount = v.amount
  return (
    typeof color === 'string' &&
    /^#[0-9a-fA-F]{6}$/.test(color) &&
    typeof amount === 'number' &&
    Number.isFinite(amount) &&
    amount > 0
  )
}

function normalizeTint(v: { color: string; amount: number }): { color: string; amount: number } {
  return { color: v.color, amount: Math.min(1, v.amount) }
}

function normalizeLayer(
  raw: unknown,
  index: number,
  known: ReadonlySet<string>,
  takenLayerIds: Set<string>,
  reservedLayerIds: ReadonlySet<string>,
  bag: WarningBag,
): Layer | null {
  if (!isRecord(raw)) {
    bag.add('레이어 하나를 읽을 수 없어 건너뛰었습니다.')
    return null
  }

  const wantedId = str(raw.id, '')
  const id = claimId('l', wantedId, takenLayerIds, reservedLayerIds)
  if (id !== wantedId) bag.add('레이어 식별자가 없거나 겹쳐서 새로 매겼습니다.')

  const tracks: Track[] = []
  const seenProps = new Set<TrackProp>()
  for (const item of asArray(raw.tracks)) {
    if (!isRecord(item)) continue
    const track = normalizeTrack(item, bag)
    if (!track) continue
    if (seenProps.has(track.prop)) {
      // 같은 속성의 트랙이 둘이면 평가기가 둘 다 합성해 값이 두 배로 튄다.
      bag.add('같은 속성이 두 번 들어 있어 뒤쪽을 버렸습니다.')
      continue
    }
    seenProps.add(track.prop)
    tracks.push(track)
  }

  const modifiers: Modifier[] = []
  for (const item of asArray(raw.modifiers)) {
    const mod = normalizeModifier(item, bag)
    if (mod) modifiers.push(mod)
  }

  const rawEffects = asArray(raw.effects)
  const reservedEffectIds = collectIds(rawEffects)
  const takenEffectIds = new Set<string>()
  const effects: EffectInstance[] = []
  for (const item of rawEffects) {
    const fx = normalizeEffect(item, known, takenEffectIds, reservedEffectIds, bag)
    if (fx) effects.push(fx)
  }

  const anchor = asArray(raw.anchor)

  const layer: Layer = {
    ...raw,
    id,
    name: str(raw.name, `레이어 ${index + 1}`),
    type: pick(raw.type, LAYER_TYPES, 'image'),
    assetId: typeof raw.assetId === 'string' ? raw.assetId : null,
    parentId: typeof raw.parentId === 'string' ? raw.parentId : null,
    z: int(raw.z, index, 0, 100000),
    visible: bool(raw.visible, true),
    locked: bool(raw.locked, false),
    fit: pick(raw.fit, FIT_MODES, 'cover'),
    anchor: [num(anchor[0], 0.5, 0, 1), num(anchor[1], 0.5, 0, 1)],
    keepPlaceOnAnchorChange: bool(raw.keepPlaceOnAnchorChange, true),
    /*
     * 캔버스 해상도를 바꾼 만큼의 고정 배율. 이 필드가 없는 파일은 그 기능이
     * 생기기 전에 저장된 것이므로 1 이 맞다. 0 이나 음수는 그림을 없애 버린다.
     */
    baseScale: num(raw.baseScale, 1, 0.001, 1000),
    blend: pick(raw.blend, BLEND_MODES, 'normal'),
    parallaxFactor: num(raw.parallaxFactor, 1, 0, 3),
    fillsCanvas: bool(raw.fillsCanvas, index === 0),
    /*
     * keepInside 가 없는 파일은 담기 솔버가 생기기 전에 저장된 것이다. 그때의 그림을
     * 그대로 재현해야 하므로 끈 상태로 읽는다. 기본값 true 를 주면 열자마자 배율이
     * 달라져서 "저장할 때와 다른 결과물" 이 된다.
     */
    keepInside: bool(raw.keepInside, false),
    motionExitsFrame: bool(raw.motionExitsFrame, false),
    /*
     * 도형은 있을 때만 넣는다.
     *
     * 이미지 레이어에 빈 shape 키가 붙으면 저장 -> 열기 왕복에서 JSON 이 달라져
     * "문서를 한 글자도 바꾸지 않는다" 는 계약이 깨진다. 값 정규화는 core/shape.ts
     * 한 곳에만 있고, 모르는 하위 필드는 스프레드로 살려 둔다.
     */
    ...(isRecord(raw.shape)
      ? { shape: { ...raw.shape, ...normalizeShapeSpec(raw.shape as Partial<ShapeSpec>) } }
      : {}),
    /*
     * 레이어 구간(컷). 있을 때만 넣는다.
     *
     * 구간이 없는 레이어는 처음부터 끝까지 보인다. 0 이나 undefined 를 넣어 두면
     * 구간이 있는 것처럼 보여 페이드 계산이 도는데, 그건 옛 문서의 그림을 바꾼다.
     */
    ...(typeof raw.inFrame === 'number' && Number.isFinite(raw.inFrame)
      ? { inFrame: Math.max(0, Math.round(raw.inFrame)) }
      : {}),
    ...(typeof raw.outFrame === 'number' && Number.isFinite(raw.outFrame)
      ? { outFrame: Math.max(0, Math.round(raw.outFrame)) }
      : {}),
    ...(typeof raw.inFade === 'number' && raw.inFade > 0
      ? { inFade: Math.round(raw.inFade) }
      : {}),
    ...(typeof raw.outFade === 'number' && raw.outFade > 0
      ? { outFade: Math.round(raw.outFade) }
      : {}),
    /*
     * 레이어 시계 (core/clock.ts). 있을 때만 넣는다.
     *
     * 0 과 "없음" 은 같은 뜻이라 0 은 남기지 않는다. 남기면 시계를 한 번도 손대지
     * 않은 옛 파일과 왕복 JSON 이 달라진다. 음수는 허용한다. 소스의 앞부분을 문서
     * 시작 전으로 밀어 둔 영상(앞을 잘라 낸 클립)이 그 값을 갖는다.
     */
    ...(typeof raw.timeOffset === 'number' &&
    Number.isFinite(raw.timeOffset) &&
    Math.round(raw.timeOffset) !== 0
      ? { timeOffset: clamp(Math.round(raw.timeOffset), -FRAMES_MAX * 8, FRAMES_MAX * 8) }
      : {}),
    ...(typeof raw.timeSpan === 'number' && Number.isFinite(raw.timeSpan) && raw.timeSpan >= 1
      ? { timeSpan: Math.min(FRAMES_MAX * 8, Math.round(raw.timeSpan)) }
      : {}),
    // 영상 / 소리의 재생 설정. 그 종류의 레이어에만 있고, 값 규칙은 core/media.ts 다.
    ...(raw.type === 'video' || raw.type === 'audio'
      ? { media: normalizeMediaSpec(isRecord(raw.media) ? (raw.media as Partial<MediaSpec>) : null) }
      : {}),
    // 글자도 도형과 같은 규칙이다. 값 규칙은 core/text.ts 한 곳에만 있다.
    ...(isRecord(raw.text)
      ? { text: { ...raw.text, ...normalizeTextSpec(raw.text as Partial<TextSpec>) } }
      : {}),
    /*
     * 파티클도 같다. 값 규칙은 particles/config.ts 한 곳에만 있다.
     * spec 이 아예 깨졌어도 기본값으로 되살린다. 파티클 레이어는 spec 이 없으면
     * 그리지도 못하고 고칠 UI 도 없는 죽은 줄이 되기 때문이다.
     */
    ...(raw.type === 'particle' ? { particle: normalizeParticleSpec(raw.particle) } : {}),
    // 글자 등장도 같다. 'none' 이면 아무 일도 하지 않으므로 키를 남기지 않는다.
    ...(isRecord(raw.charAnim) &&
    normalizeCharAnimSpec(raw.charAnim as Partial<CharAnimSpec>).mode !== 'none'
      ? {
          charAnim: {
            ...raw.charAnim,
            ...normalizeCharAnimSpec(raw.charAnim as Partial<CharAnimSpec>),
          },
        }
      : {}),
    // 가리기도 도형과 같은 규칙이다. 있을 때만 넣고 값 규칙은 core/reveal.ts 한 곳에만 있다.
    ...(isRecord(raw.reveal)
      ? { reveal: { ...raw.reveal, ...normalizeRevealSpec(raw.reveal as Partial<RevealSpec>) } }
      : {}),
    // 원근 거리. 0 은 "원근 없음" 이라는 뜻이 있으므로 살려 둔다.
    ...(typeof raw.perspective === 'number' &&
    Number.isFinite(raw.perspective) &&
    raw.perspective >= 0
      ? { perspective: Math.min(raw.perspective, PERSPECTIVE_MAX) }
      : {}),
    // 0 이나 음수는 그림을 없애 버린다. 범위 밖이면 없는 것으로 보고 문서에서 다시 푼다.
    ...(typeof raw.containScale === 'number' && raw.containScale > 0 && raw.containScale <= 1
      ? { containScale: raw.containScale }
      : {}),
    /*
     * 레이어 모션 배수. 1 은 "문서와 같은 속도" 라 아무 일도 하지 않으므로 키를 남기지
     * 않는다. 남기면 이 기능이 생기기 전에 저장한 파일과 왕복 JSON 이 달라진다.
     * 정수가 아니면 반복 이음새가 깨지므로 내림한다 (core/types.ts Layer.motionRepeat).
     */
    ...(typeof raw.motionRepeat === 'number' &&
    Number.isFinite(raw.motionRepeat) &&
    Math.floor(raw.motionRepeat) > MOTION_REPEAT_MIN
      ? { motionRepeat: Math.min(MOTION_REPEAT_MAX, Math.floor(raw.motionRepeat)) }
      : {}),
    // 반복 방식. 기본값 'repeat' 는 키를 남기지 않는다 (motionRepeat 와 같은 이유).
    ...(raw.motionLoop === 'pingPong' || raw.motionLoop === 'once'
      ? { motionLoop: raw.motionLoop }
      : {}),
    // 색 덧씌우기. 양이 0 이면 없는 것과 같은 그림이라 키를 남기지 않는다.
    ...(isValidTint(raw.tint) ? { tint: normalizeTint(raw.tint) } : {}),
    tracks,
    modifiers,
    effects,
  } as Layer

  /*
   * 범위 밖 선택 필드는 **지운다.**
   *
   * 위의 조건부 스프레드만으로는 부족하다. 객체가 `...raw` 로 시작하므로 조건이
   * 거짓이면 원본의 잘못된 값이 그대로 살아남는다. "모르는 필드는 버리지 않는다" 는
   * 원칙은 **모르는** 필드에 대한 것이고, 아는 필드의 잘못된 값은 없는 것으로
   * 돌려야 한다. 없으면 기본값을 쓰는 필드라 그것이 가장 조용한 복구다.
   */
  if (
    'perspective' in layer &&
    !(typeof layer.perspective === 'number' && Number.isFinite(layer.perspective) && layer.perspective >= 0)
  ) {
    delete layer.perspective
    bag.add('원근 거리 값이 범위를 벗어나 기본값으로 되돌렸습니다.')
  }
  if (
    'containScale' in layer &&
    !(typeof layer.containScale === 'number' && layer.containScale > 0 && layer.containScale <= 1)
  ) {
    delete layer.containScale
    bag.add('담기 배율 값이 범위를 벗어나 문서에서 다시 계산합니다.')
  }
  /*
   * 배수도 같은 이유로 지운다. 객체가 ...raw 로 시작하므로 위의 조건부 스프레드만으로는
   * 원본의 1 이나 소수가 그대로 살아남아 왕복 JSON 이 달라진다.
   */
  if (
    'motionRepeat' in layer &&
    !(
      typeof layer.motionRepeat === 'number' &&
      Number.isInteger(layer.motionRepeat) &&
      layer.motionRepeat > MOTION_REPEAT_MIN &&
      layer.motionRepeat <= MOTION_REPEAT_MAX
    )
  ) {
    delete layer.motionRepeat
  }
  for (const key of ['inFrame', 'outFrame', 'inFade', 'outFade'] as const) {
    const v = layer[key]
    if (key in layer && !(typeof v === 'number' && Number.isFinite(v))) delete layer[key]
  }
  // 시계도 같다. ...raw 가 살려 둔 0 이나 NaN 을 지운다.
  if (
    'timeOffset' in layer &&
    !(typeof layer.timeOffset === 'number' && Number.isFinite(layer.timeOffset) && layer.timeOffset !== 0)
  ) {
    delete layer.timeOffset
  }
  if (
    'timeSpan' in layer &&
    !(typeof layer.timeSpan === 'number' && Number.isFinite(layer.timeSpan) && layer.timeSpan >= 1)
  ) {
    delete layer.timeSpan
  }
  // 영상 / 소리가 아닌 레이어에 붙은 재생 설정은 뜻이 없다.
  if ('media' in layer && layer.type !== 'video' && layer.type !== 'audio') delete layer.media
  // 반복 방식과 색 덧씌우기도 같은 규칙이다. ...raw 가 살려 둔 잘못된 값을 지운다.
  if ('motionLoop' in layer && layer.motionLoop !== 'pingPong' && layer.motionLoop !== 'once') {
    delete layer.motionLoop
  }
  if ('tint' in layer) {
    if (isValidTint(layer.tint)) layer.tint = normalizeTint(layer.tint)
    else delete layer.tint
  }
  if ('text' in layer && !isRecord(layer.text)) {
    delete layer.text
  }
  /*
   * 도형도 글자와 같은 규칙이다. `...raw` 가 살려 둔 문자열/불린 shape 가 남으면
   * layerIntrinsicSize 가 undefined 크기를 돌려줘 담기 솔버와 변환 계산이 NaN 이
   * 되고, 인스펙터와 렌더러가 그 레이어를 도형으로 취급한다.
   */
  if ('shape' in layer && !isRecord(layer.shape)) {
    delete layer.shape
  }
  // 파티클이 아닌 레이어에 붙은 particle 키는 지운다.
  if ('particle' in layer && layer.type !== 'particle') {
    delete layer.particle
  }
  if (layer.type === 'particle' && !isRecord(raw.particle)) {
    bag.add('파티클 설정을 읽을 수 없어 기본값으로 되돌렸습니다.')
  }
  /*
   * 자르기는 참일 때만 남긴다.
   *
   * 객체가 ...raw 로 시작하므로 false 나 문자열이 그대로 살아남는다. 아무 일도 하지
   * 않는 값이 저장 파일에 남으면 왕복 JSON 이 달라진다.
   */
  if ('clipToBelow' in layer && layer.clipToBelow !== true) {
    delete layer.clipToBelow
  }
  // 뒤집기는 자르기가 켜져 있을 때만 뜻이 있다. 틀 전용도 참일 때만 남긴다.
  if ('clipInvert' in layer && !(layer.clipInvert === true && layer.clipToBelow === true)) {
    delete layer.clipInvert
  }
  if ('matteOnly' in layer && layer.matteOnly !== true) {
    delete layer.matteOnly
  }
  // 반복 배치. 한 장짜리이거나 걸 수 없는 레이어면 키를 지운다.
  if ('repeat' in layer) {
    const repeat = canRepeat(layer) ? normalizeRepeatSpec(layer.repeat) : null
    if (repeat) layer.repeat = repeat
    else delete layer.repeat
  }
  /*
   * 글자 등장은 'none' 도 지운다.
   *
   * 객체가 ...raw 로 시작하므로 위의 조건부 스프레드만으로는 원본의 'none' 이
   * 그대로 살아남는다. 아무 일도 하지 않는 객체가 저장 파일에 남으면 왕복 JSON 이
   * 달라져 "한 글자도 바꾸지 않는다" 는 계약이 깨진다.
   */
  if (
    'charAnim' in layer &&
    (!isRecord(layer.charAnim) ||
      normalizeCharAnimSpec(layer.charAnim as Partial<CharAnimSpec>).mode === 'none')
  ) {
    delete layer.charAnim
  }
  if ('reveal' in layer && !isRecord(layer.reveal)) {
    delete layer.reveal
  }
  /*
   * 프리셋 소유권 기록도 같은 규칙이다. `...raw` 가 살려 둔 값을 검증해서,
   * 빈 기록이나 형식이 깨진 기록은 없는 것으로 돌린다.
   */
  if ('presetOwnership' in layer) {
    const rec = normalizePresetOwnership(layer.presetOwnership)
    if (rec) layer.presetOwnership = rec
    else delete layer.presetOwnership
  }

  return layer
}

/**
 * 폴더 사슬을 검사한다.
 *
 * folderId 는 **'group' 타입 레이어**만 가리킬 수 있다. 이미지 레이어를 가리키고
 * 있으면 그 레이어의 변환이 통째로 얹혀 그림이 엉뚱한 자리로 간다. 순환은 부모
 * 사슬과 같은 이유로 끊는다.
 *
 * 순서는 여기서 손대지 않는다. 폴더 식구를 붙여 두는 것은 스토어의 일이고
 * (state/document.ts normalizeFolderOrder), 저장된 문서는 이미 그 순서다.
 * 여기서 z 를 다시 매기면 옛 문서의 그리는 순서가 조용히 달라진다.
 */
function fixFolders(layers: Layer[], bag: WarningBag): void {
  const byId = new Map(layers.map((l) => [l.id, l]))

  for (const layer of layers) {
    if (layer.folderId === undefined) continue

    if (typeof layer.folderId !== 'string' || !byId.has(layer.folderId)) {
      bag.add('없는 폴더를 가리켜 폴더에서 꺼냈습니다.')
      delete layer.folderId
      continue
    }
    if (byId.get(layer.folderId)!.type !== 'group') {
      bag.add('폴더가 아닌 레이어를 폴더로 가리켜 꺼냈습니다.')
      delete layer.folderId
      continue
    }

    const seen = new Set<string>([layer.id])
    let cursor: string | undefined = layer.folderId
    while (cursor) {
      if (seen.has(cursor)) {
        bag.add('폴더 관계가 순환이라 폴더에서 꺼냈습니다.')
        delete layer.folderId
        break
      }
      seen.add(cursor)
      cursor = byId.get(cursor)?.folderId
    }
  }
}

/**
 * 부모 사슬을 검사한다.
 * 순환이 있으면 평가기가 부모를 따라 돌다 자기 자신으로 돌아온다.
 * 평가기에도 방어가 있지만 문서에 애초에 남기지 않는 편이 낫다.
 */
function fixParents(layers: Layer[], bag: WarningBag): void {
  const ids = new Set(layers.map((l) => l.id))
  for (const layer of layers) {
    if (layer.parentId === null) continue
    if (!ids.has(layer.parentId)) {
      bag.add('없는 레이어를 부모로 가리켜 연결을 끊었습니다.')
      layer.parentId = null
      continue
    }
    const seen = new Set<string>([layer.id])
    let cursor: string | null = layer.parentId
    while (cursor) {
      if (seen.has(cursor)) {
        bag.add('레이어 부모 관계가 순환이라 연결을 끊었습니다.')
        layer.parentId = null
        break
      }
      seen.add(cursor)
      cursor = layers.find((l) => l.id === cursor)?.parentId ?? null
    }
  }
}

function normalizeAssets(raw: unknown, bag: WarningBag): MotionProject['assets'] {
  const out: MotionProject['assets'] = []
  const used = new Set<string>()

  for (const item of asArray(raw)) {
    if (!isRecord(item)) {
      bag.add('이미지 정보 하나를 읽을 수 없어 건너뛰었습니다.')
      continue
    }
    const id = str(item.id, '')
    if (id.length === 0) {
      // id 가 없으면 픽셀과 이어 붙일 방법이 없다. 새로 매겨도 의미가 없다.
      bag.add('식별자가 없는 이미지를 버렸습니다.')
      continue
    }
    if (used.has(id)) {
      bag.add('같은 이미지가 두 번 들어 있어 하나만 남겼습니다.')
      continue
    }
    used.add(id)

    const asset = {
      ...item,
      id,
      name: str(item.name, '이미지'),
      storeKey: str(item.storeKey, `idb:asset:${id}`),
      naturalW: int(item.naturalW, 1, 1, 1 << 16),
      naturalH: int(item.naturalH, 1, 1, 1 << 16),
      hasAlpha: bool(item.hasAlpha, true),
    } as MotionProject['assets'][number]

    /*
     * 영상 / 소리 에셋. 종류를 모르면 그림으로 읽는다(키를 지운다).
     * 길이가 없거나 틀린 에셋도 버리지 않는다. 가져올 때 다시 재면 된다.
     */
    if (item.kind === 'video' || item.kind === 'audio') {
      asset.kind = item.kind
      asset.mime = str(item.mime, item.kind === 'video' ? 'video/mp4' : 'audio/mpeg')
      asset.durationSec = num(item.durationSec, 0, 0, 24 * 60 * 60)
      if (item.hasAudio === true) asset.hasAudio = true
      else delete asset.hasAudio
      if (typeof item.sourceFps === 'number' && item.sourceFps > 0 && item.sourceFps <= 1000) {
        asset.sourceFps = item.sourceFps
      } else {
        delete asset.sourceFps
      }
    } else {
      delete asset.kind
      delete asset.mime
      delete asset.durationSec
      delete asset.hasAudio
      delete asset.sourceFps
    }

    const rawPrep = item.prep
    if (!isRecord(rawPrep)) {
      delete asset.prep
    } else {
      const prep = { ...rawPrep } as NonNullable<MotionProject['assets'][number]['prep']>
      const crop = asArray(rawPrep.crop)
      if (crop.length === 4) {
        prep.crop = [
          num(crop[0], 0, 0, 1 << 16),
          num(crop[1], 0, 0, 1 << 16),
          num(crop[2], asset.naturalW, 0, 1 << 16),
          num(crop[3], asset.naturalH, 0, 1 << 16),
        ]
      } else {
        delete prep.crop
      }
      const rawBgRemove = rawPrep.bgRemove
      if (isRecord(rawBgRemove)) {
        prep.bgRemove = {
          ...rawBgRemove,
          enabled: bool(rawBgRemove.enabled, false),
          keyColor: str(rawBgRemove.keyColor, '#ffffff'),
          tolerance: num(rawBgRemove.tolerance, 0.12, 0, 1),
          featherPx: num(rawBgRemove.featherPx, 1, 0, 64),
          // 기본 true 는 PrepPanel 초기값과 같다. 없던 시절 기록도 그 값으로 만들었다.
          contiguous: bool(rawBgRemove.contiguous, true),
        } as NonNullable<NonNullable<MotionProject['assets'][number]['prep']>['bgRemove']>
      } else {
        delete prep.bgRemove
      }
      asset.prep = prep
    }

    out.push(asset)
  }
  return out
}

function normalizePresetRef(raw: unknown): MotionProject['presetRef'] | undefined {
  if (!isRecord(raw)) return undefined
  const id = str(raw.id, '')
  if (id.length === 0) return undefined
  const macro: RawRecord = isRecord(raw.macro) ? raw.macro : {}

  const ref = {
    ...raw,
    id,
    macro: {
      speed: num(macro.speed, SPEED_DEFAULT, SPEED_MIN, SPEED_MAX),
      strength: num(macro.strength, 0.5, 0, 1),
    },
    dirty: bool(raw.dirty, false),
  } as NonNullable<MotionProject['presetRef']>

  // 재적용 대상 레이어. 문자열이 아니면 없는 것으로 본다(재적용이 막힐 뿐 안전하다).
  if (typeof raw.layerId === 'string' && raw.layerId.length > 0) ref.layerId = raw.layerId
  else delete ref.layerId

  /*
   * 속도 기준선. 없으면 옛 프로젝트이므로 넣지 않는다. 그러면 apply 쪽이 지금
   * 타임라인에서 초로 읽어 그 순간의 길이를 기준선으로 삼는다. 0 이나 음수를 그대로
   * 두면 나눗셈이 폭발하므로 범위 밖은 없는 것으로 본다.
   */
  if (typeof raw.baseSec === 'number' && Number.isFinite(raw.baseSec) && raw.baseSec > 0) {
    ref.baseSec = clamp(raw.baseSec, 0.04, MOTION_FRAMES_MAX / 10)
  }
  if (typeof raw.baseFps === 'number' && Number.isFinite(raw.baseFps) && raw.baseFps > 0) {
    ref.baseFps = pickFps(raw.baseFps)
  }
  // 없으면 머무는 시간이 생기기 전의 문서다. 그 사실을 지우지 않고 그대로 둔다.
  if (raw.restBase === true) ref.restBase = true
  else delete ref.restBase
  // 머무는 시간 노브. 범위 밖이나 숫자가 아닌 것은 기본값으로 본다.
  if (typeof raw.rest === 'number' && Number.isFinite(raw.rest)) ref.rest = clamp(Math.round(raw.rest), 0, 80)
  else delete ref.rest

  /*
   * 가리기 / 원근의 소유권. 없으면 "이 프리셋이 심지 않았다" 는 뜻이고, 그것이
   * 옛 프로젝트를 그대로 재현하는 값이다. 사용자가 손으로 만든 것을 다음 프리셋이
   * 지우지 않는다는 쪽으로 기울어야 안전하다 (motions/merge.ts).
   */
  if (raw.ownsReveal === true) ref.ownsReveal = true
  else delete ref.ownsReveal
  if (raw.ownsPerspective === true) ref.ownsPerspective = true
  else delete ref.ownsPerspective
  if (raw.ownsCharAnim === true) ref.ownsCharAnim = true
  else delete ref.ownsCharAnim
  if (raw.ownsAnchor === true) ref.ownsAnchor = true
  else delete ref.ownsAnchor

  if (Array.isArray(raw.props)) {
    ref.props = raw.props.filter(
      (p): p is TrackProp => typeof p === 'string' && (TRACK_PROPS as string[]).includes(p),
    )
  } else {
    delete ref.props
  }

  if (Array.isArray(raw.effectIds)) {
    ref.effectIds = raw.effectIds.filter((e): e is string => typeof e === 'string')
  } else {
    delete ref.effectIds
  }

  return ref
}

/**
 * presetRef 에 실려 온 소유권 필드(props / effectIds / owns*)를 레이어로 옮긴다.
 *
 * 소유권의 정본은 레이어의 presetOwnership 이다 (core/types.ts). 옛 저장 파일은
 * presetRef 가 들고 있으므로, 어느 레이어의 것인지 아는 경우(layerId)에는 여기서
 * 옮겨 새 형태로 맞춘다. 옮긴 뒤 presetRef 쪽을 지우지 않으면 같은 정보가 두 벌이
 * 되어 다음 저장에도 옛 필드가 계속 남는다.
 *
 * layerId 를 모르는 아주 옛 문서는 옮길 곳이 없으므로 그대로 둔다. 지어내서
 * 아무 레이어에 붙이면 그 레이어의 수동 편집이 다음 프리셋에 지워질 수 있다.
 * 그쪽은 ownershipFor 의 폴백이 지금까지처럼 읽는다 (motions/merge.ts).
 */
function adoptLegacyOwnership(
  ref: NonNullable<MotionProject['presetRef']>,
  layers: Layer[],
): void {
  if (typeof ref.layerId !== 'string') return
  const target = layers.find((l) => l.id === ref.layerId)
  if (!target) return

  // 새 형태의 저장본이 레이어 기록을 이미 들고 있으면 그쪽이 정본이다.
  if (!target.presetOwnership) {
    const record = normalizePresetOwnership({
      props: ref.props,
      effectIds: ref.effectIds,
      ownsReveal: ref.ownsReveal,
      ownsPerspective: ref.ownsPerspective,
      ownsCharAnim: ref.ownsCharAnim,
      ownsAnchor: ref.ownsAnchor,
    })
    if (record) target.presetOwnership = record
  }

  delete ref.props
  delete ref.effectIds
  delete ref.ownsReveal
  delete ref.ownsPerspective
  delete ref.ownsCharAnim
  delete ref.ownsAnchor
}

function normalizeProject(raw: RawRecord, known: ReadonlySet<string>, bag: WarningBag): MotionProject {
  const base = createEmptyProject()

  const rawCanvas: RawRecord = isRecord(raw.canvas) ? raw.canvas : {}
  const rawBg: RawRecord = isRecord(rawCanvas.background) ? rawCanvas.background : {}
  if (isBadEnum(rawBg.type, BACKGROUND_TYPES)) bag.add('알 수 없는 배경 종류를 투명으로 되돌렸습니다.')

  const canvas: MotionProject['canvas'] = {
    ...rawCanvas,
    w: int(rawCanvas.w, base.canvas.w, CANVAS_MIN, CANVAS_MAX),
    h: int(rawCanvas.h, base.canvas.h, CANVAS_MIN, CANVAS_MAX),
    background: {
      ...rawBg,
      type: pick(rawBg.type, BACKGROUND_TYPES, base.canvas.background.type),
      color: str(rawBg.color, base.canvas.background.color),
      matteColor: str(rawBg.matteColor, base.canvas.background.matteColor),
    },
  } as MotionProject['canvas']

  const rawTimeline: RawRecord = isRecord(raw.timeline) ? raw.timeline : {}
  const rawLoop: RawRecord = isRecord(rawTimeline.loop) ? rawTimeline.loop : {}
  if (isBadEnum(rawLoop.mode, LOOP_MODES)) bag.add('알 수 없는 반복 방식을 기본값으로 바꿨습니다.')

  const timeline: MotionProject['timeline'] = {
    ...rawTimeline,
    fps: num(rawTimeline.fps, base.timeline.fps, 1, FPS_MAX),
    durationFrames: int(rawTimeline.durationFrames, base.timeline.durationFrames, 2, FRAMES_MAX),
    loop: {
      ...rawLoop,
      mode: pick(rawLoop.mode, LOOP_MODES, base.timeline.loop.mode),
      count: int(rawLoop.count, 0, 0, 100000),
      holdMs: num(rawLoop.holdMs, 0, 0, 600000),
      dedupeBoundaryFrame: bool(rawLoop.dedupeBoundaryFrame, true),
    },
  } as MotionProject['timeline']
  // 길이 못박기는 정확히 true 일 때만 키를 남긴다. 다른 값이 남으면 왕복 JSON 이 달라진다.
  if (rawTimeline.durationPinned === true) timeline.durationPinned = true
  else delete timeline.durationPinned

  const rawSafe: RawRecord = isRecord(raw.safeZone) ? raw.safeZone : {}
  const safeZone: MotionProject['safeZone'] = {
    ...rawSafe,
    policy: pick(rawSafe.policy, SAFE_POLICIES, base.safeZone.policy),
    marginRatio: num(rawSafe.marginRatio, base.safeZone.marginRatio, 0, 0.5),
    sampleCount: int(rawSafe.sampleCount, base.safeZone.sampleCount, 2, 4096),
    edgeBleedPx: int(rawSafe.edgeBleedPx, base.safeZone.edgeBleedPx, 0, 64),
  } as MotionProject['safeZone']

  const assets = normalizeAssets(raw.assets, bag)

  // id 를 먼저 전부 걷어야 새로 매긴 id 가 뒤쪽 레이어와 겹치지 않는다.
  const rawLayers = asArray(raw.layers)
  const reservedLayerIds = collectIds(rawLayers)
  const takenLayerIds = new Set<string>()
  const layers: Layer[] = []
  rawLayers.forEach((item, index) => {
    const layer = normalizeLayer(item, index, known, takenLayerIds, reservedLayerIds, bag)
    if (layer) layers.push(layer)
  })
  fixParents(layers, bag)
  fixFolders(layers, bag)

  const assetIds = new Set(assets.map((a) => a.id))
  const dangling = layers.filter((l) => l.assetId !== null && !assetIds.has(l.assetId))
  if (dangling.length > 0) {
    // 참조를 지우지는 않는다. 이미지가 없을 뿐이고, 지우면 되돌릴 수 없다.
    bag.add(`레이어 ${dangling.length}장이 없는 이미지를 가리킵니다.`)
  }

  const revision = num(raw.renderRevision, RENDER_REVISION, -1e9, 1e9)
  if (revision < RENDER_REVISION) {
    bag.add('이 파일은 예전 버전에서 만들어져 움직임이 조금 다를 수 있습니다.')
  } else if (revision > RENDER_REVISION) {
    bag.add('이 파일은 더 새로운 버전에서 만들어졌습니다. 일부 움직임이 다르게 보일 수 있습니다.')
  }

  // 모르는 필드를 살리려고 raw 를 먼저 펼친다. 아래 키들이 그 위를 덮는다.
  const out: RawRecord = {
    ...raw,
    schema: SCHEMA_ID,
    appVersion: str(raw.appVersion, base.appVersion),
    // 지금 렌더러로 그리므로 이 문서의 렌더 리비전은 현재 값이다.
    // 옛 값을 남기면 열 때마다 같은 경고가 반복된다.
    renderRevision: RENDER_REVISION,
    canvas,
    timeline,
    safeZone,
    assets,
    layers,
  }

  /*
   * 컷 목록. 한 개 이하면 키를 남기지 않는다.
   *
   * 컷 하나짜리 문서는 컷이 없는 문서와 완전히 같다. 빈 배열이나 한 칸짜리
   * 배열이 저장 파일에 남으면 왕복 JSON 이 달라진다.
   */
  const rawCuts = asArray(raw.cuts).filter(isRecord)
  if (rawCuts.length > 1) {
    const cuts = rawCuts.map((c, i) => normalizeCut(c as Partial<CutSpec>, i))

    /*
     * id 중복을 가른다. 레이어/이펙트/에셋과 같은 규칙이다.
     *
     * normalizeCut 은 id 가 없으면 `cut${index+1}` 을 발급하므로, 파일에 이미
     * 'cut2' 가 있고 두 번째 컷에 id 가 없으면 마이그레이션이 스스로 중복을 만든다.
     * 중복 id 는 setCutFrames 가 두 컷을 함께 바꾸고 removeCut 이 두 컷을 한꺼번에
     * 지우게 한다.
     */
    const reserved = new Set(cuts.map((c) => c.id))
    const used = new Set<string>()
    for (const cut of cuts) {
      if (!used.has(cut.id)) {
        used.add(cut.id)
        continue
      }
      let n = cuts.length + 1
      while (reserved.has(`cut${n}`) || used.has(`cut${n}`)) n += 1
      bag.add('컷 이름표가 겹쳐 새로 매겼습니다.')
      cut.id = `cut${n}`
      used.add(cut.id)
    }

    /*
     * 합계가 FRAMES_MAX 를 넘으면 끝 컷부터 줄인다 (state/cutActions.ts 의
     * fitToBudget 과 같은 불변식). duration 은 아래에서 FRAMES_MAX 로 잘리는데
     * 컷 구간이 그대로 남으면 뒤 컷이 재생도 내보내기도 도달하지 않는 유령
     * 구간이 되고, 거기 배정된 레이어는 영영 안 보인다.
     */
    let trimmed = false
    for (let guard = cuts.length; guard >= 0; guard -= 1) {
      const ranges = cutRanges(cuts)
      const last = ranges[ranges.length - 1]
      const overflow = (last ? last.end + 1 : 0) - FRAMES_MAX
      if (overflow <= 0) break
      let idx = -1
      for (let i = cuts.length - 1; i >= 0; i -= 1) {
        if (cuts[i]!.frames > CUT_FRAMES_MIN) {
          idx = i
          break
        }
      }
      if (idx < 0) break
      const c = cuts[idx]!
      c.frames = Math.max(CUT_FRAMES_MIN, c.frames - overflow)
      c.crossFrames = Math.min(c.crossFrames, c.frames - 1)
      trimmed = true
    }
    if (trimmed) bag.add('컷 길이 합계가 상한을 넘어 뒤쪽 컷을 줄였습니다.')

    out.cuts = cuts
    // 컷이 있는 문서의 duration 은 컷 합계가 정본이다. 어긋난 채 남으면
    // 컷 패널의 길이 표시와 실제 재생 길이가 갈린다.
    //
    // 영상이나 소리가 든 문서만 예외다. 거기서는 클립을 넣거나 끝 너머로 끌면 문서가
    // 길어지는데 컷은 그대로다. 컷 합계로 되돌리면 다시 열 때마다 영상이 잘린다.
    const cutsTotal = cutsTotalFrames(cuts)
    timeline.durationFrames = layers.some((l) => isMediaLayer(l))
      ? Math.max(cutsTotal, timeline.durationFrames)
      : cutsTotal
  } else {
    delete out.cuts
  }

  const presetRef = normalizePresetRef(raw.presetRef)
  if (presetRef) {
    // 옛 파일의 소유권 필드를 layerId 레이어의 기록으로 이전한다 (함수 주석).
    adoptLegacyOwnership(presetRef, layers)
    out.presetRef = presetRef
  } else {
    delete out.presetRef
  }

  return out as unknown as MotionProject
}

// ---------------------------------------------------------------------------
// 진입점
// ---------------------------------------------------------------------------

/**
 * 어떤 입력이 와도 열 수 있는 문서를 돌려준다. 던지지 않는다.
 * raw 는 파싱된 객체이거나 JSON 문자열이다. 문자열이 깨져 있어도 여기서 처리한다.
 */
export function migrateProject(raw: unknown, options: MigrateOptions = {}): MigrationResult {
  const bag = new WarningBag()
  const known = options.knownEffectTypes ?? DEFAULT_EFFECT_TYPES

  let source: unknown = raw
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source)
    } catch {
      bag.add('프로젝트 정보가 손상되어 읽을 수 없습니다. 빈 문서로 엽니다.')
      source = null
    }
  }

  if (!isRecord(source)) {
    if (source !== null && source !== undefined) {
      bag.add('프로젝트 정보의 형식이 올바르지 않아 빈 문서로 엽니다.')
    }
    return { doc: createEmptyProject(), warnings: bag.toArray() }
  }

  const schema = str(source.schema, '')
  if (schema.length === 0) {
    bag.add('스키마 버전이 없어 현재 버전으로 간주합니다.')
  } else if (!KNOWN_SCHEMAS.has(schema)) {
    bag.add(`알 수 없는 형식(${schema})입니다. 읽을 수 있는 만큼 복구했습니다.`)
  }

  const upgraded = upgradeSchema(source, schema.length > 0 ? schema : SCHEMA_ID, bag)
  const doc = normalizeProject(upgraded, known, bag)
  return { doc, warnings: bag.toArray() }
}

/** 현재 스키마 목록. UI 가 "이 버전까지 열 수 있습니다" 를 보여줄 때 쓴다. */
export function supportedSchemas(): string[] {
  return [...KNOWN_SCHEMAS]
}
