/**
 * MP4 내보내기. 영상(H.264 우선)과 소리(AAC 우선)를 한 파일에 담는다.
 *
 * 다른 형식과 다른 점
 *
 *   - 알파가 없다. 언제나 매트 색 위에 눕힌다.
 *   - 가로세로가 짝수여야 한다 (H.264 의 제약). 홀수면 한 픽셀 늘려 그린다.
 *   - 용량 다이어트(얼리기 / 그레인 제거)를 걸지 않는다. 코덱이 그 일을 직접 한다.
 *   - 인코딩이 브라우저의 WebCodecs 에서 돈다. 없는 브라우저에서는 만들 수 없다.
 *
 * 프레임은 다른 형식과 같은 렌더 루프(renderFrameSink)에서 나온다. 미리보기가 곧 결과물이다.
 */

import { parseHexColor } from '@/core/color.ts'
import { isMp4Supported } from './support.ts'
import { hasMediaLayers } from '@/core/media.ts'

import {
  ExportAbortError,
  exportFrames,
  orientationOf,
  orientedSize,
  renderFrameSink,
  renderPointOf,
  type ExportOutput,
  type ExportWarning,
  type Rgb255,
  type RunExportArgs,
} from '../pipeline.ts'

/** 짝수로 올린다. */
function even(n: number): number {
  const v = Math.max(2, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

export async function exportMp4(args: RunExportArgs): Promise<ExportOutput> {
  const { doc, renderer, assets, settings, onProgress, signal } = args
  if (!isMp4Supported()) {
    throw new Error('이 브라우저에서는 MP4 를 만들 수 없습니다. 최신 Chrome 이나 Edge 에서 열어 주세요.')
  }

  const {
    BufferTarget,
    Mp4OutputFormat,
    Output,
    VideoSample,
    VideoSampleSource,
    AudioBufferSource,
    QUALITY_HIGH,
    QUALITY_MEDIUM,
    QUALITY_VERY_HIGH,
    getFirstEncodableAudioCodec,
    getFirstEncodableVideoCodec,
  } = await import('mediabunny')

  const orient = orientationOf(settings)
  // 짝수 조건은 파일 크기에 걸린다. 회전은 가로세로를 바꿀 뿐이라 렌더 크기를 맞추면 된다.
  const width = even(settings.width)
  const height = even(settings.height)
  const out = orientedSize(width, height, orient)

  const fps = doc.timeline.fps > 0 ? doc.timeline.fps : 25
  /*
   * 영상이나 소리가 든 문서는 처음부터 끝까지 한 번 간다. 왕복 재생으로 프레임을
   * 되짚으면 소리와 어긋난다. 스티커 문서는 다른 형식과 같은 프레임 목록을 쓴다
   * (왕복이면 갔다가 돌아오는 것까지 한 파일에 담긴다).
   */
  const linear = hasMediaLayers(doc)
  const frames = linear
    ? Array.from({ length: Math.max(1, doc.timeline.durationFrames) }, (_, i) => i)
    : exportFrames(doc)
  const durationSec = frames.length / fps

  const [mr, mg, mb] = parseHexColor(doc.canvas.background.matteColor)
  const matte: Rgb255 = [Math.round(mr * 255), Math.round(mg * 255), Math.round(mb * 255)]

  const format = new Mp4OutputFormat({ fastStart: 'in-memory' })
  const videoCodec = await getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), {
    width: out.width,
    height: out.height,
  })
  if (!videoCodec) {
    throw new Error(
      `이 브라우저는 ${out.width} x ${out.height} 크기의 영상을 인코딩하지 못합니다. 크기를 줄여 다시 시도해 주세요.`,
    )
  }

  const quality =
    settings.quality >= 0.9 ? QUALITY_VERY_HIGH : settings.quality >= 0.6 ? QUALITY_HIGH : QUALITY_MEDIUM

  const target = new BufferTarget()
  const output = new Output({ format, target })
  const videoSource = new VideoSampleSource({
    codec: videoCodec,
    bitrate: quality,
    // 2초마다 키프레임. 편집 프로그램에서 훑을 때 덜 끊긴다.
    keyFrameInterval: 2,
  })
  output.addVideoTrack(videoSource, { frameRate: fps })

  onProgress?.({ phase: 'render', done: 0, total: 100, message: '소리를 섞는 중' })

  // 소리는 영상보다 먼저 섞어 둔다. 트랙은 출력을 시작하기 전에 달아야 한다.
  let mixed: AudioBuffer | null = null
  let audioSource: InstanceType<typeof AudioBufferSource> | null = null
  const warnings: ExportWarning[] = []
  if (linear) {
    const { mixDocumentAudio } = await import('@/media/mixAudio.ts')
    /*
     * 소리는 **원본** 문서에서 섞는다.
     *
     * "fps 낮추기" 로 다시 만들 때 doc 은 fps 와 길이만 낮춘 사본이고, 레이어의 구간은
     * 원본 fps 의 프레임 번호 그대로다 (pipeline.withOutputTimeline). 그림은 프레임마다
     * 원본을 되짚는데 소리만 사본으로 섞으면 클립이 엉뚱한 시각에 놓인다.
     */
    const source = renderPointOf(doc, 0).doc
    const skipped: string[] = []
    mixed = await mixDocumentAudio(source, durationSec, signal, (id) => skipped.push(id))
    if (skipped.length > 0) {
      const names = skipped.map((id) => source.assets.find((a) => a.id === id)?.name ?? id)
      warnings.push({
        code: 'audio-dropped',
        message: `소리를 읽지 못해 빠진 파일이 있습니다: ${names.join(', ')}. 소리가 없는 영상이면 무시해도 됩니다.`,
      })
    }
    if (mixed) {
      const audioCodec = await getFirstEncodableAudioCodec(format.getSupportedAudioCodecs(), {
        numberOfChannels: mixed.numberOfChannels,
        sampleRate: mixed.sampleRate,
      })
      if (audioCodec) {
        audioSource = new AudioBufferSource({ codec: audioCodec, bitrate: QUALITY_HIGH })
        output.addAudioTrack(audioSource)
      } else {
        warnings.push({
          code: 'audio-dropped',
          message: '이 브라우저가 소리를 인코딩하지 못해 소리 없이 만들었습니다.',
        })
      }
    }
  }

  const abortNow = (): never => {
    throw new ExportAbortError()
  }

  await output.start()
  try {
    if (signal?.aborted) abortNow()
    if (audioSource && mixed) await audioSource.add(mixed)

    await renderFrameSink({
      doc,
      renderer,
      assets,
      width,
      height,
      frames,
      matte,
      orient,
      signal,
      onFrame: (done, total) => {
        onProgress?.({
          phase: 'render',
          done: Math.round((done / total) * 95),
          total: 100,
          message: `${done} / ${total} 프레임`,
        })
      },
      sink: async (rgba, index) => {
        const sample = new VideoSample(rgba, {
          format: 'RGBA',
          codedWidth: out.width,
          codedHeight: out.height,
          timestamp: index / fps,
          duration: 1 / fps,
        })
        try {
          // add 는 인코더가 밀리면 기다려 준다. 프레임이 메모리에 쌓이지 않는다.
          await videoSource.add(sample)
        } finally {
          sample.close()
        }
      },
    })

    onProgress?.({ phase: 'encode', done: 96, total: 100, message: '파일을 마무리하는 중' })
    await output.finalize()
  } catch (err) {
    await output.cancel().catch(() => undefined)
    throw err
  }

  const buffer = target.buffer
  if (!buffer) throw new Error('영상 파일을 만들지 못했습니다.')
  onProgress?.({ phase: 'done', done: 100, total: 100, message: '완료' })

  const blob = new Blob([buffer], { type: 'video/mp4' })
  return {
    blob,
    byteLength: blob.size,
    mime: 'video/mp4',
    extension: 'mp4',
    ...(warnings.length > 0 ? { warnings } : {}),
  }
}
