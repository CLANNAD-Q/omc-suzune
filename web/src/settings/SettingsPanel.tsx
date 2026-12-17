import { useEffect, useState } from 'react';
import { Panel } from '@/shared/components/common/Panel';
import { SettingRow } from '@/shared/components/common/SettingRow';
import { Switch } from '@/shared/components/common/Switch';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { NumberInput } from '@/shared/components/ui/number-input';
import { Segmented } from '@/shared/components/ui/segmented';
import { ActivityAccounts } from './ActivityAccounts';
import { api, date, type ActivityEvent, type Schedule } from '../api';
import type { Accounts } from '../accounts/store';
import { useConfirmAction } from '../ui/confirm';
import { TimeInput } from '../ui/fields';
import { historyRows, normalizeTimeValue, parseIntegerWithin, persistenceMessage, schedulePayload } from '../ui/state';
import { DataTable } from '../ui/table';
import { usePreference } from '../ui/usePreference';
import { applySchedule, defaultSchedule, resolveCheckinAccounts, resolveClaimAccounts, sameSelection } from './model';

const kinds: Record<string, string> = { checkin: '签到', travel: '旅行', adopt: '领养', tasks: '成长操作', 'task-sync': '成长同步', 'task-claim': '成长领奖' };
const timeError = '请输入有效时间（HH:MM）';

type Field = 'checkin' | 'checkinRandom' | 'tasks' | 'travel';
type Errors = Partial<Record<Field, string>>;
type Reply = { settings: Schedule; history: ActivityEvent[]; checkin_paused?: boolean; persistence?: { ok: boolean; error?: string; recovered?: string } };

export function SettingsPanel({ store }: { store: Accounts }) {
  const confirmAction = useConfirmAction();
  const { accounts, phase } = store.useSnapshot();
  const [schedule, setSchedule] = useState<Schedule>(defaultSchedule);
  const [checkinText, setCheckinText] = useState(defaultSchedule.checkin_at);
  const [checkinRandomText, setCheckinRandomText] = useState(String(defaultSchedule.checkin_random_minutes));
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
    store.setIndependentAccounts(resolveCheckinAccounts(saved, accounts));
  }

  function apply(reply: Reply) {
    const next: Schedule = applySchedule(reply.settings);
    setSchedule(next);
    setCheckinText(next.checkin_at);
    setCheckinRandomText(String(next.checkin_random_minutes ?? 0));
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

  function updateDraft(updater: (previous: Schedule) => Schedule) {
    setSchedule(updater);
    setStatus(previous => (previous === '计划已保存' || previous === '记录已清空' ? '' : previous));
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
    const checkinRandomMinutes = parseIntegerWithin(checkinRandomText, 0, 180);
    const tasksAt = normalizeTimeValue(tasksText);
    const travelMinutes = parseIntegerWithin(travelText, 5, 1440);
    const next: Errors = {};
    if (!checkinAt) next.checkin = timeError;
    if (checkinRandomMinutes === null) next.checkinRandom = '请输入 0–180 的整数';
    if (!tasksAt) next.tasks = timeError;
    if (travelMinutes === null) next.travel = '请输入 5–1440 的整数';
    setErrors(next);
    if (!checkinAt || checkinRandomMinutes === null || !tasksAt || travelMinutes === null) {
      setStatus('请先修正标红的计划输入');
      return;
    }
    setBusy(true);
    try {
      const reply = await api('settings', null, {
        method: 'POST',
        body: schedulePayload({
          checkin: false,
          checkinIntl: false,
          checkinByAccount: true,
          checkinAccounts: draftCheckinAccounts,
          claimAccounts: draftClaimAccounts,
          checkinAt,
          checkinRandomMinutes,
          tasks: false,
          tasksAt,
          travel: schedule.auto_travel,
          travelMinutes,
        }),
      });
      apply(reply);
      void store.refreshAccounts(resolveCheckinAccounts(applySchedule(reply.settings), accounts));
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
      const reply = await api('settings/reset', null, { method: 'POST', body: { confirm: true } });
      apply(reply);
      void store.refreshAccounts(resolveCheckinAccounts(applySchedule(reply.settings), accounts));
      setStatus('记录已清空');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '清空失败');
    } finally {
      setBusy(false);
    }
  }

  const filteredEvents = historyFilter === 'all' ? events : events.filter(event =>
    historyFilter === 'tasks' ? ['tasks', 'task-sync', 'task-claim'].includes(event.kind) : event.kind === historyFilter);
  const rows = historyRows(filteredEvents, {
    labelOf: index => accounts.find(account => account.auth_index === index)?.label ?? '账号已移除',
    kindOf: kind => kinds[kind] ?? kind,
    formatTime: at => date.format(new Date(at)),
  });
  const personalAccounts = accounts.filter(account => (account.site === 'workbuddy' || account.site === 'workbuddy-ai') && !account.team);
  const draftCheckinAccounts = resolveCheckinAccounts(schedule, personalAccounts);
  const savedCheckinAccounts = resolveCheckinAccounts(savedSchedule, personalAccounts);
  const draftClaimAccounts = resolveClaimAccounts(schedule, personalAccounts);
  const savedClaimAccounts = resolveClaimAccounts(savedSchedule, personalAccounts);
  const awaitingAccounts = !accounts.length && (phase === 'loading' || phase === 'error');
  const editingDisabled = !loaded || busy || awaitingAccounts;

  function setAccountSelection(checkins: Record<string, boolean>, claims: Record<string, boolean>) {
    updateDraft(previous => ({
      ...previous,
      checkin_by_account: true,
      checkin_accounts: checkins,
      auto_tasks: false,
      claim_accounts: claims,
    }));
  }

  const dirty = loaded && (
    !sameSelection(draftClaimAccounts, savedClaimAccounts) ||
    schedule.auto_travel !== savedSchedule.auto_travel ||
    checkinText !== savedSchedule.checkin_at ||
    checkinRandomText !== String(savedSchedule.checkin_random_minutes ?? 0) ||
    tasksText !== savedSchedule.tasks_at ||
    travelText !== String(savedSchedule.travel_minutes) ||
    !sameSelection(draftCheckinAccounts, savedCheckinAccounts)
  );
  const statusNotice = dirty && (!status || status === '计划已保存' || status === '记录已清空')
    ? '有未保存的更改，请点「保存计划」生效' : status;
  const timeChanged = checkinText !== savedSchedule.checkin_at || checkinRandomText !== String(savedSchedule.checkin_random_minutes ?? 0);

  return (
    <div className="settings-workspace">
      <Panel title={<h2>自动活动计划</h2>} className="panel-stack settings-config"
        extra={<Button id="save-settings" variant="primary" size="sm" disabled={editingDisabled} onClick={() => void save()}>保存计划</Button>}>
        <div className="settings-grid">
          <fieldset className="settings-rows" disabled={editingDisabled}>
            <legend className="text-body font-semibold">执行时间 <span className="text-caption font-normal text-muted-foreground">北京时间</span></legend>
            <SettingRow label={<label htmlFor="checkin-at">签到时间</label>} control={
              <TimeInput id="checkin-at" label="签到时间" text={checkinText} invalid={Boolean(errors.checkin)}
                onText={value => { setCheckinText(value); clearError('checkin'); }} onCommit={() => commitTime('checkin')} />
            } />
            {errors.checkin && <p className="settings-inline-notice text-caption text-danger" id="checkin-at-error" role="alert">{errors.checkin}</p>}
            <SettingRow label={<label htmlFor="checkin-random">签到随机延迟</label>} description="设为 0 则按固定时间签到。" control={
              <NumberInput<string> id="checkin-random" aria-label="签到随机延迟（分钟）" aria-describedby={errors.checkinRandom ? 'checkin-random-error' : undefined}
                className="schedule-interval" size="sm" min={0} max={180} step={5} precision={0} stringMode suffix="分钟"
                value={checkinRandomText} status={errors.checkinRandom ? 'error' : undefined}
                onChange={value => { setCheckinRandomText(value ?? ''); clearError('checkinRandom'); }} />
            } />
            {errors.checkinRandom && <p className="settings-inline-notice text-caption text-danger" id="checkin-random-error" role="alert">{errors.checkinRandom}</p>}
            <SettingRow label={<label htmlFor="tasks-at">领奖时间</label>} description="仅领国内版已达标的成长奖励，不接任务。" control={
              <TimeInput id="tasks-at" label="领奖时间" text={tasksText} invalid={Boolean(errors.tasks)}
                onText={value => { setTasksText(value); clearError('tasks'); }} onCommit={() => commitTime('tasks')} />
            } />
            {errors.tasks && <p className="settings-inline-notice text-caption text-danger" id="tasks-at-error" role="alert">{errors.tasks}</p>}
            <SettingRow label={<label htmlFor="auto-travel">猫猫旅行</label>} description="开启后，所有已启用的国内个人账号都会参与。" control={<Toolbar>
              <NumberInput<string> id="travel-minutes" aria-label="旅行间隔（分钟）" aria-describedby={errors.travel ? 'travel-minutes-error' : undefined}
                className="schedule-interval" size="sm" min={5} max={1440} step={5} precision={0} stringMode suffix="分钟"
                value={travelText} status={errors.travel ? 'error' : undefined}
                onChange={value => { setTravelText(value ?? ''); clearError('travel'); }} />
              <Switch id="auto-travel" checked={schedule.auto_travel} onChange={value => updateDraft(previous => ({ ...previous, auto_travel: value }))} />
            </Toolbar>} />
            {errors.travel && <p className="settings-inline-notice text-caption text-danger" id="travel-minutes-error" role="alert">{errors.travel}</p>}
          </fieldset>
          <ActivityAccounts accounts={personalAccounts} checkins={draftCheckinAccounts} claims={draftClaimAccounts}
            savedCheckins={timeChanged ? {} : savedCheckinAccounts} disabled={editingDisabled} onChange={setAccountSelection} />
        </div>
        {statusNotice && <p className="text-caption text-muted-foreground" role="status" aria-live="polite">{statusNotice}</p>}
        {checkinPaused && <p className="text-caption text-warn" role="status">今日签到已暂停，请在官方客户端确认。</p>}
      </Panel>
      <Panel className="panel-stack settings-history" title={<h3>执行历史</h3>}
        extra={<Toolbar>
          <Segmented aria-label="历史筛选" size="sm" value={historyFilter} onChange={setHistoryFilter} options={[
            { value: 'all', label: '全部' }, { value: 'checkin', label: '签到' }, { value: 'tasks', label: '成长' }, { value: 'travel', label: '旅行' },
          ]} />
          <Button id="refresh-settings" variant="ghost" size="sm" disabled={busy} onClick={() => void reload()}>刷新记录</Button>
        </Toolbar>}>
        <div className="history-table-cap"><DataTable headers={['时间', '账号', '操作', '结果']} rows={rows} /></div>
      </Panel>
      <Toolbar end={<Button id="reset-settings" variant="destructive-ghost" size="sm" disabled={!loaded || busy} onClick={() => void reset()}>清空记录</Button>}>
        <span className="text-caption text-muted-foreground">清空记录会同时关闭全部计划，保留账号限制与当日签到保护。</span>
      </Toolbar>
    </div>
  );
}
