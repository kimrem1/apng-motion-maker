/**
 * C 스테이지의 "꾸밈" 이펙트. 외곽선, 외곽 광채, 그림자, 색조 돌리기.
 *
 * finish.ts 와 같은 계약을 따른다 (그 파일의 머리주석). 진입점은
 * `vec4 grade_<token>(vec4 c, vec2 uv)` 이고 c 는 premultiplied 다.
 *
 * 앞의 셋은 실루엣 바깥에 무언가를 그린다. 그래서 이웃 픽셀을 읽고(fusable: false)
 * 알파를 늘린다(preservesAlpha: false). 셋 다 원본 **뒤에** 깐다.
 * premultiplied 라 over 합성은 `앞 + 뒤 * (1 - 앞.a)` 한 줄이다.
 *
 * 표본은 전부 황금각 나선으로 뽑는다. 격자로 뽑으면 반경이 커질 때 줄무늬가 선다.
 * 표본 자리는 uv 와 유니폼만으로 정해지므로 프리뷰와 내보내기가 같다.
 */

import type { EffectDef, EffectUniformContext } from '@/effects/types.ts'

function pv(ctx: EffectUniformContext, key: string, fallback: number): number {
  const v = ctx.params[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** 색은 0xRRGGBB 정수로 저장한다 (finish.ts 의 rgbOf 와 같다). */
function rgbOf(packed: number): [number, number, number] {
  const v = Math.max(0, Math.min(0xffffff, Math.round(packed))) | 0
  return [((v >> 16) & 0xff) / 255, ((v >> 8) & 0xff) / 255, (v & 0xff) / 255]
}

const DEG2RAD = Math.PI / 180

/**
 * 패스의 uv 는 y 가 위로 자란다(GL 텍스처 좌표). 사용자에게 보이는 각도는
 * 화면 좌표(90° 가 아래)라 y 를 뒤집어 넘긴다.
 */
const SHADOW_Y = -1

// ---------------------------------------------------------------------------
// 외곽선
// ---------------------------------------------------------------------------

/**
 * 실루엣을 바깥으로 부풀려 그 자리에 색을 채운다. 스티커의 흰 테두리가 이것이다.
 *
 * 부풀리기는 "반경 안에 알파가 있는 픽셀이 하나라도 있는가" 이다. 평균이 아니라
 * 최댓값을 쓴다. 평균을 내면 테두리가 아니라 번진 그림자가 된다.
 *
 * 원을 한 겹만 돌면 굵은 테두리에서 가는 획(머리카락, 글자 삐침)을 건너뛴다.
 * 반경을 세 겹으로 나눠 돌아 그 틈을 메운다.
 */
const OUTLINE_CHUNK = /* glsl */ `
uniform float u_fx_outline_width;    // px
uniform vec3  u_fx_outline_color;
uniform float u_fx_outline_opacity;
uniform float u_fx_outline_soft;

float fx_outline_alpha(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return texture(u_image, uv).a;
}

vec4 grade_fx_outline(vec4 c, vec2 uv) {
  float w = u_fx_outline_width;
  if (w <= 0.0 || u_fx_outline_opacity <= 0.0) return c;

  float grown = c.a;
  const int RING = 16;
  for (int ring = 1; ring <= 3; ring++) {
    float r = w * float(ring) / 3.0;
    // 겹마다 반 칸씩 돌려 놓는다. 같은 각도에 서면 방사형 틈이 그대로 남는다.
    float phase = float(ring) * 0.19634954;
    for (int i = 0; i < RING; i++) {
      float a = phase + 6.28318530718 * float(i) / float(RING);
      grown = max(grown, fx_outline_alpha(uv + vec2(cos(a), sin(a)) * r / u_resolution));
    }
  }
  // soft 0 이면 칼같은 테두리. 올리면 바깥 가장자리가 풀린다.
  float k = clamp(u_fx_outline_soft, 0.0, 1.0);
  float edge = smoothstep(0.5 - 0.5 * k, 0.5 + 0.5 * k * 0.98 + 0.01, grown);
  float a = edge * clamp(u_fx_outline_opacity, 0.0, 1.0);
  vec4 line = vec4(u_fx_outline_color * a, a);
  return c + line * (1.0 - c.a);
}
`

const outline: EffectDef = {
  id: 'fx.outline',
  label: '외곽선',
  hint: '그림 둘레에 테두리를 두른다. 스티커의 흰 테두리가 이것이다.',
  stage: 'C',
  cost: 'low',
  preservesAlpha: false,
  fusable: false,
  fn: 'grade_fx_outline',
  chunk: OUTLINE_CHUNK,
  params: [
    { key: 'width', label: '굵기', type: 'number', min: 0, max: 40, step: 0.5, unit: 'px', default: 6 },
    { key: 'color', label: '색', type: 'color', default: 0xffffff },
    { key: 'opacity', label: '불투명도', type: 'number', min: 0, max: 1, step: 0.01, default: 1 },
    { key: 'soft', label: '가장자리 풀기', type: 'number', min: 0, max: 1, step: 0.01, default: 0.15 },
  ],
  uniforms: [
    { name: 'u_fx_outline_width', type: 'float', value: (c) => pv(c, 'width', 6) },
    { name: 'u_fx_outline_color', type: 'vec3', value: (c) => rgbOf(pv(c, 'color', 0xffffff)) },
    { name: 'u_fx_outline_opacity', type: 'float', value: (c) => pv(c, 'opacity', 1) },
    { name: 'u_fx_outline_soft', type: 'float', value: (c) => pv(c, 'soft', 0.15) },
  ],
}

// ---------------------------------------------------------------------------
// 외곽 광채
// ---------------------------------------------------------------------------

/**
 * 실루엣을 흐려 색을 입힌 뒤 원본 뒤에 깐다. 네온사인의 번지는 빛.
 *
 * '번지는 빛' 과 무엇이 다른가
 *
 * 번지는 빛은 그림의 밝은 부분이 제 색으로 번진다. 어두운 그림은 번질 것이 없다.
 * 이쪽은 밝기와 상관없이 **형태**가 고른 한 색으로 빛난다. 검은 글자에도 걸린다.
 *
 * 세기가 1 을 넘으면 실루엣 가까이가 포화되어 심지가 생긴다. 네온의 그 심지다.
 * 맥박을 켜면 루프당 정수 번 숨을 쉰다. 정수가 아니면 이음매에서 튄다.
 */
const GLOW_CHUNK = /* glsl */ `
uniform float u_fx_glow_radius;    // px
uniform vec3  u_fx_glow_color;
uniform float u_fx_glow_amount;
uniform float u_fx_glow_pulse;     // 0..1, 이미 시간이 반영된 배율
uniform int   u_fx_glow_taps;

float fx_glow_alpha(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return texture(u_image, uv).a;
}

vec4 grade_fx_glow(vec4 c, vec2 uv) {
  int taps = clamp(u_fx_glow_taps, 1, 48);
  if (taps < 2 || u_fx_glow_radius <= 0.0 || u_fx_glow_amount <= 0.0) return c;

  float acc = c.a;
  float count = 1.0;
  const float GOLDEN = 2.39996323;
  for (int i = 1; i < 48; i++) {
    if (i >= taps) break;
    float fi = float(i);
    float r = sqrt(fi / float(taps - 1)) * u_fx_glow_radius;
    float a = fi * GOLDEN;
    acc += fx_glow_alpha(uv + vec2(cos(a), sin(a)) * r / u_resolution);
    count += 1.0;
  }
  float g = clamp(acc / count * u_fx_glow_amount * u_fx_glow_pulse, 0.0, 1.0);
  vec4 halo = vec4(u_fx_glow_color * g, g);
  return c + halo * (1.0 - c.a);
}
`

/** 맥박 배율. 주기가 0 이면 늘 1 이다. */
function glowPulse(c: EffectUniformContext): number {
  const cycles = Math.max(0, Math.round(pv(c, 'pulse', 0)))
  if (cycles === 0) return 1
  const dur = Math.max(1, c.durationFrames)
  const depth = Math.min(1, Math.max(0, pv(c, 'pulseDepth', 0.5)))
  const wave = 0.5 + 0.5 * Math.cos((2 * Math.PI * cycles * c.effFrame) / dur)
  return 1 - depth * (1 - wave)
}

const glow: EffectDef = {
  id: 'fx.glow',
  label: '외곽 광채',
  hint: '형태 둘레가 한 색으로 빛난다. 네온사인, 후광, 강조 테두리에 쓴다.',
  stage: 'C',
  cost: 'low',
  preservesAlpha: false,
  fusable: false,
  fn: 'grade_fx_glow',
  chunk: GLOW_CHUNK,
  params: [
    { key: 'radius', label: '번지는 반경', type: 'number', min: 0, max: 80, step: 0.5, unit: 'px', default: 24 },
    { key: 'color', label: '색', type: 'color', default: 0x66e0ff },
    { key: 'amount', label: '세기', type: 'number', min: 0, max: 4, step: 0.05, default: 2.2 },
    { key: 'pulse', label: '맥박 (루프당 횟수)', type: 'number', min: 0, max: 8, step: 1, default: 0 },
    { key: 'pulseDepth', label: '맥박 깊이', type: 'number', min: 0, max: 1, step: 0.01, default: 0.5 },
    { key: 'taps', label: '표본 수', type: 'number', min: 8, max: 48, step: 1, default: 32 },
  ],
  uniforms: [
    { name: 'u_fx_glow_radius', type: 'float', value: (c) => pv(c, 'radius', 24) },
    { name: 'u_fx_glow_color', type: 'vec3', value: (c) => rgbOf(pv(c, 'color', 0x66e0ff)) },
    { name: 'u_fx_glow_amount', type: 'float', value: (c) => pv(c, 'amount', 2.2) },
    { name: 'u_fx_glow_pulse', type: 'float', value: glowPulse },
    {
      name: 'u_fx_glow_taps',
      type: 'int',
      value: (c) => Math.min(48, Math.max(2, Math.round(pv(c, 'taps', 32)))),
    },
  ],
}

// ---------------------------------------------------------------------------
// 그림자
// ---------------------------------------------------------------------------

/**
 * 실루엣을 한쪽으로 밀고 흐려 원본 뒤에 깐다.
 *
 * 흐림이 0 이면 표본 하나로 끝나는 딱딱한 그림자다. 만화식 "밀린 그림자" 가 된다.
 * 각도는 화면 좌표다. 0° 가 오른쪽, 90° 가 아래다.
 */
const SHADOW_CHUNK = /* glsl */ `
uniform vec2  u_fx_shadow_offset;   // px. 그림자가 떨어지는 쪽
uniform float u_fx_shadow_blur;     // px
uniform vec3  u_fx_shadow_color;
uniform float u_fx_shadow_opacity;
uniform int   u_fx_shadow_taps;

float fx_shadow_alpha(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return texture(u_image, uv).a;
}

vec4 grade_fx_shadow(vec4 c, vec2 uv) {
  if (u_fx_shadow_opacity <= 0.0) return c;
  // 그림자 자리에서 보면 원본은 반대쪽에 있다.
  vec2 base = uv - u_fx_shadow_offset / u_resolution;

  float acc = fx_shadow_alpha(base);
  float count = 1.0;
  int taps = clamp(u_fx_shadow_taps, 1, 48);
  if (u_fx_shadow_blur > 0.0) {
    const float GOLDEN = 2.39996323;
    for (int i = 1; i < 48; i++) {
      if (i >= taps) break;
      float fi = float(i);
      float r = sqrt(fi / float(taps - 1)) * u_fx_shadow_blur;
      float a = fi * GOLDEN;
      acc += fx_shadow_alpha(base + vec2(cos(a), sin(a)) * r / u_resolution);
      count += 1.0;
    }
  }
  float s = acc / count * clamp(u_fx_shadow_opacity, 0.0, 1.0);
  vec4 shade = vec4(u_fx_shadow_color * s, s);
  return c + shade * (1.0 - c.a);
}
`

const shadow: EffectDef = {
  id: 'fx.shadow',
  label: '그림자',
  hint: '그림 뒤에 그림자를 깐다. 흐림을 0 으로 두면 만화식 밀린 그림자가 된다.',
  stage: 'C',
  cost: 'low',
  preservesAlpha: false,
  fusable: false,
  fn: 'grade_fx_shadow',
  chunk: SHADOW_CHUNK,
  params: [
    { key: 'distance', label: '거리', type: 'number', min: 0, max: 80, step: 0.5, unit: 'px', default: 8 },
    { key: 'angle', label: '방향', type: 'number', min: -180, max: 180, step: 1, unit: '°', default: 45 },
    { key: 'blur', label: '흐림', type: 'number', min: 0, max: 60, step: 0.5, unit: 'px', default: 10 },
    { key: 'color', label: '색', type: 'color', default: 0x000000 },
    { key: 'opacity', label: '불투명도', type: 'number', min: 0, max: 1, step: 0.01, default: 0.55 },
    { key: 'taps', label: '표본 수', type: 'number', min: 8, max: 48, step: 1, default: 32 },
  ],
  uniforms: [
    {
      name: 'u_fx_shadow_offset',
      type: 'vec2',
      value: (c) => {
        const d = pv(c, 'distance', 8)
        const a = pv(c, 'angle', 45) * DEG2RAD
        return [Math.cos(a) * d, Math.sin(a) * d * SHADOW_Y]
      },
    },
    { name: 'u_fx_shadow_blur', type: 'float', value: (c) => pv(c, 'blur', 10) },
    { name: 'u_fx_shadow_color', type: 'vec3', value: (c) => rgbOf(pv(c, 'color', 0x000000)) },
    { name: 'u_fx_shadow_opacity', type: 'float', value: (c) => pv(c, 'opacity', 0.55) },
    {
      name: 'u_fx_shadow_taps',
      type: 'int',
      value: (c) => Math.min(48, Math.max(2, Math.round(pv(c, 'taps', 32)))),
    },
  ],
}

// ---------------------------------------------------------------------------
// 색조 돌리기
// ---------------------------------------------------------------------------

/**
 * 색상환을 돌린다. 순환을 켜면 루프 동안 색이 한 바퀴(또는 여러 바퀴) 돈다.
 *
 * 회전은 회색 축(1,1,1) 둘레의 3차원 회전이다. HSV 로 갔다 오는 것보다 싸고
 * 밝기가 덜 출렁인다. 무채색(흰색, 검정, 회색)은 축 위에 있어 변하지 않는다.
 *
 * 순환 횟수는 정수여야 한다. 한 루프에 정확히 그만큼 돌아야 이음매가 없다.
 */
const HUE_CHUNK = /* glsl */ `
uniform float u_fx_hue_angle;    // rad
uniform float u_fx_hue_amount;

vec4 grade_fx_hue(vec4 c, vec2 uv) {
  if (c.a <= 0.0 || u_fx_hue_amount <= 0.0) return c;
  vec4 s = unpremul(c);
  float ca = cos(u_fx_hue_angle);
  float sa = sin(u_fx_hue_angle);
  vec3 k = vec3(0.57735026919);
  // 로드리게스 회전
  vec3 v = s.rgb * ca + cross(k, s.rgb) * sa + k * dot(k, s.rgb) * (1.0 - ca);
  v = mix(s.rgb, clamp(v, 0.0, 1.0), clamp(u_fx_hue_amount, 0.0, 1.0));
  return premul(vec4(v, c.a));
}
`

const hue: EffectDef = {
  id: 'fx.hue',
  label: '색조 돌리기',
  hint: '색상환을 돌린다. 순환을 켜면 무지개처럼 색이 계속 바뀐다.',
  stage: 'C',
  cost: 'free',
  preservesAlpha: true,
  fn: 'grade_fx_hue',
  chunk: HUE_CHUNK,
  params: [
    { key: 'shift', label: '색조', type: 'number', min: -180, max: 180, step: 1, unit: '°', default: 0 },
    { key: 'cycles', label: '순환 (루프당 바퀴)', type: 'number', min: -4, max: 4, step: 1, default: 1 },
    { key: 'amount', label: '세기', type: 'number', min: 0, max: 1, step: 0.01, default: 1 },
  ],
  uniforms: [
    {
      name: 'u_fx_hue_angle',
      type: 'float',
      value: (c) => {
        const dur = Math.max(1, c.durationFrames)
        const cycles = Math.round(pv(c, 'cycles', 1))
        return pv(c, 'shift', 0) * DEG2RAD + (2 * Math.PI * cycles * c.effFrame) / dur
      },
    },
    { name: 'u_fx_hue_amount', type: 'float', value: (c) => pv(c, 'amount', 1) },
  ],
}

/** finish.ts 가 C 스테이지 순서 안에 끼워 넣는다. */
export const STYLE_COLOR_EFFECTS: EffectDef[] = [hue]
export const STYLE_SHAPE_EFFECTS: EffectDef[] = [outline, glow, shadow]
