import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import { Heading, Overview } from './accounts/Overview';
import { createAccounts } from './accounts/store';
import { followAppearance } from './appearance';
import { PoolPanel } from './pool/PoolPanel';
import { SettingsPanel } from './settings/SettingsPanel';
import { bindTabs } from './ui/tabs';
import './omc/omc.css';
import './legacy/legacy.css';
import './overview.css';

followAppearance();

const store = createAccounts();

function mount(id: string, node: ReactNode) {
  const container = document.getElementById(id);
  if (!container) return;
  container.replaceChildren();
  createRoot(container).render(node);
}

mount('page-heading', <Heading store={store} />);
mount('account-overview', <Overview store={store} />);
mount('panel-pool', <PoolPanel store={store} />);
mount('panel-settings', <SettingsPanel store={store} />);
document.getElementById('account-overview')?.removeAttribute('aria-busy');
bindTabs();
void store.reload();
