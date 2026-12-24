/**
 * Slim page bar under the menu bar: one pill per page (click to switch,
 * double-click to rename, right-click for the page menu, × to delete) and a
 * trailing `+ Page` pill.
 */
import type { JSX } from 'react';
import { useUI } from './uiState';
import { useEditor } from '../engine/store';
import { Icon } from './icons';
import { useContextMenu } from './ContextMenu';
import { isDeck } from '../present/templateKit';
import { openLayoutPicker } from '../present/slideLayoutActions';

export default function PageStrip(): JSX.Element {
  const pages = useEditor((s) => s.pages);
  const activePageId = useEditor((s) => s.activePageId);
  const switchPage = useEditor((s) => s.switchPage);
  const addPage = useEditor((s) => s.addPage);
  const renamePage = useEditor((s) => s.renamePage);
  const deletePage = useEditor((s) => s.deletePage);
  const confirm = useUI((s) => s.confirm);
  const prompt = useUI((s) => s.prompt);
  const notify = useUI((s) => s.notify);
  const menu = useContextMenu();
  const deck = useEditor((s) => isDeck({ meta: s.fileMeta }));

  const renamePageById = async (targetId: string) => {
    if (targetId !== activePageId) switchPage(targetId);
    const target = pages.find((p) => p.id === targetId);
    const val = await prompt('Rename page', 'Choose a name for this page.', target?.name ?? 'Page');
    if (val?.trim()) renamePage(val);
  };

  const removePageById = async (targetId: string) => {
    if (pages.length <= 1) return;
    if (targetId !== activePageId) switchPage(targetId);
    const target = pages.find((p) => p.id === targetId);
    const hasContent = target && (Object.keys(target.doc.nodes).length > 0 || (target.doc.notes?.length ?? 0) > 0);
    if (hasContent) {
      const ok = await confirm('Delete page', `Delete “${target.name}” and its ${Object.keys(target.doc.nodes).length} shape(s)?`, 'Delete page');
      if (!ok) return;
    }
    deletePage();
    notify('Page deleted');
  };

  return (
    <nav className="page-strip" aria-label="Document pages">
      <div className="pg-tabs">
        {pages.map((p, i) => {
          const active = p.id === activePageId;
          return (
            <div key={p.id} className={'pg-pill' + (active ? ' active' : '')}>
              <button
                type="button"
                className="pg-tab"
                aria-current={active ? 'page' : undefined}
                title={`${i + 1}. ${p.name} — double-click to rename, right-click for options`}
                onClick={() => switchPage(p.id)}
                onDoubleClick={() => { void renamePageById(p.id); }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  menu.openFor('page', e.clientX, e.clientY, { page: { id: p.id, name: p.name, index: i } });
                }}
              >
                <span className="pg-idx">{i + 1}</span>
                <span className="pg-name">{p.name}</span>
              </button>
              {pages.length > 1 ? (
                <button
                  type="button"
                  className="pg-x"
                  aria-label={`Delete ${p.name}`}
                  title={`Delete ${p.name}`}
                  onClick={(e) => { e.stopPropagation(); void removePageById(p.id); }}
                >
                  ×
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="pg-add"
        aria-label={deck ? 'Add slide' : 'Add page'}
        title={deck ? 'Add a slide after this one: pick its layout' : 'Add a new page to this document'}
        data-testid="page-add"
        onClick={() => { if (deck) openLayoutPicker('add'); else { addPage(); notify('New page added'); } }}
      >
        <Icon name="plus" size={11} />
        <span>{deck ? 'Slide' : 'Page'}</span>
      </button>
    </nav>
  );
}
