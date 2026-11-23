import type { Rect, SceneIR } from '@lumina/scene-core';
import {
  descendants,
  selectionBounds,
  selectionHitTargets,
  type SelectionTarget,
  type WorkEditorState,
} from './scene-edit';
import { textClusterMap } from './text-cluster';

export type SnapAxis = 'x' | 'y';
type SnapSource = 'guide' | 'object' | 'page' | 'spacing' | 'grid';
type SnapAnchor = 'leading' | 'center' | 'trailing';

type SnapCandidate = {
  key: string;
  axis: SnapAxis;
  value: number;
  source: SnapSource;
  lineStart: number;
  lineEnd: number;
  anchor?: SnapAnchor;
  equalGaps?: [number, number][];
};

type SnapObject = { id: string; frame: Rect };
export type SnapTargets = {
  candidates: SnapCandidate[];
  objects: SnapObject[];
  gridSpacing?: number;
  page: Rect;
};
type SnapLock = { candidateKey: string; anchor: SnapAnchor };
export type SnapState = { x: SnapLock | null; y: SnapLock | null };
export type SnapLine = {
  key: string;
  axis: SnapAxis;
  source: SnapSource;
  position: number;
  start: number;
  end: number;
};

const ENTER_RADIUS: Record<SnapSource, number> = {
  guide: 8, object: 6, page: 8, spacing: 5, grid: 5,
};
const PRIORITY: Record<SnapSource, number> = {
  guide: 0, page: 1, object: 2, spacing: 3, grid: 4,
};
const SOURCE_RANK: Record<SnapSource, number> = {
  guide: 0, page: 0, object: 0, spacing: 1, grid: 2,
};
const ANCHORS: SnapAnchor[] = ['center', 'leading', 'trailing'];
const EXIT_RADIUS_MULTIPLIER = 1.5;
const SWITCH_ADVANTAGE_PX = 1.5;

function extent(frame: Rect, axis: SnapAxis) {
  return axis === 'x' ? frame.width : frame.height;
}

function opposite(axis: SnapAxis): SnapAxis {
  return axis === 'x' ? 'y' : 'x';
}

function addCandidate(
  candidates: SnapCandidate[],
  axis: SnapAxis,
  value: number,
  source: SnapSource,
  lineStart: number,
  lineEnd: number,
  key: string,
  anchor?: SnapAnchor,
) {
  if (!Number.isFinite(value)) return;
  candidates.push({
    key,
    axis,
    value,
    source,
    lineStart: Math.min(lineStart, lineEnd),
    lineEnd: Math.max(lineStart, lineEnd),
    anchor,
  });
}

function addFrameCandidates(candidates: SnapCandidate[], frame: Rect, key: string) {
  addCandidate(candidates, 'x', frame.x, 'object', frame.y, frame.y + frame.height, `${key}:left`);
  addCandidate(candidates, 'x', frame.x + frame.width / 2, 'object', frame.y, frame.y + frame.height, `${key}:center-x`);
  addCandidate(candidates, 'x', frame.x + frame.width, 'object', frame.y, frame.y + frame.height, `${key}:right`);
  addCandidate(candidates, 'y', frame.y, 'object', frame.x, frame.x + frame.width, `${key}:top`);
  addCandidate(candidates, 'y', frame.y + frame.height / 2, 'object', frame.x, frame.x + frame.width, `${key}:center-y`);
  addCandidate(candidates, 'y', frame.y + frame.height, 'object', frame.x, frame.x + frame.width, `${key}:bottom`);
}

function selectedNodeIds(scene: SceneIR, target: SelectionTarget) {
  if (target.memberNodeIds.length > 1) return new Set(target.memberNodeIds);
  const root = scene.nodes.find((node) => node.id === target.selectionRootId);
  return root?.kind === 'group' || root?.kind === 'table'
    ? descendants(scene, root.id)
    : new Set([target.selectionRootId || target.nodeId]);
}

function visibleFrame(frame: Rect, clips: Rect[]) {
  let result = { ...frame };
  for (const clip of clips) {
    const left = Math.max(result.x, clip.x);
    const top = Math.max(result.y, clip.y);
    const right = Math.min(result.x + result.width, clip.x + clip.width);
    const bottom = Math.min(result.y + result.height, clip.y + clip.height);
    if (right <= left || bottom <= top) return null;
    result = { x: left, y: top, width: right - left, height: bottom - top };
  }
  return result.width > 0 && result.height > 0 ? result : null;
}

export function buildSnapTargets(scene: SceneIR, editor: WorkEditorState, moving: SelectionTarget): SnapTargets {
  const page = { x: 0, y: 0, width: scene.page.width, height: scene.page.height };
  const candidates: SnapCandidate[] = [];
  const objects: SnapObject[] = [];
  const smartEnabled = editor.snappingEnabled !== false;

  for (const guide of editor.guides ?? []) {
    const limit = extent(page, guide.axis);
    if (guide.position >= 0 && guide.position <= limit)
      addCandidate(candidates, guide.axis, guide.position, 'guide', 0, extent(page, opposite(guide.axis)), `guide:${guide.id}`);
  }
  if (smartEnabled) {
    addCandidate(candidates, 'x', 0, 'page', 0, page.height, 'page:left', 'leading');
    addCandidate(candidates, 'x', page.width / 2, 'page', 0, page.height, 'page:center-x', 'center');
    addCandidate(candidates, 'x', page.width, 'page', 0, page.height, 'page:right', 'trailing');
    addCandidate(candidates, 'y', 0, 'page', 0, page.width, 'page:top', 'leading');
    addCandidate(candidates, 'y', page.height / 2, 'page', 0, page.width, 'page:center-y', 'center');
    addCandidate(candidates, 'y', page.height, 'page', 0, page.width, 'page:bottom', 'trailing');

    const clusters = textClusterMap(scene, editor.clusters);
    const targets = selectionHitTargets(scene, editor, clusters);
    const excluded = selectedNodeIds(scene, moving);
    const movingAncestors = new Set(targets.filter(({ node }) => excluded.has(node.id))
      .flatMap(({ groups }) => groups.map((group) => group.id)));
    const seenRoots = new Set<string>();
    for (const { node, target, groups } of targets) {
      const id = target.selectionRootId;
      if (target.locked || excluded.has(node.id) || movingAncestors.has(id) || seenRoots.has(id)) continue;
      const clips = [page, ...groups.flatMap((group) => group.clip ? [group.clip.frame] : [])];
      if (!visibleFrame(node.frame, clips)) continue;
      const frame = selectionBounds(scene, target, editor, clusters);
      const visible = frame && visibleFrame(frame, clips);
      if (!visible || (visible.width === page.width && visible.height === page.height)) continue;
      seenRoots.add(id);
      objects.push({ id, frame: visible });
      addFrameCandidates(candidates, visible, `object:${id}`);
    }
  }

  return {
    candidates,
    objects,
    page,
    gridSpacing: editor.grid?.enabled ? editor.grid.spacing : undefined,
  };
}

function anchorValue(frame: Rect, axis: SnapAxis, anchor: SnapAnchor) {
  const start = frame[axis];
  const size = extent(frame, axis);
  return start + (anchor === 'leading' ? 0 : anchor === 'center' ? size / 2 : size);
}

function spacingCandidate(axis: SnapAxis, frame: Rect, objects: SnapObject[], tolerance: number): SnapCandidate | undefined {
  const cross = opposite(axis);
  const crossStart = frame[cross];
  const crossEnd = crossStart + extent(frame, cross);
  const start = frame[axis];
  const size = extent(frame, axis);
  const end = start + size;
  let before: SnapObject | undefined;
  let after: SnapObject | undefined;
  let beforeEnd = -Infinity;
  let afterStart = Infinity;

  for (const object of objects) {
    const along = object.frame[axis];
    const alongEnd = along + extent(object.frame, axis);
    const across = object.frame[cross];
    const overlap = Math.min(crossEnd, across + extent(object.frame, cross)) - Math.max(crossStart, across);
    if (overlap < Math.min(extent(frame, cross), extent(object.frame, cross)) / 2) continue;
    if (alongEnd <= start + tolerance && alongEnd > beforeEnd) {
      before = object;
      beforeEnd = alongEnd;
    }
    if (along >= end - tolerance && along < afterStart) {
      after = object;
      afterStart = along;
    }
  }

  if (!before || !after || before === after) return;
  const gap = (afterStart - beforeEnd - size) / 2;
  if (gap <= 0) return;
  const position = beforeEnd + gap;
  const lineStart = Math.max(crossStart, before.frame[cross], after.frame[cross]);
  const lineEnd = Math.min(crossEnd,
    before.frame[cross] + extent(before.frame, cross),
    after.frame[cross] + extent(after.frame, cross));
  if (lineEnd <= lineStart) return;
  return {
    key: `spacing:${axis}:${before.id}:${after.id}`,
    axis,
    source: 'spacing',
    anchor: 'leading',
    value: position,
    lineStart,
    lineEnd,
    equalGaps: [[beforeEnd, position], [position + size, afterStart]],
  };
}

function linesFor(candidate: SnapCandidate, frame: Rect, page: Rect): SnapLine[] {
  const { axis, source, key, value, lineStart, lineEnd, equalGaps } = candidate;
  const cross = opposite(axis);
  if (equalGaps) {
    const crossPosition = (Math.max(lineStart, frame[cross]) +
      Math.min(lineEnd, frame[cross] + extent(frame, cross))) / 2;
    return equalGaps.map(([start, end], index) => ({
      key: `${key}:${index}`,
      axis: cross,
      source,
      position: crossPosition,
      start,
      end,
    }));
  }
  return [{
    key,
    axis,
    source,
    position: value,
    start: source === 'object' ? Math.max(0, Math.min(lineStart, frame[cross])) : lineStart,
    end: source === 'object'
      ? Math.min(extent(page, cross), Math.max(lineEnd, frame[cross] + extent(frame, cross)))
      : lineEnd,
  }];
}

type Match = { candidate: SnapCandidate; anchor: SnapAnchor; distancePx: number; correction: number };

function compareMatches(left: Match, right: Match) {
  return SOURCE_RANK[left.candidate.source] - SOURCE_RANK[right.candidate.source] ||
    left.distancePx - right.distancePx ||
    PRIORITY[left.candidate.source] - PRIORITY[right.candidate.source] ||
    ANCHORS.indexOf(left.anchor) - ANCHORS.indexOf(right.anchor) ||
    left.candidate.key.localeCompare(right.candidate.key);
}

function resolveAxis(
  axis: SnapAxis,
  rawFrame: Rect,
  scale: number,
  targets: SnapTargets,
  previous: SnapLock | null,
  radiusMultiplier: number,
) {
  const candidates = targets.candidates.filter((candidate) => candidate.axis === axis);
  if (targets.gridSpacing) {
    const value = Math.round(rawFrame[axis] / targets.gridSpacing) * targets.gridSpacing;
    if (value >= 0 && value <= extent(targets.page, axis))
      addCandidate(candidates, axis, value, 'grid', 0, extent(targets.page, opposite(axis)), `grid:${axis}:${value}`, 'leading');
  }
  const spacing = spacingCandidate(axis, rawFrame, targets.objects,
    ENTER_RADIUS.spacing * radiusMultiplier * EXIT_RADIUS_MULTIPLIER / scale);
  if (spacing) candidates.push(spacing);

  let best: Match | undefined;
  let held: Match | undefined;
  for (const candidate of candidates) {
    const anchors = candidate.anchor ? [candidate.anchor] : ANCHORS;
    for (const anchor of anchors) {
      const correction = candidate.value - anchorValue(rawFrame, axis, anchor);
      const distancePx = Math.abs(correction) * scale;
      const radius = ENTER_RADIUS[candidate.source] * radiusMultiplier;
      const match = { candidate, anchor, distancePx, correction };
      if (candidate.source !== 'grid' && candidate.key === previous?.candidateKey &&
          anchor === previous.anchor && distancePx <= radius * EXIT_RADIUS_MULTIPLIER) held = match;
      if (distancePx <= radius && (!best || compareMatches(match, best) < 0)) best = match;
    }
  }
  if (held && (!best || SOURCE_RANK[held.candidate.source] < SOURCE_RANK[best.candidate.source] ||
    (SOURCE_RANK[held.candidate.source] === SOURCE_RANK[best.candidate.source] &&
     best.distancePx + SWITCH_ADVANTAGE_PX >= held.distancePx))) return held;
  return best;
}

export function resolveSnap(
  frame: Rect,
  rawDx: number,
  rawDy: number,
  scale: number,
  targets: SnapTargets | null,
  previous: SnapState,
  options: { bypass: boolean; radiusMultiplier: number; axis: SnapAxis | null },
) {
  const dx = options.axis === 'y' ? 0 : rawDx;
  const dy = options.axis === 'x' ? 0 : rawDy;
  if (options.bypass || scale <= 0 || !targets) {
    return { dx, dy, lines: [] as SnapLine[], state: { x: null, y: null } satisfies SnapState };
  }

  const rawFrame = { ...frame, x: frame.x + dx, y: frame.y + dy };
  const x = options.axis === 'y' ? undefined
    : resolveAxis('x', rawFrame, scale, targets, previous.x, options.radiusMultiplier);
  const y = options.axis === 'x' ? undefined
    : resolveAxis('y', rawFrame, scale, targets, previous.y, options.radiusMultiplier);
  const nextDx = dx + (x?.correction ?? 0);
  const nextDy = dy + (y?.correction ?? 0);
  const snapped = { ...frame, x: frame.x + nextDx, y: frame.y + nextDy };
  const lock = (match?: Match) => match
    ? { candidateKey: match.candidate.key, anchor: match.anchor }
    : null;
  return {
    dx: nextDx,
    dy: nextDy,
    lines: [x, y].flatMap((match) => match ? linesFor(match.candidate, snapped, targets.page) : []),
    state: { x: lock(x), y: lock(y) },
  };
}
