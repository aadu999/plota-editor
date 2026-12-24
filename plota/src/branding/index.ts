/**
 * Session branding — feature registration.
 *
 * Registers the Branding panel and its commands through `commandRegistry`, and
 * starts the bootstrap that keeps every document stamped. Everything else in
 * this folder is either pure (`model.ts`) or a single writer (`apply.ts`).
 *
 * See `model.ts` for the precedence rule; the short version is that the
 * session supplies the kicker, badge, title bar and logo, the document always
 * supplies its own name, and a document may claim any branded field for itself.
 */
import { createElement } from 'react';
import { registerCommands, registerPanel } from '../ui/commandRegistry.ts';
import { useUI } from '../ui/uiState.ts';
import BrandingPanel from './BrandingPanel.tsx';
import { applyBrandingEverywhere, startBranding } from './apply-session.ts';
import { branding, resetBranding, setBranding } from './session.ts';
import { pickLogoForCanvas, pickSessionLogo } from './canvasLogo.ts';

let ready = false;

const showPanel = (): void => {
  const u = useUI.getState();
  if (!u.leftOpen) u.toggleLeft();
  u.setLeftTab('branding' as never);
};

export function initBrandingFeatures(): void {
  if (ready) return;
  ready = true;

  const panel = {
    id: 'branding', title: 'Branding', side: 'left' as const, order: 18, icon: 'ai' as const,
    render: () => createElement(BrandingPanel),
  };
  registerPanel(panel);
  // the Shell may mount after us; re-register on the next tick so the tab
  // appears whichever order the effects fire in
  if (typeof setTimeout === 'function') setTimeout(() => registerPanel(panel), 0);

  registerCommands([
    { id: 'branding.show', title: 'Branding: kicker, badge and logo for every diagram',
      group: 'Branding', icon: 'ai',
      keywords: 'brand branding logo kicker badge banner identity house style session',
      run: showPanel },
    { id: 'branding.toggle', title: 'Branding: apply the session profile',
      group: 'Branding',
      keywords: 'brand branding enable disable session',
      run: () => {
        const on = !branding().enabled;
        setBranding({ enabled: on });
        useUI.getState().notify(on ? 'Session branding on.' : 'Session branding off.');
      } },
    { id: 'branding.restamp', title: 'Branding: restamp every page',
      group: 'Branding',
      keywords: 'brand branding apply pages restamp',
      run: () => {
        const n = applyBrandingEverywhere();
        useUI.getState().notify(n ? 'Branding applied to every page.' : 'Every page already matches.');
      } },
    { id: 'logo.canvas.add', title: 'Add a logo to the canvas', group: 'Branding', icon: 'upload',
      keywords: 'logo image picture svg png brand mark place insert canvas',
      run: () => {
        void pickLogoForCanvas().then((id) => {
          if (id) useUI.getState().notify('Logo placed — it resizes and connects like any shape.');
        }).catch((e: unknown) => useUI.getState().notify(`Could not add that logo: ${String(e)}`));
      } },
    { id: 'logo.session.set', title: 'Branding: upload the session logo', group: 'Branding', icon: 'upload',
      keywords: 'logo upload svg png brand banner every diagram',
      run: () => {
        void pickSessionLogo().then((logo) => {
          if (logo) useUI.getState().notify('Session logo set — every diagram picks it up.');
        }).catch((e: unknown) => useUI.getState().notify(`Could not read that logo: ${String(e)}`));
      } },
    { id: 'branding.reset', title: 'Branding: reset the session profile',
      group: 'Branding',
      keywords: 'brand branding reset clear',
      run: () => { resetBranding(); useUI.getState().notify('Session branding reset.'); } },
  ]);

  startBranding();
}
