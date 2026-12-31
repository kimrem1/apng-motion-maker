/**
 * 문서 설정. 상단 바 가운데의 칩과, 누르면 그 아래 열리는 판이다.
 *
 * 캔버스 크기, 속도, 길이, 반복은 문서 하나에 한 번 정하면 거의 다시 만지지 않는다.
 * 예전에는 인스펙터 맨 위(캔버스), 미리보기 아래(속도, 길이), 인스펙터 맨 아래(반복)에
 * 흩어져 늘 자리를 차지했다. 지금은 칩이 현재 값을 한 줄로 보여 주고, 바꿀 때만 연다.
 *
 * 판은 모달이 아니다. 열어 둔 채로 미리보기를 보며 값을 바꿀 수 있어야 하므로
 * 포커스를 가두지 않는다. 바깥을 누르거나 Esc 를 누르면 닫힌다.
 */

import { useEffect, useId, useRef, useState } from 'react'

import { frameToSec } from '@/core/time.ts'
import { useDocumentStore } from '@/state/document.ts'
import { TimingFields } from '@/ui/canvas/TransportBar.tsx'
import { CanvasSection, LoopSection } from '@/ui/inspector/Inspector.tsx'

const DOC_SETTINGS_CSS = `
.mm-docset {
  position: relative;
  min-width: 0;
}

.mm-docset__chip {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  max-width: 100%;
  min-height: 30px;
  padding: 0 var(--sp-3);
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--surface-raised);
  color: var(--text);
  font-size: var(--fs-sm);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  transition:
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}

.mm-docset__chip:hover,
.mm-docset__chip[aria-expanded='true'] {
  border-color: var(--accent);
  background: var(--surface-hover);
}

.mm-docset__sep {
  color: var(--text-faint);
}

.mm-docset__caret {
  flex: none;
  color: var(--text-muted);
  transition: transform var(--dur-fast) var(--ease-standard);
}

.mm-docset__chip[aria-expanded='true'] .mm-docset__caret {
  transform: rotate(180deg);
}

.mm-docset__panel {
  position: absolute;
  top: calc(100% + var(--sp-2));
  left: 50%;
  z-index: 40;
  width: 300px;
  max-height: calc(100dvh - var(--toolbar-h) - var(--sp-5));
  padding: var(--sp-4);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface-raised);
  box-shadow: var(--shadow-2);
  overflow-y: auto;
  transform: translateX(-50%);
}

/* 좁은 화면에서는 칩의 값 일부를 접는다. 판 안에 전부 있다. */
@media (max-width: 1100px) {
  .mm-docset__opt {
    display: none;
  }
}

@media (max-width: 640px) {
  .mm-docset__panel {
    position: fixed;
    top: calc(var(--toolbar-h) + var(--sp-2));
    left: var(--sp-3);
    right: var(--sp-3);
    width: auto;
    transform: none;
  }
}
`

function IconCaret() {
  return (
    <svg className="mm-docset__caret" width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M2 3.5L5 6.5l3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function DocSettings() {
  const w = useDocumentStore((s) => s.doc.canvas.w)
  const h = useDocumentStore((s) => s.doc.canvas.h)
  const fps = useDocumentStore((s) => s.doc.timeline.fps)
  const durationFrames = useDocumentStore((s) => s.doc.timeline.durationFrames)

  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const chipRef = useRef<HTMLButtonElement | null>(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return

    const onPointerDown = (e: PointerEvent): void => {
      const root = rootRef.current
      if (!root || !(e.target instanceof Node) || root.contains(e.target)) return
      /*
       * 닫기 전에 입력 칸의 포커스를 먼저 뗀다. 폭과 길이 칸은 blur 에서 값을 확정하는데,
       * 판이 먼저 사라지면 브라우저에 따라 blur 가 오지 않아 방금 친 값이 버려진다.
       */
      const active = document.activeElement
      if (active instanceof HTMLElement && root.contains(active)) active.blur()
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // 판 안에서 누른 Esc 만 받는다. 다른 대화상자의 Esc 까지 가로채지 않는다.
      const root = rootRef.current
      if (!root || !(e.target instanceof Node) || !root.contains(e.target)) return
      e.stopPropagation()
      setOpen(false)
      chipRef.current?.focus()
    }

    // 캡처 단계에서 듣는다. 캔버스가 pointerdown 을 삼켜도 닫혀야 한다.
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const seconds = frameToSec(durationFrames, fps).toFixed(2)

  return (
    <div ref={rootRef} className="mm-docset">
      <style href="mm-doc-settings" precedence="default">
        {DOC_SETTINGS_CSS}
      </style>

      <button
        ref={chipRef}
        type="button"
        className="mm-docset__chip"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`문서 설정. 캔버스 ${w} x ${h}, ${fps} fps, ${seconds}초`}
        title="캔버스 크기, 속도, 길이, 반복을 바꿉니다"
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          {w} × {h}
        </span>
        <span className="mm-docset__sep mm-docset__opt" aria-hidden="true">
          |
        </span>
        <span className="mm-docset__opt">{fps} fps</span>
        <span className="mm-docset__sep" aria-hidden="true">
          |
        </span>
        <span>{seconds}초</span>
        <IconCaret />
      </button>

      {open ? (
        <div id={panelId} className="mm-docset__panel" role="group" aria-label="문서 설정">
          <CanvasSection />
          <section className="mm-section" aria-labelledby="mm-sec-timing">
            <h2 className="mm-section-title" id="mm-sec-timing">
              속도와 길이
            </h2>
            <TimingFields />
          </section>
          <LoopSection />
        </div>
      ) : null}
    </div>
  )
}

export default DocSettings
