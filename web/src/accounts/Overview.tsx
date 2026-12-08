import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { PageHeader } from '@/shared/components/common/PageHeader';
import { Panel } from '@/shared/components/common/Panel';
import { StatTiles } from '@/shared/components/common/StatTiles';
import { Button } from '@/shared/components/ui/button';
import { Segmented } from '@/shared/components/ui/segmented';
import { api, date, num } from '../api';
import { AccountCard } from './AccountCard';
import { creditSummary, filterAccounts, sites, type SiteFilter } from './model';
import { confirmAction } from '../ui/controls';
import type { Accounts } from './store';

const siteKeys: SiteFilter[] = ['all', 'workbuddy', 'workbuddy-ai'];

export function Heading({ store }: { store: Accounts }) {
  const { phase } = store.useSnapshot();
  return <PageHeader title="铃音" subtitle="WorkBuddy 账号、积分与活动 · 北京时间" actions={
    <Button variant="primary" size="sm" icon={<RefreshCw />} loading={phase === 'loading'} onClick={() => void store.reload()}>刷新总览</Button>
  } />;
}

export function Overview({ store }: { store: Accounts }) {
  const { accounts, credits, selected, phase, message } = store.useSnapshot();
  const [site, setSite] = useState<SiteFilter>('all');
  const [density, setDensity] = useState<'cards' | 'compact'>('cards');
  const [notice, setNotice] = useState('');
  const [exporting, setExporting] = useState(false);
  const visible = filterAccounts(accounts, site);
  const sum = creditSummary(visible, credits);

  async function exportSelected() {
    if (!selected.size) return;
    if (!(await confirmAction({ title: '导出账号', message: '导出含登录令牌的 JSON？它等同密码，请勿分享。', confirmLabel: '导出', danger: true }))) return;
    setExporting(true);
    try {
      const data = await api('export', null, { method: 'POST', body: { confirm: true, auth_indexes: [...selected] } });
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'suzune-accounts.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`已导出 ${data.accounts.length} 个账号`);
    } catch (e) { setNotice(e instanceof Error ? e.message : '导出失败'); }
    finally { setExporting(false); }
  }

  return <div className="overview-stack">
    <div className="overview-stats">
      <StatTiles ariaLabel="账号筛选" tiles={siteKeys.map(key => ({ key, label: sites[key], value: accounts.length || phase === 'ready' ? filterAccounts(accounts, key).length : undefined }))} selected={site} onSelect={setSite} />
      <Panel className="overview-balance">
        <div className="reading-label">已读取积分</div>
        <strong className="reading-value">{sum.count ? num.format(sum.balance) : '—'}</strong>
        <span className="reading-label">{sum.count} / {visible.length} 已读取{sum.truncated ? ' · 含部分数据' : ''}</span>
      </Panel>
    </div>
    <div className="overview-toolbar">
      <div className="overview-meta"><span>最近到期 <strong>{sum.expiry !== null ? date.format(new Date(sum.expiry)) : '—'}</strong></span><span role="status" className={phase === 'error' ? 'error' : 'panel-meta-status'}>{message}</span></div>
      <Segmented aria-label="视图密度" size="sm" options={[{ value: 'cards', label: '卡片' }, { value: 'compact', label: '紧凑' }]} value={density} onChange={setDensity} />
    </div>
    {selected.size > 0 && <div className="selection-bar">
      <span className="selection-count"><strong>{selected.size}</strong> 个账号已选中</span>
      <span className="selection-actions">
        <Button size="sm" variant="ghost" disabled={!visible.length} onClick={() => store.select(visible.map(a => a.auth_index), true)}>全选可见</Button>
        <Button size="sm" variant="ghost" onClick={() => { store.clear(); setNotice(''); }}>清除</Button>
        <Button size="sm" loading={exporting} onClick={() => void exportSelected()}>导出账号</Button>
      </span>
      <span className="selection-note" role="status">{notice}</span>
    </div>}
    <section className={`accounts ${density === 'compact' ? 'compact' : ''}`} aria-label="WorkBuddy 账号">
      {visible.map(a => <AccountCard key={a.auth_index} account={a} reading={credits.get(a.auth_index)} selected={selected.has(a.auth_index)} onSelect={checked => store.select([a.auth_index], checked)} />)}
      {visible.length === 0 && phase !== 'error' && <Panel><p className="muted">{phase === 'loading' ? '正在读取 WorkBuddy 账号…' : '没有匹配的账号。可在 OAuth 登录页添加 WorkBuddy。'}</p></Panel>}
    </section>
  </div>;
}
