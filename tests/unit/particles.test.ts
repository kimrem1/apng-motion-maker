/**
 * 파티클 엔진 결정론 검증. 캔버스 없이 도는 부분만 다룬다.
 * PRNG 스트림, 입자 구성, 정수 주기 불변식, spec 정규화, 루프 길이 공식이다.
 */
import { describe, expect, it } from 'vitest'
import { mulberry32 } from '@/core/rng'
import {
  CFG,
  EFFECTS,
  EFFECT_GROUPS,
  HOLD_MAX,
  PALETTES,
  applyQuickStyle,
  defaultParticleSpec,
  normalizeParticleSpec,
  specVisibleControls,
} from '@/particles/config'
import { BASE_T, CYCLE_FIELDS, buildParticles, sizeRank } from '@/particles/engine'
import { particleLoops, particlePhase } from '@/particles/frames'
import { PARTICLE_SETS, particleSetSpec } from '@/particles/sets'
import { flowOf, flowX, flowY, hash2 } from '@/particles/shared'

describe('mulberry32', () => {
  // 알고리즘 정의(a|=0; a=a+0x6D2B79F5|0; …)에서 손으로 계산해 박아 둔 기대값.
  // 값이 하나라도 어긋나면 저장된 문서의 모든 입자 배치가 달라진다.
  it('시드 1의 처음 세 값이 박아 둔 기대값과 같다', () => {
    const r = mulberry32(1)
    expect(r()).toBe(0.6270739405881613)
    expect(r()).toBe(0.002735721180215478)
    expect(r()).toBe(0.5274470399599522)
  })
  it('시드 0의 처음 세 값이 박아 둔 기대값과 같다', () => {
    const r = mulberry32(0)
    expect(r()).toBe(0.26642920868471265)
    expect(r()).toBe(0.0003297457005828619)
    expect(r()).toBe(0.2232720274478197)
  })
  it('snow 시드 해시(seed 7)의 스트림이 박아 둔 기대값과 같다', () => {
    const seed = ((7 * 2654435761) ^ ('snow'.length * 2246822519) ^ 0x9e3779b9) | 0
    const r = mulberry32(seed)
    expect(r()).toBe(0.05637933616526425)
    expect(r()).toBe(0.8176738382317126)
    expect(r()).toBe(0.7248167193029076)
  })
})

describe('sizeRank', () => {
  it('dist=0 이면 균등 난수 u1 그대로다', () => {
    expect(sizeRank(0.37, 0.9, 0)).toBe(0.37)
    expect(sizeRank(0.0, 0.5, 0.0009)).toBe(0)
  })
  it('결과는 항상 [0,1] 안이다', () => {
    const r = mulberry32(99)
    for (let i = 0; i < 2000; i++) {
      const v = sizeRank(r(), r(), r())
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })
  it('dist 를 올릴수록 평균 크기 순위가 단조로 내려간다(작은 쪽 봉우리)', () => {
    const u1: number[] = []
    const u2: number[] = []
    const r = mulberry32(4242)
    for (let i = 0; i < 4000; i++) {
      u1.push(r())
      u2.push(r())
    }
    const mean = (dist: number): number => {
      let s = 0
      for (let i = 0; i < u1.length; i++) s += sizeRank(u1[i]!, u2[i]!, dist)
      return s / u1.length
    }
    // 극저 dist 에서는 max-of-two-Beta 의 평균이 0.5보다 살짝 높아(E[max]≈0.505)
    // 공식 자체가 미세한 +0.001 언덕을 갖는다. 작은 쪽 봉우리는 중간 이상에서 지배한다.
    const dists = [0, 0.5, 0.75, 1]
    const means = dists.map(mean)
    for (let i = 1; i < means.length; i++)
      expect(means[i]!).toBeLessThanOrEqual(means[i - 1]! + 1e-9)
    expect(means[3]!).toBeLessThan(0.35)
    // dist=0 은 균등분포 → 평균 0.5 근처
    expect(means[0]!).toBeGreaterThan(0.47)
    expect(means[0]!).toBeLessThan(0.53)
  })
})

describe('buildParticles', () => {
  it('같은 spec 이면 입자 배열이 깊은 동등이다', () => {
    for (const e of EFFECTS) {
      const spec = defaultParticleSpec(e)
      expect(buildParticles(spec)).toEqual(buildParticles(spec))
    }
  })
  it('시드가 다르면 배열이 달라진다', () => {
    const a = defaultParticleSpec('snow')
    const b = { ...a, seed: 8 }
    expect(JSON.stringify(buildParticles(a))).not.toBe(JSON.stringify(buildParticles(b)))
  })
  it('count 만큼 만든다', () => {
    for (const e of EFFECTS) {
      const spec = defaultParticleSpec(e)
      expect(buildParticles(spec)).toHaveLength(spec.count)
    }
  })
  it('모든 효과의 주기 필드가 정수다(이음매 없는 루프의 전제)', () => {
    for (const e of EFFECTS) {
      const spec = { ...defaultParticleSpec(e), seed: 123 }
      const parts = buildParticles(spec)
      expect(parts.length).toBeGreaterThan(0)
      for (const p of parts) {
        const rec = p as unknown as Record<string, number>
        for (const f of CYCLE_FIELDS[e]) {
          expect(
            Number.isInteger(rec[f]),
            `${e}.${f} = ${rec[f]} 는 정수가 아니다`,
          ).toBe(true)
        }
      }
    }
  })
  it('bv(흐림 제비뽑기)는 BL 단계로 양자화된다', () => {
    const parts = buildParticles(defaultParticleSpec('snow'))
    const allowed = new Set([0, 0.25, 0.5, 0.75, 1])
    for (const p of parts) expect(allowed.has(p.bv)).toBe(true)
  })
})

describe('normalizeParticleSpec', () => {
  it('쓰레기 입력에도 던지지 않고 snow 기본값으로 돌아온다', () => {
    for (const garbage of [null, undefined, 42, 'x', [], { effect: 'zzz' }]) {
      const s = normalizeParticleSpec(garbage)
      expect(s.effect).toBe('snow')
      expect(s.count).toBe(CFG.snow.def.count)
      expect(s.blend).toBe('normal')
    }
  })
  it('범위를 벗어난 값을 슬라이더 한계로 클램프한다', () => {
    const s = normalizeParticleSpec({
      effect: 'snow',
      sizeMin: -5,
      sizeMax: 99,
      speed: 1e9,
      count: 999999,
      angle: 999,
      opacityMul: -1,
      tilt: 0,
      seed: 7,
    })
    expect(s.sizeMin).toBe(0.03)
    expect(s.sizeMax).toBe(3)
    expect(s.speed).toBe(3)
    expect(s.count).toBe(6000)
    expect(s.angle).toBe(80)
    expect(s.opacityMul).toBe(0.05)
    expect(s.tilt).toBe(0.05)
  })
  it('sizeMax 는 sizeMin 아래로 내려가지 않는다', () => {
    const s = normalizeParticleSpec({ effect: 'snow', sizeMin: 2, sizeMax: 1 })
    expect(s.sizeMax).toBe(2)
  })
  it('효과별 count/ex1 범위를 따른다', () => {
    expect(normalizeParticleSpec({ effect: 'flare', count: 999 }).count).toBe(60)
    expect(normalizeParticleSpec({ effect: 'caustic', count: 1 }).count).toBe(2)
    expect(normalizeParticleSpec({ effect: 'rain', ex1: 5 }).ex1).toBe(0.2)
  })
  it('지원하지 않는 view/shape/blend 는 기본으로 돌린다', () => {
    const s = normalizeParticleSpec({ effect: 'dust', view: 'toward', shape: 'hex', blend: 'multiply' })
    expect(s.view).toBe('flat')
    expect(s.blend).toBe('normal')
    const s2 = normalizeParticleSpec({ effect: 'snow', shape: 'star' })
    expect(s2.shape).toBe('round')
  })
  it('문자열 타입 파라미터에 숫자가 와도 살아남는다', () => {
    const s = normalizeParticleSpec({ effect: 'snow', shape: 123, view: 9, blend: 0, customPal: 'nope' })
    expect(s.shape).toBe('round')
    expect(s.view).toBe('flat')
    expect(s.customPal).toEqual(PALETTES['무지개'])
  })
})

describe('defaultParticleSpec', () => {
  it('모든 효과가 CFG 기본값과 일치한다', () => {
    for (const e of EFFECTS) {
      const s = defaultParticleSpec(e)
      const rec = s as unknown as Record<string, unknown>
      for (const [k, v] of Object.entries(CFG[e].def)) expect(rec[k], `${e}.${k}`).toBe(v)
      expect(s.effect).toBe(e)
      expect(s.seed).toBe(7)
      // 색종이처럼 여러 색이 본모습인 효과는 팔레트로 시작한다.
      expect(s.colorMode).toBe(CFG[e].colorMode ?? 'single')
      expect(s.palette).toBe(CFG[e].palette ?? '무지개')
      expect(s.single).toBe(CFG[e].color)
      // 정규화를 통과해도 그대로여야 기본값이 곧 합법 범위라는 뜻이다
      expect(normalizeParticleSpec(s)).toEqual(s)
    }
  })
})

describe('루프 길이', () => {
  it('기본 루프는 BASE_T/speed 초이고 문서 길이에 정수 반복으로 맞는다', () => {
    expect(BASE_T).toBe(3)
    // 문서 길이가 자연 루프 길이의 배수면 루프 수가 그 배수 그대로 나온다.
    expect(particleLoops({ speed: 1 }, 120, 20)).toBe(2)
    expect(particleLoops({ speed: 3 }, 40, 20)).toBe(2)
  })
})

describe('효과 카탈로그', () => {
  it('갤러리 묶음이 모든 효과를 정확히 한 번씩 담는다', () => {
    const listed = EFFECT_GROUPS.flatMap((g) => g.keys)
    expect([...listed].sort()).toEqual([...EFFECTS].sort())
    expect(new Set(listed).size).toBe(listed.length)
  })

  it('기존 열두 효과의 순서와 이름이 그대로다 (저장 문서 호환)', () => {
    expect(EFFECTS.slice(0, 12)).toEqual([
      'rain', 'snow', 'dust', 'flare', 'sparkle', 'petal',
      'fog', 'firefly', 'bokeh', 'ripple', 'caustic', 'bloom',
    ])
  })

  it('기존 효과의 입자 배치가 바뀌지 않았다 (rnd 호출 순서가 곧 파일 포맷)', () => {
    // 새 효과를 붙이면서 기존 분기의 난수 소비가 한 번이라도 달라지면 저장해 둔
    // 문서의 배치가 통째로 바뀐다. 효과를 열여섯 개 더하기 전의 엔진에서 뽑아 둔
    // 입자 배열의 체크섬이다 (시드 7, 기본값). 이 값이 바뀌면 옛 문서가 달라진다.
    //
    // 숫자는 유효 9자리로 맞춘 뒤 센다. 입자 크기 분포가 Math.pow 를 쓰는데, 그 마지막
    // 자리가 운영체제의 수학 라이브러리에 따라 다르다 (Windows 와 Linux 가 1ulp 어긋난다).
    // 통째로 세면 내 컴퓨터에서는 통과하고 배포 서버에서는 실패한다. 난수 소비가
    // 달라지면 값이 통째로 바뀌므로 9자리로도 놓치지 않는다.
    const actual: Record<string, string> = {}
    for (const e of Object.keys(LEGACY_CHECKSUM)) {
      const parts = buildParticles(defaultParticleSpec(e as keyof typeof LEGACY_CHECKSUM))
      const text = JSON.stringify(parts, (_key, v: unknown) =>
        typeof v === 'number' ? Number(v.toPrecision(9)) : v,
      )
      actual[e] = fnv1a(text)
    }
    // 한꺼번에 견준다. 하나씩 견주면 첫 실패에서 멈춰 나머지가 어떤지 알 수 없다.
    expect(actual).toEqual(LEGACY_CHECKSUM)
  })

  it('빠른 스타일은 전부 슬라이더 범위 안의 값만 쓴다', () => {
    // 범위를 벗어난 값은 정규화에서 잘린다. 그러면 버튼을 누른 직후와 문서를 다시
    // 연 뒤의 그림이 달라진다.
    for (const e of EFFECTS) {
      for (const name of Object.keys(CFG[e].styles)) {
        const styled = applyQuickStyle(defaultParticleSpec(e), name)
        expect(normalizeParticleSpec(styled), `${e} / ${name}`).toEqual(styled)
      }
    }
  })

  it('빠른 스타일은 어느 스타일을 거쳐 왔든 같은 결과다 (색 구성까지)', () => {
    for (const e of EFFECTS) {
      const names = Object.keys(CFG[e].styles)
      for (const a of names) {
        for (const b of names) {
          const direct = applyQuickStyle(defaultParticleSpec(e), b)
          const via = applyQuickStyle(applyQuickStyle(defaultParticleSpec(e), a), b)
          expect(via, `${e}: ${a} -> ${b}`).toEqual(direct)
        }
      }
    }
  })

  it('모양 선택지가 있는 효과는 기본 모양이 그 안에 있다', () => {
    for (const e of EFFECTS) {
      const shape = CFG[e].shape
      if (!shape) continue
      expect(shape.opts.map((o) => o[0]), e).toContain(CFG[e].def.shape)
    }
  })

  it('자리 슬라이더는 평면 시점에서만 나온다 (시점 섹션과 겹치지 않게)', () => {
    expect(specVisibleControls('rays', 'flat').origin).not.toBeNull()
    expect(specVisibleControls('snow', 'flat').origin).toBeNull()
    expect(specVisibleControls('flock', 'toward').origin).toBeNull()
  })
})

const LEGACY_CHECKSUM = {
  rain: '1260433a',
  snow: '9baa60ed',
  dust: '71d282af',
  flare: '99764a61',
  sparkle: 'cb54160c',
  petal: '4cd4df05',
  fog: 'cc375223',
  firefly: '4a146535',
  bokeh: '36e3fcfa',
  ripple: '8b559dfd',
  caustic: '11a2d987',
  bloom: 'c1286397',
} as const

/** 문자열 전체를 순서대로 훑는 FNV-1a. 값 하나, 순서 하나만 달라도 바뀐다. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

describe('끊어 찍기', () => {
  it('1 이면 프레임을 그대로 쓴다', () => {
    for (let f = 0; f < 24; f += 1) {
      expect(particlePhase({ speed: 1, hold: 1 }, f, 24, 20)).toBe(particlePhase({ speed: 1 }, f, 24, 20))
    }
  })

  it('2 이상이면 그 칸 수만큼 같은 그림을 붙든다', () => {
    const at = (f: number): number => particlePhase({ speed: 1, hold: 3 }, f, 24, 20)
    expect(at(0)).toBe(at(1))
    expect(at(1)).toBe(at(2))
    expect(at(3)).not.toBe(at(2))
    expect(at(3)).toBe(at(5))
  })

  it('붙든 그림은 그 칸 첫 프레임의 그림이다 (새 그림을 지어내지 않는다)', () => {
    for (let f = 0; f < 24; f += 1) {
      const held = particlePhase({ speed: 1, hold: 2 }, f, 24, 20)
      expect(held).toBe(particlePhase({ speed: 1 }, Math.floor(f / 2) * 2, 24, 20))
    }
  })

  it('정규화가 1..HOLD_MAX 정수로 맞춘다', () => {
    expect(normalizeParticleSpec({ effect: 'snow' }).hold).toBe(1)
    expect(normalizeParticleSpec({ effect: 'snow', hold: 2.4 }).hold).toBe(2)
    expect(normalizeParticleSpec({ effect: 'snow', hold: 99 }).hold).toBe(HOLD_MAX)
    expect(normalizeParticleSpec({ effect: 'snow', hold: -3 }).hold).toBe(1)
    expect(normalizeParticleSpec({ effect: 'snow', hold: 'x' }).hold).toBe(1)
  })
})

describe('연출 묶음', () => {
  it('id 가 겹치지 않고 겹이 둘 이상이다', () => {
    expect(new Set(PARTICLE_SETS.map((s) => s.id)).size).toBe(PARTICLE_SETS.length)
    for (const set of PARTICLE_SETS) expect(set.layers.length, set.id).toBeGreaterThanOrEqual(2)
  })

  it('적어 둔 빠른 스타일 이름이 실제로 있다', () => {
    // 이름이 한 글자라도 틀리면 applyQuickStyle 이 조용히 기본값을 돌려준다.
    for (const set of PARTICLE_SETS) {
      for (const layer of set.layers) {
        if (!layer.style) continue
        expect(Object.keys(CFG[layer.effect].styles), `${set.id} / ${layer.effect}`).toContain(layer.style)
      }
    }
  })

  it('겹마다 시드가 다르고 spec 이 정규화되어 있다', () => {
    for (const set of PARTICLE_SETS) {
      const specs = set.layers.map((layer, i) => particleSetSpec(layer, i))
      expect(new Set(specs.map((s) => s.seed)).size, set.id).toBe(specs.length)
      for (const spec of specs) expect(normalizeParticleSpec(spec), set.id).toEqual(spec)
    }
  })

  it('덧붙인 값이 정규화에서 잘리지 않는다', () => {
    for (const set of PARTICLE_SETS) {
      set.layers.forEach((layer, i) => {
        const spec = particleSetSpec(layer, i) as unknown as Record<string, unknown>
        for (const [k, v] of Object.entries(layer.patch ?? {})) {
          expect(spec[k], `${set.id} / ${layer.effect}.${k}`).toEqual(v)
        }
      })
    }
  })
})

describe('가로지르는 흐름 (flowOf)', () => {
  it('진행 0 과 1 에서 어느 차선이든 화면 밖이다', () => {
    const W = 800
    const H = 450
    for (const deg of [0, 30, 90, 135, 180, -45, -160]) {
      const f = flowOf(W, H, (deg * Math.PI) / 180, 20)
      for (const lane of [0, 0.25, 0.5, 0.75, 1]) {
        for (const prog of [0, 1]) {
          const x = flowX(f, prog, lane, 0)
          const y = flowY(f, prog, lane, 0)
          const inside = x > 0 && x < W && y > 0 && y < H
          expect(inside, `${deg}도 lane ${lane} prog ${prog}`).toBe(false)
        }
      }
    }
  })

  it('진행 방향으로 실제로 나아간다', () => {
    const f = flowOf(800, 450, 0, 10)
    expect(flowX(f, 0.6, 0.5, 0)).toBeGreaterThan(flowX(f, 0.4, 0.5, 0))
    const g = flowOf(800, 450, Math.PI / 2, 10)
    expect(flowY(g, 0.6, 0.5, 0)).toBeGreaterThan(flowY(g, 0.4, 0.5, 0))
  })

  it('정수 해시는 [0,1) 안이고 같은 입력에 같은 값이다', () => {
    for (let i = 0; i < 200; i += 1) {
      const v = hash2(12345, i)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
      expect(hash2(12345, i)).toBe(v)
    }
    expect(hash2(1, 2)).not.toBe(hash2(2, 1))
  })
})

describe('한 번 지나가고 쉬는 효과의 시작 시각', () => {
  it('고르게 흩어진다 (한때에 몰리지 않는다)', () => {
    for (const e of ['firework', 'meteor', 'lightning', 'sweep'] as const) {
      const spec = { ...defaultParticleSpec(e), count: 8 }
      // 입자는 크기 순으로 정렬되어 나온다. 시작 시각만 따로 줄 세워 칸마다 하나씩인지 본다.
      const phases = buildParticles(spec)
        .map((p) => (p as unknown as { phase: number }).phase)
        .sort((x, y) => x - y)
      phases.forEach((ph, i) => {
        expect(ph, `${e}[${i}]`).toBeGreaterThanOrEqual(i / 8)
        expect(ph, `${e}[${i}]`).toBeLessThan((i + 1) / 8)
      })
    }
  })
})
