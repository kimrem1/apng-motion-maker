/**
 * 영상 / 소리 편집의 순수 계산.
 *
 * 지키는 것.
 *   1. 미리보기와 내보내기가 같은 시각을 본다. 영상은 mediaSourceSec, 소리는 planAudioClips
 *      가 정하는데, 둘이 "소스가 있는 구간" 을 같게 봐야 한다.
 *   2. 자른 두 토막은 같은 시계로 돈다. 이음매에서 한 프레임도 튀지 않는다.
 *   3. 영상 원본이 저장 파일에서 제 확장자로 나가고 같은 id 로 돌아온다.
 */

import { unzipSync } from 'fflate'
import { GIFEncoder } from 'gifenc'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  createAudioLayer,
  createEmptyProject,
  createFolderLayer,
  createVideoLayer,
  resetIdCounter,
} from '@/core/factory.ts'
import {
  MEDIA_SAMPLE_BIAS as BIAS,
  foldersVisible,
  hasMediaLayers,
  mediaGainAt,
  mediaGainCurve,
  mediaNaturalFrames,
  mediaRate,
  mediaSourceSec,
  normalizeMediaSpec,
} from '@/core/media.ts'
import type { AssetRef, Layer, MotionProject } from '@/core/types.ts'
import { exportFrames } from '@/export/pipeline.ts'
import { gifFrameIndexAt, readGifDelays } from '@/media/gif.ts'
import { planAudioClips } from '@/media/mixAudio.ts'
import { computePeaks } from '@/media/waveform.ts'
import { assetEntrySuffix, readProjectBundle, serializeProject } from '@/project/format.ts'
import { migrateProject } from '@/project/migrate.ts'
import { useDocumentStore } from '@/state/document.ts'
import { dropRangesAt } from '@/state/rangeActions.ts'
import { buildClipRows, mediaBounds, resolveClipDrag } from '@/ui/timeline/timelineDraw.ts'

const VIDEO: AssetRef = {
  id: 'v1',
  name: 'clip.mp4',
  storeKey: 'v1',
  naturalW: 640,
  naturalH: 360,
  hasAlpha: false,
  kind: 'video',
  mime: 'video/mp4',
  durationSec: 4,
  hasAudio: true,
}

const AUDIO: AssetRef = {
  id: 's1',
  name: 'tone.mp3',
  storeKey: 's1',
  naturalW: 0,
  naturalH: 0,
  hasAlpha: false,
  kind: 'audio',
  mime: 'audio/mpeg',
  durationSec: 6,
}

/** 30fps, 300프레임 문서에 4초 영상을 at 프레임부터 놓는다. */
function videoDoc(at = 0, patch: Partial<Layer> = {}): { doc: MotionProject; layer: Layer } {
  const doc = createEmptyProject()
  doc.timeline.fps = 30
  doc.timeline.durationFrames = 300
  const layer = { ...createVideoLayer(VIDEO, 0, at, 120), ...patch }
  doc.assets = [VIDEO]
  doc.layers = [layer]
  return { doc, layer }
}

beforeEach(() => resetIdCounter())

describe('소스 시각', () => {
  it('프레임 경계에서 살짝 안쪽 시각을 본다', () => {
    const { layer } = videoDoc()
    expect(mediaSourceSec(layer, 0, 30, 4)).toBeCloseTo(BIAS / 30, 9)
    expect(mediaSourceSec(layer, 30, 30, 4)).toBeCloseTo((30 + BIAS) / 30, 9)
  })

  it('옮겨 놓은 영상은 그 자리에서 0초부터 시작한다', () => {
    const { layer } = videoDoc(45)
    expect(mediaSourceSec(layer, 44, 30, 4)).toBeNull()
    expect(mediaSourceSec(layer, 45, 30, 4)).toBeCloseTo(BIAS / 30, 9)
  })

  it('속도를 올리면 소스가 그만큼 빨리 간다', () => {
    const { layer } = videoDoc(0, { media: { volume: 1, rate: 2 } })
    expect(mediaSourceSec(layer, 30, 30, 4)).toBeCloseTo((60 + BIAS) / 30, 9)
    expect(mediaRate(layer)).toBe(2)
  })

  it('어느 속도에서도 소스 프레임의 경계에 떨어지지 않는다', () => {
    // 경계에 떨어지면 미리보기(영상 요소)와 내보내기(디코더)가 서로 다른 프레임을 고른다.
    for (const rate of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]) {
      const { layer } = videoDoc(0, { media: { volume: 1, rate, loop: true } })
      for (let f = 0; f < 240; f += 1) {
        const inFrames = mediaSourceSec(layer, f, 30, 1000)! * 30
        const frac = inFrames - Math.floor(inFrames)
        expect(frac).toBeGreaterThan(0.05)
        expect(frac).toBeLessThan(0.95)
      }
    }
  })

  it('끝을 지나면 없다. 반복을 켜면 처음으로 돌아온다', () => {
    const { layer } = videoDoc()
    expect(mediaSourceSec(layer, 120, 30, 4)).toBeNull()
    const looped = { ...layer, media: { volume: 1, loop: true } }
    expect(mediaSourceSec(looped, 120, 30, 4)).toBeCloseTo(BIAS / 30, 6)
  })

  it('원래 속도로 다 틀었을 때의 프레임 수', () => {
    expect(mediaNaturalFrames(4, 30)).toBe(120)
    expect(mediaNaturalFrames(4, 30, 2)).toBe(60)
    expect(mediaNaturalFrames(0, 30)).toBe(1)
    expect(mediaNaturalFrames(Number.NaN, 30)).toBe(1)
  })
})

describe('소리 크기', () => {
  const layer = (media: Layer['media']): Layer =>
    ({ ...createAudioLayer(AUDIO, 0, 10, 100), media }) as Layer

  it('구간 밖과 숨긴 레이어와 음소거는 무음이다', () => {
    const l = layer({ volume: 1 })
    expect(mediaGainAt(l, 9, 300)).toBe(0)
    expect(mediaGainAt(l, 110, 300)).toBe(0)
    expect(mediaGainAt(l, 50, 300)).toBe(1)
    expect(mediaGainAt({ ...l, visible: false }, 50, 300)).toBe(0)
    expect(mediaGainAt(layer({ volume: 1, muted: true }), 50, 300)).toBe(0)
  })

  it('페이드는 구간의 양 끝에서 선형으로 오르내린다', () => {
    const l = layer({ volume: 1, fadeIn: 10, fadeOut: 10 })
    expect(mediaGainAt(l, 10, 300)).toBe(0)
    expect(mediaGainAt(l, 15, 300)).toBeCloseTo(0.5, 9)
    expect(mediaGainAt(l, 20, 300)).toBe(1)
    expect(mediaGainAt(l, 105, 300)).toBeCloseTo(0.5, 9)
  })

  it('이상한 값은 기본으로 돌아온다', () => {
    expect(normalizeMediaSpec(null)).toEqual({ volume: 1 })
    expect(normalizeMediaSpec({ volume: Number.NaN }).volume).toBe(1)
    expect(normalizeMediaSpec({ volume: 1, rate: 1, muted: false, loop: false })).toEqual({ volume: 1 })
  })
})

describe('소리 섞기 계획', () => {
  it('영상의 소리는 영상이 놓인 자리에서 시작한다', () => {
    const { doc } = videoDoc(45)
    const [plan] = planAudioClips(doc)
    expect(plan).toMatchObject({ assetId: 'v1', when: 1.5, offset: 0, rate: 1, loop: false })
    expect(plan!.duration).toBeCloseTo(4, 9)
  })

  it('앞을 다듬으면 그만큼 원본의 뒤쪽부터 튼다', () => {
    const { doc, layer } = videoDoc(0)
    layer.inFrame = 30
    const [plan] = planAudioClips(doc)
    expect(plan!.when).toBe(1)
    expect(plan!.offset).toBe(1)
    expect(plan!.duration).toBeCloseTo(3, 9)
  })

  it('소리가 나는 프레임은 영상이 그려지는 프레임과 같다', () => {
    // 구간을 원본보다 길게 늘여 놓아도 원본이 끝난 뒤에는 둘 다 없다.
    const { doc, layer } = videoDoc(10, { media: { volume: 1, rate: 1.5 } })
    layer.outFrame = 299
    const [plan] = planAudioClips(doc)
    const first = Math.round(plan!.when * 30)
    const last = first + Math.round(plan!.duration * 30) - 1
    expect(mediaSourceSec(layer, first - 1, 30, 4)).toBeNull()
    expect(mediaSourceSec(layer, first, 30, 4)).not.toBeNull()
    expect(mediaSourceSec(layer, last, 30, 4)).not.toBeNull()
    expect(mediaSourceSec(layer, last + 1, 30, 4)).toBeNull()
  })

  it('숨긴 레이어와 음소거와 소리 없는 영상은 섞지 않는다', () => {
    expect(planAudioClips(videoDoc(0, { visible: false }).doc)).toEqual([])
    expect(planAudioClips(videoDoc(0, { media: { volume: 1, muted: true } }).doc)).toEqual([])
    const { doc } = videoDoc()
    doc.assets = [{ ...VIDEO, hasAudio: false }]
    expect(planAudioClips(doc)).toEqual([])
  })

  it('영상이 있는 문서인지 안다', () => {
    expect(hasMediaLayers(videoDoc().doc)).toBe(true)
    expect(hasMediaLayers(createEmptyProject())).toBe(false)
  })
})

describe('자르기', () => {
  it('두 토막이 같은 시계로 돈다', () => {
    const { doc, layer } = videoDoc(20)
    useDocumentStore.getState().replaceDocument(doc)
    const { layerIds } = useDocumentStore.getState().splitLayersAt([layer.id], 60)
    expect(layerIds).toHaveLength(1)

    const after = useDocumentStore.getState().doc
    const head = after.layers.find((l) => l.id === layer.id)!
    const tail = after.layers.find((l) => l.id === layerIds[0])!
    expect([head.inFrame, head.outFrame]).toEqual([20, 59])
    expect([tail.inFrame, tail.outFrame]).toEqual([60, 139])
    // 이음매의 앞뒤 프레임이 원본에서도 이웃한 프레임이다.
    const a = mediaSourceSec(head, 59, 30, 4)!
    const b = mediaSourceSec(tail, 60, 30, 4)!
    expect(b - a).toBeCloseTo(1 / 30, 9)
  })

  it('구간 밖에서는 자르지 않는다', () => {
    const { doc, layer } = videoDoc(20)
    useDocumentStore.getState().replaceDocument(doc)
    expect(useDocumentStore.getState().splitLayersAt([layer.id], 5).layerIds).toEqual([])
    expect(useDocumentStore.getState().doc.layers).toHaveLength(1)
  })
})

describe('타임라인에서 다듬기', () => {
  it('원본의 범위를 안다', () => {
    const { doc, layer } = videoDoc(20)
    expect(mediaBounds(layer, doc.assets, 30)).toEqual({ srcStart: 20, srcEnd: 139 })
    // 반복을 켜면 끝이 없다.
    const looped = { ...layer, media: { volume: 1, loop: true } }
    expect(mediaBounds(looped, doc.assets, 30)).toEqual({ srcStart: 20 })
  })

  it('원본보다 앞이나 뒤로는 늘어나지 않는다', () => {
    const { doc, layer } = videoDoc(20)
    layer.inFrame = 40
    layer.outFrame = 100
    const row = buildClipRows([{ layer, depth: 0 }] as never, 300, { assets: doc.assets, fps: 30 })[0]!
    expect([row.srcStart, row.srcEnd]).toEqual([20, 139])
    const left = resolveClipDrag('start', [row], -100, 299)
    expect(left[0]!.inFrame).toBe(20)
    const right = resolveClipDrag('end', [row], 500, 299)
    expect(right[0]!.outFrame).toBe(139)
  })
})

describe('파형', () => {
  it('칸마다 가장 큰 진폭을 고른다', () => {
    const data = new Float32Array(400)
    data[10] = 0.5
    data[250] = -0.9
    const peaks = computePeaks([data], 100, 1)
    expect(Array.from(peaks)).toEqual([0.5, 0, expect.closeTo(0.9, 5), 0])
  })

  it('빈 소리는 빈 배열이다', () => {
    expect(computePeaks([], 8000).length).toBe(0)
  })
})

describe('GIF 시간표', () => {
  function gif(delaysMs: number[]): Uint8Array {
    const enc = GIFEncoder()
    const palette = [
      [0, 0, 0],
      [255, 255, 255],
    ]
    for (const delay of delaysMs) {
      enc.writeFrame(new Uint8Array(4), 2, 2, { palette, delay })
    }
    enc.finish()
    return enc.bytes()
  }

  it('프레임마다의 지연을 읽는다', () => {
    const timing = readGifDelays(gif([100, 200, 50]))!
    expect(timing.width).toBe(2)
    expect(timing.height).toBe(2)
    expect(timing.delays).toHaveLength(3)
    expect(timing.durationSec).toBeCloseTo(0.35, 6)
    expect(timing.starts.map((s) => Math.round(s * 1000))).toEqual([0, 100, 300])
  })

  it('너무 짧은 지연은 브라우저처럼 0.1초로 본다', () => {
    const timing = readGifDelays(gif([10, 100]))!
    expect(timing.delays[0]).toBeCloseTo(0.1, 6)
  })

  it('시각으로 프레임을 찾는다', () => {
    const timing = readGifDelays(gif([100, 200, 50]))!
    expect(gifFrameIndexAt(timing, -1)).toBe(0)
    expect(gifFrameIndexAt(timing, 0.05)).toBe(0)
    expect(gifFrameIndexAt(timing, 0.1)).toBe(1)
    expect(gifFrameIndexAt(timing, 0.29)).toBe(1)
    expect(gifFrameIndexAt(timing, 0.31)).toBe(2)
    expect(gifFrameIndexAt(timing, 99)).toBe(2)
  })

  it('GIF 가 아니면 null 이다', () => {
    expect(readGifDelays(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBeNull()
  })
})

describe('저장 파일 안의 이름', () => {
  it('영상과 소리는 제 확장자로 나간다', () => {
    expect(assetEntrySuffix(VIDEO)).toBe('.mp4')
    expect(assetEntrySuffix(AUDIO)).toBe('.mp3')
    expect(assetEntrySuffix({ kind: 'video', mime: 'video/webm; codecs=vp9' })).toBe('.webm')
    expect(assetEntrySuffix(undefined)).toBe('.png')
  })

  it('영상 원본이 저장 파일을 왕복해 같은 id 와 바이트로 돌아온다', () => {
    const { doc } = videoDoc()
    doc.assets = [VIDEO, AUDIO]
    const bytes = serializeProject({
      doc,
      assets: new Map([
        ['v1', new Uint8Array([1, 2, 3, 4])],
        ['s1', new Uint8Array([9, 8, 7])],
      ]),
    })
    // 압축 파일 안의 이름에 제 확장자가 붙는다. 풀어서 다른 프로그램으로 열 수 있다.
    expect(Object.keys(unzipSync(bytes)).sort()).toEqual(
      expect.arrayContaining(['assets/s1.mp3', 'assets/v1.mp4']),
    )
    const back = readProjectBundle(bytes)
    expect(back.warnings).toEqual([])
    expect(Array.from(back.bundle.assets.get('v1')!)).toEqual([1, 2, 3, 4])
    expect(Array.from(back.bundle.assets.get('s1')!)).toEqual([9, 8, 7])
    expect(back.bundle.doc.assets.map((a) => [a.id, a.kind, a.mime])).toEqual([
      ['v1', 'video', 'video/mp4'],
      ['s1', 'audio', 'audio/mpeg'],
    ])
  })
})

describe('fps 를 바꿀 때', () => {
  it('영상이 든 문서는 초 단위의 자리를 지킨다', () => {
    const { doc, layer } = videoDoc(30)
    layer.media = { volume: 1, fadeIn: 15 }
    useDocumentStore.getState().replaceDocument(doc)
    useDocumentStore.getState().setFps(60)

    const after = useDocumentStore.getState().doc
    const moved = after.layers[0]!
    expect(after.timeline.fps).toBe(60)
    expect(after.timeline.durationFrames).toBe(600)
    // 1초에서 시작해 4초 동안. 프레임 수만 두 배가 된다.
    expect([moved.inFrame, moved.outFrame, moved.timeOffset]).toEqual([60, 299, 60])
    expect(moved.media?.fadeIn).toBe(30)
    expect(mediaSourceSec(moved, 60, 60, 4)).toBeCloseTo(BIAS / 60, 9)
    expect(mediaSourceSec(moved, 299, 60, 4)).toBeLessThan(4)
    expect(mediaSourceSec(moved, 300, 60, 4)).toBeNull()
  })

  it('영상이 없는 문서는 프레임 수를 그대로 둔다', () => {
    const doc = createEmptyProject()
    doc.timeline.fps = 30
    doc.timeline.durationFrames = 90
    useDocumentStore.getState().replaceDocument(doc)
    useDocumentStore.getState().setFps(60)
    expect(useDocumentStore.getState().doc.timeline.durationFrames).toBe(90)
  })
})

describe('클립을 끝 너머로 옮기면', () => {
  it('영상 문서는 그만큼 길어진다', () => {
    const { doc, layer } = videoDoc(0)
    useDocumentStore.getState().replaceDocument(doc)
    useDocumentStore
      .getState()
      .setLayerRanges([{ layerId: layer.id, inFrame: 250, outFrame: 369, shift: 250 }], '구간 변경')
    const after = useDocumentStore.getState().doc
    expect(after.timeline.durationFrames).toBe(370)
    expect([after.layers[0]!.inFrame, after.layers[0]!.outFrame]).toEqual([250, 369])
    expect(after.layers[0]!.timeOffset).toBe(250)
  })

  it('영상이 없는 문서는 끝에서 멈춘다', () => {
    const doc = createEmptyProject()
    doc.timeline.durationFrames = 60
    useDocumentStore.getState().replaceDocument(doc)
    const { layerId } = useDocumentStore.getState().addShape({
      name: '네모',
      shape: { kind: 'rect' } as never,
    })
    useDocumentStore
      .getState()
      .setLayerRanges([{ layerId, inFrame: 50, outFrame: 200 }], '구간 변경')
    const after = useDocumentStore.getState().doc
    expect(after.timeline.durationFrames).toBe(60)
    expect(after.layers[0]!.outFrame).toBe(59)
  })
})

describe('소리 크기 곡선', () => {
  it('미리보기의 식을 프레임마다 그대로 옮긴다', () => {
    const { doc, layer } = videoDoc(0, { media: { volume: 1, fadeIn: 30, fadeOut: 30 } })
    const curve = mediaGainCurve(layer, 0, 119, doc.timeline.durationFrames)
    expect(curve).toHaveLength(121)
    for (const f of [0, 15, 30, 60, 100, 119]) {
      expect(curve[f]).toBeCloseTo(mediaGainAt(layer, f, doc.timeline.durationFrames), 9)
    }
    // 마지막 점은 끝 프레임이 끝나는 자리다. 다 꺼져 있다.
    expect(curve[120]).toBe(0)
  })

  it('켜기와 끄기가 겹치면 둘을 곱한 크기까지만 올라간다', () => {
    // 2초 클립에 켜기 1.5초, 끄기 1.5초. 따로 그리면 1 까지 올라가지만 들리는 것은 곱이다.
    const { doc, layer } = videoDoc(0, { outFrame: 59, media: { volume: 1, fadeIn: 45, fadeOut: 45 } })
    const plan = planAudioClips(doc)[0]!
    expect(Math.max(...plan.gains)).toBeLessThan(0.5)
    expect(Math.max(...plan.gains)).toBeCloseTo(
      Math.max(...Array.from({ length: 60 }, (_, f) => mediaGainAt(layer, f, 300))),
      9,
    )
  })

  it('문서 끝을 넘는 클립은 문서 끝에서 다 꺼진다', () => {
    const { doc, layer } = videoDoc(0, { media: { volume: 1, fadeOut: 30 } })
    doc.timeline.durationFrames = 60
    // 끄기는 들리는 구간의 끝에 붙는다. 미리보기와 파일이 같은 자리에서 줄어든다.
    expect(mediaGainAt(layer, 29, 60)).toBe(1)
    expect(mediaGainAt(layer, 45, 60)).toBeCloseTo(0.5, 9)
    const plan = planAudioClips(doc)[0]!
    expect(plan.gains[45]).toBeCloseTo(0.5, 9)
  })

  it('폴더의 눈을 끄면 안의 소리도 섞지 않는다', () => {
    const { doc, layer } = videoDoc()
    const folder = createFolderLayer('폴더', 1)
    layer.folderId = folder.id
    doc.layers = [layer, folder]
    expect(planAudioClips(doc)).toHaveLength(1)
    expect(foldersVisible(doc.layers, layer)).toBe(true)
    folder.visible = false
    expect(foldersVisible(doc.layers, layer)).toBe(false)
    expect(planAudioClips(doc)).toHaveLength(0)
  })
})

describe('통째로 옮기는 다른 길', () => {
  it('타임라인에 끌어다 놓아도 영상의 내용이 따라온다', () => {
    const { doc, layer } = videoDoc(0)
    useDocumentStore.getState().replaceDocument(doc)
    dropRangesAt([layer.id], 90)
    const moved = useDocumentStore.getState().doc.layers[0]!
    expect([moved.inFrame, moved.outFrame, moved.timeOffset]).toEqual([90, 209, 90])
    expect(mediaSourceSec(moved, 90, 30, 4)).toBeCloseTo(BIAS / 30, 9)
  })
})

describe('끌었다가 되돌아오면', () => {
  it('문서 길이도 끌기 전으로 돌아온다', () => {
    const { doc, layer } = videoDoc(0)
    const store = useDocumentStore.getState()
    store.replaceDocument(doc)
    const opts = { coalesceKey: 'drag', baseDuration: 300 }
    store.setLayerRanges([{ layerId: layer.id, inFrame: 600, outFrame: 719, shift: 600 }], '구간 변경', opts)
    expect(useDocumentStore.getState().doc.timeline.durationFrames).toBe(720)
    store.setLayerRanges([{ layerId: layer.id, inFrame: 0, outFrame: 119, shift: -600 }], '구간 변경', opts)
    const after = useDocumentStore.getState().doc
    expect(after.timeline.durationFrames).toBe(300)
    expect(after.layers[0]!.timeOffset ?? 0).toBe(0)
  })
})

describe('속도를 느리게 하면', () => {
  it('문서가 늘어나고, 되돌리면 클립이 원래 길이로 돌아온다', () => {
    const { doc, layer } = videoDoc(0)
    doc.timeline.durationFrames = 120
    const store = useDocumentStore.getState()
    store.replaceDocument(doc)
    store.setMediaSpec(layer.id, { rate: 0.5 })
    let after = useDocumentStore.getState().doc
    expect(after.layers[0]!.outFrame).toBe(239)
    expect(after.timeline.durationFrames).toBe(240)
    store.setMediaSpec(layer.id, { rate: 1 })
    after = useDocumentStore.getState().doc
    expect([after.layers[0]!.inFrame, after.layers[0]!.outFrame]).toEqual([0, 119])
  })
})

describe('속도를 올렸다 되돌리면', () => {
  it('반올림으로 클립이 원본보다 길어지지 않는다', () => {
    // 91프레임짜리 원본. 2배에서 46프레임이 되고, 되돌리면 92 가 아니라 91 이어야 한다.
    const asset: AssetRef = { ...VIDEO, durationSec: 91 / 30 }
    const doc = createEmptyProject()
    doc.timeline.fps = 30
    doc.timeline.durationFrames = 91
    const layer = createVideoLayer(asset, 0, 0, 91)
    doc.assets = [asset]
    doc.layers = [layer]
    const store = useDocumentStore.getState()
    store.replaceDocument(doc)
    store.setMediaSpec(layer.id, { rate: 2 })
    store.setMediaSpec(layer.id, { rate: 1 })
    const after = useDocumentStore.getState().doc
    expect([after.layers[0]!.inFrame, after.layers[0]!.outFrame]).toEqual([0, 90])
    expect(after.timeline.durationFrames).toBe(91)
    expect(mediaSourceSec(after.layers[0]!, 90, 30, asset.durationSec!)).not.toBeNull()
  })
})

describe('fps 를 올릴 때', () => {
  it('영상의 끝에 그릴 것이 없는 프레임이 생기지 않는다', () => {
    const asset: AssetRef = { ...VIDEO, durationSec: 2.96 }
    const doc = createEmptyProject()
    doc.timeline.fps = 12
    const frames = mediaNaturalFrames(asset.durationSec!, 12)
    doc.timeline.durationFrames = frames
    const layer = createVideoLayer(asset, 0, 0, frames)
    doc.assets = [asset]
    doc.layers = [layer]
    const store = useDocumentStore.getState()
    store.replaceDocument(doc)
    store.setFps(60)
    const after = useDocumentStore.getState().doc
    const moved = after.layers[0]!
    expect(mediaSourceSec(moved, moved.outFrame!, 60, asset.durationSec!)).not.toBeNull()
  })
})

describe('영상 문서의 왕복', () => {
  it('내보내는 프레임도 미리보기처럼 앞으로만 돈다', () => {
    const { doc } = videoDoc(0)
    doc.timeline.durationFrames = 10
    doc.timeline.loop.mode = 'pingPong'
    expect(exportFrames(doc)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    // 영상이 없으면 왕복 그대로다.
    doc.layers = []
    doc.assets = []
    expect(exportFrames(doc).length).toBeGreaterThan(10)
  })
})

describe('fps 를 바꿀 때 자막', () => {
  it('영상 문서의 다른 레이어도 시계의 시작점이 구간과 함께 간다', () => {
    const { doc } = videoDoc(0)
    const store = useDocumentStore.getState()
    store.replaceDocument(doc)
    const { layerId } = store.addShape({ name: '네모', shape: { kind: 'rect' } as never })
    store.setLayerRanges([{ layerId, inFrame: 150, outFrame: 209, shift: 150 }], '구간 변경')
    store.setFps(60)
    const moved = useDocumentStore.getState().doc.layers.find((l) => l.id === layerId)!
    expect([moved.inFrame, moved.outFrame, moved.timeOffset]).toEqual([300, 419, 300])
  })

  it('다시 잰 길이가 상한을 넘으면 바꾸지 않는다', () => {
    const { doc } = videoDoc(0)
    doc.timeline.fps = 10
    doc.timeline.durationFrames = 36000
    const store = useDocumentStore.getState()
    store.replaceDocument(doc)
    store.setFps(60)
    const after = useDocumentStore.getState().doc
    expect(after.timeline.fps).toBe(10)
    expect(after.timeline.durationFrames).toBe(36000)
  })
})

describe('컷이 있는 영상 문서', () => {
  it('다시 열어도 길이가 컷 합계로 줄지 않는다', () => {
    const { doc } = videoDoc(0)
    doc.cuts = [
      { id: 'c1', name: '컷 1', frames: 30 },
      { id: 'c2', name: '컷 2', frames: 30 },
    ] as never
    const reopened = migrateProject(JSON.parse(JSON.stringify(doc))).doc
    expect(reopened.timeline.durationFrames).toBe(300)
    // 영상이 없으면 예전처럼 컷 합계가 정본이다.
    const plain = JSON.parse(JSON.stringify(doc))
    plain.layers = []
    plain.assets = []
    expect(migrateProject(plain).doc.timeline.durationFrames).toBe(60)
  })
})
