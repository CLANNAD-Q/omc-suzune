import { useEffect, useState } from 'react';
import { api, date, type ActivityEvent, type Schedule } from '../api';
import type { Accounts } from '../accounts/store';
import { confirmAction } from '../ui/controls';
import { NumberStepper, Switch, TimeInput } from '../ui/fields';
import { historyRows, normalizeTimeValue, persistenceMessage, schedulePayload } from '../ui/state';
import { DataTable } from '../ui/table';
import { applySchedule, defaultSchedule } from './model';

const kinds: Record<string, string> = { checkin: '签到', travel: '旅行', adopt: '领养', tasks: '成长操作', 'task-sync': '成长同步' };
const timeError = '请输入有效时间（HH:MM）';

type Field = 'checkin' | 'tasks' | 'travel';
type Errors = Partial<Record<Field, string>>;
type Reply = { settings: Schedule; history: ActivityEvent[]; persistence?: { ok: boolean; error?: string; recovered?: string } };

export function SettingsPanel({ store }: { store: Accounts }) {
  const { accounts } = store.useSnapshot();
  const [schedule, setSchedule] = useState<Schedule>(defaultSchedule);
  const [checkinText, setCheckinText] = useState(defaultSchedule.checkin_at);
  const [tasksText, setTasksText] = useState(defaultSchedule.tasks_at);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [status, setStatus] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  function apply(reply: Reply) {
    const next: Schedule = applySchedule(reply.settings);
    setSchedule(next);
    setCheckinText(next.checkin_at);
    setTasksText(next.tasks_at);
    setEvents(reply.history ?? []);
    setStatus(persistenceMessage(reply.persistence));
    setErrors({});
    setLoaded(true);
  }

  async function reload() {
    setBusy(true);
    try {
      apply(await api('settings'));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '读取失败');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let alive = true;
    api('settings').then(reply => { if (alive) apply(reply); }, (e: unknown) => {
      if (alive) setStatus(e instanceof Error ? e.message : '读取失败');
    });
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
    const next: Errors = {};
    if (!checkinAt) next.checkin = timeError;
    if (!tasksAt) next.tasks = timeError;
    if (errors.travel) next.travel = errors.travel;
    setErrors(next);
    if (!checkinAt || !tasksAt || next.travel) {
      setStatus('请先修正标红的计划输入');
      return;
    }
    setBusy(true);
    try {
      apply(await api('settings', null, {
        method: 'POST',
        body: schedulePayload({
          checkin: schedule.auto_checkin,
          checkinAt,
          tasks: schedule.auto_tasks,
          tasksAt,
          travel: schedule.auto_travel,
          travelMinutes: schedule.travel_minutes,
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
      title: '清空自动活动记录',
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

  const rows = historyRows(events, {
    labelOf: index => accounts.find(account => account.auth_index === index)?.label ?? '账号已移除',
    kindOf: kind => kinds[kind] ?? kind,
    formatTime: at => date.format(new Date(at)),
  });

  return (
    <div className="panel">
      <div className="panel-head">
        <h2 className="panel-title">自动活动与记录</h2>
        <span className="panel-head-extra">
          <button id="refresh-settings" className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => void reload()}>刷新记录</button>
        </span>
      </div>
      <div className="panel-body">
        <p className="hint">仅处理已启用的国内个人账号，时间均为北京时间。旅行自动派出和领奖，不自动同意领养协议；成长仅接取任务和领取官方确认达标的奖励，实际任务需在 WorkBuddy 官方客户端完成。</p>
        <div className="setting-list">
          <div className="setting">
            <Switch id="auto-checkin" checked={schedule.auto_checkin} onChange={value => setSchedule(previous => ({ ...previous, auto_checkin: value }))} label="每日签到" />
            <span className="setting-name">每日签到</span>
            <TimeInput id="checkin-at" label="签到时间" text={checkinText} invalid={Boolean(errors.checkin)}
              onText={text => { setCheckinText(text); clearError('checkin'); }} onCommit={() => commitTime('checkin')} />
          </div>
          {errors.checkin ? <span className="field-error" id="checkin-at-error" role="alert">{errors.checkin}</span> : null}
          <div className="setting">
            <Switch id="auto-tasks" checked={schedule.auto_tasks} onChange={value => setSchedule(previous => ({ ...previous, auto_tasks: value }))} label="每日成长" />
            <span className="setting-name">每日成长</span>
            <TimeInput id="tasks-at" label="成长时间" text={tasksText} invalid={Boolean(errors.tasks)}
              onText={text => { setTasksText(text); clearError('tasks'); }} onCommit={() => commitTime('tasks')} />
          </div>
          {errors.tasks ? <span className="field-error" id="tasks-at-error" role="alert">{errors.tasks}</span> : null}
          <div className="setting">
            <Switch id="auto-travel" checked={schedule.auto_travel} onChange={value => setSchedule(previous => ({ ...previous, auto_travel: value }))} label="猫猫旅行" />
            <span className="setting-name">猫猫旅行</span>
            <NumberStepper id="travel-minutes" label="旅行间隔（分钟）" actionLabel="旅行间隔" min={5} max={1440} step={5}
              value={schedule.travel_minutes} invalid={Boolean(errors.travel)}
              onChange={value => setSchedule(previous => ({ ...previous, travel_minutes: value }))}
              onError={message => {
                setErrors(previous => {
                  const next = { ...previous };
                  if (message) next.travel = message;
                  else delete next.travel;
                  return next;
                });
              }} />
            <span className="setting-unit">分钟</span>
          </div>
          {errors.travel ? <span className="field-error" id="travel-minutes-error" role="alert">{errors.travel}</span> : null}
        </div>
        <div className="toolbar">
          <button id="save-settings" className="btn btn-primary" type="button" disabled={!loaded || busy} onClick={() => void save()}>保存计划</button>
          <button id="reset-settings" className="btn btn-ghost btn-sm" type="button" disabled={!loaded || busy} onClick={() => void reset()}>清空记录</button>
          <span id="settings-status" className="panel-meta-status" role="status" aria-live="polite">{status}</span>
        </div>
        <div id="history" className="panel-output">
          <DataTable headers={['时间', '账号', '操作', '结果']} rows={rows} />
        </div>
      </div>
    </div>
  );
}
