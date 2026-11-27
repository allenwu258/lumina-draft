import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  Ref,
} from 'react';
import { SceneRenderer, decodeAsset } from '@lumina/scene-renderer';
import type { Rect, SceneIR, TextNode, TextStyle } from '@lumina/scene-core';
import { fitCanvas } from '../scene/fitCanvas';
import { editableNodeText, findTextCluster, textClusterMap } from './text-cluster';
import {
  clusterTextOffsetAtPoint,
  clusterCaretRect,
  clusterLayout,
  createHitTest,
  hitsSelectionEdge,
  inputTop,
  inputTypography,
  sameSelection,
  selectionBounds,
  textOffsetAtPoint,
  textCaretRect,
  textLayout,
  translateScene,
  translateSceneNodes,
  type EditTarget,
  type DrawingGuide,
  type SelectionTarget,
  type WorkEditorState,
} from './scene-edit';
import {
  buildSnapTargets,
  resolveSnap,
  type SnapAxis,
  type SnapLine,
  type SnapState,
  type SnapTargets,
} from './scene-snap';
import { editPageText } from './work-text-edit';
import type { HistoryDirection, PageContent, TextSelection } from './work-history';

function canvasSelectionStatus(editingTarget: EditTarget | null, selected: SelectionTarget | null) {
  if (editingTarget) return '正在编辑文本。按 Escape 返回对象选择。';
  if (selected?.locked) return '已选中合成内容，无法编辑。';
  if (selected?.textNodeId) return '已选中文本对象。再次单击文字，或按 Enter/F2 编辑。';
  if (selected) return '已选中元素。方向键可微移，Shift+方向键可快速移动。';
  return '';
}

function editableContent(node: Node): string {
  let value = '';
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      value += (child.nodeValue || '').replace(/\r\n?/g, '\n');
      continue;
    }
    if (!(child instanceof HTMLElement)) continue;
    if (child.tagName === 'BR') {
      value += '\n';
      continue;
    }
    const block = child.tagName === 'DIV' || child.tagName === 'P';
    const placeholder = block && child.childNodes.length === 1 &&
      child.firstChild instanceof HTMLBRElement;
    if (block && value && !value.endsWith('\n')) value += '\n';
    if (!placeholder) value += editableContent(child);
  }
  return value;
}

type TextInput = HTMLTextAreaElement | HTMLDivElement;

function inputSelection(root: TextInput): TextSelection | null {
  if (root instanceof HTMLTextAreaElement) {
    const { selectionStart: start, selectionEnd: end, selectionDirection } = root;
    return selectionDirection === 'backward' ? { anchor: end, focus: start } : { anchor: start, focus: end };
  }
  const selection = window.getSelection();
  if (!selection?.anchorNode || !selection.focusNode ||
      !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
  const offset = (node: Node, boundary: number) => {
    const range = document.createRange();
    range.selectNodeContents(root);
    range.setEnd(node, boundary);
    return editableContent(range.cloneContents()).length;
  };
  return { anchor: offset(selection.anchorNode, selection.anchorOffset), focus: offset(selection.focusNode, selection.focusOffset) };
}

// Restored contentEditable DOM consists of text spans and explicit line breaks.
function setInputSelection(root: TextInput, selection: TextSelection) {
  const { anchor, focus } = selection;
  if (root instanceof HTMLTextAreaElement) {
    root.setSelectionRange(Math.min(anchor, focus), Math.max(anchor, focus), anchor > focus ? 'backward' : 'forward');
    return;
  }
  function boundary(offset: number): [Node, number] {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let remaining = Math.max(0, offset);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node instanceof Text) {
        if (remaining <= node.length) return [node, remaining];
        remaining -= node.length;
      } else if (node instanceof HTMLBRElement) {
        const parent = node.parentNode!;
        const index = Array.from(parent.childNodes).indexOf(node);
        if (remaining <= 1) return [parent, index + remaining];
        remaining--;
      }
    }
    return [root, root.childNodes.length];
  }
  const [anchorNode, anchorOffset] = boundary(anchor);
  const [focusNode, focusOffset] = boundary(focus);
  window.getSelection()?.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
}

type EditingMember = {
  nodeId: string;
  text: string;
  style: TextStyle | null;
  gapBefore: number;
  lineBreakBefore: boolean;
};

const EMPTY_EDITING_MEMBERS: EditingMember[] = [];

function populateEditableCluster(root: HTMLElement, members: EditingMember[]) {
  root.replaceChildren();
  for (const member of members) {
    if (member.lineBreakBefore) root.append(document.createElement('br'));
    const style = member.style;
    const span = document.createElement('span');
    span.dataset.nodeId = member.nodeId;
    if (style) {
      span.style.fontFamily = style.fontFamily;
      span.style.fontSize = `${style.fontSize}px`;
      span.style.fontWeight = style.fontWeight;
      span.style.fontStyle = style.fontStyle;
      span.style.letterSpacing = `${style.letterSpacing}px`;
      span.style.textDecoration = style.decoration;
      span.style.marginLeft = member.gapBefore ? `${member.gapBefore}px` : '';
    }
    span.style.color = 'transparent';
    span.style.webkitTextFillColor = 'transparent';
    span.style.whiteSpace = 'pre-wrap';
    span.textContent = member.text;
    root.append(span);
  }
}

function syncEditableClusterStyles(root: HTMLElement, members: EditingMember[]) {
  const byNodeId = new Map(members.map((member) => [member.nodeId, member]));
  for (const span of root.querySelectorAll<HTMLElement>('[data-node-id]')) {
    const member = byNodeId.get(span.dataset.nodeId || '');
    if (!member?.style) continue;
    span.style.fontFamily = member.style.fontFamily;
    span.style.fontSize = `${member.style.fontSize}px`;
    span.style.fontWeight = member.style.fontWeight;
    span.style.fontStyle = member.style.fontStyle;
    span.style.letterSpacing = `${member.style.letterSpacing}px`;
    span.style.textDecoration = member.style.decoration;
  }
}

export type CanvasHistoryHandle = {
  isComposing: () => boolean;
  consumeHistoryRequest: () => boolean;
};
export type CanvasHistoryRestore = { pageId: string; range?: TextSelection };
export type CanvasTextChange = {
  target: EditTarget;
  text: string;
  before: TextSelection;
  after: TextSelection;
  mergeType?: string;
};

type Props = {
  workId: string;
  pageId: string;
  scene: SceneIR;
  editor: WorkEditorState;
  selected: SelectionTarget | null;
  editingTarget: EditTarget | null;
  onSelect: (target: SelectionTarget | null) => void;
  onEditStart: (target: EditTarget) => void;
  onEditEnd: () => void;
  onMove: (target: SelectionTarget, dx: number, dy: number, nudge?: string) => void;
  onGuidesChange: (guides: DrawingGuide[], label: string) => void;
  onTextChange: (change: CanvasTextChange) => void;
  historyHandle: Ref<CanvasHistoryHandle>;
  historyRestore: CanvasHistoryRestore | null;
  onHistory: (direction: HistoryDirection) => void;
  onCloseHistoryGroup: () => void;
};

export function SceneCanvas({
  workId,
  pageId,
  scene,
  editor,
  selected,
  editingTarget,
  onSelect,
  onEditStart,
  onEditEnd,
  onMove,
  onGuidesChange,
  onTextChange,
  historyHandle,
  historyRestore,
  onHistory,
  onCloseHistoryGroup,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<SceneRenderer | null>(null);
  const loadedPage = useRef<string | null>(null);
  const sceneRef = useRef(scene);
  const press = useRef<{
    pointerId: number;
    target: SelectionTarget;
    startClientX: number;
    startClientY: number;
    lastClientX: number;
    lastClientY: number;
    scale: number;
    threshold: number;
    moved: boolean;
    editOnRelease: boolean;
    snapRadiusMultiplier: number;
    frame: Rect;
    snapTargets: SnapTargets | null;
    snapState: SnapState;
    axis: SnapAxis | null;
  } | null>(null);
  const guideDrag = useRef<{
    pointerId: number;
    guideId: string;
    axis: 'x' | 'y';
    offset: number;
  } | null>(null);
  const textInput = useRef<TextInput>(null);
  const initializedEditorKey = useRef<string | null>(null);
  const handledRestore = useRef<CanvasHistoryRestore | null>(null);
  const beforeInput = useRef<{ range: TextSelection; type: string } | null>(null);
  const lastTextSelection = useRef<TextSelection | null>(null);
  const composition = useRef<{ before: TextSelection; ended: boolean } | null>(null);
  const [compositionDraft, setCompositionDraft] = useState<{ content: PageContent; text: string } | null>(null);
  const caretOffset = useRef<number | null>(null);
  const [caretOffsetValue, setCaretOffsetValue] = useState<number | null>(null);
  const [scale, setScale] = useState(1);
  const [error, setError] = useState('');
  const [hovered, setHovered] = useState<SelectionTarget | null>(null);
  const [hoveredGuideAxis, setHoveredGuideAxis] = useState<'x' | 'y' | null>(null);
  const [pressed, setPressed] = useState(false);
  const [preview, setPreview] = useState<{
    target: SelectionTarget;
    dx: number;
    dy: number;
    lines: SnapLine[];
  } | null>(null);
  const [guidePreview, setGuidePreview] = useState<DrawingGuide | null>(null);
  const hitTest = useMemo(() => createHitTest(scene, editor), [scene, editor]);
  const renderedScene = useMemo(() => preview
    ? preview.target.memberNodeIds.length > 1
      ? translateSceneNodes(scene, preview.target.memberNodeIds, preview.dx, preview.dy)
      : translateScene(scene, preview.target.selectionRootId, preview.dx, preview.dy)
    : compositionDraft?.content.scene ?? scene, [scene, preview, compositionDraft]);
  const ratio = scene.page.width / scene.page.height;
  sceneRef.current = scene;

  const editingKey = editingTarget ? `${editingTarget.kind}:${editingTarget.id}` : null;
  const editingCluster = editingTarget?.kind === 'cluster'
    ? findTextCluster(scene, editingTarget.id, editor.clusters) || null
    : null;
  const editingNode = editingTarget?.kind === 'node'
    ? scene.nodes.find((item): item is TextNode => item.id === editingTarget.id && item.kind === 'text') || null
    : null;
  const editingMembers = editingCluster?.members || (editingNode ? [{
    nodeId: editingNode.id,
    text: editableNodeText(editingNode),
    style: editingNode.text.paragraphs[0]?.runs[0]?.style || null,
    gapBefore: 0,
    lineBreakBefore: false,
  }] : []);
  const editingText = editingCluster?.text || (editingNode ? editableNodeText(editingNode) : '');
  const layout = editingCluster ? clusterLayout(scene, editingCluster, editor)
    : editingNode ? textLayout(scene, editingNode, editor) : null;
  const style = editingMembers[0]?.style || editingNode?.text.paragraphs[0]?.runs[0]?.style || null;
  const editingTop = layout && style ? inputTop(style, layout) : 0;
  const caretCluster = compositionDraft && editingCluster
    ? findTextCluster(renderedScene, editingCluster.id, compositionDraft.content.editor.clusters)
    : editingCluster;
  const caretNode = compositionDraft && editingNode
    ? renderedScene.nodes.find((node): node is TextNode => node.id === editingNode.id && node.kind === 'text')
    : editingNode;
  const caretFrame = editingTarget && caretOffsetValue !== null
    ? caretCluster
      ? clusterCaretRect(renderedScene, caretCluster, caretOffsetValue)
      : caretNode
        ? textCaretRect(caretNode, caretOffsetValue)
        : null
    : null;

  const resize = () => {
    if (!host.current || !renderer.current) return;
    const container = host.current;
    const nextScale = fitCanvas(container.clientWidth, container.clientHeight, sceneRef.current.page);
    const width = Math.max(1, sceneRef.current.page.width * nextScale);
    const height = Math.max(1, sceneRef.current.page.height * nextScale);
    const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(8_294_400 / (width * height)));
    setScale(nextScale);
    renderer.current.resize(width, height, dpr);
  };

  useEffect(() => {
    if (!host.current || !canvas.current) return;
    const controller = new AbortController();
    const nextRenderer = new SceneRenderer(canvas.current);
    renderer.current = nextRenderer;
    loadedPage.current = null;
    const observer = new ResizeObserver(resize);
    observer.observe(host.current);
    setError('');
    nextRenderer.load(
      scene,
      async (asset) => {
        const response = await fetch(`/api/v1/works/${workId}/pages/${pageId}/assets/${asset.id}`, { signal: controller.signal });
        if (!response.ok) throw new Error('作品资源不可用');
        const bytes = await response.arrayBuffer();
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
          .map((value) => value.toString(16).padStart(2, '0')).join('');
        if (hash !== asset.sha256) throw new Error('作品资源校验失败');
        return decodeAsset(bytes, asset.mediaType, controller.signal);
      },
      async (style, sample) => {
        const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
        await document.fonts.load(font, sample);
        if (!document.fonts.check(font, sample)) throw new Error(`字体不可用：${style.fontFamily}`);
      },
      controller.signal,
    ).then(() => {
      if (renderer.current !== nextRenderer) return;
      loadedPage.current = pageId;
      nextRenderer.updateScene(sceneRef.current);
      resize();
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      controller.abort();
      observer.disconnect();
      if (renderer.current === nextRenderer) {
        renderer.current = null;
        loadedPage.current = null;
      }
      nextRenderer.dispose();
    };
  }, [workId, pageId]);

  useLayoutEffect(() => {
    if (loadedPage.current !== pageId || !renderer.current) return;
    try {
      renderer.current.updateScene(renderedScene);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [pageId, renderedScene]);

  useLayoutEffect(() => {
    const input = textInput.current;
    const restore = historyRestore?.pageId === pageId && historyRestore !== handledRestore.current ? historyRestore : null;
    if (restore) handledRestore.current = restore;
    if (!editingKey || !input) {
      initializedEditorKey.current = null;
      composition.current = null;
      setCompositionDraft(null);
      beforeInput.current = null;
      lastTextSelection.current = null;
      setCaretOffsetValue(null);
      if (restore) host.current?.focus({ preventScroll: true });
      return;
    }
    if (composition.current) return;
    const entering = initializedEditorKey.current !== editingKey;
    const position = caretOffset.current ?? editingText.length;
    const range = restore?.range ?? (restore ? inputSelection(input) ?? lastTextSelection.current : null) ??
      { anchor: position, focus: position };
    if (entering || restore) {
      if (input instanceof HTMLDivElement) populateEditableCluster(input, editingMembers);
      input.focus({ preventScroll: true });
      setInputSelection(input, range);
      lastTextSelection.current = range;
      beforeInput.current = null;
      setCaretOffsetValue(range.focus);
    }
    initializedEditorKey.current = editingKey;
    caretOffset.current = null;
    if (input instanceof HTMLDivElement) syncEditableClusterStyles(input, editingMembers);
  }, [editingKey, editingText, editingMembers, historyRestore, pageId]);

  const clearPress = useCallback(() => {
    const active = press.current;
    if (!active) return;
    press.current = null;
    const element = host.current;
    if (element?.hasPointerCapture(active.pointerId)) element.releasePointerCapture(active.pointerId);
    setPressed(false);
    setPreview(null);
  }, []);

  const clearGuideDrag = useCallback(() => {
    const active = guideDrag.current;
    if (!active) return;
    guideDrag.current = null;
    const element = host.current;
    if (element?.hasPointerCapture(active.pointerId)) element.releasePointerCapture(active.pointerId);
    setGuidePreview(null);
    setHoveredGuideAxis(null);
  }, []);

  useImperativeHandle(historyHandle, () => ({
    isComposing: () => !!composition.current,
    consumeHistoryRequest: () => {
      if (composition.current) return true;
      if (!press.current && !guideDrag.current) return false;
      clearPress();
      clearGuideDrag();
      return true;
    },
  }), [clearPress, clearGuideDrag]);

  function readText(input: TextInput) {
    return (input instanceof HTMLTextAreaElement ? input.value : editableContent(input)).replace(/\r\n?/g, '\n');
  }

  function readSelection(input: TextInput, text: string): TextSelection {
    return inputSelection(input) ?? { anchor: text.length, focus: text.length };
  }

  function historyDirection(event: InputEvent): HistoryDirection | undefined {
    if (event.inputType === 'historyUndo') return 'undo';
    if (event.inputType === 'historyRedo') return 'redo';
  }

  useLayoutEffect(() => {
    const input = textInput.current;
    if (!input) return;
    const capture: EventListener = (event) => {
      if (!(event instanceof InputEvent)) return;
      const direction = historyDirection(event);
      if (direction) {
        if (event.cancelable) {
          event.preventDefault();
          onHistory(direction);
        }
        return;
      }
      const range = inputSelection(input!);
      beforeInput.current = range ? { range, type: event.inputType } : null;
    };
    input.addEventListener('beforeinput', capture);
    return () => input.removeEventListener('beforeinput', capture);
  }, [editingKey, onHistory]);

  function finishComposition(input: TextInput) {
    const active = composition.current;
    if (!active || !editingTarget) return;
    const text = readText(input);
    const after = readSelection(input, text);
    composition.current = null;
    beforeInput.current = null;
    setCompositionDraft(null);
    lastTextSelection.current = after;
    setCaretOffsetValue(after.focus);
    onTextChange({ target: editingTarget, text, before: active.before, after });
  }

  function handleTextInput(input: TextInput, event: Event) {
    if (!editingTarget) return;
    const native = event as InputEvent;
    const direction = historyDirection(native);
    if (direction) {
      if (composition.current) return;
      const range = lastTextSelection.current ?? { anchor: editingText.length, focus: editingText.length };
      if (input instanceof HTMLTextAreaElement) input.value = editingText;
      else populateEditableCluster(input, editingMembers);
      setInputSelection(input, range);
      beforeInput.current = null;
      onHistory(direction);
      return;
    }
    const text = readText(input);
    const after = readSelection(input, text);
    const active = composition.current;
    if (active?.ended) {
      finishComposition(input);
      return;
    }
    if (active) {
      const draft = editPageText({ scene, editor }, editingTarget, { input: { text, offset: after.focus } });
      setCompositionDraft({ content: draft, text });
      setCaretOffsetValue(after.focus);
      return;
    }
    const pending = beforeInput.current;
    beforeInput.current = null;
    const before = pending?.range ?? lastTextSelection.current ?? after;
    lastTextSelection.current = after;
    setCaretOffsetValue(after.focus);
    const type = native.inputType || pending?.type;
    const mergeType = before.anchor === before.focus && after.anchor === after.focus &&
      (type === 'insertText' || type === 'deleteContentBackward' || type === 'deleteContentForward') ? type : undefined;
    onTextChange({ target: editingTarget, text, before, after, mergeType });
  }

  const textEvents = {
    onCompositionStart: (event: React.CompositionEvent<TextInput>) => {
      const input = event.currentTarget;
      composition.current = { before: readSelection(input, readText(input)), ended: false };
      onCloseHistoryGroup();
    },
    onCompositionEnd: (event: React.CompositionEvent<TextInput>) => {
      const active = composition.current;
      if (!active) return;
      const input = event.currentTarget;
      active.ended = true;
      queueMicrotask(() => {
        if (composition.current === active && textInput.current === input) finishComposition(input);
      });
    },
    onSelect: (event: React.SyntheticEvent<TextInput>) => {
      const range = inputSelection(event.currentTarget);
      if (range) {
        lastTextSelection.current = range;
        setCaretOffsetValue(range.focus);
      }
    },
    onKeyDown: (event: ReactKeyboardEvent<TextInput>) => {
      if (event.nativeEvent.isComposing || composition.current) return;
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        event.stopPropagation();
        onEditEnd();
        host.current?.focus({ preventScroll: true });
      } else if (/^(Arrow|Home|End|Page)/.test(event.key) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) {
        onCloseHistoryGroup();
      }
    },
    onPointerDown: (event: ReactPointerEvent<TextInput>) => {
      event.stopPropagation();
      onCloseHistoryGroup();
    },
    onBlur: onCloseHistoryGroup,
  };

  useEffect(() => {
    const clearGesture = () => {
      clearPress();
      clearGuideDrag();
    };
    window.addEventListener('blur', clearGesture);
    return () => window.removeEventListener('blur', clearGesture);
  }, [clearPress, clearGuideDrag]);

  useLayoutEffect(() => {
    clearPress();
    clearGuideDrag();
  }, [scale, clearPress, clearGuideDrag]);

  function point(event: { clientX: number; clientY: number }) {
    const bounds = canvas.current!.getBoundingClientRect();
    return { x: (event.clientX - bounds.left) / scale, y: (event.clientY - bounds.top) / scale };
  }

  function guideAt(position: { x: number; y: number }) {
    let nearest: DrawingGuide | undefined;
    let distance = 4 / scale;
    for (const guide of editor.guides ?? []) {
      const gap = Math.abs(position[guide.axis] - guide.position);
      if (gap > distance) continue;
      distance = gap;
      nearest = guide;
    }
    return nearest;
  }

  function targetAt(position: { x: number; y: number }) {
    const { x, y } = position;
    const target = hitTest(x, y, scale);
    if (!editingTarget && selected && selectionFrame &&
      (!target || sameSelection(target, selected)) && hitsSelectionEdge(selectionFrame, x, y, 4 / scale)) {
      return { target: selected, onEdge: true };
    }
    return { target, onEdge: false };
  }

  function updateHovered(target: SelectionTarget | null) {
    setHovered((current) => current?.nodeId === target?.nodeId &&
      current?.selectionRootId === target?.selectionRootId ? current : target);
  }

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || press.current || guideDrag.current || loadedPage.current !== pageId) return;
    const position = point(event);
    const guide = !editingTarget && guideAt(position);
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    if (guide) {
      guideDrag.current = {
        pointerId: event.pointerId, guideId: guide.id, axis: guide.axis, offset: guide.position - position[guide.axis],
      };
      setGuidePreview(guide);
      setHovered(null);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    setHoveredGuideAxis(null);
    const { target, onEdge } = targetAt(position);
    if (editingTarget) onEditEnd();
    updateHovered(event.pointerType === 'touch' ? null : target);
    onSelect(target);
    if (!target || target.locked) return;
    const frame = selectionBounds(scene, target, editor);
    if (!frame) return;
    press.current = {
      pointerId: event.pointerId,
      target,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      scale,
      threshold: event.pointerType === 'touch' ? 8 : 5,
      moved: false,
      editOnRelease: !onEdge && !editingTarget && target.textNodeId === target.nodeId &&
        sameSelection(target, selected),
      snapRadiusMultiplier: event.pointerType === 'touch' ? 1.6 : 1,
      frame,
      snapTargets: null,
      snapState: { x: null, y: null },
      axis: null,
    };
    setPressed(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const activeGuide = guideDrag.current;
    if (activeGuide?.pointerId === event.pointerId) {
      const position = point(event)[activeGuide.axis] + activeGuide.offset;
      setGuidePreview({ id: activeGuide.guideId, axis: activeGuide.axis, position });
      return;
    }
    if (!press.current) {
      if (event.pointerType !== 'touch' && !editingTarget && loadedPage.current === pageId) {
        const position = point(event);
        const guide = guideAt(position);
        setHoveredGuideAxis(guide?.axis ?? null);
        updateHovered(guide ? null : targetAt(position).target);
      }
      return;
    }
    const active = press.current;
    if (active.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.startClientX;
    const dy = event.clientY - active.startClientY;
    if (!active.moved && Math.hypot(dx, dy) < active.threshold) return;
    active.moved = true;
    updateDragPreview(active, event.clientX, event.clientY, event.altKey, event.shiftKey);
  }

  function dragPosition(
    active: NonNullable<typeof press.current>,
    clientX: number,
    clientY: number,
    altKey: boolean,
    shiftKey: boolean,
  ) {
    const rawDx = (clientX - active.startClientX) / active.scale;
    const rawDy = (clientY - active.startClientY) / active.scale;
    active.axis = shiftKey ? active.axis ?? (Math.abs(rawDx) >= Math.abs(rawDy) ? 'x' : 'y') : null;
    if (!altKey) active.snapTargets ??= buildSnapTargets(scene, editor, active.target);
    return resolveSnap(active.frame, rawDx, rawDy, active.scale, active.snapTargets, active.snapState, {
      bypass: altKey, radiusMultiplier: active.snapRadiusMultiplier, axis: active.axis,
    });
  }

  function updateDragPreview(
    active: NonNullable<typeof press.current>,
    clientX: number,
    clientY: number,
    altKey: boolean,
    shiftKey: boolean,
  ) {
    active.lastClientX = clientX;
    active.lastClientY = clientY;
    const snap = dragPosition(active, clientX, clientY, altKey, shiftKey);
    active.snapState = snap.state;
    setPreview({ target: active.target, dx: snap.dx, dy: snap.dy, lines: snap.lines });
  }

  function pointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const activeGuide = guideDrag.current;
    if (activeGuide?.pointerId === event.pointerId) {
      const position = point(event)[activeGuide.axis] + activeGuide.offset;
      const extent = activeGuide.axis === 'x' ? scene.page.width : scene.page.height;
      const guides = (editor.guides || []).flatMap((guide) => {
        if (guide.id !== activeGuide.guideId) return [guide];
        return position < 0 || position > extent ? [] : [{ ...guide, position }];
      });
      clearGuideDrag();
      onGuidesChange(guides, position < 0 || position > extent ? '删除参考线' : '移动参考线');
      return;
    }
    const active = press.current;
    if (active?.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.startClientX;
    const dy = event.clientY - active.startClientY;
    const position = point(event);
    clearPress();
    if (active.moved || Math.hypot(dx, dy) >= active.threshold) {
      const snap = dragPosition(active, event.clientX, event.clientY, event.altKey, event.shiftKey);
      if (snap.dx || snap.dy) onMove(active.target, snap.dx, snap.dy);
      const withinPage = position.x >= 0 && position.y >= 0 &&
        position.x <= scene.page.width && position.y <= scene.page.height;
      updateHovered(withinPage && event.pointerType !== 'touch' ? active.target : null);
    } else if (active.editOnRelease && active.target.textNodeId &&
      hitTest(position.x, position.y, scale)?.nodeId === active.target.nodeId) {
      const cluster = active.target.memberNodeIds.length > 1
        ? findTextCluster(scene, active.target.clusterId, editor.clusters)
        : null;
      if (cluster?.editable) {
        caretOffset.current = clusterTextOffsetAtPoint(scene, cluster, position.x, position.y);
        setCaretOffsetValue(caretOffset.current);
        onEditStart({ kind: 'cluster', id: active.target.clusterId });
      } else {
        const node = scene.nodes.find((item): item is TextNode => item.id === active.target.textNodeId && item.kind === 'text');
        caretOffset.current = node ? textOffsetAtPoint(node, position.x, position.y) : null;
        setCaretOffsetValue(caretOffset.current);
        onEditStart({ kind: 'node', id: active.target.textNodeId });
      }
    }
  }

  function pointerCancel(event: ReactPointerEvent<HTMLDivElement>) {
    if (guideDrag.current?.pointerId === event.pointerId) {
      clearGuideDrag();
      return;
    }
    if (press.current?.pointerId !== event.pointerId) return;
    clearPress();
    setHovered(null);
  }

  function pointerLeave() {
    if (!press.current && !guideDrag.current) {
      setHovered(null);
      setHoveredGuideAxis(null);
    }
  }

  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if ((event.key === 'Alt' || event.key === 'Shift') && press.current?.moved) {
      event.preventDefault();
      updateDragPreview(press.current, press.current.lastClientX, press.current.lastClientY, event.altKey, event.shiftKey);
      return;
    }
    if (editingTarget) return;
    if (event.key === 'Escape') {
      if (guideDrag.current) {
        event.preventDefault();
        clearGuideDrag();
        return;
      }
      if (press.current) {
        event.preventDefault();
        clearPress();
        return;
      }
      if (selected) {
        event.preventDefault();
        onSelect(null);
        setHovered(null);
      }
      return;
    }
    if (!selected || selected.locked || press.current || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.key === 'Enter' || event.key === 'F2') && selected.textNodeId) {
      event.preventDefault();
      const cluster = selected.memberNodeIds.length > 1
        ? findTextCluster(scene, selected.clusterId, editor.clusters)
        : null;
      onEditStart(cluster?.editable
        ? { kind: 'cluster', id: selected.clusterId }
        : { kind: 'node', id: selected.textNodeId });
      return;
    }
    const distance = event.shiftKey ? 10 : 1;
    const delta = event.key === 'ArrowLeft'
      ? { x: -distance, y: 0 }
      : event.key === 'ArrowRight'
        ? { x: distance, y: 0 }
        : event.key === 'ArrowUp'
          ? { x: 0, y: -distance }
          : event.key === 'ArrowDown'
            ? { x: 0, y: distance }
            : null;
    if (!delta) return;
    event.preventDefault();
    onMove(selected, delta.x, delta.y, `${event.key}:${distance}`);
  }

  function keyUp(event: ReactKeyboardEvent<HTMLDivElement>) {
    if ((event.key === 'Alt' || event.key === 'Shift') && press.current?.moved) {
      event.preventDefault();
      updateDragPreview(press.current, press.current.lastClientX, press.current.lastClientY, event.altKey, event.shiftKey);
    }
  }

  const selectionFrame = selected ? selectionBounds(scene, selected, editor) : null;
  const hoverFrame = hovered && !pressed && !editingTarget && !sameSelection(hovered, selected)
    ? selectionBounds(scene, hovered, editor)
    : null;
  const guideAxis = guidePreview?.axis ?? hoveredGuideAxis;
  const selectionState = editingTarget
    ? 'editing'
    : selected
      ? selected.locked ? 'locked' : 'selected'
      : hovered
        ? hovered.locked ? 'hovered-locked' : 'hovered'
        : 'idle';
  let cursor = 'default';
  if (!editingTarget) {
    if (guidePreview || guideAxis) cursor = guideAxis === 'x' ? 'ew-resize' : 'ns-resize';
    else if (preview) cursor = 'grabbing';
    else if (pressed) cursor = 'grab';
    else if (hovered) cursor = hovered.locked ? 'not-allowed' : 'grab';
  }

  return (
    <div className="work-canvas-stage" onPointerDown={(event) => {
      if (event.target !== event.currentTarget || event.button !== 0 || !event.isPrimary) return;
      if (editingTarget) onEditEnd();
      onSelect(null);
      setHovered(null);
      host.current?.focus({ preventScroll: true });
    }}>
      <div
        className="work-canvas-host"
        ref={host}
        tabIndex={0}
        aria-label="作品编辑画布"
        role="group"
        data-selection-state={selectionState}
        data-gesture={guidePreview ? 'dragging-guide' : preview ? 'dragging' : pressed ? 'pressed' : undefined}
        style={{ '--page-ratio': ratio, cursor } as CSSProperties}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerCancel}
        onLostPointerCapture={pointerCancel}
        onPointerLeave={pointerLeave}
        onKeyDown={keyDown}
        onKeyUp={keyUp}
      >
        <canvas ref={canvas} aria-label="作品页面预览" />
        {editor.grid?.visible && (
          <div
            className="scene-grid-overlay"
            aria-hidden="true"
            style={{
              backgroundSize: `${editor.grid.spacing * scale}px ${editor.grid.spacing * scale}px`,
            }}
          />
        )}
        {(editor.guides ?? []).map((guide) => {
          const position = guidePreview?.id === guide.id ? guidePreview.position : guide.position;
          const limit = guide.axis === 'x' ? scene.page.width : scene.page.height;
          if (position < 0 || position > limit) return null;
          return (
            <span
              key={guide.id}
              className={`scene-drawing-guide ${guide.axis === 'x' ? 'vertical' : 'horizontal'}`}
              data-testid="scene-drawing-guide"
              data-guide-id={guide.id}
              role="img"
              aria-label={`${guide.axis === 'x' ? '垂直' : '水平'}参考线，拖动可调整，拖出页面可删除`}
              style={guide.axis === 'x'
                ? { left: position * scale, top: 0, height: '100%' }
                : { top: position * scale, left: 0, width: '100%' }}
            />
          );
        })}
        {hoverFrame && (
          <div
            className={`scene-hover ${hovered?.locked ? 'locked' : ''}`}
            data-testid="scene-hover"
            style={{ left: hoverFrame.x * scale, top: hoverFrame.y * scale, width: hoverFrame.width * scale, height: hoverFrame.height * scale }}
          />
        )}
        {preview?.lines.map((line) => (
          <span
            key={`${line.axis}:${line.key}`}
            className={`scene-snap-line ${line.axis === 'x' ? 'vertical' : 'horizontal'}`}
            data-testid="scene-snap-line"
            data-snap-source={line.source}
            aria-hidden="true"
            style={line.axis === 'x'
              ? { left: line.position * scale, top: line.start * scale, height: Math.max(1, (line.end - line.start) * scale) }
              : { left: line.start * scale, top: line.position * scale, width: Math.max(1, (line.end - line.start) * scale) }}
          />
        ))}
        {selectionFrame && !editingTarget && (
          <div
            className={`scene-selection ${selected?.locked ? 'locked' : ''}`}
            data-testid="scene-selection"
            style={{
              left: (selectionFrame.x + (preview?.dx ?? 0)) * scale,
              top: (selectionFrame.y + (preview?.dy ?? 0)) * scale,
              width: selectionFrame.width * scale,
              height: selectionFrame.height * scale,
            }}
          >
            {selected?.locked && <span className="scene-lock-label" aria-hidden="true">合成内容 · 无法编辑</span>}
          </div>
        )}
        <span className="scene-selection-status" data-testid="scene-selection-status" role="status" aria-atomic="true">
          {canvasSelectionStatus(editingTarget, selected)}
        </span>
        {editingTarget?.kind === 'node' && editingNode && layout && style && (
          <textarea
            ref={textInput as React.RefObject<HTMLTextAreaElement>}
            className="scene-text-editor"
            aria-label="文字内容"
            value={compositionDraft?.text ?? editingText}
            {...textEvents}
            onInput={(event) => handleTextInput(event.currentTarget, event.nativeEvent)}
            style={{
              ...inputTypography(style, layout),
              left: layout.box.x * scale,
              top: editingTop * scale,
              width: layout.box.width,
              height: Math.max(layout.lineHeight * Math.max(1, editingNode.text.lines.length),
                layout.box.y + layout.box.height - editingTop,
                editingNode.frame.y + editingNode.frame.height - editingTop),
              transform: `scale(${scale})`,
              color: 'transparent',
              WebkitTextFillColor: 'transparent',
              caretColor: 'transparent',
            }}
          />
        )}
        {editingTarget?.kind === 'cluster' && editingCluster && layout && style && (
          <div
            ref={textInput as React.RefObject<HTMLDivElement>}
            className="scene-text-editor"
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label="文字内容"
            data-editing-kind={editingTarget.kind}
            {...textEvents}
            onInput={(event) => handleTextInput(event.currentTarget, event.nativeEvent)}
            style={{
              ...inputTypography(style, layout),
              left: layout.box.x * scale,
              top: editingTop * scale,
              width: layout.box.width,
              height: Math.max(layout.box.height, layout.lineHeight),
              transform: `scale(${scale})`,
              color: 'transparent',
              WebkitTextFillColor: 'transparent',
              caretColor: 'transparent',
            }}
          />
        )}
        {caretFrame && (
          <span
            className="scene-text-caret"
            data-testid="scene-text-caret"
            aria-hidden="true"
            style={{
              left: caretFrame.x * scale,
              top: caretFrame.y * scale,
              width: Math.max(1, scale),
              height: caretFrame.height * scale,
            }}
          />
        )}
        {error && <div className="work-canvas-error" role="alert">{error}</div>}
      </div>
    </div>
  );
}
