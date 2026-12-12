import { useEffect, useRef, useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { Select } from '@/shared/components/ui/select';
import { Panel } from '@/shared/components/common/Panel';
import { SectionHeading } from '@/shared/components/common/SectionHeading';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { api, beijingDay, num, readBilling, type Account, type Bucket, type Usage } from '../api';
import { DataTable } from '../ui/table';
import { canReadUsage, sites, uniqueAccounts } from './model';
import type { Accounts } from './store';

type Row = { account: Account; usage: Usage } | { account: Account; error: string } | { account: Account; empty: true };
type Result = { days: string; endDay: string; total: number; rows: Row[]; stopped: boolean; archived: boolean };

function aggregate(rows: Row[]) {
  const days = new Map<string, Bucket>();
  const models = new Map<string, Bucket>();
  let requests = 0;
  let credits = 0;
  let failed = 0;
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
    if ('empty' in row) continue;
    requests += row.usage.requests;
    credits += row.usage.credits;
    if (row.usage.truncated) truncated++;
    add(days, row.usage.days);
    add(models, row.usage.models);
  }
  return {
    requests, credits, failed, truncated,
    days: [...days.values()].sort((a, b) => a.name.localeCompare(b.name)),
    models: [...models.values()].sort((a, b) => b.credits - a.credits || a.name.localeCompare(b.name)),
  };
}

const bucketRows = (buckets: Bucket[]) => buckets.map(b => [b.name, num.format(b.requests), num.format(b.credits)]);

export function UsagePanel({ store }: { store: Accounts }) {
  const { accounts, selected } = store.useSnapshot();
  const [days, setDays] = useState('7');
  const [scope, setScope] = useState('all');
  const [result, setResult] = useState<Result | null>(null);
  const [running, setRunning] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const inScope = accounts.filter(account => scope === 'all' || selected.has(account.auth_index));
  const targets = uniqueAccounts(inScope.filter(canReadUsage));

  async function query(archived = false) {
    if (active.current || !targets.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const endDay = beijingDay.format(Date.now());
    const rows: Row[] = [];
    const snapshot = { days, endDay, total: targets.length, archived };
    active.current = controller;
    setRunning(true);
    setResult({ ...snapshot, rows: [], stopped: false });
    try {
      for (const account of targets) {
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
            if (!signal.aborted) rows.push({ account, usage });
          }
        } catch (e) {
          if (signal.aborted) break;
          rows.push({ account, error: e instanceof Error ? e.message : '读取失败' });
        }
        setResult({ ...snapshot, rows: [...rows], stopped: signal.aborted });
      }
    } finally {
      active.current = null;
      setRunning(false);
      setResult({ ...snapshot, rows, stopped: signal.aborted });
    }
  }

  const totals = result ? aggregate(result.rows) : null;
  let summary = '';
  if (result && totals) {
    const read = result.rows.filter(row => 'usage' in row).length;
    summary = `${running ? '查询中' : result.stopped ? '已停止' : '查询完成'} · 已读取 ${read} / ${result.total} 个账号`;
    if (totals.failed) summary += ` · ${totals.failed} 个失败`;
    if (totals.truncated) summary += ` · ${totals.truncated} 个账号数据不完整`;
  }

  return <Panel className="panel-stack usage-panel" title={<h2>官方用量</h2>}>
    <p className="text-muted-foreground">按北京时间汇总 WorkBuddy 官方记录，包含账号在其他客户端产生的用量。</p>
    <Toolbar className="account-filters">
      <div className="account-filter"><span id="usage-scope-label">查询范围</span><Select aria-labelledby="usage-scope-label" size="sm" value={scope} disabled={running} onChange={setScope} options={[
        { value: 'all', label: '全部账号' }, { value: 'selected', label: '已勾选账号' },
      ]} /></div>
      <div className="account-filter"><span id="usage-period-label">统计周期</span><Select aria-labelledby="usage-period-label" size="sm" value={days} disabled={running} onChange={setDays} options={[
        { value: '1', label: '1 天' }, { value: '7', label: '7 天' }, { value: '30', label: '30 天' },
      ]} /></div>
      <Button size="sm" variant="primary" disabled={running || !targets.length} onClick={() => void query()}>查询用量</Button>
      <Button size="sm" variant="secondary" disabled={running || !targets.length} onClick={() => void query(true)}>历史账本</Button>
      {running && <Button size="sm" variant="secondary" onClick={() => active.current?.abort()}>停止查询</Button>}
      <span className="text-caption text-muted-foreground">可查 {targets.length} 个账号{inScope.length > targets.length ? ` · 跳过 ${inScope.length - targets.length} 个不可查询或重复账号` : ''}</span>
    </Toolbar>
    <p role="status" aria-live="polite" className="text-caption text-muted-foreground">{summary}</p>
    {result && totals && <>
      <p>{result.archived ? '近 180 天已保存的日报' : `截至 ${result.endDay} · ${result.days} 天`}{result.rows.some(row => 'usage' in row) ? ` · ${num.format(totals.requests)} 次请求 · ${num.format(totals.credits)} 积分` : ''}</p>
      {result.archived && <p className="text-caption text-muted-foreground">仅显示查询时成功保存的完整日期。缺失日期保持空白。</p>}
      <div className="usage-tables">
        <section><SectionHeading title="按日期" /><DataTable headers={['日期', '请求', '积分']} rows={bucketRows(totals.days)} /></section>
        {!result.archived && <section><SectionHeading title="按模型" /><DataTable headers={['模型', '请求', '积分']} rows={bucketRows(totals.models)} /></section>}
      </div>
      <section><SectionHeading title="按账号" /><DataTable headers={['账号', '地区', '请求', '积分', '读取结果']} rows={result.rows.map(row => {
        const { account } = row;
        const region = account.site === 'workbuddy' || account.site === 'workbuddy-ai' ? sites[account.site] : '地区未知';
        return 'error' in row ? [account.label, region, '—', '—', row.error] : 'empty' in row ? [account.label, region, '—', '—', '尚无已保存日期']
          : [account.label, region, num.format(row.usage.requests), num.format(row.usage.credits), row.usage.truncated ? '部分数据' : '已读取'];
      })} /></section>
    </>}
  </Panel>;
}
