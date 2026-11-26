import type { SceneIR } from '@lumina/scene-core';
import type { EditTarget, WorkEditorState } from './scene-edit';

export type PageContent = { scene: SceneIR; editor: WorkEditorState };
export type TextSelection = { anchor: number; focus: number };
export type TextHistorySelection = {
  target: EditTarget;
  before: TextSelection;
  after: TextSelection;
};

type PageEdit = {
  kind: 'page';
  label: string;
  pageId: string;
  nodeId?: string;
  before: PageContent;
  after: PageContent;
  text?: TextHistorySelection;
};

type RenameEdit = { kind: 'name'; label: string; before: string; after: string };
export type WorkEdit = PageEdit | RenameEdit;
export type HistoryDirection = 'undo' | 'redo';
export type WorkHistory = {
  past: WorkEdit[];
  future: WorkEdit[];
  group: { key: string; time: number } | null;
};

const HISTORY_LIMIT = 100;
const GROUP_WINDOW_MS = 500;

export function emptyHistory(): WorkHistory {
  return { past: [], future: [], group: null };
}

// Editor payloads are JSON. Object key order can change when the server serializes them.
export function sameContent(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => sameContent(value, right[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length &&
    keys.every((key) => sameContent(a[key], b[key]));
}

export function sameSelectionRange(a: TextSelection, b: TextSelection) {
  return a.anchor === b.anchor && a.focus === b.focus;
}

export function recordEdit(history: WorkHistory, edit: WorkEdit, groupKey: string | undefined, time: number): WorkHistory {
  if (sameContent(edit.before, edit.after)) return history;
  const last = history.past.at(-1);
  const group = groupKey ? { key: groupKey, time } : null;
  if (edit.kind === 'page' && last?.kind === 'page' && group &&
      history.group?.key === group.key && time - history.group.time <= GROUP_WINDOW_MS &&
      last.pageId === edit.pageId && (!edit.text ||
        (last.text && sameSelectionRange(last.text.after, edit.text.before)))) {
    const past = history.past.slice(0, -1);
    if (sameContent(last.before, edit.after)) return { past, future: [], group: null };
    const text = edit.text && last.text ? { ...edit.text, before: last.text.before } : edit.text;
    return { past: [...past, { ...edit, before: last.before, text }], future: [], group };
  }
  return { past: [...history.past, edit].slice(-HISTORY_LIMIT), future: [], group };
}

export function stepHistory(history: WorkHistory, direction: HistoryDirection) {
  const stack = direction === 'undo' ? history.past : history.future;
  const entry = stack.at(-1);
  if (!entry) return null;
  return {
    entry,
    history: {
      past: direction === 'undo' ? stack.slice(0, -1) : [...history.past, entry],
      future: direction === 'undo' ? [...history.future, entry] : stack.slice(0, -1),
      group: null,
    } satisfies WorkHistory,
  };
}

export function historyShortcut(event: KeyboardEvent): HistoryDirection | undefined {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !event.shiftKey) return 'redo';
}
