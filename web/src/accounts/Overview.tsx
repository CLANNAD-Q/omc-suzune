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
const exportLimit = 100;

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
    const indexes = [...selected];
    if (indexes.length > exportLimit) {
      setNotice(`一次最多导出 ${exportLimit} 个账号；当前选中 ${indexes.length} 个，请减少选择`);
      return;
    }
    const target = indexes.length ? `选中的 ${indexes.length} 个账号` : '全部 WorkBuddy 账号';
    if (!(await confirmAction({
      title: indexes.length ? '导出选中账号' : '导出全部账号',
      message: `导出${target}？JSON 含登录令牌，等同密码，请勿分享。`,
      confirmLabel: '导出',
      danger: true,
    }))) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setExporting(true);
    setNotice('');
    try {
      const data = await api('export', null, { method: 'POST', body: indexes.length ? { confirm: true, auth_indexes: indexes } : { confirm: true } });
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'suzune-accounts.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`已导出 ${data.accounts.length} 个账号`);
    } catch (e) { setNotice(e instanceof Error ? e.message : '导出失败'); }
    finally {
      setExporting(false);
      if (trigger?.isConnected) requestAnimationFrame(() => trigger.focus());
    }
  }

  function selectVisible() {
    const unselected = visible.map(a => a.auth_index).filter(key => !selected.has(key));
    if (!unselected.length) return;
    const remaining = exportLimit - selected.size;
    if (remaining <= 0) {
      setNotice(`一次最多选择 ${exportLimit} 个账号`);
      return;
    }
    const add = unselected.slice(0, remaining);
    store.select(add, true);
    setNotice(unselected.length > add.length ? `已选择前 ${exportLimit} 个账号；一次最多 ${exportLimit} 个` : '');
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
      <span className="overview-actions">
        {selected.size === 0 && notice && <span className="panel-meta-status" role="status">{notice}</span>}
        {selected.size === 0 && <Button size="sm" variant="secondary" loading={exporting} disabled={!accounts.length} onClick={() => void exportSelected()}>导出全部</Button>}
        <Segmented aria-label="视图密度" size="sm" options={[{ value: 'cards', label: '卡片' }, { value: 'compact', label: '紧凑' }]} value={density} onChange={setDensity} />
      </span>
    </div>
    {selected.size > 0 && <div className="selection-bar">
      <span className="selection-count"><strong>{selected.size}</strong> 个账号已选中</span>
      <span className="selection-actions">
        <Button size="sm" variant="ghost" disabled={!visible.length || selected.size >= exportLimit} onClick={selectVisible}>全选可见</Button>
        <Button size="sm" variant="ghost" onClick={() => { store.clear(); setNotice(''); }}>清除</Button>
        <Button size="sm" loading={exporting} onClick={() => void exportSelected()}>导出选中</Button>
      </span>
      <span className="selection-note" role="status">{notice}</span>
    </div>}
    <section className={`accounts ${density === 'compact' ? 'compact' : ''}`} aria-label="WorkBuddy 账号">
      {visible.map(a => <AccountCard key={a.auth_index} account={a} reading={credits.get(a.auth_index)} selected={selected.has(a.auth_index)} onSelect={checked => store.select([a.auth_index], checked)} onUnfrozen={() => void store.reload()} />)}
      {visible.length === 0 && phase !== 'error' && <Panel><p className="muted">{phase === 'loading' ? '正在读取 WorkBuddy 账号…' : '没有匹配的账号。可在 OAuth 登录页添加 WorkBuddy。'}</p></Panel>}
    </section>
  </div>;
}
