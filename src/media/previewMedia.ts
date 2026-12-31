/**
 * 미리보기의 영상 / 소리 재생.
 *
 * 렌더 루프(ui/canvas/useRenderer.ts)가 프레임을 그리기 직전에 sync 를 부른다.
 * sync 는 두 가지를 한다.
 *
 *   1. 영상 레이어마다 지금 보여야 할 프레임을 렌더러에 올린다.
 *   2. 미디어 요소를 문서의 재생 상태에 맞춘다 (재생 / 멈춤 / 위치 / 소리 크기).
 *
 * 시계의 주인은 여전히 렌더 루프다 (절대 시간 기준, useRenderer.ts 규칙 1).
 * 미디어 요소는 그 시계를 따라간다. 요소가 스스로 흐르다 어긋나면 위치를 다시 넣는다.
 * 반대로 하면(요소의 시각으로 문서를 민다) 영상이 없는 구간에서 시계가 사라지고,
 * 영상이 둘이면 누구를 따를지 정할 수 없다.
 *
 * 내보내기는 이 파일을 쓰지 않는다. 프레임마다 정확히 디코드한다 (export/mediaFrames.ts).
 */

import { layerTimeGate } from '@/core/cuts.ts'
import { foldersVisible, isMediaLayer, mediaGainAt, mediaRate, mediaSourceSec } from '@/core/media.ts'
import type { AssetRef, CompositionSnapshot, Layer } from '@/core/types.ts'
import type { Renderer } from '@/core/renderer/index.ts'
import { mediaStore } from '@/state/mediaStore.ts'

import { GifFrames, canDecodeGifFrames, readGifDelays } from './gif.ts'

/** 클립이 이만큼(초) 안으로 다가오면 요소를 만들어 둔다. 이 두 배만큼 멀어지면 놓는다. */
const WARM_SEC = 2

/** 재생 중 요소가 이만큼(초) 넘게 어긋나면 위치를 다시 넣는다. */
const DRIFT_VIDEO_SEC = 0.12
/** 소리만 있는 요소는 다시 넣을 때 딸깍 소리가 난다. 더 너그럽게 본다. */
const DRIFT_AUDIO_SEC = 0.25

interface Entry {
  assetId: string
  blob: Blob
  el: HTMLVideoElement | HTMLAudioElement | null
  gain: GainNode | null
  node: MediaElementAudioSourceNode | null
  /** 멈춘 상태에서 마지막으로 찾아가라고 한 시각. 같은 시각을 거듭 넣지 않는다. */
  seekTarget: number
  gif: GifFrames | null
  gifFrame: VideoFrame | null
  gifWanted: number
}

export class PreviewMedia {
  private readonly entries = new Map<string, Entry>()
  private audio: AudioContext | null = null
  private disposed = false

  /**
   * @param onFrameReady 멈춘 상태에서 영상 프레임이 뒤늦게 준비됐을 때 부른다.
   *                     렌더 루프가 한 번 더 그려야 그 프레임이 화면에 나온다.
   */
  constructor(private readonly onFrameReady: () => void) {}

  /** 문서에 영상이나 소리가 없으면 아무 일도 하지 않는다. 그때의 비용은 순회 한 번이다. */
  sync(doc: CompositionSnapshot, frame: number, playing: boolean, renderer: Renderer): void {
    if (this.disposed) return

    let any = false
    for (const layer of doc.layers) {
      if (!isMediaLayer(layer)) continue
      any = true
      const asset = layer.assetId ? doc.assets.find((a) => a.id === layer.assetId) : undefined
      const blob = asset ? mediaStore.get(asset.id) : undefined
      if (!asset || !blob) {
        this.drop(layer.id)
        continue
      }
      /*
       * 재생 헤드 가까이에 있는 클립만 요소를 든다.
       *
       * 영상을 수십 토막으로 자르면 토막마다 요소가 생긴다. 전부 한꺼번에 들면 같은
       * 파일을 토막 수만큼 버퍼링하고, 브라우저가 허용하는 재생기 수를 넘은 토막은
       * 빈 화면이 된다. 가까워지면 만들고 멀어지면 놓는다. 두 거리를 다르게 둬서
       * 경계에서 만들었다 놓았다 하지 않는다.
       */
      const fps = doc.timeline.fps > 0 ? doc.timeline.fps : 25
      const lead = Math.round(fps * WARM_SEC)
      const start = typeof layer.inFrame === 'number' ? layer.inFrame : 0
      const end =
        typeof layer.outFrame === 'number' ? layer.outFrame : doc.timeline.durationFrames - 1
      let gap = frame < start ? start - frame : frame > end ? frame - end : 0
      /*
       * 되풀이 재생에서는 문서 끝 다음이 0프레임이다. 앞쪽 클립은 끝에서 돌아오는
       * 거리로도 잰다. 지난 거리만 보면 문서 끝 무렵에 첫 클립의 요소를 놓았다가
       * 0프레임에서 새로 만들어, 바퀴마다 첫 몇 프레임이 비고 소리가 늦게 붙는다.
       */
      if (frame > end && doc.timeline.loop.mode !== 'once') {
        gap = Math.min(gap, start + doc.timeline.durationFrames - frame)
      }
      if (gap > lead * 2 || (gap > lead && !this.entries.has(layer.id))) {
        if (this.entries.has(layer.id)) {
          this.drop(layer.id)
          renderer.clearVideoFrame(layer.id)
        }
        continue
      }
      const entry = this.ensure(layer, asset, blob)
      this.syncEntry(doc, layer, asset, entry, frame, playing, renderer)
    }

    if (this.entries.size === 0) return
    // 문서에서 사라진 레이어의 요소를 놓는다.
    for (const id of [...this.entries.keys()]) {
      if (!any || !doc.layers.some((l) => l.id === id && isMediaLayer(l))) this.drop(id)
    }
  }

  /** 재생을 멈춘다. 탭을 떠나거나 내보내기를 시작할 때 부른다. */
  pauseAll(): void {
    for (const entry of this.entries.values()) entry.el?.pause()
  }

  dispose(): void {
    this.disposed = true
    for (const id of [...this.entries.keys()]) this.drop(id)
    void this.audio?.close()
    this.audio = null
  }

  // -------------------------------------------------------------------------

  private ensure(layer: Layer, asset: AssetRef, blob: Blob): Entry {
    const existing = this.entries.get(layer.id)
    // 같은 레이어가 다른 파일을 가리키게 됐으면(프로젝트를 새로 열었다) 새로 만든다.
    if (existing && existing.assetId === asset.id && existing.blob === blob) return existing
    if (existing) this.drop(layer.id)

    const entry: Entry = {
      assetId: asset.id,
      blob,
      el: null,
      gain: null,
      node: null,
      seekTarget: Number.NaN,
      gif: null,
      gifFrame: null,
      gifWanted: -1,
    }
    this.entries.set(layer.id, entry)

    if (asset.mime === 'image/gif') {
      void this.openGif(entry, blob)
      return entry
    }

    const url = mediaStore.url(asset.id)
    if (!url) return entry
    const el = document.createElement(layer.type === 'video' ? 'video' : 'audio')
    el.preload = 'auto'
    el.src = url
    if (el instanceof HTMLVideoElement) el.playsInline = true
    // 멈춘 상태에서 찾기가 끝나면 그 프레임을 그리게 한다.
    const ready = (): void => {
      if (!this.disposed) this.onFrameReady()
    }
    el.addEventListener('seeked', ready)
    el.addEventListener('loadeddata', ready)
    entry.el = el
    return entry
  }

  private async openGif(entry: Entry, blob: Blob): Promise<void> {
    if (!canDecodeGifFrames()) return
    try {
      const buffer = await blob.arrayBuffer()
      const timing = readGifDelays(new Uint8Array(buffer))
      if (!timing || this.disposed || !this.owns(entry)) return
      entry.gif = new GifFrames(buffer, timing)
      this.onFrameReady()
    } catch {
      // 풀 수 없는 GIF 다. 그 레이어는 비어 보인다.
    }
  }

  private owns(entry: Entry): boolean {
    for (const e of this.entries.values()) if (e === entry) return true
    return false
  }

  private drop(layerId: string): void {
    const entry = this.entries.get(layerId)
    if (!entry) return
    this.entries.delete(layerId)
    if (entry.el) {
      entry.el.pause()
      entry.el.removeAttribute('src')
      entry.el.load()
    }
    entry.node?.disconnect()
    entry.gain?.disconnect()
    // gifFrame 은 GifFrames 가 들고 있는 캐시다. 여기서 닫지 않는다.
    entry.gif?.dispose()
  }

  /**
   * 소리를 WebAudio 로 보낸다. 요소의 volume 은 1 이 천장이라 "원음보다 크게" 를
   * 만들 수 없다. 컨텍스트는 재생을 처음 시작할 때 만든다. 그보다 먼저 만들면
   * 사용자 조작 없이 만든 컨텍스트라 브라우저가 멈춰 둔다.
   */
  private route(entry: Entry): void {
    if (entry.gain || !entry.el) return
    try {
      this.audio ??= new AudioContext()
      entry.node = this.audio.createMediaElementSource(entry.el)
      entry.gain = this.audio.createGain()
      entry.node.connect(entry.gain)
      entry.gain.connect(this.audio.destination)
    } catch {
      // WebAudio 를 못 쓰는 환경이다. 요소가 직접 소리를 낸다 (크기는 1 이 천장).
      entry.node = null
      entry.gain = null
    }
  }

  private setGain(entry: Entry, gain: number): void {
    if (!entry.el) return
    if (entry.gain) {
      entry.gain.gain.value = gain
      entry.el.volume = 1
      entry.el.muted = false
    } else {
      entry.el.volume = Math.min(1, Math.max(0, gain))
      entry.el.muted = gain <= 0
    }
  }

  private syncEntry(
    doc: CompositionSnapshot,
    layer: Layer,
    asset: AssetRef,
    entry: Entry,
    frame: number,
    playing: boolean,
    renderer: Renderer,
  ): void {
    const fps = doc.timeline.fps > 0 ? doc.timeline.fps : 25
    const total = doc.timeline.durationFrames
    const inRange = layerTimeGate(layer, frame) > 0
    const t = inRange ? mediaSourceSec(layer, frame, fps, asset.durationSec ?? 0) : null

    // ----- GIF -------------------------------------------------------------
    if (asset.mime === 'image/gif') {
      if (t === null || !entry.gif) {
        if (t === null) renderer.clearVideoFrame(layer.id)
        return
      }
      const gif = entry.gif
      if (entry.gifFrame && entry.gifWanted === t) {
        renderer.setVideoFrame(layer.id, entry.gifFrame, gif.timing.width, gif.timing.height)
        return
      }
      // 앞 프레임을 일단 그대로 두고, 풀리는 대로 바꿔 그린다.
      if (entry.gifFrame) {
        try {
          renderer.setVideoFrame(layer.id, entry.gifFrame, gif.timing.width, gif.timing.height)
        } catch {
          // 이미 닫힌 프레임이다. 새 프레임이 올 때까지 그대로 둔다.
        }
      }
      entry.gifWanted = t
      void gif.frameAt(t).then((image) => {
        if (this.disposed || !this.owns(entry) || !image) return
        entry.gifFrame = image
        // 재생 중이면 다음 틱이 어차피 그린다. 멈춰 있을 때만 다시 그리게 한다.
        if (entry.gifWanted === t) this.onFrameReady()
      })
      return
    }

    // ----- 영상 / 소리 요소 ------------------------------------------------
    const el = entry.el
    if (!el) return
    const video = el instanceof HTMLVideoElement ? el : null

    if (t === null) {
      if (!el.paused) el.pause()
      /*
       * 곧 들어설 클립은 첫 프레임을 미리 찾아 둔다. 구간에 들어선 뒤에야 찾기 시작하면
       * 컷마다 화면이 잠깐 비고 소리가 늦게 붙는다.
       */
      const start = typeof layer.inFrame === 'number' ? layer.inFrame : 0
      // 되풀이 재생이면 구간을 지난 뒤에도 다음 바퀴를 위해 첫 프레임으로 돌려 둔다.
      const ahead = frame < start || doc.timeline.loop.mode !== 'once'
      const head = ahead ? mediaSourceSec(layer, start, fps, asset.durationSec ?? 0) : null
      if (head === null) {
        entry.seekTarget = Number.NaN
      } else if (entry.seekTarget !== head && Math.abs(el.currentTime - head) > 1e-3) {
        entry.seekTarget = head
        el.currentTime = head
      }
      if (video) renderer.clearVideoFrame(layer.id)
      return
    }

    const rate = mediaRate(layer)
    if (el.playbackRate !== rate) el.playbackRate = rate
    // 속도를 바꾸면 높낮이도 함께 바뀌게 둔다. 내보낸 파일이 그렇게 나오기 때문이다
    // (mixAudio.ts). 미리보기만 높낮이를 지키면 들은 것과 다른 파일이 나온다.
    if (el.preservesPitch !== false) el.preservesPitch = false
    el.loop = layer.media?.loop === true

    if (playing) {
      this.route(entry)
      if (this.audio && this.audio.state === 'suspended') void this.audio.resume()
      this.setGain(
        entry,
        foldersVisible(doc.layers, layer, frame) ? mediaGainAt(layer, frame, total) : 0,
      )

      const drift = Math.abs(el.currentTime - t)
      const limit = video ? DRIFT_VIDEO_SEC : DRIFT_AUDIO_SEC
      if (el.paused) {
        if (drift > 0.02) el.currentTime = t
        void el.play().catch(() => {
          // 자동 재생이 막혔거나 아직 데이터가 없다. 다음 틱에 다시 시도한다.
        })
      } else if (drift > limit * Math.max(1, rate)) {
        el.currentTime = t
      }
      entry.seekTarget = Number.NaN
    } else {
      if (!el.paused) el.pause()
      /*
       * 멈춰 있을 때는 언제나 정확한 시각으로 찾아간다.
       *
       * "거의 맞으면 그냥 둔다" 는 재생 중에만 쓴다. 재생을 멈춘 순간 요소는 0.1초쯤
       * 어긋나 있을 수 있고, 그대로 두면 화면은 앞 프레임인데 내보낸 파일은 다음
       * 프레임이 된다. 찾기는 프레임을 옮길 때 한 번뿐이라 비싸지 않다.
       */
      if (Math.abs(el.currentTime - t) > 1e-3 && entry.seekTarget !== t) {
        entry.seekTarget = t
        el.currentTime = t
      }
    }

    if (video && video.readyState >= 2 && video.videoWidth > 0) {
      renderer.setVideoFrame(layer.id, video, video.videoWidth, video.videoHeight)
    }
  }
}
