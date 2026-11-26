import { deriveTextClusters, hasEditorText, visibleText } from '@lumina/scene-core';
import type { SavedTextCluster, SceneIR, TextNode } from '@lumina/scene-core';
export {
  deriveTextClusters as textClusters,
  deriveTextClusters,
} from '@lumina/scene-core';
export type {
  SavedTextCluster,
  TextCluster,
  TextClusterMember,
  TextClusterRange,
} from '@lumina/scene-core';

export function editableNodeText(node: TextNode) {
  return hasEditorText(node) || node.text.lines.some(({ fragments }) => fragments.some(({ displayText }) => !!displayText))
    ? visibleText(node) : '';
}

export function textClusterMap(scene: SceneIR, saved?: Record<string, SavedTextCluster>) {
  return new Map(deriveTextClusters(scene, saved).flatMap((cluster) => cluster.memberNodeIds.map((nodeId) => [nodeId, cluster] as const)));
}

export function findTextCluster(scene: SceneIR, clusterId: string, saved?: Record<string, SavedTextCluster>) {
  return deriveTextClusters(scene, saved).find((cluster) => cluster.id === clusterId);
}
