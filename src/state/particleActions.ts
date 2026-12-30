/**
 * 파티클 갤러리가 문서를 바꾸는 통로. shapeActions.ts 와 같은 역할이다.
 * 세부 조정은 인스펙터의 파티클 섹션이 setParticleSpec 으로 직접 한다.
 */

import { CFG, defaultParticleSpec } from '@/particles/config.ts'
import {
  PARTICLE_SETS,
  particleSetLayerName,
  particleSetSpec,
} from '@/particles/sets.ts'
import type { EffectKey } from '@/particles/types.ts'
import { useDocumentStore } from './document.ts'
import { useLayerUiStore } from './layerUi.ts'

/** 이 효과의 기본값으로 파티클 레이어 한 장을 넣고 선택한다. */
export function addParticleLayer(effect: EffectKey): string | null {
  const store = useDocumentStore.getState()
  const { layerId } = store.addParticle({
    name: CFG[effect].name,
    spec: defaultParticleSpec(effect),
  })
  if (layerId) useLayerUiStore.getState().setSelectedLayerIds([layerId], layerId)
  return layerId || null
}

/**
 * 연출 묶음을 넣는다. 파티클 여러 겹이 폴더 하나에 담겨 들어가고 실행취소 한 번에 사라진다.
 * 폴더를 선택해 둔다. 묶음 전체를 한꺼번에 옮기거나 지우기 쉽다.
 */
export function addParticleSet(setId: string): string[] {
  const set = PARTICLE_SETS.find((s) => s.id === setId)
  if (!set) return []
  const { layerIds } = useDocumentStore.getState().addParticleSet({
    label: `${set.name} 넣기`,
    folderName: set.name,
    layers: set.layers.map((layer, i) => ({
      name: particleSetLayerName(layer),
      spec: particleSetSpec(layer, i),
    })),
  })
  const folderId = layerIds[0]
  if (folderId) useLayerUiStore.getState().setSelectedLayerIds([folderId], folderId)
  return layerIds
}
