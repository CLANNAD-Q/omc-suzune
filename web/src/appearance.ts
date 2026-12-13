// Read presentation only, never credentials or storage. OMC v0.4.22 provides a themed
// same-origin shell between the plugin and the console document.
const MODES = new Map([['light', 'light'], ['white', 'light'], ['dark', 'dark']]);
const APPEARANCE = new Set([
  '--font-ui', '--font-mono', '--bg', '--surface', '--canvas', '--elevated', '--fg', '--fg-2', '--muted', '--meta',
  '--border', '--border-soft', '--primary', '--primary-hover', '--primary-active', '--primary-on',
  '--accent', '--accent-hover', '--accent-active', '--accent-on', '--success', '--warn', '--danger', '--hover',
  '--hover-inset', '--thumb-bg', '--knob-bg', '--select-surface', '--shade', '--edge-share', '--lift-share', '--fine-share',
  '--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-track',
]);

export function followAppearance() {
  const root = document.documentElement;
  const parents: HTMLElement[] = [];
  try {
    let frame: Window = window;
    while (frame.parent !== frame && parents.length < 8) {
      frame = frame.parent;
      const element = frame.document.documentElement;
      if (element) parents.push(element);
    }
  } catch { /* Cross-origin host: use standalone defaults. */ }
  const media = matchMedia('(prefers-color-scheme: dark)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const modeAt = (el: HTMLElement) => MODES.get(el.dataset.themeMode ?? '') ?? MODES.get(el.dataset.theme ?? '');
  const faces = new Set<FontFace>();
  function sync() {
    const console = parents.find(el => el.ownerDocument.defaultView?.getComputedStyle(el).getPropertyValue('--font-ui').trim());
    const mode = (console && modeAt(console)) ?? parents.map(modeAt).find(Boolean) ?? (media.matches ? 'dark' : 'light');
    root.dataset.themeMode = mode;
    root.dataset.theme = mode;
    root.dataset.reducedMotion = String(console?.dataset.reducedMotion === 'true' || reduced.matches);
    if (console?.dataset.fontPlatform) root.dataset.fontPlatform = console.dataset.fontPlatform;
    else if (/Win/.test(navigator.platform)) root.dataset.fontPlatform = 'windows';
    const style = console?.ownerDocument.defaultView?.getComputedStyle(console);
    for (const name of APPEARANCE) {
      const value = style?.getPropertyValue(name).trim();
      if (value) root.style.setProperty(name, value);
      else root.style.removeProperty(name);
    }
    const current = new Set<FontFace>();
    console?.ownerDocument.fonts.forEach(face => {
      // Runtime-installed faces can be shared. CSS-connected faces stay in the host's document.
      try {
        if (!faces.has(face)) document.fonts.add(face);
        current.add(face);
      } catch { /* Fall back through the host font stack. */ }
    });
    for (const face of faces) if (!current.has(face)) document.fonts.delete(face);
    faces.clear();
    for (const face of current) faces.add(face);
  }
  const observer = new MutationObserver(sync);
  for (const el of parents) {
    observer.observe(el, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-theme-mode', 'data-font-platform', 'data-reduced-motion'] });
    el.ownerDocument.fonts.addEventListener('loadingdone', sync);
  }
  media.addEventListener('change', sync);
  reduced.addEventListener('change', sync);
  sync();
  return () => {
    observer.disconnect();
    for (const el of parents) el.ownerDocument.fonts.removeEventListener('loadingdone', sync);
    media.removeEventListener('change', sync);
    reduced.removeEventListener('change', sync);
    for (const face of faces) document.fonts.delete(face);
  };
}
