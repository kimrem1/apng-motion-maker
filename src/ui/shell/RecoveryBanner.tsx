/**
 * 이어 열기 배너.
 *
 * 앱을 열면 마지막으로 저장된 작업을 묻지 않고 이어 연다 (state/persistence.ts).
 * 이 배너는 그 사실을 알리고, 원치 않을 때 빠져나갈 길을 준다. 말없이 이어 열면
 * "왜 예전 것이 떠 있지" 가 되고, 새로 시작할 방법이 눈에 안 보인다.
 *
 * 모달이 아니다. 앱을 막아서는 안 된다. 가만히 두면 잠시 뒤 스스로 내려간다.
 *
 * 스타일은 app.css 의 .mm-banner 를 그대로 쓴다. 이 배너에만 필요한 버튼 묶음만
 * 인라인으로 둔다.
 */

import { useEffect, useState } from 'react'

import { useDocumentStore } from '@/state/document.ts'
import { useLayerUiStore } from '@/state/layerUi.ts'
import { dismissRecovery, hasRecovery, restoreRecovery, type RecoveryInfo } from '@/state/persistence.ts'

/** 이어 열었다는 안내가 떠 있는 시간. 읽고 버튼을 누르기에 넉넉한 길이다. */
const NOTICE_MS = 10000

function relativeTime(at: number): string {
  const diff = Math.max(0, Date.now() - at)
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return '방금 전'
  if (minutes < 60) return `${minutes}분 전`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}시간 전`
  return `${Math.floor(hours / 24)}일 전`
}

type Phase =
  | { kind: 'none' }
  | { kind: 'restored'; info: RecoveryInfo }
  | { kind: 'failed'; info: RecoveryInfo }

export function RecoveryBanner() {
  const [phase, setPhase] = useState<Phase>({ kind: 'none' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void (async () => {
      const found = await hasRecovery()
      if (!alive || !found) return
      /*
       * 찾는 사이에 벌써 그림을 넣었으면 덮지 않는다. 이어 열기는 문서를 통째로
       * 갈아 끼우므로 방금 넣은 것이 사라진다. 드문 경우라 묻지 않고 물러난다.
       */
      if (useDocumentStore.getState().doc.layers.length > 0) {
        dismissRecovery()
        return
      }
      // 찾아 둔 바로 그 스냅샷으로 연다. "마지막 스냅샷" 으로 열면 그 사이 쌓인
      // 빈 스냅샷을 집을 수 있다.
      // 디코딩이 끝나기 직전에 한 번 더 본다. 그림이 많으면 여는 데 몇 초가 걸리고,
      // 그 사이 넣은 것을 말없이 덮으면 실행취소로도 돌아오지 않는다.
      const ok = await restoreRecovery(
        found.id,
        () => useDocumentStore.getState().doc.layers.length === 0,
      )
      if (ok === 'skipped') return
      if (alive) setPhase({ kind: ok ? 'restored' : 'failed', info: found })
    })()
    return () => {
      alive = false
    }
  }, [])

  // 안내는 잠시 뒤 스스로 내려간다. 실패 안내는 사용자가 닫을 때까지 둔다.
  useEffect(() => {
    if (phase.kind !== 'restored') return
    const timer = window.setTimeout(() => setPhase({ kind: 'none' }), NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [phase.kind])

  if (phase.kind === 'none') return null
  const info = phase.info
  const close = (): void => setPhase({ kind: 'none' })

  const onRetry = (): void => {
    setBusy(true)
    void restoreRecovery(info.id).then((ok) => {
      setBusy(false)
      setPhase({ kind: ok ? 'restored' : 'failed', info })
    })
  }

  /** 이어 열기를 그만둔다. 다시 시도하려고 붙잡아 둔 문서와 픽셀을 놓는다. */
  const onGiveUp = (): void => {
    dismissRecovery()
    close()
  }

  /**
   * 레이어를 모두 지운다. 문서를 새것으로 갈아 끼우지 않는 이유는 실행취소다.
   * 잘못 눌렀을 때 Ctrl+Z 한 번으로 돌아올 수 있어야 한다.
   */
  const onStartFresh = (): void => {
    useDocumentStore.getState().startFresh()
    useLayerUiStore.getState().setSelectedLayerIds([])
    close()
  }

  if (phase.kind === 'failed') {
    return (
      <div className="mm-banner is-error" role="alert">
        <span className="mm-banner-text">
          이전 작업을 이어 열지 못했습니다. 저장된 데이터가 손상된 것 같습니다.
        </span>
        <span style={{ display: 'flex', gap: 'var(--sp-2, 8px)', flexShrink: 0 }}>
          <button type="button" className="mm-btn mm-btn-primary" onClick={onRetry} disabled={busy}>
            {busy ? '여는 중' : '다시 시도'}
          </button>
          <button type="button" className="mm-btn" onClick={onGiveUp} disabled={busy}>
            닫기
          </button>
        </span>
      </div>
    )
  }

  return (
    <div className="mm-banner" role="status">
      <span className="mm-banner-text">
        {`이전 작업을 이어 열었습니다 (레이어 ${info.layerCount}장, ${relativeTime(info.at)} 저장).`}
      </span>
      <span style={{ display: 'flex', gap: 'var(--sp-2, 8px)', flexShrink: 0 }}>
        <button
          type="button"
          className="mm-btn"
          title="레이어를 모두 지웁니다. Ctrl+Z 로 되돌릴 수 있습니다."
          onClick={onStartFresh}
        >
          비우고 새로 시작
        </button>
        <button type="button" className="mm-btn" onClick={close}>
          닫기
        </button>
      </span>
    </div>
  )
}

export default RecoveryBanner
