/**
 * 반복 배치 (리피터).
 *
 * 레이어 한 장을 줄 / 바둑판 / 원형으로 늘어놓는다. 시간 차이를 주면 잔상이 되고
 * 차례로 나타나는 줄이 된다. 복사본은 문서에 생기지 않는다 (core/repeat.ts).
 *
 * 꺼져 있을 때는 스위치 한 줄만 보인다. 대부분의 레이어는 이 기능을 쓰지 않는다.
 */

import type { Layer, RepeatMode } from '@/core/types.ts'
import { DEFAULT_REPEAT_SPEC, REPEAT_LIMITS } from '@/core/repeat.ts'
import { useDocumentStore } from '@/state/document.ts'
import { NumberField, SelectField, ToggleField, type SelectOption } from '@/ui/widgets/Field.tsx'

const MODE_OPTIONS: readonly SelectOption<RepeatMode>[] = [
  { value: 'line', label: '한 줄로' },
  { value: 'grid', label: '바둑판으로' },
  { value: 'radial', label: '둥글게' },
]

export function RepeatSection({ layer }: { layer: Layer }) {
  const setLayerRepeat = useDocumentStore((s) => s.setLayerRepeat)
  const fps = useDocumentStore((s) => s.doc.timeline.fps)
  const spec = layer.repeat
  const locked = layer.locked
  const key = (name: string): string => `repeat:${layer.id}:${name}`
  const set = (patch: Parameters<typeof setLayerRepeat>[1], name: string): void =>
    setLayerRepeat(layer.id, patch, key(name))

  return (
    <section className="mm-section" aria-labelledby="mm-sec-repeat">
      <h2 className="mm-section-title" id="mm-sec-repeat">
        반복 배치
      </h2>
      <div className="mm-stack">
        <ToggleField
          label="여러 장으로 늘어놓기"
          checked={spec !== undefined}
          disabled={locked}
          onChange={(on) => setLayerRepeat(layer.id, on ? { ...DEFAULT_REPEAT_SPEC } : null)}
        />

        {spec ? (
          <>
            <div className="mm-row-2">
              <NumberField
                label="장수"
                value={spec.count}
                min={REPEAT_LIMITS.count.min}
                max={REPEAT_LIMITS.count.max}
                step={1}
                suffix="장"
                disabled={locked}
                // 1 이하를 넣으면 꺼지는 대신 2 로 묶는다. 입력 도중 섹션이 사라지면 안 된다.
                onChange={(v) => set({ count: Math.max(REPEAT_LIMITS.count.min, Math.round(v)) }, 'count')}
              />
              <SelectField
                label="모양"
                value={spec.mode}
                options={MODE_OPTIONS}
                disabled={locked}
                ariaLabel="늘어놓는 모양"
                onChange={(mode) =>
                  setLayerRepeat(layer.id, {
                    mode,
                    // 모양을 바꾼 직후에 아무 일도 안 일어난 것처럼 보이면 안 된다.
                    // 바둑판인데 세로 간격이 0 이면 줄이 전부 겹치고, 둥글게인데 각도가
                    // 0 이면 전부 한자리에 포개진다. 그때만 쓸 만한 값을 채운다.
                    ...(mode === 'grid' && spec.dy === 0 ? { dy: Math.abs(spec.dx) || 60 } : {}),
                    ...(mode === 'radial' && spec.rotate === 0
                      ? { rotate: Math.round((360 / spec.count) * 10) / 10 }
                      : {}),
                  })
                }
              />
            </div>

            {spec.mode === 'radial' ? (
              <NumberField
                label="한 장마다 도는 각도"
                value={spec.rotate}
                min={REPEAT_LIMITS.rotate.min}
                max={REPEAT_LIMITS.rotate.max}
                step={1}
                suffix="도"
                disabled={locked}
                hint={`캔버스 가운데를 축으로 돕니다. 레이어를 가운데에서 떨어뜨려 놓아야 원이 됩니다. 한 바퀴를 고르게 채우려면 ${Math.round((360 / spec.count) * 10) / 10}도.`}
                onChange={(v) => set({ rotate: v }, 'rotate')}
              />
            ) : (
              <>
                <div className="mm-row-2">
                  <NumberField
                    label="가로 간격"
                    value={spec.dx}
                    min={REPEAT_LIMITS.offset.min}
                    max={REPEAT_LIMITS.offset.max}
                    step={1}
                    suffix="px"
                    disabled={locked}
                    onChange={(v) => set({ dx: v }, 'dx')}
                  />
                  <NumberField
                    label="세로 간격"
                    value={spec.dy}
                    min={REPEAT_LIMITS.offset.min}
                    max={REPEAT_LIMITS.offset.max}
                    step={1}
                    suffix="px"
                    disabled={locked}
                    onChange={(v) => set({ dy: v }, 'dy')}
                  />
                </div>
                <div className="mm-row-2">
                  {spec.mode === 'grid' ? (
                    <NumberField
                      label="한 줄 장수"
                      value={spec.columns}
                      min={REPEAT_LIMITS.columns.min}
                      max={REPEAT_LIMITS.columns.max}
                      step={1}
                      suffix="장"
                      disabled={locked}
                      onChange={(v) => set({ columns: Math.max(1, Math.round(v)) }, 'columns')}
                    />
                  ) : null}
                  <NumberField
                    label="한 장마다 회전"
                    value={spec.rotate}
                    min={REPEAT_LIMITS.rotate.min}
                    max={REPEAT_LIMITS.rotate.max}
                    step={1}
                    suffix="도"
                    disabled={locked}
                    onChange={(v) => set({ rotate: v }, 'rotate')}
                  />
                </div>
              </>
            )}

            <div className="mm-row-2">
              <NumberField
                label="한 장마다 크기"
                value={Math.round(spec.scale * 100)}
                min={REPEAT_LIMITS.scale.min * 100}
                max={REPEAT_LIMITS.scale.max * 100}
                step={1}
                suffix="%"
                disabled={locked}
                onChange={(v) => set({ scale: v / 100 }, 'scale')}
              />
              <NumberField
                label="한 장마다 불투명도"
                value={Math.round(spec.fade * 100)}
                min={0}
                max={100}
                step={1}
                suffix="%"
                disabled={locked}
                onChange={(v) => set({ fade: v / 100 }, 'fade')}
              />
            </div>

            <NumberField
              label="한 장마다 시간 차이"
              value={spec.stagger}
              min={REPEAT_LIMITS.stagger.min}
              max={REPEAT_LIMITS.stagger.max}
              step={1}
              suffix="프레임"
              disabled={locked}
              hint={
                spec.stagger === 0
                  ? '0 이면 전부 같은 순간입니다. 값을 주면 뒤 장일수록 늦게 움직여 잔상이나 차례로 나타나는 줄이 됩니다.'
                  : `뒤 장일수록 ${(Math.abs(spec.stagger) / (fps > 0 ? fps : 25)).toFixed(2)}초씩 ${spec.stagger > 0 ? '늦게' : '먼저'} 움직입니다.`
              }
              onChange={(v) => set({ stagger: Math.round(v) }, 'stagger')}
            />
          </>
        ) : null}
      </div>
    </section>
  )
}

export default RepeatSection
