/**
 * 내보내기에서 영상 레이어의 프레임을 댄다.
 *
 * 미리보기는 브라우저의 영상 요소를 따라가며 그린다 (previewMedia.ts). 파일로
 * 구울 때는 그럴 수 없다. 프레임마다 "정확히 이 시각의 그림" 이어야 하고, 실시간보다
 * 빠르거나 느리게 돌아야 한다. 그래서 프레임마다 직접 디코드한다 (frameSource.ts).
 *
 * 쓰는 법은 두 단계다.
 *
 *   const apply = await frames.prepare(doc, frame)   // 디코드를 기다린다
 *   apply(renderer); renderer.renderFrame(...)        // 같은 틱에서 올리고 그린다
 *
 * 올리기와 그리기 사이에 await 를 두면 안 된다. 미리보기 루프가 같은 렌더러에
 * 자기 프레임을 올려 버린다.
 */

import { layerTimeGate } from '@/core/cuts.ts'
import { mediaSourceSec } from '@/core/media.ts'
import type { Layer, MotionProject } from '@/core/types.ts'
import type { Renderer } from '@/core/renderer/index.ts'
import { mediaStore } from '@/state/mediaStore.ts'

import { openFrameSource, type FrameSource } from './frameSource.ts'

type Uploaded = { image: TexImageSource; width: number; height: number }

/** 이 문서를 구울 때 프레임을 따로 대야 하는가. 보이는 영상 레이어가 하나라도 있으면 그렇다. */
export function needsMediaFrames(doc: MotionProject): boolean {
  return doc.layers.some((l) => l.type === 'video' && l.visible)
}

export class ExportMediaFrames {
  /** 레이어 id -> 공급원. */
  private readonly sources = new Map<string, FrameSource>()

  /**
   * 이 레이어의 공급원. 열지 못하면 던진다.
   *
   * 빈 화면으로 조용히 넘어가지 않는다. 영상이 빠진 파일이 "완료" 로 나오면
   * 사용자는 저장하고 올린 뒤에야 알게 된다.
   */
  private async sourceOf(doc: MotionProject, layer: Layer): Promise<FrameSource> {
    const cached = this.sources.get(layer.id)
    if (cached) return cached
    const asset = layer.assetId ? doc.assets.find((a) => a.id === layer.assetId) : undefined
    const blob = asset ? mediaStore.get(asset.id) : undefined
    let source: FrameSource | null = null
    if (asset && blob) {
      try {
        source = await openFrameSource(asset, blob)
      } catch {
        source = null
      }
    }
    if (!source) {
      throw new Error(
        `"${layer.name}" 영상을 풀지 못해 내보낼 수 없습니다. 이 브라우저가 지원하지 않는 코덱일 수 있습니다. 그 레이어를 숨기면 나머지만 내보냅니다.`,
      )
    }
    this.sources.set(layer.id, source)
    return source
  }

  /**
   * 이 프레임에 필요한 영상 프레임을 전부 디코드한다.
   * 돌려받은 함수를 부르면 그 프레임들이 렌더러에 올라간다.
   */
  async prepare(doc: MotionProject, frame: number): Promise<(renderer: Renderer) => void> {
    const fps = doc.timeline.fps > 0 ? doc.timeline.fps : 25
    const jobs: { layerId: string; frame: Uploaded | null }[] = []

    for (const layer of doc.layers) {
      if (layer.type !== 'video') continue
      const asset = layer.assetId ? doc.assets.find((a) => a.id === layer.assetId) : undefined
      const t =
        layer.visible && asset && layerTimeGate(layer, frame) > 0
          ? mediaSourceSec(layer, frame, fps, asset.durationSec ?? 0)
          : null
      if (t === null) {
        jobs.push({ layerId: layer.id, frame: null })
        continue
      }
      const source = await this.sourceOf(doc, layer)
      jobs.push({ layerId: layer.id, frame: await source.frameAt(t) })
    }

    return (renderer) => {
      for (const job of jobs) {
        if (job.frame) {
          renderer.setVideoFrame(job.layerId, job.frame.image, job.frame.width, job.frame.height)
        } else {
          renderer.clearVideoFrame(job.layerId)
        }
      }
    }
  }

  dispose(): void {
    for (const source of this.sources.values()) source.dispose()
    this.sources.clear()
  }
}
