/**
 * 좌측 도크. 만들기 도구 레일과, 그 옆에 펼쳐지는 갤러리 한 장이다.
 *
 * 레이어 목록은 여기 없다. 타임라인의 머리 열로 옮겼다 (ui/layers/LayerPanel.tsx).
 * 그래서 갤러리가 도크 높이를 전부 쓴다.
 *
 * 규칙 세 가지.
 *   1. 갤러리는 접을 수 있다. 레일에서 지금 열린 도구를 한 번 더 누르면 접히고,
 *      다른 도구를 누르면 그 도구로 열린다. 미리보기를 넓게 보고 싶을 때 쓴다.
 *   2. 폭과 접힘은 localStorage 에 남긴다. 문서가 아니므로 프로젝트 파일에 넣지
 *      않고 실행취소 대상도 아니다.
 *   3. 창을 줄이면 저장된 폭이 스테이지를 밀어내므로 다시 가둔다.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

import { CreatorTabs } from '@/ui/shapes/CreatorTabs.tsx'

const WIDTH_STORAGE_KEY = 'mm.leftDock.width'
const OPEN_STORAGE_KEY = 'mm.leftDock.open'

/** 이 폭 이상인 창에서만 갤러리를 펼친 채로 시작한다. */
const OPEN_BY_DEFAULT_MIN_W = 1280

/** 화살표 한 번의 이동량. Shift 를 누르면 3배다. */
const STEP_PX = 16

/** 레일(56px)에 프리셋 카드 한 열이 들어가는 갤러리 폭을 더한 값이다. */
const MIN_W = 260
/** 도크 폭의 상한. 도크는 목록이지 편집 화면이 아니다. */
const MAX_W = 616
/**
 * 스테이지와 인스펙터 몫으로 남겨 두는 폭. 인스펙터(300px)에 스테이지 최소폭을
 * 더한 값이다. 이게 없으면 좁은 창에서 도크가 미리보기를 0 으로 밀어낸다.
 */
const KEEP_RIGHT = 720

function readStoredWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY)
    if (raw === null) return null
    const n = Number(raw)
    return Number.isFinite(n) && n >= MIN_W ? n : null
  } catch {
    // 프라이빗 모드에서 막힐 수 있다. 기본값으로 연다.
    return null
  }
}

function writeStoredWidth(px: number | null): void {
  try {
    if (px === null) window.localStorage.removeItem(WIDTH_STORAGE_KEY)
    else window.localStorage.setItem(WIDTH_STORAGE_KEY, String(Math.round(px)))
  } catch {
    // 저장에 실패해도 이번 세션 동안은 그대로 쓴다.
  }
}

/**
 * 고른 적이 없을 때의 기본값은 창 폭이 정한다.
 *
 * 좁은 창(1280px 미만)에서 갤러리까지 펼치면 가운데의 미리보기와 타임라인이
 * 400px 남짓으로 눌린다. 그때는 레일만 보이고 시작한다. 한 번이라도 직접 열거나
 * 접었으면 그 선택을 따른다.
 */
function readStoredOpen(): boolean {
  try {
    const raw = window.localStorage.getItem(OPEN_STORAGE_KEY)
    if (raw === '1') return true
    if (raw === '0') return false
  } catch {
    // 아래의 기본값으로 연다.
  }
  return window.innerWidth >= OPEN_BY_DEFAULT_MIN_W
}

function writeStoredOpen(open: boolean): void {
  try {
    window.localStorage.setItem(OPEN_STORAGE_KEY, open ? '1' : '0')
  } catch {
    // 저장에 실패해도 이번 세션 동안은 그대로 쓴다.
  }
}

export function LeftDock() {
  const dockRef = useRef<HTMLDivElement | null>(null)

  const [open, setOpen] = useState<boolean>(() => readStoredOpen())
  const changeOpen = useCallback((next: boolean): void => {
    setOpen(next)
    writeStoredOpen(next)
  }, [])

  const [width, setWidth] = useState<number | null>(() => readStoredWidth())
  /** 상태를 읽는 최신 사본. 포인터 핸들러가 옛 값을 보지 않게 한다. */
  const widthRef = useRef<number | null>(width)
  const dragRef = useRef<{ pointerId: number; startX: number; startW: number } | null>(null)
  /** 실제로 나온 폭과 지금 허용되는 최대 폭. 손잡이의 aria 값에 쓴다. */
  const [shownW, setShownW] = useState(MIN_W)
  const [maxW, setMaxW] = useState(MAX_W)

  const applyWidth = useCallback((px: number | null): void => {
    widthRef.current = px
    setWidth(px)
  }, [])

  /** 창 크기가 허락하는 폭으로 가둔다. 스테이지와 인스펙터 몫은 남긴다. */
  const clampWidth = useCallback((px: number): number => {
    const limit = Math.max(MIN_W, Math.min(MAX_W, window.innerWidth - KEEP_RIGHT))
    return Math.max(MIN_W, Math.min(px, limit))
  }, [])

  // 실제로 나온 폭을 잰다. 접었다 펼 때도 값이 바뀐다.
  useEffect(() => {
    const dock = dockRef.current
    if (!dock || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      setShownW(Math.round(dock.getBoundingClientRect().width))
    })
    observer.observe(dock)
    return () => observer.disconnect()
  }, [])

  // 창을 줄이면 저장된 폭이 스테이지를 밀어낸다. 다시 가두고 최대값 표시도 맞춘다.
  // 도크 폭은 스스로 정하는 값이라 ResizeObserver 로는 창 축소를 못 듣는다.
  useEffect(() => {
    const onResize = (): void => {
      setMaxW(Math.max(MIN_W, Math.min(MAX_W, window.innerWidth - KEEP_RIGHT)))
      const w = widthRef.current
      if (w === null) return
      const c = clampWidth(w)
      if (c !== w) applyWidth(c)
    }
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [clampWidth, applyWidth])

  const currentWidth = useCallback((): number => {
    return widthRef.current ?? shownW
  }, [shownW])

  const commitWidth = useCallback(
    (px: number | null): void => {
      applyWidth(px)
      writeStoredWidth(px)
    },
    [applyWidth],
  )

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>): void {
    if (e.button !== 0) return
    e.preventDefault()
    dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startW: currentWidth() }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 캡처를 못 잡아도 드래그는 계속된다.
    }
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    // 저장은 손을 뗄 때 한 번만 한다. localStorage 쓰기는 동기라 프레임마다 부르면 끊긴다.
    applyWidth(clampWidth(drag.startW + (e.clientX - drag.startX)))
  }

  function endDrag(e: ReactPointerEvent<HTMLDivElement>): void {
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
    writeStoredWidth(widthRef.current)
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>): void {
    const step = STEP_PX * (e.shiftKey ? 3 : 1)
    let next: number
    if (e.key === 'ArrowRight') next = currentWidth() + step
    else if (e.key === 'ArrowLeft') next = currentWidth() - step
    else if (e.key === 'Home') next = MIN_W
    else if (e.key === 'End') next = maxW
    else if (e.key === 'Enter' || e.key === 'Escape') {
      // 기본 폭으로 되돌린다. 더블클릭과 같은 동작이다.
      e.preventDefault()
      commitWidth(null)
      return
    } else return

    e.preventDefault()
    commitWidth(clampWidth(next))
  }

  const style =
    open && width !== null
      ? ({ '--mm-dock-w': `${Math.round(width)}px` } as CSSProperties)
      : undefined

  const className = [
    'mm-app-source mm-left-dock',
    open ? '' : 'is-collapsed',
    open && width !== null ? 'is-w-resized' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div ref={dockRef} className={className} style={style}>
      <CreatorTabs open={open} onOpenChange={changeOpen} />

      {/*
        폭 손잡이. 우측 테두리에 걸쳐 있어 도크와 스테이지 사이를 끈다.
        role="separator" 에 tabIndex 를 주면 창 분할 손잡이가 된다.
        마우스가 없어도 화살표로 같은 조작이 되어야 한다.
        접힌 동안에는 끌 폭이 없으므로 두지 않는다.
      */}
      {open ? (
        <div
          className="mm-dock-wresizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="왼쪽 패널 폭 조절"
          aria-valuenow={Math.round(width ?? shownW)}
          aria-valuemin={MIN_W}
          aria-valuemax={Math.round(maxW)}
          aria-valuetext={`왼쪽 패널 폭 ${Math.round(width ?? shownW)}픽셀`}
          tabIndex={0}
          title="끌어서 만들기 패널의 폭을 바꿉니다. 두 번 누르면 기본 폭으로 돌아갑니다."
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={() => commitWidth(null)}
          onKeyDown={onKeyDown}
        />
      ) : null}
    </div>
  )
}

export default LeftDock
