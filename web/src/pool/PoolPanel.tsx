import { useEffect, useRef, useState, type ReactNode } from 'react';
import { EmptyState } from '@/shared/components/common/EmptyState';
import { FileDropzone } from '@/shared/components/common/FileDropzone';
import { Panel } from '@/shared/components/common/Panel';
import { SettingRow } from '@/shared/components/common/SettingRow';
import { Switch } from '@/shared/components/common/Switch';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { api, APIError } from '../api';
import type { Accounts } from '../accounts/store';
import { useConfirmAction } from '../ui/confirm';
import { DataTable } from '../ui/table';
import { batchMessage, batchProgress, batchTargets, importSummary, planImport } from './model';
import { decryptBackup, isEncryptedBackup } from './backup';

type BatchPath = 'probe' | 'checkin' | 'task-sync';
type BatchReply = { message?: string; plan?: { name?: string }; history_warning?: string };

const batchLabels: Record<BatchPath, string> = {
  probe: '批量探活',
  checkin: '批量签到',
  'task-sync': '批量同步成长',
};

export function PoolPanel({ store, onOpenAccounts }: { store: Accounts; onOpenAccounts?: () => void }) {
  const confirmAction = useConfirmAction();
  const { accounts, selected } = store.useSnapshot();
  const [enable, setEnable] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [output, setOutput] = useState<ReactNode>('');
  const [busy, setBusy] = useState<BatchPath | 'import' | ''>('');
  const active = useRef<AbortController | null>(null);
  const restore = useRef<HTMLElement | null>(null);
  const chooseBackup = useRef<HTMLButtonElement | HTMLAnchorElement>(null);

  useEffect(() => () => active.current?.abort(), []);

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
    const { accounts: currentAccounts, selected: currentSelected } = store.snapshot();
    const target = batchTargets(currentAccounts, currentSelected, path);
    if (!target.length) {
      setOutput(<p className="error">请先在「账号」中勾选至少一个符合条件的账号</p>);
      return;
    }
    if (path !== 'probe' && !(await confirmAction({
      title: '确认批量操作',
      message: `对选中的 ${target.length} 个账号执行${batchLabels[path]}？`,
      confirmLabel: '继续',
    }))) return;
    const controller = new AbortController();
    active.current = controller;
    const rows: [string, string][] = [];
    let frozenChanged = false;
    try {
      for (const account of target) {
        if (controller.signal.aborted) break;
        setOutput(batchProgress(batchLabels[path], rows.length + 1, target.length));
        try {
          const reply = await api(path as 'checkin', account, {
            method: path === 'probe' ? 'GET' : 'POST',
            signal: controller.signal,
          }) as unknown as BatchReply;
          rows.push([account.label, batchMessage(reply)]);
        } catch (e) {
          if (controller.signal.aborted) break;
          if (e instanceof APIError && e.status === 409 && e.message.includes('限制') && !account.frozen) {
            frozenChanged = true;
          }
          rows.push([account.label, e instanceof Error ? e.message : '请求失败']);
        }
      }
      if (controller.signal.aborted) {
        setOutput(<>
          <p className="text-caption text-muted-foreground">已停止 · 完成 {rows.length} / {target.length}</p>
          {rows.length > 0 && <DataTable headers={['账号', '结果']} rows={rows} />}
        </>);
      } else {
        setOutput(<DataTable headers={['账号', '结果']} rows={rows} />);
      }
    } finally {
      active.current = null;
      if (frozenChanged) void store.reload();
    }
  }

  async function importAccounts() {
    const totals = { added: 0, disabled: 0, duplicate: 0, invalid: 0, failed: 0 };
    let completed = 0;
    let attempted = false;
    try {
      if (!file) throw new Error('请选择 JSON 文件');
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error('不是有效的 JSON 文件');
      }
      if (isEncryptedBackup(data)) {
        let password = '';
        if (!await confirmAction({
          title: '解密账号备份', message: '密码仅用于本地解密，通过校验后再确认导入。', confirmLabel: '解密',
          backup: { mode: 'import', onPassword: value => { password = value; } },
        })) return;
        data = await decryptBackup(data, password);
      }
      const batches = planImport(data, enable);
      const confirmed = await confirmAction(enable
        ? { title: '导入并启用账号', message: '导入并立即启用未过期的新账号？这会改变路由可用账号。', confirmLabel: '继续', danger: true }
        : { title: '增量导入账号', message: '增量导入账号？新账号默认停用。', confirmLabel: '继续' });
      if (!confirmed) return;
      for (const body of batches) {
        attempted = true;
        setOutput(batchProgress('导入批次', completed + 1, batches.length));
        const summary = await api('import', null, { method: 'POST', body });
        totals.added += summary.added;
        totals.disabled += summary.disabled;
        totals.duplicate += summary.duplicate;
        totals.invalid += summary.invalid;
        totals.failed += summary.failed;
        completed++;
      }
      setFile(null);
      restore.current = chooseBackup.current;
      setOutput(importSummary(totals));
    } catch (e) {
      if (attempted) {
        const reason = e instanceof Error ? e.message : '请求失败';
        setOutput(<p className="error">第 {completed + 1} 批导入结果未确认。已确认批次：{importSummary(totals)}。{reason}。可重新导入同一份文件，已导入账号会跳过。</p>);
      } else fail(e);
    } finally {
      if (attempted) void store.reload();
    }
  }

  const action = (id: BatchPath) => () => void run(id, () => runBatch(id));
  const selectedCount = [...selected].filter(index => accounts.some(a => a.auth_index === index)).length;

  return (
    <div className="pool-grid">
      <div className="pool-controls">
        <Panel className="panel-stack" title={<h2>增量导入备份</h2>}>
          <FileDropzone title="导入账号备份" hint="支持明文和加密 JSON。账号列表自动分批导入，已有账号保持原样。" chooseLabel="选择 JSON 文件"
            inputLabel="账号备份 JSON" accept=".json,application/json" disabled={Boolean(busy)} chooseRef={chooseBackup} onFiles={files => setFile(files[0] ?? null)}>
            <span>{file?.name ?? '未选择文件'}</span>
          </FileDropzone>
          <SettingRow label={<label htmlFor="pool-enable">直接启用有效的新账号</label>} description="新账号默认停用。"
            control={<Switch id="pool-enable" checked={enable} disabled={Boolean(busy)} onChange={setEnable} />} />
          <Toolbar><Button variant="primary" disabled={Boolean(busy) || !file} onClick={() => void run('import', importAccounts)}>增量导入</Button></Toolbar>
        </Panel>
        <Panel className="panel-stack" title={<h2>批量操作</h2>}
          extra={onOpenAccounts && selectedCount === 0 ? <Button size="sm" variant="ghost" onClick={onOpenAccounts}>去「账号」勾选</Button> : <span className="text-caption text-muted-foreground">已勾选 {selectedCount} 个</span>}>
          <p className="text-caption text-muted-foreground">对「账号」中已勾选且符合条件的账号逐个执行。</p>
          <Toolbar>
            <Button size="sm" disabled={Boolean(busy)} onClick={action('probe')}>批量探活</Button>
            <Button size="sm" disabled={Boolean(busy)} onClick={action('checkin')}>批量签到</Button>
            <Button size="sm" disabled={Boolean(busy)} onClick={action('task-sync')}>批量同步成长</Button>
            {busy && busy !== 'import' && <Button size="sm" variant="secondary" onClick={() => active.current?.abort()}>停止</Button>}
          </Toolbar>
        </Panel>
      </div>
      <Panel className="panel-stack pool-output-panel" title={<h2>执行与导入记录</h2>}>
        <div id="pool-status" role="status" aria-live="polite">
          {output || <EmptyState size="compact" title="暂无执行记录" description="执行批量操作或导入备份后，进度与逐条结果会显示在这里。" />}
        </div>
      </Panel>
    </div>
  );
}
