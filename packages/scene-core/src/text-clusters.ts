import type { Rect, SceneIR, TextNode, TextStyle, WorkTextLayout } from './types.js';

export type TextClusterMember = {
  nodeId: string;
  order: number;
  frame: Rect;
  text: string;
  style: TextStyle | null;
  gapBefore: number;
  lineBreakBefore: boolean;
};

export type TextClusterRange = { nodeId: string; start: number; end: number };

export type TextCluster = {
  id: string;
  ownerId: string;
  memberNodeIds: string[];
  members: TextClusterMember[];
  ranges: TextClusterRange[];
  text: string;
  frame: Rect;
  layoutFrame: Rect;
  primaryNodeId: string;
  styleCompatible: boolean;
  editable: boolean;
};

export type SavedTextCluster = {
  memberNodeIds: string[];
  layout?: WorkTextLayout;
  lineBreakBeforeNodeIds?: string[];
};

type DrawEntry = { nodeId: string; order: number; context: string; visible: boolean };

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

const clusterId = (ownerId: string, memberNodeIds: string[]) =>
  `text-cluster:${ownerId}:${memberNodeIds.join(',')}`;

export function hasEditorText(node: TextNode) {
  const runs = node.text.paragraphs[0]?.runs;
  return node.text.paragraphs.length === 1 && runs?.length === 1 && runs[0].id === `${node.id}_layout_run`;
}

export function visibleText(node: TextNode) {
  if (hasEditorText(node)) return node.text.sourceText;
  const fragments = node.text.lines.flatMap((line) => line.fragments)
    .filter((fragment) => fragment.displayText.length > 0);
  if (!fragments.length) return node.text.sourceText;
  let text = '';
  fragments.forEach((fragment, index) => {
    if (index) {
      const previous = fragments[index - 1];
      const sourceGap = node.text.sourceText.slice(previous.sourceEnd, fragment.sourceStart);
      const breaks = sourceGap.match(/\r\n|\r|\n/g);
      text += breaks?.join('') || (sourceGap.trim() ? ' ' : '');
    }
    text += fragment.displayText;
  });
  return text;
}

function visualFrame(node: TextNode) {
  const frames = node.text.lines.filter((line) => line.frame.width > 0 && line.frame.height > 0)
    .map((line) => line.frame);
  return frames.length ? frames.reduce(union) : node.frame;
}

function firstStyle(node: TextNode) {
  return node.text.paragraphs[0]?.runs[0]?.style || null;
}

function lineEdge(node: TextNode, first: boolean) {
  const lines = first ? node.text.lines : [...node.text.lines].reverse();
  const line = lines.find((item) => item.fragments.length > 0);
  return first ? line?.fragments[0] : line?.fragments.at(-1);
}

function nearby(left: TextNode, right: TextNode) {
  const a = visualFrame(left);
  const b = visualFrame(right);
  const fontSize = Math.max(firstStyle(left)?.fontSize || 16, firstStyle(right)?.fontSize || 16);
  const verticalGap = Math.max(b.y - a.y - a.height, a.y - b.y - b.height, 0);
  const horizontalGap = Math.max(b.x - a.x - a.width, a.x - b.x - b.width, 0);
  const overlapsX = b.x <= a.x + a.width + fontSize * 0.2 && a.x <= b.x + b.width + fontSize * 0.2;
  return verticalGap <= Math.max(3, fontSize * 0.25) &&
    (horizontalGap <= Math.max(8, fontSize) || overlapsX);
}

function drawEntries(scene: SceneIR, nodes: Map<string, TextNode>) {
  const groups = new Map(scene.nodes.filter((node): node is Extract<SceneIR['nodes'][number], { kind: 'group' | 'table' }> =>
    node.kind === 'group' || node.kind === 'table').map((node) => [node.id, node]));
  const entries: DrawEntry[] = [];
  const stack: string[] = [];
  let order = 0;
  for (const operation of scene.paintOps) {
    if (operation.op === 'begin') {
      stack.push(operation.nodeId);
      continue;
    }
    if (operation.op === 'end') {
      stack.pop();
      continue;
    }
    const node = nodes.get(operation.nodeId);
    if (!node) { order++; continue; }
    const contexts = stack.map((id) => groups.get(id)).filter((group) => group !== undefined);
    if (contexts.some((group) => group.id === node.text.ownerId) && !contexts.some((group) => group.opacity === 0)) {
      entries.push({
        nodeId: node.id,
        order,
        context: JSON.stringify(contexts
          .filter((group) => group.opacity !== 1 || group.clip !== null)
          .map(({ opacity, clip }) => ({ opacity, clip }))),
        visible: node.text.lines.some((line) => line.fragments.some((fragment) => !!fragment.displayText)),
      });
    }
    order++;
  }
  return entries;
}

function buildCluster(ownerId: string, entries: DrawEntry[], nodes: Map<string, TextNode>, saved?: SavedTextCluster): TextCluster {
  const savedLineBreaks = saved?.lineBreakBeforeNodeIds
    ? new Set(saved.lineBreakBeforeNodeIds)
    : null;
  const members = entries.map((entry, index) => {
    const node = nodes.get(entry.nodeId)!;
    const previous = index ? nodes.get(entries[index - 1].nodeId)! : null;
    const previousEnd = previous && lineEdge(previous, false);
    const currentStart = lineEdge(node, true);
    const sameBaseline = previousEnd && currentStart && Math.abs(previousEnd.baseline - currentStart.baseline) <= 1;
    const lineBreakBefore = index > 0 && (savedLineBreaks
      ? savedLineBreaks.has(node.id)
      : !sameBaseline);
    const gapBefore = sameBaseline
      ? Math.max(0, currentStart.frame.x - previousEnd.frame.x - previousEnd.frame.width)
      : 0;
    return {
      nodeId: node.id,
      order: entry.order,
      frame: visualFrame(node),
      text: visibleText(node),
      style: firstStyle(node),
      gapBefore,
      lineBreakBefore,
    };
  });
  const memberNodeIds = members.map((member) => member.nodeId);
  const ranges: TextClusterRange[] = [];
  let text = '';
  for (const member of members) {
    if (member.lineBreakBefore) text += '\n';
    const start = text.length;
    text += member.text;
    ranges.push({ nodeId: member.nodeId, start, end: text.length });
  }
  const layoutFrame = members.map((member) => nodes.get(member.nodeId)!.frame).reduce(union);
  const frame = members.map((member) => member.frame).reduce(union);
  const style = members[0]?.style || null;
  return {
    id: clusterId(ownerId, memberNodeIds), ownerId, memberNodeIds, members, ranges, text,
    frame: saved?.layout?.box || frame, layoutFrame, primaryNodeId: memberNodeIds[0],
    styleCompatible: members.every((member) => JSON.stringify(style) === JSON.stringify(member.style)),
    editable: members.every((member) => {
      const node = nodes.get(member.nodeId)!;
      return node.text.paragraphs.length === 1 && node.text.paragraphs[0].runs.length === 1;
    }),
  };
}

export function deriveTextClusters(scene: SceneIR, saved: Record<string, SavedTextCluster> = {}) {
  const nodes = new Map(scene.nodes.filter((node): node is TextNode => node.kind === 'text').map((node) => [node.id, node]));
  const entries = drawEntries(scene, nodes);
  const byNode = new Map(entries.map((entry) => [entry.nodeId, entry]));
  const assigned = new Set<string>();
  const result: TextCluster[] = [];

  for (const [id, state] of Object.entries(saved)) {
    if (state.memberNodeIds.length < 2) continue;
    const members = state.memberNodeIds.map((nodeId) => byNode.get(nodeId));
    if (members.some((entry) => !entry)) continue;
    const ordered = members as DrawEntry[];
    const ownerId = nodes.get(ordered[0].nodeId)?.text.ownerId;
    if (!ownerId || ordered.some((entry, index) =>
      nodes.get(entry.nodeId)?.text.ownerId !== ownerId ||
      (index > 0 && entry.order !== ordered[index - 1].order + 1))) continue;
    if (id !== clusterId(ownerId, state.memberNodeIds)) continue;
    result.push(buildCluster(ownerId, ordered, nodes, state));
    ordered.forEach((entry) => assigned.add(entry.nodeId));
  }

  const owners = new Map<string, DrawEntry[]>();
  for (const entry of entries) {
    if (assigned.has(entry.nodeId) || !entry.visible) continue;
    const ownerId = nodes.get(entry.nodeId)!.text.ownerId;
    const list = owners.get(ownerId) || [];
    list.push(entry);
    owners.set(ownerId, list);
  }
  for (const [ownerId, candidates] of owners) {
    let current: DrawEntry[] = [];
    const flush = () => {
      if (current.length) result.push(buildCluster(ownerId, current, nodes));
      current = [];
    };
    for (const candidate of candidates) {
      const previous = current.at(-1);
      if (previous && (candidate.order !== previous.order + 1 || candidate.context !== previous.context ||
        !nearby(nodes.get(previous.nodeId)!, nodes.get(candidate.nodeId)!))) flush();
      current.push(candidate);
    }
    flush();
  }
  return result.sort((left, right) => left.members[0].order - right.members[0].order);
}
