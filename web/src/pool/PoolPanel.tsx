import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import type { Accounts } from '../accounts/store';
import { confirmAction } from '../ui/controls';
import { Switch } from '../ui/fields';
import { DataTable } from '../ui/table';
import { batchMessage, batchProgress, batchTargets, importSummary } from './model';

type BatchPath = 'probe' | 'checkin' | 'task-sync';
type BatchReply = { message?: string; plan?: { name?: string }; history_warning?: string };

const batchLabels: Record<BatchPath, string> = {
  probe: '批量探活',
  checkin: '批量签到',
  'task-sync': '批量同步成长',
};

export function PoolPanel({ store }: { store: Accounts }) {
  const [enable, setEnable] = useState(false);
  const [fileName, setFileName] = useState('');
  const [output, setOutput] = useState<ReactNode>('');
  const [busy, setBusy] = useState<BatchPath | 'import' | ''>('');
  const fileRef = useRef<HTMLInputElement>(null);
  const restore = useRef<HTMLElement | null>(null);

  // A button is disabled while its action runs, so focus is restored after the
  // re-render instead of inside the click handler.
  useEffect(() => {
    if (busy || !restore.current) return;
    restore.current.focus();
    restore.current = null;
  }, [busy]);

  async function run(id: BatchPath | 'import', action: () => Promise<void>) {
    if (busy) return;
    restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBusy(id);
    try {
      await action();
    } finally {
      setBusy('');
    }
  }

  const fail = (e: unknown) => setOutput(<p className="error">{e instanceof Error ? e.message : '操作失败'}</p>);

  async function runBatch(path: BatchPath) {
    const { accounts, selected } = store.snapshot();
    const target = batchTargets(accounts, selected, path);
    if (!target.length) {
      setOutput(<p className="error">请先在「账号」中勾选至少一个符合条件的账号</p>);
      return;
    }
    if (path !== 'probe' && !(await confirmAction({
      title: '确认批量操作',
      message: `对选中的 ${target.length} 个账号执行${batchLabels[path]}？`,
      confirmLabel: '继续',
    }))) return;
    const rows: [string, string][] = [];
    for (const account of target) {
      setOutput(batchProgress(batchLabels[path], rows.length, target.length));
      try {
        const reply = await api(path as 'checkin', account, { method: path === 'probe' ? 'GET' : 'POST' }) as unknown as BatchReply;
        rows.push([account.label, batchMessage(reply)]);
      } catch (e) {
        rows.push([account.label, e instanceof Error ? e.message : '请求失败']);
      }
    }
    setOutput(<DataTable headers={['账号', '结果']} rows={rows} />);
  }

  async function importAccounts() {
    const file = fileRef.current?.files?.[0];
    try {
      if (!file || file.size > 500 * 1024) throw new Error('请选择不超过 500 KiB 的 JSON 文件');
      const confirmed = await confirmAction(enable
        ? { title: '导入并启用账号', message: '导入并立即启用未过期的新账号？这会改变路由可用账号。', confirmLabel: '继续', danger: true }
        : { title: '增量导入账号', message: '增量导入账号？新账号默认停用。', confirmLabel: '继续' });
      if (!confirmed) return;
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error('不是有效的 JSON 文件');
      }
      const summary = await api('import', null, { method: 'POST', body: { data, enable } });
      if (fileRef.current) fileRef.current.value = '';
      setFileName('');
      setOutput(importSummary(summary));
      await store.reload();
    } catch (e) {
      fail(e);
    }
  }

  const action = (id: BatchPath) => () => void run(id, () => runBatch(id));

  return (
    <div className="panel">
      <div className="panel-head"><h2 className="panel-title">账号池与批量操作</h2></div>
      <div className="panel-body">
        <p className="hint">批量操作针对「账号」中已勾选的账号；未勾选时不执行。未选择账号时可导出全部 WorkBuddy 账号；一次最多选择导出 100 个。</p>
        <div className="toolbar">
          <button id="pool-probe" className="btn btn-secondary" type="button" disabled={Boolean(busy)} onClick={action('probe')}>批量探活</button>
          <button id="batch-checkin" className="btn btn-secondary" type="button" disabled={Boolean(busy)} onClick={action('checkin')}>批量签到</button>
          <button id="batch-tasks" className="btn btn-secondary" type="button" disabled={Boolean(busy)} onClick={action('task-sync')}>批量同步成长</button>
        </div>
        <div className="field-row">
          <span className="field-label">导入／接管旧账号</span>
          <div className="file-picker" data-file-picker="">
            <input
              id="pool-file"
              ref={fileRef}
              className="file-picker-input"
              type="file"
              accept=".json,application/json"
              hidden
              onChange={event => {
                const file = event.target.files?.[0];
                setFileName(file ? file.name : '');
              }}
            />
            <button id="pool-file-trigger" className="btn btn-sm" type="button" data-file-trigger="" onClick={() => fileRef.current?.click()}>选择 JSON 文件</button>
            <span className={`file-picker-name${fileName ? ' is-selected' : ''}`} data-file-name="">{fileName || '未选择文件'}</span>
          </div>
          <div className="switch-row">
            <Switch id="pool-enable" checked={enable} onChange={setEnable} labelledBy="pool-enable-label" />
            <span id="pool-enable-label">直接启用有效的新账号</span>
          </div>
          <button id="pool-import" className="btn btn-primary" type="button" disabled={Boolean(busy)} onClick={() => void run('import', importAccounts)}>增量导入</button>
        </div>
        <p className="hint">支持 wb-switch、CPA、旧 Magpie JSON。按地区、UID 与组织去重，不覆盖已有账号；默认导入为停用状态。导出包含登录令牌，请按密码保管。</p>
        <div id="pool-status" className="panel-output" role="status" aria-live="polite">{output}</div>
      </div>
    </div>
  );
}
