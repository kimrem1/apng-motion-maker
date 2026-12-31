/**
 * 움직이는 GIF 를 영상처럼 다루기 위한 두 가지.
 *
 *   1. 프레임마다의 지연 시간을 파일에서 직접 읽는다 (readGifDelays).
 *   2. 원하는 시각의 프레임을 디코드한다 (GifFrames).
 *
 * 지연을 직접 읽는 이유: ImageDecoder 는 프레임을 디코드해야만 그 프레임의 길이를
 * 알려 준다. 1400px 짜리 GIF 170장을 가져올 때마다 전부 디코드할 수는 없다.
 * GIF 의 블록 구조는 단순해서 픽셀을 풀지 않고도 지연만 훑을 수 있다.
 *
 * 이 파일의 앞 절반(readGifDelays, gifFrameIndexAt)은 DOM 을 쓰지 않는다. 테스트가 그대로 돈다.
 */

/** 브라우저는 0 이나 1 (1/100초) 로 적힌 지연을 100ms 로 튼다. 같은 규칙을 따른다. */
const MIN_DELAY_CS = 2
const FALLBACK_DELAY_CS = 10

export interface GifTiming {
  width: number
  height: number
  /** 프레임마다의 길이(초). */
  delays: number[]
  /** 프레임이 시작하는 시각(초). delays 의 누적합이다. */
  starts: number[]
  durationSec: number
}

/**
 * GIF 바이트에서 크기와 프레임 지연을 읽는다. GIF 가 아니거나 깨졌으면 null.
 *
 * 블록을 끝까지 따라가다 파일이 중간에 끊기면 그때까지 읽은 프레임으로 돌려준다.
 * 잘린 GIF 도 브라우저는 읽은 데까지 보여 주기 때문이다.
 */
export function readGifDelays(bytes: Uint8Array): GifTiming | null {
  if (bytes.length < 13) return null
  const sig = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!, bytes[4]!, bytes[5]!)
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null

  const width = bytes[6]! | (bytes[7]! << 8)
  const height = bytes[8]! | (bytes[9]! << 8)
  const flags = bytes[10]!
  let p = 13
  if (flags & 0x80) p += 3 * (1 << ((flags & 0x07) + 1))

  const delays: number[] = []
  let pendingDelay = FALLBACK_DELAY_CS

  const skipSubBlocks = (): boolean => {
    for (;;) {
      if (p >= bytes.length) return false
      const size = bytes[p]!
      p += 1
      if (size === 0) return true
      p += size
    }
  }

  while (p < bytes.length) {
    const block = bytes[p]!
    p += 1
    if (block === 0x3b) break
    if (block === 0x21) {
      const label = bytes[p]
      p += 1
      if (label === 0xf9 && bytes[p] === 4 && p + 5 < bytes.length) {
        const cs = bytes[p + 2]! | (bytes[p + 3]! << 8)
        pendingDelay = cs < MIN_DELAY_CS ? FALLBACK_DELAY_CS : cs
      }
      if (!skipSubBlocks()) break
      continue
    }
    if (block === 0x2c) {
      if (p + 9 > bytes.length) break
      const local = bytes[p + 8]!
      p += 9
      if (local & 0x80) p += 3 * (1 << ((local & 0x07) + 1))
      p += 1 // LZW 최소 코드 크기
      const ok = skipSubBlocks()
      delays.push(pendingDelay / 100)
      pendingDelay = FALLBACK_DELAY_CS
      if (!ok) break
      continue
    }
    // 모르는 블록이다. 더 따라갈 수 없다.
    break
  }

  if (delays.length === 0 || width <= 0 || height <= 0) return null
  const starts: number[] = []
  let acc = 0
  for (const d of delays) {
    starts.push(acc)
    acc += d
  }
  return { width, height, delays, starts, durationSec: acc }
}

/** 이 시각에 보여야 하는 프레임 번호. 범위를 벗어나면 처음이나 끝에 붙인다. */
export function gifFrameIndexAt(timing: Pick<GifTiming, 'starts'>, tSec: number): number {
  const starts = timing.starts
  if (starts.length === 0 || !(tSec > 0)) return 0
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= tSec) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** 이 브라우저가 GIF 를 프레임 단위로 풀 수 있는가. */
export function canDecodeGifFrames(): boolean {
  return typeof ImageDecoder !== 'undefined'
}

/**
 * GIF 의 프레임을 번호로 꺼낸다.
 *
 * 마지막으로 꺼낸 한 장만 들고 있는다. 재생과 내보내기는 앞에서 뒤로 가므로
 * 같은 프레임을 다시 물을 때(문서 fps 가 GIF 보다 높을 때)만 캐시가 맞으면 된다.
 */
export class GifFrames {
  private decoder: ImageDecoder | null
  private cachedIndex = -1
  private cached: VideoFrame | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    bytes: ArrayBuffer,
    readonly timing: GifTiming,
  ) {
    this.decoder = new ImageDecoder({ data: bytes, type: 'image/gif' })
  }

  /** 이 시각의 프레임. 디코드에 실패하면 null. */
  frameAt(tSec: number): Promise<VideoFrame | null> {
    const index = gifFrameIndexAt(this.timing, tSec)
    // 디코드를 한 줄로 세운다. 겹쳐 부르면 캐시를 서로 닫아 버린다.
    const run = this.queue.then(() => this.decode(index))
    this.queue = run.catch(() => null)
    return run
  }

  private async decode(index: number): Promise<VideoFrame | null> {
    if (!this.decoder) return null
    if (index === this.cachedIndex && this.cached) return this.cached
    try {
      const result = await this.decoder.decode({ frameIndex: index, completeFramesOnly: true })
      this.cached?.close()
      this.cached = result.image
      this.cachedIndex = index
      return this.cached
    } catch {
      return null
    }
  }

  dispose(): void {
    this.cached?.close()
    this.cached = null
    this.cachedIndex = -1
    this.decoder?.close()
    this.decoder = null
  }
}
