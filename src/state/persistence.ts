/**
 * IndexedDB 자동저장과 이어 열기.
 *
 * 앱을 다시 열면 마지막으로 저장된 작업을 그대로 이어 연다. 새로고침이든 탭을 닫았다
 * 다시 연 것이든 브라우저가 죽은 것이든 가리지 않는다. 예전에는 비정상 종료 때만
 * 복구를 물었는데, 상태 표시줄은 "방금 저장" 이라고 해 놓고 새로고침 한 번에 작업이
 * 사라졌다.
 *
 * 문서는 800ms 디바운스로 저장한다. 에셋 픽셀은 문서가 바뀔 때마다가 아니라
 * assetRegistry 의 revision 이 바뀔 때만 저장한다. 그림 한 장이 수 MB 인데
 * 키프레임을 옮길 때마다 다시 쓰면 디스크와 배터리만 먹는다.
 *
 * 픽셀을 같이 저장해야 복구가 의미를 갖는다. 문서만 살아 돌아오면 레이어 이름만
 * 남고 화면은 비어 있다.
 *
 * 저장 실패는 조용히 넘어가지 않는다. 콜백으로 알리고 .mmproj 내려받기를 권한다.
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

import type { MotionProject } from '@/core/types.ts'
import { migrateProject } from '@/project/migrate.ts'
import { BundleSkipped, bitmapToPng, restoreBundle } from '@/project/io.ts'

import { assetRegistry } from './assets.ts'
import { mediaStore } from './mediaStore.ts'
import { isMediaAsset } from '@/core/media.ts'
import { useDocumentStore } from './document.ts'

const DB_NAME = 'motion-maker'
const DB_VERSION = 1

/** 스냅샷 롤링 개수. */
const SNAPSHOT_LIMIT = 10

const DEBOUNCE_MS = 800

interface SnapshotRecord {
  id?: number
  at: number
  layerCount: number
  /** JSON 문자열로 둔다. 구조를 그대로 넣으면 immer 가 얼린 객체를 복제하다 형태가 미묘하게 달라진다. */
  doc: string
}

interface AssetRecord {
  id: string
  /** 그림의 PNG 바이트. 영상 / 소리는 비어 있고 blob 에 원본이 있다 (옛 기록은 여기에 있다). */
  bytes: Uint8Array
  /**
   * 영상 / 소리의 원본 파일. 바이트 배열로 풀지 않고 파일 객체 그대로 넣는다.
   * 수백 MB 를 메모리에 올렸다 내리는 일을 브라우저에 맡긴다.
   */
  blob?: Blob
  at: number
}

const NO_BYTES = new Uint8Array(0)

/** 기록 하나를 그림 바이트와 미디어 원본 중 맞는 쪽에 담는다. */
function takeRecord(
  record: AssetRecord,
  assets: Map<string, Uint8Array>,
  media: Map<string, Blob>,
): void {
  if (record.blob) media.set(record.id, record.blob)
  else assets.set(record.id, record.bytes)
}

interface MetaRecord {
  clean: boolean
  at: number
}

interface AutosaveDB extends DBSchema {
  snapshots: { key: number; value: SnapshotRecord }
  assets: { key: string; value: AssetRecord }
  meta: { key: string; value: MetaRecord }
}

// ---------------------------------------------------------------------------
// DB 접근
// ---------------------------------------------------------------------------

let dbPromise: Promise<IDBPDatabase<AutosaveDB>> | null = null

function getDb(): Promise<IDBPDatabase<AutosaveDB>> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('이 브라우저에서는 자동저장을 쓸 수 없습니다.'))
  }
  if (!dbPromise) {
    dbPromise = openDB<AutosaveDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('snapshots')) {
          db.createObjectStore('snapshots', { keyPath: 'id', autoIncrement: true })
        }
        if (!db.objectStoreNames.contains('assets')) {
          db.createObjectStore('assets', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta')
        }
      },
      blocked() {
        // 다른 탭이 옛 버전을 붙잡고 있다. 여기서 막히면 저장이 통째로 멈춘다.
        report('다른 탭이 열려 있어 자동저장을 시작하지 못했습니다.', null)
      },
    }).catch((err) => {
      // 실패한 Promise 를 캐시에 남기면 이후 호출이 전부 같은 오류를 재사용한다.
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

// ---------------------------------------------------------------------------
// 상태 알림
// ---------------------------------------------------------------------------

export type AutosaveState = 'idle' | 'saving' | 'saved' | 'error'

export interface AutosaveStatus {
  state: AutosaveState
  /** 마지막으로 성공한 저장 시각 (epoch ms). 없으면 0. */
  at: number
  /** state 가 'error' 일 때만 채워진다. */
  message: string | null
}

let status: AutosaveStatus = { state: 'idle', at: 0, message: null }
const listeners = new Set<(s: AutosaveStatus) => void>()
let onErrorCallback: ((message: string, error: unknown) => void) | null = null

function setStatus(next: AutosaveStatus): void {
  // 매번 새 객체를 만든다. useSyncExternalStore 가 참조로 변화를 판정한다.
  status = next
  for (const l of listeners) l(status)
}

function report(message: string, error: unknown): void {
  setStatus({ state: 'error', at: status.at, message })
  if (onErrorCallback) onErrorCallback(message, error)
}

/** useSyncExternalStore 용. */
export function subscribeAutosave(listener: (s: AutosaveStatus) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getAutosaveStatus(): AutosaveStatus {
  return status
}

// ---------------------------------------------------------------------------
// 쓰기
// ---------------------------------------------------------------------------

/** 마지막으로 저장한 비트맵. 같은 객체면 다시 인코딩하지 않는다. */
const encodedBitmaps = new Map<string, ImageBitmap>()

function describeError(err: unknown): string {
  if (err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22)) {
    return '저장 공간이 부족해 자동저장에 실패했습니다. 프로젝트 파일로 내려받아 두세요.'
  }
  if (err instanceof Error && err.message.length > 0) return `자동저장에 실패했습니다. ${err.message}`
  return '자동저장에 실패했습니다. 프로젝트 파일로 내려받아 두세요.'
}

/** assets 스토어에 원본을 이미 적어 둔 영상 / 소리. id -> 그때의 파일 객체. */
const storedMedia = new Map<string, Blob>()
/** 적으려다 실패한 영상 / 소리. 같은 파일은 다시 시도하지 않는다. */
const refusedMedia = new Map<string, Blob>()
/** writeAssets 가 돈 횟수. 복구가 붙잡아 둔 원본이 DB 와 아직 같은지 가리는 데 쓴다. */
let assetWriteRuns = 0

/**
 * @returns 영상 / 소리 원본을 적지 못했으면 그 오류. 그림과 정리는 끝까지 한다.
 */
async function writeAssets(db: IDBPDatabase<AutosaveDB>, doc: MotionProject): Promise<unknown> {
  const keep = new Set<string>()
  let failed: unknown
  assetWriteRuns += 1

  for (const ref of doc.assets) {
    keep.add(ref.id)
    /*
     * 영상과 소리는 원본 파일을 그대로 적는다. 같은 id 의 바이트는 바뀌지 않으므로
     * 한 번만 쓴다. 저장할 때마다 수백 MB 를 다시 쓰면 자동저장이 편집을 막는다.
     */
    if (isMediaAsset(ref)) {
      const blob = mediaStore.get(ref.id)
      if (!blob) continue
      // id 가 아니라 파일 객체로 견준다. 다른 프로젝트를 열면 같은 id 에 다른 영상이 온다.
      if (storedMedia.get(ref.id) === blob) continue
      // 한 번 못 적은 파일은 다시 시도하지 않는다. 편집할 때마다 같은 경고가 뜨면 안 된다.
      if (refusedMedia.get(ref.id) === blob) continue
      try {
        await db.put('assets', { id: ref.id, bytes: NO_BYTES, blob, at: Date.now() })
        storedMedia.set(ref.id, blob)
      } catch (err) {
        // 영상 하나가 저장 공간을 넘어도 나머지와 문서는 적는다. 끝에서 한 번 알린다.
        refusedMedia.set(ref.id, blob)
        failed ??= err
        /*
         * 같은 id 로 남아 있던 옛 파일은 지운다. 다른 프로젝트의 영상이 그 자리에
         * 있으면 다음에 이어 열 때 이 문서에 남의 영상이 붙는다.
         */
        storedMedia.delete(ref.id)
        try {
          await db.delete('assets', ref.id)
        } catch {
          // 지우지 못해도 저장 자체는 계속한다.
        }
      }
      continue
    }
    const bitmap = assetRegistry.get(ref.id)
    if (!bitmap) continue
    if (encodedBitmaps.get(ref.id) === bitmap) continue
    const bytes = await bitmapToPng(bitmap)
    await db.put('assets', { id: ref.id, bytes, at: Date.now() })
    encodedBitmaps.set(ref.id, bitmap)
  }

  // 문서에서 사라진 이미지는 지운다. 안 지우면 DB 가 세션마다 커진다.
  for (const key of await db.getAllKeys('assets')) {
    if (keep.has(key)) continue
    await db.delete('assets', key)
    encodedBitmaps.delete(key)
    storedMedia.delete(key)
  }
  return failed
}

async function trimSnapshots(db: IDBPDatabase<AutosaveDB>): Promise<void> {
  const keys = await db.getAllKeys('snapshots')
  if (keys.length <= SNAPSHOT_LIMIT) return
  // autoIncrement 키는 단조 증가라 앞쪽이 오래된 것이다.
  for (const key of keys.slice(0, keys.length - SNAPSHOT_LIMIT)) {
    await db.delete('snapshots', key)
  }
}

let docDirty = false
let assetsDirty = false

// ---------------------------------------------------------------------------
// 꼬리 저장
// ---------------------------------------------------------------------------

/**
 * 닫히는 순간의 문서를 적어 두는 자리.
 *
 * 자동저장은 800ms 를 기다렸다 쓰고, IndexedDB 쓰기는 비동기다. 페이지가 닫히는 도중에
 * 시작한 쓰기는 끝까지 간다는 보장이 없어서 (실제로 버려진다), 마지막으로 손댄 직후에
 * 새로고침하면 그 변경이 빠진 채로 이어 열렸다. localStorage 는 동기라 닫히는 순간에도
 * 확실히 남는다. 문서 JSON 만 적는다. 픽셀은 IndexedDB 에 이미 있는 것을 쓴다.
 */
const TAIL_KEY = 'mm.autosave.tail'
/** 꼬리로 이어 열 때의 스냅샷 키. autoIncrement 키는 1 부터라 겹치지 않는다. */
const TAIL_ID = -1

/**
 * 마지막으로 IndexedDB 에 다 쓴 문서. 지금 문서와 같으면 꼬리가 필요 없다.
 *
 * 시작할 때의 빈 문서도 "쓴 것" 으로 친다 (startAutosave). 안 그러면 이어 열기가 끝나기
 * 전에 새로고침했을 때 빈 문서가 꼬리로 남아, 다음에 열면 예전 작업 대신 빈 화면이 뜬다.
 */
let lastSavedDoc: MotionProject | null = null

function writeTail(): void {
  const doc = useDocumentStore.getState().doc
  if (doc === lastSavedDoc) return
  try {
    const record: SnapshotRecord = {
      at: Date.now(),
      layerCount: doc.layers.length,
      doc: JSON.stringify(doc),
    }
    window.localStorage.setItem(TAIL_KEY, JSON.stringify(record))
  } catch {
    // 용량 초과나 프라이빗 모드다. 마지막 0.8초를 잃을 뿐 나머지는 IndexedDB 에 있다.
  }
}

function readTail(): SnapshotRecord | null {
  try {
    const raw = window.localStorage.getItem(TAIL_KEY)
    if (raw === null) return null
    const parsed = JSON.parse(raw) as Partial<SnapshotRecord>
    if (
      typeof parsed.at !== 'number' ||
      typeof parsed.layerCount !== 'number' ||
      typeof parsed.doc !== 'string'
    ) {
      return null
    }
    return { at: parsed.at, layerCount: parsed.layerCount, doc: parsed.doc }
  } catch {
    return null
  }
}

function clearTail(): void {
  try {
    window.localStorage.removeItem(TAIL_KEY)
  } catch {
    // 지우지 못해도 다음 스냅샷이 더 새것이라 꼬리는 무시된다 (hasRecovery).
  }
}
/**
 * 마지막으로 assets 스토어에 반영한 문서의 에셋 id 집합.
 *
 * assetsDirty 는 assetRegistry 리비전(=픽셀 교체)으로만 켜진다. 레이어 삭제와
 * 실행취소는 리비전을 올리지 않으므로, 그것만 보면 "스냅샷이 참조하는 id" 와
 * "IDB assets 의 키" 가 갈린 채로 굳는다. 삭제 -> 다른 이미지 편집(정리 루프가 바이트를
 * 지움) -> 실행취소 순서면 화면에는 멀쩡한 이미지가 복구 시 사라진다.
 */
let savedAssetIds = new Set<string>()

/**
 * 저장은 직렬화한다.
 * 겹쳐 돌면 스냅샷 순서가 뒤집히고 같은 에셋을 두 번 인코딩한다.
 * 앞의 저장이 끝난 뒤 실행되며, 그 사이 변경이 없으면 곧바로 빠져나간다.
 */
let queue: Promise<boolean> = Promise.resolve(true)

function flush(): Promise<boolean> {
  const next = queue.then(runSave, runSave)
  queue = next.catch(() => false)
  return next
}

async function runSave(): Promise<boolean> {
  if (!docDirty && !assetsDirty) return true

  const wantAssets = assetsDirty
  docDirty = false
  assetsDirty = false
  setStatus({ state: 'saving', at: status.at, message: null })

  try {
    const db = await getDb()
    const doc = useDocumentStore.getState().doc
    // 픽셀이 바뀌었거나(리비전), 문서가 참조하는 에셋 집합이 바뀌었으면 다시 쓴다.
    const docAssetIds = doc.assets.map((a) => a.id)
    const membershipChanged =
      docAssetIds.length !== savedAssetIds.size || docAssetIds.some((id) => !savedAssetIds.has(id))
    let mediaError: unknown
    if (wantAssets || membershipChanged) {
      mediaError = await writeAssets(db, doc)
      // 던지면 갱신되지 않는다. catch 가 docDirty 를 되돌려 다음 flush 에서 재시도된다.
      // 영상 원본만 못 적은 경우에는 갱신한다. 편집할 때마다 같은 실패를 되풀이하지 않는다.
      savedAssetIds = new Set(docAssetIds)
    }

    const at = Date.now()
    await db.add('snapshots', { at, layerCount: doc.layers.length, doc: JSON.stringify(doc) })
    await trimSnapshots(db)

    // 이 문서까지는 IndexedDB 에 있다. 앞 세션이 남긴 꼬리는 이제 낡은 것이다.
    lastSavedDoc = doc
    clearTail()
    if (mediaError !== undefined) {
      // 문서는 적었다. 영상 원본이 빠졌다는 것만 알린다.
      report(
        '영상이나 소리 파일이 커서 자동저장에 담지 못했습니다. 편집 내용은 저장됐지만, 이어 열 때 그 파일은 다시 넣어야 합니다. 프로젝트 파일로 저장해 두세요.',
        mediaError,
      )
      return false
    }
    setStatus({ state: 'saved', at, message: null })
    return true
  } catch (err) {
    // 실패한 변경을 다시 시도할 수 있도록 표시를 되돌린다.
    docDirty = true
    if (wantAssets) assetsDirty = true
    report(describeError(err), err)
    return false
  }
}

// ---------------------------------------------------------------------------
// 자동저장 시작 / 정지
// ---------------------------------------------------------------------------

export interface AutosaveOptions {
  /** 저장 실패를 사용자에게 알린다. 조용히 실패하지 않기 위한 통로다. */
  onError?(message: string, error: unknown): void
  debounceMs?: number
}

let running = false

/** 자동저장을 켠다. 반환값을 호출하면 멈춘다. 두 번 켜지지 않는다. */
export function startAutosave(options: AutosaveOptions = {}): () => void {
  if (running) return () => {}
  running = true
  onErrorCallback = options.onError ?? null
  // 시작할 때의 문서는 쓸 것이 없는 문서다 (lastSavedDoc 주석).
  lastSavedDoc = useDocumentStore.getState().doc

  const delay = options.debounceMs ?? DEBOUNCE_MS
  let timer: number | null = null

  const schedule = (): void => {
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = null
      void flush()
    }, delay)
  }

  const unsubDoc = useDocumentStore.subscribe((state, prev) => {
    if (state.doc === prev.doc) return
    docDirty = true
    schedule()
  })

  let lastRevision = assetRegistry.getRevision()
  const unsubAssets = assetRegistry.subscribe(() => {
    const revision = assetRegistry.getRevision()
    if (revision === lastRevision) return
    lastRevision = revision
    assetsDirty = true
    schedule()
  })
  // 영상 / 소리 원본도 같은 신호다. 같은 id 에 다른 파일이 들어오면 다시 써야 한다.
  const unsubMedia = mediaStore.subscribe(() => {
    assetsDirty = true
    schedule()
  })

  /**
   * 탭이 가려지거나 닫히는 순간 대기 중인 저장을 바로 내보낸다.
   *
   * 디바운스가 800ms 라, 마지막으로 손댄 직후에 닫으면 그 변경이 저장되지 않은 채
   * 사라진다. 탭이 가려질 때(visibilitychange)는 페이지가 아직 살아 있어 쓰기가 끝까지
   * 가므로 그때 미리 내보낸다. 닫히는 순간(pagehide)의 비동기 쓰기는 버려지므로,
   * 그때는 문서를 꼬리로 따로 적는다 (writeTail).
   */
  const flushPending = (): void => {
    if (timer === null) return
    window.clearTimeout(timer)
    timer = null
    void flush()
  }
  const onHidden = (): void => {
    if (document.visibilityState === 'hidden') flushPending()
  }
  const onPageHide = (): void => {
    writeTail()
    flushPending()
  }
  document.addEventListener('visibilitychange', onHidden)
  window.addEventListener('pagehide', onPageHide)

  return () => {
    running = false
    onErrorCallback = null
    if (timer !== null) window.clearTimeout(timer)
    unsubDoc()
    unsubAssets()
    unsubMedia()
    document.removeEventListener('visibilitychange', onHidden)
    window.removeEventListener('pagehide', onPageHide)
  }
}

/** 디바운스를 기다리지 않고 즉시 저장한다. 내보내기 직전 같은 순간에 쓴다. */
export async function saveNow(): Promise<boolean> {
  docDirty = true
  return await flush()
}

// ---------------------------------------------------------------------------
// 복구
// ---------------------------------------------------------------------------

async function latestSnapshot(db: IDBPDatabase<AutosaveDB>): Promise<SnapshotRecord | null> {
  const keys = await db.getAllKeys('snapshots')
  const last = keys[keys.length - 1]
  if (last === undefined) return null
  return (await db.get('snapshots', last)) ?? null
}

export interface RecoveryInfo {
  /**
   * 배너가 안내한 바로 그 스냅샷의 키. 복구는 이 키로만 한다.
   *
   * 배너는 비모달이라 사용자가 [복구] 를 누르기 전에 캔버스나 반복을 건드릴 수 있고,
   * 그러면 800ms 뒤 자동저장이 **빈 문서 스냅샷**을 새로 쌓는다. 그때 "마지막 스냅샷"
   * 으로 복구하면 배너가 알려 준 5장짜리 작업 대신 빈 문서가 열리고 undo 스택까지 비워진다.
   */
  id: number
  /** 스냅샷 시각 (epoch ms) */
  at: number
  layerCount: number
}

/**
 * 배너가 떠 있는 동안 붙잡아 두는 복구 대상.
 *
 * 배너를 띄워 놓고 새 그림을 넣으면 자동저장이 돌기 시작한다. 에셋 id 는 세션마다
 * a1 부터 다시 세므로 새 그림이 복구 대상의 a1 을 덮어쓰고, 문서에 없는 에셋 정리가
 * 나머지를 지운다. 스냅샷도 상한을 넘으면 밀려난다. 그 뒤에 [복구] 를 누르면 그림이
 * 바뀌어 있거나 비어 있다. 그래서 찾은 순간의 문서와 픽셀을 메모리에 들고 있는다.
 */
let pendingRecovery: {
  id: number
  doc: string
  assets: Map<string, Uint8Array>
  media: Map<string, Blob>
  /** 붙잡은 순간의 assetWriteRuns. 그 뒤로 assets 스토어에 쓴 적이 있는지 가린다. */
  writes: number
} | null = null

/**
 * 이어 열 작업이 있으면 알려 준다. 없으면 null.
 *
 * 마지막 스냅샷에 레이어가 있으면 그것이 이어 열 작업이다. 어떻게 닫혔는지는 묻지 않는다.
 * 레이어를 전부 지우고 닫았다면 마지막 스냅샷이 비어 있으므로 빈 화면으로 시작한다.
 */
export async function hasRecovery(): Promise<RecoveryInfo | null> {
  try {
    const db = await getDb()
    const snapshot = await latestSnapshot(db)

    /** 이 문서가 쓰는 그림을 DB 에서 모은다. complete 는 하나도 빠지지 않았는가다. */
    const collect = async (
      docJson: string,
    ): Promise<{ assets: Map<string, Uint8Array>; media: Map<string, Blob>; complete: boolean }> => {
      const assets = new Map<string, Uint8Array>()
      const media = new Map<string, Blob>()
      let complete = true
      for (const ref of migrateProject(docJson).doc.assets) {
        const record = await db.get('assets', ref.id)
        if (record) takeRecord(record, assets, media)
        else complete = false
      }
      return { assets, media, complete }
    }

    /*
     * 닫히는 순간에 적어 둔 꼬리가 마지막 스냅샷보다 새것이면 그쪽이 진짜 마지막이다.
     * 레이어를 다 지우고 닫았으면 꼬리가 비어 있고, 그때는 이어 열 것이 없다. 옛 스냅샷을
     * 꺼내 오면 지운 것이 되살아난다.
     */
    const tail = readTail()
    if (tail && (!snapshot || tail.at >= snapshot.at)) {
      if (tail.layerCount === 0) return null
      try {
        const { assets, media, complete } = await collect(tail.doc)
        // 그림을 넣자마자 닫았으면 픽셀이 아직 DB 에 없다. 그림 없는 레이어를 여느니
        // 한 걸음 앞의 스냅샷을 연다.
        if (complete) {
          pendingRecovery = { id: TAIL_ID, doc: tail.doc, assets, media, writes: assetWriteRuns }
          return { id: TAIL_ID, at: tail.at, layerCount: tail.layerCount }
        }
      } catch {
        // 꼬리를 읽지 못했다. 스냅샷으로 넘어간다.
      }
    }

    if (!snapshot) return null
    // 빈 문서는 이어 열 것이 없다.
    if (snapshot.layerCount === 0) return null
    // autoIncrement 라 읽어온 레코드에는 항상 키가 있다.
    if (snapshot.id === undefined) return null

    // 붙잡아 두기에 실패해도 이어 열기는 한다. 그때는 예전처럼 DB 에서 읽는다.
    try {
      const { assets, media } = await collect(snapshot.doc)
      pendingRecovery = { id: snapshot.id, doc: snapshot.doc, assets, media, writes: assetWriteRuns }
    } catch {
      pendingRecovery = null
    }
    return { id: snapshot.id, at: snapshot.at, layerCount: snapshot.layerCount }
  } catch {
    return null
  }
}

/**
 * 지정한 스냅샷으로 되돌린다. 키를 주지 않으면 마지막 스냅샷이다. 현재 문서는 교체된다.
 *
 * 배너가 안내한 키를 그대로 받아야 한다. 배너를 띄운 뒤 자동저장이 빈 스냅샷을
 * 몇 개 쌓아도 복구 대상이 흔들리지 않는다.
 */
export async function restoreRecovery(
  id?: number,
  /** 문서를 갈아 끼우기 직전에 묻는다. false 면 열지 않고 'skipped' 를 돌려준다. */
  proceed?: () => boolean,
): Promise<boolean | 'skipped'> {
  try {
    const held = pendingRecovery && (id === undefined || pendingRecovery.id === id) ? pendingRecovery : null
    let doc: MotionProject
    let assets: Map<string, Uint8Array>
    let media = new Map<string, Blob>()
    if (held) {
      // 배너를 띄울 때 붙잡아 둔 것을 쓴다. DB 의 것은 그 사이 덮였을 수 있다.
      doc = migrateProject(held.doc).doc
      assets = held.assets
      media = held.media
    } else {
      const db = await getDb()
      const snapshot =
        id !== undefined ? ((await db.get('snapshots', id)) ?? null) : await latestSnapshot(db)
      if (!snapshot) return false
      // hasRecovery 의 가드와 짝이다. 빈 스냅샷으로 작업을 덮지 않는다.
      if (snapshot.layerCount === 0) return false

      doc = migrateProject(snapshot.doc).doc
      assets = new Map<string, Uint8Array>()
      for (const ref of doc.assets) {
        const record = await db.get('assets', ref.id)
        if (record) takeRecord(record, assets, media)
      }
    }
    await restoreBundle({ doc, assets, media }, proceed)
    // 다 열린 뒤에 놓는다. 여는 도중 실패하면 [다시 시도] 가 같은 것을 다시 집어야 한다.
    // 꼬리로 이어 여는 경우(TAIL_ID)는 DB 에 같은 키의 스냅샷이 없어 이것이 유일한 출처다.
    pendingRecovery = null

    encodedBitmaps.clear()
    storedMedia.clear()
    if (held) {
      // 붙잡아 둔 것으로 복구했다. DB 의 같은 id 는 그 사이 다른 그림으로 덮였을 수
      // 있으므로 전부 다시 쓴다.
      assetsDirty = true
      docDirty = true
      /*
       * 영상과 소리 원본은 예외다. 붙잡은 뒤로 assets 스토어에 쓴 적이 없으면 DB 의
       * 것이 방금 읽은 그 파일이다. 다시 쓰면 새로고침할 때마다 수백 MB 를 통째로
       * 적고, 그동안 용량이 두 배로 필요해 멀쩡한 작업에 저장 실패 경고가 뜬다.
       */
      if (held.writes === assetWriteRuns) {
        for (const [assetId, blob] of held.media) {
          if (mediaStore.get(assetId) === blob) storedMedia.set(assetId, blob)
        }
      }
    } else {
      // 복구한 비트맵은 방금 DB 에서 온 것이다. 다시 인코딩할 필요가 없다.
      for (const ref of doc.assets) {
        if (isMediaAsset(ref)) {
          const blob = mediaStore.get(ref.id)
          if (blob) storedMedia.set(ref.id, blob)
          continue
        }
        const bitmap = assetRegistry.get(ref.id)
        if (bitmap) encodedBitmaps.set(ref.id, bitmap)
      }
    }

    return true
  } catch (err) {
    if (err instanceof BundleSkipped) {
      // 여는 사이 사용자가 새 작업을 시작했다. 덮지 않고 물러난다.
      pendingRecovery = null
      return 'skipped'
    }
    report('작업을 복구하지 못했습니다.', err)
    return false
  }
}

/** 이어 열지 않기로 했다. 붙잡아 둔 문서와 픽셀을 놓는다. 스냅샷은 지우지 않는다. */
export function dismissRecovery(): void {
  pendingRecovery = null
}

/** 자동저장 데이터를 통째로 지운다. '새 프로젝트' 같은 동작에서 쓴다. */
export async function clearAutosave(): Promise<void> {
  try {
    const db = await getDb()
    await db.clear('snapshots')
    await db.clear('assets')
    encodedBitmaps.clear()
    storedMedia.clear()
    // 이게 없으면 스토어를 비운 뒤에도 멤버십이 같다고 판정해 픽셀이 다시 안 써진다.
    savedAssetIds.clear()
    clearTail()
  } catch {
    // 지우기 실패는 사용자가 할 수 있는 일이 없다. 알리지 않는다.
  }
}
