import type { TextNode, TextStyle } from '@lumina/scene-core';
import {
  clusterLayout, distributeClusterText, editableText, reflowTextCluster,
  reflowTextNode, saveClusterLayout, textLayout, type EditTarget, type TextAlign,
} from './scene-edit';
import { findTextCluster } from './text-cluster';
import type { PageContent } from './work-history';

type TextChange = {
  input?: { text: string; offset: number };
  align?: TextAlign;
  style?: Partial<TextStyle>;
};

export function editPageText(page: PageContent, target: EditTarget, change: TextChange): PageContent {
  const { scene, editor } = page;
  if (target.kind === 'node') {
    const node = scene.nodes.find((item): item is TextNode => item.id === target.id && item.kind === 'text');
    if (!node) return page;
    const layout = textLayout(scene, node, editor);
    const text = editableText(node);
    const style = node.text.paragraphs[0]?.runs[0]?.style;
    if (change.input && change.input.text === text) return page;
    if (change.align === layout.align || (change.style &&
      Object.entries(change.style).every(([key, value]) => style?.[key as keyof TextStyle] === value))) return page;
    const nextLayout = change.align ? { ...layout, align: change.align } : layout;
    return {
      scene: reflowTextNode(scene, node.id, change.input?.text ?? text, nextLayout, change.style),
      editor: { ...editor, text: { ...editor.text, [node.id]: nextLayout } },
    };
  }

  const cluster = findTextCluster(scene, target.id, editor.clusters);
  if (!cluster?.editable || change.input?.text === cluster.text) return page;
  const layout = clusterLayout(scene, cluster, editor);
  if (change.align === layout.align || (change.style && cluster.members.every(({ style }) =>
    Object.entries(change.style!).every(([key, value]) => style?.[key as keyof TextStyle] === value)))) return page;
  const nextLayout = change.align ? { ...layout, align: change.align } : layout;
  const distribution = change.input && distributeClusterText(cluster, change.input.text, change.input.offset);
  const memberTexts = distribution?.memberTexts ?? Object.fromEntries(cluster.members.map(({ nodeId, text }) => [nodeId, text]));
  const nextEditor = saveClusterLayout(editor, cluster, nextLayout, distribution?.lineBreakBeforeNodeIds);
  const nextScene = reflowTextCluster(scene, cluster, memberTexts, nextLayout, change.style, distribution?.lineBreakBeforeNodeIds);
  return nextScene === scene ? page : { scene: nextScene, editor: nextEditor };
}
