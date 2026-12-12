import { createRoot } from 'react-dom/client';
import { CSPProvider } from '@base-ui/react/csp-provider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/components/ui/tabs';
import { Heading, Overview } from './accounts/Overview';
import { UsagePanel } from './accounts/UsagePanel';
import { createAccounts } from './accounts/store';
import { followAppearance } from './appearance';
import { PoolPanel } from './pool/PoolPanel';
import { SettingsPanel } from './settings/SettingsPanel';
import { ConfirmProvider } from './ui/confirm';
import './omc/omc.css';
import './omc/patterns.css';
import './overview.css';

followAppearance();

const store = createAccounts();

const root = document.getElementById('app');
if (root) createRoot(root).render(
  <CSPProvider disableStyleElements>
    <ConfirmProvider>
      <Heading store={store} />
      <Tabs defaultValue="accounts" className="page-tabs">
        <TabsList aria-label="视图" activateOnFocus>
          <TabsTrigger value="accounts">账号</TabsTrigger>
          <TabsTrigger value="usage">用量</TabsTrigger>
          <TabsTrigger value="pool">账号池</TabsTrigger>
          <TabsTrigger value="settings">自动活动</TabsTrigger>
        </TabsList>
        <TabsContent keepMounted value="accounts"><Overview store={store} /></TabsContent>
        <TabsContent keepMounted value="usage"><UsagePanel store={store} /></TabsContent>
        <TabsContent keepMounted value="pool"><PoolPanel store={store} /></TabsContent>
        <TabsContent keepMounted value="settings"><SettingsPanel store={store} /></TabsContent>
      </Tabs>
    </ConfirmProvider>
  </CSPProvider>,
);
void store.reload();
const refreshVisibleUsage = () => {
  if (document.visibilityState === 'visible') store.refreshUsage();
};
document.addEventListener('visibilitychange', refreshVisibleUsage);
window.setInterval(refreshVisibleUsage, 60_000);
