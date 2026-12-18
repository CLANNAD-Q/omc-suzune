import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { EmptyState } from '@/shared/components/common/EmptyState';
import { PageHeader } from '@/shared/components/common/PageHeader';
import { Panel } from '@/shared/components/common/Panel';
import { SelectionBar } from '@/shared/components/common/SelectionBar';
import { StatusLabel, type StatusTone } from '@/shared/components/common/StatusLabel';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import { Select } from '@/shared/components/ui/select';
import { Segmented } from '@/shared/components/ui/segmented';
import { api, APIError, beijingDay, date, num } from '../api';
import { AccountCard } from './AccountCard';
import { accountStatus, canReadCredits, creditExpiry, creditSummary, filterAccounts, hasUnknownBalance, sites, uniqueAccounts, usagePeriods } from './model';
import { useConfirmAction } from '../ui/confirm';
import { encryptBackup } from '../pool/backup';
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
  const { phase, options, debug, warning, syncingFailed, paused } = store.useSnapshot();
  const [expanded, setExpanded] = useState(false);
  const [checking, setChecking] = useState(false);
  async function check() {
    setChecking(true);
    await store.syncOptions();
    setChecking(false);
  }
  const flag = (value: boolean) => value ? '开启' : '关闭';
  const settings = [
    ['自动读取积分', flag(options.auto_credits)], ['自动读取今日用量', flag(options.auto_today_usage)],
    ['用量刷新间隔', options.usage_refresh_minutes + ' 分钟'], ['积分缓存时间', options.credit_cache_seconds + ' 秒'],
    ['上游请求间隔', options.upstream_gap_seconds + ' 秒'], ['历史账本保留天数', options.history_days + ' 天'],
    ['调试日志', debug === undefined ? '待确认' : flag(debug)],
  ];
  return <>
    <PageHeader title="仪表盘" actions={<>
      <Button variant="secondary" size="sm" aria-expanded={expanded} onClick={() => {
        if (!expanded) void check();
        setExpanded(!expanded);
      }}>生效配置</Button>
      <Button variant="primary" size="sm" icon={<RefreshCw />} loading={phase === 'loading' && !paused} onClick={() => void store.reload(true)}>刷新总览</Button>
    </>} />
    {warning && <p role="alert" className="config-warning text-caption text-danger">{warning}</p>}
    {syncingFailed && <p role="alert" className="config-warning text-caption text-danger">配置同步失败，当前显示上次读取的参数。</p>}
    {expanded && <Panel className="config-panel" title={<h2>当前生效配置</h2>}
      extra={<Button size="sm" variant="ghost" loading={checking} onClick={() => void check()}>刷新配置</Button>}>
      <dl className="config-grid">{settings.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <p className="text-caption text-muted-foreground">在 Oh My CPA 的「配置铃音」中修改。页面可见时每 15 秒同步一次。</p>
    </Panel>}
    {paused && <p className="config-warning text-caption">本页已暂停自动读取。<Button size="sm" variant="ghost" onClick={() => store.pause(false)}>继续自动读取</Button></p>}
  </>;
}

type OverviewProps = {
  store: Accounts;
  onOpenPool?: () => void;
  onOpenSelectedUsage?: () => void;
};

export function Overview({ store, onOpenPool, onOpenSelectedUsage }: OverviewProps) {
  const confirmAction = useConfirmAction();
  const { accounts, credits, usage, selected, phase, message, options, paused } = store.useSnapshot();
  const [site, setSite] = usePreference('accounts.site', siteKeys);
  const [density, setDensity] = usePreference('accounts.density', ['compact', 'cards']);
  const [detailDays, setDetailDays] = usePreference('accounts.days', usagePeriods);
  const [notice, setNotice] = useState('');
  const [exporting, setExporting] = useState(false);
  const [order, setOrder] = usePreference('accounts.order', ['name', 'expiry']);
  const [search, setSearch] = useState('');
  const [today, setToday] = useState(() => beijingDay.format(Date.now()));
  useEffect(() => {
    const midnight = Date.parse(today + 'T00:00:00+08:00') + 86_400_000;
    const timer = window.setTimeout(() => setToday(beijingDay.format(Date.now())), Math.max(0, midnight - Date.now()));
    return () => window.clearTimeout(timer);
  }, [today]);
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
  let todayGranted = 0;
  let partialGrants = phase !== 'ready';
  let knownGrants = false;
  for (const account of uniqueAccounts(visible.filter(canReadCredits))) {
    const reading = credits.get(account.auth_index);
    const snapshot = reading?.last;
    if (!snapshot || beijingDay.format(snapshot.at) !== today || snapshot.data.grants === undefined) {
      partialGrants = true;
      continue;
    }
    const data = snapshot.data;
    if (account.frozen || reading?.error || data.restricted || data.truncated || data.unknown || data.grants_partial) partialGrants = true;
    else knownGrants = true;
    for (const grant of data.grants ?? []) {
      const at = Date.parse(grant.at);
      if (!Number.isFinite(at) || !Number.isFinite(grant.amount)) partialGrants = true;
      else if (beijingDay.format(at) === today) {
        todayGranted += grant.amount;
        knownGrants = true;
      }
    }
  }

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
    let password = '';
    if (!(await confirmAction({
      title: indexes.length ? '导出选中账号' : '导出全部账号',
      message: `导出${target}？备份含登录令牌，默认以明文 JSON 保存，请勿分享。`,
      backup: { mode: 'export', onPassword: value => { password = value; } },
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
      const file = password ? await encryptBackup(data, password) : data;
      download(password ? 'suzune-accounts.encrypted.json' : 'suzune-accounts.json', JSON.stringify(file, null, 2), 'application/json');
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

  const totalAccounts = accounts.length;
  const onlineAccounts = accounts.filter(a => !a.disabled && !a.expired && !a.frozen && !a.unavailable).length;
  const disabledAccounts = accounts.filter(a => a.disabled).length;
  const blockedAccounts = totalAccounts - onlineAccounts - disabledAccounts;
  const poolStatus: [string, StatusTone] = totalAccounts === 0
    ? [phase === 'loading' ? '读取中' : '暂无账号', 'neutral']
    : onlineAccounts === totalAccounts
      ? ['全部可用', 'success']
      : blockedAccounts > 0
        ? ['部分受限', 'warn']
        : onlineAccounts > 0
          ? ['有可用账号', 'success']
          : ['全部停用', 'neutral'];
  const dueCredit = sum.count > 0 ? Math.max(0, sum.soon) : 0;
  const steadyCredit = sum.count > 0 ? Math.max(0, sum.balance - dueCredit) : 0;
  const duePct = sum.balance > 0 ? Math.min(100, (dueCredit / sum.balance) * 100) : 0;
  const steadyPct = sum.balance > 0 ? Math.max(0, 100 - duePct) : 0;
  const onlinePct = totalAccounts > 0 ? (onlineAccounts / totalAccounts) * 100 : 0;
  const disabledPct = totalAccounts > 0 ? (disabledAccounts / totalAccounts) * 100 : 0;
  const blockedPct = totalAccounts > 0 ? Math.max(0, 100 - onlinePct - disabledPct) : 0;

  return <div className="overview-stack">
    <div className="overview-stats">
      <Panel className="overview-balance bento-hero-card">
        <div className="balance-hero-top">
          <span className="reading-label">积分</span>
          <span className="balance-pill">{sum.count} / {sum.eligible}</span>
        </div>
        <div className="balance-main-row">
          <div className="bento-hero-figure">
            <strong className="reading-value">{sum.count ? num.format(sum.balance) : '—'}</strong>
            {sum.count > 0 && <span className="bento-hero-unit">积分</span>}
          </div>
          <div className="balance-metrics">
            {sum.eligible > 0 && <span className="reading-label balance-pill" title="按北京时间汇总当前筛选范围内可确认的积分包，缺失或未读全时仅供参考。">今日入账 <strong>{knownGrants ? num.format(todayGranted) : '—'}</strong> 积分{partialGrants && '（部分数据）'}</span>}
            {sum.truncated && <span className="reading-label balance-pill">含部分数据</span>}
            {sum.stale > 0 && <span className="reading-label balance-pill">{sum.stale} 个沿用上次余额</span>}
          </div>
        </div>
        <div className="bento-meter" role="img" aria-label={sum.count > 0 ? `7 天后可用 ${num.format(steadyCredit)}，7 天内到期 ${num.format(dueCredit)}` : '等待读取积分'}>
          {sum.balance > 0 ? <>
            <span className="bento-meter-seg is-accent" style={{ width: `${steadyPct}%` }} />
            {duePct > 0 && <span className="bento-meter-seg is-warn" style={{ width: `${duePct}%` }} />}
          </> : sum.eligible > 0 && (
            <span className="bento-meter-seg is-accent" style={{ width: `${(sum.count / sum.eligible) * 100}%` }} />
          )}
        </div>
        <div className="bento-legend">
          <span className="bento-legend-item"><i className="bento-dot is-accent" aria-hidden="true" />长期可用 {sum.count ? <><strong>{num.format(steadyCredit)}</strong> 积分</> : '—'}</span>
          <span className="bento-legend-item"><i className="bento-dot is-warn" aria-hidden="true" />7 天内到期 {sum.count ? <><strong>{num.format(dueCredit)}</strong> 积分</> : '—'}</span>
        </div>
      </Panel>
      <Panel className="overview-pool-card bento-hero-card">
        <div className="balance-hero-top">
          <span className="reading-label">账号池状态</span>
          <StatusLabel size="small" tone={poolStatus[1]}>{poolStatus[0]}</StatusLabel>
        </div>
        <div className="bento-hero-figure">
          <strong className="bento-pool-value">{totalAccounts || phase === 'ready' ? onlineAccounts : '—'}</strong>
          <span className="bento-hero-unit">/ {totalAccounts || phase === 'ready' ? totalAccounts : '—'} 个账号可用</span>
        </div>
        <div className="bento-meter" role="img" aria-label={`在线 ${onlineAccounts}，已停用 ${disabledAccounts}，受限或异常 ${blockedAccounts}`}>
          {totalAccounts > 0 && <>
            {onlinePct > 0 && <span className="bento-meter-seg is-success" style={{ width: `${onlinePct}%` }} />}
            {disabledPct > 0 && <span className="bento-meter-seg is-muted" style={{ width: `${disabledPct}%` }} />}
            {blockedPct > 0 && <span className="bento-meter-seg is-warn" style={{ width: `${blockedPct}%` }} />}
          </>}
        </div>
        <div className="bento-pool-foot">
          <div className="bento-site-pills" role="group" aria-label="账号筛选">
            {siteKeys.map(key => {
              const count = accounts.length || phase === 'ready' ? filterAccounts(accounts, key).length : undefined;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={site === key}
                  className={`bento-site-pill${site === key ? ' is-active' : ''}`}
                  onClick={() => setSite(key)}
                >
                  <span>{sites[key]}</span>
                  {count !== undefined && <strong>{count}</strong>}
                </button>
              );
            })}
          </div>
          {(disabledAccounts > 0 || blockedAccounts > 0) && (
            <span className="bento-pool-notes">
              {disabledAccounts > 0 ? `停用 ${disabledAccounts}` : ''}
              {disabledAccounts > 0 && blockedAccounts > 0 ? ' · ' : ''}
              {blockedAccounts > 0 ? `异常 ${blockedAccounts}` : ''}
            </span>
          )}
        </div>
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
          <div className="overview-meta">
            <span role="status" className={phase === 'error' ? 'text-caption text-danger' : 'text-caption text-muted-foreground'}>{message}</span>
            {!paused && (options.auto_credits || options.auto_today_usage) && <Button size="sm" variant="ghost" onClick={() => store.pause(true)}>暂停自动读取</Button>}
          </div>
        </div>
      </div>
      <section className={`accounts ${density === 'compact' ? 'compact' : ''}`} aria-label="WorkBuddy 账号">
        {visible.map(a => <AccountCard key={a.auth_index} account={a} reading={credits.get(a.auth_index)} usage={usage.get(billingKey(a))}
          autoTodayUsage={options.auto_today_usage} days={detailDays} onDaysChange={setDetailDays} selected={selected.has(a.auth_index)}
          store={store} day={today} />)}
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
