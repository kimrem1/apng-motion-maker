/**
 * 영상 에셋에서 "이 시각의 프레임" 을 꺼내는 공급원.
 *
 * 내보내기가 쓴다. 미리보기는 브라우저의 영상 요소로 재생한다(previewMedia.ts).
 * 요소는 실시간 재생에는 좋지만 "정확히 이 프레임" 을 보장하지 않는다. 파일로
 * 굽는 쪽은 프레임마다 정확한 그림이 필요해서 따로 디코드한다.
 *
 * 공급원은 레이어마다 하나씩 만든다. 안에 "지금 어디까지 풀었는가" 가 들어 있어서
 * 같은 영상을 두 레이어가 다른 시각으로 틀 때 하나를 나눠 쓰면 서로 되감기만 한다.
 */

import type { AssetRef } from '@/core/types.ts'

import { GifFrames, canDecodeGifFrames, readGifDelays } from './gif.ts'

export interface FrameSource {
  /** 이 시각(초)의 프레임. 그 자리에 프레임이 없으면 null. */
  frameAt(tSec: number): Promise<{ image: TexImageSource; width: number; height: number } | null>
  dispose(): void
}

// ---------------------------------------------------------------------------
// GIF
// ---------------------------------------------------------------------------

async function openGifSource(blob: Blob): Promise<FrameSource | null> {
  if (!canDecodeGifFrames()) return null
  const buffer = await blob.arrayBuffer()
  const timing = readGifDelays(new Uint8Array(buffer))
  if (!timing) return null
  const frames = new GifFrames(buffer, timing)
  return {
    async frameAt(tSec) {
      const frame = await frames.frameAt(tSec)
      return frame ? { image: frame, width: frame.displayWidth, height: frame.displayHeight } : null
    },
    dispose() {
      frames.dispose()
    },
  }
}

// ---------------------------------------------------------------------------
// 정확한 디코드 (mediabunny + WebCodecs)
// ---------------------------------------------------------------------------

/** 앞으로 이만큼(초)까지는 이어 풀고, 더 멀면 그 자리에서 새로 시작한다. */
const SEEK_AHEAD_SEC = 1.5

async function openExactSource(blob: Blob): Promise<FrameSource | null> {
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import('mediabunny')
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track || !(await track.canDecode())) {
      input.dispose()
      return null
    }
    // 캔버스 세 장을 돌려 쓴다. 지금 프레임과 다음 프레임을 동시에 들고 있어야 한다.
    const sink = new CanvasSink(track, { poolSize: 3 })

    type Wrapped = { canvas: HTMLCanvasElement | OffscreenCanvas; timestamp: number; duration: number }
    let iter: AsyncGenerator<Wrapped, void, unknown> | null = null
    let cur: Wrapped | null = null
    let next: Wrapped | null = null

    const restart = async (tSec: number): Promise<void> => {
      await iter?.return()
      iter = sink.canvases(Math.max(0, tSec))
      cur = (await iter.next()).value ?? null
      next = cur ? ((await iter.next()).value ?? null) : null
    }

    return {
      async frameAt(tSec) {
        const t = Math.max(0, tSec)
        const far = !cur || t < cur.timestamp || t > cur.timestamp + SEEK_AHEAD_SEC
        if (far) await restart(t)
        // 다음 프레임의 시작이 지나갔으면 거기로 넘어간다.
        while (next && next.timestamp <= t) {
          cur = next
          next = iter ? ((await iter.next()).value ?? null) : null
        }
        const hit: Wrapped | null = cur
        if (!hit) return null
        // 맨 앞보다 이른 시각이면 프레임이 없다 (소스가 0초보다 늦게 시작하는 파일).
        if (t < hit.timestamp - 1e-4) {
          const first = await sink.getCanvas(t)
          if (!first) return null
          return { image: first.canvas, width: first.canvas.width, height: first.canvas.height }
        }
        return { image: hit.canvas, width: hit.canvas.width, height: hit.canvas.height }
      },
      dispose() {
        void iter?.return()
        iter = null
        cur = null
        next = null
        input.dispose()
      },
    }
  } catch {
    input.dispose()
    return null
  }
}

// ---------------------------------------------------------------------------
// 영상 요소로 찾아가기 (마지막 수단)
// ---------------------------------------------------------------------------

/**
 * WebCodecs 가 이 코덱을 풀지 못할 때 쓴다. 영상 요소에 시각을 넣고 찾기가 끝나기를
 * 기다린다. 프레임 경계에서 한 장 어긋날 수 있지만 빈 화면보다 낫다.
 */
function openSeekSource(blob: Blob): Promise<FrameSource | null> {
  return new Promise((resolve) => {
    const el = document.createElement('video')
    const url = URL.createObjectURL(blob)
    el.muted = true
    el.preload = 'auto'
    el.playsInline = true

    const cleanup = (): void => {
      el.removeAttribute('src')
      el.load()
      URL.revokeObjectURL(url)
    }
    const timer = window.setTimeout(() => {
      cleanup()
      resolve(null)
    }, 15000)

    el.addEventListener(
      'error',
      () => {
        window.clearTimeout(timer)
        cleanup()
        resolve(null)
      },
      { once: true },
    )
    el.addEventListener(
      'loadeddata',
      () => {
        window.clearTimeout(timer)
        resolve({
          frameAt(tSec) {
            return new Promise((done) => {
              const finish = (): void => {
                done(
                  el.readyState >= 2
                    ? { image: el, width: el.videoWidth, height: el.videoHeight }
                    : null,
                )
              }
              if (Math.abs(el.currentTime - tSec) < 1e-3) {
                finish()
                return
              }
              const guard = window.setTimeout(finish, 3000)
              el.addEventListener(
                'seeked',
                () => {
                  window.clearTimeout(guard)
                  finish()
                },
                { once: true },
              )
              el.currentTime = tSec
            })
          },
          dispose: cleanup,
        })
      },
      { once: true },
    )
    el.src = url
  })
}

/**
 * 이 에셋의 프레임 공급원을 연다. 어떤 방법으로도 열 수 없으면 null.
 * null 이면 그 레이어는 결과물에서 비어 보인다. 호출부가 사용자에게 알린다.
 */
export async function openFrameSource(asset: AssetRef, blob: Blob): Promise<FrameSource | null> {
  if (asset.mime === 'image/gif') return await openGifSource(blob)
  return (await openExactSource(blob)) ?? (await openSeekSource(blob))
}
