import type {
  Rect,
  GroupNode,
  SceneNode,
  SceneIR,
  TextNode,
  TextStyle,
  TextAlign,
  WorkTextLayout,
} from '@lumina/scene-core';
import { hasEditorText } from '@lumina/scene-core';
import { editableNodeText, textClusterMap, type TextCluster, type TextClusterRange } from './text-cluster';

export type { TextAlign };
type TextLayoutEntry = { align: TextAlign } & Partial<Omit<WorkTextLayout, 'align'>>;
export type ClusterLayoutEntry = {
  memberNodeIds: string[];
  layout: WorkTextLayout;
  lineBreakBeforeNodeIds?: string[];
};
export type DrawingGuide = { id: string; axis: 'x' | 'y'; position: number };
export type WorkGridSettings = { enabled: boolean; visible?: boolean; spacing: number };
export type WorkEditorState = {
  version: 2;
  text: Record<string, TextLayoutEntry>;
  clusters: Record<string, ClusterLayoutEntry>;
  guides?: DrawingGuide[];
  grid?: WorkGridSettings;
  snappingEnabled?: boolean;
};
export type SelectionTarget = {
  nodeId: string;
  selectionRootId: string;
  textNodeId: string | null;
  clusterId: string;
  memberNodeIds: string[];
  locked: boolean;
};
export type EditTarget = { kind: 'node' | 'cluster'; id: string };

const union = (left: Rect, right: Rect): Rect => {
  const x = Math.min(left.x, right.x);
  const y = Math.min(left.y, right.y);
  return {
    x,
    y,
    width: Math.max(left.x + left.width, right.x + right.width) - x,
    height: Math.max(left.y + left.height, right.y + right.height) - y,
  };
};

export function normalizeEditor(value: unknown): WorkEditorState {
  const source = value && typeof value === 'object' ? value as Partial<WorkEditorState> : {};
  const text: WorkEditorState['text'] = {};
  for (const [nodeId, item] of Object.entries(source.text || {})) {
    if (item?.align === 'left' || item?.align === 'center' || item?.align === 'right')
      text[nodeId] = item;
  }
  const clusters: WorkEditorState['clusters'] = {};
  for (const [id, item] of Object.entries(source.clusters || {})) {
    const layout = item?.layout;
    if (!Array.isArray(item?.memberNodeIds) || item.memberNodeIds.length < 2 ||
      !layout || !['left', 'center', 'right'].includes(layout.align) || !layout.box ||
      !Number.isFinite(layout.baseline) || !Number.isFinite(layout.lineHeight) || layout.lineHeight <= 0) continue;
    clusters[id] = {
      memberNodeIds: [...item.memberNodeIds],
      layout,
      ...(Array.isArray(item.lineBreakBeforeNodeIds) ? {
        lineBreakBeforeNodeIds: item.lineBreakBeforeNodeIds.filter((nodeId): nodeId is string => typeof nodeId === 'string'),
      } : {}),
    };
  }
  const guides = Array.isArray(source.guides) ? source.guides.filter((guide) =>
    typeof guide?.id === 'string' && (guide.axis === 'x' || guide.axis === 'y') &&
    Number.isFinite(guide.position) && guide.position >= 0,
  ) : [];
  const grid = source.grid && typeof source.grid.enabled === 'boolean' &&
    Number.isFinite(source.grid.spacing) && source.grid.spacing >= 4 && source.grid.spacing <= 100
    ? { enabled: source.grid.enabled, visible: source.grid.visible === true, spacing: source.grid.spacing }
    : undefined;
  return {
    version: 2,
    text,
    clusters,
    ...(guides.length ? { guides } : {}),
    ...(grid ? { grid } : {}),
    ...(typeof source.snappingEnabled === 'boolean' ? { snappingEnabled: source.snappingEnabled } : {}),
  };
}

function nodeMap(scene: SceneIR) {
  return new Map(scene.nodes.map((node) => [node.id, node]));
}

function rootId(scene: SceneIR): string | null {
  return scene.paintOps.find((op) => op.op === 'begin')?.nodeId || null;
}

function drawEntries(scene: SceneIR) {
  const stack: string[] = [];
  const entries: { nodeId: string; ancestors: string[] }[] = [];
  for (const op of scene.paintOps) {
    if (op.op === 'begin') stack.push(op.nodeId);
    else if (op.op === 'end') stack.pop();
    else entries.push({ nodeId: op.nodeId, ancestors: [...stack] });
  }
  return entries;
}

type SelectionHitTarget = {
  node: SceneNode;
  target: SelectionTarget;
  groups: GroupNode[];
};

/**
 * Build the same logical selection targets used by pointer hit testing.
 * Keeping this list shared with snapping prevents a cluster or a grouped
 * text owner from receiving a different geometry in the editor overlay.
 */
export function selectionHitTargets(
  scene: SceneIR,
  editor?: WorkEditorState,
  clusters = textClusterMap(scene, editor?.clusters),
): SelectionHitTarget[] {
  const nodes = nodeMap(scene);
  const root = rootId(scene);
  const entries = drawEntries(scene);
  const groupContents = new Map<string, string[]>();
  for (const { nodeId, ancestors } of entries) {
    const kind = nodes.get(nodeId)?.kind;
    if (kind !== 'text' && kind !== 'image') continue;
    for (const id of ancestors) {
      const contents = groupContents.get(id);
      if (contents) contents.push(nodeId);
      else groupContents.set(id, [nodeId]);
    }
  }
  const lockedAssets = new Set(scene.assets.filter(
    (asset) => asset.bakedEffects.includes('full-page-composite'),
  ).map((asset) => asset.id));
  return entries.reverse().flatMap(({ nodeId, ancestors }) => {
    const node = nodes.get(nodeId);
    if (!node || node.kind === 'group' || node.kind === 'table') return [];
    const groups = ancestors.map((id) => nodes.get(id)).filter(
      (item): item is GroupNode => item?.kind === 'group' || item?.kind === 'table',
    );
    if (groups.some((group) => group.opacity === 0)) return [];
    const parentId = ancestors.at(-1);
    const owner = nodes.get(node.kind === 'text' ? node.text.ownerId : parentId || '');
    const cluster = node.kind === 'text' ? clusters.get(node.id) : undefined;
    const contents = owner && groupContents.get(owner.id);
    const textId = contents?.length === 1 ? contents[0] : undefined;
    const grouped = owner?.kind === 'group' && owner.id !== root &&
      ancestors.includes(owner.id) && textId !== undefined && nodes.get(textId)?.kind === 'text' &&
      (node.kind === 'text' || (node.kind === 'shape' && owner.sourcePath === node.sourcePath));
    const target: SelectionTarget = {
      nodeId,
      selectionRootId: cluster && cluster.memberNodeIds.length > 1 ? cluster.id : grouped ? owner.id : nodeId,
      textNodeId: grouped ? textId : node.kind === 'text' ? nodeId : null,
      clusterId: cluster?.id || nodeId,
      memberNodeIds: cluster?.memberNodeIds || [],
      locked: node.kind === 'image' && lockedAssets.has(node.assetId),
    };
    return [{ node, target, groups }];
  });
}

function contains(frame: Rect, x: number, y: number, padding = 0) {
  return x >= frame.x - padding && y >= frame.y - padding &&
    x <= frame.x + frame.width + padding && y <= frame.y + frame.height + padding;
}

function textContains(node: TextNode, x: number, y: number, padding: number) {
  return node.text.lines.some((line) =>
    line.fragments.some((fragment) => contains(fragment.frame, x, y, padding)),
  ) || contains(node.frame, x, y, padding);
}

export function createHitTest(scene: SceneIR, editor?: WorkEditorState) {
  const targets = selectionHitTargets(scene, editor);

  return (x: number, y: number, scale: number): SelectionTarget | null => {
    if (x < 0 || y < 0 || x > scene.page.width || y > scene.page.height) return null;
    for (const { node, target, groups } of targets) {
      const hit = node.kind === 'text'
        ? textContains(node, x, y, 3 / scale)
        : contains(node.frame, x, y, node.kind === 'image' ? 0 : 2 / scale);
      if (hit && groups.every((group) => !group.clip || contains(group.clip.frame, x, y))) return target;
    }
    return null;
  };
}

export function sameSelection(left: SelectionTarget | null, right: SelectionTarget | null) {
  return !!left && !!right && left.selectionRootId === right.selectionRootId;
}

export function hitsSelectionEdge(frame: Rect, x: number, y: number, tolerance: number) {
  return contains(frame, x, y, tolerance) && !contains(frame, x, y, -tolerance);
}

export function selectionBounds(
  scene: SceneIR,
  target: SelectionTarget,
  editor: WorkEditorState,
  clusters?: Map<string, TextCluster>,
): Rect | null {
  if (target.memberNodeIds.length > 1) {
    const cluster = (clusters ?? textClusterMap(scene, editor.clusters)).get(target.nodeId);
    if (cluster?.id === target.clusterId) return editor.clusters[cluster.id]?.layout.box ?? cluster.layoutFrame;
  }
  const node = scene.nodes.find((item) => item.id === target.selectionRootId) ||
    scene.nodes.find((item) => item.id === target.nodeId);
  if (!node) return null;
  if (node.kind === 'text') return textLayout(scene, node, editor).box;
  return node.frame;
}

export function descendants(scene: SceneIR, root: string) {
  const children = new Map<string, string[]>();
  const stack: string[] = [];
  for (const op of scene.paintOps) {
    if (op.op === 'begin') {
      if (stack.length) children.set(stack.at(-1)!, [...(children.get(stack.at(-1)!) || []), op.nodeId]);
      stack.push(op.nodeId);
    } else if (op.op === 'end') stack.pop();
    else if (stack.length) children.set(stack.at(-1)!, [...(children.get(stack.at(-1)!) || []), op.nodeId]);
  }
  const result = new Set<string>();
  const visit = (id: string) => {
    if (result.has(id)) return;
    result.add(id);
    for (const child of children.get(id) || []) visit(child);
  };
  visit(root);
  return result;
}

function moveRect(rect: Rect, dx: number, dy: number): Rect {
  return { ...rect, x: rect.x + dx, y: rect.y + dy };
}

export function translateScene(scene: SceneIR, root: string, dx: number, dy: number): SceneIR {
  if (!dx && !dy) return scene;
  const ids = descendants(scene, root);
  const nodes = scene.nodes.map((node) => {
    if (!ids.has(node.id)) return node;
    const frame = moveRect(node.frame, dx, dy);
    if (node.kind === 'group' || node.kind === 'table') {
      return {
        ...node,
        frame,
        clip: node.clip && { ...node.clip, frame: moveRect(node.clip.frame, dx, dy) },
        ...(node.cells && { cells: node.cells.map((cell) => ({ ...cell, frame: moveRect(cell.frame, dx, dy) })) }),
      };
    }
    if (node.kind !== 'text') return { ...node, frame };
    const lines = node.text.lines.map((line) => ({
      ...line,
      frame: moveRect(line.frame, dx, dy),
      baseline: line.baseline + dy,
      fragments: line.fragments.map((fragment) => ({
        ...fragment,
        frame: moveRect(fragment.frame, dx, dy),
        baseline: fragment.baseline + dy,
      })),
    }));
    return { ...node, frame, text: { ...node.text, lines } };
  });
  return { ...scene, nodes };
}

export function translateSceneNodes(scene: SceneIR, nodeIds: string[], dx: number, dy: number): SceneIR {
  if ((!dx && !dy) || !nodeIds.length) return scene;
  const ids = new Set(nodeIds);
  const nodes = scene.nodes.map((node) => {
    if (!ids.has(node.id)) return node;
    const frame = moveRect(node.frame, dx, dy);
    if (node.kind !== 'text') return { ...node, frame };
    const lines = node.text.lines.map((line) => ({
      ...line,
      frame: moveRect(line.frame, dx, dy),
      baseline: line.baseline + dy,
      fragments: line.fragments.map((fragment) => ({
        ...fragment,
        frame: moveRect(fragment.frame, dx, dy),
        baseline: fragment.baseline + dy,
      })),
    }));
    return { ...node, frame, text: { ...node.text, lines } };
  });
  return { ...scene, nodes };
}

function fontString(style: TextStyle) {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
}

function firstStyle(node: TextNode): TextStyle {
  return node.text.paragraphs[0]?.runs[0]?.style || {
    fontFamily: 'Arial', fontSize: 24, fontWeight: '400', fontStyle: 'normal',
    color: '#000000', letterSpacing: 0, decoration: 'none',
  };
}

type TextFragment = TextNode['text']['lines'][number]['fragments'][number];
type EditableFragment = { fragment: TextFragment; offset: number };

function editableGap(value: string) {
  const breaks = value.match(/\r\n|\r|\n/g);
  return breaks?.join('') || (value.trim() ? ' ' : '');
}

function editableFragments(node: TextNode): EditableFragment[] {
  if (hasEditorText(node)) return node.text.lines.flatMap(({ fragments }) =>
    fragments.map((fragment) => ({ fragment, offset: fragment.sourceStart })));
  const fragments: EditableFragment[] = [];
  let offset = 0;
  let previousEnd: number | null = null;
  for (const line of node.text.lines) {
    for (const fragment of line.fragments) {
      if (previousEnd !== null) {
        offset += editableGap(node.text.sourceText.slice(previousEnd, fragment.sourceStart)).length;
      }
      fragments.push({ fragment, offset });
      offset += fragment.displayText.length;
      previousEnd = fragment.sourceEnd;
    }
  }
  return fragments;
}

export type TextCaretRect = { x: number; y: number; width: number; height: number };

function caretInFragment(node: TextNode, entry: EditableFragment, offset: number): TextCaretRect {
  const runs = new Map(node.text.paragraphs.flatMap((paragraph) => paragraph.runs).map((run) => [run.id, run]));
  const style = runs.get(entry.fragment.runId)?.style || firstStyle(node);
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = fontString(style);
  measure.letterSpacing = `${style.letterSpacing}px`;
  const localOffset = Math.max(0, Math.min(entry.fragment.displayText.length, offset - entry.offset));
  return {
    x: entry.fragment.frame.x + measure.measureText(entry.fragment.displayText.slice(0, localOffset)).width,
    y: entry.fragment.frame.y,
    width: 1,
    height: entry.fragment.frame.height,
  };
}

export function textCaretRect(node: TextNode, offset: number): TextCaretRect {
  const fragments = editableFragments(node);
  if (!fragments.length) return { x: node.frame.x, y: node.frame.y, width: 1, height: node.frame.height };
  const normalized = Math.max(0, Math.min(editableText(node).length, offset));
  const entry = fragments.find((item) => normalized <= item.offset + item.fragment.displayText.length) || fragments.at(-1)!;
  return caretInFragment(node, entry, normalized);
}

export function clusterCaretRect(scene: SceneIR, cluster: TextCluster, offset: number): TextCaretRect {
  const nodes = new Map(scene.nodes.filter((node): node is TextNode => node.kind === 'text').map((node) => [node.id, node]));
  const normalized = Math.max(0, Math.min(cluster.text.length, offset));
  const range = cluster.ranges.find((item) => normalized <= item.end) || cluster.ranges.at(-1);
  const node = range ? nodes.get(range.nodeId) : undefined;
  if (!node || !range) return { x: cluster.frame.x, y: cluster.frame.y, width: 1, height: cluster.frame.height };
  return textCaretRect(node, Math.max(0, normalized - range.start));
}

function firstLineIndent(node: TextNode, box: Rect, align: TextAlign) {
  if (align !== 'left') return 0;
  const line = node.text.lines.find((item) => item.frame.width > 0);
  return line ? Math.max(0, line.frame.x - box.x) : 0;
}

export function editableText(node: TextNode): string {
  return editableNodeText(node);
}

export function distributeClusterText(
  cluster: TextCluster,
  nextText: string,
  caretOffset: number,
) {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const oldSegments = [...segmenter.segment(cluster.text)];
  const nextSegments = [...segmenter.segment(nextText)];
  let prefixCount = 0;
  while (prefixCount < oldSegments.length && prefixCount < nextSegments.length &&
    oldSegments[prefixCount].segment === nextSegments[prefixCount].segment) prefixCount++;
  let suffixCount = 0;
  while (suffixCount < oldSegments.length - prefixCount && suffixCount < nextSegments.length - prefixCount &&
    oldSegments[oldSegments.length - 1 - suffixCount].segment === nextSegments[nextSegments.length - 1 - suffixCount].segment) suffixCount++;
  const start = prefixCount < oldSegments.length ? oldSegments[prefixCount].index : cluster.text.length;
  const oldEnd = suffixCount
    ? oldSegments[oldSegments.length - suffixCount].index
    : cluster.text.length;
  const newEnd = suffixCount
    ? nextSegments[nextSegments.length - suffixCount].index
    : nextText.length;
  const inserted = nextText.slice(prefixCount < nextSegments.length ? nextSegments[prefixCount].index : nextText.length, newEnd);
  const insertionOffset = Math.min(start, Math.max(0, caretOffset - inserted.length));
  let destination = cluster.ranges.findIndex((range) => insertionOffset >= range.start && insertionOffset < range.end);
  if (destination < 0) destination = cluster.ranges.findIndex((range) => range.start >= insertionOffset);
  if (destination < 0) destination = Math.max(0, cluster.ranges.length - 1);

  const memberTexts = Object.fromEntries(cluster.ranges.map((range, index) => {
    const memberText = cluster.members[index].text;
    const localStart = Math.max(0, Math.min(memberText.length, start - range.start));
    const localEnd = Math.max(localStart, Math.min(memberText.length, oldEnd - range.start));
    return [range.nodeId,
      memberText.slice(0, localStart) + (index === destination ? inserted : '') + memberText.slice(localEnd)];
  })) as Record<string, string>;

  const replacementDelta = nextText.length - cluster.text.length;
  const lineBreakBeforeNodeIds = cluster.members.slice(1).flatMap((member, index) => {
    if (!member.lineBreakBefore) return [];
    const separatorOffset = cluster.ranges[index + 1].start - 1;
    if (separatorOffset >= start && separatorOffset < oldEnd) return [];
    const nextSeparatorOffset = separatorOffset < start ? separatorOffset : separatorOffset + replacementDelta;
    return nextText[nextSeparatorOffset] === '\n'
      ? [member.nodeId]
      : [];
  });

  return { memberTexts, lineBreakBeforeNodeIds };
}

export function textOffsetAtPoint(node: TextNode, x: number, y: number): number {
  const distance = (position: number, start: number, size: number) =>
    Math.max(start - position, position - start - size, 0);
  const fragments = editableFragments(node);
  const fragmentEntries = new Map(fragments.map((entry) => [entry.fragment, entry]));
  let nearest: EditableFragment | undefined;
  let smallestY = Infinity;
  let smallestX = Infinity;
  for (const line of node.text.lines) {
    const dy = distance(y, line.frame.y, line.frame.height);
    if (dy > smallestY) continue;
    for (const fragment of line.fragments) {
      const dx = distance(x, fragment.frame.x, fragment.frame.width);
      if (dy === smallestY && dx >= smallestX) continue;
      const entry = fragmentEntries.get(fragment);
      if (!entry) continue;
      nearest = entry;
      smallestX = dx;
      smallestY = dy;
    }
  }
  if (!nearest) return editableText(node).length;
  const fragment = nearest.fragment;
  if (x <= fragment.frame.x) return nearest.offset;
  if (x >= fragment.frame.x + fragment.frame.width) return nearest.offset + fragment.displayText.length;
  const runs = new Map(node.text.paragraphs.flatMap((paragraph) => paragraph.runs).map((run) => [run.id, run]));
  const style = runs.get(fragment.runId)?.style || firstStyle(node);
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = fontString(style);
  measure.letterSpacing = `${style.letterSpacing}px`;
  const text = fragment.displayText;
  const position = (x - fragment.frame.x) / fragment.frame.width * measure.measureText(text).width;
  const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let previousWidth = 0;
  for (const { index, segment } of segments.segment(text)) {
    const width = measure.measureText(text.slice(0, index + segment.length)).width;
    if (position < (previousWidth + width) / 2) return nearest.offset + index;
    previousWidth = width;
  }
  return nearest.offset + text.length;
}

export function clusterTextOffsetAtPoint(scene: SceneIR, cluster: TextCluster, x: number, y: number) {
  const nodes = new Map(scene.nodes.filter((node): node is TextNode => node.kind === 'text').map((node) => [node.id, node]));
  let nearest: { node: TextNode; range: TextClusterRange; distance: number } | null = null;
  for (const memberRange of cluster.ranges) {
    const node = nodes.get(memberRange.nodeId);
    if (!node) continue;
    for (const line of node.text.lines) {
      for (const fragment of line.fragments) {
        const dx = Math.max(fragment.frame.x - x, x - fragment.frame.x - fragment.frame.width, 0);
        const dy = Math.max(line.frame.y - y, y - line.frame.y - line.frame.height, 0);
        const distance = dx * dx + dy * dy;
        if (!nearest || distance < nearest.distance) nearest = { node, range: memberRange, distance };
      }
    }
  }
  return nearest
    ? nearest.range.start + textOffsetAtPoint(nearest.node, x, y)
    : cluster.text.length;
}

export function textLayout(scene: SceneIR, node: TextNode, editor: WorkEditorState): WorkTextLayout {
  const saved = editor.text[node.id];
  if (saved?.box && saved.baseline !== undefined && saved.lineHeight) {
    return {
      align: saved.align,
      box: saved.box,
      baseline: saved.baseline,
      lineHeight: saved.lineHeight,
      firstLineIndent: saved.firstLineIndent ?? firstLineIndent(node, saved.box, saved.align),
    };
  }

  const owner = scene.nodes.find((item) => item.id === node.text.ownerId);
  const sharesOwner = scene.nodes.some(item => item.kind === 'text' &&
    item.id !== node.id && item.text.ownerId === node.text.ownerId);
  const container = owner?.kind === 'group' && owner.id !== rootId(scene) && !sharesOwner
    ? owner.frame : node.frame;
  const line = node.text.lines[0];
  const style = firstStyle(node);
  const lines = node.text.lines.filter(item => item.frame.width > 0);
  const left = lines.length ? Math.min(...lines.map(item => item.frame.x)) : node.frame.x;
  const center = container.x + container.width / 2;
  const right = container.x + container.width;
  const align = saved?.align ?? (
    lines.length > 1 && lines.every(item => Math.abs(item.frame.x + item.frame.width / 2 - center) < 1)
      ? 'center'
      : lines.every(item => Math.abs(item.frame.x + item.frame.width - right) < 1) && left > container.x + 1
        ? 'right' : 'left'
  );
  const boxX = align === 'left' ? left : container.x;
  const lineHeight = node.text.lines[1] && line
    ? node.text.lines[1].baseline - line.baseline
    : Math.min(container.height || Infinity, style.fontSize * 1.35);
  return {
    align,
    box: { x: boxX, y: container.y, width: Math.max(1, right - boxX, node.frame.width), height: container.height },
    baseline: line?.baseline ?? node.frame.y + style.fontSize,
    lineHeight: lineHeight > 0 ? lineHeight : style.fontSize * 1.25,
    firstLineIndent: firstLineIndent(node, { x: boxX, y: container.y, width: Math.max(1, right - boxX, node.frame.width), height: container.height }, align),
  };
}

function defaultClusterLayout(scene: SceneIR, cluster: TextCluster): WorkTextLayout {
  const nodes = new Map(scene.nodes.filter((item): item is TextNode => item.kind === 'text').map((item) => [item.id, item]));
  const lines = cluster.memberNodeIds.flatMap((id) => nodes.get(id)?.text.lines || [])
    .filter((line) => line.fragments.length > 0)
    .sort((left, right) => left.baseline - right.baseline);
  const baselines = lines.reduce<number[]>((values, line) => {
    if (!values.some((baseline) => Math.abs(baseline - line.baseline) < 1)) values.push(line.baseline);
    return values;
  }, []);
  const styles = cluster.members.map((member) => member.style).filter((style): style is TextStyle => !!style);
  const style = styles[0] || {
    fontFamily: 'Arial', fontSize: 24, fontWeight: '400', fontStyle: 'normal',
    color: '#000000', letterSpacing: 0, decoration: 'none',
  };
  const lineHeight = baselines.length > 1 ? baselines[1] - baselines[0] : style.fontSize * 1.35;
  const firstLine = lines.find((line) => line.fragments.length > 0);
  return {
    align: 'left',
    box: { ...cluster.layoutFrame },
    baseline: baselines[0] ?? cluster.layoutFrame.y + style.fontSize,
    lineHeight: lineHeight > 0 ? lineHeight : style.fontSize * 1.25,
    firstLineIndent: firstLine ? Math.max(0, firstLine.fragments[0].frame.x - cluster.layoutFrame.x) : 0,
  };
}

export function clusterLayout(
  scene: SceneIR,
  cluster: TextCluster,
  editor: WorkEditorState,
): WorkTextLayout {
  return editor.clusters[cluster.id]?.layout || defaultClusterLayout(scene, cluster);
}

export function saveClusterLayout(
  editor: WorkEditorState,
  cluster: TextCluster,
  layout: WorkTextLayout,
  lineBreakBeforeNodeIds = cluster.members
    .filter((member) => member.lineBreakBefore)
    .map((member) => member.nodeId),
): WorkEditorState {
  return {
    ...editor,
    clusters: {
      ...editor.clusters,
      [cluster.id]: {
        memberNodeIds: [...cluster.memberNodeIds],
        lineBreakBeforeNodeIds: [...lineBreakBeforeNodeIds],
        layout: { ...layout, box: { ...layout.box } },
      },
    },
  };
}

export function translateTextLayouts(editor: WorkEditorState, before: SceneIR, after: SceneIR): WorkEditorState {
  const oldNodes = nodeMap(before);
  const text = { ...editor.text };
  for (const node of after.nodes) {
    const entry = text[node.id];
    const previous = oldNodes.get(node.id);
    if (!entry?.box || entry.baseline === undefined || !previous) continue;
    const dx = node.frame.x - previous.frame.x;
    const dy = node.frame.y - previous.frame.y;
    if (dx || dy) text[node.id] = { ...entry, box: moveRect(entry.box, dx, dy), baseline: entry.baseline + dy };
  }
  const clusters = { ...editor.clusters };
  for (const [id, entry] of Object.entries(clusters)) {
    const previous = oldNodes.get(entry.memberNodeIds[0]);
    const moved = after.nodes.find((node) => node.id === entry.memberNodeIds[0]);
    if (!previous || !moved) continue;
    const dx = moved.frame.x - previous.frame.x;
    const dy = moved.frame.y - previous.frame.y;
    if (!dx && !dy) continue;
    const movedTogether = entry.memberNodeIds.every((nodeId) => {
      const beforeNode = oldNodes.get(nodeId);
      const afterNode = after.nodes.find((node) => node.id === nodeId);
      return beforeNode && afterNode &&
        Math.abs(afterNode.frame.x - beforeNode.frame.x - dx) < 0.01 &&
        Math.abs(afterNode.frame.y - beforeNode.frame.y - dy) < 0.01;
    });
    if (movedTogether) clusters[id] = {
      ...entry,
      layout: { ...entry.layout, box: moveRect(entry.layout.box, dx, dy), baseline: entry.layout.baseline + dy },
    };
  }
  return { ...editor, text, clusters };
}

export function inputTypography(style: TextStyle, layout: WorkTextLayout) {
  return {
    fontFamily: style.fontFamily,
    fontSize: `${style.fontSize}px`,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    letterSpacing: `${style.letterSpacing}px`,
    lineHeight: `${layout.lineHeight}px`,
    textAlign: layout.align,
    textIndent: `${layout.align === 'left' ? layout.firstLineIndent : 0}px`,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
  } as const;
}

export function inputTop(style: TextStyle, layout: WorkTextLayout) {
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = fontString(style);
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = measure.measureText('汉Ag');
  return layout.baseline - ascent - (layout.lineHeight - ascent - descent) / 2;
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

export function reflowTextNode(
  scene: SceneIR,
  nodeId: string,
  sourceText: string,
  layout: WorkTextLayout,
  styleOverride?: Partial<TextStyle>,
): SceneIR {
  const original = scene.nodes.find((item): item is TextNode => item.id === nodeId && item.kind === 'text');
  if (!original) return scene;
  const node = { ...original };
  const result = { ...scene, nodes: scene.nodes.map((item) => item === original ? node : item) };
  const style = { ...firstStyle(node), ...styleOverride };
  const { box, baseline: firstBaseline, lineHeight } = layout;
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = fontString(style);
  measure.letterSpacing = `${style.letterSpacing}px`;
  const mirror = document.createElement('div');
  Object.assign(mirror.style, inputTypography(style, layout), {
    position: 'fixed', top: '0', left: '0', visibility: 'hidden',
    width: `${box.width}px`, margin: '0', border: '0', padding: '0',
  });
  const source = document.createTextNode(sourceText);
  mirror.append(source);
  document.body.append(mirror);
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const lines: TextNode['text']['lines'] = [];
  const runId = node.id + '_layout_run';
  const byRow = new Map<number, { start: number; end: number; rect: DOMRect }>();
  const range = document.createRange();
  const top = inputTop(style, layout);
  try {
    const origin = mirror.getBoundingClientRect();
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    const firstLine = mirror.cloneNode(false) as HTMLDivElement;
    firstLine.append('汉', probe);
    document.body.append(firstLine);
    const ascent = probe.getBoundingClientRect().top - firstLine.getBoundingClientRect().top;
    firstLine.remove();
    const { fontBoundingBoxAscent } = measure.measureText('汉Ag');
    const firstGlyphTop = ascent - fontBoundingBoxAscent;
    for (const { segment, index } of segmenter.segment(sourceText)) {
      if (segment === '\n') continue;
      range.setStart(source, index);
      range.setEnd(source, index + segment.length);
      const rect = range.getBoundingClientRect();
      if (rect.width <= 0) continue;
      const row = Math.round((rect.top - origin.top - firstGlyphTop) / lineHeight);
      const existing = byRow.get(row);
      if (existing) existing.end = index + segment.length;
      else byRow.set(row, { start: index, end: index + segment.length, rect });
    }
    for (const [row, item] of byRow) {
      const displayText = sourceText.slice(item.start, item.end);
      const measuredWidth = round(measure.measureText(displayText).width);
      const baseline = round(firstBaseline + row * lineHeight);
      const frame = {
        x: round(box.x + item.rect.left - origin.left),
        y: round(top + item.rect.top - origin.top),
        width: measuredWidth,
        height: round(item.rect.height),
      };
      lines.push({
        frame, baseline,
        fragments: [{ runId, sourceStart: item.start, sourceEnd: item.end, displayText, frame, baseline, measuredWidth }],
      });
    }
  } finally {
    mirror.remove();
  }
  const left = lines.length ? Math.min(...lines.map(line => line.frame.x)) : box.x;
  const upper = lines.length ? Math.min(...lines.map(line => line.frame.y)) : top;
  const right = lines.length ? Math.max(...lines.map(line => line.frame.x + line.frame.width)) : box.x + 1;
  const lower = lines.length ? Math.max(...lines.map(line => line.frame.y + line.frame.height)) : top + lineHeight;
  const overflow = lower > box.y + box.height + 1 || right > box.x + box.width + 1;
  node.frame = { x: left, y: upper, width: right - left, height: lower - upper };
  node.text = {
    ownerId: node.text.ownerId,
    sourceText,
    paragraphs: [{ runs: [{ id: runId, sourceStart: 0, sourceEnd: sourceText.length, style }] }],
    lines,
  };
  result.textInventory = result.textInventory.map((item) =>
    item.nodeId === nodeId ? { ...item, sourceText } : item,
  );
  result.diagnostics = result.diagnostics.filter((item) => item.nodeId !== nodeId || item.code !== 'EDITOR_TEXT_OVERFLOW');
  if (overflow) {
    result.diagnostics.push({
      code: 'EDITOR_TEXT_OVERFLOW',
      message: '文字超出文本框范围',
      sourcePath: node.sourcePath,
      nodeId,
      severity: 'warning',
      details: { lineCount: lines.length, boxHeight: box.height },
    });
  }
  return result;
}

export function reflowTextCluster(
  scene: SceneIR,
  cluster: TextCluster,
  memberTexts: Record<string, string>,
  layout: WorkTextLayout,
  styleOverride?: Partial<TextStyle>,
  lineBreakBeforeNodeIds = cluster.members
    .filter((member) => member.lineBreakBefore)
    .map((member) => member.nodeId),
): SceneIR {
  const nodes = new Map(scene.nodes.filter((node): node is TextNode => node.kind === 'text').map((node) => [node.id, node]));
  const members = cluster.members.map((member) => {
    const original = nodes.get(member.nodeId);
    if (!original) return null;
    const node = { ...original };
    const sourceText = memberTexts[member.nodeId] ?? member.text;
    const style = { ...firstStyle(node), ...styleOverride };
    const span = document.createElement('span');
    Object.assign(span.style, {
      fontFamily: style.fontFamily,
      fontSize: `${style.fontSize}px`,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      letterSpacing: `${style.letterSpacing}px`,
      textDecoration: style.decoration,
      color: style.color,
      marginLeft: member.gapBefore ? `${member.gapBefore}px` : '0',
      whiteSpace: 'pre-wrap',
    });
    const textNode = document.createTextNode(sourceText);
    span.append(textNode);
    return { member, node, sourceText, style, span, textNode };
  }).filter((entry): entry is NonNullable<typeof entry> => !!entry);
  if (members.length !== cluster.memberNodeIds.length) return scene;
  const replacements = new Map(members.map(({ node }) => [node.id, node]));
  const result = { ...scene, nodes: scene.nodes.map((node) => replacements.get(node.id) ?? node) };

  const rootStyle = members[0].style;
  const mirror = document.createElement('div');
  Object.assign(mirror.style, inputTypography(rootStyle, layout), {
    position: 'fixed',
    top: '0',
    left: '-10000px',
    visibility: 'hidden',
    display: 'block',
    width: `${layout.box.width}px`,
    minHeight: '0',
    margin: '0',
    border: '0',
    padding: '0',
    boxSizing: 'content-box',
  });
  const lineBreaks = new Set(lineBreakBeforeNodeIds);
  members.forEach((entry) => {
    if (lineBreaks.has(entry.node.id)) mirror.append(document.createElement('br'));
    mirror.append(entry.span);
  });
  document.body.append(mirror);

  type MeasuredFragment = { nodeId: string; start: number; end: number; displayText: string; frame: Rect; measuredWidth: number; baseline: number; runId: string };
  type LineBand = { top: number; fragments: MeasuredFragment[] };
  const bands: LineBand[] = [];
  const measure = document.createElement('canvas').getContext('2d')!;
  const range = document.createRange();
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const overlayTop = inputTop(rootStyle, layout);
  try {
    const origin = mirror.getBoundingClientRect();
    for (const entry of members) {
      measure.font = fontString(entry.style);
      measure.letterSpacing = `${entry.style.letterSpacing}px`;
      for (const { segment, index } of segmenter.segment(entry.sourceText)) {
        if (segment === '\n' || segment === '\r') continue;
        range.setStart(entry.textNode, index);
        range.setEnd(entry.textNode, index + segment.length);
        const rect = range.getBoundingClientRect();
        if (rect.width <= 0) continue;
        const tolerance = Math.max(2, entry.style.fontSize * 0.2);
        let band = bands.find((item) => Math.abs(item.top - rect.top) <= tolerance);
        if (!band) {
          band = { top: rect.top, fragments: [] };
          bands.push(band);
        }
        const frame = {
          x: round(layout.box.x + rect.left - origin.left),
          y: round(overlayTop + rect.top - origin.top),
          width: round(rect.width),
          height: round(rect.height),
        };
        const previous = band.fragments.at(-1);
        if (previous?.nodeId === entry.node.id && previous.end === index) {
          previous.end = index + segment.length;
          previous.displayText += segment;
          previous.frame = {
            ...previous.frame,
            width: round(frame.x + frame.width - previous.frame.x),
            height: Math.max(previous.frame.height, frame.height),
          };
          previous.measuredWidth = round(previous.measuredWidth + measure.measureText(segment).width);
        } else {
          band.fragments.push({
            nodeId: entry.node.id,
            start: index,
            end: index + segment.length,
            displayText: segment,
            frame,
            measuredWidth: round(measure.measureText(segment).width),
            baseline: 0,
            runId: `${entry.node.id}_layout_run`,
          });
        }
      }
    }
  } finally {
    mirror.remove();
  }

  bands.sort((left, right) => left.top - right.top);
  const firstTop = bands[0]?.top ?? 0;
  const rowOf = (band: LineBand) => Math.max(0, Math.round((band.top - firstTop) / layout.lineHeight));
  const lineByNode = new Map<string, TextNode['text']['lines']>();
  let overflow = false;
  for (const entry of members) {
    const nodeLines: TextNode['text']['lines'] = [];
    for (const band of bands) {
      const fragments = band.fragments.filter((fragment) => fragment.nodeId === entry.node.id);
      if (!fragments.length) continue;
      const row = rowOf(band);
      const baseline = round(layout.baseline + row * layout.lineHeight);
      const lineFragments = fragments.map((fragment) => {
        fragment.baseline = baseline;
        return {
          runId: fragment.runId,
          sourceStart: fragment.start,
          sourceEnd: fragment.end,
          displayText: fragment.displayText,
          frame: fragment.frame,
          baseline,
          measuredWidth: fragment.measuredWidth,
        };
      });
      const frame = lineFragments.map((fragment) => fragment.frame).reduce(union);
      nodeLines.push({ frame, baseline, fragments: lineFragments });
    }
    lineByNode.set(entry.node.id, nodeLines);
  }

  for (const entry of members) {
    const node = entry.node;
    const lines = lineByNode.get(node.id) || [];
    const frames = lines.map((line) => line.frame);
    const nodeFrame = frames.length
      ? frames.reduce(union)
      : { x: layout.box.x, y: layout.box.y, width: 0, height: 0 };
    const runId = `${node.id}_layout_run`;
    node.frame = nodeFrame;
    node.text = {
      ownerId: node.text.ownerId,
      sourceText: entry.sourceText,
      paragraphs: [{ runs: [{ id: runId, sourceStart: 0, sourceEnd: entry.sourceText.length, style: entry.style }] }],
      lines,
    };
    result.textInventory = result.textInventory.map((item) =>
      item.nodeId === node.id ? { ...item, sourceText: entry.sourceText } : item,
    );
    result.diagnostics = result.diagnostics.filter((item) => item.nodeId !== node.id || item.code !== 'EDITOR_TEXT_OVERFLOW');
    if (frames.length) {
      const right = Math.max(...frames.map((frame) => frame.x + frame.width));
      const bottom = Math.max(...frames.map((frame) => frame.y + frame.height));
      if (right > layout.box.x + layout.box.width + 1 || bottom > layout.box.y + layout.box.height + 1) {
        overflow = true;
        result.diagnostics.push({
          code: 'EDITOR_TEXT_OVERFLOW',
          message: '文字超出文本框范围',
          sourcePath: node.sourcePath,
          nodeId: node.id,
          severity: 'warning',
          details: { lineCount: lines.length, boxHeight: layout.box.height },
        });
      }
    }
  }
  if (overflow) result.diagnostics.sort((left, right) => left.sourcePath.localeCompare(right.sourcePath));
  return result;
}

export function selectedTextStyle(scene: SceneIR, nodeId: string | null): TextStyle | null {
  const node = scene.nodes.find((item): item is TextNode => item.id === nodeId && item.kind === 'text');
  return node ? firstStyle(node) : null;
}
