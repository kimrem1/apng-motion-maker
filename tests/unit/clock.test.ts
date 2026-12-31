/**
 * 레이어 시계 (core/clock.ts).
 *
 * 지키는 것은 둘이다.
 *   1. 시계가 없는 레이어는 예전과 한 글자도 다르지 않다.
 *   2. 시계를 옮기면 모션이 같이 간다. 구간만 다듬으면 모션은 제자리에 있다.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { hasOwnClock, layerClock, toDocFrame, toLayerFrame } from '@/core/clock.ts'
import { layerLocalFrames, resolveComposition, resolveLayerTransform } from '@/core/evaluate.ts'
import { createEmptyProject, createImageLayer, resetIdCounter } from '@/core/factory.ts'
import type { AssetRef, Layer, MotionProject, Track } from '@/core/types.ts'
import { migrateProject } from '@/project/migrate.ts'

const ASSET: AssetRef = {
  id: 'a1',
  name: 'a.png',
  storeKey: 'a1',
  naturalW: 100,
  naturalH: 100,
  hasAlpha: true,
}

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

function build(patch: Partial<Layer> = {}): { doc: MotionProject; layer: Layer } {
  const doc = createEmptyProject()
  doc.timeline.durationFrames = 100
  const layer = { ...createImageLayer(ASSET, 0), ...patch }
  layer.tracks = [...layer.tracks.filter((t) => t.prop !== 'translateX'), slide()]
  doc.assets = [ASSET]
  doc.layers = [layer]
  return { doc, layer }
}

const xAt = (doc: MotionProject, layer: Layer, frame: number): number =>
  resolveLayerTransform(layer, frame, doc.canvas, doc.timeline.durationFrames).translateX

describe('레이어 시계', () => {
  beforeEach(() => resetIdCounter())

  it('시계가 없으면 문서 시계다', () => {
    const { layer } = build()
    expect(hasOwnClock(layer)).toBe(false)
    expect(layerClock(layer, 100)).toEqual({ start: 0, frames: 100 })
    expect(layerLocalFrames(layer, 37, 100)).toEqual({
      localFrame: 37,
      modifierFrame: 37,
      period: 100,
    })
  })

  it('timeOffset 0 은 시계가 없는 것과 같다', () => {
    const plain = build()
    const zero = build({ timeOffset: 0 })
    expect(hasOwnClock(zero.layer)).toBe(false)
    for (const f of [0, 5, 10, 50]) {
      expect(xAt(zero.doc, zero.layer, f)).toBe(xAt(plain.doc, plain.layer, f))
    }
  })

  it('시계를 옮기면 모션이 같이 간다', () => {
    const { doc, layer } = build({ timeOffset: 40 })
    expect(xAt(doc, layer, 40)).toBeCloseTo(0, 6)
    expect(xAt(doc, layer, 45)).toBeCloseTo(50, 6)
    expect(xAt(doc, layer, 50)).toBeCloseTo(100, 6)
    // 시작 전에는 첫 자세로 서 있는다.
    expect(xAt(doc, layer, 0)).toBeCloseTo(0, 6)
  })

  it('구간만 다듬으면 모션은 제자리에 있다', () => {
    const base = build({ timeOffset: 40 })
    const trimmed = build({ timeOffset: 40, inFrame: 45, outFrame: 60 })
    expect(xAt(trimmed.doc, trimmed.layer, 47)).toBe(xAt(base.doc, base.layer, 47))
  })

  it('timeSpan 이 한 바퀴의 길이다', () => {
    const { layer } = build({ timeSpan: 20, motionRepeat: 2 })
    const local = layerLocalFrames(layer, 15, 100)
    // 20 프레임을 두 번에 나눠 돈다. 한 바퀴는 10 프레임이다.
    expect(local.period).toBe(10)
    expect(local.localFrame).toBeCloseTo(10, 6)
  })

  it('문서 프레임과 레이어 프레임이 왕복한다', () => {
    const clock = layerClock({ timeOffset: 12 }, 100)
    expect(toLayerFrame(clock, 30)).toBe(18)
    expect(toDocFrame(clock, 18)).toBe(30)
    expect(toLayerFrame(clock, 3)).toBe(0)
  })

  it('자기 시계가 있을 때만 합성 결과에 실린다', () => {
    const plain = build()
    expect(resolveComposition(plain.doc, 5)[0]!.clock).toBeUndefined()
    const own = build({ timeOffset: 30, timeSpan: 50 })
    expect(resolveComposition(own.doc, 42)[0]!.clock).toEqual({ frame: 12, durationFrames: 50 })
  })

  it('저장했다 열어도 시계가 남고, 뜻 없는 값은 지워진다', () => {
    const kept = build({ timeOffset: 30, timeSpan: 50 })
    const back = migrateProject(JSON.parse(JSON.stringify(kept.doc))).doc.layers[0]!
    expect(back.timeOffset).toBe(30)
    expect(back.timeSpan).toBe(50)

    const junk = build({ timeOffset: 0, timeSpan: Number.NaN })
    const cleaned = migrateProject(JSON.parse(JSON.stringify(junk.doc))).doc.layers[0]!
    expect('timeOffset' in cleaned).toBe(false)
    expect('timeSpan' in cleaned).toBe(false)
  })
})
