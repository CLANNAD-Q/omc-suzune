import { nextTabIndex } from './state.js';

/** Wires the static tab strip in index.html to the panel sections. No panel content is owned here. */
export function bindTabs() {
  /** @returns {HTMLElement[]} */
  const tabs = () => Array.from(document.querySelectorAll('[role=tab]'), node => /** @type {HTMLElement} */ (node));
  /** @returns {HTMLElement[]} */
  const panels = () => Array.from(document.querySelectorAll('.tab-panel'), node => /** @type {HTMLElement} */ (node));

  /** @param {string} name */
  function show(name) {
    for (const tab of tabs()) {
      const active = tab.dataset.panel === name;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels()) panel.hidden = panel.id !== `panel-${name}`;
  }

  for (const tab of tabs()) {
    tab.onclick = () => { if (tab.dataset.panel) show(tab.dataset.panel); };
    tab.onkeydown = event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const all = tabs();
      const next = all[nextTabIndex(all.indexOf(tab), all.length, event.key)];
      event.preventDefault();
      next.focus();
      if (next.dataset.panel) show(next.dataset.panel);
    };
  }
  return { show };
}
