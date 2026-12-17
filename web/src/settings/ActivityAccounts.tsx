import { useState } from 'react';
import { Tag } from '@/shared/components/common/Tag';
import { Toolbar } from '@/shared/components/common/Toolbar';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Input } from '@/shared/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/components/ui/table';
import type { Account } from '../api';

type Selection = Record<string, boolean>;
type Props = {
  accounts: Account[];
  checkins: Selection;
  claims: Selection;
  savedCheckins: Selection;
  disabled: boolean;
  onChange: (checkins: Selection, claims: Selection) => void;
};

function blockedReason(account: Account) {
  if (account.frozen) return '已限制';
  if (account.expired) return '登录过期';
  if (account.unavailable) return '登录不可用';
  return '';
}

function selectAccounts(previous: Selection, accounts: Account[], checked: boolean) {
  const next = { ...previous };
  for (const { auth_index } of accounts) {
    if (checked) next[auth_index] = true;
    else delete next[auth_index];
  }
  return next;
}

export function ActivityAccounts({ accounts, checkins, claims, savedCheckins, disabled, onChange }: Props) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const visible = accounts.filter(a => a.label.toLowerCase().includes(query));
  const enabled = visible.filter(a => !a.disabled && !blockedReason(a));
  const domestic = accounts.filter(a => a.site === 'workbuddy');
  const checkinCount = accounts.filter(a => checkins[a.auth_index]).length;
  const claimCount = domestic.filter(a => claims[a.auth_index]).length;

  function column(title: string, selection: Selection, group: Account[], change: (next: Selection) => void) {
    const selected = group.filter(a => selection[a.auth_index]);
    return <TableHead scope="col">
      <Checkbox aria-label={`全选当前已启用账号的${title}`} disabled={disabled || !group.length}
        checked={group.length > 0 && selected.length === group.length}
        indeterminate={selected.length > 0 && selected.length < group.length}
        onCheckedChange={checked => change(selectAccounts(selection, group, checked))}>{title}</Checkbox>
    </TableHead>;
  }

  return (
    <section className="activity-accounts">
      <Toolbar end={<Button size="sm" variant="ghost" disabled={disabled || (!checkinCount && !claimCount)}
        onClick={() => onChange({}, {})}>清空全部选择</Button>}>
        <h3 className="text-body font-semibold">参与账号</h3>
        <span className="text-caption text-muted-foreground">签到 {checkinCount} · 领奖 {claimCount}</span>
      </Toolbar>
      {(accounts.length > 6 || search) && <Input type="search" size="sm" aria-label="搜索参与账号" placeholder="搜索账号名称"
        value={search} onChange={e => setSearch(e.target.value)} />}
      <div className="activity-list">
        <Table aria-label="每日活动账号">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">个人账号</TableHead>
              {column('签到', checkins, enabled, next => onChange(next, claims))}
              {column('领奖', claims, enabled.filter(a => a.site === 'workbuddy'), next => onChange(checkins, next))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map(account => {
              const { auth_index: id, label } = account;
              const intl = account.site === 'workbuddy-ai';
              const blocked = blockedReason(account);
              return <TableRow key={id}>
                <TableCell>
                  <div className="activity-account-name">
                    <span title={label}>{label}</span>
                    {account.disabled && <Tag size="small">模型已停用</Tag>}
                    {blocked && <Tag tone="warn" size="small">{blocked}</Tag>}
                  </div>
                  <div className="text-caption text-muted-foreground">{intl ? '国际版' : '国内版'}
                    {!blocked && savedCheckins[id] && checkins[id] && account.checkin_target && ` · 今日约 ${account.checkin_target} 签到`}
                  </div>
                </TableCell>
                <TableCell>
                  <Checkbox aria-label={`${label} 自动签到`} checked={checkins[id] === true} disabled={disabled}
                    onCheckedChange={checked => onChange(selectAccounts(checkins, [account], checked), claims)} />
                </TableCell>
                <TableCell>
                  {intl ? <span className="text-muted-foreground" title="国际版不支持成长领奖">—</span> :
                    <Checkbox aria-label={`${label} 自动领奖`} checked={claims[id] === true} disabled={disabled}
                      onCheckedChange={checked => onChange(checkins, selectAccounts(claims, [account], checked))} />}
                </TableCell>
              </TableRow>;
            })}
            {!visible.length && <TableRow><TableCell colSpan={3} className="text-muted-foreground">{query ? '没有匹配的账号' : '暂无个人账号'}</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
      <p className="text-caption text-muted-foreground">全选仅含当前可用的启用账号。停用账号需单独勾选，始终不参与模型分发。登录失效或受限时跳过。</p>
    </section>
  );
}
