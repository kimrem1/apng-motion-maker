/**
 * 재생 컨트롤.
 *
 * 아이콘은 인라인 SVG 다. 아이콘 라이브러리를 넣지 않는다(의존성 0 유지).
 * 현재 프레임 표시는 UI 스토어를 읽는다. 재생 중 이 값은 useRenderer 가
 * 100ms 마다 반영하므로, 이 컴포넌트가 rAF 마다 리렌더되지 않는다.
 */

import { useRef, useState, type ReactNode } from 'react'

import { FPS_CHOICES, FRAMES_MAX, type LoopMode } from '@/core/types.ts'
import { frameToSec, isGifExactFps } from '@/core/time.ts'
import { useDocumentStore } from '@/state/document.ts'
import { useUiStore } from '@/state/ui.ts'

/** GIF 로 정확히 표현되지 않는 fps 안내 문구. */
const GIF_INEXACT_HINT = '움직임이 아주 살짝 덜 부드러워집니다'

const LOOP_LABELS: Record<LoopMode, string> = {
  once: '한 번만',
  loop: '반복',
  pingPong: '왕복',
  loopWithHold: '반복 + 끝에서 멈춤',
}

const LOOP_ORDER: LoopMode[] = ['loop', 'pingPong', 'once', 'loopWithHold']

const TRANSPORT_CSS = `
.transport {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  padding: var(--sp-2) var(--sp-4);
  border-top: 1px solid var(--border);
  background: var(--surface);
}

.transport__play {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface-raised);
  color: var(--text);
  transition:
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}

.transport__play:hover {
  background: var(--surface-hover);
  border-color: var(--accent);
}

.transport__time {
  font-family: var(--font-mono);
  font-size: var(--fs-sm);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  white-space: nowrap;
}

.transport__time-total {
  color: var(--text-faint);
}

.transport__fields {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  margin-left: auto;
}

.transport__field {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}

.transport__field .mm-field-label {
  white-space: nowrap;
}

.transport__select {
  width: auto;
  min-width: 88px;
}

.transport__frames {
  width: 76px;
}

.transport__gifmark {
  color: var(--warn);
  font-size: var(--fs-xs);
  cursor: help;
}

.transport__pin {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface-raised);
  color: var(--text-faint);
}

.transport__pin:hover {
  border-color: var(--accent);
}

.transport__pin.is-on {
  color: var(--accent);
  border-color: var(--accent);
}
`

function PlayIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M5 3.2v9.6L12.6 8z" fill="currentColor" />
    </svg>
  )
}

function PauseIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <rect x="4" y="3" width="3" height="10" rx="1" fill="currentColor" />
      <rect x="9" y="3" width="3" height="10" rx="1" fill="currentColor" />
    </svg>
  )
}

/** 자물쇠. 열림/닫힘을 고리의 걸림으로 구분한다. */
function LockIcon({ locked }: { locked: boolean }): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">
      {locked ? (
        <path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      ) : (
        <path d="M5 7V5a3 3 0 0 1 6 0" fill="none" stroke="currentColor" strokeWidth="1.5" />
      )}
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="currentColor" />
    </svg>
  )
}

/**
 * 길이(프레임) 입력. GraphEditor 의 NumInput 과 같은 초안 패턴이다.
 *
 * 완전 제어 입력에 스토어 값을 바로 되꽂으면 clamp 와 싸운다. '15' 를 치려고
 * '1' 을 누르는 순간 스토어가 2 로 clamp 해 칸이 '2' 가 되고, 이어 '5' 를 치면
 * '25' 가 된다. 편집 중에는 초안을 보여 주고, 유효한 숫자만 위로 올리며,
 * 스토어 값 동기화는 비편집 상태에서만 한다. 재생 중 100ms 리렌더가 입력을
 * 되돌리는 문제도 같은 이유로 함께 사라진다.
 */
function DurationInput({
  value,
  onCommit,
  lockedReason,
}: {
  value: number
  onCommit(next: number): void
  /** 있으면 칸을 잠그고 이 말을 툴팁으로 보여 준다. */
  lockedReason?: string
}): ReactNode {
  const shown = String(value)
  const [draft, setDraft] = useState(shown)
  const [editing, setEditing] = useState(false)
  const lastRef = useRef(shown)
  if (!editing && lastRef.current !== shown) {
    lastRef.current = shown
    if (draft !== shown) setDraft(shown)
  }
  return (
    <input
      className="mm-input transport__frames"
      type="number"
      min={2}
      max={FRAMES_MAX}
      step={1}
      value={draft}
      disabled={lockedReason !== undefined}
      title={lockedReason}
      onFocus={() => setEditing(true)}
      onBlur={() => {
        setEditing(false)
        setDraft(shown)
        lastRef.current = shown
        /*
         * 확정은 칸을 떠날 때 한 번만 한다. 글자마다 올리면 "100" 을 치는 동안 길이가
         * 2 -> 10 -> 100 으로 지나가고, 그 사이에 재생 헤드가 앞으로 끌려오며
         * 미리보기가 깜빡인다.
         */
        if (draft.trim() === '') return
        const n = Number(draft)
        if (Number.isFinite(n) && Math.round(n) !== value) onCommit(n)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      onChange={(e) => setDraft(e.target.value)}
    />
  )
}

/** 00:01.20 형식. 1/100초 단위까지 보여준다(GIF 격자와 같은 단위다). */
function formatClock(sec: number): string {
  const centis = Math.max(0, Math.round(sec * 100))
  const m = Math.floor(centis / 6000)
  const s = Math.floor(centis / 100) % 60
  const c = centis % 100
  const pad = (n: number): string => n.toString().padStart(2, '0')
  return `${pad(m)}:${pad(s)}.${pad(c)}`
}

export function TransportBar(): ReactNode {
  const fps = useDocumentStore((s) => s.doc.timeline.fps)
  const durationFrames = useDocumentStore((s) => s.doc.timeline.durationFrames)
  const durationPinned = useDocumentStore((s) => s.doc.timeline.durationPinned === true)
  // 컷이 여러 개인 문서의 길이는 컷 길이의 합이다. 여기서 따로 바꾸면 컷과 어긋나고,
  // 다음에 컷을 만질 때 말없이 합계로 되돌아간다.
  const cutCount = useDocumentStore((s) => s.doc.cuts?.length ?? 0)
  const loopMode = useDocumentStore((s) => s.doc.timeline.loop.mode)
  const setFps = useDocumentStore((s) => s.setFps)
  const setDurationFrames = useDocumentStore((s) => s.setDurationFrames)
  const setDurationPinned = useDocumentStore((s) => s.setDurationPinned)
  const setLoopMode = useDocumentStore((s) => s.setLoopMode)

  const playing = useUiStore((s) => s.playing)
  const togglePlaying = useUiStore((s) => s.togglePlaying)
  const frame = useUiStore((s) => s.playheadFrame)

  const currentSec = frameToSec(frame, fps)
  const totalSec = frameToSec(durationFrames, fps)
  const gifExact = isGifExactFps(fps)

  return (
    <div className="transport">
      <style href="mm-transport-bar" precedence="default">
        {TRANSPORT_CSS}
      </style>

      <button
        type="button"
        className="transport__play"
        onClick={togglePlaying}
        aria-label={playing ? '정지' : '재생'}
        title={playing ? '정지 (Space)' : '재생 (Space)'}
      >
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>

      <span className="transport__time">
        {formatClock(currentSec)}
        <span className="transport__time-total"> / {formatClock(totalSec)}</span>
      </span>

      <div className="transport__fields">
        <label className="transport__field">
          <span className="mm-field-label">속도</span>
          <select
            className="mm-select transport__select"
            value={fps}
            onChange={(e) => setFps(Number(e.target.value))}
          >
            {FPS_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {choice} fps{isGifExactFps(choice) ? '' : ' *'}
              </option>
            ))}
          </select>
        </label>

        {/* GIF 는 1/100초 격자라 24 / 30 fps 는 정확히 표현되지 않는다. */}
        {!gifExact && (
          <span className="transport__gifmark" title={GIF_INEXACT_HINT} aria-hidden="true">
            *
          </span>
        )}
        {!gifExact && <span className="mm-visually-hidden">GIF: {GIF_INEXACT_HINT}</span>}

        <label className="transport__field">
          <span className="mm-field-label">길이</span>
          <DurationInput
            value={durationFrames}
            onCommit={setDurationFrames}
            lockedReason={
              cutCount > 1 ? '컷이 여러 개면 전체 길이는 컷 길이의 합입니다. 컷 패널에서 바꾸세요.' : undefined
            }
          />
          <span className="mm-field-label">프레임</span>
          {/*
            길이 고정. 길이를 직접 입력하면 자동으로 잠긴다. 잠긴 동안 모션/도형의
            속도 노브는 전체 길이 대신 그 안에서의 빠르기를 바꾼다. 상태가 보이지
            않으면 "속도를 올렸는데 길이가 그대로다" 가 고장으로 읽힌다.
          */}
          <button
            type="button"
            className={durationPinned ? 'transport__pin is-on' : 'transport__pin'}
            aria-pressed={durationPinned}
            aria-label={durationPinned ? '길이 고정 해제' : '길이 고정'}
            title={
              durationPinned
                ? '길이 고정 중. 모션 속도는 이 길이 안에서 빠르기만 바꿉니다. 누르면 풉니다.'
                : '길이 고정. 켜면 모션 속도가 전체 길이를 바꾸지 못합니다. 길이를 직접 입력해도 켜집니다.'
            }
            onClick={() => setDurationPinned(!durationPinned)}
          >
            <LockIcon locked={durationPinned} />
          </button>
        </label>

        <label className="transport__field">
          <span className="mm-field-label">반복</span>
          <select
            className="mm-select transport__select"
            value={loopMode}
            onChange={(e) => setLoopMode(e.target.value as LoopMode)}
          >
            {LOOP_ORDER.map((mode) => (
              <option key={mode} value={mode}>
                {LOOP_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  )
}
