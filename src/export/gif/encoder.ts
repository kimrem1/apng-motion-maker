// GIF 인코더 어댑터. gifenc 1.0.3 위에 양자화 / 디더 / 먹싱을 얹는다.
// window / document / React 를 참조하지 않는다. 워커에서 그대로 돌아야 한다.

import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import type { GifencFormat, GifencPalette, GifencWriteFrameOptions } from 'gifenc'

import { applyBayerDither } from './dither.ts'
import { yieldToHost } from '../yield.ts'

export interface GifFrame {
  /** RGBA8 픽셀. 길이는 width * height * 4. */
  rgba: Uint8Array
  /** 밀리초. GIF 는 1/100초 격자라 인코더가 Math.round(delayMs / 10) 으로 변환한다. */
  delayMs: number
}

export interface GifOptions {
  width: number
  height: number
  /** 0 = 무한 */
  loopCount: number
  maxColors: number // 64 | 128 | 256
  transparent: boolean // 투명 배경 유지 여부
  dither: number // 0 = 끔, 1 = 최대
  /** 팔레트 표본으로 쓸 프레임 수 상한. 생략하면 SAMPLE_FRAME_MAX 다. */
  sampleMax?: number
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

/** 글로벌 팔레트를 만들 때 쓰는 대표 샘플 프레임 수 상한. */
export const SAMPLE_FRAME_MAX = 16

/** 1비트 알파 임계값. 이 값 이하면 완전 투명으로 스냅한다. */
export const ALPHA_THRESHOLD = 127

/** 투명 예약 인덱스. 팔레트 0번을 항상 투명으로 쓴다. */
export const TRANSPARENT_INDEX = 0

/** GIF 컬러 테이블 상한. */
const MAX_PALETTE_COLORS = 256
const MIN_PALETTE_COLORS = 2

/**
 * 원시 RGBA 프레임 목록으로 글로벌 팔레트를 만든다.
 *
 * 프레임 전처리(디더 + 알파 스냅)를 거친 픽셀로 만들어야 팔레트가 실제로
 * 인덱싱될 색 분포와 어긋나지 않는다. encodeGif 와 스트리밍 경로(파이프라인이
 * 대표 프레임만 미리 렌더해 넘기는 쪽)가 같은 함수를 써야 두 경로의 색이 같다.
 */
export function buildPaletteFromFrames(
  sampleFrames: readonly Uint8Array[],
  opts: Pick<GifOptions, 'width' | 'height' | 'maxColors' | 'transparent' | 'dither'>,
): GifencPalette {
  const { width, height, maxColors, transparent, dither } = opts
  const bytesPerFrame = width * height * 4
  const sample = new Uint8Array(sampleFrames.length * bytesPerFrame)
  for (let i = 0; i < sampleFrames.length; i += 1) {
    const rgba = sampleFrames[i]
    if (!rgba) continue
    sample.set(prepareFrame(rgba, width, height, dither, transparent), i * bytesPerFrame)
  }
  return buildGlobalPalette(sample, maxColors, transparent)
}

export interface GifStreamOptions {
  width: number
  height: number
  /** 0 = 무한 */
  loopCount: number
  transparent: boolean
  dither: number
  signal?: AbortSignal
}

/**
 * 프레임 push 형 GIF 인코더. encodeGif 는 이 클래스 위의 래퍼다.
 *
 * gifenc 의 GIFEncoder 는 원래 프레임 단위로 append 하는 구조라 그대로 스트리밍이
 * 된다. 팔레트만 전 구간 대표 샘플이 필요해서 생성자로 받는다 (buildPaletteFromFrames).
 * 스트리밍 경로는 대표 프레임 몇 장만 먼저 렌더해 팔레트를 만들고, 본 렌더에서
 * 프레임을 즉시 여기 넣어 원시 RGBA 를 버린다.
 */
export class GifStreamEncoder {
  private readonly opts: GifStreamOptions
  private readonly palette: GifencPalette
  private readonly format: GifencFormat
  private readonly encoder = GIFEncoder()
  private readonly repeat: number
  /**
   * 투명 모드의 색 -> 인덱스 캐시. 키는 rgb565 다.
   *
   * 인코더 수명 동안 유지한다. 프레임마다 새로 만들면 같은 색이 프레임에 따라 다른
   * 인덱스로 갈 수 있다. 값은 처음 본 픽셀이 아니라 **칸의 대표색**으로 정하므로
   * 스캔 순서와도 무관하다 (mapTransparent).
   */
  private readonly indexCache: Int16Array | null
  private added = 0
  private finished = false

  constructor(opts: GifStreamOptions, palette: GifencPalette) {
    if (
      !Number.isInteger(opts.width) ||
      !Number.isInteger(opts.height) ||
      opts.width <= 0 ||
      opts.height <= 0
    ) {
      throw new Error(`encodeGif: 잘못된 크기 ${opts.width}x${opts.height}`)
    }
    this.opts = opts
    this.palette = palette
    this.format = 'rgb565'
    this.repeat = loopCountToRepeat(opts.loopCount)
    this.indexCache = opts.transparent ? new Int16Array(1 << 16).fill(-1) : null
  }

  /** 지금까지 쌓인 출력 바이트. 파이프라인이 출력 폭주를 감시할 때 쓴다. */
  get bytesWritten(): number {
    // bytesView 는 내부 버퍼의 subarray 라 복사가 없다.
    return this.encoder.bytesView().length
  }

  /** 프레임 하나를 디더 + 팔레트 매핑해 붙인다. rgba 는 이 호출 뒤 재사용해도 된다. */
  async addFrame(frame: GifFrame): Promise<void> {
    const { width, height, transparent, dither, signal } = this.opts
    throwIfAborted(signal)
    if (this.finished) throw new Error('encodeGif: finish 뒤에 addFrame 을 불렀다')

    const bytesPerFrame = width * height * 4
    if (frame.rgba.length !== bytesPerFrame) {
      throw new Error(
        `encodeGif: 프레임 ${this.added} 픽셀 길이 불일치 (기대 ${bytesPerFrame}, 실제 ${frame.rgba.length})`,
      )
    }

    const prepared = prepareFrame(frame.rgba, width, height, dither, transparent)
    const indexed = this.indexCache
      ? mapTransparent(prepared, this.palette, this.indexCache)
      : applyPalette(prepared, this.palette, this.format)

    const frameOpts: GifencWriteFrameOptions = {
      // delayMs 는 fps 에서 계산된 값을 그대로 넘긴다. 센티초 변환은 gifenc 몫이다.
      delay: frame.delayMs,
      repeat: this.repeat,
      transparent,
      transparentIndex: transparent ? TRANSPARENT_INDEX : 0,
      // 투명이면 2 (배경색으로 복원) 여야 이전 프레임이 비쳐 보이지 않는다.
      // 불투명이면 1 (그대로 두기) 이 프레임 간 LZW 반복에 유리하다.
      dispose: transparent ? 2 : 1,
    }
    // 팔레트는 **첫 프레임에서만** 넘긴다. 이후 프레임에 넘기면 gifenc 가
    // 로컬 컬러 테이블을 프레임마다 다시 써서 파일이 크게 부푼다.
    if (this.added === 0) frameOpts.palette = this.palette

    this.encoder.writeFrame(indexed, width, height, frameOpts)
    this.added += 1
  }

  /**
   * 트레일러를 붙이고 완성된 파일 조각을 돌려준다.
   *
   * gifenc 는 내부에 버퍼 하나만 들고 있어 조각이 하나뿐이다. 그래도 배열로
   * 내는 이유는 호출자(스트리밍 파이프라인)가 포맷을 가리지 않고 같은 방식으로
   * Blob 을 만들게 하기 위해서다.
   *
   * bytes() 가 아니라 bytesView() 를 쓴다. bytes() 는 내부 버퍼를 통째로 복사하는데,
   * 곧바로 Blob 으로 옮길 값이라 그 복사가 그대로 낭비다. 돌려준 뷰는 이 세션을
   * 더 쓰지 않는 한 유효하고, finished 플래그가 그것을 보장한다.
   */
  finishParts(): Uint8Array[] {
    throwIfAborted(this.opts.signal)
    if (this.finished) throw new Error('encodeGif: finish 를 두 번 불렀다')
    if (this.added === 0) throw new Error('encodeGif: 프레임이 하나도 없다')
    this.finished = true
    this.encoder.finish()
    return [this.encoder.bytesView()]
  }

  /** 트레일러를 붙이고 완성된 파일 바이트를 돌려준다. */
  finish(): Uint8Array {
    const parts = this.finishParts()
    // bytesView 는 내부 버퍼의 뷰다. 소유권 있는 사본으로 바꿔 돌려준다.
    return parts[0]!.slice()
  }
}

/**
 * 프레임 배열을 GIF89a 바이트로 인코딩한다.
 *
 * 파이프라인
 *   1) 균등 간격으로 최대 16 프레임을 골라 이어붙인 대표 샘플을 만든다
 *   2) quantize 를 **한 번만** 호출해 글로벌 팔레트를 만든다
 *   3) 투명이면 팔레트 0번을 투명으로 예약한다
 *   4) 각 프레임은 Bayer 디더 -> applyPalette 만 수행한다 (재양자화 없음)
 *
 * GifStreamEncoder 의 래퍼라 스트리밍 경로와 바이트 단위로 같은 파일을 만든다.
 */
export async function encodeGif(
  frames: GifFrame[],
  opts: GifOptions,
): Promise<Uint8Array> {
  const { width, height, loopCount, maxColors, transparent, dither } = opts
  const { onProgress, signal } = opts

  if (frames.length === 0) {
    throw new Error('encodeGif: 프레임이 하나도 없다')
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`encodeGif: 잘못된 크기 ${width}x${height}`)
  }

  const bytesPerFrame = width * height * 4
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]
    if (!frame) throw new Error(`encodeGif: 프레임 ${i} 이 비어 있다`)
    if (frame.rgba.length !== bytesPerFrame) {
      throw new Error(
        `encodeGif: 프레임 ${i} 픽셀 길이 불일치 (기대 ${bytesPerFrame}, 실제 ${frame.rgba.length})`,
      )
    }
  }

  throwIfAborted(signal)

  const total = frames.length
  onProgress?.(0, total)

  // 1) ~ 3) 대표 샘플에서 글로벌 팔레트를 만든다.
  const sampleIndices = pickSampleIndices(
    total,
    Math.max(1, Math.min(SAMPLE_FRAME_MAX, Math.round(opts.sampleMax ?? SAMPLE_FRAME_MAX))),
  )
  const palette = buildPaletteFromFrames(
    sampleIndices.map((i) => frames[i]?.rgba ?? new Uint8Array(bytesPerFrame)),
    { width, height, maxColors, transparent, dither },
  )

  throwIfAborted(signal)

  const stream = new GifStreamEncoder(
    { width, height, loopCount, transparent, dither, signal },
    palette,
  )

  // 4) 프레임별 디더 + applyPalette
  for (let i = 0; i < total; i += 1) {
    const frame = frames[i]
    if (!frame) continue
    await stream.addFrame(frame)
    onProgress?.(i + 1, total)
    // 워커/메인 어느 쪽에서 돌든 취소 신호와 진행률이 반영될 틈을 준다.
    await yieldToHost()
  }

  return stream.finish()
}

/**
 * loopCount(재생 횟수) -> gifenc repeat 매핑.
 *   0  -> 0    (무한)
 *   1  -> -1   (NETSCAPE 확장을 아예 쓰지 않는다 = 1회 재생)
 *   n  -> n-1  (n회 재생 = 첫 재생 + 추가 반복 n-1 회)
 *
 * **불확실성 주의**: NETSCAPE2.0 확장의 16비트 값이 "추가 반복 횟수"인지
 * "총 재생 횟수"인지는 명세가 모호하고 리더마다 해석이 갈린다.
 * (원 명세에는 iteration count 로만 적혀 있고, 0 = 무한이라는 관례만 확고하다.)
 * 여기서는 값을 그대로 기록하고, 실제 브라우저별 재생 횟수는 검증 화면에서
 * 실측하기로 한다. 이 함수는 "기록되는 숫자"만 결정한다.
 */
export function loopCountToRepeat(loopCount: number): number {
  if (!Number.isFinite(loopCount)) return 0
  const n = Math.trunc(loopCount)
  if (n <= 0) return 0 // 무한
  if (n === 1) return -1 // 1회: 확장 자체를 생략
  // NETSCAPE 값은 uint16 이다. 클램프하지 않으면 65537회 요청이 하위 16비트만
  // 남아 0(무한 반복)으로 랩된다. WebP 쪽 mapLoop 의 상한과 대칭이다.
  return Math.min(0xffff, n - 1) // n회 재생 = 추가 반복 n-1 회
}

/**
 * 균등 간격으로 최대 max 개의 프레임 인덱스를 고른다.
 * 항상 첫 프레임과 마지막 프레임을 포함한다.
 */
export function pickSampleIndices(total: number, max: number): number[] {
  if (total <= 0) return []
  if (total <= max || max <= 1) {
    const all: number[] = []
    for (let i = 0; i < total; i += 1) all.push(i)
    return all
  }
  const out: number[] = []
  let last = -1
  for (let i = 0; i < max; i += 1) {
    const idx = Math.round((i * (total - 1)) / (max - 1))
    if (idx !== last) {
      out.push(idx)
      last = idx
    }
  }
  return out
}

/**
 * 대표 샘플로 글로벌 팔레트를 만든다.
 * 투명 모드에서는 인덱스 0 을 [0,0,0,0] 로 예약하고 나머지를 불투명 색으로 채운다.
 */
export function buildGlobalPalette(
  sample: Uint8Array,
  maxColors: number,
  transparent: boolean,
): GifencPalette {
  const colors = clampColorCount(maxColors)

  if (!transparent) {
    const palette = quantize(sample, colors, { format: 'rgb565' })
    // quantize 는 색이 극단적으로 적으면 1개만 돌려줄 수 있다.
    // GIF 컬러 테이블은 최소 2개가 필요하다.
    if (palette.length === 0) return [[0, 0, 0], [255, 255, 255]]
    if (palette.length === 1) return [palette[0] as number[], [255, 255, 255]]
    return palette
  }

  /*
   * 불투명 픽셀만 골라 양자화한다. 투명 픽셀을 함께 넣으면 안 된다.
   *
   * gifenc 의 양자화는 비슷한 색을 합칠 때 알파를 보지 않는다. 투명 (0,0,0,0) 과
   * 불투명 검정 (0,0,0,255) 은 RGB 가 같아서 가장 먼저 합쳐지고, 합친 칸의 평균
   * 알파가 절반 아래면 통째로 투명 항목이 된다. 그러면 검정이 설 자리가 팔레트에서
   * 사라져, 검은 외곽선이 전부 투명 구멍으로 뚫린다. 스티커에 가장 흔한 그림이
   * "투명 배경 + 검은 테두리" 라 그대로 두면 안 되는 결함이었다.
   *
   * 같이 고쳐지는 것이 하나 더 있다. 투명 픽셀이 한 장도 없는 그림에서는 양자화가
   * 불투명 색을 colors 개 꽉 채워 돌려주는데, 0번을 투명으로 비우려고 마지막 하나를
   * 잘라 냈다. 순서상 마지막은 가장 밝은 색이라 흰색이 사라졌다. 처음부터 colors - 1
   * 개만 뽑으면 버릴 것이 없다.
   */
  const opaqueOnly = opaquePixels(sample)
  const opaque =
    opaqueOnly.length === 0
      ? []
      : quantize(opaqueOnly, Math.max(1, colors - 1), { format: 'rgb565' }).map((c) => [
          c[0] ?? 0,
          c[1] ?? 0,
          c[2] ?? 0,
          255,
        ])

  if (opaque.length === 0) opaque.push([0, 0, 0, 255])

  return [[0, 0, 0, 0], ...opaque]
}

/**
 * 불투명 픽셀만 모은 새 버퍼.
 * gifenc 는 버퍼 전체를 픽셀로 읽으므로(`new Uint32Array(rgba.buffer)`) 길이가 딱 맞는
 * 새 배열이어야 한다. 알파는 스냅 전일 수 있어 임계값으로 가른다.
 */
function opaquePixels(sample: Uint8Array): Uint8Array {
  let count = 0
  for (let i = 3; i < sample.length; i += 4) {
    if ((sample[i] ?? 0) > ALPHA_THRESHOLD) count += 1
  }
  const out = new Uint8Array(count * 4)
  let o = 0
  for (let i = 0; i + 3 < sample.length; i += 4) {
    if ((sample[i + 3] ?? 0) <= ALPHA_THRESHOLD) continue
    out[o] = sample[i] ?? 0
    out[o + 1] = sample[i + 1] ?? 0
    out[o + 2] = sample[i + 2] ?? 0
    out[o + 3] = 255
    o += 4
  }
  return out
}

/**
 * 투명 모드의 팔레트 매핑. 알파를 스냅한 프레임을 받는다.
 *
 * 투명 픽셀은 언제나 0번이고, 불투명 픽셀은 **불투명 항목 안에서만** 가장 가까운
 * 색을 찾는다. gifenc 의 applyPalette('rgba4444') 는 투명 항목까지 후보에 넣어서,
 * 팔레트에 어두운 색이 없으면 불투명 검정이 투명으로 떨어졌다. 대표 프레임에 안
 * 걸린 프레임에만 나오는 어두운 색도 같은 길로 구멍이 됐다.
 *
 * 캐시는 rgb565 칸 단위이고, 값은 그 칸의 대표색으로 한 번만 정한다. 처음 스캔된
 * 픽셀로 정하면 같은 색이 프레임마다 다른 인덱스로 가서 멈춘 영역이 깜빡인다.
 */
function mapTransparent(
  prepared: Uint8Array,
  palette: GifencPalette,
  cache: Int16Array,
): Uint8Array {
  const count = prepared.length >>> 2
  const out = new Uint8Array(count)
  for (let p = 0, i = 0; p < count; p += 1, i += 4) {
    if ((prepared[i + 3] ?? 0) === 0) {
      out[p] = TRANSPARENT_INDEX
      continue
    }
    const r5 = (prepared[i] ?? 0) >> 3
    const g6 = (prepared[i + 1] ?? 0) >> 2
    const b5 = (prepared[i + 2] ?? 0) >> 3
    const key = (r5 << 11) | (g6 << 5) | b5
    let index = cache[key] ?? -1
    if (index < 0) {
      // 칸의 대표색. 0 과 255 가 정확히 나오도록 상위 비트를 아래로 복제한다.
      index = nearestOpaqueIndex(
        palette,
        (r5 << 3) | (r5 >> 2),
        (g6 << 2) | (g6 >> 4),
        (b5 << 3) | (b5 >> 2),
      )
      cache[key] = index
    }
    out[p] = index
  }
  return out
}

/** 0번(투명)을 뺀 항목 가운데 RGB 가 가장 가까운 것. 불투명 항목이 없으면 0 이다. */
function nearestOpaqueIndex(palette: GifencPalette, r: number, g: number, b: number): number {
  let best = 0
  let bestDist = Number.POSITIVE_INFINITY
  for (let i = 1; i < palette.length; i += 1) {
    const c = palette[i]
    if (!c) continue
    const dr = (c[0] ?? 0) - r
    const dg = (c[1] ?? 0) - g
    const db = (c[2] ?? 0) - b
    const dist = dr * dr + dg * dg + db * db
    if (dist < bestDist) {
      bestDist = dist
      best = i
    }
  }
  return best
}

/**
 * 프레임 전처리. 항상 새 버퍼를 돌려준다.
 *
 * gifenc 의 quantize / applyPalette 는 내부에서 `new Uint32Array(rgba.buffer)` 를
 * 쓰기 때문에 byteOffset 이 0 이고 버퍼 전체가 픽셀인 배열이어야 한다.
 * applyBayerDither 가 항상 새로 할당하므로 그 조건이 자동으로 만족된다.
 */
function prepareFrame(
  rgba: Uint8Array,
  width: number,
  height: number,
  dither: number,
  transparent: boolean,
): Uint8Array {
  const out = applyBayerDither(rgba, width, height, dither)
  if (transparent) snapAlpha(out)
  return out
}

/**
 * 알파를 1비트로 스냅한다. 투명 픽셀은 RGB 까지 0 으로 지운다.
 *
 * 투명 픽셀의 RGB 까지 지워 두면 "투명한데 색이 남은" 픽셀이 생기지 않는다.
 * 매핑(mapTransparent)은 알파만 보고 0번으로 보내므로 RGB 가 무엇이든 결과는 같지만,
 * 팔레트 표본과 프레임이 같은 규칙을 거쳐야 두 경로가 어긋나지 않는다.
 */
function snapAlpha(rgba: Uint8Array): void {
  for (let i = 0; i < rgba.length; i += 4) {
    if ((rgba[i + 3] ?? 0) <= ALPHA_THRESHOLD) {
      rgba[i] = 0
      rgba[i + 1] = 0
      rgba[i + 2] = 0
      rgba[i + 3] = 0
    } else {
      rgba[i + 3] = 255
    }
  }
}

function clampColorCount(maxColors: number): number {
  if (!Number.isFinite(maxColors)) return MAX_PALETTE_COLORS
  const n = Math.trunc(maxColors)
  if (n < MIN_PALETTE_COLORS) return MIN_PALETTE_COLORS
  if (n > MAX_PALETTE_COLORS) return MAX_PALETTE_COLORS
  return n
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return
  // DOMException 이 없는 런타임도 있으므로 name 만 맞춘 Error 를 던진다.
  const err = new Error('GIF 인코딩이 취소되었다')
  err.name = 'AbortError'
  throw err
}

