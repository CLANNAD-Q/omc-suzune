import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { StatusLabel } from '@/shared/components/common/StatusLabel';
import { api, date, num, type Account, type Credits } from '../api';
import { accountStatus, sites, type CreditReading } from './model';
import { confirmAction } from '../ui/controls';

const personalCN = (a: Account) => !a.disabled && !a.team && a.site === 'workbuddy';
const travelLabel: Record<string, string> = { no_pet: '尚未领养', idle: '在家', traveling: '旅行中', arrived: '可领奖' };
const actions = [['checkin', '手动签到'], ['travel', '推进旅行'], ['adopt', '领养猫猫'], ['task-sync', '同步成长']] as const;

function Table({ columns, rows }: { columns: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return <p className="muted">暂无数据</p>;
  return <div className="table-wrap"><table>
    <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
    <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
  </table></div>;
}

function Packages({ credits }: { credits?: CreditReading }) {
  if (!credits || 'error' in credits) return <p className="muted">{credits?.error || '暂无积分数据'}</p>;
  return <Table columns={['积分包', '剩余', '总量', '最近到期']} rows={credits.packages.map(p => [p.name, num.format(p.left), num.format(p.total), p.expires ? date.format(new Date(p.expires)) : '—'])} />;
}

function UsageRangeSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const options = [1, 7, 30];

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    const closeOnPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !root.current?.contains(event.target)) setOpen(false);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', closeOnPointer);
    document.addEventListener('keydown', closeOnKey);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointer);
      document.removeEventListener('keydown', closeOnKey);
    };
  }, [open]);

  const choose = (next: number) => {
    onChange(String(next));
    setOpen(false);
    trigger.current?.focus();
  };

  return <div className="usage-range" ref={root} onBlur={event => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <Button
      ref={trigger}
      size="sm"
      variant="filled"
      className="usage-range-trigger"
      aria-label="用量时间范围"
      aria-haspopup="listbox"
      aria-expanded={open}
      icon={<ChevronDown size={14} aria-hidden="true" />}
      iconPlacement="end"
      onClick={() => setOpen(current => !current)}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        setOpen(true);
      }}
    >{value} 天</Button>
    {open && <div className="usage-range-menu" ref={menu} role="listbox" aria-label="用量时间范围">
      {options.map((n, index) => <button
        key={n}
        type="button"
        role="option"
        className="usage-range-option"
        aria-selected={String(n) === value}
        onClick={() => choose(n)}
        onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const items = menu.current?.querySelectorAll<HTMLButtonElement>('[role="option"]');
          if (!items?.length) return;
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}
      >{n} 天</button>)}
    </div>}
  </div>;
}
export function AccountCard({ account: a, reading, selected, onSelect }: { account: Account; reading?: CreditReading; selected: boolean; onSelect: (checked: boolean) => void }) {
  const [label, tone] = accountStatus(a);
  const [days, setDays] = useState('7');
  const [output, setOutput] = useState<ReactNode>(null);
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const credits: Credits | undefined = reading && !('error' in reading) ? reading : undefined;

  async function show(label: string, read: () => ReactNode | Promise<ReactNode>) {
    if (busy.current) return;
    busy.current = true;
    setPending(label);
    try { setOutput(await read()); }
    catch (e) { setOutput(<p className="error">{e instanceof Error ? e.message : '请求失败'}</p>); }
    finally { busy.current = false; setPending(null); }
  }

  const actionButton = (label: string, run: () => ReactNode | Promise<ReactNode>, danger = false) => (
    <Button key={label} size="sm" variant={danger ? 'destructive-ghost' : 'secondary'} disabled={pending !== null} loading={pending === label} onClick={() => void show(label, run)}>{label}</Button>
  );

  return <details className="account">
    <summary className="account-head">
      <span className="caret" aria-hidden="true" />
      <span className="account-id">
        <span className="account-name">{a.label}</span>
        <span className="account-meta"><StatusLabel size="small" tone={tone}>{label}</StatusLabel><span className="badge">{a.site === 'workbuddy' || a.site === 'workbuddy-ai' ? sites[a.site] : '地区未知'}</span>{a.team && <span className="badge">企业</span>}</span>
      </span>
      {reading && 'error' in reading ? <span className="account-credit is-error">{reading.error}</span> : a.team ? <span className="account-credit is-error">凭证页</span> : <span className="account-credit">{credits ? <>{num.format(credits.balance)} <small>积分</small>{credits.truncated && <small>部分</small>}</> : '—'}</span>}
    </summary>
    <div className="account-body">
      <div className="toolbar">
        <span className="switch-row"><Checkbox checked={selected} onCheckedChange={onSelect} aria-label={`选中 ${a.label}`} /><span>选中账号</span></span>
        <Button size="sm" disabled={pending !== null} onClick={() => setOutput(null)}>积分包</Button>
        {actionButton('路由模型', async () => {
          const { models } = await api('models', a);
          return models.length ? <div className="chips">{models.map(model => <span key={model} className="chip">{model}</span>)}</div> : <p className="muted">CPA 未注册模型</p>;
        })}
        {!a.disabled && a.site && <>
          {actionButton('官方模型／套餐', async () => {
            const data = await api('catalog', a);
            return <><p className="muted">{data.plan ? `当前套餐：${data.plan.name}` : data.plan_error || '未知套餐'}</p>
              <Table columns={['模型', '上下文', '积分倍率', '档位／优惠']} rows={data.models.map(m => [m.id === m.name ? m.id : `${m.name} · ${m.id}`, m.context ? num.format(m.context) : '—', m.rate == null ? '—' : `×${num.format(m.rate)}`, [m.tier, m.promo].filter(Boolean).join(' · ') || '—'])} /></>;
          })}
          {actionButton('探活', async () => <p className="muted">官方登录有效 · {(await api('probe', a)).plan.name}</p>)}
          <UsageRangeSelect value={days} onChange={setDays} />
          {actionButton('查用量', async () => {
            const u = await api('usage', a, { days, detail: 100 });
            return <><p className="muted">{num.format(u.requests)} 次请求 · {num.format(u.credits)} 积分{u.truncated ? '（仅显示已读取部分）' : ''}</p>
              <Table columns={['日期', '请求', '积分']} rows={u.days.map(r => [r.name, num.format(r.requests), num.format(r.credits)])} />
              <Table columns={['模型', '请求', '积分']} rows={u.models.map(r => [r.name, num.format(r.requests), num.format(r.credits)])} />
              <details className="subdetails"><summary>请求明细（已读取的最新 100 条，不含提示词）</summary>
                <Table columns={['时间（北京时间）', '模型', '积分', '客户端']} rows={(u.details ?? []).map(r => [r.time, r.model, num.format(r.credits), r.client || '—'])} />
              </details></>;
          })}
        </>}
        {personalCN(a) && <>
          {actionButton('成长与旅行', async () => {
            const g = await api('growth', a);
            return <><p className="muted">{g.travel_error || `猫猫：${travelLabel[g.travel?.state ?? ''] || '未知'}${g.travel?.daily_limit_reached ? ' · 今日已达上限' : ''}`}</p>
              {g.tasks_error ? <p className="error">{g.tasks_error}</p> : <Table columns={['任务', '状态', '进度', '操作']} rows={g.tasks.map(t => {
                const action = t.can_claim ? 'claim' : t.can_accept ? 'accept' : '';
                return [t.code, t.locked ? '锁定' : t.status || '—', `${t.current} / ${t.target}`, action ? <Button size="sm" onClick={() => void show(action, async () => <p className="muted">{(await api('tasks', a, { method: 'POST', body: { auth_index: a.auth_index, code: t.code, action } })).message}</p>)}>{action === 'claim' ? '领奖' : '接取'}</Button> : '—'];
              })} />}</>;
          })}
          {actions.map(([path, label]) => <Button key={path} size="sm" variant={path === 'adopt' ? 'destructive-ghost' : 'secondary'} disabled={pending !== null} loading={pending === label} onClick={async () => {
            if (!(await confirmAction({
              title: path === 'adopt' ? '确认领养猫猫' : `确认${label}`,
              message: path === 'adopt' ? `确认对「${a.label}」同意 WorkBuddy 的猫猫领养协议并尝试领养？` : `对「${a.label}」执行${label}？`,
              confirmLabel: path === 'adopt' ? '同意并领养' : '继续',
              danger: path === 'adopt',
            }))) return;
            void show(label, async () => <p className="muted">{(await api(path, a, { method: 'POST' })).message}</p>);
          }}>{label}</Button>)}
        </>}
      </div>
      <div className="account-output" aria-live="polite">{pending ? <p className="muted">正在处理…</p> : output ?? <Packages credits={reading} />}</div>
    </div>
  </details>;
}
