/**
 * 프리뷰 스테이지.
 *
 * 캔버스의 드로잉 버퍼는 항상 내보내기 해상도다(useRenderer.ts). 여기서는 표시 크기만
 * CSS 로 계산한다. zoom 이 'fit' 이면 미리보기 영역에 꽉 차게 줄이거나 키운다.
 *
 * 체커보드는 테마와 무관하게 중립 회색 2톤 고정이다.
 * 다크에서 검은 체커보드를 쓰면 어두운 이미지의 투명 영역이 안 보인다.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'

import { useDocumentStore } from '@/state/document.ts'
import { GRID_SIZES, useUiStore } from '@/state/ui.ts'
import { StageOverlay } from './StageOverlay.tsx'
import { useRenderer } from './useRenderer.ts'

const PREVIEW_CSS = `
.preview {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--bg);
}

.preview__stage {
  display: flex;
  flex: 1;
  min-height: 0;
  padding: var(--sp-5);
  overflow: auto;
}

/*
 * 맞춤일 때는 넘칠 일이 없으므로 스크롤바를 아예 두지 않는다. 영역 높이가 바뀌는
 * 순간(알림 줄이 뜨거나 타임라인을 끌 때) 새 배율이 잡히기 전 한 프레임 동안
 * 스크롤바가 번쩍였다 사라지는 것을 막는다.
 */
.preview__stage.is-fit {
  overflow: hidden;
}

/* margin auto 로 가운데를 잡는다. align-items:center 는 넘칠 때 위쪽이 잘린다. */
.preview__frame {
  position: relative;
  flex: none;
  margin: auto;
  box-shadow: var(--shadow-2);
  background-color: var(--checker-a);
  background-image: repeating-conic-gradient(
    var(--checker-b) 0% 25%,
    var(--checker-a) 0% 50%
  );
  background-size: 16px 16px;
}

/*
 * WebGL 캔버스가 들어앉는 자리. 프레임과 크기가 같다.
 *
 * 프레임에 직접 붙이지 않는 이유는 useRenderer 가 canvas element 를 직접 만들어
 * 넣기 때문이다. React 가 관리하는 부모에 DOM 노드를 손으로 끼우면 형제 순서가
 * 바뀔 때 React 의 참조와 어긋난다. 호스트를 따로 두면 그 부모에는 React 자식이
 * 하나도 없어서 그런 일이 아예 생기지 않는다.
 */
.preview__gl {
  position: absolute;
  inset: 0;
}

.preview__notice {
  margin: auto;
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
  max-width: 460px;
  padding: var(--sp-6);
  text-align: center;
}

.preview__notice-title {
  font-size: var(--fs-lg);
  font-weight: 600;
  color: var(--text);
}

.preview__notice-body {
  color: var(--text-muted);
}

.preview__notice-detail {
  color: var(--text-faint);
  font-size: var(--fs-xs);
}

.preview__empty {
  margin: auto;
  display: flex;
  min-width: 0;
}

.preview__bar {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4);
  border-top: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-muted);
  font-size: var(--fs-xs);
}

.preview__size {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.preview__scale {
  font-variant-numeric: tabular-nums;
}

.preview__zoom {
  display: flex;
  gap: var(--sp-1);
  margin-left: auto;
}

.preview__grid-ctl {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
}

.preview__grid-ctl .mm-select {
  min-height: 24px;
  padding: 0 var(--sp-2);
  font-size: var(--fs-xs);
}

.preview__zoom .mm-btn,
.preview__grid-ctl .mm-btn {
  min-height: 24px;
  padding: 0 var(--sp-3);
  font-size: var(--fs-xs);
}

.preview__zoom .mm-btn[aria-pressed='true'],
.preview__grid-ctl .mm-btn[aria-pressed='true'] {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--text);
}
`

export interface PreviewCanvasProps {
  /** 이미지가 하나도 없을 때 캔버스 대신 보여줄 노드. App 이 드롭존을 주입한다. */
  emptyState?: ReactNode
}

export function PreviewCanvas({ emptyState }: PreviewCanvasProps): ReactNode {
  const canvasW = useDocumentStore((s) => s.doc.canvas.w)
  const canvasH = useDocumentStore((s) => s.doc.canvas.h)
  const layerCount = useDocumentStore((s) => s.doc.layers.length)

  const zoom = useUiStore((s) => s.zoom)
  const setZoom = useUiStore((s) => s.setZoom)
  const gridOn = useUiStore((s) => s.gridOn)
  const gridSize = useUiStore((s) => s.gridSize)
  const toggleGrid = useUiStore((s) => s.toggleGrid)
  const setGridSize = useUiStore((s) => s.setGridSize)
  const rendererError = useUiStore((s) => s.rendererError)

  const { hostRef } = useRenderer()

  const stageRef = useRef<HTMLDivElement | null>(null)
  const [stageW, setStageW] = useState(0)
  const [stageH, setStageH] = useState(0)

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect) return
      setStageW(rect.width)
      setStageH(rect.height)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /*
   * 'fit' 은 영역에 꽉 차게 맞춘다. 작은 캔버스는 키우고 큰 캔버스는 줄인다.
   *
   * 예전에는 1 을 넘기지 않았다(축소만). 그러면 200x160 같은 작은 스티커는 넓은
   * 화면 한가운데 우표만 하게 떠서 '맞춤' 을 눌러도 아무 일이 없는 것처럼 보였다.
   * 픽셀 그대로 보고 싶을 때는 100% 가 따로 있다.
   *
   * 영역 크기는 내림해서 쓴다. 소수점 폭을 그대로 쓰면 반올림한 표시 크기가 영역을
   * 1px 넘어 스크롤바가 생기고, 그 스크롤바가 영역을 줄여 배율이 다시 흔들린다.
   */
  const measured = stageW >= 1 && stageH >= 1
  const fitScale = measured
    ? Math.min(Math.floor(stageW) / canvasW, Math.floor(stageH) / canvasH)
    : 1
  const scale = zoom === 'fit' ? fitScale : zoom
  const dispW = Math.max(1, Math.round(canvasW * scale))
  const dispH = Math.max(1, Math.round(canvasH * scale))

  let content: ReactNode
  if (rendererError) {
    content = (
      <div className="preview__notice" role="alert">
        <p className="preview__notice-title">이 브라우저에서는 실행할 수 없습니다</p>
        <p className="preview__notice-body">
          이 도구는 그림을 그리는 데 WebGL2 를 사용합니다. 지금 브라우저에서는 WebGL2 를 쓸 수
          없습니다. 최신 버전의 Chrome, Edge, Firefox, Safari 에서 열어주세요.
        </p>
        <p className="preview__notice-detail">{rendererError}</p>
      </div>
    )
  } else if (layerCount === 0) {
    content = (
      <div className="preview__empty">
        {emptyState ?? (
          <div className="preview__notice">
            <p className="preview__notice-title">이미지나 영상을 여기에 끌어다 놓으세요</p>
            <p className="preview__notice-body">
              그림, 영상, 소리 파일을 올릴 수 있습니다. 이미지는 붙여넣기(Ctrl+V)도 됩니다.
            </p>
          </div>
        )}
      </div>
    )
  } else {
    content = (
      <div className="preview__frame" style={{ width: `${dispW}px`, height: `${dispH}px` }}>
        <div ref={hostRef} className="preview__gl" />
        <StageOverlay scale={scale} />
      </div>
    )
  }

  return (
    <div className="preview">
      <style href="mm-preview-canvas" precedence="default">
        {PREVIEW_CSS}
      </style>

      <div className={zoom === 'fit' ? 'preview__stage is-fit' : 'preview__stage'} ref={stageRef}>
        {content}
      </div>

      <div className="preview__bar">
        <span className="preview__size">
          {canvasW} x {canvasH}
        </span>
        <span className="preview__scale">{Math.round(scale * 100)}%</span>

        {/*
          격자는 배치를 돕는 보조선이라 배율 옆에 둔다. 둘 다 "지금 어떻게 보고
          있는가" 이지 그림 자체가 아니다.
        */}
        <div className="preview__grid-ctl">
          <button
            type="button"
            className="mm-btn"
            aria-pressed={gridOn}
            onClick={toggleGrid}
            title="격자 보기. 켜면 끌어 옮길 때 격자에 맞춰 붙습니다 (Ctrl+')"
          >
            격자
          </button>
          <select
            className="mm-select"
            value={gridSize}
            disabled={!gridOn}
            aria-label="격자 칸 크기"
            title="격자 한 칸의 크기"
            onChange={(e) => setGridSize(Number(e.target.value))}
          >
            {GRID_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}px
              </option>
            ))}
          </select>
        </div>

        <div className="preview__zoom" role="group" aria-label="화면 배율">
          <button
            type="button"
            className="mm-btn"
            aria-pressed={zoom === 'fit'}
            onClick={() => setZoom('fit')}
          >
            맞춤
          </button>
          <button
            type="button"
            className="mm-btn"
            aria-pressed={zoom === 0.5}
            onClick={() => setZoom(0.5)}
          >
            50%
          </button>
          <button
            type="button"
            className="mm-btn"
            aria-pressed={zoom === 1}
            onClick={() => setZoom(1)}
          >
            100%
          </button>
        </div>
      </div>
    </div>
  )
}
