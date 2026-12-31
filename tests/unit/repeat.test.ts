/**
 * 반복 배치 (core/repeat.ts) 와 그 주변: 틀 전용 / 자르기 뒤집기 / 그라디언트 / 새 혼합 모드.
 *
 * 지키는 것.
 *   1. 반복이 없는 문서는 예전과 한 글자도 다르지 않다.
 *   2. 복사본은 원본보다 먼저, 원본은 맨 마지막에 놓인다 (그리는 순서와 자르기 판정).
 *   3. 시간 차이는 반복 문서에서 돌아 잇고, 길이가 고정된 문서에서는 끝에 붙는다.
 *   4. 새 필드가 저장 파일을 왕복한다. 뜻 없는 값은 키째 사라진다.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { charUnitIndexes, normalizeCharAnimSpec } from '@/core/charAnim.ts'
import { clipGroups, subtreeEnds } from '@/core/clip.ts'
import { resolveComposition } from '@/core/evaluate.ts'
import {
  createEmptyProject,
  createFolderLayer,
  createImageLayer,
  resetIdCounter,
} from '@/core/factory.ts'
import { renderStepsForRange } from '@/core/renderer/renderPlan.ts'
import { BLEND_MODE_CODE } from '@/core/renderer/shaders/blend.ts'
import {
  DEFAULT_REPEAT_SPEC,
  applyRepeatOffset,
  canRepeat,
  normalizeRepeatSpec,
  repeatFrame,
} from '@/core/repeat.ts'
import { normalizeShapeGradient, normalizeShapeSpec } from '@/core/shape.ts'
import {
  BLEND_MODE_LIST,
  type AssetRef,
  type Layer,
  type MotionProject,
  type RepeatSpec,
  type ResolvedTransform,
  type Track,
} from '@/core/types.ts'
import { migrateProject } from '@/project/migrate.ts'

const ASSET: AssetRef = {
  id: 'a1',
  name: 'a.png',
  storeKey: 'a1',
  naturalW: 100,
  naturalH: 100,
  hasAlpha: true,
}

const spec = (patch: Partial<RepeatSpec> = {}): RepeatSpec => ({ ...DEFAULT_REPEAT_SPEC, ...patch })

function slide(): Track {
  return {
    id: 't1',
    prop: 'translateX',
    unit: 'px',
    composite: 'add',
    keys: [
      { f: 0, v: 0, interp: 'linear' },
      { f: 10, v: 100, interp: 'linear' },
    ],
  } as Track
}

function build(patch: Partial<Layer> = {}, moving = false): { doc: MotionProject; layer: Layer } {
  const doc = createEmptyProject()
  doc.timeline.durationFrames = 40
  const layer = { ...createImageLayer(ASSET, 0), ...patch }
  if (moving) layer.tracks = [...layer.tracks.filter((t) => t.prop !== 'translateX'), slide()]
  doc.assets = [ASSET]
  doc.layers = [layer]
  return { doc, layer }
}

const blank = (): ResolvedTransform =>
  ({
    baseScale: 1,
    scaleX: 1,
    scaleY: 1,
    rotate: 0,
    translateX: 0,
    translateY: 0,
    opacity: 1,
  }) as ResolvedTransform

beforeEach(() => resetIdCounter())

describe('반복 배치 값 규칙', () => {
  it('한 장짜리는 꺼진 것이다', () => {
    expect(normalizeRepeatSpec({ count: 1 })).toBeNull()
    expect(normalizeRepeatSpec(null)).toBeNull()
    expect(normalizeRepeatSpec('x')).toBeNull()
  })

  it('범위를 벗어난 값과 모르는 모양을 붙든다', () => {
    const got = normalizeRepeatSpec({ count: 9999, mode: 'spiral', scale: 99, fade: -3, stagger: 2.6 })
    expect(got).toMatchObject({ count: 100, mode: 'line', scale: 2, fade: 0, stagger: 3 })
  })

  it('폴더와 파티클과 소리에는 걸 수 없다', () => {
    expect(canRepeat({ type: 'group' })).toBe(false)
    expect(canRepeat({ type: 'particle' })).toBe(false)
    expect(canRepeat({ type: 'audio' })).toBe(false)
    expect(canRepeat({ type: 'image' })).toBe(true)
    expect(canRepeat({ type: 'video' })).toBe(true)
  })
})

describe('복사본의 자리', () => {
  it('한 줄: 한 장마다 간격만큼 간다', () => {
    const t = blank()
    applyRepeatOffset(spec({ dx: 30, dy: -10 }), 3, t)
    expect(t.translateX).toBe(90)
    expect(t.translateY).toBe(-30)
  })

  it('바둑판: 한 줄 장수마다 줄을 바꾼다', () => {
    const t = blank()
    applyRepeatOffset(spec({ mode: 'grid', columns: 4, dx: 10, dy: 20 }), 6, t)
    expect(t.translateX).toBe(20)
    expect(t.translateY).toBe(20)
  })

  it('둥글게: 가운데를 축으로 자리와 방향이 함께 돈다', () => {
    const t = blank()
    t.translateX = 100
    applyRepeatOffset(spec({ mode: 'radial', rotate: 90 }), 1, t)
    expect(t.translateX).toBeCloseTo(0, 6)
    expect(t.translateY).toBeCloseTo(100, 6)
    expect(t.rotate).toBe(90)
  })

  it('크기와 불투명도는 장마다 곱해진다', () => {
    const t = blank()
    applyRepeatOffset(spec({ dx: 0, scale: 0.5, fade: 0.5 }), 2, t)
    expect(t.scaleX).toBe(0.25)
    expect(t.scaleY).toBe(0.25)
    expect(t.opacity).toBe(0.25)
  })

  it('원본(0번)은 건드리지 않는다', () => {
    const t = blank()
    applyRepeatOffset(spec({ dx: 30, rotate: 45, scale: 0.5, fade: 0.5 }), 0, t)
    expect(t).toEqual(blank())
  })
})

describe('복사본의 시간', () => {
  it('시간 차이가 없으면 같은 프레임이다', () => {
    expect(repeatFrame(spec(), 3, 7, 40, true)).toBe(7)
  })

  it('반복 문서에서는 한 바퀴를 돌아 잇는다', () => {
    expect(repeatFrame(spec({ stagger: 3 }), 2, 10, 40, true)).toBe(4)
    expect(repeatFrame(spec({ stagger: 3 }), 2, 2, 40, true)).toBe(36)
    expect(repeatFrame(spec({ stagger: -3 }), 2, 38, 40, true)).toBe(4)
  })

  it('길이가 고정된 문서에서는 처음과 끝에 붙는다', () => {
    expect(repeatFrame(spec({ stagger: 3 }), 2, 2, 40, false)).toBe(0)
    expect(repeatFrame(spec({ stagger: -3 }), 2, 38, 40, false)).toBe(39)
  })
})

describe('합성', () => {
  it('반복이 없으면 예전과 같다', () => {
    const { doc } = build()
    const got = resolveComposition(doc, 5)
    expect(got).toHaveLength(1)
    expect(got[0]).not.toHaveProperty('instance')
    expect(got[0]).not.toHaveProperty('matteOnly')
    expect(got[0]).not.toHaveProperty('clipInvert')
  })

  it('복사본이 먼저, 원본이 맨 마지막에 놓인다', () => {
    const { doc, layer } = build({ repeat: spec({ count: 4, dx: 10 }) })
    const got = resolveComposition(doc, 0)
    expect(got.map((l) => l.instance)).toEqual([3, 2, 1, undefined])
    expect(got.every((l) => l.layerId === layer.id)).toBe(true)
    expect(got.map((l) => l.transform.translateX)).toEqual([30, 20, 10, 0])
  })

  it('시간 차이를 주면 복사본이 지나간 자리에 남는다', () => {
    const { doc } = build({ repeat: spec({ count: 3, dx: 0, stagger: 2 }) }, true)
    const got = resolveComposition(doc, 10)
    // 원본은 프레임 10(100px), 복사본은 8(80px)과 6(60px).
    expect(got.map((l) => Math.round(l.transform.translateX))).toEqual([60, 80, 100])
  })

  it('한 번만 도는 문서에서는 복사본이 끝 장면에서 돌아오지 않고 처음에 붙는다', () => {
    const { doc } = build({ repeat: spec({ count: 3, dx: 0, stagger: 2 }) }, true)
    doc.timeline.loop.mode = 'once'
    // 원본은 프레임 1(10px). 복사본은 -1 과 -3 이라 처음(0px)에 머문다.
    expect(resolveComposition(doc, 1).map((l) => Math.round(l.transform.translateX))).toEqual([0, 0, 10])
    doc.timeline.loop.mode = 'pingPong'
    expect(resolveComposition(doc, 1).map((l) => Math.round(l.transform.translateX))).toEqual([0, 0, 10])
  })

  it('숨긴 레이어는 복사본도 만들지 않는다', () => {
    const { doc } = build({ repeat: spec(), visible: false })
    expect(resolveComposition(doc, 0)).toHaveLength(1)
  })

  it('완전히 투명해진 복사본은 싣지 않는다', () => {
    const { doc } = build({ repeat: spec({ count: 5, fade: 0 }) })
    expect(resolveComposition(doc, 0)).toHaveLength(1)
  })

  it('폴더에 걸린 반복은 무시된다', () => {
    const doc = createEmptyProject()
    const folder = { ...createFolderLayer('폴더', 0), repeat: spec() }
    doc.layers = [folder]
    expect(resolveComposition(doc, 0)).toHaveLength(1)
  })

  it('틀 전용과 뒤집기가 합성 결과에 실린다', () => {
    const { doc } = build()
    const base = doc.layers[0]!
    base.matteOnly = true
    const top = { ...createImageLayer(ASSET, 1), clipToBelow: true, clipInvert: true }
    doc.layers.push(top)
    const got = resolveComposition(doc, 0)
    expect(got[0]!.matteOnly).toBe(true)
    expect(got[1]!.clipToBelow).toBe(true)
    expect(got[1]!.clipInvert).toBe(true)
  })

  it('자르기가 꺼져 있으면 뒤집기는 실리지 않는다', () => {
    const { doc } = build({ clipInvert: true })
    expect(resolveComposition(doc, 0)[0]).not.toHaveProperty('clipInvert')
  })
})

describe('반복 배치와 자르기', () => {
  it('잘리는 쪽이 반복되면 복사본 전부가 같은 밑판에 잘린다', () => {
    const { doc } = build()
    doc.layers.push({
      ...createImageLayer(ASSET, 1),
      clipToBelow: true,
      repeat: spec({ count: 3 }),
    })
    const layers = resolveComposition(doc, 0)
    expect(clipGroups(layers)).toEqual([{ base: 0, baseEnd: 0, members: [1, 2, 3], end: 3 }])
  })

  it('밑판이 반복되면 원본이 밑판이고, 복사본은 따로 그리지 않는다', () => {
    const { doc } = build({ repeat: spec({ count: 3 }) })
    doc.layers.push({ ...createImageLayer(ASSET, 1), clipToBelow: true })
    const layers = resolveComposition(doc, 0)
    const groups = clipGroups(layers)
    // 순서: 복사본 2, 복사본 1, 원본(밑판), 잘리는 레이어.
    expect(groups).toEqual([{ base: 2, baseEnd: 2, members: [3], end: 3 }])
    const steps = renderStepsForRange(
      layers,
      new Map(groups.map((g) => [g.base, g])),
      subtreeEnds(layers),
      0,
      layers.length - 1,
      new Set([0, 1]),
    )
    expect(steps).toEqual([{ kind: 'clipGroup', group: groups[0] }])
  })
})

describe('도형 그라디언트', () => {
  it('없으면 키를 만들지 않는다', () => {
    expect(normalizeShapeSpec({ kind: 'rect' })).not.toHaveProperty('gradient')
    expect(normalizeShapeSpec({ kind: 'rect', gradient: undefined })).not.toHaveProperty('gradient')
  })

  it('쓸 수 없는 색이면 단색으로 떨어진다', () => {
    expect(normalizeShapeGradient({ type: 'linear', color: 'red', angle: 0 })).toBeNull()
    expect(normalizeShapeGradient(null)).toBeNull()
  })

  it('방향은 한 바퀴 안으로 접힌다', () => {
    expect(normalizeShapeGradient({ type: 'linear', color: '#ff0000', angle: 370 })?.angle).toBe(10)
    expect(normalizeShapeGradient({ type: 'linear', color: '#ff0000', angle: -90 })?.angle).toBe(270)
    expect(normalizeShapeGradient({ type: 'nope', color: '#ff000080', angle: 0 })?.type).toBe('linear')
  })
})

describe('혼합 모드', () => {
  it('목록의 모든 모드에 셰이더 번호가 있고 서로 겹치지 않는다', () => {
    const codes = BLEND_MODE_LIST.map((m) => BLEND_MODE_CODE[m])
    expect(codes.every((c) => typeof c === 'number')).toBe(true)
    expect(new Set(codes).size).toBe(BLEND_MODE_LIST.length)
  })
})

describe('저장 왕복', () => {
  const roundTrip = (doc: MotionProject): MotionProject =>
    migrateProject(JSON.parse(JSON.stringify(doc))).doc

  it('새 필드가 그대로 돌아온다', () => {
    const { doc } = build({ repeat: spec({ count: 6, mode: 'radial', rotate: 60 }), matteOnly: true })
    doc.layers[0]!.blend = 'add'
    doc.layers.push({
      ...createImageLayer(ASSET, 1),
      clipToBelow: true,
      clipInvert: true,
      blend: 'difference',
    })
    const back = roundTrip(doc)
    expect(back.layers[0]!.repeat).toEqual(spec({ count: 6, mode: 'radial', rotate: 60 }))
    expect(back.layers[0]!.matteOnly).toBe(true)
    expect(back.layers[0]!.blend).toBe('add')
    expect(back.layers[1]!.clipInvert).toBe(true)
    expect(back.layers[1]!.blend).toBe('difference')
  })

  it('뜻 없는 값은 키째 사라진다', () => {
    const { doc } = build({
      repeat: { ...spec(), count: 1 },
      clipInvert: true,
      matteOnly: false,
    } as Partial<Layer>)
    const back = roundTrip(doc)
    expect(back.layers[0]).not.toHaveProperty('repeat')
    expect(back.layers[0]).not.toHaveProperty('clipInvert')
    expect(back.layers[0]).not.toHaveProperty('matteOnly')
  })
})

describe('글자 등장의 단위', () => {
  // "ab cd" 줄바꿈 "ef": 공백과 줄바꿈은 order -1 이다.
  const glyphs = [
    { order: 0, line: 0 },
    { order: 1, line: 0 },
    { order: -1, line: 0 },
    { order: 2, line: 0 },
    { order: 3, line: 0 },
    { order: 4, line: 2 },
    { order: 5, line: 2 },
  ]

  it('글자 단위는 순번 그대로다', () => {
    expect(charUnitIndexes(glyphs, undefined)).toEqual({ indexes: [0, 1, -1, 2, 3, 4, 5], count: 6 })
  })

  it('낱말 단위는 공백과 줄바꿈에서 끊긴다', () => {
    expect(charUnitIndexes(glyphs, 'word')).toEqual({ indexes: [0, 0, -1, 1, 1, 2, 2], count: 3 })
  })

  it('줄 단위는 빈 줄을 세지 않는다', () => {
    expect(charUnitIndexes(glyphs, 'line')).toEqual({ indexes: [0, 0, -1, 0, 0, 1, 1], count: 2 })
  })

  it('글자 단위는 저장 파일에 키를 남기지 않는다', () => {
    expect(normalizeCharAnimSpec({ mode: 'up', unit: 'char' } as never)).not.toHaveProperty('unit')
    expect(normalizeCharAnimSpec({ mode: 'up', unit: 'word' }).unit).toBe('word')
  })
})
