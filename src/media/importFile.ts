/**
 * 파일 하나를 문서에 넣는 한 가지 길.
 *
 * 그림, 영상, 소리, 움직이는 GIF 가 전부 여기를 지난다. 버튼으로 고르든, 끌어다
 * 놓든, 붙여넣든 같은 함수다. 예전에는 버튼과 끌어다 놓기가 각자 그림을 풀고
 * 스토어에 넣는 코드를 갖고 있었다. 길이 둘이면 한쪽만 고쳐지는 날이 온다.
 */

import { importImageFile, isSupportedImageFile } from '@/imageprep/index.ts'
import { useDocumentStore } from '@/state/document.ts'

import { importMediaFile, mediaFileKind } from './importMedia.ts'

export interface ImportOutcome {
  layerId: string
  /** 넣기는 했지만 알려 둘 것. 예: 아주 큰 그림. */
  warning?: string
}

/** 이 파일을 넣을 수 있는가. 끌어다 놓은 묶음에서 쓸 파일만 추릴 때 쓴다. */
export function isImportableFile(file: File): boolean {
  return mediaFileKind(file) !== null || isSupportedImageFile(file)
}

/** 파일 선택 창의 accept 값. */
export const IMPORT_ACCEPT = 'image/*,video/*,audio/*,.mkv,.mov,.m4a,.flac'

/**
 * 파일을 풀어 레이어로 넣는다. 넣을 수 없으면 이유를 담아 던진다.
 *
 * @param atFrame 영상 / 소리를 놓을 프레임. 그림에는 쓰이지 않는다.
 */
export async function importFileToDocument(file: File, atFrame?: number): Promise<ImportOutcome> {
  const store = useDocumentStore.getState()

  if (mediaFileKind(file) !== null) {
    const media = await importMediaFile(file)
    // null 은 한 장짜리 GIF 다. 아래 그림 경로로 내려간다.
    if (media) {
      const { warning, ...input } = media
      const { layerId } = store.addMedia({ ...input, ...(atFrame !== undefined ? { atFrame } : {}) })
      return warning ? { layerId, warning } : { layerId }
    }
  }

  if (!isSupportedImageFile(file)) throw new Error('지원하지 않는 형식입니다.')
  const imported = await importImageFile(file)
  const { layerId } = store.addImage({
    name: imported.name,
    bitmap: imported.bitmap,
    hasAlpha: imported.hasAlpha,
  })
  return imported.warning ? { layerId, warning: imported.warning } : { layerId }
}
