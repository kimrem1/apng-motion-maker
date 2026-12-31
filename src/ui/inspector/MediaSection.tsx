/**
 * 영상 / 소리 레이어의 재생 설정.
 *
 * 볼륨, 음소거, 속도, 반복, 소리 페이드. 영상의 화면 쪽 페이드는 타임라인 구간의
 * 페이드(막대 끝의 손잡이)가 맡는다. 여기 페이드는 소리만 줄인다.
 *
 * 속도는 목록에서 고른다. 숫자 입력으로 두면 "150" 을 치는 동안 1, 15, 150 이
 * 차례로 들어가고, 속도는 바뀔 때마다 구간 길이를 다시 계산하므로(state/document.ts
 * setMediaSpec) 반올림이 세 번 쌓인다.
 */

import { MEDIA_VOLUME_MAX, type Layer } from '@/core/types.ts'
import { mediaRate } from '@/core/media.ts'
import { useDocumentStore } from '@/state/document.ts'
import { NumberField, SelectField, ToggleField } from '@/ui/widgets/Field.tsx'

const RATE_CHOICES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const

function rateLabel(rate: number): string {
  if (rate === 1) return '보통 (1배)'
  return rate < 1 ? `느리게 (${rate}배)` : `빠르게 (${rate}배)`
}

function formatClock(sec: number): string {
  if (!(sec > 0)) return '0초'
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 2 : 1)}초`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec - m * 60)
  return `${m}분 ${s}초`
}

export function MediaSection({ layer }: { layer: Layer }) {
  const setMediaSpec = useDocumentStore((s) => s.setMediaSpec)
  const fps = useDocumentStore((s) => s.doc.timeline.fps)
  const asset = useDocumentStore((s) =>
    layer.assetId ? s.doc.assets.find((a) => a.id === layer.assetId) : undefined,
  )

  const spec = layer.media ?? { volume: 1 }
  const isVideo = layer.type === 'video'
  const rate = mediaRate(layer)
  // 소리 트랙이 없다고 확인된 영상에서는 소리 설정이 아무 일도 하지 않는다.
  const silent = isVideo && asset?.hasAudio !== true
  const locked = layer.locked
  const safeFps = fps > 0 ? fps : 25
  const sourceSec = asset?.durationSec ?? 0

  const key = (name: string): string => `media:${layer.id}:${name}`

  return (
    <section className="mm-section" aria-labelledby="mm-sec-media">
      <h2 className="mm-section-title" id="mm-sec-media">
        {isVideo ? '영상' : '소리'}
      </h2>
      <div className="mm-stack">
        <p className="mm-field-hint">
          원본 {formatClock(sourceSec)}
          {isVideo && asset ? ` · ${asset.naturalW}×${asset.naturalH}` : ''}
          {isVideo && asset?.sourceFps ? ` · ${Math.round(asset.sourceFps * 100) / 100}fps` : ''}
          {silent ? ' · 소리 없음' : ''}
        </p>

        <SelectField
          label="속도"
          value={String(rate)}
          options={[...new Set<number>([...RATE_CHOICES, rate])]
            .sort((a, b) => a - b)
            .map((r) => ({ value: String(r), label: rateLabel(r) }))}
          disabled={locked}
          ariaLabel="재생 속도"
          hint={
            rate === 1
              ? '속도를 바꾸면 타임라인의 막대 길이가 함께 바뀝니다.'
              : `${formatClock(sourceSec / rate)} 동안 재생됩니다. 소리의 높낮이도 함께 바뀝니다.`
          }
          onChange={(v) => setMediaSpec(layer.id, { rate: Number(v) })}
        />

        <ToggleField
          label="끝나면 처음부터 반복"
          checked={spec.loop === true}
          disabled={locked}
          onChange={(next) => setMediaSpec(layer.id, { loop: next })}
        />

        {silent ? null : (
          <>
            <div className="mm-row-2">
              <NumberField
                label="볼륨"
                value={Math.round(spec.volume * 100)}
                min={0}
                max={MEDIA_VOLUME_MAX * 100}
                step={5}
                suffix="%"
                disabled={locked || spec.muted === true}
                onChange={(v) => setMediaSpec(layer.id, { volume: v / 100 }, key('volume'))}
              />
              <ToggleField
                label="음소거"
                checked={spec.muted === true}
                disabled={locked}
                onChange={(next) => setMediaSpec(layer.id, { muted: next })}
              />
            </div>
            <div className="mm-row-2">
              <NumberField
                label="소리 서서히 켜기"
                value={Math.round(((spec.fadeIn ?? 0) / safeFps) * 100) / 100}
                min={0}
                max={30}
                step={0.1}
                suffix="초"
                disabled={locked}
                onChange={(v) =>
                  setMediaSpec(layer.id, { fadeIn: Math.round(Math.max(0, v) * safeFps) }, key('fadeIn'))
                }
              />
              <NumberField
                label="소리 서서히 끄기"
                value={Math.round(((spec.fadeOut ?? 0) / safeFps) * 100) / 100}
                min={0}
                max={30}
                step={0.1}
                suffix="초"
                disabled={locked}
                onChange={(v) =>
                  setMediaSpec(layer.id, { fadeOut: Math.round(Math.max(0, v) * safeFps) }, key('fadeOut'))
                }
              />
            </div>
          </>
        )}
      </div>
    </section>
  )
}

export default MediaSection
