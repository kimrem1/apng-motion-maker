/**
 * 영상 / 소리 레이어의 시간과 소리 크기.
 *
 * 순수 함수만 있다. 미리보기(HTML 미디어 요소)와 내보내기(프레임 단위 디코드,
 * 오프라인 믹스)가 같은 식을 쓰게 하려고 한곳에 모았다. 두 경로가 따로 계산하면
 * "미리보기에서는 맞았는데 파일에서는 한 프레임 밀린다" 가 생긴다.
 *
 * 시간의 약속 (core/clock.ts 와 같다)
 *   소스의 0초는 레이어의 timeOffset 프레임에 놓인다.
 *   구간(inFrame / outFrame)은 보이고 들리는 범위만 정한다.
 */

import {
  MEDIA_RATE_MAX,
  MEDIA_RATE_MIN,
  MEDIA_VOLUME_MAX,
  type AssetRef,
  type Layer,
  type MediaSpec,
} from './types.ts'

import { folderChain } from './group.ts'
import { layerTimeGate } from './cuts.ts'

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

export const DEFAULT_MEDIA_SPEC: MediaSpec = { volume: 1 }

/**
 * 값 규칙은 여기 한 곳에만 있다. 저장 파일을 읽을 때도 인스펙터가 값을 넣을 때도
 * 이 함수를 지난다. 기본값과 같은 선택 필드는 키를 만들지 않는다 (JSON 왕복 결정론).
 */
export function normalizeMediaSpec(raw: Partial<MediaSpec> | null | undefined): MediaSpec {
  const r = raw ?? {}
  const out: MediaSpec = {
    volume:
      typeof r.volume === 'number' && Number.isFinite(r.volume)
        ? clamp(r.volume, 0, MEDIA_VOLUME_MAX)
        : 1,
  }
  if (r.muted === true) out.muted = true
  if (typeof r.rate === 'number' && Number.isFinite(r.rate)) {
    const rate = clamp(r.rate, MEDIA_RATE_MIN, MEDIA_RATE_MAX)
    if (Math.abs(rate - 1) > 1e-6) out.rate = rate
  }
  if (r.loop === true) out.loop = true
  if (typeof r.fadeIn === 'number' && r.fadeIn > 0) out.fadeIn = Math.round(r.fadeIn)
  if (typeof r.fadeOut === 'number' && r.fadeOut > 0) out.fadeOut = Math.round(r.fadeOut)
  return out
}

export function isVideoLayer(layer: Pick<Layer, 'type'>): boolean {
  return layer.type === 'video'
}

export function isAudioLayer(layer: Pick<Layer, 'type'>): boolean {
  return layer.type === 'audio'
}

export function isMediaLayer(layer: Pick<Layer, 'type'>): boolean {
  return layer.type === 'video' || layer.type === 'audio'
}

export function isMediaAsset(asset: Pick<AssetRef, 'kind'> | undefined): boolean {
  return asset?.kind === 'video' || asset?.kind === 'audio'
}

/** 문서에 영상이나 소리 레이어가 하나라도 있는가. 영상 편집 문서인지 가르는 기준이다. */
export function hasMediaLayers(doc: { layers: readonly Pick<Layer, 'type'>[] }): boolean {
  return doc.layers.some(isMediaLayer)
}

export function mediaRate(layer: Pick<Layer, 'media'>): number {
  const rate = layer.media?.rate
  return typeof rate === 'number' && rate > 0 ? clamp(rate, MEDIA_RATE_MIN, MEDIA_RATE_MAX) : 1
}

/** 이 소스를 원래 속도로 다 틀면 문서의 몇 프레임인가. 언제나 1 이상이다. */
export function mediaNaturalFrames(durationSec: number, fps: number, rate = 1): number {
  const sec = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0
  return Math.max(1, Math.round((sec * (fps > 0 ? fps : 25)) / (rate > 0 ? rate : 1)))
}

type TimedMedia = Pick<Layer, 'timeOffset' | 'media'>

/** 소스 시각을 물을 때 프레임 경계에서 안쪽으로 들어가는 양(프레임). mediaSourceSec 참조. */
export const MEDIA_SAMPLE_BIAS = 0.125

/**
 * 문서 프레임에서 소스의 몇 초를 보여야 하는가.
 *
 * null 은 "소스가 없는 자리" 다. 소스 시작 전이거나, 반복을 끈 채 끝을 지났다.
 * 그 자리에서 영상은 아무것도 그리지 않고 소리는 나지 않는다.
 *
 * 프레임 경계에서 살짝(1/8 프레임) 안쪽 시각을 쓴다. 30fps 영상을 30fps 문서에 놓았을 때
 * 경계 시각을 그대로 물으면 부동소수 오차로 앞 프레임이 잡힌다.
 *
 * 한가운데(1/2)를 쓰지 않는 이유는 속도다. 2배속이면 반 프레임이 소스의 한 프레임이
 * 되어 다시 경계에 떨어지고, 미리보기와 내보내기가 서로 다른 프레임을 고른다.
 * 고를 수 있는 속도는 전부 1/4 의 배수라서 1/8 을 더하면 어느 속도에서도 경계를 피한다.
 */
export function mediaSourceSec(
  layer: TimedMedia,
  frame: number,
  fps: number,
  durationSec: number,
): number | null {
  const safeFps = fps > 0 ? fps : 25
  const offset = typeof layer.timeOffset === 'number' ? layer.timeOffset : 0
  const local = frame - offset
  if (local < 0) return null
  const t = (local * mediaRate(layer) + MEDIA_SAMPLE_BIAS) / safeFps
  if (!(durationSec > 0)) return t
  if (t < durationSec) return t
  if (layer.media?.loop === true) return t % durationSec
  return null
}

type GainLayer = Pick<Layer, 'media' | 'inFrame' | 'outFrame' | 'visible'>

/**
 * 이 프레임에서의 소리 크기. 0 이면 무음이다.
 *
 * 크기 x 서서히 커지기 x 서서히 작아지기. 구간 밖은 0 이다. 레이어를 숨겨도
 * 소리가 꺼진다. 눈 아이콘을 껐는데 소리만 남으면 어디서 나는 소리인지 찾을 수 없다.
 */
export function mediaGainAt(layer: GainLayer, frame: number, docDurationFrames: number): number {
  const spec = layer.media
  if (!spec || spec.muted === true || layer.visible === false) return 0
  const { start, end } = gainRange(layer, docDurationFrames)
  if (frame < start || frame > end) return 0
  return gainFormula(spec, frame, start, end)
}

/** 소리가 나는 구간. 문서 끝을 넘는 구간은 문서 끝에서 끊긴다 (내보낸 파일이 거기서 끝난다). */
function gainRange(layer: GainLayer, docDurationFrames: number): { start: number; end: number } {
  const last = Math.max(0, docDurationFrames - 1)
  const start = typeof layer.inFrame === 'number' ? Math.round(layer.inFrame) : 0
  const end = typeof layer.outFrame === 'number' ? Math.min(last, Math.round(layer.outFrame)) : last
  return { start, end }
}

/** 구간 안에서의 크기. 구간 밖인지는 보지 않는다. */
function gainFormula(spec: MediaSpec, frame: number, start: number, end: number): number {
  let gain = clamp(spec.volume, 0, MEDIA_VOLUME_MAX)
  const fadeIn = spec.fadeIn && spec.fadeIn > 0 ? spec.fadeIn : 0
  if (fadeIn > 0) gain *= clamp((frame - start) / fadeIn, 0, 1)
  const fadeOut = spec.fadeOut && spec.fadeOut > 0 ? spec.fadeOut : 0
  if (fadeOut > 0) gain *= clamp((end + 1 - frame) / fadeOut, 0, 1)
  return gain
}

/**
 * first 프레임부터 last 프레임의 **끝**까지의 소리 크기. 점은 (last - first + 2)개다.
 *
 * 내보내기가 이 곡선을 그대로 쓴다 (media/mixAudio.ts). 페이드 식을 두 곳에 따로 두면
 * 페이드가 클립보다 길거나 켜기와 끄기가 겹칠 때 들은 소리와 파일의 소리가 달라진다.
 */
export function mediaGainCurve(
  layer: GainLayer,
  first: number,
  last: number,
  docDurationFrames: number,
): number[] {
  const spec = layer.media
  const n = Math.max(0, last - first + 1)
  if (!spec || spec.muted === true || layer.visible === false) return new Array(n + 1).fill(0)
  const { start, end } = gainRange(layer, docDurationFrames)
  const out: number[] = []
  for (let k = 0; k <= n; k += 1) out.push(gainFormula(spec, first + k, start, end))
  return out
}

/**
 * 담긴 폴더가 전부 보이는가.
 *
 * 폴더의 눈을 끄면 안의 영상은 화면에서 사라진다. 소리도 같이 꺼져야 한다.
 * 미리보기와 내보내기가 같은 판정을 쓴다.
 */
export function foldersVisible(layers: readonly Layer[], layer: Layer, frame?: number): boolean {
  return folderChain(layers, layer).every(
    // 폴더에 구간이 있으면 그 밖에서는 안의 그림이 사라진다 (core/evaluate.ts). 소리도 같다.
    (folder) => folder.visible && (frame === undefined || layerTimeGate(folder, frame) > 0),
  )
}

/** 영상 / 소리 레이어의 원본이 차지하는 문서 프레임. 그 외 레이어는 null. */
export function mediaBounds(
  layer: Layer,
  assets: readonly AssetRef[],
  fps: number,
): { srcStart: number; srcEnd?: number } | null {
  if (!isMediaLayer(layer)) return null
  const asset = layer.assetId ? assets.find((a) => a.id === layer.assetId) : undefined
  const srcStart = Math.round(layer.timeOffset ?? 0)
  if (!asset || !(asset.durationSec && asset.durationSec > 0) || layer.media?.loop === true) {
    return { srcStart }
  }
  const frames = mediaNaturalFrames(asset.durationSec, fps, mediaRate(layer))
  return { srcStart, srcEnd: srcStart + frames - 1 }
}
