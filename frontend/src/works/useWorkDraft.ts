import { useCallback, useRef, useState } from 'react';
import {
  emptyHistory, recordEdit, sameContent, stepHistory,
  type HistoryDirection, type PageContent, type TextHistorySelection, type WorkHistory,
} from './work-history';

type PageDraft = { current: PageContent; saved: PageContent };
type WorkDraft = {
  pages: ReadonlyMap<string, PageDraft>;
  name: string;
  savedName: string;
  history: WorkHistory;
};

export function useWorkDraft() {
  const [draft, setDraft] = useState<WorkDraft>(() => ({
    name: '', savedName: '', pages: new Map(), history: emptyHistory(),
  }));
  const current = useRef(draft);
  const update = useCallback((change: (previous: WorkDraft) => WorkDraft) => {
    const next = change(current.current);
    if (next === current.current) return;
    current.current = next;
    setDraft(next);
  }, []);

  const loadPage = useCallback((pageId: string, content: PageContent) => {
    update((previous) => {
      if (previous.pages.has(pageId)) return previous;
      const pages = new Map(previous.pages);
      pages.set(pageId, { current: content, saved: content });
      return { ...previous, pages };
    });
  }, [update]);

  function commitPage(pageId: string, content: PageContent, options: {
    label: string; nodeId?: string; text?: TextHistorySelection; group?: string;
  }) {
    update((previous) => {
      const page = previous.pages.get(pageId);
      if (!page) return previous;
      const { group, ...entry } = options;
      const history = recordEdit(previous.history, {
        ...entry, kind: 'page', pageId, before: page.current, after: content,
      }, group, performance.now());
      if (history === previous.history) return previous;
      const pages = new Map(previous.pages);
      pages.set(pageId, { ...page, current: content });
      return { ...previous, pages, history };
    });
  }

  function rename(name: string) {
    update((previous) => {
      const history = recordEdit(previous.history, {
        kind: 'name', label: '重命名作品', before: previous.name, after: name,
      }, undefined, performance.now());
      return history === previous.history ? previous : { ...previous, name, history };
    });
  }

  function step(direction: HistoryDirection) {
    const result = stepHistory(current.current.history, direction);
    if (!result) return;
    const { entry, history } = result;
    const side = direction === 'undo' ? 'before' : 'after';
    update((previous) => {
      if (entry.kind === 'name') return { ...previous, name: entry[side], history };
      const page = previous.pages.get(entry.pageId)!;
      const pages = new Map(previous.pages);
      pages.set(entry.pageId, { ...page, current: entry[side] });
      return { ...previous, pages, history };
    });
    return entry;
  }

  function closeGroup() {
    update((previous) => previous.history.group
      ? { ...previous, history: { ...previous.history, group: null } }
      : previous);
  }

  function acknowledgePage(pageId: string, saved: PageContent) {
    update((previous) => {
      const page = previous.pages.get(pageId)!;
      const pages = new Map(previous.pages);
      pages.set(pageId, { ...page, saved });
      return { ...previous, pages };
    });
  }

  const dirty = draft.name !== draft.savedName ||
    Array.from(draft.pages.values()).some(({ current, saved }) => !sameContent(current, saved));
  return { draft, current, dirty, update, loadPage, commitPage, rename, step, closeGroup, acknowledgePage };
}
