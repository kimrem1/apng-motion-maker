/**
 * 파티클 갤러리. 효과 하나를 고르면 그 기본값으로 레이어 한 장이 들어간다.
 * 연출 묶음은 여러 겹을 폴더 하나에 담아 한 번에 넣는다.
 *
 * 세부 조정(개수 / 크기 / 속도 / 시점 / 색 등 전부)은 인스펙터의 파티클 섹션이
 * 맡는다. 갤러리는 넣는 곳, 인스펙터는 다듬는 곳 — 도형 / 글자와 같은 분업이다.
 */

import { CFG, EFFECT_GROUPS } from '@/particles/config.ts'
import { PARTICLE_SETS } from '@/particles/sets.ts'
import type { EffectKey } from '@/particles/types.ts'
import { addParticleLayer, addParticleSet } from '@/state/particleActions.ts'
import { useUiStore } from '@/state/ui.ts'

/** 효과마다 다른 작은 글리프. 사진 없이도 무엇인지 짚이게 한다. */
const GLYPHS: Record<EffectKey, string> = {
  rain: '︳︳',
  snow: '❆',
  dust: '⋯',
  flare: '☀',
  sparkle: '✦',
  petal: '❀',
  fog: '≋',
  firefly: '⁘',
  bokeh: '◉',
  ripple: '◎',
  caustic: '𓂃',
  bloom: '✿',
  confetti: '▚',
  firework: '✺',
  float: '♥',
  ember: '⁂',
  meteor: '☄',
  rays: '▽',
  speedline: '✳',
  glitter: '⁜',
  lightning: '☇',
  smoke: '♨',
  lightleak: '◐',
  swirl: '◌',
  flock: '⋎',
  sweep: '◣',
  shard: '◤',
  inkline: '∿',
}

export function ParticleGallery() {
  const setPlaying = useUiStore((s) => s.setPlaying)

  function handleAdd(effect: EffectKey): void {
    const layerId = addParticleLayer(effect)
    // 넣자마자 움직이는 것을 보여 준다. 멈춘 파티클은 "아무 일도 안 일어났다" 로 보인다.
    if (layerId) setPlaying(true)
  }

  function handleSet(setId: string): void {
    if (addParticleSet(setId).length > 0) setPlaying(true)
  }

  return (
    <section className="mm-shape-panel" aria-labelledby="mm-particle-title">
      <h2 className="mm-section-title" id="mm-particle-title">
        파티클
      </h2>

      {EFFECT_GROUPS.map((group) => (
        <div key={group.label} className="mm-ptc-group">
          <h3 className="mm-ptc-group-title">{group.label}</h3>
          <div className="mm-shape-kinds" role="group" aria-label={`${group.label} 파티클 넣기`}>
            {group.keys.map((effect) => (
              <button
                key={effect}
                type="button"
                className="mm-shape-kind"
                title={CFG[effect].desc ? `${CFG[effect].name}: ${CFG[effect].desc}` : `${CFG[effect].name} 넣기`}
                onClick={() => handleAdd(effect)}
              >
                <span aria-hidden="true">{GLYPHS[effect]}</span>
                <span>{CFG[effect].name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}

      <p className="mm-shape-help">
        효과를 넣으면 캔버스 전체를 덮는 오버레이 레이어가 생깁니다. 개수 / 크기 / 속도 /
        시점 / 색 같은 세부 조정은 오른쪽 <strong>인스펙터</strong> 의 파티클 섹션에서 합니다.
      </p>

      <div className="mm-ptc-group">
        <h3 className="mm-ptc-group-title">연출 묶음</h3>
        <ul className="mm-shape-grid" aria-label="연출 묶음 넣기">
          {PARTICLE_SETS.map((set) => (
            <li key={set.id}>
              <button
                type="button"
                className="mm-shape-card"
                title={set.layers.map((l) => l.name ?? CFG[l.effect].name).join(' + ')}
                onClick={() => handleSet(set.id)}
              >
                <span className="mm-ptc-set-glyph" aria-hidden="true">
                  {set.glyph}
                </span>
                <span className="mm-shape-card-name">{set.name}</span>
                <span className="mm-shape-card-hint">{set.desc}</span>
                <span className="mm-shape-card-badge">{set.layers.length}겹</span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      <p className="mm-shape-help">
        묶음은 파티클 여러 겹을 <strong>폴더 하나</strong>에 담아 넣습니다. 실행취소 한 번으로
        통째로 빠지고, 겹마다 따로 다듬을 수 있습니다.
      </p>
    </section>
  )
}

export default ParticleGallery
