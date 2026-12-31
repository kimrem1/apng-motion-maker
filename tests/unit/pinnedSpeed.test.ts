/**
 * 길이 못박기 (timeline.durationPinned).
 *
 * 트랜스포트 바에 90 을 넣어 뒀는데 모션 속도를 올렸다고 길이가 70 으로 바뀌면,
 * "이 길이를 지켜 달라" 는 선언이 속도 노브 하나에 무너진다. 여기서 지키는 계약은
 * 넷이다.
 *
 *   1. 길이를 직접 입력하면 못박힌다. 기계적 경로(pin: false)는 못박지 않는다.
 *   2. 못박은 문서에서는 **어떤 프리셋을 어떤 속도로 적용해도** 전체 프레임 수와
 *      fps 가 한 프레임도 안 바뀐다.
 *   3. 그래도 속도는 살아 있다. 이음새형은 그 길이 안에서 더 잘게 돌고,
 *      등장형은 더 일찍 끝난다.
 *   4. 같은 조작을 반복해도 결과가 흘러가지 않는다.
 */

import { describe, expect, it } from 'vitest'

import { createEmptyProject, createImageLayer, resetIdCounter } from '@/core/factory.ts'
import { SPEED_MIN, type AssetRef } from '@/core/types.ts'
import { effectLocalFrame, isEffectActiveAt } from '@/effects/registry.ts'
import { MOTION_PRESETS } from '@/motions/registry.ts'
import { applyPresetToLayer } from '@/motions/apply.ts'
import { migrateProject } from '@/project/migrate.ts'
import { buildShapeScene, createSceneContext } from '@/shapes/registry.ts'
import { SHAPE_SCENES } from '@/shapes/registry.ts'
import { useDocumentStore } from '@/state/document.ts'
import { usePresetUiStore } from '@/state/presetUi.ts'
import { useUiStore } from '@/state/ui.ts'
import { applyPresetToDocument } from '@/state/presetActions.ts'

const SIZE = 500

function reset(): void {
  resetIdCounter()
  const doc = createEmptyProject()
  const asset: AssetRef = {
    id: 'a1', name: 'p.png', storeKey: 'm', naturalW: SIZE, naturalH: SIZE, hasAlpha: true,
  }
  doc.assets.push(asset)
  const layer = createImageLayer(asset, 0)
  doc.layers.push(layer)
  doc.canvas.w = SIZE
  doc.canvas.h = SIZE
  useDocumentStore.getState().replaceDocument(doc)
  useUiStore.setState({ selectedLayerId: layer.id })
  usePresetUiStore.setState({ appliedId: null, strength: 0.5, speed: 1 })
}

function applyAt(presetId: string, speed: number) {
  usePresetUiStore.getState().setSpeed(speed)
  applyPresetToDocument(presetId)
  const d = useDocumentStore.getState().doc
  return { frames: d.timeline.durationFrames, fps: d.timeline.fps }
}

describe('못박기 표시', () => {
  it('길이를 직접 입력하면 못박힌다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(90)
    expect(useDocumentStore.getState().doc.timeline.durationPinned).toBe(true)
  })

  it('기계적 경로(pin: false)는 못박지 않는다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(90, { pin: false })
    expect(useDocumentStore.getState().doc.timeline.durationPinned).toBeUndefined()
  })

  it('자물쇠 버튼으로 켜고 끈다. 끄면 키 자체가 사라진다', () => {
    reset()
    useDocumentStore.getState().setDurationPinned(true)
    expect(useDocumentStore.getState().doc.timeline.durationPinned).toBe(true)
    useDocumentStore.getState().setDurationPinned(false)
    expect('durationPinned' in useDocumentStore.getState().doc.timeline).toBe(false)
  })

  it('저장 파일을 왕복해도 표시가 살아남고, true 가 아닌 값은 걸러진다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(90)
    const doc = useDocumentStore.getState().doc

    const round = migrateProject(JSON.stringify(doc)).doc
    expect(round.timeline.durationPinned).toBe(true)

    const dirty = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>
    ;(dirty.timeline as Record<string, unknown>).durationPinned = 'yes'
    const cleaned = migrateProject(JSON.stringify(dirty)).doc
    expect('durationPinned' in cleaned.timeline).toBe(false)
  })
})

describe('못박은 문서에서의 프리셋 적용', () => {
  it('전 프리셋 x 속도 4단에서 전체 프레임 수와 fps 가 한 프레임도 안 바뀐다', () => {
    const broke: string[] = []
    for (const p of MOTION_PRESETS) {
      for (const speed of [SPEED_MIN, 0.5, 1, 2]) {
        reset()
        useDocumentStore.getState().setFps(25)
        useDocumentStore.getState().setDurationFrames(90)
        const r = applyAt(p.id, speed)
        if (r.frames !== 90 || r.fps !== 25) {
          broke.push(`${p.id} x${speed} -> ${r.frames}f ${r.fps}fps`)
        }
      }
    }
    expect(broke).toEqual([])
  })

  it('90 에 못박고 속도를 빠르게 해도 90 그대로다 (버그 재현 경로)', () => {
    reset()
    applyAt('zoom.slowIn', 1)
    useDocumentStore.getState().setDurationFrames(90)
    const r = applyAt('zoom.slowIn', 1.5)
    expect(r.frames).toBe(90)
  })

  it('트랙 키는 전부 못박은 길이 안에 있고 오름차순이다', () => {
    for (const p of MOTION_PRESETS) {
      for (const speed of [0.5, 1, 2]) {
        reset()
        useDocumentStore.getState().setDurationFrames(80)
        applyAt(p.id, speed)
        const doc = useDocumentStore.getState().doc
        const layer = doc.layers[0]!
        for (const track of layer.tracks) {
          let prev = -1
          for (const key of track.keys) {
            const where = `${p.id} x${speed} ${track.prop}`
            expect(key.f, where).toBeGreaterThan(prev)
            expect(key.f, where).toBeLessThanOrEqual(80)
            prev = key.f
          }
        }
      }
    }
  })

  it('이음새형(모디파이어)은 속도를 올리면 같은 길이 안에서 박자가 빨라진다', () => {
    const doc = (() => {
      reset()
      useDocumentStore.getState().setDurationFrames(90)
      return useDocumentStore.getState().doc
    })()
    const layerId = doc.layers[0]!.id

    const at1 = applyPresetToLayer({ doc, layerId, presetId: 'shake.camera', strength: 0.5, speed: 1 })
    const at2 = applyPresetToLayer({ doc, layerId, presetId: 'shake.camera', strength: 0.5, speed: 2 })
    expect(at1.durationFrames).toBe(90)
    expect(at2.durationFrames).toBe(90)

    // 모디파이어는 문서 전체를 한 바퀴로 평가된다. 빠른 쪽이 주기 수를 더 갖는다.
    const cycles1 = at1.modifiers.reduce((n, m) => n + m.cycles, 0)
    const cycles2 = at2.modifiers.reduce((n, m) => n + m.cycles, 0)
    expect(at1.modifiers.length).toBeGreaterThan(0)
    expect(cycles2).toBeGreaterThan(cycles1)
  })

  it('이음새형(트랙)은 속도를 올리면 같은 길이 안에서 더 잘게 돈다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(90)
    const doc = useDocumentStore.getState().doc
    const layerId = doc.layers[0]!.id

    // 트랙을 실제로 내는 이음새 프리셋을 카탈로그에서 찾는다. 특정 id 에 못박으면
    // 프리셋 개편 때마다 이 테스트가 엉뚱한 이유로 깨진다.
    const sample = MOTION_PRESETS.find((p) => {
      if (p.loopSafe !== 'seamless') return false
      const r = applyPresetToLayer({ doc, layerId, presetId: p.id, strength: 0.5, speed: 1 })
      return r.tracks.some((t) => t.keys.length >= 3)
    })
    expect(sample).toBeDefined()

    const at1 = applyPresetToLayer({ doc, layerId, presetId: sample!.id, strength: 0.5, speed: 1 })
    const at2 = applyPresetToLayer({ doc, layerId, presetId: sample!.id, strength: 0.5, speed: 2 })
    const keys1 = at1.tracks.reduce((n, t) => n + t.keys.length, 0)
    const keys2 = at2.tracks.reduce((n, t) => n + t.keys.length, 0)
    expect(keys2).toBeGreaterThan(keys1)
  })

  it('등장형은 속도를 올리면 더 일찍 끝나고 남는 구간은 멈춘다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(90)
    const doc = useDocumentStore.getState().doc
    const layerId = doc.layers[0]!.id

    const lastMovingKey = (r: ReturnType<typeof applyPresetToLayer>): number =>
      Math.max(...r.tracks.map((t) => t.keys[t.keys.length - 1]?.f ?? 0))

    const slow = applyPresetToLayer({ doc, layerId, presetId: 'fade.in', strength: 0.5, speed: 0.5 })
    const fast = applyPresetToLayer({ doc, layerId, presetId: 'fade.in', strength: 0.5, speed: 2 })
    expect(slow.durationFrames).toBe(90)
    expect(fast.durationFrames).toBe(90)
    expect(lastMovingKey(fast)).toBeLessThan(lastMovingKey(slow))
  })

  it('같은 속도로 여러 번 적용해도 결과가 흘러가지 않는다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(90)
    const first = applyAt('shake.camera', 1.5)
    const tracks1 = JSON.stringify(useDocumentStore.getState().doc.layers[0]!.tracks.map((t) => t.keys))
    applyAt('shake.camera', 1.5)
    const second = applyAt('shake.camera', 1.5)
    const tracks2 = JSON.stringify(useDocumentStore.getState().doc.layers[0]!.tracks.map((t) => t.keys))
    expect(second).toEqual(first)
    expect(tracks2).toBe(tracks1)
  })

  it('속도를 왕복해도 길이는 못박은 값 그대로다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(90)
    applyAt('zoom.slowIn', 1)
    applyAt('zoom.slowIn', SPEED_MIN)
    applyAt('zoom.slowIn', 2)
    const r = applyAt('zoom.slowIn', 1)
    expect(r.frames).toBe(90)
  })

  it('못박기를 풀면 예전처럼 속도가 길이를 정한다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(90)
    applyAt('zoom.slowIn', 1)
    useDocumentStore.getState().setDurationPinned(false)
    const fast = applyAt('zoom.slowIn', 2)
    expect(fast.frames).toBeLessThan(90)
  })
})

describe('못박은 문서에서의 도형 세트', () => {
  it('hardFit 이면 아주 느린 속도에서도 길이를 늘리지 않는다', () => {
    for (const scene of SHAPE_SCENES) {
      for (const speed of [SPEED_MIN, 0.3, 1, 2]) {
        const out = buildShapeScene(
          scene.id,
          createSceneContext({ fitFrames: 40, fps: 25, speed, hardFit: true }),
        )
        expect(out?.durationFrames, `${scene.id} x${speed}`).toBe(40)
      }
    }
  })
})

/**
 * 효과도 모션과 같은 박자로 되풀이한다 (EffectInstance.period).
 *
 * 못박은 문서에서 모션은 한 주기를 여러 번 이어 붙인다. 효과가 문서 전체를 한 바퀴로
 * 세면 물결은 느려지고 속도 슬라이더는 아무 일도 하지 않는다.
 */
describe('못박은 문서의 효과 박자', () => {
  const effectsOf = () => useDocumentStore.getState().doc.layers[0]!.effects

  it('이음새형 프리셋의 효과는 주기마다 되풀이된다', () => {
    reset()
    const store = useDocumentStore.getState()
    store.setFps(25)
    store.setDurationFrames(100)
    applyAt('glitch.wave', 1)
    const slow = effectsOf().find((e) => e.period !== undefined)
    expect(slow).toBeDefined()
    // 한 바퀴 길이의 정수 배가 문서 길이다. 그래야 문서 끝에서 이음새가 맞는다.
    const reps = 100 / slow!.period!
    expect(reps).toBeGreaterThan(1)
    expect(Math.abs(reps - Math.round(reps))).toBeLessThan(1e-9)

    // 속도를 올리면 한 바퀴가 짧아진다.
    applyAt('glitch.wave', 2)
    const fast = effectsOf().find((e) => e.period !== undefined)
    expect(fast!.period!).toBeLessThan(slow!.period!)
  })

  it('효과의 구간도 한 바퀴 안에서 되풀이된다', () => {
    const fx = {
      id: 'e1', type: 'fx.grain', enabled: true, seed: 1, holdFrames: 1, requiresHistory: false,
      range: [2, 5] as [number, number], period: 12.5, params: {},
    }
    const active = Array.from({ length: 50 }, (_, f) => isEffectActiveAt(fx, f))
    // 0, 12.5, 25, 37.5 에서 새 바퀴가 시작한다. 바퀴마다 같은 자리에서 켜진다.
    expect(active.slice(0, 8)).toEqual([false, false, true, true, true, true, false, false])
    expect(active[25 + 2]).toBe(true)
    expect(active[25 + 6]).toBe(false)
    expect(active[25]).toBe(false)
    expect(effectLocalFrame(fx, 25)).toBeCloseTo(0, 6)
  })

  it('한 바퀴 길이는 저장 파일을 왕복한다. 뜻 없는 값은 키를 남기지 않는다', () => {
    reset()
    const store = useDocumentStore.getState()
    store.setFps(25)
    store.setDurationFrames(100)
    applyAt('glitch.wave', 1)
    const doc = useDocumentStore.getState().doc
    const back = migrateProject(JSON.parse(JSON.stringify(doc))).doc
    expect(back.layers[0]!.effects.map((e) => e.period)).toEqual(doc.layers[0]!.effects.map((e) => e.period))

    const raw = JSON.parse(JSON.stringify(doc))
    raw.layers[0].effects[0].period = 1
    expect('period' in migrateProject(raw).doc.layers[0]!.effects[0]!).toBe(false)
  })

  it('조합 프리셋의 부품이 긴 주기 끝까지 키를 놓는다', () => {
    reset()
    const store = useDocumentStore.getState()
    store.setFps(30)
    store.setDurationFrames(240)
    applyAt('combo.driftSway', 0.5)
    const layer = useDocumentStore.getState().doc.layers[0]!
    const lastKey = Math.max(...layer.tracks.flatMap((t) => t.keys.map((k) => k.f)))
    // 예전에는 부품의 키가 120 에서 끊겨 뒤쪽 4초가 멈춰 있었다.
    expect(lastKey).toBeGreaterThan(200)
  })
})

describe('못박은 문서의 등장은 남는 길이만큼 머문다', () => {
  /** 프리셋이 심은 트랙의 마지막 키 프레임. */
  function arrival(): number {
    const layer = useDocumentStore.getState().doc.layers[0]!
    return Math.max(...layer.tracks.map((t) => t.keys[t.keys.length - 1]!.f))
  }

  it('권장 움직임 길이로 못박으면 그 길이를 전부 써서 들어온다', () => {
    // 톡 튀며 등장의 움직임은 0.64초, 25fps 에서 16 프레임이다.
    reset()
    useDocumentStore.getState().setDurationFrames(16)
    expect(applyAt('zoom.pop', 1).frames).toBe(16)
    expect(arrival()).toBe(15)
  })

  it('더 길게 못박으면 등장 속도는 그대로이고 남는 구간을 서 있는다', () => {
    reset()
    useDocumentStore.getState().setDurationFrames(60)
    expect(applyAt('zoom.pop', 1).frames).toBe(60)
    expect(arrival()).toBe(15)
    // 글자 등장도 같은 규칙이다. 움직임 1초 = 25 프레임.
    reset()
    useDocumentStore.getState().setDurationFrames(60)
    applyAt('text.pop', 1)
    const layer = useDocumentStore.getState().doc.layers[0]!
    const charIn = layer.tracks.find((t) => t.prop === 'charIn')!
    expect(charIn.keys[charIn.keys.length - 1]!.f).toBeLessThan(40)
  })

  it('못박지 않은 문서는 움직인 만큼 머문다', () => {
    reset()
    expect(applyAt('zoom.pop', 1).frames).toBe(32)
    expect(arrival()).toBe(15)
  })
})
