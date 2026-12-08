import { api, date } from '../api';
import { confirmAction, validateNumberStepper, validateTimeField } from '../ui/controls';
import { el, table } from './dom';

const byId = id => document.getElementById(id);

// The two existing panels share account selection, but do not own the overview's state.
export function bindLegacy({ snapshot, reload }) {
  let settingsLoaded = false;
  function showTab(name) {
    if (name === "settings" && !settingsLoaded) void loadSettings();
    for (const tab of document.querySelectorAll("[role=tab]")) {
      const active = tab.dataset.panel === name;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of document.querySelectorAll(".tab-panel")) panel.hidden = panel.id !== `panel-${name}`;
  }
  for (const tab of document.querySelectorAll("[role=tab]")) {
    tab.onclick = () => showTab(tab.dataset.panel);
    tab.onkeydown = (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const tabs = [...document.querySelectorAll("[role=tab]")];
      const next = tabs[(tabs.indexOf(tab) + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      e.preventDefault(); next.focus(); showTab(next.dataset.panel);
    };
  }

  function bind(id, run) {
    const b = byId(id);
    b.onclick = async () => {
      const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      b.disabled = true;
      try { await run(); }
      finally {
        b.disabled = false;
        if (previous?.isConnected) previous.focus();
      }
    };
  }
  function isOn(id) { return byId(id).getAttribute("aria-checked") === "true"; }
  function setOn(id, on) { byId(id).setAttribute("aria-checked", String(Boolean(on))); }
  for (const id of ["pool-enable", "auto-checkin", "auto-tasks", "auto-travel"]) {
    byId(id).onclick = () => setOn(id, !isOn(id));
  }

  function poolError(e) { byId("pool-status").replaceChildren(el("p", e.message, "error")); }
  async function runBatch(path, label) {
    const { accounts, selected } = snapshot();
    const target = accounts.filter((a) => selected.has(a.auth_index) && !a.disabled && a.site && (path === "probe" || (a.site === "workbuddy" && !a.team)));
    if (!target.length) { poolError(new Error("请先在「账号」中勾选至少一个符合条件的账号")); return; }
    if (path !== "probe" && !(await confirmAction({ title: "确认批量操作", message: `对选中的 ${target.length} 个账号执行${label}？`, confirmLabel: "继续" }))) return;
    const status = byId("pool-status");
    const rows = [];
    for (const a of target) {
      status.textContent = `${label} ${rows.length} / ${target.length}…`;
      try {
        const r = await api(path, a, { method: path === "probe" ? "GET" : "POST" });
        const message = r.message || `登录有效 · ${r.plan.name}`;
        rows.push([a.label, r.history_warning ? `${message}（${r.history_warning}）` : message]);
      }
      catch (e) { rows.push([a.label, e.message]); }
    }
    status.replaceChildren(table(["账号", "结果"], rows));
  }
  bind("pool-probe", () => runBatch("probe", "批量探活"));
  bind("batch-checkin", () => runBatch("checkin", "批量签到"));
  bind("batch-tasks", () => runBatch("task-sync", "批量同步成长"));
  bind("pool-import", async () => {
    try {
      const file = byId("pool-file").files[0];
      if (!file || file.size > 500 * 1024) throw new Error("请选择不超过 500 KiB 的 JSON 文件");
      const enable = isOn("pool-enable");
      if (!(await confirmAction({ title: enable ? "导入并启用账号" : "增量导入账号", message: enable ? "导入并立即启用未过期的新账号？这会改变路由可用账号。" : "增量导入账号？新账号默认停用。", confirmLabel: "继续", danger: enable }))) return;
      let data;
      try { data = JSON.parse(await file.text()); } catch { throw new Error("不是有效的 JSON 文件"); }
      const r = await api("import", null, { method: "POST", body: { data, enable } });
      byId("pool-file").value = "";
      byId("pool-file").dispatchEvent(new Event("change"));
      byId("pool-status").textContent = `新增 ${r.added}（停用 ${r.disabled}）· 重复 ${r.duplicate} · 无效 ${r.invalid} · 失败 ${r.failed}`;
      await reload();
    } catch (e) { poolError(e); }
  });
  /* ── 自动活动 ─────────────────────────────────────────────────── */

  const kinds = { checkin: "签到", travel: "旅行", adopt: "领养", tasks: "成长操作", "task-sync": "成长同步" };
  function settingsView(r) {
    const s = r.settings;
    setOn("auto-checkin", s.auto_checkin); byId("checkin-at").value = s.checkin_at;
    setOn("auto-tasks", s.auto_tasks); byId("tasks-at").value = s.tasks_at;
    setOn("auto-travel", s.auto_travel); byId("travel-minutes").value = s.travel_minutes;
    byId("checkin-at").dispatchEvent(new Event("input", { bubbles: true }));
    byId("tasks-at").dispatchEvent(new Event("input", { bubbles: true }));
    byId("travel-minutes").dispatchEvent(new Event("input", { bubbles: true }));
    byId("save-settings").disabled = false;
    byId("settings-status").textContent = r.persistence && !r.persistence.ok
      ? `自动活动记录无法持久化：${r.persistence.error || "状态目录不可写"}`
      : "";
    byId("history").replaceChildren(table(["时间", "账号", "操作", "结果"], r.history.map((e) => [date.format(new Date(e.at)), snapshot().accounts.find((a) => a.auth_index === e.auth_index)?.label || "账号已移除", `${e.auto ? "自动" : "手动"}${kinds[e.kind] || e.kind}`, e.message])));
  }
  async function loadSettings() {
    try { settingsView(await api("settings")); settingsLoaded = true; }
    catch (e) { byId("settings-status").textContent = e.message; }
  }
  bind("refresh-settings", loadSettings);
  bind("save-settings", async () => {
    const checkinAt = validateTimeField(byId("checkin-at"));
    const tasksAt = validateTimeField(byId("tasks-at"));
    const travelMinutes = validateNumberStepper(byId("travel-minutes").closest("[data-number-stepper]"));
    if (!checkinAt || !tasksAt || travelMinutes === null) {
      byId("settings-status").textContent = "请先修正标红的计划输入";
      return;
    }
    try {
      const body = {
        auto_checkin: isOn("auto-checkin"), checkin_at: checkinAt,
        auto_tasks: isOn("auto-tasks"), tasks_at: tasksAt,
        auto_travel: isOn("auto-travel"), travel_minutes: travelMinutes,
      };
      settingsView(await api("settings", null, { method: "POST", body }));
      byId("settings-status").textContent = "计划已保存";
    } catch (e) { byId("settings-status").textContent = e.message; }
  });

}
