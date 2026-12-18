import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { EmptyState } from '@/shared/components/common/EmptyState';
import { Panel } from '@/shared/components/common/Panel';
import { SectionHeading } from '@/shared/components/common/SectionHeading';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { Segmented } from '@/shared/components/ui/segmented';
import { Select } from '@/shared/components/ui/select';
import { TimeRangePicker, type TimeRangePresetGroup } from '@/shared/components/common/timeRange/TimeRangePicker';
import { beijingDateParts } from '@/shared/components/common/timeRange/rangeDraft';
import { api, APIError, beijingDay, num, readBilling, type Account, type Bucket, type Usage, type UsageSeriesPoint } from '../api';
import { DataTable } from '../ui/table';
import { usePreference } from '../ui/usePreference';
import { canReadUsage, canReadUsageHistory, sites, uniqueAccounts, usagePeriods } from './model';
import type { Accounts } from './store';
import { UsageTrend } from './UsageTrend';

type Row = { account: Account; usage: Usage } | { account: Account; error: string } | { account: Account; empty: true };
type Result = {
  days: string;
  endDay: string;
  startHour: number;
  endHour: number;
  rangeLabel?: string;
  total: number;
  rows: Row[];
  stopped: boolean;
  archived: boolean;
};

const PRESET_GROUPS: readonly TimeRangePresetGroup[] = [
  {
    key: 'days',
    label: '最近',
    presets: [
      { key: '1', label: '1 天' },
      { key: '7', label: '7 天' },
      { key: '30', label: '30 天' },
    ],
  },
];

const beijingHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' });

function calendarSpanDays(startDay: string, endDay: string): number {
  const startMs = Date.parse(`${startDay}T00:00:00Z`);
  const endMs = Date.parse(`${endDay}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
  return Math.floor((endMs - startMs) / 86_400_000) + 1;
}

function formatRangeTriggerLabel(days: string, range: { from: number; to: number | null } | null): string {
  if (!range) return days === '1' ? '1 天' : days === '30' ? '30 天' : '7 天';
  const start = beijingDateParts(range.from);
  if (range.to === null) {
    return start.clock === '00:00' ? `${start.day.slice(5)} – 至今` : `${start.day.slice(5)} ${start.clock} – 至今`;
  }
  const end = beijingDateParts(range.to);
  if (start.clock === '00:00' && end.clock === '23:59') {
    return start.day === end.day ? start.day.slice(5) : `${start.day.slice(5)} – ${end.day.slice(5)}`;
  }
  return `${start.day.slice(5)} ${start.clock} – ${end.day.slice(5)} ${end.clock}`;
}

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
  const { accounts, selected, phase, options, paused } = store.useSnapshot();
  const [days, setDays] = usePreference('usage.days', usagePeriods);
  const [customRange, setCustomRange] = useState<{ from: number; to: number | null } | null>(null);
  const [scope, setScope] = usePreference('usage.scope', ['all', 'selected'], 'sessionStorage');
  const [mode, setMode] = usePreference('usage.mode', ['live', 'archived']);
  const [breakdown, setBreakdown] = usePreference('usage.breakdown', ['models', 'days']);
  const [result, setResult] = useState<Result | null>(null);
  const [running, setRunning] = useState(false);
  const activeController = useRef<AbortController | null>(null);
  const queriedRef = useRef<{ mode: 'live' | 'archived'; scope: string; days: string; ids: string[]; token: number } | null>(null);
  const queryRef = useRef<(archived?: boolean, auto?: boolean) => Promise<void>>(async () => {});
  const autoRunning = useRef(false);
  const handledToken = useRef(0);
  const [visible, setVisible] = useState(!document.hidden);
  const allowAuto = options.auto_today_usage && !paused;

  useEffect(() => {
    const changed = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', changed);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      activeController.current?.abort();
    };
  }, []);
  useLayoutEffect(() => {
    if (selectedScopeToken > 0) {
      setScope('selected');
      setMode('live');
    }
  }, [selectedScopeToken]);

  const inScope = accounts.filter(account => scope === 'all' || selected.has(account.auth_index));
  const liveTargets = uniqueAccounts(inScope.filter(account => canReadUsage(account) && !account.frozen));
  const archiveTargets = uniqueAccounts(inScope.filter(canReadUsageHistory));
  const period = mode === 'archived'
    ? String(options.history_days)
    : customRange
      ? `range:${customRange.from}:${customRange.to ?? 'now'}`
      : days;

  async function query(archived = false, auto = false) {
    const targetMode = archived ? 'archived' : 'live';
    const queryTargets = archived ? archiveTargets : liveTargets;
    const now = Date.now();
    const today = beijingDay.format(now);
    const params = {
      mode: targetMode,
      scope,
      days: period,
      ids: queryTargets.map(account => account.auth_index),
      token: selectedScopeToken,
    } as const;
    queriedRef.current = params;
    handledToken.current = selectedScopeToken;
    activeController.current?.abort();
    autoRunning.current = auto;
    if (!queryTargets.length) {
      activeController.current = null;
      setRunning(false);
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const currentHour = Number(beijingHour.format(now));
    const isCustomRange = !archived && customRange !== null;
    const startParts = isCustomRange ? beijingDateParts(customRange.from) : null;
    const endParts = isCustomRange ? beijingDateParts(customRange.to ?? now) : null;
    const endDay = endParts ? endParts.day : today;
    const spanDays = archived
      ? String(options.history_days)
      : startParts && endParts
        ? String(calendarSpanDays(startParts.day, endParts.day))
        : days;
    const sameRangeDay = Boolean(startParts && endParts && startParts.day === endParts.day);
    const startHour = sameRangeDay && startParts ? Number(startParts.clock.slice(0, 2)) : 0;
    const endHour = endParts
      ? (endDay === today ? Math.min(Number(endParts.clock.slice(0, 2)), currentHour) : Number(endParts.clock.slice(0, 2)))
      : currentHour;
    const rangeLabel = isCustomRange ? formatRangeTriggerLabel(days, customRange) : undefined;
    const rows: Row[] = [];
    const snapshot = { days: spanDays, endDay, startHour, endHour, rangeLabel, total: queryTargets.length, archived };
    let frozenChanged = false;
    activeController.current = controller;
    setRunning(true);
    try {
      if (archived) {
        const latest = await store.syncOptions();
        if (signal.aborted) return;
        if (latest) {
          snapshot.days = String(latest.history_days);
          queriedRef.current = { ...params, days: snapshot.days };
        }
      }
      setResult({ ...snapshot, rows: [], stopped: false });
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
            const usage = startParts && endParts
              ? await readBilling('usage', account, { startAt: startParts.dateTime, endAt: endParts.dateTime, signal, auto })
              : await readBilling('usage', account, { days, endDay, signal, auto });
            if (usage.restricted && !account.frozen) frozenChanged = true;
            if (!signal.aborted) {
              const fullTodayEnd = (!startParts || (startParts.clock === '00:00' && customRange?.to !== null && endParts?.clock === '23:59')) && endDay === today;
              if (!usage.truncated && !usage.restricted && fullTodayEnd) {
                const debit = spanDays === '1' ? usage.credits : usage.days.find(day => day.name === endDay)?.credits ?? 0;
                store.recordTodayUsage(account, endDay, debit);
              }
              rows.push({ account, usage });
            }
          }
        } catch (e) {
          if (signal.aborted) break;
          if (e instanceof APIError && e.data?.auto_disabled) {
            controller.abort();
            void store.syncOptions();
            break;
          }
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
        autoRunning.current = false;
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
    if (autoRunning.current && (!active || !visible || !allowAuto)) {
      activeController.current?.abort();
      queriedRef.current = null;
    }
    if (!active || !visible) return;
    if (!accounts.length && phase === 'loading') return;
    const explicit = selectedScopeToken > handledToken.current;
    if (explicit && (scope !== 'selected' || mode !== 'live')) return;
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
    if (!targetIds.length || (mode === 'live' && !allowAuto && !explicit)) {
      activeController.current?.abort();
      activeController.current = null;
      autoRunning.current = false;
      setRunning(false);
      setResult(null);
      queriedRef.current = null;
      handledToken.current = selectedScopeToken;
      return;
    }
    const timer = window.setTimeout(() => {
      if (!document.hidden && queriedRef.current === prev) void queryRef.current(mode === 'archived', mode === 'live' && !explicit);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [active, visible, allowAuto, mode, scope, period, selectedScopeToken, accounts.length, phase, targetKey, frozenKey]);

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

  const manualOnly = mode === 'live' && !allowAuto && targetIds.length > 0;
  const pendingAutoQuery = targetIds.length > 0 && !result?.stopped;
  const emptyTitle = phase === 'loading' && !accounts.length
    ? '正在读取账号列表…'
    : manualOnly ? (paused ? '自动查询已暂停' : '自动查询已关闭')
    : pendingAutoQuery
      ? '正在自动查询官方用量…'
      : scope === 'selected' && selected.size === 0
        ? '未勾选账号'
        : mode === 'archived'
          ? '暂无可查看历史账本的账号'
          : '暂无可自动查询的账号';
  const emptyDescription = phase === 'loading' && !accounts.length
    ? '请稍候。'
    : manualOnly ? '选择查询范围和统计周期后，点击「刷新用量」。'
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
            <div className="account-filter">
              <span id="usage-period-label">统计周期</span>
              <TimeRangePicker
                ariaLabelledBy="usage-period-label"
                preset={customRange ? undefined : days}
                from={customRange?.from}
                to={customRange?.to}
                groups={PRESET_GROUPS}
                granularity="minute"
                maxSpanDays={90}
                label={formatRangeTriggerLabel(days, customRange)}
                onPresetChange={(next) => {
                  setCustomRange(null);
                  setDays(next as typeof usagePeriods[number]);
                }}
                onRangeChange={(from, to) => setCustomRange({ from, to })}
              />
            </div>
          ) : (
            <span className="text-caption text-muted-foreground">近 {options.history_days} 天已保存的日报 · 超期后 7 天内调长保留期可恢复</span>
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
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">总请求数</span><strong className="usage-kpi-value">{num.format(totals.requests)}</strong><span className="usage-kpi-note">{result.archived ? `近 ${result.days} 天累计` : result.rangeLabel ?? `${result.days} 天内请求`}</span></Panel>
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">消耗积分</span><strong className="usage-kpi-value">{num.format(totals.credits)}</strong><span className="usage-kpi-note">{totals.truncated ? '部分账号数据未读全' : '官方扣费口径'}</span></Panel>
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">已读取账号</span><strong className="usage-kpi-value">{totals.read} / {result.total}</strong><span className="usage-kpi-note">{readNote}</span></Panel>
          <Panel className="usage-kpi-card"><span className="usage-kpi-label">图表粒度</span><strong className="usage-kpi-value">{result.archived ? '日报' : totals.granularity === 'hour' || result.days === '1' ? '按小时' : '按天'}</strong><span className="usage-kpi-note">{result.archived ? `截至 ${result.endDay}（北京时间）` : totals.granularity === 'hour' || result.days === '1' ? '每柱 1 小时（北京时间）' : '每柱 1 天（北京时间）'}</span></Panel>
        </div>
        <UsageTrend
          days={result.days}
          endDay={result.endDay}
          startHour={result.startHour}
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
