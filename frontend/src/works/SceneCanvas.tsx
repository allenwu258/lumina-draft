import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { SceneRenderer, decodeAsset } from '@lumina/scene-renderer';
import type { SceneIR, TextNode, TextStyle } from '@lumina/scene-core';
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
  type SelectionTarget,
  type WorkEditorState,
} from './scene-edit';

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

function editableSelectionOffset(root: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.anchorNode || !root.contains(selection.anchorNode)) return null;
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(selection.anchorNode, selection.anchorOffset);
  return editableContent(range.cloneContents()).length;
}

function setEditableCaret(root: HTMLElement, offset: number) {
  let remaining = Math.max(0, offset);
  const last = { node: null as Text | null };
  const setCaret = (node: Node, position: number) => {
    const range = document.createRange();
    range.setStart(node, position);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  const visit = (parent: Node): boolean => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node as Text;
        last.node = text;
        if (remaining <= text.length) {
          setCaret(text, remaining);
          return true;
        }
        remaining -= text.length;
      } else if (node instanceof HTMLBRElement) {
        if (remaining === 0) {
          const range = document.createRange();
          range.setStartBefore(node);
          range.collapse(true);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          return true;
        }
        remaining -= 1;
        if (remaining === 0) {
          const range = document.createRange();
          range.setStartAfter(node);
          range.collapse(true);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          return true;
        }
      } else if (visit(node)) {
        return true;
      }
    }
    return false;
  };
  if (visit(root)) return;
  const range = document.createRange();
  if (last.node) range.setStart(last.node, last.node.length);
  else range.selectNodeContents(root);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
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
  onMove: (target: SelectionTarget, dx: number, dy: number) => void;
  onTextChange: (target: EditTarget, sourceText: string, caretOffset: number) => void;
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
  onTextChange,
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
    scale: number;
    threshold: number;
    moved: boolean;
    editOnRelease: boolean;
  } | null>(null);
  const textInput = useRef<HTMLTextAreaElement | HTMLDivElement>(null);
  const initializedClusterEditorKey = useRef<string | null>(null);
  const caretOffset = useRef<number | null>(null);
  const [caretOffsetValue, setCaretOffsetValue] = useState<number | null>(null);
  const [scale, setScale] = useState(1);
  const [error, setError] = useState('');
  const [hovered, setHovered] = useState<SelectionTarget | null>(null);
  const [pressed, setPressed] = useState(false);
  const [preview, setPreview] = useState<{ target: SelectionTarget; dx: number; dy: number } | null>(null);
  const hitTest = useMemo(() => createHitTest(scene, editor), [scene, editor]);
  const renderedScene = useMemo(() => preview
    ? preview.target.memberNodeIds.length > 1
      ? translateSceneNodes(scene, preview.target.memberNodeIds, preview.dx, preview.dy)
      : translateScene(scene, preview.target.selectionRootId, preview.dx, preview.dy)
    : scene, [scene, preview]);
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
  const caretFrame = editingTarget && caretOffsetValue !== null
    ? editingCluster
      ? clusterCaretRect(scene, editingCluster, caretOffsetValue)
      : editingNode
        ? textCaretRect(editingNode, caretOffsetValue)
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
    if (editingKey && input) {
      let enteredCluster = false;
      if (input instanceof HTMLDivElement) {
        if (initializedClusterEditorKey.current !== editingKey) {
          populateEditableCluster(input, editingMembers);
          initializedClusterEditorKey.current = editingKey;
          enteredCluster = true;
        }
        syncEditableClusterStyles(input, editingMembers);
      }
      if (document.activeElement !== input) input.focus({ preventScroll: true });
      if (caretOffset.current !== null) {
        setCaretOffsetValue(caretOffset.current);
        if (input instanceof HTMLTextAreaElement) input.setSelectionRange(caretOffset.current, caretOffset.current);
        else setEditableCaret(input, caretOffset.current);
      } else if (enteredCluster) {
        setCaretOffsetValue(editingText.length);
        setEditableCaret(input, editingText.length);
      }
    } else if (!editingKey) {
      initializedClusterEditorKey.current = null;
      setCaretOffsetValue(null);
    }
    caretOffset.current = null;
  }, [editingKey, editingText, editingCluster?.memberNodeIds, editingNode?.id, editingMembers]);

  const clearPress = useCallback(() => {
    const active = press.current;
    if (!active) return;
    press.current = null;
    const element = host.current;
    if (element?.hasPointerCapture(active.pointerId)) element.releasePointerCapture(active.pointerId);
    setPressed(false);
    setPreview(null);
  }, []);

  useEffect(() => {
    window.addEventListener('blur', clearPress);
    return () => window.removeEventListener('blur', clearPress);
  }, [clearPress]);

  function point(event: ReactPointerEvent<HTMLDivElement>) {
    const bounds = canvas.current!.getBoundingClientRect();
    return { x: (event.clientX - bounds.left) / scale, y: (event.clientY - bounds.top) / scale };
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
    if (event.button !== 0 || !event.isPrimary || press.current || loadedPage.current !== pageId) return;
    const { target, onEdge } = targetAt(point(event));
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    if (editingTarget) onEditEnd();
    updateHovered(event.pointerType === 'touch' ? null : target);
    onSelect(target);
    if (!target || target.locked) return;
    press.current = {
      pointerId: event.pointerId,
      target,
      startClientX: event.clientX,
      startClientY: event.clientY,
      scale,
      threshold: event.pointerType === 'touch' ? 8 : 5,
      moved: false,
      editOnRelease: !onEdge && !editingTarget && target.textNodeId === target.nodeId &&
        sameSelection(target, selected),
    };
    setPressed(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!press.current) {
      if (event.pointerType !== 'touch' && !editingTarget && loadedPage.current === pageId) {
        updateHovered(targetAt(point(event)).target);
      }
      return;
    }
    const active = press.current;
    if (active.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.startClientX;
    const dy = event.clientY - active.startClientY;
    if (!active.moved && Math.hypot(dx, dy) < active.threshold) return;
    active.moved = true;
    setPreview({ target: active.target, dx: dx / active.scale, dy: dy / active.scale });
  }

  function pointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const active = press.current;
    if (active?.pointerId !== event.pointerId) return;
    clearPress();
    const dx = event.clientX - active.startClientX;
    const dy = event.clientY - active.startClientY;
    const position = point(event);
    if (active.moved || Math.hypot(dx, dy) >= active.threshold) {
      if (dx || dy) onMove(active.target, dx / active.scale, dy / active.scale);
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
    if (press.current?.pointerId !== event.pointerId) return;
    clearPress();
    setHovered(null);
  }

  function pointerLeave() {
    if (!press.current) setHovered(null);
  }

  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (editingTarget || event.target !== event.currentTarget) return;
    if (event.key === 'Escape') {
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
    onMove(selected, delta.x, delta.y);
  }

  const selectionFrame = selected ? selectionBounds(scene, selected, editor) : null;
  const hoverFrame = hovered && !pressed && !editingTarget && !sameSelection(hovered, selected)
    ? selectionBounds(scene, hovered, editor)
    : null;
  const cursor = editingTarget
    ? 'default'
    : pressed
      ? 'grabbing'
      : hovered?.locked
        ? 'not-allowed'
        : hovered
          ? 'grab'
          : 'default';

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
        data-gesture={preview ? 'dragging' : pressed ? 'pressed' : undefined}
        style={{ '--page-ratio': ratio, cursor } as CSSProperties}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerCancel}
        onLostPointerCapture={pointerCancel}
        onPointerLeave={pointerLeave}
        onKeyDown={keyDown}
      >
        <canvas ref={canvas} aria-label="作品页面预览" />
        {hoverFrame && (
          <div
            className={`scene-hover ${hovered?.locked ? 'locked' : ''}`}
            data-testid="scene-hover"
            style={{ left: hoverFrame.x * scale, top: hoverFrame.y * scale, width: hoverFrame.width * scale, height: hoverFrame.height * scale }}
          />
        )}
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
        <span className="scene-selection-status" role="status">
          {editingTarget ? '正在编辑文本' : selected?.locked ? '已选中合成内容，无法编辑' :
            selected && selected.memberNodeIds.length > 1 ? '已选中文本组，双击编辑' :
              selected?.textNodeId ? '已选中文本框，按 Enter 编辑' : selected ? '已选中元素' : ''}
        </span>
        {editingTarget?.kind === 'node' && editingNode && layout && style && (
          <textarea
            ref={textInput as React.RefObject<HTMLTextAreaElement>}
            className="scene-text-editor"
            aria-label="文字内容"
            value={editingText}
            onChange={(event) => {
              const nextCaretOffset = event.currentTarget.selectionStart;
              setCaretOffsetValue(nextCaretOffset);
              onTextChange(editingTarget, event.currentTarget.value, nextCaretOffset);
            }}
            onSelect={(event) => setCaretOffsetValue(event.currentTarget.selectionStart)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
                event.preventDefault();
                event.stopPropagation();
                onEditEnd();
                host.current?.focus({ preventScroll: true });
              }
            }}
            onPointerDown={(event) => event.stopPropagation()}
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
            onInput={(event) => {
              const root = event.currentTarget;
              const nextText = editableContent(root);
              const nextCaretOffset = editableSelectionOffset(root) ?? nextText.length;
              caretOffset.current = nextCaretOffset;
              setCaretOffsetValue(nextCaretOffset);
              onTextChange(editingTarget, nextText, nextCaretOffset);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
                event.preventDefault();
                event.stopPropagation();
                onEditEnd();
                host.current?.focus({ preventScroll: true });
              }
            }}
            onPointerDown={(event) => event.stopPropagation()}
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
