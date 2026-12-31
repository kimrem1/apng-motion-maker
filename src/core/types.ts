/**
 * 문서 모델.
 *
 * 이 파일은 엔진 전체의 계약이다. DOM / React / window 를 절대 참조하지 않는다.
 * UI 가 당장 쓰지 않는 필드까지 스키마에 미리 확정해 둔다.
 * 나중에 필드를 추가하면 저장된 프로젝트를 마이그레이션해야 하기 때문이다.
 */

import type { ParticleSpec } from '@/particles/types.ts'

export const SCHEMA_ID = 'motion-maker/1' as const

/** 셰이더나 평가기가 바뀌어 같은 문서가 다른 픽셀을 내면 증가시킨다. */
export const RENDER_REVISION = 1

// ---------------------------------------------------------------------------
// 캔버스
// ---------------------------------------------------------------------------

export type BackgroundType = 'alpha' | 'solid' | 'blurExtend' | 'mirror'

export interface CanvasConfig {
  w: number
  h: number
  background: {
    type: BackgroundType
    /** solid 일 때의 색 (#rrggbb 또는 #rrggbbaa) */
    color: string
    /**
     * 불투명 포맷으로 내보낼 때 반투명 픽셀을 합성할 색.
     * 지정하지 않으면 검은 테두리가 생긴다.
     */
    matteColor: string
  }
}

/**
 * 하드 상한.
 *
 * 4096 이 아니라 4000 인 이유는 저사양 기기의 MAX_TEXTURE_SIZE 가 4096 이기
 * 때문이다. 캔버스와 같은 크기의 FBO 를 여러 장 잡으므로 상한을 기기 상한에
 * 딱 붙이면 여유가 없다. 4000 이면 그 아래에 안전하게 들어간다.
 *
 * 이 크기는 싸지 않다. 4000x4000 한 장이 64MB 이고, 내보내기는 거의 항상
 * 스트리밍 경로(MEMORY_BUDGET_BYTES 초과)로 간다. 그쪽이 상주 메모리를
 * 프레임 두어 장으로 묶어 주므로 상한을 올려도 탭이 죽지 않는다.
 */
export const CANVAS_MIN = 16
export const CANVAS_MAX = 4000
/**
 * 문서 길이의 상한(프레임).
 *
 * 예전에는 120 이었다. 스티커 한 토막이면 충분했기 때문이다. 영상 편집을 하려면
 * 분 단위가 필요하다. 36000 은 60fps 로 10분, 30fps 로 20분이다.
 *
 * 긴 문서를 APNG / GIF 로 내보내면 용량이 감당이 안 된다. 그쪽은 내보내기 화면이
 * 길이를 보고 MP4 를 권한다.
 */
export const FRAMES_MAX = 36000
/**
 * 모션 한 바퀴의 상한(프레임).
 *
 * 프리셋과 도형 장면이 "이 모션은 몇 프레임짜리인가" 를 정할 때 쓰는 천장이다.
 * 문서 길이 상한과 같은 값이었는데, 문서가 길어졌다고 "톡 튀며 등장" 이 5분짜리가
 * 되면 안 된다. 예전 값을 그대로 지킨다.
 */
export const MOTION_FRAMES_MAX = 120

/**
 * 속도 노브의 범위. 값이 클수록 짧아진다. 시간에만 작용하고 진폭에는 섞이지 않는다.
 *
 * 이 두 상수는 여기 한 곳에만 둔다. 같은 숫자를 프리셋 쪽에 한 벌 더 두면
 * 그 사본이 남아 있는 한 여기를 바꿔도 화면이 그대로다.
 *
 * 하한 0.1 은 기본 재생 시간 1.2초를 12초까지 늘린다. 12초는 프레임 상한 120 을
 * 최저 fps 10 으로 나눈 값이고, 이 제품이 낼 수 있는 가장 긴 애니메이션이다.
 */
export const SPEED_MIN = 0.1
export const SPEED_MAX = 2
export const SPEED_DEFAULT = 1

// ---------------------------------------------------------------------------
// 타임라인
// ---------------------------------------------------------------------------

export type LoopMode = 'once' | 'loop' | 'pingPong' | 'loopWithHold'

export interface LoopSpec {
  mode: LoopMode
  /** 0 = 무한 */
  count: number
  /** loopWithHold 에서 마지막 프레임을 붙잡는 시간 (ms) */
  holdMs: number
  /** loop/pingPong 에서 이음새 프레임 중복을 제거한다 */
  dedupeBoundaryFrame: boolean
}

/**
 * 선택 가능한 fps.
 * GIF 는 1/100초 격자라 100/N 인 값만 정확히 표현된다 (10 / 12.5 / 20 / 25 / 50).
 */
export const FPS_CHOICES = [10, 12, 12.5, 15, 20, 24, 25, 30, 50, 60] as const
export type Fps = (typeof FPS_CHOICES)[number]

/**
 * 고를 수 있는 GIF 팔레트 크기. 오름차순이다.
 *
 * 한 곳에만 둔다. 용량 맞추기의 사다리(export/targetSize.ts)와 내보내기 다이얼로그의
 * 셀렉트(ui/export/exportSettings.ts)가 이 값을 서로 다르게 들고 있었다. 사다리는
 * 32 까지 내려가는데 셀렉트에는 64 가 하한이라, 용량을 맞춘 뒤 설정 화면으로
 * 돌아오면 32 에 해당하는 option 이 없어 색상 칸이 빈 값으로 그려졌다.
 * 사용자는 그 값을 UI 로 다시 고르거나 되돌릴 방법이 없었다.
 */
export const GIF_COLOR_CHOICES = [32, 64, 128, 256] as const

/**
 * GIF 에서 지연 시간이 정확히 표현되는 fps.
 *
 * GIF 의 지연 필드는 1/100초 단위 정수다. 100/N 이 정수인 fps 만 어긋나지 않는다.
 * 12fps 는 8.33/100초를 8 로 반올림해 실제로는 12.5fps 로 재생되고, 30fps 는 33.3fps 가
 * 된다. 자동으로 fps 를 고를 때는 이 집합에서만 고른다. 사용자가 직접 고르는 것은
 * FPS_CHOICES 전체이고, 그때는 TransportBar 가 어긋남을 문구로 알린다.
 */
export const GIF_EXACT_FPS = [50, 25, 20, 12.5, 10] as const

export interface TimelineConfig {
  fps: number
  durationFrames: number
  loop: LoopSpec
  /**
   * 사용자가 길이를 직접 입력해 못박았다.
   *
   * 이 표시가 있으면 모션/도형의 속도 노브는 전체 길이와 fps 를 건드리지 못한다.
   * 속도는 그 길이 **안에서** 모션이 얼마나 빨리 도는지만 정한다. 이 표시가 없으면
   * 예전처럼 속도가 길이를 정한다 (EASY 의 "재생 시간" 슬라이더가 그 경로다).
   *
   * true 일 때만 키를 만든다. false 가 저장 파일에 남으면 왕복 JSON 이 달라진다.
   */
  durationPinned?: boolean
}

// ---------------------------------------------------------------------------
// 세이프존 / 오버스캔
// ---------------------------------------------------------------------------

export type SafeZonePolicy = 'autoFit' | 'backgroundFill' | 'warn' | 'allowEmpty'

export interface SafeZoneConfig {
  policy: SafeZonePolicy
  /** s_min 위에 얹는 여유. 서브픽셀 리샘플링으로 생기는 반투명 1px 라인을 막는다. */
  marginRatio: number
  /** 시간축 최대화에 쓰는 균등 샘플 수 */
  sampleCount: number
  edgeBleedPx: number
}

// ---------------------------------------------------------------------------
// 에셋
// ---------------------------------------------------------------------------

export interface AssetPrep {
  /** [x, y, w, h] 를 자연 크기 픽셀 단위로 */
  crop?: [number, number, number, number]
  bgRemove?: {
    enabled: boolean
    keyColor: string
    tolerance: number
    featherPx: number
    /** 모서리에서 연결된 영역만 지웠는가. 이게 빠지면 기록으로 재현이 안 된다. */
    contiguous?: boolean
  }
}

export interface AssetRef {
  id: string
  name: string
  /** 픽셀은 문서 상태에 넣지 않는다. IndexedDB 키만 저장한다. */
  storeKey: string
  naturalW: number
  naturalH: number
  hasAlpha: boolean
  prep?: AssetPrep
  /**
   * 에셋의 종류. 없으면 그림이다 (옛 문서에는 이 키가 없다).
   *
   * 영상과 소리는 원본 파일을 그대로 보관한다. 다시 인코딩하면 화질이 깎이고
   * 가져오는 데 영상 길이만큼 시간이 든다.
   */
  kind?: 'video' | 'audio'
  /** 원본 파일의 MIME. 영상 / 소리에만 있다. 저장 파일의 확장자를 정한다. */
  mime?: string
  /** 소스 길이(초). 영상 / 소리에만 있다. */
  durationSec?: number
  /** 영상에 소리 트랙이 있는가. true 일 때만 키를 만든다. */
  hasAudio?: boolean
  /** 영상의 초당 프레임 수. 알 수 있을 때만 적는다. */
  sourceFps?: number
}

// ---------------------------------------------------------------------------
// 키프레임 / 트랙
// ---------------------------------------------------------------------------

export type TrackProp =
  | 'scale'
  | 'scaleX'
  | 'scaleY'
  | 'rotate'
  /**
   * 3D 회전. rotateX 는 가로축을 중심으로(위아래로 눕는다), rotateY 는 세로축을
   * 중심으로(좌우로 돈다) 돈다. 단위는 도이고 rotate 와 같이 쌓을 수 있다.
   *
   * 둘 다 0 이면 매트릭스가 지금까지와 한 글자도 달라지지 않는다. 그래서 옛 문서의
   * 픽셀은 바뀌지 않는다 (transform.ts buildLayerMatrix).
   */
  | 'rotateX'
  | 'rotateY'
  | 'translateX'
  | 'translateY'
  | 'skewX'
  | 'skewY'
  | 'opacity'
  /**
   * 흐림 반경(px). 0 이면 또렷하다.
   *
   * 행렬로는 표현할 수 없어 렌더러가 이 값이 양수인 레이어만 오프스크린 패스로
   * 돌린다. 항등값이 0 이라 트랙이 없으면 옛 문서의 픽셀이 바뀌지 않는다.
   */
  | 'blur'
  /**
   * 가리기 진행률. 0 이면 완전히 가려지고 1 이면 전부 보인다.
   *
   * 투명도와 다르다. 투명도는 그림 전체가 옅어지고, 이쪽은 경계선이 지나간
   * 자리만 보인다. 어느 모양으로 지나갈지는 Layer.reveal 이 정한다.
   * 항등값이 1 이라 트랙이 없으면 아무 일도 일어나지 않는다.
   */
  | 'reveal'
  /**
   * 글자 등장 진행률. 0 이면 글자가 아직 출발점에 있고 1 이면 전부 제자리다.
   *
   * 가리기와 같은 구조다. 어떤 모양으로 들어올지는 Layer.charAnim 이 정한다.
   * 항등값이 1 이라 트랙이 없으면 아무 일도 일어나지 않는다.
   */
  | 'charIn'
  | 'anchorX'
  | 'anchorY'

export type TrackUnit = 'ratio' | 'px' | 'percentOfCanvas' | 'deg' | 'norm'

export type CompositeOp = 'replace' | 'add' | 'multiply'

export type Interp = 'bezier' | 'linear' | 'hold' | 'spring' | 'samples'

export interface Handle {
  /** 시간축 영향력. [0,1] 클램프가 베지어 역산의 단조성을 보장한다. */
  x: number
  /** 값축. 클램프하지 않는다. 오버슈트를 허용해야 한다. */
  y: number
}

export type SpringFit = 'springDrivesDuration' | 'fitToDuration'

export interface SpringSpec {
  mode: 'physical' | 'visual'
  stiffness: number
  damping: number
  mass: number
  visualDuration: number
  /** bounce = 1 - 감쇠비. 0 이면 임계 감쇠. */
  bounce: number
  fit: SpringFit
  bakeSamples: number
}

export interface Keyframe {
  /** 정수 프레임 인덱스가 정본이다. 부동소수 드리프트를 막는다. */
  f: number
  v: number
  interp: Interp
  out?: Handle
  in?: Handle
  spring?: SpringSpec
  /**
   * 적용된 이징 프리셋 id (easing/presets.ts).
   *
   * 이게 없으면 bounce 와 elastic 이 사라진다. 두 곡선은 베지어 핸들 4개로 표현할 수
   * 없어서 프리셋의 표시용 근사치만 저장하면 back 과 구별되지 않는다. 실제로 세 프리셋이
   * 완전히 같은 곡선을 만들고 "탱탱볼" 이 튕기지 않았다.
   * 평가는 이 id 의 정본 함수로 하고, 핸들은 그래프 표시와 CSS 복사에만 쓴다.
   */
  easingPreset?: string
}

export interface Track {
  id: string
  prop: TrackProp
  unit: TrackUnit
  /** 생략하면 prop 별 기본 규칙 */
  composite?: CompositeOp
  /**
   * 사용자가 스톱워치를 켰는가.
   *
   * 키가 하나뿐이어도 애니메이션 상태일 수 있다는 점이 중요하다. 이 필드가 없으면
   * "스톱워치를 켠 뒤 재생헤드를 옮겨 값을 바꿔도 키가 생기지 않는" 상태가 된다.
   * 키 개수만으로 판정하면 첫 키를 찍은 직후가 정확히 그 상태다.
   */
  animated?: boolean
  keys: Keyframe[]
}

// ---------------------------------------------------------------------------
// 절차형 모디파이어 (흔들림 / 자글자글의 토대)
// ---------------------------------------------------------------------------

export type ModifierType = 'sine' | 'loopNoise' | 'eventBurst' | 'spring' | 'audioEnvelope'

export type ModifierTarget = Extract<
  TrackProp,
  'translateX' | 'translateY' | 'rotate' | 'scale' | 'opacity' | 'skewX' | 'skewY'
>

export interface Modifier {
  id: string
  type: ModifierType
  target: ModifierTarget
  blendOp: CompositeOp
  seed: number
  amplitude: number
  /** sine 에서는 정수여야 심리스 루프가 된다. */
  cycles: number
  octaves: number
  persistence: number
  lacunarity: number
  /** effFrame = floor(frame / holdFrames) * holdFrames */
  holdFrames: number
  decay: number
  envelope?: Keyframe[]
}

// ---------------------------------------------------------------------------
// 이펙트
// ---------------------------------------------------------------------------

/** 파라미터는 상수이거나 시간에 따라 변하는 트랙이다. */
export type EffectParam = number | Track

export interface EffectInstance {
  id: string
  /** effects/registry.ts 의 id */
  type: string
  enabled: boolean
  seed: number
  holdFrames: number
  /** true 면 순차 렌더를 강제한다 (데이터모시 등) */
  requiresHistory: boolean
  /** [startFrame, endFrame], 생략 시 전 구간 */
  range?: [number, number]
  /**
   * 이 효과의 한 바퀴 길이(프레임). 소수일 수 있다. 없으면 레이어의 한 바퀴와 같다.
   *
   * 있으면 "루프당 몇 번" 으로 적힌 값(물결의 주기, 주사선의 롤)과 구간(range)이
   * 이 길이마다 되풀이된다. 길이를 못박은 문서에 프리셋을 걸 때 쓴다. 모션은 한 주기를
   * 여러 번 이어 붙이는데 효과만 문서 전체를 한 바퀴로 돌면 박자가 갈라진다.
   */
  period?: number
  params: Record<string, EffectParam>
}

// ---------------------------------------------------------------------------
// 레이어
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 도형
// ---------------------------------------------------------------------------

/**
 * 절차형 도형의 종류.
 *
 * 픽셀이 아니라 수식(SDF)으로 그린다. 그래서 크기를 아무리 키워도 가장자리가
 * 뭉개지지 않고, 파일도 늘어나지 않는다. 회전과 확대는 이미지 레이어와 똑같이
 * 트랙이 맡으므로 여기에는 모양을 정하는 값만 들어간다.
 */
export type ShapeKind =
  | 'rect'
  | 'circle'
  | 'triangle'
  | 'polygon'
  | 'star'
  | 'cross'
  | 'arc'
  /** 가운데에서 뻗는 살. 바람개비 / 집중선 / 방사 눈금이 전부 이것이다. */
  | 'burst'
  /** 일정한 간격으로 늘어선 짧은 막대. 자 눈금과 점선이 이것이다. */
  | 'ticks'
  /** 변이 안으로 파인 별빛. 별(star)은 변이 직선이라 이 모양이 나오지 않는다. */
  | 'sparkle'

export const SHAPE_KIND_LIST: ShapeKind[] = [
  'rect',
  'circle',
  'triangle',
  'polygon',
  'star',
  'cross',
  'arc',
  'burst',
  'ticks',
  'sparkle',
]

/** 도형의 기본 크기 상한. 캔버스 상한과 같은 이유로 4000 을 넘길 이유가 없다. */
export const SHAPE_SIZE_MIN = 2
export const SHAPE_SIZE_MAX = 4000

export interface ShapeSpec {
  kind: ShapeKind
  /** 채우기 색. `#rrggbb` 또는 `#rrggbbaa`. */
  color: string
  /**
   * 이 도형의 자연 크기(px). 이미지 레이어의 원본 픽셀 크기와 같은 자리다.
   *
   * fit 이 '원본 크기'(none)면 이 값이 그대로 화면 크기가 되고, 캔버스 해상도를
   * 바꾸면 Layer.baseScale 이 같은 비율로 따라간다. 즉 이미지와 완전히 같은 규칙을 탄다.
   */
  width: number
  height: number
  /**
   * 0 이면 꽉 찬 도형, 0 보다 크면 그 두께(px)의 테두리만 그린다.
   * 테두리는 안쪽으로 물리므로 두께를 올려도 이 레이어가 차지하는 크기는 그대로다.
   */
  strokeWidth: number
  /** 사각형 모서리 반지름(px). 짧은 변의 절반까지 올리면 알약이 된다. */
  cornerRadius: number
  /** 다각형과 별의 꼭짓점 수. */
  points: number
  /** 별의 안쪽 반지름 비율. 작을수록 뾰족하다. */
  innerRatio: number
  /** 부채꼴이 도는 각도. 360 이면 원이 된다. */
  sweepDeg: number
  /** 그라디언트. 없으면 단색이다. 없을 때는 키를 만들지 않는다 (JSON 왕복 결정론). */
  gradient?: ShapeGradient
}

// ---------------------------------------------------------------------------
// 가리기 (와이프 / 마스크)
// ---------------------------------------------------------------------------

/**
 * 경계선이 지나가는 모양.
 *
 * 진행률은 여기 없다. `reveal` 트랙이 시간에 따라 0 에서 1 로 민다. 모양과 진행률을
 * 나눠 두는 이유는 프리셋이 트랙만 갈아끼우기 때문이다. 한 덩어리로 두면 세기
 * 슬라이더를 움직일 때마다 모양까지 새로 정해진다.
 */
export type RevealMode =
  | 'none'
  /** 한쪽 끝에서 반대쪽으로 쓸고 지나간다. */
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  /** 가운데에서 양쪽으로 갈라진다. 양문이 열리는 모양이다. */
  | 'splitX'
  | 'splitY'
  /** 가운데에서 원이 자란다. */
  | 'iris'
  /** 시계바늘처럼 한 바퀴 돈다. 도형에 걸면 테두리가 그려지는 모양이 된다. */
  | 'clock'
  /** 가로 칸마다 따로 열린다. 블라인드다. */
  | 'blinds'
  /**
   * 얼룩이 번지듯 불규칙하게 열린다.
   *
   * 가운데에서 자라는 것은 iris 와 같고, 경계선이 매끈한 원이 아니라 노이즈로
   * 들쭉날쭉하다는 점만 다르다. `slats` 가 얼룩의 잘기를 정한다.
   */
  | 'ink'
  /**
   * 아래 가운데를 축으로 부채가 펼쳐진다.
   *
   * clock 과 다르다. clock 은 한가운데를 돌고 한 바퀴(360도)를 채우지만,
   * 이쪽은 아래 변의 가운데를 돌고 반 바퀴(180도)만 쓴다. 부채와 아치는
   * 손잡이가 그림의 한가운데에 있지 않다.
   */
  | 'fan'

export const REVEAL_MODE_LIST: RevealMode[] = [
  'none',
  'left',
  'right',
  'up',
  'down',
  'splitX',
  'splitY',
  'iris',
  'clock',
  'blinds',
  'ink',
  'fan',
]

export const REVEAL_SLATS_MIN = 2
export const REVEAL_SLATS_MAX = 40

export interface RevealSpec {
  mode: RevealMode
  /**
   * 경계의 부드러움. 0 이면 칼로 자른 듯 끊기고, 1 이면 폭의 절반에 걸쳐 흐려진다.
   * 진행률 0 과 1 에서는 부드러움과 무관하게 완전히 가려지고 완전히 보인다.
   */
  softness: number
  /** 블라인드 칸 수. 다른 모양에서는 쓰지 않는다. */
  slats: number
  /** 시계 모양이 시작하는 각도(도). 0 이 12시이고 시계 방향이 양수다. */
  angle: number
  /**
   * 경계선이 지나가는 방향을 뒤집는다.
   *
   * 진행률을 되감는 것이 아니다. 되감기는 트랙이 하는 일이고(1 에서 0 으로 키를
   * 찍으면 된다), 이 값은 "왼쪽에서" 를 "오른쪽에서" 로 바꾸는 것이다. 진행률 0 이면
   * 완전히 가려지고 1 이면 전부 보인다는 계약은 이 값과 무관하게 유지된다.
   */
  invert: boolean
}

/**
 * 원근 카메라 거리의 기본값. 레이어 긴 변의 몇 배인가로 잰다.
 *
 * px 가 아니라 배수인 이유는 캔버스 크기를 바꿔도 같은 그림이 나와야 하기 때문이다.
 * px 로 두면 512 캔버스에서 만든 카드 뒤집기가 2048 캔버스에서는 거의 평면이 된다.
 * 값이 작을수록 원근이 세다. 0 은 원근 없음(평행 투영)이다.
 */
export const PERSPECTIVE_DEFAULT = 2.5
export const PERSPECTIVE_MAX = 20

export type FitMode = 'cover' | 'contain' | 'fill' | 'none'

/**
 * 모션이 프레임을 벗어날 때 무엇을 지킬 것인가. 저장되는 값이 아니라
 * keepInside / fillsCanvas 조합에 붙인 이름이다.
 *
 *   contain  원본이 잘리지 않게 줄여 담는다. 투명 배경 스티커의 기본값이다.
 *   crop     원본 크기를 그대로 두고 프레임 밖은 잘라낸다. 확대가 프레임을
 *            넘어가도 되는 경우다. 이동 모션에서는 한쪽에 빈 가장자리가 드러난다.
 *   cover    여백이 생기지 않게 미리 키운다. 배경 사진을 훑는 모션이 이쪽이다.
 *            양쪽이 잘리는 대신 어느 프레임에도 빈 곳이 없다.
 *
 * 셋은 배타다. contain 과 cover 는 배율을 반대 방향으로 밀고, crop 은 아무도
 * 개입하지 않는 상태다.
 */
export type FrameFit = 'contain' | 'crop' | 'cover'

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'lighten'
  | 'darken'
  /** 더하기. 빛 / 불꽃 / 번쩍임처럼 겹칠수록 밝아져야 하는 것에 쓴다. */
  | 'add'
  /** 차이. 겹친 자리의 색이 뒤집힌다. */
  | 'difference'

export const BLEND_MODE_LIST: readonly BlendMode[] = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'lighten',
  'darken',
  'add',
  'difference',
]

// ---------------------------------------------------------------------------
// 반복 배치 (리피터)
// ---------------------------------------------------------------------------

/**
 * 어떻게 늘어놓는가.
 *
 *   line    한 줄로. 한 장마다 (dx, dy) 만큼 간다
 *   grid    바둑판으로. columns 장마다 줄을 바꾼다
 *   radial  둥글게. 캔버스 가운데를 축으로 한 장마다 rotate 도씩 돈다
 */
export type RepeatMode = 'line' | 'grid' | 'radial'

export const REPEAT_COUNT_MAX = 100

/**
 * 레이어 한 장을 여러 장으로 늘어놓는다.
 *
 * 복사본은 문서에 없다. 그리는 순간에만 만들어진다 (core/evaluate.ts). 그래서 원본을
 * 고치면 전부 따라 바뀌고, 저장 파일도 레이어 한 장 분량이다.
 *
 * stagger 가 이 기능의 절반이다. 복사본마다 시간이 그만큼 늦게 흐르므로, 움직이는
 * 레이어에 걸면 잔상(에코)이 되고 등장 모션에 걸면 차례로 나타나는 줄이 된다.
 */
export interface RepeatSpec {
  /** 원본을 포함한 장수. 2 이상이다. */
  count: number
  mode: RepeatMode
  /** 한 장마다 옮기는 거리(px). radial 에서는 쓰지 않는다. */
  dx: number
  dy: number
  /** grid 의 한 줄 장수. */
  columns: number
  /** 한 장마다 더 도는 각도(도). radial 에서는 자리도 이만큼 돈다. */
  rotate: number
  /** 한 장마다 곱하는 배율. 1 이면 그대로다. */
  scale: number
  /** 한 장마다 곱하는 불투명도. 1 이면 그대로, 0.8 이면 뒤로 갈수록 흐려진다. */
  fade: number
  /** 한 장마다 늦추는 시간(프레임). 0 이면 전부 같은 순간이다. */
  stagger: number
}

/** 도형의 그라디언트. 채우기 색에서 이 색으로 넘어간다. */
export interface ShapeGradient {
  type: 'linear' | 'radial'
  /** 끝 색. `#rrggbb` 또는 `#rrggbbaa`. */
  color: string
  /** linear 의 방향(도). 0 은 왼쪽에서 오른쪽, 90 은 위에서 아래다. */
  angle: number
}

export type LayerType =
  | 'image'
  | 'solid'
  | 'group'
  | 'shape'
  | 'text'
  | 'particle'
  /** 영상. 그림은 이미지 레이어와 똑같이 합성되고 소리가 있으면 함께 난다. */
  | 'video'
  /** 소리만. 아무것도 그리지 않는다. */
  | 'audio'

// ---------------------------------------------------------------------------
// 영상 / 소리
// ---------------------------------------------------------------------------

export const MEDIA_VOLUME_MAX = 2
export const MEDIA_RATE_MIN = 0.25
export const MEDIA_RATE_MAX = 4

export interface MediaSpec {
  /** 소리 크기. 1 이 원래 크기이고 0 은 무음이다. 0~MEDIA_VOLUME_MAX. */
  volume: number
  /** 소리를 끈다. 크기 값은 그대로 남아 다시 켜면 돌아온다. true 일 때만 키를 만든다. */
  muted?: boolean
  /** 재생 속도. 1 이 원래 속도다. 1 이면 키를 만들지 않는다. */
  rate?: number
  /** 소스가 끝나면 처음부터 다시 튼다. true 일 때만 키를 만든다. */
  loop?: boolean
  /** 소리가 서서히 커지는 프레임 수. 구간 시작에서 센다. */
  fadeIn?: number
  /** 소리가 서서히 작아지는 프레임 수. 구간 끝에서 센다. */
  fadeOut?: number
}

// ---------------------------------------------------------------------------
// 글자
// ---------------------------------------------------------------------------

export type TextAlign = 'left' | 'center' | 'right'

/**
 * 글자 레이어의 내용과 생김새.
 *
 * 도형(ShapeSpec)과 같은 자리다. 레이어의 자연 크기는 이 값으로 배치를 계산해서
 * 나온다(core/text.ts layoutText). 그래서 맞춤 / 기준점 / 캔버스 배율 규칙이 이미지와
 * 한 글자도 다르지 않다.
 */
export interface TextSpec {
  /** 여러 줄이면 줄바꿈으로 나눈다. */
  content: string
  /** CSS font-family 값. 올린 글꼴이면 그 이름이 앞에 온다. */
  fontFamily: string
  fontSize: number
  /** 100~900. 글꼴이 그 굵기를 갖고 있지 않으면 브라우저가 가짜 굵기를 만든다. */
  weight: number
  italic: boolean
  /** 채우기 색. `#rrggbb` 또는 `#rrggbbaa`. */
  color: string
  /** 자간(px). 음수면 붙는다. */
  letterSpacing: number
  /** 행간 배수. 1.25 면 글자 크기의 1.25 배가 한 줄 높이다. */
  lineHeight: number
  align: TextAlign
  /** 테두리 두께(px). 0 이면 테두리가 없다. */
  strokeWidth: number
  strokeColor: string
}

/** 글자가 들어오는 모양. 진행률은 `charIn` 트랙이 민다. */
export type CharInMode =
  | 'none'
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'sides'
  | 'updown'
  | 'scatter'
  | 'zoom'
  | 'shrink'
  | 'drop'
  | 'spin'
  | 'flip'
  | 'typewriter'
  | 'fade'
  | 'wave'
  /**
   * 자리에 앉은 채 다른 글자로 굴러가다 제 글자로 확정된다.
   *
   * 굴릴 글자는 새로 굽지 않는다. 같은 글 상자 안의 다른 글자 칸을 빌려 그린다.
   * 그래서 아틀라스가 커지지 않고, 한글은 한글로 라틴은 라틴으로 굴러간다. 굴릴
   * 후보를 따로 정해 두면 어느 언어에서는 맞고 어느 언어에서는 남의 글자가 섞인다.
   *
   * 글자가 한 개뿐이면 빌릴 칸이 없다. 그래서 오브제(이미지 / 도형)에서는 감춘다.
   */
  | 'scramble'

/** u_charMode 로 넘기는 순서이자 UI 목록의 순서다. */
export const CHAR_IN_MODE_LIST: readonly CharInMode[] = [
  'none',
  'left',
  'right',
  'up',
  'down',
  'sides',
  'updown',
  'scatter',
  'zoom',
  'shrink',
  'drop',
  'spin',
  'flip',
  'typewriter',
  'fade',
  'wave',
  'scramble',
]

export type CharOrder = 'forward' | 'backward' | 'center' | 'edges' | 'random'

/**
 * 등장의 단위. 글자 하나씩 / 낱말 하나씩 / 줄 하나씩.
 *
 * 낱말과 줄에서는 한 덩이의 글자들이 같은 순간에 같은 움직임으로 들어온다.
 * 자막과 제목 연출은 대부분 낱말이나 줄 단위다.
 */
export type CharUnit = 'char' | 'word' | 'line'

/**
 * 글자 하나의 속도 곡선.
 *
 * 전체 진행률이 아니라 글자마다 걸린다. 이 구별이 쫀득함의 전부다.
 * 전체에 한 번만 걸면 각 글자는 그 곡선을 선형으로 잘라 쓰게 되어, 첫 글자는
 * 가파른 앞부분을 마지막 글자는 평평한 꼬리를 받는다. 글자 하나로 보면 등속이다.
 */
export type CharEase =
  /** 등속. 타자기처럼 리듬이 일정해야 하는 것만 쓴다. */
  | 'linear'
  /** 부드러운 감속. 가장 얌전하다. */
  | 'soft'
  /** 세게 감속. 날아와 멈춘다. */
  | 'out'
  /** 아주 세게 감속. 순간이동하듯 꽂힌다. */
  | 'snap'
  /** 살짝 지나쳤다 돌아온다. 쫀득함의 기본값이다. */
  | 'back'
  /** 크게 지나쳤다 몇 번 흔들리며 잡힌다. */
  | 'elastic'
  /** 바닥에 부딪히듯 튕긴다. */
  | 'bounce'

export const CHAR_EASE_LIST: readonly CharEase[] = [
  'linear',
  'soft',
  'out',
  'snap',
  'back',
  'elastic',
  'bounce',
]

/**
 * 글자별 등장 규칙.
 *
 * RevealSpec 과 같은 구조다. 모양만 여기 있고 진행률은 트랙에 있다.
 */
export interface CharAnimSpec {
  mode: CharInMode
  /** 글자 사이 시간차. 0 이면 전부 동시에 들어온다. */
  stagger: number
  /** 출발 거리. 글자 크기의 배수다. */
  distance: number
  /** 출발 각도(도). */
  rotate: number
  /** 출발 배율. */
  scale: number
  order: CharOrder
  /** 등장의 단위. 없으면 글자 하나씩이다. 글자일 때는 키를 만들지 않는다. */
  unit?: CharUnit
  /**
   * 글자 하나의 속도 곡선. 진행률 트랙의 곡선과 다른 축이다.
   *
   * 트랙은 "글자들이 차례로 출발하는 속도"(컨베이어)이고, 이쪽은 "출발한 글자
   * 하나가 제자리까지 가는 속도"다. 트랙을 등속으로 두고 이쪽에 곡선을 거는 것이
   * 정본이다. 둘 다 걸면 곡선이 두 번 먹어 리듬이 뭉개진다.
   */
  ease: CharEase
  /**
   * 글자마다 도착 시간을 조금씩 흔든다. 0 이면 기계적으로 균일하다.
   *
   * 사람이 만든 모션그래픽은 완벽하게 균일하지 않다. 아주 조금 어긋나야 살아 있는
   * 것처럼 보인다. 흔들어도 진행률 1 에서는 전부 제자리라는 계약은 지킨다.
   */
  jitter: number
  /** 무작위 방향과 순서의 시드. 같은 값이면 언제나 같은 그림이다. */
  seed: number
}

export interface Layer {
  id: string
  name: string
  type: LayerType
  assetId: string | null
  parentId: string | null
  z: number
  visible: boolean
  locked: boolean
  fit: FitMode
  /**
   * 모션 기준점. [0,1] 이미지 로컬 비율이다.
   *
   * 회전과 확대가 도는 축일 뿐, 배치 원점이 아니다. 그림은 언제나 캔버스
   * 중앙(+ translate)에 놓이고, 기준점을 옮겨도 그 자리는 그대로다. 보정은
   * transform.ts 의 buildLayerMatrix 가 매트릭스 안에서 한다. 트랙 값을 고쳐
   * 보정하면 프리셋을 다시 적용하는 순간(EASY 슬라이더는 드래그마다 다시 적용한다)
   * 그 값이 통째로 갈아끼워져 그림이 튄다.
   */
  anchor: [number, number]
  /**
   * 남아 있는 옛 필드. 지금은 보정이 항상 켜져 있다(위 anchor 주석).
   * 저장된 프로젝트가 이 키를 들고 있으므로 스키마에서 지우지 않는다.
   */
  keepPlaceOnAnchorChange: boolean
  /**
   * 캔버스 크기를 바꿨을 때 따라붙는 고정 배율. 기본 1 이다.
   *
   * fit 이 '원본 크기'(none)면 그림은 캔버스와 무관하게 자기 픽셀 크기로 앉는다.
   * 그래서 캔버스만 512 에서 256 으로 줄이면 그림은 그대로인 채 프레임이 좁아져,
   * 화면에서는 그림이 두 배로 커진 것처럼 보이고 사방이 잘린다. 반대로 키우면
   * 가운데 작게 남는다. 사용자가 고른 것은 "결과물 해상도" 이지 "확대" 가 아니다.
   *
   * 그래서 해상도를 바꾸는 컨트롤(EASY 의 크기, 인스펙터의 폭/높이)은 캔버스와 함께
   * 이 값을 같은 비율로 민다. 자르기처럼 원본 픽셀 자체가 달라져서 캔버스가
   * 바뀌는 경우는 건드리지 않는다. 그쪽은 그림도 이미 그만큼 작아져 있다.
   *
   * 트랙이 아니라 별도 필드인 이유는 프리셋이 scale 트랙을 통째로 갈아끼우기
   * 때문이다. 트랙에 섞어 두면 모션을 한 번 고르는 순간 사라진다.
   */
  baseScale?: number
  blend: BlendMode
  parallaxFactor: number
  /** true 인 레이어만 오버스캔 솔버 대상이다. */
  fillsCanvas: boolean
  /**
   * 원본이 프레임 밖으로 나가 잘리지 않게 배율을 자동으로 낮춘다.
   *
   * fillsCanvas 의 거울상이고 둘은 동시에 켤 수 없다. 채우기는 이미지를 키워
   * 캔버스를 덮고, 담기는 이미지를 줄여 캔버스 안에 넣는다. 같이 켜면 한쪽이
   * 반드시 진다. 스토어 액션이 배타를 강제한다.
   */
  keepInside: boolean
  /**
   * 지금 얹힌 모션은 일부러 프레임 밖으로 나간다 (슬라이드 등장 / 사라짐).
   *
   * 사용자 설정이 아니라 프리셋에서 파생된 사실이고, 프리셋을 적용할 때마다 다시
   * 쓰인다. 담기 솔버가 이런 모션에 개입하면 빠져나가야 할 그림이 가장자리에 붙어
   * 멈춘다. 프리셋 카탈로그를 문서에 복사해 두는 이유는 core/ 가 motions/ 레지스트리를
   * import 하지 않기 위해서다.
   */
  motionExitsFrame: boolean
  /**
   * 도형 레이어의 모양. type 이 'shape' 일 때만 있다.
   *
   * 이미지 레이어에는 이 키를 아예 넣지 않는다. 넣으면 저장된 프로젝트의 JSON 이
   * 왕복에서 달라져 "한 글자도 바꾸지 않는다" 는 계약이 깨진다 (project/migrate.ts).
   */
  shape?: ShapeSpec
  /**
   * 이 레이어를 담고 있는 폴더(type 이 'group' 인 레이어)의 id.
   *
   * parentId 와 무엇이 다른가
   *
   * parentId 는 깊이감이다. 이동만, 그것도 parallaxFactor 를 곱해서 물려받는다.
   * 배경이 인물보다 조금만 움직이는 그림을 만드는 것이 전부다.
   *
   * folderId 는 담김이다. 폴더의 이동 / 회전 / 배율 / 기울임 / 투명도 / 구간이
   * 통째로 안에 있는 레이어에 얹힌다. 폴더에 모션 A 를 걸고 안의 그림에 모션 B 를
   * 걸면 둘이 함께 보인다. 애프터이펙트의 프리컴포지션과 같은 자리다.
   *
   * 둘을 한 필드로 합치지 않은 것은 옛 문서 때문이다. 지금 parentId 를 쓰는 문서는
   * 전부 패럴랙스 뜻으로 쓰고 있어서, 의미를 바꾸면 그 문서들이 조용히 달라진다.
   *
   * 없으면 최상위다. shape 과 같은 이유로 있을 때만 키를 만든다 (JSON 왕복 결정론).
   */
  folderId?: string
  /**
   * 바로 아래 레이어가 그린 자리에만 보인다. 값 규칙은 core/clip.ts 한 곳에만 있다.
   *
   * 사진을 글자 모양으로 자르거나 무늬를 도형 안에만 채울 때 쓴다. 기준은 아래
   * 레이어의 알파라서 반투명한 가장자리는 반투명하게 잘린다.
   *
   * 거짓이면 키를 만들지 않는다. shape 과 같은 이유다 (JSON 왕복 결정론).
   */
  clipToBelow?: boolean
  /**
   * 자르기를 뒤집는다. 밑판이 그린 자리의 바깥에서만 보인다. clipToBelow 와 함께일
   * 때만 뜻이 있다. 참일 때만 키를 남긴다.
   */
  clipInvert?: boolean
  /**
   * 자르는 틀로만 쓴다. 위 레이어를 자르는 밑판 노릇은 하되 자기 자신은 그리지 않는다.
   * 영상 편집에서 말하는 트랙 매트다. 참일 때만 키를 남긴다.
   */
  matteOnly?: boolean
  /** 반복 배치. 없으면 한 장이다. 폴더와 파티클에는 걸리지 않는다 (core/repeat.ts). */
  repeat?: RepeatSpec
  /**
   * 이 레이어가 보이는 구간. 없으면 처음부터 끝까지다.
   *
   * 컷 편집의 토대다. 컷은 별도의 문서가 아니라 한 타임라인 위의 구간이고,
   * 컷에 넣는다는 것은 그 레이어의 구간을 컷 범위로 맞추는 일이다. 이렇게 두면
   * 렌더러도 내보내기도 컷의 존재를 몰라도 되고, 그래프 에디터와 프리셋이
   * 지금까지와 똑같이 동작한다.
   */
  inFrame?: number
  /** 마지막으로 보이는 프레임. 포함이다. */
  outFrame?: number
  /** 구간 시작에서 서서히 나타나는 프레임 수. 컷 전환의 겹침이 여기로 들어온다. */
  inFade?: number
  /** 구간 끝에서 서서히 사라지는 프레임 수. */
  outFade?: number
  /**
   * 이 레이어의 0 프레임이 문서의 몇 프레임인가 (core/clock.ts). 없으면 0 이다.
   *
   * 트랙의 키, 모디파이어, 효과, 파티클, 영상과 소리의 소스 시간이 모두 이 시계를
   * 쓴다. 타임라인에서 막대를 통째로 옮기면 이 값이 같이 움직여 내용이 따라온다.
   * 0 이면 키를 만들지 않는다 (JSON 왕복 결정론).
   */
  timeOffset?: number
  /**
   * 이 레이어의 한 바퀴가 몇 프레임인가. 없으면 문서 길이다.
   *
   * 모션 반복과 모디파이어의 주기가 이 길이를 기준으로 돈다. 영상이 든 문서에서
   * 길이를 바꿀 때 이미 넣어 둔 레이어에 그때의 문서 길이를 적어 둔다. 그래야 문서를
   * 늘였다고 앞서 맞춰 둔 흔들림의 박자가 늘어지지 않는다.
   */
  timeSpan?: number
  /**
   * 영상 / 소리 레이어의 재생 설정. type 이 'video' 나 'audio' 일 때만 있다.
   * 소스의 0초는 timeOffset 에 놓인다.
   */
  media?: MediaSpec
  /**
   * 글자 레이어의 내용. type 이 'text' 일 때만 있다.
   * shape 과 같은 이유로 있을 때만 키를 만든다 (JSON 왕복 결정론).
   */
  text?: TextSpec
  /**
   * 파티클 레이어의 내용. type 이 'particle' 일 때만 있다.
   *
   * 같은 spec 과 시간이면 언제나 같은 그림이 나온다 (src/particles/engine.ts).
   * 렌더러가 캔버스 크기의 오버레이 한 장으로 그리므로 변환 / 투명도 / 흐림 /
   * 색 덧씌우기 / 이펙트가 이미지 레이어와 한 글자도 다르지 않게 걸린다.
   */
  particle?: ParticleSpec
  /**
   * 글자가 하나씩 들어오는 모양. `charIn` 트랙이 진행률을 민다.
   * 글자 레이어가 아니면 아무 데도 쓰이지 않는다.
   */
  charAnim?: CharAnimSpec
  /**
   * 경계선이 지나가는 모양. `reveal` 트랙이 진행률을 민다.
   *
   * 없으면 가리기가 없다는 뜻이다. 렌더러가 마스크 계산을 통째로 건너뛰므로
   * 옛 문서에는 비용이 0 이다. 프리셋이 이 값을 정하고, 인스펙터에서 손대면
   * 다른 수동 편집과 똑같이 프리셋이 dirty 로 표시된다.
   */
  reveal?: RevealSpec
  /**
   * 3D 회전에 쓰는 카메라 거리. 레이어 긴 변의 배수다 (PERSPECTIVE_DEFAULT 주석).
   * 없으면 기본값을 쓴다. rotateX / rotateY 가 둘 다 0 이면 아무 데도 쓰이지 않는다.
   */
  perspective?: number
  /**
   * 담기 배율의 기준값. 세기를 최대(1.0)로 올렸을 때도 담기는 배율이다.
   *
   * 지금 세기로 매번 다시 풀면 안 된다. 담기는 "안 잘리는 선에서 최대한 크게" 를
   * 구하므로 모션의 극단이 항상 프레임에 딱 맞는다. 세기를 올리면 이동이 커지는
   * 만큼 그림이 작아져서, 화면에서 그림이 훑는 범위는 세기와 무관하게 일정해진다.
   * 세기 슬라이더가 아무 일도 안 하는 것처럼 보이고, 한쪽으로만 움직이는 프리셋에서는
   * 세기를 올릴수록 훑는 범위가 오히려 줄어든다.
   *
   * 그래서 프리셋을 적용할 때 세기 1.0 기준으로 한 번만 재서 여기 박아 둔다. 그림
   * 크기가 슬라이더를 따라 변하지 않고, 세기는 고정된 크기 안에서 움직임의 크기만
   * 바꾼다. 대신 기본 세기에서는 프레임에 여백이 남는다.
   *
   * 없으면 문서에서 직접 푼다. 손으로 만든 레이어와 옛 프로젝트가 그 경우다.
   */
  containScale?: number
  /**
   * 이 레이어의 움직임만 몇 배 빠르게 돌릴 것인가. 없거나 1 이면 문서와 같은 속도다.
   *
   * 전체 길이를 건드리지 않는 속도 노브다
   *
   * 프리셋 갤러리의 속도 슬라이더는 **문서 전체 길이**를 정한다 (motions/apply.ts 의
   * targetSec). 그래서 오브제 하나를 빠르게 하려고 그 슬라이더를 올리면 프레임 수와
   * 재생 시간이 통째로 줄고, 같은 화면의 다른 오브제까지 함께 빨라진다. 이 필드는
   * 그 반대다. 문서의 fps 도 durationFrames 도 한 글자도 바뀌지 않고, 이 레이어만
   * 자기 모션을 한 문서 길이 안에서 N 번 돈다.
   *
   * 왜 정수인가
   *
   * 반복 재생의 이음새가 그것을 요구한다. 한 주기가 durationFrames / N 이면 문서
   * 끝(프레임 N*period = durationFrames)에서 주기도 정확히 0 으로 떨어진다. N 이
   * 정수가 아니면 마지막 주기가 잘려서, 지금까지 이음새가 없던 모션에 매 바퀴
   * 값 도약이 새로 생긴다. 모디파이어도 같다. sine 은 정수 주기여야 t=0 과 t=1 이
   * 값과 기울기 둘 다 이어진다 (motions/generators.ts).
   *
   * 왜 굽지 않고 필드로 두는가
   *
   * 트랙을 실제로 이어 붙이면(도형 세트의 tileTrack 이 그렇게 한다) 되돌리는 길이
   * 실행취소밖에 없다. 노브는 왕복할 수 있어야 노브다. 값으로 들고 있으면 1 로
   * 되돌리는 것이 곧 원상복구이고, 트랙과 키프레임은 사용자가 만든 그대로 남는다.
   *
   * 대신 타임라인과 그래프 에디터는 키를 문서 좌표에 그대로 그린다. 즉 화면에는
   * 한 주기가 보이고 재생은 N 번 돈다. 그 사실을 레이어 줄과 인스펙터가 문구로 알린다.
   *
   * 1 이면 키를 만들지 않는다. shape 과 같은 이유다 (JSON 왕복 결정론).
   */
  motionRepeat?: number
  /**
   * 이 레이어 모션의 반복 방식. 없으면 'repeat'(매 주기 처음부터)다.
   *
   * motionRepeat 가 "몇 번 도는가" 라면 이쪽은 "어떻게 도는가" 다. 문서의
   * loop.mode 는 결과물 전체의 재생 방식이고, 이 필드는 한 문서 길이 안에서
   * 이 레이어의 모션만 왕복시키거나 멈춰 세운다 (core/evaluate.ts).
   *
   * 'repeat' 면 키를 만들지 않는다. shape 과 같은 이유다 (JSON 왕복 결정론).
   */
  motionLoop?: MotionLoopMode
  /**
   * 레이어 전체 색 덧씌우기. 없으면 원본 색 그대로다.
   *
   * amount 0 은 없음과 같은 그림이므로 키를 만들지 않는다 (JSON 왕복 결정론).
   */
  tint?: LayerTint
  /**
   * 앞 프리셋이 **이 레이어에** 심은 것의 기록 (motions/merge.ts 가 읽고 쓴다).
   *
   * 문서(presetRef)가 아니라 레이어에 두는 이유는 소유권이 레이어마다 다르기
   * 때문이다. 문서에 한 벌만 두면 다른 레이어에 프리셋을 얹는 순간 이 레이어의
   * 기록이 사라져서, 돌아와 프리셋을 갈아탈 때 앞 프리셋의 트랙과 이펙트가
   * 사용자 것으로 오인되어 영구히 잔류한다 (A -> B -> A).
   *
   * 아무것도 소유하지 않으면 키를 만들지 않는다. shape 과 같은 이유다
   * (JSON 왕복 결정론).
   */
  presetOwnership?: PresetOwnershipRecord
  tracks: Track[]
  modifiers: Modifier[]
  effects: EffectInstance[]
}

/**
 * 레이어 모션 배수의 범위.
 *
 * 상한 12 는 최소 주기 2프레임과 프레임 상한 120 에서 나온 실용값이다. 그보다 올려도
 * 24프레임짜리 문서에서는 주기가 2프레임 아래로 내려가 정수 격자에서 뭉개진다.
 * 실제 상한은 durationFrames / 2 로 한 번 더 조인다 (core/evaluate.ts effectiveRepeat).
 */
export const MOTION_REPEAT_MIN = 1
export const MOTION_REPEAT_MAX = 12

/**
 * 레이어 모션의 반복 방식.
 *
 *   repeat    매 주기 처음부터 다시 돈다. 지금까지의 동작이고 키를 만들지 않는다.
 *   pingPong  한 주기 안에서 갔다가 되돌아온다. 주기 끝 값이 시작 값과 같아
 *             문서 반복 이음새가 저절로 이어진다.
 *   once      첫 주기만 돌고 마지막 값에 멈춘다. motionRepeat 로 주기를 줄여
 *             "빨리 끝내고 멈추기" 를 만든다.
 */
export type MotionLoopMode = 'repeat' | 'pingPong' | 'once'

/**
 * 레이어 전체에 덧씌우는 색.
 *
 * 그림의 비투명 픽셀 위에 color 를 amount 만큼 섞는다. 알파는 건드리지 않아
 * 스티커의 투명 가장자리가 그대로 남는다. 폴더에 걸면 안의 모든 레이어가
 * 물려받는다 (자기 tint 가 있는 레이어는 자기 것이 이긴다).
 */
export interface LayerTint {
  /** #rrggbb */
  color: string
  /** 0..1. 0 이면 키를 만들지 않는다 (JSON 왕복 결정론). */
  amount: number
}

// ---------------------------------------------------------------------------
// 프로젝트
// ---------------------------------------------------------------------------

/**
 * 앞 프리셋이 심어 둔 것의 목록. 다음 프리셋이 "내가 지워도 되는 것" 을 알아본다.
 *
 * 정본은 **레이어의 presetOwnership** 이다 (Layer 주석). 문서(presetRef)에 한 벌만
 * 두면 마지막으로 프리셋을 받은 레이어의 기록만 남는다. A 에 "톡 튀며 등장" 을 걸고
 * B 에 아무 프리셋을 걸면 A 의 기록이 통째로 덮여서, 다시 A 에 "한 바퀴 회전" 을
 * 얹을 때 크기/투명도 트랙이 사용자 것으로 오인되어 회전하면서 계속 튀어오른다.
 * PresetRef 가 같은 필드를 여전히 갖는 것은 옛 저장 파일을 읽기 위해서다.
 */
export interface PresetOwnershipRecord {
  /**
   * 이 프리셋이 만든 트랙의 속성 목록.
   *
   * 다음 프리셋을 적용할 때 이 목록을 지운다. 없으면 앞 프리셋의 모션이 그대로 남아
   * 두 움직임이 겹쳐 재생된다. 예를 들어 "톡 튀며 등장"(크기+투명도) 다음에
   * "한 바퀴 회전"(회전)을 고르면 회전하면서 계속 튀어오른다.
   * 사용자가 직접 만든 트랙은 이 목록에 없으므로 살아남는다.
   */
  props?: TrackProp[]
  /**
   * 이 프리셋이 만든 이펙트의 id 목록.
   *
   * 트랙과 같은 이유다. 자글자글 다음에 흔들기를 고르면 흔들기는 이펙트를 정의하지
   * 않으므로 자글자글의 워프가 그대로 남아 두 효과가 겹친다.
   * 사용자가 직접 추가한 이펙트는 이 목록에 없으므로 살아남는다.
   */
  effectIds?: string[]
  /**
   * 이 프리셋이 레이어의 가리기 / 원근 거리를 심었는가.
   *
   * 트랙의 `props` 와 이펙트의 `effectIds` 와 같은 자리다. 둘 다 값이 하나뿐이라
   * 목록 대신 불리언이다. 이게 없으면 사용자가 인스펙터에서 직접 만든 가리기가
   * 다음 프리셋 클릭에 말없이 지워진다 (motions/merge.ts).
   */
  ownsReveal?: boolean
  ownsPerspective?: boolean
  /** 이 프리셋이 레이어의 글자 등장을 심었는가. ownsReveal 과 같은 자리다. */
  ownsCharAnim?: boolean
  /**
   * 이 프리셋이 레이어의 기준점을 옮겼는가. ownsReveal 과 같은 자리다.
   *
   * 경첩 프리셋만 쓴다. 문이 도는 축은 문 한복판이 아니라 경첩이 달린 변이라,
   * 기준점을 옮기지 않고서는 표현할 방법이 없다. 회전에 이동을 더해 흉내내는
   * 방법은 원근이 걸리면 성립하지 않는다. 원근 나눗셈 뒤의 자리는 평행이동으로
   * 되돌릴 수 없기 때문이다.
   */
  ownsAnchor?: boolean
}

/**
 * 소유권 필드(props / effectIds / owns*)는 **옛 저장 파일 전용**이다.
 *
 * 지금은 아무도 여기 쓰지 않는다. 적용은 레이어의 presetOwnership 에 기록하고,
 * 마이그레이션이 옛 파일의 이 필드들을 layerId 레이어로 옮긴다 (project/migrate.ts).
 * layerId 조차 없는 아주 옛 파일만 여기 남고, 그때는 ownershipFor 의 폴백이 읽는다.
 */
export interface PresetRef extends PresetOwnershipRecord {
  id: string
  macro: { speed: number; strength: number }
  /**
   * 이 프리셋이 실제로 얹힌 레이어.
   *
   * 세기 / 속도 슬라이더의 재적용 대상을 여기서 읽는다. "지금 고른 레이어" 로
   * 추측하면 도형을 하나 넣어 선택이 옮겨간 뒤 슬라이더를 끌 때 엉뚱한 레이어에
   * 모션이 심긴다. 트랙을 내지 않는 프리셋(흔들기 6 / 자글자글 5 / 지지직 8)은
   * `props` 가 빈 배열이라 그쪽으로는 소유 레이어를 역추적할 수 없다.
   *
   * 없으면 옛 프로젝트다. 그때만 `props` 로 근사한다.
   */
  layerId?: string
  /** PRO 에서 손대면 true. EASY 의 강도 슬라이더가 비활성화된다. */
  dirty: boolean
  /**
   * 속도 1 일 때의 재생 시간(초). 속도 노브의 기준선이다.
   *
   * emit 이 돌려준 길이가 아니라 요청한 기준선을 넣는다. 자글자글과 지지직 계열은
   * 홀드 배수로 길이를 반올림하는데(snapToHold), 그 결과를 기준선으로 되먹이면 속도를
   * 왕복할 때마다 오차가 다시 들어와 길이가 계속 늘어난다.
   * 속도 1 -> 0.5 -> 2 -> 0.5 -> 1 을 한 번 왕복하면 1.20초가 1.28초가 된다.
   *
   * 프레임 수로 저장하면 안 되는 이유는 두 가지다. 프레임은 상한 120 에 잘리므로
   * 나중에 속도를 곱해 되돌릴 수 없고, fps 가 바뀌면 같은 프레임 수가 다른 시간을
   * 뜻하게 된다. 초는 둘 다에서 자유롭다.
   *
   * 없으면 옛 프로젝트다. durationFrames / fps 로 되짚는다.
   */
  baseSec?: number
  /**
   * 등장이 끝난 뒤 머무는 시간. 전체 길이에서 차지하는 비율(%)이다. 없으면 기본값이다.
   *
   * 세기 / 속도처럼 프리셋을 갈아타도 따라가는 공통 노브다. 문서에 적는 이유는
   * 다시 열었을 때다. 화면 쪽 기억에만 두면 이어 연 뒤 세기를 스치는 순간 기본값으로
   * 돌아가고 길이가 바뀐다.
   */
  rest?: number
  /**
   * 속도 1 일 때의 fps. 속도가 낮아지며 내려간 fps 를 다시 올릴 때의 천장이다.
   *
   * 속도 유도 fps 는 절대 올리지 않는다는 규칙이 있다. 사용자가 "느리게" 를 요구했는데
   * fps 가 25 에서 50 으로 오르면 프레임 수와 파일 크기가 두 배가 되기 때문이다.
   * 그런데 천장을 "지금 문서 fps" 로 잡으면 한 번 내려간 fps 가 영영 안 올라와서,
   * 속도를 되돌려도 길이가 원래대로 돌아오지 않는다. 0.92초짜리가 0.88초로 어긋난다.
   *
   * 그래서 천장을 사용자가 고른 fps 로 따로 들고 있는다. 속도를 1 로 되돌리면
   * 이 값으로 복귀한다.
   */
  baseFps?: number
  /**
   * baseSec 이 "등장 뒤에 머무는 시간" 까지 담은 길이인가.
   *
   * 등장 프리셋은 한때 움직임만으로 끝났다. 그때 저장한 문서의 baseSec 은 움직임
   * 길이다. 지금은 같은 길이 안에 머무는 구간이 들어가므로, 옛 기준선을 그대로 쓰면
   * 세기 슬라이더를 스치는 순간 등장이 두 배로 빨라진다. 이 표식이 없는 문서는
   * 재적용할 때 기준선을 머무는 몫만큼 늘려 읽는다 (motions/apply.ts).
   */
  restBase?: boolean
}

/**
 * 컷 하나.
 *
 * 컷은 타임라인을 나눈 구간이다. 총 길이는 컷 길이의 합에서 겹침을 뺀 값이고,
 * 컷 순서가 곧 재생 순서다. 레이어는 자기 구간(inFrame/outFrame)으로 어느 컷에
 * 속하는지를 표현한다. 문서에 컷이 없으면 지금까지와 똑같은 한 컷짜리 문서다.
 */
export interface CutSpec {
  id: string
  name: string
  /** 이 컷의 길이(프레임). */
  frames: number
  /**
   * 앞 컷과 겹치는 프레임 수. 0 이면 딱 잘리는 컷 전환이고, 크면 디졸브다.
   * 첫 컷에서는 무시된다.
   */
  crossFrames: number
}

export interface MotionProject {
  schema: typeof SCHEMA_ID
  appVersion: string
  renderRevision: number
  canvas: CanvasConfig
  timeline: TimelineConfig
  safeZone: SafeZoneConfig
  assets: AssetRef[]
  layers: Layer[]
  /**
   * 컷 목록. 없으면 한 컷짜리 문서다(지금까지의 모든 프로젝트).
   * 있을 때만 키를 만든다. 빈 배열이 저장 파일에 남으면 왕복 JSON 이 달라진다.
   */
  cuts?: CutSpec[]
  presetRef?: PresetRef
}

/**
 * 렌더러에 넘기는 불변 스냅샷.
 * 지금은 MotionProject 와 같지만, 프리컴프가 들어오면 갈라진다.
 */
export type CompositionSnapshot = MotionProject

// ---------------------------------------------------------------------------
// 평가 결과 (렌더러 입력)
// ---------------------------------------------------------------------------

/** 트랙 + 모디파이어를 결합하고 오버스캔 솔버까지 적용한 최종 값. */
export interface ResolvedTransform {
  /**
   * Layer.baseScale 그대로. fit 기준 배율에 곱해진다.
   *
   * scaleX/scaleY 에 섞지 않는 이유는 기준점 보정 때문이다. 보정은 "움직이지 않는
   * 배율"로 재야 확대 모션이 기준점에서 자란다. 애니메이션되는 scaleX 에 섞으면
   * 보정도 같이 커져서 기준점이 아무 일도 하지 않게 된다.
   */
  baseScale: number
  scaleX: number
  scaleY: number
  rotate: number
  /** 3D 회전(도). 둘 다 0 이면 매트릭스가 지금까지와 완전히 같다. */
  rotateX: number
  rotateY: number
  /**
   * 3D 회전에 쓸 카메라 거리(레이어 긴 변의 배수). Layer.perspective 를 그대로 옮긴다.
   * 트랙이 아니라 별도 채널인 이유는 baseScale 과 같다. 애니메이션되지 않는 값이다.
   */
  perspective: number
  translateX: number
  translateY: number
  skewX: number
  skewY: number
  anchorX: number
  anchorY: number
  opacity: number
  /** 흐림 반경(px). 0 이면 또렷하다. 행렬이 아니라 렌더러의 별도 패스가 소비한다. */
  blur: number
  /** 가리기 진행률. 1 이면 전부 보인다. */
  reveal: number
  /** 글자 등장 진행률. 1 이면 전부 제자리다. */
  charIn: number
}

export interface ResolvedLayer {
  layerId: string
  assetId: string | null
  visible: boolean
  z: number
  fit: FitMode
  blend: BlendMode
  transform: ResolvedTransform
  effects: EffectInstance[]
  /**
   * 이 레이어가 폴더인가. 폴더는 아무것도 그리지 않고 안쪽 레이어의 매트릭스에만 얹힌다.
   *
   * 그리지 않는 레이어를 목록에서 빼지 않는 이유는, 렌더러와 오버스캔 솔버가
   * 같은 배열에서 폴더의 변환을 찾아야 하기 때문이다. 따로 실어 보내면 두 곳이
   * 어긋날 여지가 생긴다.
   */
  isFolder?: boolean
  /**
   * 이 레이어의 시계가 문서 시계와 다를 때만 실린다 (core/clock.ts).
   * 렌더러는 효과와 파티클을 문서 프레임이 아니라 이 값으로 돌린다.
   */
  clock?: { frame: number; durationFrames: number }
  /**
   * 영상 레이어다. 렌더러가 에셋 테이블 대신 레이어별 영상 프레임에서 텍스처를 찾는다
   * (renderer/index.ts setVideoFrame).
   */
  video?: boolean
  /** 소리 레이어다. 그리는 것이 없으므로 자르기의 밑판이 되지 못한다 (core/clip.ts). */
  audio?: boolean
  /** 담고 있는 폴더의 id. 렌더러가 이 사슬을 따라 매트릭스를 곱한다. */
  folderId?: string
  /** 바로 아래 레이어 모양으로 자른다. 밑판을 찾는 규칙은 core/clip.ts 다. */
  clipToBelow?: boolean
  /** 자르기를 뒤집는다. 밑판 바깥에서만 보인다. */
  clipInvert?: boolean
  /** 자르는 틀로만 쓴다. 이 레이어 자신은 그리지 않는다. */
  matteOnly?: boolean
  /** 반복 배치의 몇 번째 복사본인가. 원본에는 없다. */
  instance?: number
  /**
   * 도형 레이어의 모양. 렌더러가 에셋 대신 이걸 그린다.
   *
   * 렌더러에 원본 Layer 를 넘기지 않는 이유는 그리기 루프가 문서를 다시 뒤지면
   * 레이어 수의 제곱만큼 탐색이 늘기 때문이다. 평가 단계에서 한 번만 실어 보낸다.
   */
  shape?: ShapeSpec
  /** 글자 레이어의 내용. 렌더러가 에셋 대신 이걸 그린다. */
  text?: TextSpec
  /** 파티클 레이어의 내용. 렌더러가 에셋 대신 이걸 그린다. */
  particle?: ParticleSpec
  /** 글자 등장 모양. 진행률은 transform.charIn 이다. */
  charAnim?: CharAnimSpec
  /**
   * 가리기 모양. 진행률은 transform.reveal 이다.
   * shape 과 같은 이유로 있을 때만 키를 만든다 (JSON 결정론).
   */
  reveal?: RevealSpec
  /**
   * 색 덧씌우기. 자기 것이 없으면 가장 가까운 폴더의 것을 물려받은 값이다.
   * 렌더러가 프레임마다 색을 파싱하지 않도록 평가 단계에서 숫자로 풀어 싣는다.
   */
  tint?: { r: number; g: number; b: number; amount: number }
}

// ---------------------------------------------------------------------------
// 렌더 타깃
// ---------------------------------------------------------------------------

export interface RenderTarget {
  gl: WebGL2RenderingContext
  width: number
  height: number
  /** null = 기본 프레임버퍼(화면) */
  fbo: WebGLFramebuffer | null
}

/** GPU 에 올라간 에셋. 프레임마다 createImageBitmap 을 호출하지 않는다. */
export interface GpuAsset {
  texture: WebGLTexture
  width: number
  height: number
  hasAlpha: boolean
}

export type AssetTable = ReadonlyMap<string, GpuAsset>
