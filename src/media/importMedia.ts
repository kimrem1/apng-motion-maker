/**
 * 영상 / 소리 파일을 재서 문서 스토어가 받을 수 있는 형태로 만든다.
 *
 * 그림의 imageprep/index.ts 와 같은 자리다. 다른 점은 픽셀을 풀지 않는다는 것이다.
 * 원본 파일을 그대로 들고, 크기와 길이만 잰다.
 *
 * 재는 방법이 둘이다.
 *   - 브라우저의 미디어 요소. 크기와 길이를 알려 주고, "이 브라우저가 이 파일을
 *     틀 수 있는가" 의 답이기도 하다. 미리보기가 같은 요소로 재생하므로 여기서
 *     열리지 않으면 넣어도 볼 수 없다.
 *   - mediabunny. 소리 트랙이 있는지와 프레임 속도를 알려 준다. 실패해도 넣는다.
 *     그 정보는 없어도 편집이 된다.
 */

import type { AddMediaInput } from '@/state/document.ts'

import { canDecodeGifFrames, readGifDelays } from './gif.ts'

const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mov', 'mkv'] as const
const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'weba'] as const

const MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  weba: 'audio/webm',
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export type MediaFileKind = 'video' | 'audio' | 'gif'

/**
 * 이 파일을 영상 / 소리로 넣을 수 있는가. 아니면 null.
 *
 * GIF 는 여기서 'gif' 로만 답한다. 움직이는지는 바이트를 읽어야 알 수 있어서
 * importMediaFile 이 가른다. 한 장짜리 GIF 는 그림으로 넣는다.
 */
export function mediaFileKind(file: Pick<File, 'name' | 'type'>): MediaFileKind | null {
  const type = (file.type ?? '').toLowerCase()
  const ext = extensionOf(file.name ?? '')
  if (type === 'image/gif' || ext === 'gif') return 'gif'
  if (type.startsWith('video/') || (VIDEO_EXTENSIONS as readonly string[]).includes(ext)) return 'video'
  if (type.startsWith('audio/') || (AUDIO_EXTENSIONS as readonly string[]).includes(ext)) return 'audio'
  return null
}

function mimeOf(file: File, kind: 'video' | 'audio'): string {
  const type = (file.type ?? '').split(';')[0]!.trim().toLowerCase()
  if (type.length > 0) return type
  return MIME_BY_EXT[extensionOf(file.name)] ?? (kind === 'video' ? 'video/mp4' : 'audio/mpeg')
}

/** 확장자를 뗀 이름. 레이어 이름으로 쓴다. */
function baseName(file: File, fallback: string): string {
  const name = (file.name ?? '').trim()
  if (name.length === 0) return fallback
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

const PROBE_TIMEOUT_MS = 15000

interface ElementProbe {
  width: number
  height: number
  durationSec: number
}

function probeWithElement(blob: Blob, kind: 'video' | 'audio'): Promise<ElementProbe> {
  return new Promise((resolve, reject) => {
    const el = document.createElement(kind)
    const url = URL.createObjectURL(blob)
    let settled = false
    const finish = (err: Error | null, value?: ElementProbe): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      el.removeAttribute('src')
      el.load()
      URL.revokeObjectURL(url)
      if (err || !value) reject(err ?? new Error('파일을 읽지 못했습니다.'))
      else resolve(value)
    }
    const timer = window.setTimeout(() => {
      finish(new Error('파일을 여는 데 너무 오래 걸립니다.'))
    }, PROBE_TIMEOUT_MS)

    el.preload = 'metadata'
    el.muted = true
    el.addEventListener('loadedmetadata', () => {
      const duration = Number.isFinite(el.duration) ? el.duration : 0
      const video = el instanceof HTMLVideoElement ? el : null
      const width = video ? video.videoWidth : 0
      const height = video ? video.videoHeight : 0
      if (kind === 'video' && (width <= 0 || height <= 0)) {
        finish(new Error('영상 트랙을 찾지 못했습니다. 소리만 있는 파일이면 소리로 넣어 주세요.'))
        return
      }
      if (!(duration > 0)) {
        finish(new Error('길이를 알 수 없는 파일입니다.'))
        return
      }
      finish(null, { width, height, durationSec: duration })
    })
    el.addEventListener('error', () => {
      finish(
        new Error(
          kind === 'video'
            ? '이 브라우저가 재생할 수 없는 영상 형식입니다. MP4(H.264) 나 WebM 으로 바꿔서 넣어 주세요.'
            : '이 브라우저가 재생할 수 없는 소리 형식입니다. MP3 나 WAV 로 바꿔서 넣어 주세요.',
        ),
      )
    })
    el.src = url
  })
}

interface DeepProbe {
  hasAudio?: boolean
  sourceFps?: number
}

/** 소리 트랙 유무와 프레임 속도. 알아내지 못하면 빈 객체다. 던지지 않는다. */
async function probeWithDemuxer(blob: Blob): Promise<DeepProbe> {
  try {
    const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny')
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) })
    try {
      const out: DeepProbe = {}
      out.hasAudio = (await input.getPrimaryAudioTrack()) !== null
      const video = await input.getPrimaryVideoTrack()
      if (video) {
        const stats = await video.computePacketStats(120)
        if (stats.averagePacketRate > 0 && Number.isFinite(stats.averagePacketRate)) {
          out.sourceFps = stats.averagePacketRate
        }
      }
      return out
    } finally {
      input.dispose()
    }
  } catch {
    return {}
  }
}

export type ImportedMedia = AddMediaInput & { warning?: string }

/**
 * 영상 / 소리 / 움직이는 GIF 를 잰다.
 *
 * 한 장짜리 GIF 는 null 을 돌려준다. 호출부가 그림으로 넣는다.
 * 넣을 수 없는 파일은 이유를 담아 던진다.
 */
export async function importMediaFile(file: File): Promise<ImportedMedia | null> {
  const kind = mediaFileKind(file)
  if (!kind) throw new Error('지원하지 않는 형식입니다.')

  if (kind === 'gif') {
    const timing = readGifDelays(new Uint8Array(await file.arrayBuffer()))
    // 한 장짜리이거나 읽을 수 없는 GIF 는 그림 경로에 맡긴다.
    if (!timing || timing.delays.length < 2) return null
    // 프레임 단위 디코드를 못 하는 브라우저에서는 첫 장만 그림으로 넣는다.
    if (!canDecodeGifFrames()) return null
    return {
      name: baseName(file, 'GIF'),
      kind: 'video',
      blob: file,
      mime: 'image/gif',
      width: timing.width,
      height: timing.height,
      durationSec: timing.durationSec,
      sourceFps: timing.delays.length / timing.durationSec,
    }
  }

  const probe = await probeWithElement(file, kind)
  const deep = kind === 'video' ? await probeWithDemuxer(file) : {}

  return {
    name: baseName(file, kind === 'video' ? '영상' : '소리'),
    kind,
    blob: file,
    mime: mimeOf(file, kind),
    width: probe.width,
    height: probe.height,
    durationSec: probe.durationSec,
    /*
     * 소리 트랙이 있는지 알아내지 못했으면 있다고 본다. 없다고 적어 두면 소리가
     * 있는 영상이 조용히 무음으로 내보내진다. 있다고 적었는데 없으면 믹스할 때
     * 디코드가 빈손으로 끝날 뿐이다.
     */
    ...(kind === 'video' && deep.hasAudio !== false ? { hasAudio: true } : {}),
    ...(deep.sourceFps !== undefined ? { sourceFps: deep.sourceFps } : {}),
  }
}
