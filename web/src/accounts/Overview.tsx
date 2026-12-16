import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { EmptyState } from '@/shared/components/common/EmptyState';
import { PageHeader } from '@/shared/components/common/PageHeader';
import { Panel } from '@/shared/components/common/Panel';
import { SelectionBar } from '@/shared/components/common/SelectionBar';
import { StatTiles } from '@/shared/components/common/StatTiles';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import { Select } from '@/shared/components/ui/select';
import { Segmented } from '@/shared/components/ui/segmented';
import { api, APIError, beijingDay, date, num } from '../api';
import { AccountCard } from './AccountCard';
import { accountStatus, canReadCredits, creditExpiry, creditSummary, filterAccounts, hasUnknownBalance, sites, uniqueAccounts, usagePeriods } from './model';
import { useConfirmAction } from '../ui/confirm';
import { usePreference } from '../ui/usePreference';
import { billingKey, type Accounts } from './store';

const siteKeys = ['all', 'workbuddy', 'workbuddy-ai'] as const;
const exportLimit = 100;

function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value: string | number) {
  let cell = String(value);
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(cell)) cell = "'" + cell;
  return `"${cell.replaceAll('"', '""')}"`;
}

export function Heading({ store }: { store: Accounts }) {
  const { phase } = store.useSnapshot();
  return <PageHeader title="铃音" subtitle="WorkBuddy 账号、积分与活动 · 北京时间" actions={
    <Button variant="primary" size="sm" icon={<RefreshCw />} loading={phase === 'loading'} onClick={() => void store.reload(true)}>刷新总览</Button>
  } />;
}

type OverviewProps = {
  store: Accounts;
  onOpenPool?: () => void;
  onOpenSelectedUsage?: () => void;
};

export function Overview({ store, onOpenPool, onOpenSelectedUsage }: OverviewProps) {
  const confirmAction = useConfirmAction();
  const { accounts, credits, usage, selected, phase, message, options } = store.useSnapshot();
  const [site, setSite] = usePreference('accounts.site', siteKeys);
  const [density, setDensity] = usePreference('accounts.density', ['compact', 'cards']);
  const [detailDays, setDetailDays] = usePreference('accounts.days', usagePeriods);
  const [notice, setNotice] = useState('');
  const [exporting, setExporting] = useState(false);
  const [order, setOrder] = usePreference('accounts.order', ['name', 'expiry']);
  const [search, setSearch] = useState('');
  const now = Date.now();
  const regional = filterAccounts(accounts, site);
  const healthFilters = [
    { key: 'disabled', label: '已停用', match: (a: typeof accounts[number]) => Boolean(a.disabled) },
    { key: 'expired', label: '登录过期', match: (a: typeof accounts[number]) => Boolean(a.expired) },
    { key: 'frozen', label: '已限制', match: (a: typeof accounts[number]) => Boolean(a.frozen) },
    { key: 'unavailable', label: '暂不可用', match: (a: typeof accounts[number]) => Boolean(a.unavailable) },
    { key: 'error', label: '积分读取失败', match: (a: typeof accounts[number]) => Boolean(credits.get(a.auth_index)?.error) },
    { key: 'due', label: '7 天内到期', match: (a: typeof accounts[number]) => creditExpiry(credits.get(a.auth_index)?.last?.data, now).soon > 0 },
  ];
  const [health, setHealth] = usePreference('accounts.health', ['all', ...healthFilters.map(filter => filter.key)]);
  const query = search.trim().toLowerCase();
  const matchesHealth = healthFilters.find(filter => filter.key === health)?.match;
  const visible = regional.filter(a => (!matchesHealth || matchesHealth(a)) && a.label.toLowerCase().includes(query));
  if (order === 'expiry') {
    const byExpiry = new Map(visible.map(a => [a.auth_index, creditExpiry(credits.get(a.auth_index)?.last?.data, now).next]));
    visible.sort((a, b) => (byExpiry.get(a.auth_index) ?? Infinity) - (byExpiry.get(b.auth_index) ?? Infinity) || a.label.localeCompare(b.label, 'zh-CN'));
  }
  const sum = creditSummary(visible, credits, now);
  const today = beijingDay.format(now);
  const todayGranted = uniqueAccounts(visible.filter(canReadCredits)).reduce((total, account) => {
    const grants = credits.get(account.auth_index)?.last?.data.grants ?? [];
    return total + grants.reduce((amount, grant) => beijingDay.format(new Date(grant.at)) === today ? amount + grant.amount : amount, 0);
  }, 0);

  function exportReport() {
    const header = ['账号', '地区', '状态', '已读取积分', '7 天内到期积分', '最近到期（北京时间）', '积分读取时间（北京时间）', '数据备注'];
    const rows = visible.map(a => {
      const reading = credits.get(a.auth_index);
      const snapshot = reading?.last;
      const { soon, next } = creditExpiry(snapshot?.data, now);
      const unknownBalance = hasUnknownBalance(snapshot?.data);
      const region = a.site === 'workbuddy' || a.site === 'workbuddy-ai' ? sites[a.site] : '地区未知';
      const notes = [
        reading?.error ? snapshot ? '刷新失败，沿用上次余额' : '读取失败' : '',
        unknownBalance ? '余额未知' : snapshot?.data.truncated ? '部分数据' : '',
      ];
      return [a.label, region, accountStatus(a)[0], snapshot && !unknownBalance ? snapshot.data.balance : '', snapshot && !unknownBalance ? soon : '', Number.isFinite(next) ? date.format(next) : '', snapshot ? date.format(snapshot.at) : '', notes.filter(Boolean).join('、')];
    });
    download('suzune-credit-report.csv', '\uFEFF' + [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  }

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
      const body = indexes.length ? { confirm: true, auth_indexes: indexes } : { confirm: true };
      let data;
      try {
        data = await api('export', null, { method: 'POST', body });
      } catch (e) {
        if (!(e instanceof APIError) || e.status !== 409 || !e.data?.missing || !e.data.available) throw e;
        if (!(await confirmAction({
          title: '部分选中账号无法备份',
          message: `${e.data.missing} 个账号已不存在或凭证不可读。要下载其余 ${e.data.available} 个账号的备份吗？`,
          confirmLabel: '下载部分备份',
          danger: true,
        }))) return;
        data = await api('export', null, { method: 'POST', body: { ...body, allow_partial: true } });
      }
      download('suzune-accounts.json', JSON.stringify(data, null, 2), 'application/json');
      setNotice(`已导出 ${data.accounts.length} 个账号${data.missing ? ` · 缺少 ${data.missing} 个` : ''}`);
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
    setNotice(unselected.length > add.length ? `已选择前 ${exportLimit} 个账号；一次��多 ${exportLimit} 个` : '');
  }

  return <div className="overview-stack">
    <div className="overview-stats">
      <StatTiles ariaLabel="账号筛选" tiles={siteKeys.map(key => ({ key, label: sites[key], value: accounts.length || phase === 'ready' ? filterAccounts(accounts, key).length : undefined }))} selected={site} onSelect={setSite} />
      <Panel className="overview-balance">
        <div className="balance-hero-top">
          <span className="reading-label">已读取积分</span>
          <span className="balance-pill">{sum.count} / {sum.eligible} 已读取</span>
        </div>
        <div className="balance-main-row">
          <strong className="reading-value">{sum.count ? num.format(sum.balance) : '—'}</strong>
          <div className="balance-metrics">
            {sum.count > 0 && <span className="reading-label balance-pill">7 天内到期 <strong>{num.format(sum.soon)}</strong> 积分</span>}
            {todayGranted > 0 && <span className="reading-label balance-pill">今日入账 <strong>{num.format(todayGranted)}</strong> 积分</span>}
            {sum.truncated && <span className="reading-label balance-pill">含部分数据</span>}
            {sum.stale > 0 && <span className="reading-label balance-pill">{sum.stale} 个沿用上次余额</span>}
          </div>
        </div>
        {sum.eligible > 0 && <progress className="balance-meter" aria-label="积分读取进度" max={sum.eligible} value={sum.count} />}
      </Panel>
    </div>
    <Panel className="account-workspace-panel">
      <div className="workspace-toolbar">
        <div className="overview-command-top">
          <Toolbar className="account-filters">
            <label className="account-filter">搜索账号 <Input className="account-search" type="search" size="sm" value={search} onChange={e => setSearch(e.target.value)} /></label>
            <div className="account-filter"><span id="account-order-label">排序</span><Select aria-labelledby="account-order-label" size="sm" value={order} onChange={setOrder} options={[
              { value: 'name', label: '账号名称' }, { value: 'expiry', label: '最近到期' },
            ]} /></div>
            <div className="account-filter"><span id="account-health-label">账号健康</span><Select aria-labelledby="account-health-label" size="sm" value={health} onChange={setHealth} options={[
              { value: 'all', label: '全部状态' },
              ...healthFilters.map(({ key, label, match }) => ({ value: key, label: `${label}（${regional.filter(match).length}）` })),
            ]} /></div>
          </Toolbar>
          <div className="overview-command-actions">
            {selected.size === 0 && visible.length > 0 && <Button size="sm" variant="ghost" onClick={selectVisible}>全选可见</Button>}
            {selected.size === 0 && <Button size="sm" variant="secondary" loading={exporting} disabled={!accounts.length} onClick={() => void exportSelected()}>导出全部</Button>}
            <Button size="sm" variant="secondary" disabled={!visible.length} onClick={exportReport}>导出积分报表</Button>
            <Segmented aria-label="视图密度" size="sm" options={[{ value: 'cards', label: '卡片' }, { value: 'compact', label: '紧凑' }]} value={density} onChange={setDensity} />
          </div>
        </div>
        <div className="overview-command-meta">
          <div className="overview-meta">
            <span>最近到期 <strong>{sum.expiry !== null ? date.format(new Date(sum.expiry)) : '—'}</strong></span>
            {selected.size === 0 && notice && <span className="text-caption text-muted-foreground" role="status">{notice}</span>}
          </div>
          <span role="status" className={phase === 'error' ? 'text-caption text-danger' : 'text-caption text-muted-foreground'}>{message}</span>
        </div>
      </div>
      <section className={`accounts ${density === 'compact' ? 'compact' : ''}`} aria-label="WorkBuddy 账号">
        {visible.map(a => <AccountCard key={a.auth_index} account={a} reading={credits.get(a.auth_index)} usage={usage.get(billingKey(a))}
          autoTodayUsage={options.auto_today_usage} days={detailDays} onDaysChange={setDetailDays} selected={selected.has(a.auth_index)}
          onSelect={checked => store.select([a.auth_index], checked)} onAccountChange={() => void store.reload()} />)}
        {visible.length === 0 && phase !== 'error' && <div className="workspace-empty">{phase === 'loading'
          ? <p className="text-muted-foreground">正在读取 WorkBuddy 账号…</p>
          : <EmptyState size="compact" title="没有匹配的账号" description="可在 OAuth 登录页添加 WorkBuddy。" />}</div>}
      </section>
    </Panel>
    {selected.size > 0 && <SelectionBar label="已选账号" summary={<><strong>{selected.size}</strong> 个账号已选中</>} note={notice || undefined} clearLabel="清除" onClear={() => { store.clear(); setNotice(''); }} selection={<Button size="sm" variant="ghost" disabled={!visible.length || selected.size >= exportLimit} onClick={selectVisible}>全选可见</Button>}>
      {onOpenSelectedUsage && <Button size="sm" variant="secondary" onClick={onOpenSelectedUsage}>查所选用量</Button>}
      {onOpenPool && <Button size="sm" variant="secondary" onClick={onOpenPool}>前往批量操作</Button>}
      <Button size="sm" loading={exporting} onClick={() => void exportSelected()}>导出选中</Button>
    </SelectionBar>}
  </div>;
}
