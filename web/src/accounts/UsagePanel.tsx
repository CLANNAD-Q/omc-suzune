import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { EmptyState } from '@/shared/components/common/EmptyState';
import { Panel } from '@/shared/components/common/Panel';
import { SectionHeading } from '@/shared/components/common/SectionHeading';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { Segmented } from '@/shared/components/ui/segmented';
import { Select } from '@/shared/components/ui/select';
import { api, APIError, beijingDay, num, readBilling, type Account, type Bucket, type Usage, type UsageSeriesPoint } from '../api';
import { DataTable } from '../ui/table';
import { usePreference } from '../ui/usePreference';
import { canReadUsage, canReadUsageHistory, sites, uniqueAccounts, usagePeriods } from './model';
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

export function UsagePanel({ store, active = true, selectedScopeToken = 0 }: { store: Accounts; active?: boolean; selectedScopeToken?: number }) {
  const { accounts, selected, phase, options } = store.useSnapshot();
  const [days, setDays] = usePreference('usage.days', usagePeriods);
  const [scope, setScope] = usePreference('usage.scope', ['all', 'selected'], 'sessionStorage');
  const [mode, setMode] = usePreference('usage.mode', ['live', 'archived']);
  const [breakdown, setBreakdown] = usePreference('usage.breakdown', ['models', 'days']);
  const [result, setResult] = useState<Result | null>(null);
  const [running, setRunning] = useState(false);
  const activeController = useRef<AbortController | null>(null);
  const queriedRef = useRef<{ mode: 'live' | 'archived'; scope: string; days: string; ids: string[]; token: number } | null>(null);
  const queryRef = useRef<(archived?: boolean) => Promise<void>>(async () => {});

  useEffect(() => () => activeController.current?.abort(), []);
  useLayoutEffect(() => {
    if (selectedScopeToken > 0) {
      setScope('selected');
      setMode('live');
    }
  }, [selectedScopeToken]);

  const inScope = accounts.filter(account => scope === 'all' || selected.has(account.auth_index));
  const liveTargets = uniqueAccounts(inScope.filter(account => canReadUsage(account) && !account.frozen));
  const archiveTargets = uniqueAccounts(inScope.filter(canReadUsageHistory));
  const period = mode === 'archived' ? String(options.history_days) : days;

  async function query(archived = false) {
    const targetMode = archived ? 'archived' : 'live';
    const queryTargets = archived ? archiveTargets : liveTargets;
    queriedRef.current = {
      mode: targetMode,
      scope,
      days: period,
      ids: queryTargets.map(account => account.auth_index),
      token: selectedScopeToken,
    };
    activeController.current?.abort();
    if (!queryTargets.length) {
      activeController.current = null;
      setRunning(false);
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const now = Date.now();
    const endDay = beijingDay.format(now);
    const endHour = Number(beijingHour.format(now));
    const rows: Row[] = [];
    const snapshot = { days: period, endDay, endHour, total: queryTargets.length, archived };
    let frozenChanged = false;
    activeController.current = controller;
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
        if (activeController.current === controller) {
          setResult({ ...snapshot, rows: [...rows], stopped: signal.aborted });
        }
      }
    } finally {
      if (activeController.current === controller) {
        activeController.current = null;
        setRunning(false);
        setResult({ ...snapshot, rows, stopped: signal.aborted });
        if (frozenChanged) void store.reload();
      }
    }
  }
  queryRef.current = query;

  const currentTargets = mode === 'archived' ? archiveTargets : liveTargets;
  const targetIds = currentTargets.map(account => account.auth_index);
  const targetKey = targetIds.join('\0');
  const frozenKey = accounts.map(account => `${account.auth_index}:${account.frozen ? 1 : 0}`).join('\0');

  useEffect(() => {
    if (!active) return;
    if (!accounts.length && phase === 'loading') return;
    const prev = queriedRef.current;
    const sameParams = prev !== null
      && prev.mode === mode
      && prev.scope === scope
      && prev.days === period
      && prev.token === selectedScopeToken;
    if (sameParams) {
      const frozenIds = new Set(accounts.filter(account => account.frozen).map(account => account.auth_index));
      const hasNewTarget = targetIds.some(id => !prev.ids.includes(id));
      const removedNonFrozen = prev.ids.some(id => !targetIds.includes(id) && !frozenIds.has(id));
      if (!hasNewTarget && !removedNonFrozen) return;
    }
    if (!targetIds.length) {
      activeController.current?.abort();
      activeController.current = null;
      setRunning(false);
      setResult(null);
      queriedRef.current = { mode, scope, days: period, ids: [], token: selectedScopeToken };
      return;
    }
    const timer = window.setTimeout(() => {
      void queryRef.current(mode === 'archived');
    }, 80);
    return () => window.clearTimeout(timer);
  }, [active, mode, scope, period, selectedScopeToken, accounts.length, phase, targetKey, frozenKey]);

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

  const pendingAutoQuery = targetIds.length > 0 && !result?.stopped;
  const emptyTitle = phase === 'loading' && !accounts.length
    ? '正在读取账号列表…'
    : pendingAutoQuery
      ? '正在自动查询官方用量…'
      : scope === 'selected' && selected.size === 0
        ? '未勾选账号'
        : mode === 'archived'
          ? '暂无可查看历史账本的账号'
          : '暂无可自动查询的账号';
  const emptyDescription = phase === 'loading' && !accounts.length
    ? '账号列表就绪后将自动查询官方用量。'
    : pendingAutoQuery
      ? '按北京时间自动汇总所选范围内的请求与积分。'
      : scope === 'selected' && selected.size === 0
        ? '请先在「账号」中勾选账号，或将查询范围切换为「全部账号」。'
        : mode === 'archived'
          ? '当前范围内没有可读取历史账本的 WorkBuddy 账号。'
          : archiveTargets.length > 0
            ? '当前范围内的账号均已受限或过期；可切换至「历史账本」查看已保存的日报。'
            : '仅支持未受限且登录未过期的 WorkBuddy 账号。';

  const scopeMeta = `可查 ${liveTargets.length} 个账号${archiveTargets.length > liveTargets.length ? ` · 历史账本可查 ${archiveTargets.length} 个` : ''}${inScope.length > liveTargets.length ? ` · 跳过 ${inScope.length - liveTargets.length} 个不可查询或重复账号` : ''}`;

  const accountTable = result ? (
    <Panel>
      <SectionHeading title="按账号" count={result.rows.length} />
      <div className="usage-table-cap">
        <DataTable headers={['账号', '地区', '请求', '积分', '读取结果']} rows={result.rows.map(row => {
          const { account } = row;
          const region = account.site === 'workbuddy' || account.site === 'workbuddy-ai' ? sites[account.site] : '地区未知';
          return 'error' in row ? [account.label, region, '—', '—', row.error] : 'empty' in row ? [account.label, region, '—', '—', '尚无已保存日期']
            : [account.label, region, num.format(row.usage.requests), num.format(row.usage.credits), row.usage.truncated ? '部分数据' : '已读取'];
        })} />
      </div>
    </Panel>
  ) : null;

  const breakdownPanel = result && totals ? (
    result.archived ? (
      <Panel>
        <SectionHeading title="按日期" count={totals.days.length} />
        <div className="usage-table-cap"><DataTable headers={['日期', '请求', '积分']} rows={bucketRows(totals.days)} /></div>
      </Panel>
    ) : (
      <Panel>
        <SectionHeading
          title={breakdown === 'models' ? '按模型' : '按日期'}
          count={breakdown === 'models' ? totals.models.length : totals.days.length}
          extra={
            <Segmented
              aria-label="明细维度"
              size="sm"
              value={breakdown}
              onChange={setBreakdown}
              options={[
                { value: 'models', label: '按模型' },
                { value: 'days', label: '按日期' },
              ]}
            />
          }
        />
        <div className="usage-table-cap">
          {breakdown === 'models'
            ? <DataTable headers={['模型', '请求', '积分']} rows={bucketRows(totals.models)} />
            : <DataTable headers={['日期', '请求', '积分']} rows={bucketRows(totals.days)} />}
        </div>
      </Panel>
    )
  ) : null;

  return <div className="usage-layout">
    <Panel className="usage-panel" title={<h2>官方用量</h2>}
      extra={<Segmented aria-label="统计模式" size="sm" value={mode} onChange={setMode} options={[
        { value: 'live', label: '实时用量' },
        { value: 'archived', label: '历史账本', disabled: !archiveTargets.length },
      ]} />}>
      <div className="usage-toolbar-row">
        <Toolbar className="account-filters">
          <div className="account-filter"><span id="usage-scope-label">查询范围</span><Select aria-labelledby="usage-scope-label" size="sm" value={scope} onChange={setScope} options={[
            { value: 'all', label: '全部账号' }, { value: 'selected', label: '已勾选账号' },
          ]} /></div>
          {mode === 'live' ? (
            <div className="account-filter"><span id="usage-period-label">统计周期</span><Select aria-labelledby="usage-period-label" size="sm" value={days} onChange={setDays} options={[
              { value: '1', label: '1 天' }, { value: '7', label: '7 天' }, { value: '30', label: '30 天' },
            ]} /></div>
          ) : (
            <span className="text-caption text-muted-foreground">近 {options.history_days} 天已保存的日报 · 仅含完整保存日期</span>
          )}
          <span className="text-caption text-muted-foreground">{scopeMeta}</span>
        </Toolbar>
        <div className="usage-toolbar-actions">
          {summary && <span role="status" aria-live="polite" className="text-caption text-muted-foreground">{summary}</span>}
          {running && <Button size="sm" variant="secondary" onClick={() => activeController.current?.abort()}>停止查询</Button>}
          <Button size="sm" variant="secondary" icon={<RefreshCw />} loading={running} disabled={running || !currentTargets.length} onClick={() => void query(mode === 'archived')}>
            {mode === 'archived' ? '刷新账本' : '刷新用量'}
          </Button>
        </div>
      </div>
    </Panel>
    {!result && <Panel><EmptyState size="compact" title={emptyTitle} description={emptyDescription} /></Panel>}
    {result && totals && <>
      {totals.read > 0 && <>
        <div className="usage-kpi-grid">
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">总请求数</span><strong className="usage-kpi-value">{num.format(totals.requests)}</strong><span className="usage-kpi-note">{result.archived ? `近 ${result.days} 天累计` : `${result.days} 天内请求`}</span></Panel>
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
      <div className="usage-detail-grid">
        {accountTable}
        {breakdownPanel}
      </div>
    </>}
  </div>;
}
