import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  historyRows,
  normalizeTimeValue,
  parseIntegerWithin,
  persistenceMessage,
  schedulePayload,
} from '../web/src/ui/state.js';
import { batchMessage, batchProgress, batchTargets, importSummary, planImport } from '../web/src/pool/model.js';
import { applySchedule, defaultSchedule, resolveCheckinAccounts, resolveClaimAccounts, sameSelection } from '../web/src/settings/model.js';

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
    schedulePayload({ checkin: 1, checkinIntl: true, tasks: 0, travel: true, checkinAt: '09:05', tasksAt: '09:10', travelMinutes: 30 }),
    { auto_checkin: true, auto_checkin_intl: true, checkin_at: '09:05', auto_tasks: false, tasks_at: '09:10', auto_travel: true, travel_minutes: 30 },
  );
  assert.deepEqual(
    schedulePayload({
      checkin: false, checkinIntl: false, tasks: false, travel: false, checkinAt: '09:05', checkinRandomMinutes: 0, tasksAt: '09:10', travelMinutes: 30,
    }),
    { auto_checkin: false, auto_checkin_intl: false, checkin_at: '09:05', auto_tasks: false, tasks_at: '09:10', auto_travel: false, travel_minutes: 30, checkin_random_minutes: 0 },
  );
  assert.deepEqual(
    schedulePayload({
      checkin: false, checkinIntl: false, checkinByAccount: true, checkinAccounts: { a: true, b: false },
      tasks: false, travel: false, checkinAt: '09:05', checkinRandomMinutes: 30, tasksAt: '09:10', travelMinutes: 30,
    }),
    { auto_checkin: false, auto_checkin_intl: false, checkin_by_account: true, checkin_accounts: { a: true }, checkin_at: '09:05', auto_tasks: false, tasks_at: '09:10', auto_travel: false, travel_minutes: 30, checkin_random_minutes: 30 },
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
  assert.deepEqual(batchTargets(accounts, selected, 'checkin').map(a => a.auth_index), ['cn', 'intl']);
  assert.deepEqual(batchTargets(accounts, selected, 'task-sync').map(a => a.auth_index), ['cn']);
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

test('import planning respects UTF-8 request limits and preserves legacy provider keys', () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ uid: String(i), label: '积'.repeat(2000) }));
  const batches = planImport({ accounts: rows }, false);
  assert.ok(batches.length >= 2);
  assert.deepEqual(batches.flatMap(batch => batch.data), rows);
  for (const batch of batches) {
    assert.ok(batch.data.length <= 100);
    assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= 512 * 1024);
    assert.equal(batch.enable, false);
  }
  const legacy = { 'workbuddy#account': { type: 'oauth', uid: 'legacy', access: 'fixture' } };
  assert.deepEqual(planImport(legacy, true), [{ data: legacy, enable: true }]);
  assert.throws(() => planImport({ accounts: [{ label: '积'.repeat(180_000) }] }, false), /超过导入大小限制/);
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
  assert.equal(applySchedule({ checkin_random_minutes: 30 }).checkin_random_minutes, 30);
  assert.equal(applySchedule({ checkin_random_minutes: 0 }).checkin_random_minutes, 0);
  assert.equal(applySchedule({ checkin_random_minutes: 181 }).checkin_random_minutes, 5);
  assert.deepEqual(applySchedule({ independent_accounts: { ok: true, off: false, bad: 'yes' } }).independent_accounts, { ok: true });
});

test('resolveCheckinAccounts migrates legacy site toggles and respects explicit mode', () => {
  const accounts = [
    { auth_index: 'cn-on', site: 'workbuddy' },
    { auth_index: 'cn-off', site: 'workbuddy', disabled: true },
    { auth_index: 'intl-on', site: 'workbuddy-ai' },
    { auth_index: 'org', site: 'workbuddy', team: true },
  ];
  assert.deepEqual(resolveCheckinAccounts({ auto_checkin: true, auto_checkin_intl: false }, accounts), { 'cn-on': true });
  assert.deepEqual(resolveCheckinAccounts({ checkin_by_account: true, auto_checkin: true, checkin_accounts: { 'cn-off': true } }, accounts), { 'cn-off': true });
});

test('growth rewards migrate separately from check-in and stay off after clearing', () => {
  const accounts = [
    { auth_index: 'cn', site: 'workbuddy' },
    { auth_index: 'off', site: 'workbuddy', disabled: true },
    { auth_index: 'intl', site: 'workbuddy-ai' },
    { auth_index: 'org', site: 'workbuddy', team: true },
  ];
  assert.deepEqual(resolveClaimAccounts({ auto_tasks: true, independent_accounts: { off: true } }, accounts), { cn: true });
  assert.deepEqual(resolveClaimAccounts({ checkin_accounts: { off: true } }, accounts), {});
  const form = {
    checkinByAccount: true, checkinAccounts: { intl: true }, checkinAt: '09:05',
    tasks: true, tasksAt: '09:10', travel: false, travelMinutes: 30,
  };
  const saved = applySchedule(schedulePayload({ ...form, claimAccounts: { off: true, cn: false } }));
  assert.equal(saved.auto_tasks, false);
  assert.deepEqual(resolveClaimAccounts(saved, accounts), { off: true });
  assert.deepEqual(resolveCheckinAccounts(saved, accounts), { intl: true });
  assert.deepEqual(resolveClaimAccounts(schedulePayload({ ...form, claimAccounts: {} }), accounts), {});
  assert.equal(sameSelection({ a: true, b: true }, { b: true, a: true }), true);
  assert.equal(sameSelection({ a: true }, { b: true }), false);
});
