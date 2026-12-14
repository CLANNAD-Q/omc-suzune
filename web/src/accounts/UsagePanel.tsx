import { useEffect, useRef, useState } from 'react';
import { EmptyState } from '@/shared/components/common/EmptyState';
import { Panel } from '@/shared/components/common/Panel';
import { SectionHeading } from '@/shared/components/common/SectionHeading';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { Select } from '@/shared/components/ui/select';
import { api, APIError, beijingDay, num, readBilling, type Account, type Bucket, type Usage, type UsageSeriesPoint } from '../api';
import { DataTable } from '../ui/table';
import { canReadUsage, canReadUsageHistory, sites, uniqueAccounts } from './model';
import type { Accounts } from './store';
import { UsageTrend } from './UsageTrend';

type Row = { account: Account; usage: Usage } | { account: Account; error: string } | { account: Account; empty: true };
type Result = { days: string; endDay: string; endHour: number; total: number; rows: Row[]; stopped: boolean; archived: boolean };

const beijingHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' });

function aggregate(rows: Row[]) {
  const days = new Map<string, Bucket>();
  const models = new Map<string, Bucket>();
  const series = new Map<string, UsageSeriesPoint>();
  let granularity: 'hour' | 'day' | undefined;
  let requests = 0;
  let credits = 0;
  let failed = 0;
  let empty = 0;
  let truncated = 0;
  function add(target: Map<string, Bucket>, buckets: Bucket[]) {
    for (const b of buckets) {
      const sum = target.get(b.name) ?? { name: b.name, requests: 0, credits: 0 };
      sum.requests += b.requests;
      sum.credits += b.credits;
      target.set(b.name, sum);
    }
  }
  for (const row of rows) {
    if ('error' in row) {
      failed++;
      continue;
    }
    if ('empty' in row) {
      empty++;
      continue;
    }
    requests += row.usage.requests;
    credits += row.usage.credits;
    if (row.usage.truncated) truncated++;
    if (!granularity && row.usage.granularity) granularity = row.usage.granularity;
    add(days, row.usage.days);
    add(models, row.usage.models);
    for (const point of row.usage.series ?? []) {
      const key = `${point.bucket}\0${point.model}`;
      const sum = series.get(key) ?? { bucket: point.bucket, model: point.model, requests: 0, credits: 0 };
      sum.requests += point.requests;
      sum.credits += point.credits;
      series.set(key, sum);
    }
  }
  return {
    requests, credits, failed, empty, truncated, granularity, read: rows.length - failed - empty,
    days: [...days.values()].sort((a, b) => a.name.localeCompare(b.name)),
    models: [...models.values()].sort((a, b) => b.credits - a.credits || a.name.localeCompare(b.name)),
    series: [...series.values()],
  };
}

const bucketRows = (buckets: Bucket[]) => buckets.map(b => [b.name, num.format(b.requests), num.format(b.credits)]);

export function UsagePanel({ store, selectedScopeToken = 0 }: { store: Accounts; selectedScopeToken?: number }) {
  const { accounts, selected } = store.useSnapshot();
  const [days, setDays] = useState('7');
  const [scope, setScope] = useState('all');
  const [result, setResult] = useState<Result | null>(null);
  const [running, setRunning] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => { if (selectedScopeToken > 0) setScope('selected'); }, [selectedScopeToken]);

  const inScope = accounts.filter(account => scope === 'all' || selected.has(account.auth_index));
  const liveTargets = uniqueAccounts(inScope.filter(account => canReadUsage(account) && !account.frozen));
  const archiveTargets = uniqueAccounts(inScope.filter(canReadUsageHistory));

  async function query(archived = false) {
    const queryTargets = archived ? archiveTargets : liveTargets;
    if (active.current || !queryTargets.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const now = Date.now();
    const endDay = beijingDay.format(now);
    const endHour = Number(beijingHour.format(now));
    const rows: Row[] = [];
    const snapshot = { days, endDay, endHour, total: queryTargets.length, archived };
    let frozenChanged = false;
    active.current = controller;
    setRunning(true);
    setResult({ ...snapshot, rows: [], stopped: false });
    try {
      for (const account of queryTargets) {
        if (signal.aborted) break;
        try {
          if (archived) {
            const { days: saved } = await api('usage-history', account, { signal });
            if (!signal.aborted) rows.push(saved.length ? { account, usage: {
              requests: saved.reduce((total, day) => total + day.requests, 0),
              credits: saved.reduce((total, day) => total + day.credits, 0),
              days: saved, models: [],
            } } : { account, empty: true });
          } else {
            const usage = await readBilling('usage', account, { days, endDay, signal });
            if (usage.restricted && !account.frozen) frozenChanged = true;
            if (!signal.aborted) {
              if (days === '1' && !usage.truncated && endDay === beijingDay.format(Date.now())) {
                store.recordTodayUsage(account, endDay, usage.credits, usage.truncated);
              }
              rows.push({ account, usage });
            }
          }
        } catch (e) {
          if (signal.aborted) break;
          if (e instanceof APIError && e.status === 409 && e.message.includes('限制') && !account.frozen) {
            frozenChanged = true;
          }
          rows.push({ account, error: e instanceof Error ? e.message : '读取失败' });
        }
        setResult({ ...snapshot, rows: [...rows], stopped: signal.aborted });
      }
    } finally {
      active.current = null;
      setRunning(false);
      setResult({ ...snapshot, rows, stopped: signal.aborted });
      if (frozenChanged) void store.reload();
    }
  }

  const totals = result ? aggregate(result.rows) : null;
  let summary = '';
  let readNote = '';
  if (result && totals) {
    const progress = running ? '查询中' : result.stopped ? '已停止' : '';
    const issues = [];
    if (totals.failed) issues.push(`${totals.failed} 个失败`);
    if (totals.empty) issues.push(`${totals.empty} 个无记录`);
    if (totals.truncated) issues.push(`${totals.truncated} 个账号数据不完整`);
    summary = [progress || '查询完成', `已读取 ${totals.read} / ${result.total} 个账号`, ...issues].join(' · ');
    readNote = progress || issues.join(' · ') || (totals.read === result.total ? '全部读取成功' : '未读完');
  }

  return <div className="usage-layout">
    <Panel className="panel-stack usage-panel" title={<h2>官方用量</h2>}
      extra={<span className="text-caption text-muted-foreground">按北京时间汇总 · 含其他客户端用量</span>}>
      <Toolbar className="account-filters">
        <div className="account-filter"><span id="usage-scope-label">查询范围</span><Select aria-labelledby="usage-scope-label" size="sm" value={scope} disabled={running} onChange={setScope} options={[
          { value: 'all', label: '全部账号' }, { value: 'selected', label: '已勾选账号' },
        ]} /></div>
        <div className="account-filter"><span id="usage-period-label">统计周期</span><Select aria-labelledby="usage-period-label" size="sm" value={days} disabled={running} onChange={setDays} options={[
          { value: '1', label: '1 天' }, { value: '7', label: '7 天' }, { value: '30', label: '30 天' },
        ]} /></div>
        <Button size="sm" variant="primary" disabled={running || !liveTargets.length} onClick={() => void query()}>查询用量</Button>
        <Button size="sm" variant="secondary" disabled={running || !archiveTargets.length} onClick={() => void query(true)}>历史账本</Button>
        {running && <Button size="sm" variant="secondary" onClick={() => active.current?.abort()}>停止查询</Button>}
        <span className="text-caption text-muted-foreground">可查 {liveTargets.length} 个账号{archiveTargets.length > liveTargets.length ? ` · 历史账本可查 ${archiveTargets.length} 个` : ''}{inScope.length > liveTargets.length ? ` · 跳过 ${inScope.length - liveTargets.length} 个不可查询或重复账号` : ''}</span>
      </Toolbar>
      {(summary || (result && totals)) && <div className="usage-status-row">
        <p role="status" aria-live="polite" className="text-caption text-muted-foreground">{summary}</p>
        {result && totals && <p className="text-caption text-foreground">
          {result.archived ? '近 180 天已保存的日报' : `截至 ${result.endDay} · ${result.days} 天`}{totals.read > 0 ? ` · ${num.format(totals.requests)} 次请求 · ${num.format(totals.credits)} 积分` : ''}
          {result.archived ? ' · 仅显示查询时成功保存的完整日期，缺失日期保持空白' : ''}
        </p>}
      </div>}
    </Panel>
    {!result && <Panel><EmptyState size="compact" title="尚未读取官方用量" description="选择查询范围与统计周期后，点击「查询用量」或查看已保存的「历史账本」。" /></Panel>}
    {result && totals && <>
      {totals.read > 0 && <>
        <div className="usage-kpi-grid">
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">总请求数</span><strong className="usage-kpi-value">{num.format(totals.requests)}</strong><span className="usage-kpi-note">{result.archived ? '近 180 天累计' : `${result.days} 天内请求`}</span></Panel>
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">消耗积分</span><strong className="usage-kpi-value">{num.format(totals.credits)}</strong><span className="usage-kpi-note">{totals.truncated ? '部分账号数据未读全' : '官方扣费口径'}</span></Panel>
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">已读取账号</span><strong className="usage-kpi-value">{totals.read} / {result.total}</strong><span className="usage-kpi-note">{readNote}</span></Panel>
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">统计口径</span><strong className="usage-kpi-value">{result.archived ? '日报' : totals.granularity === 'hour' || result.days === '1' ? '小时' : '按日'}</strong><span className="usage-kpi-note">截至 {result.endDay}（北京时间）</span></Panel>
        </div>
        <UsageTrend
          days={result.days}
          endDay={result.endDay}
          endHour={result.endHour}
          archived={result.archived}
          granularity={totals.granularity}
          dayBuckets={totals.days}
          series={totals.series}
        />
      </>}
      <div className="usage-tables">
        <Panel><SectionHeading title="按日期" count={totals.days.length} /><div className="usage-table-cap"><DataTable headers={['日期', '请求', '积分']} rows={bucketRows(totals.days)} /></div></Panel>
        {!result.archived && <Panel><SectionHeading title="按模型" count={totals.models.length} /><div className="usage-table-cap"><DataTable headers={['模型', '请求', '积分']} rows={bucketRows(totals.models)} /></div></Panel>}
      </div>
      <Panel><SectionHeading title="按账号" count={result.rows.length} /><div className="usage-table-cap"><DataTable headers={['账号', '地区', '请求', '积分', '读取结果']} rows={result.rows.map(row => {
        const { account } = row;
        const region = account.site === 'workbuddy' || account.site === 'workbuddy-ai' ? sites[account.site] : '地区未知';
        return 'error' in row ? [account.label, region, '—', '—', row.error] : 'empty' in row ? [account.label, region, '—', '—', '尚无已保存日期']
          : [account.label, region, num.format(row.usage.requests), num.format(row.usage.credits), row.usage.truncated ? '部分数据' : '已读取'];
      })} /></div></Panel>
    </>}
  </div>;
}
