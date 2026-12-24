// The editor's global stylesheets, first — they used to be imported by
// main.tsx, which put them in front of the landing page too (WEB-1).
import './ui/styles.css';
import './canvas/canvas.css';
import { useEffect } from 'react';
import Shell from './ui/Shell';
import Canvas from './canvas/Canvas';
import { useEditor } from './engine/store';
import { useUI } from './ui/uiState';
import { getFigure, FIRST_RUN_SLUG } from './figures';
import { decodeShareFile } from './io/shareLink';
import { startAwsArt } from './assets/icons/awsArtUpgrade';
import { registerInterFont } from './style/interFont';
import { registerDocFonts } from './style/docFonts';

// the bundled Inter Display faces, before the first label is drawn (QUALITY-6)
void registerInterFont();
// a document's own fonts (a converted template's embedded faces), whenever a page that carries them is shown
registerDocFonts(useEditor.getState().doc);
useEditor.subscribe((s) => registerDocFonts(s.doc));

export default function App() {
  const loadDoc = useEditor((s) => s.loadDoc);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const rawHash = window.location.hash;
      const shared = await decodeShareFile(rawHash);
      if (cancelled) return;
      if (shared) {
        if (shared.pages.length > 1) useEditor.getState().loadFile(shared); else loadDoc(shared.pages[0].doc);
        return;
      }
      if (rawHash.startsWith('#d=') && rawHash.length > 3) {
        useUI.getState().notify('Share link could not be decoded — opened a blank page');
      }
      const d = getFigure(FIRST_RUN_SLUG);
      if (d) loadDoc(d);
    })();
    return () => { cancelled = true; };
  }, [loadDoc]);
  // the AWS artwork not in the main bundle, fetched once the first paint is done
  useEffect(() => { startAwsArt(); }, []);
  return <Shell><Canvas /></Shell>;
}
