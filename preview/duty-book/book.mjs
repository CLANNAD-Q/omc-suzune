import { beijingTime, demoScenario, summarizeJournal, summarizePlan, validPlan } from './model.mjs';

const $ = selector => document.querySelector(selector);
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

const form = $('#plan');
const fields = form.elements;
const scenario = $('#scenario');
const save = $('#save');
const saveStatus = $('#save-status');
const recordsList = $('#records');
const filters = [...document.querySelectorAll('[data-filter]')];
const navigation = [...document.querySelectorAll('.rail-nav a')];
const controls = [ ['checkin', 'checkinAt'], ['growth', 'growthAt'], ['travel', 'travelMinutes'] ];
const outcomes = { ok: '已完成', action: '需处理', skipped: '已跳过' };
const previews = new Map();
let state;
let filter = 'all';

function readDraft() {
  return {
    checkin: fields.checkin.checked, growth: fields.growth.checked, travel: fields.travel.checked,
    checkinAt: fields.checkinAt.value, growthAt: fields.growthAt.value, travelMinutes: fields.travelMinutes.valueAsNumber,
  };
}

function dirty(draft) {
  return Object.keys(draft).some(key => draft[key] !== state.plan[key]);
}

function writeDraft(draft) {
  for (const [toggle, setting] of controls) {
    fields[toggle].checked = draft[toggle];
    fields[setting].value = draft[setting];
    fields[setting].disabled = !draft[toggle];
  }
  save.disabled = !dirty(draft);
}

function renderSummary() {
  for (const [key, text] of Object.entries(summarizePlan(state.plan))) {
    $(`[data-summary="${key}"]`).textContent = text;
  }
}

function renderRecord(row) {
  const postcard = row.kind === 'travel' && row.outcome === 'ok';
  const entry = el('li', '', postcard ? 'entry postcard' : 'entry');
  if (postcard) {
    const image = el('img');
    image.src = 'postcard.svg';
    image.alt = '';
    image.width = 112;
    image.height = 82;
    entry.append(image);
  }
  const copy = el('div');
  const time = el('time', `${beijingTime(row.at)} · ${row.account}`);
  time.dateTime = new Date(row.at).toISOString();
  copy.append(el('h3', row.title), el('p', row.message), time);
  entry.append(copy, el('span', outcomes[row.outcome], `badge ${row.outcome}`));
  return entry;
}

function renderJournal() {
  const { status, visible, empty } = summarizeJournal(state.records, filter, state.plan);
  $('#journal-summary').textContent = visible.length || state.records.length ? status : '';
  for (const button of filters) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  if (visible.length) {
    recordsList.replaceChildren(...visible.map(renderRecord));
    return;
  }
  const item = el('li', '', 'empty');
  item.append(el('strong', empty[0]), el('p', empty[1]));
  recordsList.replaceChildren(item);
}

function selectScenario() {
  if (!previews.has(scenario.value)) previews.set(scenario.value, demoScenario(scenario.value));
  state = previews.get(scenario.value);
  writeDraft(state.plan);
  saveStatus.textContent = '仅保存到本次预览';
  filter = 'all';
  renderSummary();
  renderJournal();
}

form.addEventListener('input', event => {
  for (const [toggle, setting] of controls) {
    if (event.target !== fields[toggle]) continue;
    const field = fields[setting];
    if (!event.target.checked && !field.validity.valid) field.value = state.plan[setting];
    field.disabled = !event.target.checked;
  }
  const changed = dirty(readDraft());
  save.disabled = !changed;
  const status = changed ? '有未保存的更改' : '仅保存到本次预览';
  if (saveStatus.textContent !== status) saveStatus.textContent = status;
});

form.addEventListener('submit', event => {
  event.preventDefault();
  const draft = readDraft();
  if (!dirty(draft) || !validPlan(draft)) return;
  state.plan = draft;
  save.disabled = true;
  renderSummary();
  renderJournal();
  saveStatus.textContent = '已保存到本次预览，不会执行真实任务。';
});

function updateNavigation() {
  const hash = location.hash || '#overview';
  for (const link of navigation) {
    if (link.hash === hash) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}

scenario.addEventListener('change', selectScenario);
for (const button of filters) button.addEventListener('click', () => {
  filter = button.dataset.filter;
  renderJournal();
});
window.addEventListener('hashchange', updateNavigation);
selectScenario();
updateNavigation();
