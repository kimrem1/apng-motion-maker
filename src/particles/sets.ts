/**
 * 연출 묶음. 파티클 여러 겹을 한 번에 넣는 조합이다.
 *
 * 있어 보이는 장면은 대개 한 겹이 아니다. 먼 것 / 가까운 것 / 빛, 이렇게 서너 겹이
 * 서로 다른 속도로 움직일 때 깊이가 생긴다. 그 조합을 사용자가 매번 손으로 쌓지
 * 않아도 되게 여기 적어 둔다.
 *
 * 각 겹은 "효과 + 빠른 스타일 + 덧붙이는 값" 이다. 스타일 이름은 config.ts 의 것과
 * 글자 그대로 같아야 한다 (tests/unit/particles.test.ts 가 검사한다).
 * layers 는 **아래에서 위로** 쌓이는 순서다.
 */
import type { EffectKey, ParticleSpec } from './types'
import { CFG, applyQuickStyle, defaultParticleSpec, normalizeParticleSpec } from './config'

export interface ParticleSetLayer {
  effect: EffectKey
  /** 레이어 이름. 없으면 효과 이름. */
  name?: string
  /** 이 효과의 빠른 스타일 이름 */
  style?: string
  patch?: Partial<ParticleSpec>
}

export interface ParticleSet {
  id: string
  name: string
  desc: string
  glyph: string
  layers: ParticleSetLayer[]
}

export const PARTICLE_SETS: ParticleSet[] = [
  {
    id: 'crows',
    name: '까마귀 오프닝',
    desc: '검은 새와 파편이 화면을 휩쓴다',
    glyph: '⋎',
    layers: [
      { effect: 'inkline', style: '물감 줄기', patch: { count: 5, hold: 2 } },
      { effect: 'shard', style: '검은 파편', patch: { hold: 2 } },
      { effect: 'flock', style: '까마귀 떼', patch: { hold: 2 } },
      { effect: 'sweep', style: '눈앞을 휙', patch: { hold: 2 } },
    ],
  },
  {
    id: 'party',
    name: '축하 파티',
    desc: '불꽃놀이 위로 색종이가 쏟아진다',
    glyph: '✺',
    layers: [
      { effect: 'firework', style: '불꽃놀이' },
      { effect: 'glitter', style: '금가루', patch: { count: 420 } },
      { effect: 'confetti', style: '축하 색종이' },
    ],
  },
  {
    id: 'spring',
    name: '벚꽃 봄날',
    desc: '햇살과 빛망울 사이로 꽃잎이 날린다',
    glyph: '❀',
    layers: [
      { effect: 'lightleak', style: '아침 햇살' },
      { effect: 'bokeh', patch: { colorMode: 'palette', palette: '봄', count: 50 } },
      { effect: 'petal', style: '벚꽃' },
    ],
  },
  {
    id: 'winter',
    name: '겨울밤',
    desc: '옅은 안개, 원근 있는 눈, 은빛 반짝임',
    glyph: '❆',
    layers: [
      { effect: 'fog', style: '옅은 연무' },
      { effect: 'glitter', style: '은가루', patch: { count: 320 } },
      { effect: 'snow', style: '원근 혼합' },
    ],
  },
  {
    id: 'magic',
    name: '마법 가루',
    desc: '감겨 도는 가루와 별빛',
    glyph: '✧',
    layers: [
      { effect: 'dust', style: '미세 반짝' },
      { effect: 'swirl', style: '마법 가루' },
      { effect: 'sparkle', style: '별가루', patch: { count: 90 } },
    ],
  },
  {
    id: 'fire',
    name: '불타는 밤',
    desc: '연기와 불빛 위로 불티가 솟는다',
    glyph: '♨',
    layers: [
      { effect: 'smoke', style: '모락모락', patch: { single: '#3a3028' } },
      { effect: 'lightleak', style: '필름 빛샘', patch: { count: 4 } },
      { effect: 'ember', style: '모닥불' },
    ],
  },
  {
    id: 'storm',
    name: '폭풍우',
    desc: '소나기와 안개, 그리고 번개',
    glyph: '☇',
    layers: [
      { effect: 'fog', style: '짙은 안개', patch: { opacityMul: 0.5 } },
      { effect: 'lightning', style: '천둥번개' },
      { effect: 'rain', style: '소나기' },
    ],
  },
  {
    id: 'impact',
    name: '만화 충격',
    desc: '집중선과 튀는 전기',
    glyph: '✹',
    layers: [
      { effect: 'speedline', style: '집중선', patch: { hold: 2 } },
      { effect: 'lightning', style: '전기 스파크' },
    ],
  },
  {
    id: 'dream',
    name: '꿈결',
    desc: '빛내림 속에 떠다니는 먼지와 빛망울',
    glyph: '☁',
    layers: [
      { effect: 'rays', style: '빛내림' },
      { effect: 'bokeh', style: '큰 빛망울', patch: { count: 36 } },
      { effect: 'dust', style: '햇살 먼지' },
    ],
  },
  {
    id: 'love',
    name: '두근두근',
    desc: '하트가 떠오르고 분홍 빛이 번진다',
    glyph: '♥',
    layers: [
      { effect: 'bokeh', patch: { single: '#ff9ec4', count: 40 } },
      { effect: 'float', style: '하트' },
      { effect: 'sparkle', style: '별가루', patch: { count: 70 } },
    ],
  },
  {
    id: 'starry',
    name: '별 헤는 밤',
    desc: '깜빡이는 별, 별똥별, 반딧불이',
    glyph: '☄',
    layers: [
      { effect: 'glitter', name: '별', style: '은가루', patch: { count: 520, variation: 0, ex2: 0.8 } },
      { effect: 'meteor', style: '별똥별' },
      { effect: 'firefly', style: '여름밤' },
    ],
  },
  {
    id: 'film',
    name: '필름 감성',
    desc: '새어 든 빛과 공기 중의 먼지',
    glyph: '▣',
    layers: [
      { effect: 'lightleak', style: '필름 빛샘' },
      { effect: 'dust', style: '실내 공기' },
    ],
  },
]

/**
 * 묶음 한 겹의 실제 spec. 기본값 → 빠른 스타일 → 덧붙이는 값 → 정규화 순서다.
 * 겹마다 시드를 다르게 준다. 같은 시드면 두 겹의 입자가 같은 자리에 겹쳐 태어난다.
 */
export function particleSetSpec(layer: ParticleSetLayer, index: number): ParticleSpec {
  let spec = defaultParticleSpec(layer.effect)
  if (layer.style) spec = applyQuickStyle(spec, layer.style)
  return normalizeParticleSpec({ ...spec, ...layer.patch, seed: 7 + index * 13 })
}

export function particleSetLayerName(layer: ParticleSetLayer): string {
  return layer.name ?? CFG[layer.effect].name
}
