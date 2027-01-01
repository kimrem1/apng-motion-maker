/**
 * 자잘한 기능 버그의 회귀 테스트.
 *
 * 한 건 한 건은 작지만 전부 "조용히 틀리는" 종류였다. 눌렀는데 다른 레이어가 바뀌거나,
 * 실행취소가 여러 칸으로 쪼개지거나, 내보낸 파일의 움직임이 잘려 나가는 것들이다.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createEmptyProject, createImageLayer, createStaticTrack, resetIdCounter } from '@/core/factory.ts'
import type { AssetRef, Layer, MotionProject, Track } from '@/core/types.ts'
import { gifFrameDelayMs, renderPointOf, webpFrameDurationMs, withOutputTimeline } from '@/export/pipeline.ts'
import { migrateProject } from '@/project/migrate.ts'
import { addCut, assignToCut, cutRangesOf, removeCut, setCutCross, setCutFrames } from '@/state/cutActions.ts'
import { useDocumentStore } from '@/state/document.ts'
import { useLayerUiStore } from '@/state/layerUi.ts'
import { useTimelineUiStore } from '@/state/timelineUi.ts'
import { useUiStore } from '@/state/ui.ts'
import { pickLayerAt, readTranslatePx, type StageScene } from '@/ui/canvas/stageDrag.ts'
import {
  COMMAND_BY_ID,
  copySelectedLayers,
  pasteCopiedLayers,
  resetLayerClipboard,
} from '@/ui/shortcuts/registry.ts'

const ASSET: AssetRef = {
  id: 'a1', name: 'x', storeKey: 'k', naturalW: 200, naturalH: 200, hasAlpha: true,
}

const s = () => useDocumentStore.getState()

/** 키가 여러 개인 트랙. interp 는 그 키에서 시작하는 구간의 것이다. */
function track(prop: Track['prop'], keys: [number, number, Track['keys'][number]['interp']][]): Track {
  const t = createStaticTrack(prop, prop === 'rotate' ? 'deg' : 'px', 0)
  t.animated = true
  t.keys = keys.map(([f, v, interp]) => ({ f, v, interp }))
  return t
}

function docWith(count = 1, edit?: (layers: Layer[], doc: MotionProject) => void): string[] {
  resetIdCounter()
  const d = createEmptyProject()
  d.assets.push(ASSET)
  for (let i = 0; i < count; i += 1) d.layers.push(createImageLayer(ASSET, i))
  edit?.(d.layers, d)
  s().replaceDocument(d)
  return d.layers.map((l) => l.id)
}

const layerOf = (id: string): Layer => s().doc.layers.find((l) => l.id === id)!
const keysOf = (id: string, prop: Track['prop']) =>
  layerOf(id).tracks.find((t) => t.prop === prop)?.keys ?? []

beforeEach(() => {
  useTimelineUiStore.getState().clearSelection()
  useTimelineUiStore.getState().closeGraph()
  useLayerUiStore.getState().setSelectedLayerIds([])
  useUiStore.getState().setPlaying(false)
  useUiStore.getState().setPlayheadFrame(0)
})

afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------
// 그래프 핸들
// ---------------------------------------------------------------------------

describe('그래프 핸들은 자기 구간의 보간만 바꾼다', () => {
  it('in 핸들을 만져도 다음 구간의 홀드가 베지어로 바뀌지 않는다', () => {
    const [L] = docWith(1, (layers) => {
      layers[0]!.tracks.push(track('translateX', [[0, 0, 'bezier'], [10, 50, 'hold'], [20, 100, 'bezier']]))
    })
    s().setKeyframeHandles(L!, 'translateX', 10, { in: { x: 0.5, y: 0.9 } })
    expect(keysOf(L!, 'translateX').map((k) => k.interp)).toEqual(['bezier', 'hold', 'bezier'])
    expect(keysOf(L!, 'translateX')[1]!.in).toEqual({ x: 0.5, y: 0.9 })
  })

  it('선형 구간에서 in 핸들을 끌면 그 구간이 베지어가 된다', () => {
    const [L] = docWith(1, (layers) => {
      layers[0]!.tracks.push(track('translateX', [[0, 0, 'linear'], [10, 50, 'linear']]))
    })
    s().setKeyframeHandles(L!, 'translateX', 10, { in: { x: 0.4, y: 1 } })
    // 구간의 주인은 시작 키다. 끝 키의 interp 는 다음 구간의 것이라 그대로다.
    expect(keysOf(L!, 'translateX').map((k) => k.interp)).toEqual(['bezier', 'linear'])
  })

  it('out 핸들은 그 키에서 시작하는 구간을 베지어로 바꾼다', () => {
    const [L] = docWith(1, (layers) => {
      layers[0]!.tracks.push(track('translateX', [[0, 0, 'hold'], [10, 50, 'hold']]))
    })
    s().setKeyframeHandles(L!, 'translateX', 0, { out: { x: 0.2, y: 0 } })
    expect(keysOf(L!, 'translateX').map((k) => k.interp)).toEqual(['bezier', 'hold'])
  })
})

// ---------------------------------------------------------------------------
// 실행취소 묶음
// ---------------------------------------------------------------------------

describe('드래그 한 번은 실행취소 한 칸이다', () => {
  it('도중에 멈췄다 다시 끌어도 한 칸이다', () => {
    const [L] = docWith(1)
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    s().setLayerTranslate([{ layerId: L!, x: 10, y: 0 }], 0, 'stageDrag:1')
    // 자리를 재느라 2초 멈췄다.
    vi.setSystemTime(1_002_000)
    s().setLayerTranslate([{ layerId: L!, x: 30, y: 0 }], 0, 'stageDrag:1')
    expect(s().past).toHaveLength(1)
    s().undo()
    expect(readTranslatePx(s().doc, layerOf(L!), 0).x).toBe(0)
  })

  it('곧바로 이어 끈 다른 드래그와는 붙지 않는다', () => {
    const [A, B] = docWith(2)
    s().setLayerTranslate([{ layerId: A!, x: 10, y: 0 }], 0, 'stageDrag:1')
    s().setLayerTranslate([{ layerId: B!, x: 10, y: 0 }], 0, 'stageDrag:2')
    expect(s().past).toHaveLength(2)
  })

  it('이펙트를 여러 칸 옮겨도 한 칸이다', () => {
    const [L] = docWith(1)
    const ids = ['a', 'b', 'c'].map(() => s().addEffect(L!, 'blur', {})!)
    const before = s().past.length
    s().reorderEffect(L!, ids[0]!, 2)
    expect(layerOf(L!).effects.map((e) => e.id)).toEqual([ids[1], ids[2], ids[0]])
    expect(s().past.length).toBe(before + 1)
  })

  it('같은 묶음 키로 찍은 키 여러 개는 한 칸이다', () => {
    const [L] = docWith(1, (layers) => {
      layers[0]!.tracks.push(track('translateX', [[0, 0, 'bezier'], [20, 10, 'bezier']]))
      layers[0]!.tracks.push(track('rotate', [[0, 0, 'bezier'], [20, 90, 'bezier']]))
    })
    s().addKeyframe(L!, 'translateX', 10, 'addkeys:x')
    s().addKeyframe(L!, 'rotate', 10, 'addkeys:x')
    expect(s().past).toHaveLength(1)
    s().undo()
    expect(keysOf(L!, 'translateX')).toHaveLength(2)
    expect(keysOf(L!, 'rotate')).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
// 레이어
// ---------------------------------------------------------------------------

describe('레이어 복제', () => {
  it('원본 바로 뒤에 놓이고 id 가 겹치지 않는다', () => {
    const [A, B] = docWith(2, (layers) => {
      layers[0]!.tracks.push(track('translateX', [[0, 0, 'bezier'], [10, 50, 'bezier']]))
    })
    const { layerIds } = s().duplicateLayers([A!])
    expect(layerIds).toHaveLength(1)
    expect(s().doc.layers.map((l) => l.id)).toEqual([A, layerIds[0], B])
    const copy = layerOf(layerIds[0]!)
    expect(copy.name.endsWith('복사')).toBe(true)
    expect(copy.tracks[0]!.id).not.toBe(layerOf(A!).tracks[0]!.id)
    // 복제본을 고쳐도 원본은 그대로다.
    s().setValueAtFrame(layerIds[0]!, 'translateX', 10, 999)
    expect(keysOf(A!, 'translateX')[1]!.v).toBe(50)
    expect(s().doc.assets).toHaveLength(1)
  })

  it('폴더는 식구까지 복제하고 복제본끼리 잇는다', () => {
    const [A, B] = docWith(2)
    const { folderId } = s().addFolder({ layerIds: [A!, B!] })
    const before = s().past.length
    const { layerIds } = s().duplicateLayers([folderId])
    expect(layerIds).toHaveLength(3)
    const copies = layerIds.map(layerOf)
    const newFolder = copies.find((l) => l.type === 'group')!
    for (const child of copies.filter((l) => l.type !== 'group')) {
      expect(child.folderId).toBe(newFolder.id)
    }
    expect(s().past.length).toBe(before + 1)
    s().undo()
    expect(s().doc.layers).toHaveLength(3)
  })
})

describe('폴더', () => {
  it('잠긴 폴더에 한 장을 끌어 넣으면 함께 잠긴다', () => {
    const [A, B] = docWith(2)
    const { folderId } = s().addFolder({ layerIds: [A!] })
    s().setLayerFlag(folderId, 'locked', true)
    expect(layerOf(B!).locked).toBe(false)
    s().moveLayerTo(B!, s().doc.layers.length - 1, folderId)
    expect(layerOf(B!).folderId).toBe(folderId)
    expect(layerOf(B!).locked).toBe(true)
  })

  it('폴더 안의 것끼리 묶으면 새 폴더도 그 안에 생긴다', () => {
    const [A, B, C] = docWith(3)
    const outer = s().addFolder({ layerIds: [A!, B!, C!] }).folderId
    const inner = s().addFolder({ layerIds: [A!, B!] }).folderId
    expect(layerOf(inner).folderId).toBe(outer)
    expect(layerOf(A!).folderId).toBe(inner)
    expect(layerOf(C!).folderId).toBe(outer)
  })

  it('폴더와 그 식구를 함께 골라 묶어도 원래 폴더가 비지 않는다', () => {
    const [A, B] = docWith(2)
    const first = s().addFolder({ layerIds: [A!] }).folderId
    const wrap = s().addFolder({ layerIds: [first, A!, B!] }).folderId
    expect(layerOf(A!).folderId).toBe(first)
    expect(layerOf(first).folderId).toBe(wrap)
    expect(layerOf(B!).folderId).toBe(wrap)
  })
})

// ---------------------------------------------------------------------------
// 컷
// ---------------------------------------------------------------------------

describe('컷에 넣은 레이어는 컷을 따라간다', () => {
  function twoCuts(): { first: string; second: string; L: string } {
    const [L] = docWith(1)
    const second = addCut()!
    const first = cutRangesOf(s().doc)[0]!.id
    return { first, second, L: L! }
  }

  it('앞 컷을 늘리면 뒤 컷의 레이어 구간이 함께 밀린다', () => {
    const { first, second, L } = twoCuts()
    assignToCut(second, [L])
    const before = cutRangesOf(s().doc)[1]!
    expect(layerOf(L).inFrame).toBe(before.start)

    setCutFrames(first, before.start + 10)
    const after = cutRangesOf(s().doc)[1]!
    expect(after.start).toBe(before.start + 10)
    expect(layerOf(L).inFrame).toBe(after.start)
    expect(layerOf(L).outFrame).toBe(after.end)
  })

  it('컷 길이를 바꾸면 그 컷의 레이어 끝도 바뀐다', () => {
    const { second, L } = twoCuts()
    assignToCut(second, [L])
    setCutFrames(second, 40)
    const range = cutRangesOf(s().doc)[1]!
    expect(layerOf(L).outFrame).toBe(range.end)
    expect(layerOf(L).outFrame).toBeLessThanOrEqual(s().doc.timeline.durationFrames - 1)
  })

  it('컷을 지우면 그 컷의 레이어는 구간이 풀린다', () => {
    const { second, L } = twoCuts()
    assignToCut(second, [L])
    removeCut(second)
    expect(layerOf(L).inFrame).toBeUndefined()
    expect(layerOf(L).outFrame).toBeUndefined()
  })

  it('손으로 다듬은 구간은 건드리지 않는다', () => {
    const { first, L } = twoCuts()
    s().setLayerRange([L], { inFrame: 3, outFrame: 7, inFade: 0, outFade: 0 })
    setCutFrames(first, 40)
    expect(layerOf(L).inFrame).toBe(3)
    expect(layerOf(L).outFrame).toBe(7)
  })

  it('겹침은 앞 컷 길이를 넘지 못한다', () => {
    const { first, second } = twoCuts()
    setCutFrames(first, 5)
    setCutFrames(second, 40)
    setCutCross(second, 30)
    const ranges = cutRangesOf(s().doc)
    expect(ranges[1]!.crossFrames).toBe(4)
    expect(ranges[1]!.start).toBeGreaterThan(ranges[0]!.start)
  })
})

// ---------------------------------------------------------------------------
// 캔버스
// ---------------------------------------------------------------------------

describe('캔버스에서 레이어 잡기', () => {
  const quad = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ]
  const small = [
    { x: 40, y: 40 },
    { x: 60, y: 40 },
    { x: 60, y: 60 },
    { x: 40, y: 60 },
  ]

  it('전체를 덮는 파티클 판은 아래 그림에 양보한다', () => {
    const scene: StageScene = {
      shapes: [
        { layerId: 'particles', quad, locked: false, backdrop: true },
        { layerId: 'picture', quad: small, locked: false },
      ],
      folders: new Map(),
    }
    expect(pickLayerAt(scene, 50, 50)).toBe('picture')
    // 그림이 없는 자리에서는 판이 잡힌다. 판도 옮길 수 있어야 한다.
    expect(pickLayerAt(scene, 5, 5)).toBe('particles')
  })

  it('배수가 걸린 레이어는 화면에 보이는 자리를 읽는다', () => {
    const [L] = docWith(1, (layers, doc) => {
      doc.timeline.durationFrames = 60
      layers[0]!.tracks.push(track('translateX', [[0, 0, 'linear'], [60, 100, 'linear']]))
      layers[0]!.motionRepeat = 2
    })
    // 문서 프레임 45 는 두 번째 바퀴의 한가운데다. 트랙으로는 30 이고 값은 50 이다.
    expect(readTranslatePx(s().doc, layerOf(L!), 45).x).toBeCloseTo(50)
  })
})

// ---------------------------------------------------------------------------
// 단축키
// ---------------------------------------------------------------------------

describe('키프레임 단축키의 대상', () => {
  it('닫힌 그래프의 옛 대상이 선택한 키를 가로채지 않는다', () => {
    const [L] = docWith(1, (layers) => {
      layers[0]!.tracks.push(track('translateX', [[0, 0, 'bezier'], [10, 50, 'bezier']]))
      layers[0]!.tracks.push(track('rotate', [[0, 0, 'bezier'], [10, 90, 'bezier']]))
    })
    const timeline = useTimelineUiStore.getState()
    timeline.openGraph({ layerId: L!, prop: 'translateX' })
    timeline.closeGraph()
    timeline.setSelection([{ layerId: L!, prop: 'rotate', frame: 0 }])
    useUiStore.getState().setPlayheadFrame(5)

    COMMAND_BY_ID.get('timeline.keyframe')!.run()
    expect(keysOf(L!, 'rotate').map((k) => k.f)).toEqual([0, 5, 10])
    expect(keysOf(L!, 'translateX').map((k) => k.f)).toEqual([0, 10])
  })

  it('레이어 복제 명령이 고른 것을 복제하고 복제본을 고른다', () => {
    const [A] = docWith(1)
    useLayerUiStore.getState().setSelectedLayerIds([A!], A!)
    const command = COMMAND_BY_ID.get('edit.duplicate')!
    expect(command.when?.() ?? true).toBe(true)
    command.run()
    expect(s().doc.layers).toHaveLength(2)
    const copy = s().doc.layers[1]!
    expect(useLayerUiStore.getState().selectedLayerIds).toEqual([copy.id])
  })

  it('복사한 레이어가 원본 바로 위에 붙고 붙인 것이 골라진다', () => {
    resetLayerClipboard()
    const [A, B] = docWith(2)
    // 복사한 적이 없으면 붙여넣기는 우리 차례가 아니다.
    expect(pasteCopiedLayers('')).toBe(false)
    expect(copySelectedLayers()).toBeNull()

    useLayerUiStore.getState().setSelectedLayerIds([A!], A!)
    const marker = copySelectedLayers()!
    // 그 사이 클립보드가 다른 것으로 바뀌었으면 붙이지 않는다.
    expect(pasteCopiedLayers('다른 글자')).toBe(false)
    expect(s().doc.layers).toHaveLength(2)

    expect(pasteCopiedLayers(marker)).toBe(true)
    const ids = s().doc.layers.map((l) => l.id)
    expect(ids).toHaveLength(3)
    expect(ids[0]).toBe(A)
    expect(ids[2]).toBe(B)
    expect(useLayerUiStore.getState().selectedLayerIds).toEqual([ids[1]])

    // 다시 붙여도 복제본이 아니라 처음 복사한 원본 위에 생긴다.
    expect(pasteCopiedLayers(marker)).toBe(true)
    expect(s().doc.layers).toHaveLength(4)
    expect(s().doc.layers[0]!.id).toBe(A)
    expect(s().doc.layers[3]!.id).toBe(B)
  })
})

// ---------------------------------------------------------------------------
// 내보내기
// ---------------------------------------------------------------------------

describe('GIF 프레임 지연', () => {
  const total = (fps: number, frames: number): number => {
    let sum = 0
    for (let i = 0; i < frames; i += 1) sum += gifFrameDelayMs(fps, i)
    return sum
  }

  it('격자에 안 맞는 fps 도 전체 길이가 맞는다', () => {
    // 예전에는 30fps 가 900ms, 15fps 가 1100ms 였다.
    expect(total(30, 30)).toBe(1000)
    expect(total(15, 15)).toBe(1000)
    expect(total(24, 24)).toBe(1000)
    expect(total(12, 12)).toBe(1000)
  })

  it('격자에 맞는 fps 는 모든 프레임이 같은 지연이다', () => {
    for (let i = 0; i < 10; i += 1) {
      expect(gifFrameDelayMs(25, i)).toBe(40)
      expect(gifFrameDelayMs(50, i)).toBe(20)
    }
  })

  it('모든 지연이 1/100초의 배수이고 0 이 아니다', () => {
    for (let i = 0; i < 60; i += 1) {
      const d = gifFrameDelayMs(30, i)
      expect(d % 10).toBe(0)
      expect(d).toBeGreaterThan(0)
    }
  })
})

describe('브라우저가 바꿔 재생하는 짧은 지연', () => {
  it('60fps GIF 에 10ms 지연이 섞이지 않는다', () => {
    // 브라우저는 10ms 이하를 100ms 로 재생한다. 2,1,2,2,1,2 의 1 이 전부 덜컥거렸다.
    for (let i = 0; i < 120; i += 1) expect(gifFrameDelayMs(60, i)).toBeGreaterThanOrEqual(20)
  })

  it('WebP 지연도 누적 시각에 맞춰 전체 길이가 맞는다', () => {
    // 예전에는 30fps 가 프레임마다 33ms 로 깎여 1% 빨랐다.
    for (const fps of [30, 24, 15, 12, 12.5, 25, 50]) {
      let sum = 0
      const frames = Math.round(fps * 4)
      for (let i = 0; i < frames; i += 1) sum += webpFrameDurationMs(fps, i)
      expect(sum, `${fps}fps`).toBe(Math.round((frames * 1000) / fps))
    }
  })
})

describe('fps 를 낮춘 내보내기의 마지막 프레임', () => {
  function docWith(mode: 'once' | 'loop' | 'pingPong', frames: number, fps: number): MotionProject {
    const doc = createEmptyProject()
    doc.timeline.fps = fps
    doc.timeline.durationFrames = frames
    doc.timeline.loop.mode = mode
    return doc
  }
  /** 출력 프레임이 가리키는 원본 프레임. */
  const sourceFrame = (out: MotionProject, frame: number): number => {
    const point = renderPointOf(out, frame)
    return Math.floor(point.sec * point.doc.timeline.fps)
  }

  it('한 번만 재생과 왕복은 원본의 마지막 프레임까지 간다', () => {
    // 한 번만 재생한 파일은 마지막 프레임에서 멈춘다. 거기 못 닿으면 덜 끝난 자세로 굳는다.
    for (const mode of ['once', 'pingPong'] as const) {
      const out = withOutputTimeline(docWith(mode, 50, 25), 12.5, 25)
      expect(sourceFrame(out, 0), mode).toBe(0)
      expect(sourceFrame(out, 24), mode).toBe(49)
    }
  })

  it('반복은 예전처럼 한 바퀴에 고르게 걸친다', () => {
    const out = withOutputTimeline(docWith('loop', 50, 25), 12.5, 25)
    expect(sourceFrame(out, 0)).toBe(0)
    expect(sourceFrame(out, 24)).toBe(48)
  })
})

describe('fps 를 낮춘 내보내기는 움직임을 자르지 않는다', () => {
  function doc60(): MotionProject {
    resetIdCounter()
    const d = createEmptyProject()
    d.timeline.fps = 25
    d.timeline.durationFrames = 60
    return d
  }

  it('출력 프레임이 원본 전체에 고르게 걸친다', () => {
    const source = doc60()
    const out = withOutputTimeline(source, 12.5, 30)
    expect(out.timeline.durationFrames).toBe(30)
    expect(out.timeline.fps).toBe(12.5)
    // 원본은 그대로다.
    expect(source.timeline.durationFrames).toBe(60)

    const mid = renderPointOf(out, 15)
    expect(mid.doc).toBe(source)
    // 출력 15번째는 원본 30번째 프레임(한가운데)이다. 예전에는 원본 15번째였다.
    expect(mid.sec).toBeCloseTo(30.5 / 25)

    const last = renderPointOf(out, 29)
    expect(last.sec).toBeCloseTo(58.5 / 25)
  })

  it('바꿀 것이 없으면 원본을 그대로 돌려준다', () => {
    const source = doc60()
    expect(withOutputTimeline(source, 25, 60)).toBe(source)
    const point = renderPointOf(source, 7)
    expect(point.doc).toBe(source)
    expect(point.sec).toBeCloseTo(7.5 / 25)
  })

  it('한 번 솎은 것을 다시 솎어도 원본에서 고른다', () => {
    const source = doc60()
    const twice = withOutputTimeline(withOutputTimeline(source, 12.5, 30), 10, 24)
    expect(renderPointOf(twice, 12).doc).toBe(source)
    expect(renderPointOf(twice, 12).sec).toBeCloseTo(30.5 / 25)
  })
})

// ---------------------------------------------------------------------------
// 저장과 열기
// ---------------------------------------------------------------------------

describe('이펙트 시드는 저장하고 다시 열어도 같다', () => {
  it('2^31 을 넘는 시드가 잘리지 않는다', () => {
    const [L] = docWith(1)
    const fx = s().addEffect(L!, 'blur', {})!
    s().setEffectSeed(L!, fx, 4_000_000_000)
    const reopened = migrateProject(JSON.stringify(s().doc)).doc
    expect(reopened.layers[0]!.effects[0]!.seed).toBe(4_000_000_000)
  })
})
