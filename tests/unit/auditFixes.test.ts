/**
 * 전체 감사에서 찾은 버그의 회귀 검사.
 *
 * 한 파일에 모은 이유는 뿌리가 서로 닿아 있기 때문이다. 대부분이 "레이어의 시계와
 * 문서의 시계를 섞어 썼다" 거나 "길이를 정하는 주인이 둘이었다" 는 같은 종류의 실수다.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { layerKeyFrame } from '@/core/evaluate.ts'
import { createEmptyProject, createImageLayer, createVideoLayer, resetIdCounter } from '@/core/factory.ts'
import { solveLayerOverscan } from '@/core/overscan.ts'
import type { AssetRef, CutSpec, Layer, MotionProject, Track } from '@/core/types.ts'
import { scalePxParams } from '@/effects/passGraph.ts'
import { EFFECT_BY_ID } from '@/effects/registry.ts'
import { planAudioClips } from '@/media/mixAudio.ts'
import { migrateProject } from '@/project/migrate.ts'
import { useDocumentStore } from '@/state/document.ts'
import {
  applyPresetToDocument,
  commitMacroNow,
  reapplyAppliedPresetSoon,
} from '@/state/presetActions.ts'
import { usePresetUiStore } from '@/state/presetUi.ts'
import { clearRanges, dropRangesAt, setRangeEnd, setRangeStart } from '@/state/rangeActions.ts'
import { useUiStore } from '@/state/ui.ts'
import {
  buildClipRows,
  buildTimelineModel,
  frameToX,
  hitTestKey,
  rowYCenter,
  type TimelineGeometry,
} from '@/ui/timeline/timelineDraw.ts'

const IMAGE: AssetRef = {
  id: 'a1', name: 'p.png', storeKey: 'a1', naturalW: 500, naturalH: 500, hasAlpha: true,
}

const VIDEO: AssetRef = {
  id: 'v1', name: 'clip.mp4', storeKey: 'v1', naturalW: 640, naturalH: 360, hasAlpha: false,
  kind: 'video', mime: 'video/mp4', durationSec: 4, hasAudio: true,
}

const s = () => useDocumentStore.getState()

/** 그림 한 장짜리 스티커 문서. 25fps, 500x500. */
function stickerDoc(edit?: (doc: MotionProject, layer: Layer) => void): string {
  const doc = createEmptyProject()
  doc.canvas.w = 500
  doc.canvas.h = 500
  doc.assets.push(IMAGE)
  const layer = createImageLayer(IMAGE, 0)
  doc.layers.push(layer)
  edit?.(doc, layer)
  s().replaceDocument(doc)
  useUiStore.setState({ selectedLayerId: layer.id })
  usePresetUiStore.setState({ appliedId: null, strength: 0.5, speed: 1 })
  return layer.id
}

/** 30fps 영상 편집 문서. 4초 영상 한 줄과 그림 한 줄. */
function mediaDoc(frames = 300, edit?: (doc: MotionProject) => void): { videoId: string; imageId: string } {
  const doc = createEmptyProject()
  doc.timeline.fps = 30
  doc.timeline.durationFrames = frames
  doc.assets.push(VIDEO, IMAGE)
  const video = createVideoLayer(VIDEO, 0, 0, 120)
  const image = createImageLayer(IMAGE, 1)
  doc.layers.push(video, image)
  edit?.(doc)
  s().replaceDocument(doc)
  return { videoId: video.id, imageId: image.id }
}

const layerOf = (id: string): Layer => s().doc.layers.find((l) => l.id === id)!

const moving = (prop: Track['prop'], frames: number[]): Track =>
  ({
    id: `t-${prop}`,
    prop,
    unit: 'px',
    animated: true,
    keys: frames.map((f, i) => ({ f, v: i * 10, interp: 'linear' })),
  }) as Track

/** 이 레이어의 트랙에서 값이 마지막으로 바뀌는 프레임. */
function arriveOf(layerId: string): number {
  let last = 0
  for (const track of layerOf(layerId).tracks) {
    if (track.keys.length < 2) continue
    last = Math.max(last, track.keys[track.keys.length - 1]!.f)
  }
  return last
}

beforeEach(() => resetIdCounter())

// ---------------------------------------------------------------------------
// 레이어의 시계
// ---------------------------------------------------------------------------

describe('키는 레이어의 프레임에 있다', () => {
  it('시계를 옮긴 레이어는 문서 프레임에서 그만큼을 뺀 자리를 읽고 쓴다', () => {
    const layer = { ...createImageLayer(IMAGE, 0), timeOffset: 100 }
    expect(layerKeyFrame(layer, 120, 300)).toBe(20)
    // 시계가 시작하기 전은 첫 자세다.
    expect(layerKeyFrame(layer, 40, 300)).toBe(0)
    // 시계가 없으면 문서 프레임 그대로다.
    expect(layerKeyFrame(createImageLayer(IMAGE, 0), 120, 300)).toBe(120)
  })

  it('타임라인은 키를 문서 프레임 자리에 그리고 그 자리에서 잡는다', () => {
    const layer = { ...createImageLayer(IMAGE, 0), timeOffset: 100 }
    layer.tracks = [...layer.tracks.filter((t) => t.prop !== 'translateX'), moving('translateX', [0, 10])]
    const timeline = { ...createEmptyProject().timeline, durationFrames: 300 }
    const model = buildTimelineModel(layer, timeline, new Set())
    expect(model.keyOffset).toBe(100)

    const geo: TimelineGeometry = {
      rulerH: 20, rowH: 24, clipRowH: 28, clipCount: 0, sectionH: 0, trackCount: model.rows.length,
      axis: { originX: 0, pxPerFrame: 4, scrollFrame: 0 },
    }
    const y = rowYCenter(0, geo)
    // 키 0 은 문서 100 프레임 자리에 있다. 0 프레임 자리에는 아무것도 없다.
    expect(hitTestKey(model, geo, frameToX(0, geo.axis), y, 3)).toBeNull()
    expect(hitTestKey(model, geo, frameToX(100, geo.axis), y, 3)?.frame).toBe(0)
    expect(hitTestKey(model, geo, frameToX(110, geo.axis), y, 3)?.frame).toBe(10)
  })

  it('클립 줄의 키 눈금도 막대와 같은 자리에 온다', () => {
    const layer: Layer = { ...createImageLayer(IMAGE, 0), timeOffset: 100, inFrame: 100, outFrame: 199 }
    layer.tracks = [...layer.tracks.filter((t) => t.prop !== 'translateX'), moving('translateX', [0, 10])]
    const rows = buildClipRows(
      [{ layer, depth: 0, collapsed: false, childCount: 0 }],
      300,
    )
    expect([...rows[0]!.keyFrames].sort((a, b) => a - b)).toEqual([100, 110])
  })
})

describe('구간을 지웠다 다시 만들어도 시계가 쌓이지 않는다', () => {
  it('그림 레이어', () => {
    const { imageId } = mediaDoc()
    dropRangesAt([imageId], 40)
    expect(layerOf(imageId).timeOffset).toBe(40)
    clearRanges([imageId])
    expect(layerOf(imageId).timeOffset).toBeUndefined()
    dropRangesAt([imageId], 40)
    expect(layerOf(imageId).timeOffset).toBe(40)
    clearRanges([imageId])
    dropRangesAt([imageId], 60)
    expect(layerOf(imageId).timeOffset).toBe(60)
  })

  it('영상은 다시 만든 구간에서 원본의 처음부터 나온다', () => {
    const { videoId } = mediaDoc(300, (doc) => {
      const video = doc.layers[0]!
      video.inFrame = 100
      video.outFrame = 199
      video.timeOffset = 100
    })
    clearRanges([videoId])
    dropRangesAt([videoId], 50)
    const video = layerOf(videoId)
    expect(video.inFrame).toBe(50)
    expect(video.timeOffset).toBe(50)
  })
})

describe('구간 시작 / 끝 단축키는 원본 밖으로 늘리지 않는다', () => {
  it('시작은 원본의 첫 프레임보다 앞으로 못 간다', () => {
    const { videoId } = mediaDoc(300, (doc) => {
      const video = doc.layers[0]!
      video.inFrame = 30
      video.outFrame = 100
      video.timeOffset = 30
    })
    setRangeStart([videoId], 10)
    expect(layerOf(videoId).inFrame).toBe(30)
    setRangeStart([videoId], 50)
    expect(layerOf(videoId).inFrame).toBe(50)
  })

  it('끝은 원본의 마지막 프레임보다 뒤로 못 간다', () => {
    const { videoId } = mediaDoc()
    // 4초 x 30fps = 120 프레임. 원본은 0..119 에 있다.
    setRangeEnd([videoId], 250)
    expect(layerOf(videoId).outFrame).toBe(119)
  })
})

// ---------------------------------------------------------------------------
// 컷과 길이
// ---------------------------------------------------------------------------

describe('영상이 든 문서의 컷', () => {
  const cuts = (a: number, b: number): CutSpec[] => [
    { id: 'cut1', name: '컷 1', frames: a, crossFrames: 0 },
    { id: 'cut2', name: '컷 2', frames: b, crossFrames: 0 },
  ]

  it('컷 이름만 고쳐도 문서가 컷 합계로 잘리지 않는다', () => {
    mediaDoc(120, (doc) => {
      doc.cuts = cuts(30, 30)
    })
    s().setCuts(cuts(30, 30).map((c) => ({ ...c, name: `${c.name}!` })), 60, '컷 이름')
    expect(s().doc.timeline.durationFrames).toBe(120)
  })

  it('컷이 옮겨 가면 그 안의 영상은 내용까지 같이 간다', () => {
    const { videoId } = mediaDoc(200, (doc) => {
      doc.cuts = cuts(100, 100)
      const video = doc.layers[0]!
      video.inFrame = 100
      video.outFrame = 199
      video.timeOffset = 100
    })
    s().setCuts(cuts(150, 100), 250, '컷 길이')
    const video = layerOf(videoId)
    expect(video.inFrame).toBe(150)
    expect(video.timeOffset).toBe(150)
  })

  it('컷에 넣으면 시계도 그 컷의 시작으로 간다', () => {
    const { videoId } = mediaDoc(240)
    s().setLayerRange([videoId], { inFrame: 100, outFrame: 199 })
    expect(layerOf(videoId).timeOffset).toBe(100)
  })

  it('fps 를 바꾸면 컷 길이도 같은 비율로 따라온다', () => {
    mediaDoc(120, (doc) => {
      doc.cuts = cuts(60, 60)
    })
    s().setFps(15)
    expect(s().doc.timeline.durationFrames).toBe(60)
    expect(s().doc.cuts!.map((c) => c.frames)).toEqual([30, 30])
  })
})

describe('길이를 줄인 영상 문서', () => {
  it('다른 클립을 한 칸 끌어도 줄이기 전 길이로 돌아가지 않는다', () => {
    const { videoId, imageId } = mediaDoc(200, (doc) => {
      const image = doc.layers[1]!
      image.inFrame = 150
      image.outFrame = 199
    })
    s().setDurationFrames(100)
    const video = layerOf(videoId)
    s().setLayerRanges(
      [{ layerId: videoId, inFrame: (video.inFrame ?? 0) + 1, outFrame: 80, shift: 1 }],
      '클립 이동',
      { baseDuration: 100 },
    )
    expect(s().doc.timeline.durationFrames).toBe(100)
    expect(layerOf(imageId).outFrame).toBe(199)
  })

  it('문서 끝 너머로 밀려난 클립은 소리를 남기지 않는다', () => {
    mediaDoc(50, (doc) => {
      const video = doc.layers[0]!
      video.inFrame = 60
      video.outFrame = 99
    })
    expect(planAudioClips(s().doc)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 레이어를 지운 뒤
// ---------------------------------------------------------------------------

describe('레이어를 지우면 그것을 가리키던 것도 걷힌다', () => {
  it('프리셋 기록', () => {
    const id = stickerDoc()
    applyPresetToDocument('zoom.pop')
    expect(s().doc.presetRef?.layerId).toBe(id)
    s().removeLayers([id])
    expect(s().doc.presetRef).toBeUndefined()
    s().undo()
    expect(s().doc.presetRef?.layerId).toBe(id)
  })

  it('부모 연결', () => {
    const doc = createEmptyProject()
    doc.assets.push(IMAGE)
    const parent = createImageLayer(IMAGE, 0)
    const child = { ...createImageLayer(IMAGE, 1), parentId: parent.id }
    doc.layers.push(parent, child)
    s().replaceDocument(doc)
    s().removeLayers([parent.id])
    expect(layerOf(child.id).parentId ?? null).toBeNull()
  })

  it('비우고 새로 시작하면 길이 고정과 컷도 남지 않고, 실행취소 한 번에 돌아온다', () => {
    stickerDoc((doc) => {
      doc.timeline.durationFrames = 60
      doc.timeline.durationPinned = true
      doc.cuts = [
        { id: 'cut1', name: '컷 1', frames: 30, crossFrames: 0 },
        { id: 'cut2', name: '컷 2', frames: 30, crossFrames: 0 },
      ]
    })
    s().startFresh()
    expect(s().doc.layers).toHaveLength(0)
    expect(s().doc.timeline.durationPinned).toBeUndefined()
    expect(s().doc.cuts).toBeUndefined()
    s().undo()
    expect(s().doc.layers).toHaveLength(1)
    expect(s().doc.timeline.durationPinned).toBe(true)
    expect(s().doc.cuts).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
// 프리셋과 길이
// ---------------------------------------------------------------------------

describe('영상이 든 문서에 프리셋을 걸어도 길이와 fps 가 그대로다', () => {
  it('길이 고정을 풀어 둔 문서', () => {
    const { imageId } = mediaDoc(120)
    useUiStore.setState({ selectedLayerId: imageId })
    usePresetUiStore.setState({ appliedId: null, strength: 0.5, speed: 1 })
    applyPresetToDocument('zoom.pop')
    expect(s().doc.timeline.durationFrames).toBe(120)
    expect(s().doc.timeline.fps).toBe(30)
  })
})

describe('머무는 구간은 프레임 예산을 움직임과 다투지 않는다', () => {
  it('느린 속도에서 fps 가 내려가지 않고 움직임 길이도 그대로다', () => {
    const id = stickerDoc()
    usePresetUiStore.getState().setSpeed(0.25)
    applyPresetToDocument('zoom.pop')
    // 움직임 0.64초 / 0.25 = 2.56초 = 64프레임. 전체 128 은 상한 120 에서 잘린다.
    expect(s().doc.timeline.fps).toBe(25)
    expect(s().doc.timeline.durationFrames).toBe(120)
    expect(arriveOf(id)).toBe(63)
  })

  it('속도를 되돌리면 길이도 돌아온다', () => {
    const id = stickerDoc()
    applyPresetToDocument('zoom.pop')
    const before = { frames: s().doc.timeline.durationFrames, arrive: arriveOf(id) }
    usePresetUiStore.getState().setSpeed(0.25)
    applyPresetToDocument('zoom.pop')
    usePresetUiStore.getState().setSpeed(1)
    applyPresetToDocument('zoom.pop')
    expect({ frames: s().doc.timeline.durationFrames, arrive: arriveOf(id) }).toEqual(before)
  })
})

describe('머무는 시간 노브', () => {
  it('늘리면 전체 길이만 늘고 움직임은 그대로다', () => {
    const id = stickerDoc()
    applyPresetToDocument('zoom.pop')
    expect(s().doc.timeline.durationFrames).toBe(32)
    const arrive = arriveOf(id)

    s().setPresetRest(75)
    applyPresetToDocument('zoom.pop')
    expect(s().doc.presetRef?.rest).toBe(75)
    expect(s().doc.timeline.durationFrames).toBe(64)
    expect(arriveOf(id)).toBe(arrive)

    s().setPresetRest(0)
    applyPresetToDocument('zoom.pop')
    expect(s().doc.timeline.durationFrames).toBe(16)
    expect(arriveOf(id)).toBe(arrive)
  })

  it('슬라이더를 한 번 눌렀다 떼기만 해도 반영된다', () => {
    // 세기와 속도가 그대로면 "바뀐 것이 없다" 로 보고 재적용을 건너뛰던 자리다.
    stickerDoc()
    applyPresetToDocument('zoom.pop')
    s().setPresetRest(75)
    reapplyAppliedPresetSoon()
    commitMacroNow({ force: true })
    expect(s().doc.timeline.durationFrames).toBe(64)
  })

  it('기본값으로 돌리면 키를 남기지 않는다', () => {
    stickerDoc()
    applyPresetToDocument('zoom.pop')
    s().setPresetRest(70)
    s().setPresetRest(50)
    expect('rest' in s().doc.presetRef!).toBe(false)
  })

  it('다른 등장 프리셋으로 갈아타도 따라가고, 움직임 길이는 그 프리셋 것이다', () => {
    const id = stickerDoc()
    applyPresetToDocument('zoom.pop')
    s().setPresetRest(75)
    applyPresetToDocument('zoom.pop')
    applyPresetToDocument('fade.in')
    expect(s().doc.presetRef?.rest).toBe(75)
    // fade.in 의 움직임은 0.6초 = 15프레임. 머무는 몫이 3/4 이면 전체는 60프레임이다.
    expect(s().doc.timeline.durationFrames).toBe(60)
    expect(arriveOf(id)).toBe(14)
  })

  it('저장했다 열어도 남는다', () => {
    stickerDoc()
    applyPresetToDocument('zoom.pop')
    s().setPresetRest(70)
    const reopened = migrateProject(JSON.parse(JSON.stringify(s().doc))).doc
    expect(reopened.presetRef?.rest).toBe(70)
  })

  it('직접 넣은 길이는 옛 문서에서도 전체 길이로 읽힌다', () => {
    stickerDoc()
    applyPresetToDocument('zoom.pop')
    const doc = JSON.parse(JSON.stringify(s().doc)) as MotionProject
    delete doc.presetRef!.restBase
    s().replaceDocument(doc)
    s().setDurationFrames(50)
    expect(s().doc.presetRef?.restBase).toBe(true)
    s().setDurationPinned(false)
    applyPresetToDocument('zoom.pop')
    expect(s().doc.timeline.durationFrames).toBe(50)
  })
})

// ---------------------------------------------------------------------------
// 채우기 보정
// ---------------------------------------------------------------------------

describe('채우기 보정이 작아지는 모션을 스무 배로 키우지 않는다', () => {
  function fillDoc(): string {
    return stickerDoc((_doc, layer) => {
      layer.fit = 'cover'
      layer.fillsCanvas = true
    })
  }
  const correctionOf = (id: string): number =>
    solveLayerOverscan(s().doc, layerOf(id), 500, 500).correction

  it('0 근처에서 시작하는 등장', () => {
    for (const presetId of ['spin.in', 'zoom.pop']) {
      const id = fillDoc()
      usePresetUiStore.setState({ strength: 1 })
      applyPresetToDocument(presetId)
      expect(correctionOf(id), presetId).toBeLessThan(3)
    }
  })

  it('화면 밖으로 나가는 모션', () => {
    const id = fillDoc()
    applyPresetToDocument('flip3d.cardIn')
    expect(layerOf(id).motionExitsFrame).toBe(true)
    expect(correctionOf(id)).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 이펙트
// ---------------------------------------------------------------------------

describe('px 단위 이펙트 값은 그리는 크기를 따라간다', () => {
  it('절반 크기로 내보내면 반경도 절반이다. 단위 없는 값은 그대로다', () => {
    const def = EFFECT_BY_ID.get('fx.blur')!
    const out = scalePxParams(def, { radius: 8, taps: 24, mix: 1 }, 0.5)
    expect(out).toEqual({ radius: 4, taps: 24, mix: 1 })
  })

  it('같은 크기면 같은 객체를 돌려준다', () => {
    const def = EFFECT_BY_ID.get('fx.blur')!
    const params = { radius: 8, taps: 24, mix: 1 }
    expect(scalePxParams(def, params, 1)).toBe(params)
    expect(scalePxParams(def, params, undefined)).toBe(params)
  })
})
