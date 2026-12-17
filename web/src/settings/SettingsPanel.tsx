import { useEffect, useState } from 'react';
import { Panel } from '@/shared/components/common/Panel';
import { SettingRow } from '@/shared/components/common/SettingRow';
import { Switch } from '@/shared/components/common/Switch';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { NumberInput } from '@/shared/components/ui/number-input';
import { Segmented } from '@/shared/components/ui/segmented';
import { api, beijingDay, date, type ActivityEvent, type Schedule } from '../api';
import type { Accounts } from '../accounts/store';
import { useConfirmAction } from '../ui/confirm';
import { TimeInput } from '../ui/fields';
import { historyRows, normalizeTimeValue, parseIntegerWithin, persistenceMessage, schedulePayload } from '../ui/state';
import { DataTable } from '../ui/table';
import { usePreference } from '../ui/usePreference';
import { applySchedule, defaultSchedule } from './model';

const kinds: Record<string, string> = { checkin: '签到', travel: '旅行', adopt: '领养', tasks: '成长操作', 'task-sync': '成长同步' };
const timeError = '请输入有效时间（HH:MM）';

type Field = 'checkin' | 'tasks' | 'travel';
type Errors = Partial<Record<Field, string>>;
type Reply = { settings: Schedule; history: ActivityEvent[]; checkin_paused?: boolean; persistence?: { ok: boolean; error?: string; recovered?: string } };

export function SettingsPanel({ store }: { store: Accounts }) {
  const confirmAction = useConfirmAction();
  const { accounts } = store.useSnapshot();
  const [schedule, setSchedule] = useState<Schedule>(defaultSchedule);
  const [checkinText, setCheckinText] = useState(defaultSchedule.checkin_at);
  const [tasksText, setTasksText] = useState(defaultSchedule.tasks_at);
  const [travelText, setTravelText] = useState(String(defaultSchedule.travel_minutes));
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [savedSchedule, setSavedSchedule] = useState<Schedule>(defaultSchedule);
  const [checkinPaused, setCheckinPaused] = useState(false);
  const [status, setStatus] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(true);
  const [historyFilter, setHistoryFilter] = usePreference('history.filter', ['all', 'checkin', 'tasks', 'travel']);

  function applyHistory(reply: Reply) {
    const saved = applySchedule(reply.settings);
    setEvents(reply.history ?? []);
    setSavedSchedule(saved);
    setCheckinPaused(reply.checkin_paused === true);
    setStatus(persistenceMessage(reply.persistence));
    store.setIndependentAccounts(saved.independent_accounts ?? {});
  }

  function apply(reply: Reply) {
    const next: Schedule = applySchedule(reply.settings);
    setSchedule(next);
    setCheckinText(next.checkin_at);
    setTasksText(next.tasks_at);
    setTravelText(String(next.travel_minutes));
    applyHistory(reply);
    setErrors({});
    setLoaded(true);
  }

  async function reload() {
    setBusy(true);
    try {
      const reply = await api('settings');
      if (loaded) applyHistory(reply);
      else apply(reply);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '读取失败');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let alive = true;
    api('settings')
      .then(reply => { if (alive) apply(reply); })
      .catch((e: unknown) => { if (alive) setStatus(e instanceof Error ? e.message : '读取失败'); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, []);

  function clearError(field: Field) {
    setErrors(previous => {
      if (!previous[field]) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  function commitTime(field: 'checkin' | 'tasks') {
    const parsed = normalizeTimeValue(field === 'checkin' ? checkinText : tasksText);
    if (!parsed) {
      setErrors(previous => ({ ...previous, [field]: timeError }));
      return false;
    }
    clearError(field);
    if (field === 'checkin') setCheckinText(parsed);
    else setTasksText(parsed);
    return true;
  }

  async function save() {
    const checkinAt = normalizeTimeValue(checkinText);
    const tasksAt = normalizeTimeValue(tasksText);
    const travelMinutes = parseIntegerWithin(travelText, 5, 1440);
    const next: Errors = {};
    if (!checkinAt) next.checkin = timeError;
    if (!tasksAt) next.tasks = timeError;
    if (travelMinutes === null) next.travel = '请输入 5–1440 的整数';
    setErrors(next);
    if (!checkinAt || !tasksAt || travelMinutes === null) {
      setStatus('请先修正标红的计划输入');
      return;
    }
    setBusy(true);
    try {
      apply(await api('settings', null, {
        method: 'POST',
        body: schedulePayload({
          checkin: schedule.auto_checkin,
          checkinIntl: schedule.auto_checkin_intl,
          checkinAt,
          tasks: schedule.auto_tasks,
          tasksAt,
          travel: schedule.auto_travel,
          travelMinutes,
          independentAccounts: schedule.independent_accounts,
        }),
      }));
      setStatus('计划已保存');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    const confirmed = await confirmAction({
      title: '清空记录？',
      message: '将删除已保存的计划、执行历史与时段占位，恢复为默认关闭。账号限制会保留。此操作不可撤销。',
      confirmLabel: '清空',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      apply(await api('settings/reset', null, { method: 'POST', body: { confirm: true } }));
      setStatus('记录已清空');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '清空失败');
    } finally {
      setBusy(false);
    }
  }

  const filteredEvents = historyFilter === 'all' ? events : events.filter(event => historyFilter === 'tasks' ? event.kind === 'tasks' || event.kind === 'task-sync' : event.kind === historyFilter);
  const rows = historyRows(filteredEvents, {
    labelOf: index => accounts.find(account => account.auth_index === index)?.label ?? '账号已移除',
    kindOf: kind => kinds[kind] ?? kind,
    formatTime: at => date.format(new Date(at)),
  });
  const today = beijingDay.format(new Date());
  const latestCheckin = new Map<string, ActivityEvent>();
  for (const event of events) {
    if (event.kind === 'checkin' && !latestCheckin.has(event.auth_index) && beijingDay.format(new Date(event.at)) === today) {
      latestCheckin.set(event.auth_index, event);
    }
  }
  const checkinRows = accounts.filter(account => (account.site === 'workbuddy' || account.site === 'workbuddy-ai') && !account.team).map(account => {
    const intl = account.site === 'workbuddy-ai';
    const enabled = intl ? savedSchedule.auto_checkin_intl : savedSchedule.auto_checkin;
    const savedIndependent = savedSchedule.independent_accounts?.[account.auth_index] === true;
    const draftIndependent = schedule.independent_accounts?.[account.auth_index] === true;
    const latest = latestCheckin.get(account.auth_index);
    const state = account.expired || account.unavailable ? '登录不可用'
      : account.frozen ? '账号已限制'
      : account.disabled && !savedIndependent ? '账号已停用'
      : checkinPaused ? '当天已暂停'
      : !(enabled || savedIndependent) ? '自动签到关闭'
      : latest ? (account.disabled ? '已停用 · 当天已有执行记录' : '当天已有执行记录')
      : `${account.disabled ? '已停用（独立）· ' : ''}每日 ${savedSchedule.checkin_at}`;
    return [
      account.label,
      intl ? '国际版' : '国内版',
      <Switch
        key={account.auth_index}
        aria-label={`${account.label} 独立活动`}
        checked={draftIndependent}
        disabled={!loaded || busy}
        onChange={value => setSchedule(previous => {
          const next = { ...(previous.independent_accounts ?? {}) };
          if (value) next[account.auth_index] = true;
          else delete next[account.auth_index];
          return { ...previous, independent_accounts: next };
        })}
      />,
      state,
      latest ? date.format(new Date(latest.at)) : '—',
      latest?.message || '—',
    ];
  });

  return (
    <div className="settings-workspace">
      <Panel title={<h2>自动活动与记录</h2>} className="panel-stack settings-config"
        extra={<Button id="refresh-settings" variant="ghost" size="sm" disabled={busy} onClick={() => void reload()}>刷新记录</Button>}>
        <p className="text-caption text-muted-foreground">国内版与国际版共用签到时间，时间均为北京时间。活动仅适用于个人账号，成长和旅行仅限国内版；开启账号「独立活动」后，即使该账号已停用或未开总签到开关，也可在凭据有效时执行并保持停用。</p>
        <fieldset className="settings-rows" disabled={!loaded || busy}>
          <SettingRow label={<label htmlFor="checkin-at">签到时间</label>} control={
            <TimeInput id="checkin-at" label="签到时间" text={checkinText} invalid={Boolean(errors.checkin)}
              onText={value => { setCheckinText(value); clearError('checkin'); }} onCommit={() => commitTime('checkin')} />
          } />
          {errors.checkin && <p className="settings-inline-notice text-caption text-danger" id="checkin-at-error" role="alert">{errors.checkin}</p>}
          <SettingRow label={<label htmlFor="auto-checkin">国内版自动签到</label>} control={
            <Switch id="auto-checkin" checked={schedule.auto_checkin} onChange={value => setSchedule(previous => ({ ...previous, auto_checkin: value }))} />
          } />
          <SettingRow label={<label htmlFor="auto-checkin-intl">国际版自动签到</label>} control={
            <Switch id="auto-checkin-intl" checked={schedule.auto_checkin_intl} onChange={value => setSchedule(previous => ({ ...previous, auto_checkin_intl: value }))} />
          } />
          <SettingRow label={<label htmlFor="auto-tasks">每日成长</label>} control={<Toolbar>
            <TimeInput id="tasks-at" label="成长时间" text={tasksText} invalid={Boolean(errors.tasks)}
              onText={value => { setTasksText(value); clearError('tasks'); }} onCommit={() => commitTime('tasks')} />
            <Switch id="auto-tasks" checked={schedule.auto_tasks} onChange={value => setSchedule(previous => ({ ...previous, auto_tasks: value }))} />
          </Toolbar>} />
          {errors.tasks && <p className="settings-inline-notice text-caption text-danger" id="tasks-at-error" role="alert">{errors.tasks}</p>}
          <SettingRow label={<label htmlFor="auto-travel">猫猫旅行</label>} control={<Toolbar>
            <NumberInput<string> id="travel-minutes" aria-label="旅行间隔（分钟）" aria-describedby={errors.travel ? 'travel-minutes-error' : undefined}
              className="schedule-interval" size="sm" min={5} max={1440} step={5} precision={0} stringMode suffix="分钟"
              value={travelText} status={errors.travel ? 'error' : undefined}
              onChange={value => { setTravelText(value ?? ''); clearError('travel'); }} />
            <Switch id="auto-travel" checked={schedule.auto_travel} onChange={value => setSchedule(previous => ({ ...previous, auto_travel: value }))} />
          </Toolbar>} />
          {errors.travel && <p className="settings-inline-notice text-caption text-danger" id="travel-minutes-error" role="alert">{errors.travel}</p>}
        </fieldset>
        <Toolbar>
          <Button id="save-settings" variant="primary" size="sm" disabled={!loaded || busy} onClick={() => void save()}>保存计划</Button>
          <Button id="reset-settings" variant="destructive-ghost" size="sm" disabled={!loaded || busy} onClick={() => void reset()}>清空记录</Button>
          <span className="text-caption text-muted-foreground" role="status" aria-live="polite">{status}</span>
        </Toolbar>
      </Panel>
      <div className="settings-records">
        {loaded && checkinRows.length > 0 && <Panel className="panel-stack" title={<h3>签到诊断</h3>}>
          <DataTable headers={['账号', '地区', '独立活动', '计划状态（北京时间）', '今天最近一次', '结果']} rows={checkinRows} />
        </Panel>}
        <Panel className="panel-stack" title={<h3>执行历史</h3>}
          extra={<Segmented aria-label="历史筛选" size="sm" value={historyFilter} onChange={setHistoryFilter} options={[
            { value: 'all', label: '全部' }, { value: 'checkin', label: '签到' }, { value: 'tasks', label: '成长' }, { value: 'travel', label: '旅行' },
          ]} />}>
          <div className="history-table-cap"><DataTable headers={['时间', '账号', '操作', '结果']} rows={rows} /></div>
        </Panel>
      </div>
    </div>
  );
}
