import { memo, useRef, useState, type ReactNode } from 'react';
import { EntityCard } from '@/shared/components/common/EntityCard';
import { Tag } from '@/shared/components/common/Tag';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@/shared/components/ui/collapsible';
import { DropdownCaret } from '@/shared/components/ui/dropdown-caret';
import { Select } from '@/shared/components/ui/select';
import { StatusLabel } from '@/shared/components/common/StatusLabel';
import { api, APIError, beijingDay, date, num, readBilling, type Account, type CreditGrant } from '../api';
import { accountStatus, canReadUsage, creditExpiry, hasUnknownBalance, sites, type CreditReading } from './model';
import { useConfirmAction } from '../ui/confirm';
import { DataTable } from '../ui/table';
import type { Accounts, TodayUsageReading } from './store';

const personal = (a: Account) => canReadUsage(a) && !a.team && !a.frozen && !a.unavailable;
const travelLabel: Record<string, string> = { no_pet: '尚未领养', idle: '在家', traveling: '旅行中', arrived: '可领奖' };
const checkinLabel = { available: '今日待签到', checked: '今日已签到', closed: '当前无签到活动', unknown: '官方状态未确认' };
const actions = [['checkin', '手动签到'], ['travel', '推进旅行'], ['adopt', '领养猫猫'], ['task-sync', '同步成长任务']] as const;

function GrantTable({ grants }: { grants: CreditGrant[] }) {
  return <DataTable headers={['到账时间', '积分包', '入账积分', '来源', '到期时间']} rows={grants.map(grant => [
    date.format(new Date(grant.at)), grant.name, num.format(grant.amount), grant.source || '未确认',
    grant.expires ? date.format(new Date(grant.expires)) : '—',
  ])} />;
}

function Packages({ reading }: { reading?: CreditReading }) {
  if (!reading?.last) return <p className="muted">{reading?.error || '暂无积分数据'}</p>;
  const { at, data } = reading.last;
  if (hasUnknownBalance(data)) {
    return <>
      <p className="muted">读取于 {date.format(at)}{reading.error ? ` · 本次刷新失败（${reading.error}）` : ''}</p>
      <p className="muted">部分积分包缺少剩余额度，无法确认余额</p>
    </>;
  }
  return <>
    <p className="muted">读取于 {date.format(at)}{reading.error ? ` · 本次刷新失败（${reading.error}）` : ''}{data.truncated ? ' · 仅显示已读部分' : ''}</p>
    <DataTable headers={['积分包', '剩余', '总量', '到期时间']} rows={data.packages.map(p => [p.name, num.format(p.left), num.format(p.total), p.expires ? date.format(new Date(p.expires)) : '—'])} />
  </>;
}

function UsageRangeSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <Select size="sm" aria-label="用量时间范围" value={value} onChange={onChange} options={[
    { value: '1', label: '1 天' }, { value: '7', label: '7 天' }, { value: '30', label: '30 天' },
  ]} />;
}

function ActionResult({ result }: { result: { message: string; history_warning?: string } }) {
  return <><p className="muted">{result.message}</p>{result.history_warning && <p className="error">{result.history_warning}</p>}</>;
}

function UsageLabel({ account, reading, auto, today }: { account: Account; reading?: TodayUsageReading; auto: boolean; today: string }) {
  if (!canReadUsage(account)) return null;
  const latest = reading?.last;
  const sample = latest?.day === today ? latest : undefined;
  if (sample?.credits != null) {
    return <span className="text-caption text-muted-foreground" title={`读取于 ${date.format(sample.at)}`}>
      {account.team ? '本登录今日已用' : '今日已用'} <strong>{num.format(sample.credits)}</strong> 积分{sample.truncated && ' · 部分'}{reading?.error && ' · 上次读取'}
    </span>;
  }
  const failedToday = reading?.attemptedAt != null && beijingDay.format(reading.attemptedAt) === today && reading.error;
  const message = sample ? '今日用量未知' : failedToday ? '今日用量读取失败' : account.frozen || !auto ? '' : '今日用量待更新';
  return message ? <span className="text-caption text-muted-foreground" title={failedToday || undefined}>{message}</span> : null;
}

type AccountCardProps = {
  account: Account;
  reading?: CreditReading;
  usage?: TodayUsageReading;
  autoTodayUsage: boolean;
  days: string;
  onDaysChange: (days: string) => void;
  selected: boolean;
  store: Accounts;
  day: string;
};

export const AccountCard = memo(function AccountCard({ account: a, reading, usage, autoTodayUsage, days, onDaysChange, selected, store, day }: AccountCardProps) {
  const onSelect = (checked: boolean) => store.select([a.auth_index], checked);
  const onAccountChange = () => void store.reload();
  const confirmAction = useConfirmAction();
  const [label, tone] = accountStatus(a);
  const [output, setOutput] = useState<ReactNode>(null);
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const credits = reading?.last?.data;
  const { soon } = creditExpiry(credits, Date.now());

  async function show(label: string, read: () => ReactNode | Promise<ReactNode>) {
    if (busy.current) return;
    busy.current = true;
    setPending(label);
    try { setOutput(await read()); }
    catch (e) {
      if (e instanceof APIError && e.status === 409 && e.message.includes('限制') && !a.frozen) {
        onAccountChange();
      }
      setOutput(<p className="error">{e instanceof Error ? e.message : '请求失败'}</p>);
    }
    finally { busy.current = false; setPending(null); }
  }

  const actionButton = (label: string, run: () => ReactNode | Promise<ReactNode>, danger = false) => (
    <Button key={label} size="sm" variant={danger ? 'destructive-ghost' : 'secondary'} disabled={pending !== null} loading={pending === label} onClick={() => void show(label, run)}>{label}</Button>
  );

  const region = a.site === 'workbuddy' || a.site === 'workbuddy-ai' ? sites[a.site] : '地区未知';
  const creditLabel = !credits && reading?.error
    ? <span className="text-caption text-warn">{reading.error}</span>
    : a.team ? <Tag size="small">组织额度</Tag>
      : credits && hasUnknownBalance(credits) ? <span className="text-caption text-warn">余额未知</span>
        : <span className="text-body font-medium tabular-nums">{credits ? <>{num.format(credits.balance)} <small className="text-caption text-muted-foreground">积分{(credits.truncated || credits.unknown) && ' · 部分'}{reading?.error && ' · 上次余额'}</small></> : '—'}</span>;
  return <Collapsible className="account-entry">
    <EntityCard data-slot="account-card" mark={<img className="account-mark" src="workbuddy.svg" alt="WorkBuddy" />}
      name={a.label} subline={a.team ? `${region} · 企业` : region}
      aside={<CollapsibleTrigger render={<Button size="sm" variant="ghost" aria-label={`${a.label} 详情`} />}>详情 <DropdownCaret /></CollapsibleTrigger>}
      footerStart={<><StatusLabel size="small" tone={tone}>{label}</StatusLabel><UsageLabel account={a} reading={usage} auto={autoTodayUsage} today={day} />{soon > 0 && <Tag tone="warn" size="small">7 天内到期 {num.format(soon)}</Tag>}</>}
      footerEnd={creditLabel}>
    <CollapsiblePanel className="account-details">
      {a.login_expires_at && <p className="muted">登录有效期至 {date.format(new Date(a.login_expires_at))}{a.expired ? ' · 请前往 CPA OAuth 检查续期状态' : ''}</p>}
      {a.frozen && a.frozen_reason && <p className="muted">限制原因：{a.frozen_reason}</p>}
      <Toolbar>
        <label className="checkbox-label"><Checkbox checked={selected} onCheckedChange={onSelect} aria-label={`选中 ${a.label}`} />选中账号</label>
        <Button size="sm" disabled={pending !== null} onClick={() => setOutput(null)}>积分包</Button>
        {a.frozen && actionButton('恢复', async () => {
          const result = await api('unfreeze', a, { method: 'POST' });
          onAccountChange();
          return <p className="muted">{result.unfrozen ? '已恢复，可重新开启自动任务' : '这个账号没有被限制'}</p>;
        })}
        {actionButton('路由模型', async () => {
          const { models } = await api('models', a);
          return models.length ? <Toolbar>{models.map(model => <Tag key={model} size="small" className="font-mono">{model}</Tag>)}</Toolbar> : <p className="muted">CPA 未注册模型</p>;
        })}
        {canReadUsage(a) && <>
          {!a.team && actionButton('入账流水', async () => {
            const data = await api('grants', a);
            return <>
              <p className="muted">近 7 天已读入账{data.truncated && ' · 部分数据'}</p>
              {data.grants?.length ? <GrantTable grants={data.grants} /> : <p className="muted">未读取到入账记录</p>}
            </>;
          })}
          {a.team ? actionButton('组织额度', async () => {
            const org = await api('organization', a);
            return <>
              <p className="muted">月额度 {num.format(org.total)} · 已用 {num.format(org.used)} · 剩余 {num.format(org.left)}
                {org.resets_at && ` · ${date.format(new Date(org.resets_at))} 重置`}</p>
              {org.usage_error ? <p className="error">{org.usage_error}</p> : <>
                <p className="muted">近 7 天组织用量{org.usage_partial && ' · 部分数据'}</p>
                {org.days?.length ? <DataTable headers={['日期', '组织消耗积分']} rows={org.days.map(day => [day.name, num.format(day.credits)])} /> : <p className="muted">暂无已读取记录</p>}
              </>}
            </>;
          }) : actionButton('签到状态', async () => {
            const status = await api('checkin-status', a);
            return <p className="muted">{checkinLabel[status.status]}
              {status.credit != null && ` · 今日获得 ${num.format(status.credit)} 积分`}
              {status.streak != null && ` · 连签 ${num.format(status.streak)} 天`}
              {' · '}{date.format(new Date(status.at))} 查询</p>;
          })}
          {actionButton('官方模型／套餐', async () => {
            const data = await api('catalog', a);
            return <><p className="muted">{data.plan ? `当前套餐：${data.plan.name}` : data.plan_error || '未知套餐'}</p>
              <DataTable headers={['模型', '上下文', '推理档位', '基础倍率', '使用条件与优惠']} rows={data.models.map(m => {
                const levels = m.reasoning?.supportedEfforts?.length ? m.reasoning.supportedEfforts : m.reasoning?.effort ? [m.reasoning.effort] : [];
                const reasoning = levels.map(level => level === m.reasoning?.defaultEffort ? `${level}（默认）` : level).join(' / ');
                const tier = m.paid_only && data.plan?.paid === false ? '当前套餐不可用' : m.tier;
                const offers = m.offers?.map(offer => [offer.label, offer.rate === 0 ? '免费' : offer.rate == null ? '' : `×${num.format(offer.rate)}`, offer.windows?.join('、')].filter(Boolean).join(' ')).join('；');
                return [m.id === m.name ? m.id : `${m.name} · ${m.id}`, m.context ? num.format(m.context) : '—', reasoning || '—',
                  m.rate == null ? '—' : `×${num.format(m.rate)}`, [tier, offers || m.promo].filter(Boolean).join(' · ') || '—'];
              })} /></>;
          })}
          {actionButton('探活', async () => <p className="muted">官方登录有效 · {(await api('probe', a)).plan.name}</p>)}
          <UsageRangeSelect value={days} onChange={onDaysChange} />
          {actionButton('查用量', async () => {
            const u = await readBilling('usage', a, { days, detail: 100 });
            if (u.restricted && !a.frozen) onAccountChange();
            return <><p className="muted">{days} 天 · {num.format(u.requests)} 次请求 · {num.format(u.credits)} 积分{u.truncated ? '（仅显示已读取部分）' : ''}</p>
              <DataTable headers={['日期', '请求', '积分']} rows={u.days.map(r => [r.name, num.format(r.requests), num.format(r.credits)])} />
              <DataTable headers={['模型', '请求', '积分']} rows={u.models.map(r => [r.name, num.format(r.requests), num.format(r.credits)])} />
              <Collapsible>
                <CollapsibleTrigger render={<Button size="sm" variant="ghost" />}>请求明细 <DropdownCaret /></CollapsibleTrigger>
                <CollapsiblePanel><p className="text-caption text-muted-foreground">已读取的最新 100 条，不含提示词</p>
                  <DataTable headers={['时间（北京时间）', '模型', '积分', '客户端']} rows={(u.details ?? []).map(r => [r.time, r.model, r.unknown ? '未知' : num.format(r.credits), r.client || '—'])} />
                </CollapsiblePanel>
              </Collapsible></>;
          })}
        </>}
        {personal(a) && a.site === 'workbuddy' && actionButton('成长与旅行', async () => {
          const g = await api('growth', a);
          return <><p className="muted">{g.travel_error || `猫猫：${travelLabel[g.travel?.state ?? ''] || '未知'}${g.travel?.daily_limit_reached ? ' · 今日已达上限' : ''}`}</p>
            {g.tasks_error ? <p className="error">{g.tasks_error}</p> : <DataTable headers={['任务', '状态', '进度', '操作']} rows={g.tasks.map(t => {
              const action = t.can_claim ? 'claim' : t.can_accept ? 'accept' : '';
              const actionLabel = action === 'claim' ? '领奖' : '接取';
              const title = t.title && t.title !== t.code ? `${t.title} · ${t.code}` : t.code;
              const status = t.locked ? (t.unlock_at ? `锁定：${t.unlock_at}` : '锁定') : t.status || '—';
              const reason = t.reason || (t.supported === false ? '暂不支持同步' : '—');
              return [title, status, `${t.current} / ${t.target}`, action ? <Button size="sm" onClick={() => void show(action, async () => <ActionResult result={await api('tasks', a, { method: 'POST', body: { auth_index: a.auth_index, code: t.code, action } })} />)}>{actionLabel}</Button> : reason];
            })} />}</>;
        })}
        {personal(a) && actions.filter(([path]) => a.site === 'workbuddy' || (a.site === 'workbuddy-ai' && path === 'checkin')).map(([path, label]) => <Button key={path} size="sm" variant={path === 'adopt' ? 'destructive-ghost' : 'secondary'} disabled={pending !== null} loading={pending === label} onClick={async () => {
          if (!(await confirmAction({
            title: path === 'adopt' ? '确认领养猫猫' : `确认${label}`,
            message: path === 'adopt' ? `确认对「${a.label}」同意 WorkBuddy 的猫猫领养协议并尝试领养？` : `对「${a.label}」执行${label}？`,
            confirmLabel: path === 'adopt' ? '同意并领养' : '继续',
            danger: path === 'adopt',
          }))) return;
          void show(label, async () => <ActionResult result={await api(path, a, { method: 'POST' })} />);
        }}>{label}</Button>)}
      </Toolbar>
      <div className="account-output" aria-live="polite">{pending ? <p className="muted">正在处理…</p> : output ?? <Packages reading={reading} />}</div>
    </CollapsiblePanel>
    </EntityCard>
  </Collapsible>;
});
