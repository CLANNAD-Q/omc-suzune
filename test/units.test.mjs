import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampWithin,
  historyRows,
  nextTabIndex,
  normalizeTimeValue,
  parseIntegerWithin,
  persistenceMessage,
  schedulePayload,
} from '../web/src/ui/state.js';
import { batchMessage, batchProgress, batchTargets, importSummary } from '../web/src/pool/model.js';
import { applySchedule, defaultSchedule } from '../web/src/settings/model.js';

test('normalizeTimeValue accepts the shapes users type', () => {
  assert.equal(normalizeTimeValue('9:05'), '09:05');
  assert.equal(normalizeTimeValue('09:05'), '09:05');
  assert.equal(normalizeTimeValue(' 0905 '), '09:05');
  assert.equal(normalizeTimeValue('23:59'), '23:59');
});

test('normalizeTimeValue rejects out-of-range and partial input', () => {
  assert.equal(normalizeTimeValue('24:00'), null);
  assert.equal(normalizeTimeValue('09:60'), null);
  assert.equal(normalizeTimeValue('9:5'), null);
  assert.equal(normalizeTimeValue(''), null);
  assert.equal(normalizeTimeValue('900'), null);
});

test('parseIntegerWithin only accepts plain integers in range', () => {
  assert.equal(parseIntegerWithin('30', 5, 1440), 30);
  assert.equal(parseIntegerWithin(' 5 ', 5, 1440), 5);
  assert.equal(parseIntegerWithin('1441', 5, 1440), null);
  assert.equal(parseIntegerWithin('0', 5, 1440), null);
  assert.equal(parseIntegerWithin('30.5', 5, 1440), null);
  assert.equal(parseIntegerWithin('-5', 5, 1440), null);
  assert.equal(parseIntegerWithin('', 5, 1440), null);
});

test('clampWithin keeps stepper values inside their bounds', () => {
  assert.equal(clampWithin(3, 5, 10), 5);
  assert.equal(clampWithin(11, 5, 10), 10);
  assert.equal(clampWithin(7, 5, 10), 7);
});

test('nextTabIndex wraps in both directions and ignores other keys', () => {
  assert.equal(nextTabIndex(0, 3, 'ArrowRight'), 1);
  assert.equal(nextTabIndex(2, 3, 'ArrowRight'), 0);
  assert.equal(nextTabIndex(0, 3, 'ArrowLeft'), 2);
  assert.equal(nextTabIndex(1, 3, 'ArrowLeft'), 0);
  assert.equal(nextTabIndex(1, 3, 'Enter'), 1);
  assert.equal(nextTabIndex(-1, 3, 'ArrowRight'), 1);
  assert.equal(nextTabIndex(0, 0, 'ArrowRight'), 0);
});

test('persistenceMessage explains failures and recoveries', () => {
  assert.equal(persistenceMessage(undefined), '');
  assert.equal(persistenceMessage({ ok: true }), '');
  assert.match(persistenceMessage({ ok: false }), /无法持久化/);
  assert.match(persistenceMessage({ ok: false, error: '状态目录不可写' }), /状态目录不可写/);
  assert.match(persistenceMessage({ ok: true, recovered: 'state.json.corrupt-1' }), /state\.json\.corrupt-1/);
});

test('historyRows projects events in order without inventing fields', () => {
  const rows = historyRows(
    [
      { at: '2026-12-01T01:00:00Z', auth_index: 'wb1', kind: 'checkin', outcome: 'done', message: '签到成功', auto: true },
      { at: '2026-12-01T02:00:00Z', auth_index: 'gone', kind: 'travel', outcome: 'failed', message: '失败', auto: false },
    ],
    { labelOf: index => (index === 'wb1' ? '示例' : '账号已移除'), kindOf: kind => ({ checkin: '签到', travel: '旅行' })[kind] ?? kind, formatTime: at => at },
  );
  assert.deepEqual(rows, [
    ['2026-12-01T01:00:00Z', '示例', '自动签到', '签到成功'],
    ['2026-12-01T02:00:00Z', '账号已移除', '手动旅行', '失败'],
  ]);
  assert.deepEqual(historyRows(undefined, { labelOf: () => '', kindOf: () => '', formatTime: () => '' }), []);
});

test('schedulePayload normalises the form into the wire shape', () => {
  assert.deepEqual(
    schedulePayload({ checkin: 1, tasks: 0, travel: true, checkinAt: '09:05', tasksAt: '09:10', travelMinutes: 30 }),
    { auto_checkin: true, checkin_at: '09:05', auto_tasks: false, tasks_at: '09:10', auto_travel: true, travel_minutes: 30 },
  );
});

test('batchTargets only covers selected, enabled accounts that suit the action', () => {
  const accounts = [
    { auth_index: 'cn', label: '国内', site: 'workbuddy', status: 'active' },
    { auth_index: 'intl', label: '国际', site: 'workbuddy-ai', status: 'active' },
    { auth_index: 'team', label: '企业', site: 'workbuddy', status: 'active', team: true },
    { auth_index: 'off', label: '停用', site: 'workbuddy', status: 'active', disabled: true },
    { auth_index: 'frozen', label: '限制', site: 'workbuddy', status: 'active', frozen: true },
    { auth_index: 'plain', label: '无站点', status: 'active' },
    { auth_index: 'unpicked', label: '未选', site: 'workbuddy', status: 'active' },
  ];
  const selected = new Set(['cn', 'intl', 'team', 'off', 'plain', 'frozen']);
  assert.deepEqual(batchTargets(accounts, selected, 'probe').map(a => a.auth_index), ['cn', 'intl', 'team', 'frozen']);
  assert.deepEqual(batchTargets(accounts, selected, 'checkin').map(a => a.auth_index), ['cn']);
  assert.deepEqual(batchTargets(accounts, new Set(), 'checkin'), []);
});

test('batch feedback keeps the legacy wording', () => {
  assert.equal(batchProgress('批量签到', 1, 3), '批量签到 1 / 3…');
  assert.equal(batchMessage({ plan: { name: 'Example' } }), '登录有效 · Example');
  assert.equal(batchMessage({ message: '签到成功' }), '签到成功');
  assert.equal(batchMessage({ message: '签到成功', history_warning: '记录未保存' }), '签到成功（记录未保存）');
  assert.equal(batchMessage(undefined), '登录有效');
  assert.equal(importSummary({ added: 1, disabled: 1, duplicate: 2, invalid: 0, failed: 0 }), '新增 1（停用 1）· 重复 2 · 无效 0 · 失败 0');
  assert.equal(importSummary({}), '新增 0（停用 0）· 重复 0 · 无效 0 · 失败 0');
});

test('applySchedule repairs partial or invalid stored settings', () => {
  assert.deepEqual(applySchedule(undefined), defaultSchedule);
  assert.deepEqual(applySchedule({ auto_checkin: 1, checkin_at: '07:30', travel_minutes: 0 }), {
    ...defaultSchedule, auto_checkin: true, checkin_at: '07:30',
  });
  assert.deepEqual(applySchedule({ auto_travel: 'yes', travel_minutes: 1441, tasks_at: '' }), {
    ...defaultSchedule, auto_travel: true,
  });
  assert.equal(applySchedule({ travel_minutes: 45 }).travel_minutes, 45);
});
