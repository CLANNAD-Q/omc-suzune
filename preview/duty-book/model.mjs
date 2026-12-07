const HOUR = 60 * 60 * 1000;
const BEIJING = 8 * HOUR;
const DAY = 24 * HOUR;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const demoNow = Date.parse('2026-05-18T08:42:00+08:00');
export const tasks = Object.freeze({ checkin: '每日签到', growth: '每日成长', travel: '猫猫旅行' });
const defaults = { checkin: false, growth: false, travel: false, checkinAt: '09:05', growthAt: '09:10', travelMinutes: 30 };
const result = (kind, outcome, time, message, title = tasks[kind]) => ({
  kind, outcome, at: Date.parse(`2026-05-18T${time}:00+08:00`), title, message, account: '示例账号 · 星见町',
});
const routine = [
  result('travel', 'ok', '08:30', '旅行结束，奖励已领取。', '来自暮色车站的明信片'),
  result('checkin', 'skipped', '08:12', '今日已签到，未重复提交。'),
];
const attention = [
  result('checkin', 'action', '08:37', '登录已过期，请在账号页重新登录。'),
  result('travel', 'action', '08:30', '尚未领养猫猫。请在官方客户端完成领养。'),
  result('growth', 'skipped', '08:15', '还没有达到领奖条件。'),
];

export function demoScenario(name) {
  if (name === 'off') return { plan: { ...defaults }, records: [] };
  if (name === 'attention') return { plan: { ...defaults, checkin: true, growth: true, travel: true }, records: attention.map(row => ({ ...row })) };
  return { plan: { ...defaults, checkin: true, travel: true }, records: routine.map(row => ({ ...row })) };
}

export function validPlan(plan) {
  return HHMM.test(plan.checkinAt) && HHMM.test(plan.growthAt)
    && Number.isInteger(plan.travelMinutes) && plan.travelMinutes >= 5 && plan.travelMinutes <= 1440;
}

const beijingISO = at => new Date(at + BEIJING).toISOString();
export const beijingTime = at => beijingISO(at).slice(11, 16);
const beijingDay = at => beijingISO(at).slice(0, 10);

// A nominal schedule on the frozen demo clock, not a promise that any host will run a job.
export function nextSlot(plan, now) {
  if (!validPlan(plan)) return null;
  const today = Math.floor((now + BEIJING) / DAY) * DAY - BEIJING;
  const slots = [];
  for (const [kind, setting] of [['checkin', 'checkinAt'], ['growth', 'growthAt']]) {
    if (!plan[kind]) continue;
    const [hours, minutes] = plan[setting].split(':').map(Number);
    const at = today + hours * HOUR + minutes * 60_000;
    slots.push({ kind, at: at <= now ? at + DAY : at });
  }
  if (plan.travel) {
    const interval = plan.travelMinutes * 60_000;
    slots.push({ kind: 'travel', at: (Math.floor(now / interval) + 1) * interval });
  }
  if (!slots.length) return null;
  const at = Math.min(...slots.map(slot => slot.at));
  return { at, kinds: slots.filter(slot => slot.at === at).map(slot => slot.kind) };
}

export function summarizePlan(plan, now = demoNow) {
  const count = Object.keys(tasks).filter(kind => plan[kind]).length;
  const slot = nextSlot(plan, now);
  const day = slot && (beijingDay(slot.at) === beijingDay(now) ? '今日' : '明日');
  return {
    title: count ? '值日计划已启用' : '自动活动未启用',
    detail: count ? `已启用 ${count} 项活动 · 国内个人账号` : '开启活动并保存计划后，才会显示下一次安排。',
    next: slot ? `${day} ${beijingTime(slot.at)} · ${slot.kinds.map(kind => tasks[kind]).join('、')}` : '暂无安排',
  };
}

export function summarizeJournal(records, filter, plan) {
  const latestAction = records.find(row => row.outcome === 'action');
  const latestSkip = records.find(row => row.outcome === 'skipped');
  const status = latestAction ? `最近需处理：${latestAction.message}`
    : latestSkip ? `最近跳过：${latestSkip.message}`
      : records.length ? '这里会保留近期运行结果。' : '还没有运行记录。';
  const visible = filter === 'attention' ? records.filter(row => row.outcome === 'action') : records;
  const empty = filter === 'attention' ? ['没有需处理的记录', '需要重新登录或手动操作时，会在这里提示。']
    : ['还没有运行记录', nextSlot(plan, demoNow)
      ? '活动首次运行后，这里会显示签到、成长与旅行结果。'
      : '开启活动并保存计划后，运行结果会显示在这里。'];
  return { status, visible, empty };
}
