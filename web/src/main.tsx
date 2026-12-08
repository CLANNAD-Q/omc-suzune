import { createRoot } from 'react-dom/client';
import { Heading, Overview } from './accounts/Overview';
import { createAccounts } from './accounts/store';
import { followAppearance } from './appearance';
import { bindLegacy } from './legacy/panels';
import { bindControls } from './ui/controls';
import './omc/omc.css';
import './legacy/legacy.css';
import './overview.css';

followAppearance();
bindControls();
const store = createAccounts();
createRoot(document.getElementById('page-heading')!).render(<Heading store={store} />);
const overview = document.getElementById('account-overview')!;
createRoot(overview).render(<Overview store={store} />);
overview.removeAttribute('aria-busy');
bindLegacy(store);
void store.reload();
