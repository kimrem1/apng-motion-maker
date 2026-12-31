/**
 * 영상의 썸네일 한 장. 레이어 목록의 작은 칸에 그린다.
 *
 * 처음 물을 때 만들기 시작하고 다 되면 구독자에게 알린다 (waveform.ts 와 같은 모양).
 * 소리 파일에는 그림이 없다. 호출부가 아이콘을 그린다.
 */

import { mediaStore } from '@/state/mediaStore.ts'

const POSTER_PX = 96

interface Slot {
  blob: Blob
  image: ImageBitmap | null
}

const slots = new Map<string, Slot>()
const listeners = new Set<() => void>()
let revision = 0

// 원본이 보관소에서 빠지면 썸네일과 원본 참조도 놓는다.
mediaStore.subscribe(() => {
  for (const [id, slot] of slots) {
    if (mediaStore.get(id) === slot.blob) continue
    slot.image?.close()
    slots.delete(id)
  }
})

function bump(): void {
  revision += 1
  for (const fn of listeners) fn()
}

function grabVideoFrame(blob: Blob): Promise<ImageBitmap | null> {
  return new Promise((resolve) => {
    const el = document.createElement('video')
    const url = URL.createObjectURL(blob)
    let settled = false
    const finish = (image: ImageBitmap | null): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      el.removeAttribute('src')
      el.load()
      URL.revokeObjectURL(url)
      resolve(image)
    }
    const timer = window.setTimeout(() => finish(null), 10000)
    el.muted = true
    el.preload = 'auto'
    el.playsInline = true
    el.addEventListener('error', () => finish(null), { once: true })
    el.addEventListener(
      'loadeddata',
      () => {
        // 맨 첫 프레임은 검은 화면인 영상이 많다. 조금 들어간 자리를 쓴다.
        const at = Math.min(Number.isFinite(el.duration) ? el.duration * 0.1 : 0, 1)
        el.addEventListener(
          'seeked',
          () => {
            const scale = Math.min(1, POSTER_PX / Math.max(el.videoWidth, el.videoHeight, 1))
            createImageBitmap(el, {
              resizeWidth: Math.max(1, Math.round(el.videoWidth * scale)),
              resizeHeight: Math.max(1, Math.round(el.videoHeight * scale)),
              resizeQuality: 'medium',
            }).then(finish, () => finish(null))
          },
          { once: true },
        )
        el.currentTime = at
      },
      { once: true },
    )
    el.src = url
  })
}

async function build(assetId: string, slot: Slot): Promise<void> {
  try {
    slot.image =
      slot.blob.type === 'image/gif'
        ? await createImageBitmap(slot.blob)
        : slot.blob.type.startsWith('audio/')
          ? null
          : await grabVideoFrame(slot.blob)
  } catch {
    slot.image = null
  }
  if (slots.get(assetId) === slot) {
    if (slot.image) bump()
  } else {
    slot.image?.close()
  }
}

/** 이 영상의 썸네일. 아직 없으면 만들기 시작하고 null 을 돌려준다. */
export function getPoster(assetId: string): ImageBitmap | null {
  const blob = mediaStore.get(assetId)
  if (!blob) return null
  const slot = slots.get(assetId)
  if (slot && slot.blob === blob) return slot.image
  slot?.image?.close()
  const next: Slot = { blob, image: null }
  slots.set(assetId, next)
  void build(assetId, next)
  return null
}

export const posterStore = {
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
