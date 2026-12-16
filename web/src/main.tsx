import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CSPProvider } from '@base-ui/react/csp-provider';
import { BarChart3, CalendarClock, Layers, Users } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/components/ui/tabs';
import { Heading, Overview } from './accounts/Overview';
import { UsagePanel } from './accounts/UsagePanel';
import { createAccounts } from './accounts/store';
import { followAppearance } from './appearance';
import { PoolPanel } from './pool/PoolPanel';
import { SettingsPanel } from './settings/SettingsPanel';
import { ConfirmProvider } from './ui/confirm';
import { usePreference } from './ui/usePreference';
import './omc/omc.css';
import './omc/patterns.css';
import './overview.css';

followAppearance();

const store = createAccounts();

function App() {
  const [tab, setTab] = usePreference('tab', ['accounts', 'usage', 'pool', 'settings'], 'sessionStorage');
  const [selectedUsageToken, setSelectedUsageToken] = useState(0);

  function openSelectedUsage() {
    setSelectedUsageToken(n => n + 1);
    setTab('usage');
  }

  return (
    <CSPProvider disableStyleElements>
      <ConfirmProvider>
        <Heading store={store} />
        <Tabs value={tab} onValueChange={value => { if (typeof value === 'string') setTab(value); }} className="page-tabs">
          <TabsList aria-label="视图" activateOnFocus>
            <TabsTrigger value="accounts"><Users className="size-3.5 shrink-0" aria-hidden="true" />账号</TabsTrigger>
            <TabsTrigger value="usage"><BarChart3 className="size-3.5 shrink-0" aria-hidden="true" />用量</TabsTrigger>
            <TabsTrigger value="pool"><Layers className="size-3.5 shrink-0" aria-hidden="true" />账号池</TabsTrigger>
            <TabsTrigger value="settings"><CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />自动活动</TabsTrigger>
          </TabsList>
          <TabsContent keepMounted value="accounts">
            <Overview store={store} onOpenPool={() => setTab('pool')} onOpenSelectedUsage={openSelectedUsage} />
          </TabsContent>
          <TabsContent keepMounted value="usage">
            <UsagePanel store={store} active={tab === 'usage'} selectedScopeToken={selectedUsageToken} />
          </TabsContent>
          <TabsContent keepMounted value="pool">
            <PoolPanel store={store} onOpenAccounts={() => setTab('accounts')} />
          </TabsContent>
          <TabsContent keepMounted value="settings">
            <SettingsPanel store={store} />
          </TabsContent>
        </Tabs>
      </ConfirmProvider>
    </CSPProvider>
  );
}

const root = document.getElementById('app');
if (root) createRoot(root).render(<App />);
void store.reload();
document.addEventListener('visibilitychange', store.visibilityChanged);
const syncWhenVisible = () => { if (!document.hidden) void store.syncOptions(); };
window.addEventListener('focus', syncWhenVisible);
window.setInterval(syncWhenVisible, 15_000);
