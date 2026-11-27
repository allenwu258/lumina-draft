import { useEffect, useRef, useState } from 'react';
import {
  AlignCenter, AlignLeft, AlignRight, ArrowLeft, Check, Download,
  FileText, LoaderCircle, Redo2, Save, Undo2,
} from 'lucide-react';
import type { TextNode, TextStyle } from '@lumina/scene-core';
import { sceneRequest } from '../scene/scene-api';
import { SceneCanvas, type CanvasHistoryHandle, type CanvasHistoryRestore, type CanvasTextChange } from './SceneCanvas';
import { findTextCluster, textClusterMap } from './text-cluster';
import {
  clusterLayout,
  normalizeEditor,
  saveClusterLayout,
  selectionHitTargets,
  selectedTextStyle,
  textLayout,
  translateScene,
  translateSceneNodes,
  translateTextLayouts,
  type SelectionTarget,
  type EditTarget,
  type DrawingGuide,
  type TextAlign,
  type WorkEditorState,
} from './scene-edit';
import { historyShortcut, sameContent, type HistoryDirection, type PageContent } from './work-history';
import { useWorkDraft } from './useWorkDraft';
import { editPageText } from './work-text-edit';
import './work-editor.css';

type WorkPage = { id: string; position: number; title: string };
type Work = {
  id: string;
  name: string;
  type: string;
  revision: number;
  page_count: number;
  pages: WorkPage[];
  latest_export: ExportRecord | null;
};
type ExportRecord = {
  id: string;
  status: string;
  work_revision: number | null;
  error: string | null;
  download_url: string | null;
  filename: string;
};
type SavePageResult = { work_revision: number };

const FONT_OPTIONS = ['Arial', 'Microsoft YaHei', 'SimSun', 'SimHei', 'KaiTi'];
const points = (pixels: number) => Math.round(pixels * 1.2 * 10) / 10;
const pixels = (pointsValue: number) => Math.round((pointsValue / 1.2) * 100) / 100;

function FontSizeInput({ value, onCommit }: { value: number; onCommit: (size: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input aria-label="字号" type="number" min={8} max={96} step={0.1}
    value={draft ?? value}
    onChange={(event) => setDraft(event.target.value)}
    onBlur={() => {
      if (draft?.trim() && Number.isFinite(Number(draft))) onCommit(Math.max(8, Math.min(96, Number(draft))));
      setDraft(null);
    }}
    onKeyDown={(event) => {
      if (event.key === 'Enter') event.currentTarget.blur();
      else if (event.key === 'Escape') setDraft(null);
    }}
  />;
}

export function WorkEditor({ workId }: { workId: string }) {
  const session = useWorkDraft();
  const [work, setWork] = useState<Work | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [activePageId, setActivePageId] = useState('');
  const [selected, setSelected] = useState<SelectionTarget | null>(null);
  const [editingTarget, setEditingTarget] = useState<EditTarget | null>(null);
  const [historyRestore, setHistoryRestore] = useState<CanvasHistoryRestore | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [exportRecord, setExportRecord] = useState<ExportRecord | null>(null);
  const canvasHistory = useRef<CanvasHistoryHandle>(null);
  const editorRoot = useRef<HTMLElement>(null);
  const pendingWrites = useRef(0);
  const writeTail = useRef<Promise<unknown>>(Promise.resolve());
  const navigation = useRef(0);
  const downloadingExportRef = useRef<string | null>(null);
  const requestedExport = useRef<string | null>(null);
  const workRef = useRef<Work | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const composingName = useRef(false);
  const saveRef = useRef<() => Promise<Work | null>>(() => Promise.resolve(null));
  const { loadPage, update: updateDraft } = session;
  const page = session.draft.pages.get(activePageId)?.current;
  const pageInfo = work?.pages.find(({ id }) => id === activePageId);
  const dirty = session.dirty || (nameDraft !== null && !!nameDraft.trim() && nameDraft.trim() !== session.draft.name);

  function publishWork(next: Work) {
    workRef.current = next;
    setWork(next);
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    sceneRequest<Work>(`/works/${workId}`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        publishWork(result);
        updateDraft((draft) => ({ ...draft, name: result.name, savedName: result.name }));
        setActivePageId(result.pages[0]?.id || '');
        setExportRecord(result.latest_export);
        setError('');
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [workId, updateDraft]);

  useEffect(() => {
    if (!activePageId || session.current.current.pages.has(activePageId)) return;
    const controller = new AbortController();
    sceneRequest<PageContent>(`/works/${workId}/pages/${activePageId}`, { signal: controller.signal, cache: 'no-cache' })
      .then((value) => {
        if (controller.signal.aborted) return;
        loadPage(activePageId, { scene: value.scene, editor: normalizeEditor(value.editor) });
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => controller.abort();
  }, [workId, activePageId, loadPage, session.current]);

  function commitName() {
    if (composingName.current) return;
    const name = nameInput.current?.value.trim();
    if (name) session.rename(name);
    setNameDraft(null);
  }

  function enqueueWrite<T>(task: () => Promise<T>) {
    pendingWrites.current++;
    const result = writeTail.current.then(task);
    writeTail.current = result.then(() => undefined, () => undefined).finally(() => { pendingWrites.current--; });
    return result;
  }

  async function saveSnapshot(snapshot: typeof session.draft) {
    let currentWork = workRef.current;
    if (!currentWork) return null;
    const pages = currentWork.pages.flatMap(({ id }) => {
      const content = snapshot.pages.get(id)?.current;
      const saved = session.current.current.pages.get(id)?.saved;
      return content && !sameContent(content, saved) ? [{ id, content }] : [];
    });
    const rename = snapshot.name !== session.current.current.savedName;
    if (!pages.length && !rename) return currentWork;
    setSaving(true);
    setError('');
    try {
      for (const { id, content } of pages) {
        const saved: SavePageResult = await sceneRequest<SavePageResult>(`/works/${workId}/pages/${id}`, {
          method: 'PUT',
          body: JSON.stringify({ base_revision: currentWork.revision, ...content }),
        });
        currentWork = { ...currentWork, revision: saved.work_revision };
        session.acknowledgePage(id, content);
        publishWork(currentWork);
      }
      if (rename) {
        const renamed = await sceneRequest<Work>(`/works/${workId}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: snapshot.name, base_revision: currentWork.revision }),
        });
        currentWork = renamed;
        updateDraft((value) => ({ ...value, savedName: renamed.name }));
        publishWork(renamed);
      }
      return currentWork;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    } finally {
      setSaving(false);
    }
  }

  function saveChanges() {
    if (nameDraft !== null) commitName();
    const snapshot = session.current.current;
    return enqueueWrite(() => saveSnapshot(snapshot));
  }

  saveRef.current = saveChanges;

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!pendingWrites.current) void saveRef.current().catch(() => undefined);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!dirty && !saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, saving]);

  useEffect(() => {
    if (!exportRecord || !['PREPARING', 'QUEUED', 'RUNNING'].includes(exportRecord.status)) return;
    const controller = new AbortController();
    let timer = 0;
    const poll = async () => {
      try {
        const result = await sceneRequest<ExportRecord>(`/exports/${exportRecord.id}`, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setExportRecord(result);
          if (result.status === 'FAILED') setExportError(result.error || 'PPTX 导出失败');
          if (result.status === 'SUCCEEDED' && requestedExport.current === result.id) void downloadExport(result).catch((cause) => {
            if (!controller.signal.aborted) setExportError(cause instanceof Error ? cause.message : String(cause));
          });
        }
      } catch (cause) {
        if (!controller.signal.aborted) setExportError(cause instanceof Error ? cause.message : String(cause));
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 1200);
    };
    timer = window.setTimeout(poll, 600);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [exportRecord?.id, exportRecord?.status]);

  async function downloadExport(record: ExportRecord) {
    if (record.status !== 'SUCCEEDED' || !record.download_url) return;
    if (downloadingExportRef.current === record.id) return;
    downloadingExportRef.current = record.id;
    try {
      const response = await fetch(record.download_url, { cache: 'no-cache' });
      if (!response.ok) {
        let message = '导出文件下载失败';
        try {
          const body = await response.json() as { detail?: { message?: string } };
          message = body.detail?.message || message;
        } catch {
          // Keep the stable download error when the server does not return JSON.
        }
        throw new Error(message);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = record.filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } finally {
      downloadingExportRef.current = null;
    }
  }

  async function startExport() {
    if (!work || exporting) return;
    setExporting(true);
    setExportError('');
    try {
      if (nameDraft !== null) commitName();
      const snapshot = session.current.current;
      const result = await enqueueWrite(async () => {
        const saved = await saveSnapshot(snapshot);
        if (!saved) return null;
        return sceneRequest<ExportRecord>(`/works/${workId}/exports`, {
          method: 'POST',
          body: JSON.stringify({ expected_revision: saved.revision, retry: exportRecord?.status === 'FAILED' }),
        });
      });
      if (!result) return;
      requestedExport.current = result.id;
      setExportRecord(result);
      if (result.status === 'SUCCEEDED') await downloadExport(result);
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setExporting(false);
    }
  }

  function moveSelection(target: SelectionTarget, dx: number, dy: number, nudge?: string) {
    const before = session.current.current.pages.get(activePageId)?.current;
    if (!before || (!dx && !dy)) return;
    const cluster = target.memberNodeIds.length > 1
      ? findTextCluster(before.scene, target.clusterId, before.editor.clusters)
      : null;
    const scene = target.memberNodeIds.length > 1
      ? translateSceneNodes(before.scene, target.memberNodeIds, dx, dy)
      : translateScene(before.scene, target.selectionRootId, dx, dy);
    let editor = translateTextLayouts(before.editor, before.scene, scene);
    if (cluster) {
      const layout = clusterLayout(before.scene, cluster, before.editor);
      editor = saveClusterLayout(editor, cluster, {
        ...layout, box: { ...layout.box, x: layout.box.x + dx, y: layout.box.y + dy }, baseline: layout.baseline + dy,
      });
    }
    session.commitPage(activePageId, { scene, editor }, {
      label: cluster ? '移动文本组' : '移动对象',
      nodeId: target.nodeId,
      group: nudge ? JSON.stringify(['nudge', target.selectionRootId, nudge]) : undefined,
    });
  }

  function updatePageEditor(update: Partial<WorkEditorState>, label: string) {
    const current = session.current.current.pages.get(activePageId)?.current;
    if (current) session.commitPage(activePageId, { ...current, editor: { ...current.editor, ...update } }, { label });
  }

  function updateGuides(guides: DrawingGuide[], label: string) {
    updatePageEditor({ guides: guides.length ? guides : undefined }, label);
  }

  function addGuide(axis: DrawingGuide['axis']) {
    if (!page) return;
    const extent = axis === 'x' ? page.scene.page.width : page.scene.page.height;
    const current = page.editor.guides ?? [];
    const position = extent / 2;
    if (current.some((guide) => guide.axis === axis && guide.position === position)) return;
    updateGuides([...current, { id: crypto.randomUUID(), axis, position }], '添加参考线');
  }

  function updateCanvasText(change: CanvasTextChange) {
    const current = session.current.current.pages.get(activePageId)?.current;
    if (!current) return;
    const { target, before, after, text, mergeType } = change;
    const next = editPageText(current, target, { input: { text, offset: after.focus } });
    session.commitPage(activePageId, next, {
      label: '编辑文字', nodeId: selected?.nodeId,
      text: { target, before, after },
      group: mergeType ? JSON.stringify(['text', target.kind, target.id, mergeType]) : undefined,
    });
  }

  function formatText(change: { style: Partial<TextStyle> } | { align: TextAlign }, label: string) {
    const current = session.current.current.pages.get(activePageId)?.current;
    if (!current || !selected?.textNodeId) return;
    const cluster = selected.memberNodeIds.length > 1 && findTextCluster(current.scene, selected.clusterId, current.editor.clusters);
    const target: EditTarget = cluster && cluster.editable
      ? { kind: 'cluster', id: cluster.id } : { kind: 'node', id: selected.textNodeId };
    session.commitPage(activePageId, editPageText(current, target, change), { label, nodeId: selected.nodeId });
  }

  function applyHistory(direction: HistoryDirection) {
    if (canvasHistory.current?.consumeHistoryRequest()) return;
    const entry = session.step(direction);
    if (!entry || entry.kind === 'name') return;
    navigation.current++;
    const content = session.current.current.pages.get(entry.pageId)!.current;
    const target = entry.nodeId
      ? selectionHitTargets(content.scene, content.editor).find(({ node }) => node.id === entry.nodeId)?.target
      : undefined;
    const samePage = entry.pageId === activePageId;
    const keepEditing = samePage && editingTarget && target &&
      (editingTarget.kind === 'cluster' ? editingTarget.id === target.clusterId : editingTarget.id === target.textNodeId);
    const range = keepEditing && entry.text?.target.id === editingTarget.id
      ? entry.text[direction === 'undo' ? 'before' : 'after'] : undefined;
    setEditingTarget(keepEditing ? editingTarget : null);
    if (target || !samePage) setSelected(target ?? null);
    setActivePageId(entry.pageId);
    setHistoryRestore({ pageId: entry.pageId, range });
  }

  const historyHandler = useRef(applyHistory);
  historyHandler.current = applyHistory;
  useEffect(() => {
    function onHistoryKey(event: KeyboardEvent) {
      const direction = historyShortcut(event);
      const target = event.target;
      if (!direction || !editorRoot.current || !(target instanceof Node) ||
          (target !== document.body && !editorRoot.current.contains(target))) return;
      if (target instanceof HTMLInputElement && ['text', 'number'].includes(target.type)) return;
      if (canvasHistory.current?.isComposing()) return;
      event.preventDefault();
      event.stopPropagation();
      historyHandler.current(direction);
    }
    window.addEventListener('keydown', onHistoryKey, true);
    return () => window.removeEventListener('keydown', onHistoryKey, true);
  }, []);

  async function selectPage(pageId: string) {
    const attempt = ++navigation.current;
    if (pageId === activePageId) return;
    session.closeGroup();
    const current = session.current.current.pages.get(activePageId);
    if (current && !sameContent(current.current, current.saved)) {
      try {
        await saveChanges();
      } catch {
        return;
      }
    }
    if (attempt !== navigation.current) return;
    setSelected(null);
    setEditingTarget(null);
    setHistoryRestore(null);
    setActivePageId(pageId);
  }

  const exportActive = !!exportRecord && ['PREPARING', 'QUEUED', 'RUNNING'].includes(exportRecord.status);
  const selectedCluster = page && selected?.memberNodeIds.length
    ? findTextCluster(page.scene, selected.clusterId, page.editor.clusters)
    : null;
  const selectedStyle = (selectedCluster?.editable ? selectedCluster.members[0]?.style : null) ||
    (page && selected?.textNodeId ? selectedTextStyle(page.scene, selected.textNodeId) : null);
  const selectedNode = page?.scene.nodes.find((item): item is TextNode => item.id === selected?.textNodeId && item.kind === 'text');
  const selectedAlign = page && selectedCluster?.editable ? clusterLayout(page.scene, selectedCluster, page.editor).align
    : page && selectedNode ? textLayout(page.scene, selectedNode, page.editor).align : 'left';
  const undo = session.draft.history.past.at(-1);
  const redo = session.draft.history.future.at(-1);

  if (loading) return <main className="work-editor-loading"><LoaderCircle className="spin" size={20} />正在打开作品</main>;
  if (!work) return <main className="work-editor-loading" role="alert">{error || '作品不存在'} <a href="/">返回</a></main>;

  return (
    <main className="work-editor" ref={editorRoot}>
      <header className="work-editor-header">
        <a className="work-editor-back" href="/works" aria-label="返回我的作品"><ArrowLeft size={17} /></a>
        <div className="work-editor-title">
          <input ref={nameInput} aria-label="作品名称" value={nameDraft ?? session.draft.name} maxLength={200}
            onChange={(event) => setNameDraft(event.target.value)} onBlur={commitName}
            onCompositionStart={() => { composingName.current = true; }}
            onCompositionEnd={() => { composingName.current = false; }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') void saveChanges().catch(() => undefined);
              else if (event.key === 'Escape') setNameDraft(null);
            }} />
          <span role="status" aria-atomic="true" data-save-state={saving ? 'saving' : dirty ? 'dirty' : 'saved'}>
            {saving ? '正在保存' : dirty ? '未保存' : `已保存 · v${work.revision}`}
          </span>
        </div>
        {selectedStyle && (
          <div className="work-editor-toolbar" aria-label="文字格式工具栏">
            <select aria-label="字体" value={selectedStyle.fontFamily.replace(/["']/g, '').split(',')[0].trim()} onChange={(event) => formatText({ style: { fontFamily: event.target.value } }, '更改字体')}>
              {[...new Set([selectedStyle.fontFamily.replace(/["']/g, '').split(',')[0].trim(), ...FONT_OPTIONS])].map((font) => <option key={font} value={font}>{font}</option>)}
            </select>
            <FontSizeInput key={JSON.stringify([activePageId, selected?.selectionRootId])} value={points(selectedStyle.fontSize)}
              onCommit={(size) => formatText({ style: { fontSize: pixels(size) } }, '更改字号')} />
            <button className={Number(selectedStyle.fontWeight) >= 600 ? 'toolbar-button active' : 'toolbar-button'} aria-label="加粗" title="加粗" onClick={() => formatText({ style: { fontWeight: Number(selectedStyle.fontWeight) >= 600 ? '400' : '700' } }, '更改加粗')}><strong>B</strong></button>
            <span className="toolbar-divider" />
            <button className={selectedAlign === 'left' ? 'toolbar-button active' : 'toolbar-button'} aria-label="左对齐" title="左对齐" onClick={() => formatText({ align: 'left' }, '更改文字对齐')}><AlignLeft size={16} /></button>
            <button className={selectedAlign === 'center' ? 'toolbar-button active' : 'toolbar-button'} aria-label="居中对齐" title="居中对齐" onClick={() => formatText({ align: 'center' }, '更改文字对齐')}><AlignCenter size={16} /></button>
            <button className={selectedAlign === 'right' ? 'toolbar-button active' : 'toolbar-button'} aria-label="右对齐" title="右对齐" onClick={() => formatText({ align: 'right' }, '更改文字对齐')}><AlignRight size={16} /></button>
          </div>
        )}
        <div className="work-editor-actions">
          <div className="work-history-actions" role="group" aria-label="编辑历史">
            <button type="button" className="toolbar-button" aria-label="撤销" aria-keyshortcuts="Control+Z Meta+Z"
              title={undo ? `撤销${undo.label} (Ctrl/⌘+Z)` : '撤销 (Ctrl/⌘+Z)'} disabled={!undo} onClick={() => applyHistory('undo')}><Undo2 size={17} /></button>
            <button type="button" className="toolbar-button" aria-label="重做" aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Shift+Z Meta+Y"
              title={redo ? `重做${redo.label} (Ctrl+Y / ⌘+Shift+Z)` : '重做 (Ctrl+Y / ⌘+Shift+Z)'} disabled={!redo} onClick={() => applyHistory('redo')}><Redo2 size={17} /></button>
          </div>
          <button className="secondary-button" disabled={!dirty || saving} onClick={() => void saveChanges().catch(() => undefined)}>{saving ? <LoaderCircle className="spin" size={15} /> : dirty ? <Save size={15} /> : <Check size={15} />}保存</button>
          <button className="primary-button" disabled={exporting || exportActive} onClick={() => void startExport()}>{exporting || exportActive ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}{exporting || exportActive ? '正在导出' : exportRecord?.status === 'FAILED' && exportRecord.work_revision === work.revision ? '重试并下载 PPTX' : '导出并下载 PPTX'}</button>
        </div>
      </header>
      {(error || exportError) && (
        <div className="work-editor-feedback">
          {error && <div className="work-editor-error" role="alert"><strong>编辑器提示</strong><span>{error}</span></div>}
          {exportError && <div className="work-editor-export-error" role="alert"><strong>PPTX 导出失败</strong><span>{exportError}</span></div>}
        </div>
      )}
      <div className="work-editor-body">
        <aside className="work-pages">
          <div className="work-pages-heading"><span>页面</span><span>{work.page_count}</span></div>
          <ol>{work.pages.map((item) => <li key={item.id}><button className={activePageId === item.id ? 'selected' : ''} onClick={() => void selectPage(item.id)}><span>{String(item.position).padStart(2, '0')}</span><FileText size={15} /><strong>{item.title || `第 ${item.position} 页`}</strong></button></li>)}</ol>
        </aside>
        <section className="work-page-area" aria-label="页面预览">
          <div className="work-page-toolbar">
            <span className="work-page-title">{page && pageInfo ? `第 ${pageInfo.position} 页 · ${pageInfo.title}` : '加载页面'}</span>
            {page && (
              <>
                <details className="work-snap-settings" onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
                }}>
                  <summary>吸附与参考线</summary>
                  <div className="work-snap-options">
                    <label><input type="checkbox" checked={page.editor.snappingEnabled !== false}
                      onChange={(event) => updatePageEditor({ snappingEnabled: event.target.checked }, '更改智能吸附')} />智能吸附</label>
                    <label><input type="checkbox" checked={page.editor.grid?.enabled ?? false}
                      onChange={(event) => updatePageEditor({ grid: { spacing: 20, ...page.editor.grid, enabled: event.target.checked } }, '更改网格吸附')} />吸附到网格</label>
                    <label><input type="checkbox" checked={page.editor.grid?.visible ?? false}
                      onChange={(event) => updatePageEditor({ grid: { enabled: page.editor.grid?.enabled ?? false, spacing: page.editor.grid?.spacing ?? 20, visible: event.target.checked } }, '更改网格显示')} />显示网格</label>
                    <label className="work-grid-spacing">网格间距
                      <select value={page.editor.grid?.spacing ?? 20}
                        onChange={(event) => updatePageEditor({ grid: { enabled: page.editor.grid?.enabled ?? false, visible: page.editor.grid?.visible ?? false, spacing: Number(event.target.value) } }, '更改网格间距')}>
                        {[8, 10, 16, 20, 24, 32, 40].map((spacing) => <option key={spacing} value={spacing}>{spacing} px</option>)}
                      </select>
                    </label>
                    <div className="work-guide-actions">
                      <button type="button" onClick={() => addGuide('x')}>添加垂直参考线</button>
                      <button type="button" onClick={() => addGuide('y')}>添加水平参考线</button>
                    </div>
                    {page.editor.guides?.length ? <button type="button" onClick={() => updateGuides([], '清除参考线')}>清除参考线</button> : null}
                    <small>拖动时按住 Alt 关闭吸附，按住 Shift 锁定方向</small>
                  </div>
                </details>
                <span className="work-page-size">{page.scene.page.width} × {page.scene.page.height} px</span>
              </>
            )}
          </div>
          {page ? (
            <SceneCanvas
              key={activePageId}
              historyHandle={canvasHistory}
              historyRestore={historyRestore}
              workId={workId}
              pageId={activePageId}
              scene={page.scene}
              editor={page.editor}
              selected={selected}
              editingTarget={editingTarget}
              onSelect={(target) => { session.closeGroup(); setSelected(target); }}
              onEditStart={(target) => { session.closeGroup(); setEditingTarget(target); }}
              onEditEnd={() => { session.closeGroup(); setEditingTarget(null); }}
              onMove={moveSelection}
              onGuidesChange={updateGuides}
              onTextChange={updateCanvasText}
              onHistory={applyHistory}
              onCloseHistoryGroup={session.closeGroup}
            />
          ) : <div className="work-page-placeholder"><LoaderCircle className="spin" size={20} /></div>}
          {page?.scene.diagnostics.length ? <div className="work-page-diagnostics">{page.scene.diagnostics.length} 项渲染提示</div> : null}
        </section>
      </div>
    </main>
  );
}
