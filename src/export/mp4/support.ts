/**
 * 이 브라우저에서 MP4 를 만들 수 있는가.
 *
 * 인코더 본체(exportMp4.ts)와 떼어 둔다. 내보내기 창은 열릴 때마다 이것만 묻고,
 * 본체는 실제로 MP4 를 고른 뒤에야 불러온다.
 */
export function isMp4Supported(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined'
}
