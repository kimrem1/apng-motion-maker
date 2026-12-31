/**
 * 소리의 파형. 타임라인 막대에 그린다.
 *
 * 파일을 한 번 디코드해 "초당 몇 칸" 의 봉우리 값으로 줄여 둔다. 디코드는 느리고
 * (긴 파일은 몇 초) 타임라인은 프레임마다 다시 그려지므로 결과를 에셋 id 로 붙잡아 둔다.
 *
 * 디코드는 낮은 샘플레이트로 한다. 봉우리만 필요해서 음질이 필요 없고, 한 시간짜리
 * 파일을 48kHz 로 풀면 수백 MB 가 된다.
 */

import { mediaStore } from '@/state/mediaStore.ts'

export interface Waveform {
  /** 0~1 의 봉우리. 한 칸이 1 / perSec 초다. */
  peaks: Float32Array
  perSec: number
  durationSec: number
}

const PEAKS_PER_SEC = 50
const DECODE_RATE = 8000
/** 이보다 큰 파일은 파형을 만들지 않는다. 통째로 메모리에 올려야 디코드할 수 있다. */
const MAX_BYTES = 400 * 1024 * 1024

interface Slot {
  blob: Blob
  wave: Waveform | null
  done: boolean
}

const slots = new Map<string, Slot>()
const listeners = new Set<() => void>()
let revision = 0

// 원본이 보관소에서 빠지면 여기 든 참조도 놓는다. 안 놓으면 파일이 메모리에 남는다.
mediaStore.subscribe(() => {
  for (const [id, slot] of slots) {
    if (mediaStore.get(id) !== slot.blob) slots.delete(id)
  }
})

function bump(): void {
  revision += 1
  for (const fn of listeners) fn()
}

/** 봉우리 배열을 만든다. 순수 함수다. 테스트가 그대로 부른다. */
export function computePeaks(
  channels: readonly Float32Array[],
  sampleRate: number,
  perSec: number = PEAKS_PER_SEC,
): Float32Array {
  const length = channels[0]?.length ?? 0
  const step = Math.max(1, Math.round(sampleRate / perSec))
  const count = Math.ceil(length / step)
  const peaks = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    const from = i * step
    const to = Math.min(length, from + step)
    let peak = 0
    for (const data of channels) {
      for (let s = from; s < to; s += 1) {
        const v = data[s]!
        const a = v < 0 ? -v : v
        if (a > peak) peak = a
      }
    }
    peaks[i] = peak > 1 ? 1 : peak
  }
  return peaks
}

async function decode(assetId: string, slot: Slot): Promise<void> {
  try {
    if (slot.blob.size > MAX_BYTES || typeof OfflineAudioContext === 'undefined') return
    const bytes = await slot.blob.arrayBuffer()
    const ctx = new OfflineAudioContext(1, 1, DECODE_RATE)
    const buffer = await ctx.decodeAudioData(bytes)
    const channels: Float32Array[] = []
    for (let c = 0; c < buffer.numberOfChannels; c += 1) channels.push(buffer.getChannelData(c))
    slot.wave = {
      peaks: computePeaks(channels, buffer.sampleRate),
      perSec: PEAKS_PER_SEC,
      durationSec: buffer.duration,
    }
  } catch {
    // 소리 트랙이 없거나 이 브라우저가 못 푸는 코덱이다. 파형 없이 막대만 그린다.
    slot.wave = null
  } finally {
    slot.done = true
    // 그 사이 다른 파일로 바뀌었으면 알리지 않는다. 새 슬롯이 따로 알린다.
    if (slots.get(assetId) === slot) bump()
  }
}

/**
 * 이 에셋의 파형. 아직 없으면 만들기 시작하고 null 을 돌려준다.
 * 다 되면 구독자에게 알린다.
 */
export function getWaveform(assetId: string): Waveform | null {
  const blob = mediaStore.get(assetId)
  if (!blob) return null
  const slot = slots.get(assetId)
  if (slot && slot.blob === blob) return slot.wave
  const next: Slot = { blob, wave: null, done: false }
  slots.set(assetId, next)
  void decode(assetId, next)
  return null
}

export const waveformStore = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  },
  getRevision(): number {
    return revision
  },
}
