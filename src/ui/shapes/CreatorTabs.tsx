/**
 * 만들기 도구 전환.
 *
 * 두 가지 모양으로 쓰인다.
 *   - 왼쪽 도크(LeftDock.tsx): 세로 레일. 도구를 고르면 그 옆에 갤러리 한 장이
 *     열리고, 지금 열린 도구를 한 번 더 누르면 접혀 미리보기가 넓어진다.
 *     접힘 상태는 도크가 들고 onOpenChange 로 받는다.
 *   - EASY 모드: 가로 탭 줄. onOpenChange 를 주지 않으면 이 모양이고 접히지 않는다.
 *
 * 고른 탭은 화면 상태에 남는다. EASY 와 PRO 를 오갈 때 탭이 되돌아가면 방금 쓰던
 * 도구를 매번 다시 찾아야 한다.
 */

import { useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'

import { PresetGallery } from '@/ui/presets/PresetGallery.tsx'
import { useShapeUiStore, type CreatorTab } from '@/state/shapeUi.ts'
import { CutPanel } from '@/ui/cuts/CutPanel.tsx'
import { TextGallery } from '@/ui/text/TextGallery.tsx'
import { ParticleGallery } from '@/ui/particles/ParticleGallery.tsx'
import { ShapeGallery } from './ShapeGallery.tsx'
import './shapes.css'

/** icon 은 24x24 격자의 선 그림 경로다. */
const TABS: readonly { id: CreatorTab; label: string; icon: string }[] = [
  { id: 'motion', label: '모션', icon: 'M3 16c2.5-8 5.5-8 8 0s5.5 0 8-8' },
  {
    id: 'shape',
    label: '도형',
    icon: 'M4 4h9v9H4zM20 15.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0z',
  },
  { id: 'text', label: '글자', icon: 'M5 7V4h14v3M12 4v16M9 20h6' },
  {
    id: 'particle',
    label: '파티클',
    icon: 'M11 3l1.9 5.1L18 10l-5.1 1.9L11 17l-1.9-5.1L4 10l5.1-1.9zM19 15v5M16.5 17.5h5',
  },
  { id: 'cut', label: '컷', icon: 'M4 5h16v14H4zM9 5v14M15 5v14' },
]

export interface CreatorTabsProps {
  /** 갤러리가 펼쳐져 있는가. 기본은 펼침. */
  open?: boolean
  /** 주면 세로 레일 모양이 되고, 열린 도구를 다시 눌러 접을 수 있다. */
  onOpenChange?(open: boolean): void
}

export function CreatorTabs({ open = true, onOpenChange }: CreatorTabsProps) {
  const rail = onOpenChange !== undefined
  const tab = useShapeUiStore((s) => s.tab)
  const setTab = useShapeUiStore((s) => s.setTab)
  const listRef = useRef<HTMLDivElement | null>(null)

  /**
   * 탭 줄의 키보드 이동.
   *
   * role="tab" 을 쓰면 화살표로 옮겨 다니는 것이 규약이다. 탭이 둘뿐이라도
   * 규약을 지켜야 낭독기가 "2개 중 1번째" 를 제대로 읽는다. 선택된 탭 하나만
   * Tab 순서에 남기고(로빙 tabindex), 나머지는 화살표로 간다.
   */
  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>): void {
    const index = TABS.findIndex((t) => t.id === tab)
    let next = index
    // 레일은 세로, 탭 줄은 가로다. 어느 쪽이든 네 방향을 같은 뜻으로 받는다.
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (index + 1) % TABS.length
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = TABS.length - 1
    else return

    e.preventDefault()
    const target = TABS[next]
    if (!target) return
    setTab(target.id)
    // 화살표로 고른 도구는 내용이 보여야 한다. 접혀 있었으면 연다.
    onOpenChange?.(true)
    // 상태가 반영된 뒤에 포커스를 옮긴다. 옮기지 않으면 화살표를 한 번 더 눌러도
    // 같은 버튼에 머문다.
    requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`#mm-tab-${target.id}`)?.focus()
    })
  }

  return (
    <div className={rail ? 'mm-dock-panels is-rail' : 'mm-dock-panels'}>
      <div
        ref={listRef}
        className="mm-dock-tabs"
        role="tablist"
        aria-label="만들기 도구"
        aria-orientation={rail ? 'vertical' : 'horizontal'}
        onKeyDown={onKeyDown}
      >
        {TABS.map((item) => {
          // 접힌 동안에는 어느 탭도 '선택됨' 이 아니다. 가리키는 패널이 화면에 없다.
          const shown = open && tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`mm-tab-${item.id}`}
              className="mm-dock-tab"
              aria-selected={shown}
              aria-controls={open ? 'mm-tabpanel-creator' : undefined}
              tabIndex={tab === item.id ? 0 : -1}
              title={rail ? (shown ? `${item.label} 패널 접기` : `${item.label} 패널 열기`) : undefined}
              onClick={() => {
                if (rail && shown) {
                  onOpenChange?.(false)
                  return
                }
                setTab(item.id)
                onOpenChange?.(true)
              }}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d={item.icon} />
              </svg>
              {item.label}
            </button>
          )
        })}
      </div>

      {open ? (
        <div
          id="mm-tabpanel-creator"
          role="tabpanel"
          className="mm-dock-panel-body"
          aria-labelledby={`mm-tab-${tab}`}
        >
          {tab === 'motion' ? (
            <PresetGallery />
          ) : tab === 'shape' ? (
            <ShapeGallery />
          ) : tab === 'text' ? (
            <TextGallery />
          ) : tab === 'particle' ? (
            <ParticleGallery />
          ) : (
            <CutPanel />
          )}
        </div>
      ) : null}
    </div>
  )
}

export default CreatorTabs
