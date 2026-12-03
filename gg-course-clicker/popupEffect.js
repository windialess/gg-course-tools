import { postLessonKind } from './matcher.js';

/**
 * Read-only tab snapshot comparison. Never stores or returns any URL string.
 * New tab, or navigation of a previous tab, is evidence that a click had an effect;
 * it is NOT proof that a course started or completed.
 */
export function detectTabEffect(before, after, listTabId) {
  const related = tab => {
    try {
      const url = new URL(tab.pendingUrl || tab.url);
      return ['edu.gg.go.kr', 'study.hunet.co.kr', 'smartlearning.hunet.co.kr'].includes(url.hostname) && url.protocol === 'https:';
    } catch { return false; }
  };
  const previous = new Map(before.map(t => [t.id, t]));
  for (const tab of after) {
    if (tab.id === listTabId || /^chrome-extension:/i.test(tab.url || '')) continue;
    if (postLessonKind(tab.pendingUrl || tab.url)) continue;
    const old = previous.get(tab.id);
    if (!old && (related(tab) || tab.openerTabId === listTabId)) return { changed: true, kind: 'new_tab' };
    if (!old || (!related(old) && !related(tab))) continue;
    // Loading a new URL in an already open popup can reuse its tab id.
    if (old.url && tab.url && old.url !== tab.url) {
      return { changed: true, kind: 'existing_tab_navigated' };
    }
    if (old.title && tab.title && old.title !== tab.title) {
      return { changed: true, kind: 'existing_tab_title_changed' };
    }
  }
  return { changed: false, kind: 'none' };
}
