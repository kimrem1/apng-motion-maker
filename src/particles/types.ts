/**
 * 파티클 오버레이 엔진의 공개 타입.
 *
 * ParticleSpec 하나가 한 오버레이의 모든 입력이다 — 같은 spec·크기·t 면
 * 언제나 같은 프레임이 나온다(엔진에 Math.random / Date.now 없음).
 */

export type EffectKey =
  | 'rain'
  | 'snow'
  | 'dust'
  | 'flare'
  | 'sparkle'
  | 'petal'
  | 'fog'
  | 'firefly'
  | 'bokeh'
  | 'ripple'
  | 'caustic'
  | 'bloom'
  // 아래는 뒤에 들어온 효과다. 그리는 코드는 extra.ts 에 있다.
  | 'confetti'
  | 'firework'
  | 'float'
  | 'ember'
  | 'meteor'
  | 'rays'
  | 'speedline'
  | 'glitter'
  | 'lightning'
  | 'smoke'
  | 'lightleak'
  | 'swirl'
  | 'flock'
  | 'sweep'
  | 'shard'
  | 'inkline'

export type ViewKey = 'flat' | 'toward' | 'ground'
export type BlendKey = 'normal' | 'screen'
export type ColorModeKey = 'single' | 'palette'

/** 효과 종류·시드·색 구성을 뺀 파라미터. CFG def 와 빠른 스타일 패치가 이 모양이다. */
export interface ParticleParams {
  count: number
  sizeMin: number
  sizeMax: number
  /** 크기 분포(원근). 0=균등, 1=작은 쪽 봉우리 + 얇은 큰 꼬리 */
  sizeDist: number
  depth: number
  speed: number
  opacityMul: number
  variation: number
  angle: number
  gust: number
  soft: number
  bokeh: number
  colorVar: number
  blend: BlendKey
  ex1: number
  ex2: number
  shape: string
  view: ViewKey
  viewX: number
  viewY: number
  persp: number
  tilt: number
  vpHole: number
  blurAmt: number
  blurFocus: number
  blurRand: number
  /**
   * 끊어 찍기. 이 프레임 수마다 한 번만 그림을 갱신한다. 1 이면 매 프레임이다.
   * 2 가 애니메이션의 "2컷 스텝" 이다. 손으로 그린 듯 툭툭 끊기고, 같은 프레임이
   * 이어지므로 결과 파일도 작아진다.
   */
  hold: number
}

export interface ParticleSpec extends ParticleParams {
  effect: EffectKey
  seed: number
  colorMode: ColorModeKey
  /** 단색 모드의 색 (hex) */
  single: string
  /** 팔레트 모드의 팔레트 키. PALETTES 에 없으면(예: '직접') customPal 을 쓴다. */
  palette: string
  /** 직접 팔레트 (hex 최대 8개) */
  customPal: string[]
}
