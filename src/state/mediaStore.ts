/**
 * 영상 / 소리 에셋의 원본 파일 보관소.
 *
 * 그림(assetRegistry)과 나란한 자리다. 문서에는 id 와 길이 같은 정보만 있고
 * 파일 바이트는 여기 있다. 문서에 넣으면 실행취소 스택이 영상 크기만큼 불어난다.
 *
 * 원본을 그대로 든다. 다시 인코딩하지 않으므로 가져오기가 즉시 끝나고 화질이
 * 깎이지 않는다. 저장 파일(.mmproj)과 자동저장에도 이 바이트가 그대로 들어간다.
 */

class MediaStore {
  private readonly blobs = new Map<string, Blob>()
  private readonly urls = new Map<string, string>()
  private readonly listeners = new Set<() => void>()
  private revision = 0

  set(id: string, blob: Blob): void {
    this.revoke(id)
    this.blobs.set(id, blob)
    this.bump()
  }

  get(id: string): Blob | undefined {
    return this.blobs.get(id)
  }

  has(id: string): boolean {
    return this.blobs.has(id)
  }

  /** 미디어 요소에 넣을 주소. 처음 물을 때 만들고 지울 때 함께 거둔다. */
  url(id: string): string | undefined {
    const cached = this.urls.get(id)
    if (cached) return cached
    const blob = this.blobs.get(id)
    if (!blob) return undefined
    const url = URL.createObjectURL(blob)
    this.urls.set(id, url)
    return url
  }

  delete(id: string): void {
    if (!this.blobs.has(id)) return
    this.revoke(id)
    this.blobs.delete(id)
    this.bump()
  }

  ids(): string[] {
    return [...this.blobs.keys()]
  }

  /** useSyncExternalStore 용 */
  getRevision = (): number => this.revision

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private revoke(id: string): void {
    const url = this.urls.get(id)
    if (!url) return
    URL.revokeObjectURL(url)
    this.urls.delete(id)
  }

  private bump(): void {
    this.revision += 1
    for (const l of this.listeners) l()
  }
}

export const mediaStore = new MediaStore()
