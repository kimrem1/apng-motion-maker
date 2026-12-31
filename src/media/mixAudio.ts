/**
 * 문서의 소리를 한 줄로 섞는다. 영상 파일로 내보낼 때 쓴다.
 *
 * 미리보기는 미디어 요소가 실시간으로 소리를 낸다. 파일에는 그 소리를 담을 수 없으므로
 * 같은 규칙으로 다시 계산한다. 규칙은 core/media.ts 한 곳에 있다
 * (언제 시작하는가, 원본의 어디를 트는가, 볼륨과 페이드).
 *
 * 속도를 바꾼 소리는 높낮이도 함께 바뀐다. 미리보기도 그렇게 맞춰 두었다
 * (previewMedia.ts 의 preservesPitch). 둘이 다르면 들은 것과 다른 파일이 나온다.
 */

import { layerRange } from '@/core/cuts.ts'
import { folderChain } from '@/core/group.ts'
import { foldersVisible, isMediaLayer, mediaGainCurve, mediaRate } from '@/core/media.ts'
import type { Layer, MotionProject } from '@/core/types.ts'
import { mediaStore } from '@/state/mediaStore.ts'

export const MIX_SAMPLE_RATE = 48000

/** 섞을 소리 한 줄. 순수 계산의 결과다. 테스트가 이것을 본다. */
export interface AudioClipPlan {
  layerId: string
  assetId: string
  /** 문서 시각(초). 이때 소리가 시작한다. */
  when: number
  /** 원본의 이 시각(초)부터 튼다. */
  offset: number
  /** 문서 시각으로 이만큼(초) 튼다. */
  duration: number
  rate: number
  loop: boolean
  volume: number
  /**
   * 소리 크기의 곡선. 클립의 처음부터 끝까지 프레임마다 한 점, 끝에 한 점이 더 있다.
   * 미리보기와 같은 식에서 뽑는다 (core/media.ts mediaGainCurve).
   */
  gains: number[]
}

/** 이 레이어가 소리를 내는가. 숨겼거나 음소거면 내지 않는다. */
function isAudible(doc: MotionProject, layer: Layer): boolean {
  if (!isMediaLayer(layer) || !layer.visible) return false
  // 폴더의 눈을 끄면 안의 그림이 사라진다. 소리도 같이 꺼진다.
  if (!foldersVisible(doc.layers, layer)) return false
  if (layer.media?.muted === true) return false
  if (!((layer.media?.volume ?? 1) > 0)) return false
  const asset = layer.assetId ? doc.assets.find((a) => a.id === layer.assetId) : undefined
  if (!asset || !(asset.durationSec && asset.durationSec > 0)) return false
  return asset.kind === 'audio' || asset.hasAudio === true
}

/** 문서에서 섞을 소리의 목록을 만든다. */
export function planAudioClips(doc: MotionProject): AudioClipPlan[] {
  const fps = doc.timeline.fps > 0 ? doc.timeline.fps : 25
  const total = Math.max(1, doc.timeline.durationFrames)
  const plans: AudioClipPlan[] = []

  for (const layer of doc.layers) {
    if (!isAudible(doc, layer)) continue
    const asset = doc.assets.find((a) => a.id === layer.assetId)!
    const sourceSec = asset.durationSec ?? 0
    const rate = mediaRate(layer)
    const loop = layer.media?.loop === true
    // 문서 끝 너머로 밀려난 클립이다. layerRange 가 마지막 프레임으로 접어 주는 바람에
    // 미리보기에서는 안 들리는 소리가 파일의 마지막 프레임에 한 칸 찍혔다.
    if (typeof layer.inFrame === 'number' && layer.inFrame > total - 1) continue
    const range = layerRange(layer, total)
    const origin = Math.round(layer.timeOffset ?? 0)

    // 원본의 0초보다 앞선 구간에는 소리가 없다 (core/media.ts mediaSourceSec 와 같은 규칙).
    let first = Math.max(range.start, origin)
    let last = range.end
    // 담긴 폴더에 구간이 있으면 그 안에서만 들린다 (그림과 같은 규칙).
    for (const folder of folderChain(doc.layers, layer)) {
      if (typeof folder.inFrame === 'number') first = Math.max(first, Math.round(folder.inFrame))
      if (typeof folder.outFrame === 'number') last = Math.min(last, Math.round(folder.outFrame))
    }
    if (!loop) {
      // 원본이 끝난 뒤에도 소리가 없다.
      const lastWithSound = origin + Math.ceil((sourceSec / rate) * fps) - 1
      last = Math.min(last, lastWithSound)
    }
    if (last < first) continue

    let offset = ((first - origin) / fps) * rate
    if (loop && sourceSec > 0) offset %= sourceSec
    plans.push({
      layerId: layer.id,
      assetId: asset.id,
      when: first / fps,
      offset,
      duration: (last - first + 1) / fps,
      rate,
      loop,
      volume: layer.media?.volume ?? 1,
      gains: mediaGainCurve(layer, first, last, total),
    })
  }
  return plans
}

/**
 * 문서의 소리를 섞어 하나의 버퍼로 만든다. 섞을 소리가 없으면 null.
 *
 * @param durationSec 결과물의 길이. 영상 트랙과 같아야 한다.
 */
export async function mixDocumentAudio(
  doc: MotionProject,
  durationSec: number,
  signal?: AbortSignal,
  /** 소리를 풀지 못해 건너뛴 에셋을 알린다. 에셋마다 한 번이다. */
  onSkip?: (assetId: string) => void,
): Promise<AudioBuffer | null> {
  const plans = planAudioClips(doc)
  if (plans.length === 0 || !(durationSec > 0)) return null
  if (typeof OfflineAudioContext === 'undefined') return null

  const ctx = new OfflineAudioContext(2, Math.ceil(durationSec * MIX_SAMPLE_RATE), MIX_SAMPLE_RATE)

  // 같은 파일을 여러 레이어가 쓰면(자른 토막들) 한 번만 디코드한다.
  const decoded = new Map<string, AudioBuffer | null>()
  let scheduled = 0

  for (const plan of plans) {
    if (signal?.aborted) return null
    let buffer = decoded.get(plan.assetId)
    if (buffer === undefined) {
      const blob = mediaStore.get(plan.assetId)
      try {
        buffer = blob ? await ctx.decodeAudioData(await blob.arrayBuffer()) : null
      } catch {
        // 소리 트랙이 없는 영상이거나 풀 수 없는 코덱이다. 이 줄만 건너뛴다.
        buffer = null
      }
      // 조용히 빠지면 "미리보기에서는 들렸는데 파일은 무음" 이 된다. 부른 쪽에 알린다.
      if (!buffer) onSkip?.(plan.assetId)
      decoded.set(plan.assetId, buffer)
    }
    if (!buffer) continue

    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = plan.rate
    source.loop = plan.loop

    const gain = ctx.createGain()
    const end = plan.when + plan.duration
    const g = gain.gain
    const flat = plan.gains.every((v) => v === plan.gains[0])
    if (flat || plan.gains.length < 2 || !(plan.duration > 0)) {
      g.setValueAtTime(plan.gains[0] ?? plan.volume, plan.when)
    } else {
      // 곡선의 점은 클립 길이에 고르게 놓인다. 프레임마다 한 점이라 미리보기와 같은 모양이다.
      g.setValueCurveAtTime(new Float32Array(plan.gains), plan.when, plan.duration)
    }

    source.connect(gain)
    gain.connect(ctx.destination)
    source.start(plan.when, Math.min(plan.offset, Math.max(0, buffer.duration - 1e-3)))
    source.stop(end)
    scheduled += 1
  }

  if (scheduled === 0) return null
  return await ctx.startRendering()
}
