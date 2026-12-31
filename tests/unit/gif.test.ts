import { describe, expect, it } from 'vitest'

import { applyBayerDither } from '@/export/gif/dither.ts'
import { buildGlobalPalette, encodeGif, loopCountToRepeat, pickSampleIndices } from '@/export/gif/encoder.ts'
import type { GifFrame } from '@/export/gif/encoder.ts'
import { parseGifFrames, parseGifHeader } from '@/export/gif/parse.ts'

const W = 8
const H = 8

/** 단색 RGBA 프레임. */
function solidFrame(r: number, g: number, b: number, a = 255): Uint8Array {
  const px = new Uint8Array(W * H * 4)
  for (let i = 0; i < px.length; i += 4) {
    px[i] = r
    px[i + 1] = g
    px[i + 2] = b
    px[i + 3] = a
  }
  return px
}

/** 왼쪽 절반은 불투명 색, 오른쪽 절반은 알파 0. */
function halfTransparentFrame(r: number, g: number, b: number): Uint8Array {
  const px = new Uint8Array(W * H * 4)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4
      const opaque = x < W / 2
      px[i] = r
      px[i + 1] = g
      px[i + 2] = b
      // 알파 0 인데 RGB 는 불투명 영역과 같은 값으로 둔다.
      // 인코더가 RGB 를 지우지 않으면 이 픽셀이 불투명 색으로 매핑되어 버린다.
      px[i + 3] = opaque ? 255 : 0
    }
  }
  return px
}

function framesAt(fps: number, colors: Array<[number, number, number]>): GifFrame[] {
  const delayMs = 1000 / fps
  return colors.map(([r, g, b]) => ({ rgba: solidFrame(r, g, b), delayMs }))
}

const RED_GREEN_BLUE_WHITE: Array<[number, number, number]> = [
  [220, 30, 30],
  [30, 200, 60],
  [40, 60, 230],
  [250, 250, 250],
]

describe('encodeGif -> parseGifHeader 왕복', () => {
  it('GIF89a 시그니처와 캔버스 크기를 기록한다', async () => {
    const bytes = await encodeGif(framesAt(20, RED_GREEN_BLUE_WHITE), {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 64,
      transparent: false,
      dither: 0,
    })

    expect(bytes[0]).toBe(0x47) // 'G'
    const header = parseGifHeader(bytes)
    expect(header.version).toBe('GIF89a')
    expect(header.width).toBe(W)
    expect(header.height).toBe(H)
  })

  it('프레임 수와 딜레이 센티초가 일치한다 (20fps -> 5)', async () => {
    const frames = framesAt(20, RED_GREEN_BLUE_WHITE)
    const bytes = await encodeGif(frames, {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 128,
      transparent: false,
      dither: 0,
    })

    const header = parseGifHeader(bytes)
    expect(header.frameCount).toBe(4)
    expect(header.delaysCentis).toEqual([5, 5, 5, 5])
  })

  it('25fps 는 정확히 4 센티초로 떨어진다', async () => {
    const bytes = await encodeGif(framesAt(25, RED_GREEN_BLUE_WHITE.slice(0, 3)), {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 64,
      transparent: false,
      dither: 0,
    })

    expect(parseGifHeader(bytes).delaysCentis).toEqual([4, 4, 4])
  })

  it('loopCount 0 은 무한(NETSCAPE 0)으로 왕복한다', async () => {
    const bytes = await encodeGif(framesAt(20, RED_GREEN_BLUE_WHITE), {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 64,
      transparent: false,
      dither: 0,
    })

    expect(parseGifHeader(bytes).loopCount).toBe(0)
  })

  it('loopCount 3(3회 재생) 은 NETSCAPE 2 로 왕복한다', async () => {
    // loopCount 는 '재생 횟수'다. NETSCAPE 값은 첫 재생을 뺀 추가 반복이라 하나 작다.
    const bytes = await encodeGif(framesAt(20, RED_GREEN_BLUE_WHITE), {
      width: W,
      height: H,
      loopCount: 3,
      maxColors: 64,
      transparent: false,
      dither: 0,
    })

    expect(parseGifHeader(bytes).loopCount).toBe(2)
  })

  it('loopCount 1 은 NETSCAPE 확장 자체를 쓰지 않는다', async () => {
    const bytes = await encodeGif(framesAt(20, RED_GREEN_BLUE_WHITE), {
      width: W,
      height: H,
      loopCount: 1,
      maxColors: 64,
      transparent: false,
      dither: 0,
    })

    expect(parseGifHeader(bytes).loopCount).toBeNull()
  })
})

describe('loopCountToRepeat', () => {
  it('0 은 무한, 1 은 -1, n 회 재생은 추가 반복 n-1 이다', () => {
    expect(loopCountToRepeat(0)).toBe(0)
    expect(loopCountToRepeat(1)).toBe(-1)
    expect(loopCountToRepeat(2)).toBe(1)
    expect(loopCountToRepeat(7)).toBe(6)
    expect(loopCountToRepeat(-3)).toBe(0)
  })

  it('2회 재생이 확장 생략(-1)으로 뭉개지지 않는다', () => {
    // 여기가 뭉개지면 "반복 2회" GIF 가 1회만 재생된다. 1 과 2 는 반드시 갈려야 한다.
    expect(loopCountToRepeat(2)).not.toBe(loopCountToRepeat(1))
  })

  it('uint16 을 넘는 요청은 상한으로 잘린다 (0=무한으로 랩되면 안 된다)', () => {
    // 65537회 요청이 65536 이 되고 writeUInt16 에서 0 으로 랩되면 무한 반복 파일이 된다.
    expect(loopCountToRepeat(65537)).toBe(0xffff)
    expect(loopCountToRepeat(100000)).toBe(0xffff)
    expect(loopCountToRepeat(65536)).toBe(0xffff)
  })
})

describe('투명 옵션', () => {
  it('알파 0 픽셀이 투명 인덱스 0 으로 매핑된다', async () => {
    const frames: GifFrame[] = [
      { rgba: halfTransparentFrame(240, 240, 240), delayMs: 50 },
      { rgba: halfTransparentFrame(20, 120, 240), delayMs: 50 },
    ]

    const bytes = await encodeGif(frames, {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 64,
      transparent: true,
      dither: 0,
    })

    const file = parseGifFrames(bytes)
    expect(file.frameCount).toBe(2)

    for (const frame of file.frames) {
      expect(frame.transparent).toBe(true)
      expect(frame.transparentIndex).toBe(0)
      expect(frame.disposal).toBe(2)
      expect(frame.indices.length).toBe(W * H)

      for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < W; x += 1) {
          const idx = frame.indices[y * W + x]
          if (x < W / 2) {
            // 불투명 절반은 투명 인덱스가 아니어야 한다.
            expect(idx).not.toBe(0)
          } else {
            // 알파 0 절반은 반드시 투명 인덱스.
            expect(idx).toBe(0)
          }
        }
      }
    }
  })

  it('두 번째 이후 프레임은 로컬 컬러 테이블을 쓰지 않는다 (글로벌 팔레트 1개)', async () => {
    const bytes = await encodeGif(framesAt(20, RED_GREEN_BLUE_WHITE), {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 256,
      transparent: false,
      dither: 0,
    })

    const file = parseGifFrames(bytes)
    // 파서는 로컬 테이블이 없으면 글로벌 팔레트 객체를 그대로 물려준다.
    for (const frame of file.frames) {
      expect(frame.palette).toBe(file.globalPalette)
    }
  })

  it('불투명 모드에서는 투명 플래그가 꺼진다', async () => {
    const bytes = await encodeGif(framesAt(20, RED_GREEN_BLUE_WHITE), {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 64,
      transparent: false,
      dither: 0,
    })

    for (const frame of parseGifFrames(bytes).frames) {
      expect(frame.transparent).toBe(false)
    }
  })
})

describe('buildGlobalPalette', () => {
  it('투명 모드에서 팔레트 0번을 투명으로 예약한다', () => {
    const palette = buildGlobalPalette(halfTransparentFrame(200, 40, 40), 64, true)
    expect(palette[0]).toEqual([0, 0, 0, 0])
    // 나머지 항목은 모두 불투명이어야 한다.
    for (let i = 1; i < palette.length; i += 1) {
      expect(palette[i]?.[3]).toBe(255)
    }
  })

  it('팔레트 길이가 maxColors 를 넘지 않는다', () => {
    const noisy = new Uint8Array(W * H * 4)
    for (let i = 0; i < noisy.length; i += 4) {
      noisy[i] = (i * 7) & 0xff
      noisy[i + 1] = (i * 13) & 0xff
      noisy[i + 2] = (i * 29) & 0xff
      noisy[i + 3] = 255
    }
    expect(buildGlobalPalette(noisy, 16, false).length).toBeLessThanOrEqual(16)
    expect(buildGlobalPalette(noisy, 16, true).length).toBeLessThanOrEqual(16)
  })
})

describe('pickSampleIndices', () => {
  it('프레임이 상한 이하면 전부 고른다', () => {
    expect(pickSampleIndices(4, 16)).toEqual([0, 1, 2, 3])
  })

  it('상한을 넘으면 균등 간격으로 고르고 양끝을 포함한다', () => {
    const picked = pickSampleIndices(120, 16)
    expect(picked.length).toBe(16)
    expect(picked[0]).toBe(0)
    expect(picked[picked.length - 1]).toBe(119)
    for (let i = 1; i < picked.length; i += 1) {
      expect(picked[i]).toBeGreaterThan(picked[i - 1] as number)
    }
  })
})

describe('applyBayerDither', () => {
  it('strength 0 이면 원본을 그대로 복사한다', () => {
    const src = solidFrame(128, 64, 32)
    const out = applyBayerDither(src, W, H, 0)
    expect(out).not.toBe(src)
    expect(Array.from(out)).toEqual(Array.from(src))
  })

  it('결정론적이다: 같은 입력 두 번이면 바이트가 동일하다', () => {
    const src = solidFrame(128, 64, 32)
    const a = applyBayerDither(src, W, H, 1)
    const b = applyBayerDither(src, W, H, 1)
    expect(Array.from(a)).toEqual(Array.from(b))
  })

  it('입력 배열을 변형하지 않는다', () => {
    const src = solidFrame(128, 64, 32)
    const before = Array.from(src)
    applyBayerDither(src, W, H, 1)
    expect(Array.from(src)).toEqual(before)
  })

  it('알파 채널은 건드리지 않는다', () => {
    const src = halfTransparentFrame(128, 64, 32)
    const out = applyBayerDither(src, W, H, 1)
    for (let i = 3; i < out.length; i += 4) {
      expect(out[i]).toBe(src[i])
    }
  })

  it('단색 면에 8x8 주기의 패턴을 만든다', () => {
    const src = solidFrame(128, 128, 128)
    const out = applyBayerDither(src, W, H, 1)
    const distinct = new Set<number>()
    for (let i = 0; i < out.length; i += 4) distinct.add(out[i] ?? 0)
    expect(distinct.size).toBeGreaterThan(1)
    // 같은 Bayer 셀 위치면 값이 같아야 한다 (W = H = 8 이므로 (0,0) 과 (0,0) 비교).
    expect(out[0]).toBe(applyBayerDither(src, W, H, 1)[0])
  })

  it('픽셀 길이가 맞지 않으면 던진다', () => {
    expect(() => applyBayerDither(new Uint8Array(10), W, H, 1)).toThrow()
  })
})

describe('encodeGif 부가 동작', () => {
  it('디더를 켜도 인코딩 결과가 결정론적이다', async () => {
    const make = (): GifFrame[] => [
      { rgba: solidFrame(130, 90, 60), delayMs: 50 },
      { rgba: solidFrame(60, 130, 90), delayMs: 50 },
      { rgba: solidFrame(90, 60, 130), delayMs: 50 },
    ]
    const opts = {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 64,
      transparent: false,
      dither: 1,
    } as const

    const a = await encodeGif(make(), { ...opts })
    const b = await encodeGif(make(), { ...opts })
    expect(Array.from(a)).toEqual(Array.from(b))
  })

  it('onProgress 가 0 에서 total 까지 보고한다', async () => {
    const calls: Array<[number, number]> = []
    await encodeGif(framesAt(20, RED_GREEN_BLUE_WHITE), {
      width: W,
      height: H,
      loopCount: 0,
      maxColors: 64,
      transparent: false,
      dither: 0,
      onProgress: (done, total) => calls.push([done, total]),
    })

    expect(calls[0]).toEqual([0, 4])
    expect(calls[calls.length - 1]).toEqual([4, 4])
  })

  it('이미 취소된 signal 이면 AbortError 를 던진다', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      encodeGif(framesAt(20, RED_GREEN_BLUE_WHITE), {
        width: W,
        height: H,
        loopCount: 0,
        maxColors: 64,
        transparent: false,
        dither: 0,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/취소/)
  })

  it('프레임이 없으면 던진다', async () => {
    await expect(
      encodeGif([], {
        width: W,
        height: H,
        loopCount: 0,
        maxColors: 64,
        transparent: false,
        dither: 0,
      }),
    ).rejects.toThrow()
  })

  it('프레임 픽셀 길이가 캔버스와 다르면 던진다', async () => {
    await expect(
      encodeGif([{ rgba: new Uint8Array(4), delayMs: 50 }], {
        width: W,
        height: H,
        loopCount: 0,
        maxColors: 64,
        transparent: false,
        dither: 0,
      }),
    ).rejects.toThrow()
  })
})

/**
 * 투명 배경 위의 어두운 색.
 *
 * 스티커에서 가장 흔한 그림이 "투명 배경 + 검은 테두리" 다. 한때 양자화가 투명
 * (0,0,0,0) 과 불투명 검정을 같은 칸으로 합쳐서, 검은 테두리가 통째로 투명 구멍이
 * 됐다. 색이 팔레트 상한을 넘을 만큼 많을 때만 드러나서 작은 단색 표본으로는
 * 잡히지 않는다. 그래서 여기서는 색이 많은 그림을 만든다.
 */
describe('투명 GIF 의 어두운 색과 밝은 색', () => {
  const SIZE = 64

  /** 결정론 난수. Math.random 은 쓰지 않는다. */
  function lcg(seed: number): () => number {
    let state = seed >>> 0
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 0x100000000
    }
  }

  /** 밝은 그라데이션 원 + 4px 검은 테두리 + 투명 배경. shift 로 옆으로 민다. */
  function sticker(shift: number): Uint8Array {
    const rand = lcg(9)
    const out = new Uint8Array(SIZE * SIZE * 4)
    const cx = SIZE / 2 + shift
    const cy = SIZE / 2
    const radius = SIZE * 0.36
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const i = (y * SIZE + x) * 4
        const d = Math.hypot(x - cx, y - cy)
        if (d > radius + 4) continue
        out[i + 3] = 255
        if (d > radius) continue
        out[i] = 150 + Math.floor((x / SIZE) * 105)
        out[i + 1] = 150 + Math.floor((y / SIZE) * 105)
        out[i + 2] = 150 + Math.floor(rand() * 105)
      }
    }
    return out
  }

  const isBlack = (rgba: Uint8Array, p: number): boolean =>
    rgba[p * 4 + 3] === 255 && rgba[p * 4] === 0 && rgba[p * 4 + 1] === 0 && rgba[p * 4 + 2] === 0

  it('검은 테두리가 투명 구멍으로 뚫리지 않고 어두운 색으로 남는다', async () => {
    const sources = [0, 1, 2, 3].map((shift) => sticker(shift))
    const bytes = await encodeGif(
      sources.map((rgba) => ({ rgba, delayMs: 50 })),
      { width: SIZE, height: SIZE, loopCount: 0, maxColors: 128, transparent: true, dither: 0.5 },
    )
    const file = parseGifFrames(bytes)

    let outline = 0
    for (let f = 0; f < sources.length; f += 1) {
      const frame = file.frames[f]!
      for (let p = 0; p < SIZE * SIZE; p += 1) {
        if (!isBlack(sources[f]!, p)) continue
        outline += 1
        const idx = frame.indices[p]!
        expect(idx, `프레임 ${f} 픽셀 ${p}`).not.toBe(0)
        const color = file.globalPalette[idx]!
        expect(Math.max(color[0]!, color[1]!, color[2]!), `프레임 ${f} 픽셀 ${p}`).toBeLessThan(48)
      }
    }
    expect(outline).toBeGreaterThan(500)
  })

  it('대표 프레임에 없던 어두운 색도 구멍이 되지 않는다', async () => {
    // 팔레트 표본은 최대 16장이다. 18장 가운데 표본에 안 걸리는 한 장에만 검정을 둔다.
    const bright = (): Uint8Array => {
      const out = new Uint8Array(SIZE * SIZE * 4)
      for (let p = 0; p < SIZE * SIZE; p += 1) {
        const x = p % SIZE
        if (x >= SIZE / 2) continue
        out[p * 4] = 200 + (p % 50)
        out[p * 4 + 1] = 180 + (x % 60)
        out[p * 4 + 2] = 160
        out[p * 4 + 3] = 255
      }
      return out
    }
    const frames = Array.from({ length: 18 }, bright)
    const odd = 4
    for (let p = 0; p < 16; p += 1) {
      frames[odd]![p * 4] = 0
      frames[odd]![p * 4 + 1] = 0
      frames[odd]![p * 4 + 2] = 0
    }
    const bytes = await encodeGif(
      frames.map((rgba) => ({ rgba, delayMs: 50 })),
      { width: SIZE, height: SIZE, loopCount: 0, maxColors: 64, transparent: true, dither: 0 },
    )
    const file = parseGifFrames(bytes)
    for (let p = 0; p < 16; p += 1) {
      expect(file.frames[odd]!.indices[p], `픽셀 ${p}`).not.toBe(0)
    }
  })

  it('투명 픽셀이 한 장도 없는 그림에서 흰색이 사라지지 않는다', async () => {
    // 위 절반은 순백, 아래 절반은 색이 많은 사진. 한때 팔레트의 마지막 색(가장 밝은 색)이
    // 투명 자리를 비우느라 잘려 나가 흰색이 살구색으로 바뀌었다.
    const rand = lcg(5)
    const rgba = new Uint8Array(SIZE * SIZE * 4)
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const i = (y * SIZE + x) * 4
        rgba[i + 3] = 255
        if (y < SIZE / 2) {
          rgba[i] = 255
          rgba[i + 1] = 255
          rgba[i + 2] = 255
        } else {
          rgba[i] = Math.floor((x / SIZE) * 255)
          rgba[i + 1] = Math.floor(((y - SIZE / 2) / (SIZE / 2)) * 255)
          rgba[i + 2] = Math.floor(rand() * 256)
        }
      }
    }
    for (const maxColors of [32, 64, 128, 256]) {
      const bytes = await encodeGif([{ rgba, delayMs: 50 }], {
        width: SIZE, height: SIZE, loopCount: 0, maxColors, transparent: true, dither: 0,
      })
      const file = parseGifFrames(bytes)
      const color = file.globalPalette[file.frames[0]!.indices[0]!]!
      expect(Math.min(color[0]!, color[1]!, color[2]!), `${maxColors}색`).toBeGreaterThanOrEqual(245)
      expect(file.globalPalette.length, `${maxColors}색`).toBeLessThanOrEqual(maxColors)
    }
  })

  it('같은 색은 어느 프레임에서든 같은 인덱스로 간다', async () => {
    // 멈춰 있는 픽셀의 인덱스가 프레임마다 바뀌면 그 자리가 깜빡인다.
    const still = (extra: number): Uint8Array => {
      const out = new Uint8Array(SIZE * SIZE * 4)
      for (let p = 0; p < SIZE * SIZE; p += 1) {
        const v = p < SIZE ? 110 : (p * 7 + extra * 13) % 256
        out[p * 4] = v
        out[p * 4 + 1] = v
        out[p * 4 + 2] = v
        out[p * 4 + 3] = 255
      }
      return out
    }
    const bytes = await encodeGif(
      [0, 1, 2].map((n) => ({ rgba: still(n), delayMs: 50 })),
      { width: SIZE, height: SIZE, loopCount: 0, maxColors: 32, transparent: true, dither: 0 },
    )
    const file = parseGifFrames(bytes)
    const first = file.frames[0]!.indices[0]
    for (const frame of file.frames) {
      for (let p = 0; p < SIZE; p += 1) expect(frame.indices[p]).toBe(first)
    }
  })
})
