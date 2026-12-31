/**
 * 영역의 폭이나 높이를 손잡이로 바꾸는 공용 훅.
 *
 * 왼쪽 도크의 폭(LeftDock.tsx)과 타임라인 높이(App.tsx)는 각자 같은 일을 손으로
 * 적어 두었다. 손잡이가 더 늘면서(인스펙터 폭, 타임라인 레이어 열 폭) 세 번째
 * 사본을 만드는 대신 여기로 모았다. 규칙은 그 둘과 같다.
 *   1. 값은 localStorage 에 남긴다. 문서가 아니므로 실행취소 대상이 아니다.
 *   2. null 은 "손대기 전" 이다. 그때는 CSS 기본값이 그대로 쓰인다.
 *   3. 저장은 손을 뗄 때 한 번만 한다. localStorage 쓰기는 동기라 프레임마다
 *      부르면 드래그가 끊긴다.
 *   4. 마우스가 없어도 화살표로 같은 조작이 된다 (role="separator" + tabIndex).
 *   5. 창을 줄이면 저장된 값이 옆 영역을 밀어내므로 다시 가둔다.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

/** 화살표 한 번의 이동량. Shift 를 누르면 3배다. */
const STEP_PX = 16

export interface ResizableOptions {
  storageKey: string
  /** x 면 폭(세로 손잡이), y 면 높이(가로 손잡이). */
  axis: 'x' | 'y'
  /**
   * 포인터가 +방향(오른쪽 / 아래)으로 갈 때 값이 커지면 1, 작아지면 -1.
   * 오른쪽 패널의 왼쪽 가장자리 손잡이는 왼쪽으로 끌어야 넓어지므로 -1 이다.
   */
  grow: 1 | -1
  min: number
  /** 지금 창 크기에서 허용되는 최대값. 창이 바뀔 때마다 다시 부른다. */
  max(): number
  /** 손대기 전(null)일 때의 실제 크기. 드래그의 출발값과 aria 값에 쓴다. */
  measure(): number
  /** 낭독기가 읽을 이름. 예: '인스펙터 폭 조절' */
  label: string
}

export interface ResizableHandleProps {
  role: 'separator'
  'aria-orientation': 'vertical' | 'horizontal'
  'aria-label': string
  'aria-valuenow': number
  'aria-valuemin': number
  'aria-valuemax': number
  'aria-valuetext': string
  tabIndex: 0
  onPointerDown(e: ReactPointerEvent<HTMLElement>): void
  onPointerMove(e: ReactPointerEvent<HTMLElement>): void
  onPointerUp(e: ReactPointerEvent<HTMLElement>): void
  onPointerCancel(e: ReactPointerEvent<HTMLElement>): void
  onDoubleClick(): void
  onKeyDown(e: ReactKeyboardEvent<HTMLElement>): void
}

function readStored(key: string, min: number): number | null {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return null
    const n = Number(raw)
    return Number.isFinite(n) && n >= min ? n : null
  } catch {
    // 프라이빗 모드에서 막힐 수 있다. 기본값으로 연다.
    return null
  }
}

function writeStored(key: string, px: number | null): void {
  try {
    if (px === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(Math.round(px)))
  } catch {
    // 저장에 실패해도 이번 세션 동안은 그대로 쓴다.
  }
}

export function useResizable(options: ResizableOptions): {
  /** null 이면 손대기 전이다. CSS 기본값을 쓴다. */
  size: number | null
  handleProps: ResizableHandleProps
} {
  const { storageKey, axis, grow, min, label } = options
  // 호출자가 매 렌더마다 새 함수를 넘겨도 핸들러가 다시 만들어지지 않게 한다.
  const optionsRef = useRef(options)
  optionsRef.current = options

  const [size, setSize] = useState<number | null>(() => readStored(storageKey, min))
  /** 상태를 읽는 최신 사본. 포인터 핸들러가 옛 값을 보지 않게 한다. */
  const sizeRef = useRef<number | null>(size)
  const dragRef = useRef<{ pointerId: number; start: number; startSize: number } | null>(null)
  const [limit, setLimit] = useState(min)
  const [shown, setShown] = useState(min)

  const apply = useCallback((px: number | null): void => {
    sizeRef.current = px
    setSize(px)
  }, [])

  const clamp = useCallback(
    (px: number): number => {
      const top = Math.max(min, optionsRef.current.max())
      return Math.max(min, Math.min(px, top))
    },
    [min],
  )

  // 창을 줄이면 저장된 값이 옆 영역을 밀어낸다. 다시 가두고 표시값도 맞춘다.
  useEffect(() => {
    const sync = (): void => {
      setLimit(Math.max(min, optionsRef.current.max()))
      setShown(Math.round(optionsRef.current.measure()))
      const cur = sizeRef.current
      if (cur === null) return
      const c = clamp(cur)
      if (c !== cur) apply(c)
    }
    sync()
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [min, clamp, apply])

  const current = useCallback((): number => {
    return sizeRef.current ?? optionsRef.current.measure()
  }, [])

  const commit = useCallback(
    (px: number | null): void => {
      apply(px)
      writeStored(storageKey, px)
    },
    [apply, storageKey],
  )

  function onPointerDown(e: ReactPointerEvent<HTMLElement>): void {
    if (e.button !== 0) return
    e.preventDefault()
    // 손잡이가 다른 드래그 영역(타임라인 등) 안에 있을 수 있다. 위로 올리지 않는다.
    e.stopPropagation()
    dragRef.current = {
      pointerId: e.pointerId,
      start: axis === 'x' ? e.clientX : e.clientY,
      startSize: current(),
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 캡처를 못 잡아도 드래그는 계속된다.
    }
  }

  function onPointerMove(e: ReactPointerEvent<HTMLElement>): void {
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    const pos = axis === 'x' ? e.clientX : e.clientY
    apply(clamp(drag.startSize + (pos - drag.start) * grow))
  }

  function endDrag(e: ReactPointerEvent<HTMLElement>): void {
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    dragRef.current = null
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // 이미 놓았다.
    }
    writeStored(storageKey, sizeRef.current)
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLElement>): void {
    const step = STEP_PX * (e.shiftKey ? 3 : 1)
    const plus = axis === 'x' ? 'ArrowRight' : 'ArrowDown'
    const minus = axis === 'x' ? 'ArrowLeft' : 'ArrowUp'
    let next: number
    if (e.key === plus) next = current() + step * grow
    else if (e.key === minus) next = current() - step * grow
    else if (e.key === 'Home') next = min
    else if (e.key === 'End') next = limit
    else if (e.key === 'Enter' || e.key === 'Escape') {
      // 기본 크기로 되돌린다. 더블클릭과 같은 동작이다.
      e.preventDefault()
      e.stopPropagation()
      commit(null)
      return
    } else return

    e.preventDefault()
    e.stopPropagation()
    commit(clamp(next))
  }

  const now = Math.round(size ?? shown)

  return {
    size,
    handleProps: {
      role: 'separator',
      'aria-orientation': axis === 'x' ? 'vertical' : 'horizontal',
      'aria-label': label,
      'aria-valuenow': now,
      'aria-valuemin': min,
      'aria-valuemax': Math.round(Math.max(limit, now)),
      'aria-valuetext': `${now}픽셀`,
      tabIndex: 0,
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onDoubleClick: () => commit(null),
      onKeyDown,
    },
  }
}
