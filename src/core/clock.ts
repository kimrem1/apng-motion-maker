/**
 * 레이어의 시계.
 *
 * 이 도구는 스티커(짧은 반복 한 토막)에서 시작했다. 그때는 모든 레이어의 모션이
 * 문서 시간 0 에서 출발해 문서 길이만큼을 한 바퀴로 돌았다. 레이어 구간
 * (inFrame / outFrame)은 "언제 보이는가" 만 정했다.
 *
 * 영상 편집에서는 그것만으로는 모자란다. 10초 지점에 놓은 자막에 "톡 튀며 등장" 을
 * 걸면 0초에 혼자 튀고 끝난다. 클립을 옆으로 옮겨도 모션은 제자리에 남는다.
 *
 * 그래서 레이어마다 시계를 둘 수 있게 한다. 필드는 둘이고 둘 다 선택이다.
 *
 *   timeOffset  이 레이어의 0 프레임이 문서의 몇 프레임인가. 없으면 0.
 *   timeSpan    이 레이어의 한 바퀴가 몇 프레임인가. 없으면 문서 길이.
 *
 * 둘 다 없는 레이어는 예전과 식이 한 글자도 다르지 않다. **옛 문서의 픽셀은 한 점도
 * 바뀌지 않는다.**
 *
 * 조작과의 약속 (애프터 이펙트의 레이어와 같다)
 *   - 막대를 통째로 옮기면 timeOffset 도 같이 간다. 모션과 영상 내용이 따라온다.
 *   - 막대의 끝을 다듬으면 구간만 바뀐다. 내용은 제자리에 있고 보이는 범위만 달라진다.
 *   - 막대를 자르면 양쪽 모두 같은 시계를 갖는다. 자른 자리에서 모션이 이어진다.
 *
 * 영상과 소리 레이어도 같은 시계를 쓴다. 소스의 0초가 timeOffset 에 놓인다.
 */

import type { Layer } from './types.ts'

export interface LayerClock {
  /** 이 레이어의 0 프레임이 문서의 몇 프레임인가. */
  start: number
  /** 이 레이어의 한 바퀴 길이(프레임 수). 언제나 1 이상이다. */
  frames: number
}

type Timed = Pick<Layer, 'timeOffset' | 'timeSpan'>

export function layerClock(layer: Timed, docDurationFrames: number): LayerClock {
  const start =
    typeof layer.timeOffset === 'number' && Number.isFinite(layer.timeOffset)
      ? Math.round(layer.timeOffset)
      : 0
  const frames =
    typeof layer.timeSpan === 'number' && Number.isFinite(layer.timeSpan) && layer.timeSpan >= 1
      ? Math.round(layer.timeSpan)
      : Math.max(1, docDurationFrames)
  return { start, frames }
}

/** 이 레이어가 문서와 다른 시계를 갖는가. */
export function hasOwnClock(layer: Timed): boolean {
  return (
    (typeof layer.timeOffset === 'number' && layer.timeOffset !== 0) ||
    typeof layer.timeSpan === 'number'
  )
}

/**
 * 문서 프레임을 이 레이어의 프레임으로.
 *
 * 시작 전은 0 에 붙인다. 구간을 시계보다 앞으로 늘여 둔 레이어는 그동안 첫 자세로
 * 서 있는다. 음수 프레임을 흘려보내면 반복 계산(%)이 뒤에서부터 거꾸로 돈다.
 */
export function toLayerFrame(clock: LayerClock, docFrame: number): number {
  return clock.start === 0 ? docFrame : Math.max(0, docFrame - clock.start)
}

/** 레이어 프레임을 문서 프레임으로. 타임라인이 키를 그릴 자리를 찾을 때 쓴다. */
export function toDocFrame(clock: LayerClock, layerFrame: number): number {
  return layerFrame + clock.start
}
