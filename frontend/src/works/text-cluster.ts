import { deriveTextClusters } from '@lumina/scene-core';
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
  return node.text.lines.flatMap((line) => line.fragments)
    .filter((fragment) => fragment.displayText.length > 0)
    .reduce((text, fragment, index, fragments) => {
      if (index === 0) return fragment.displayText;
      const previous = fragments[index - 1];
      const gap = node.text.sourceText.slice(previous.sourceEnd, fragment.sourceStart);
      const breaks = gap.match(/\r\n|\r|\n/g);
      return text + (breaks?.join('') || (gap.trim() ? ' ' : '')) + fragment.displayText;
    }, '');
}

export function textClusterMap(scene: SceneIR, saved?: Record<string, SavedTextCluster>) {
  return new Map(deriveTextClusters(scene, saved).flatMap((cluster) => cluster.memberNodeIds.map((nodeId) => [nodeId, cluster] as const)));
}

export function findTextCluster(scene: SceneIR, clusterId: string, saved?: Record<string, SavedTextCluster>) {
  return deriveTextClusters(scene, saved).find((cluster) => cluster.id === clusterId);
}
