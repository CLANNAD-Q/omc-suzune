import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/components/ui/alert-dialog';
import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import { Switch } from '@/shared/components/common/Switch';
import { cryptoAvailable, cryptoHint } from '../pool/backup';

type Confirmation = { title: string; message: string; confirmLabel?: string; danger?: boolean;
  backup?: { mode: 'export' | 'import'; onPassword: (password: string) => void } };
type Pending = { options: Confirmation; trigger: HTMLElement | null; resolve: (confirmed: boolean) => void };
const ConfirmContext = createContext<((options: Confirmation) => Promise<boolean>) | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const active = useRef<Pending | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const cancel = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const accept = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const [encrypt, setEncrypt] = useState(false);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const exporting = pending?.options.backup?.mode === 'export';
  const needPassword = encrypt || pending?.options.backup?.mode === 'import';
  const invalid = needPassword && (!password || !cryptoAvailable || (exporting && (password.trim().length < 8 || password !== repeat)));

  function ask(options: Confirmation) {
    if (active.current) return Promise.resolve(false);
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return new Promise<boolean>(resolve => {
      active.current = { options, resolve, trigger };
      setPending(active.current);
    });
  }

  function finish(confirmed: boolean) {
    const item = active.current;
    if (!item || (confirmed && invalid)) return;
    if (confirmed && needPassword) item.options.backup?.onPassword(password);
    setEncrypt(false);
    setPassword('');
    setRepeat('');
    active.current = null;
    setPending(null);
    item.resolve(confirmed);
  }

  return <ConfirmContext.Provider value={ask}>
    {children}
    <AlertDialog open={Boolean(pending)} onOpenChange={open => { if (!open) finish(false); }}>
      {pending && <AlertDialogContent initialFocus={() => pending.options.danger ? cancel.current : accept.current} finalFocus={() => pending.trigger}>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-title font-semibold">{pending.options.title}</AlertDialogTitle>
          <AlertDialogDescription className="text-body text-muted-foreground">{pending.options.message}</AlertDialogDescription>
        </AlertDialogHeader>
        {pending.options.backup && <div className="grid gap-3 text-body">
          {exporting && <div className="flex items-center justify-between gap-2">
            <label htmlFor="encrypt-backup">使用密码加密</label>
            <Switch id="encrypt-backup" checked={encrypt} disabled={!cryptoAvailable} onChange={setEncrypt} />
          </div>}
          {!cryptoAvailable && <p className="text-caption text-muted-foreground">{cryptoHint}</p>}
          {needPassword && cryptoAvailable && <>
            <label>备份密码<Input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
            {exporting && <>
              <label>确认密码<Input type="password" autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)} /></label>
              <p className="text-caption text-muted-foreground">请使用至少 8 位的独立密码。密码仅用于本地加密，遗失后无法找回。</p>
              {repeat && password !== repeat && <p className="text-caption text-danger">两次密码不一致</p>}
            </>}
          </>}
        </div>}
        <AlertDialogFooter>
          <Button ref={cancel} variant="secondary" onClick={() => finish(false)}>取消</Button>
          <Button ref={accept} disabled={invalid} variant={pending.options.danger ? 'destructive' : 'primary'} onClick={() => finish(true)}>{encrypt ? '加密导出' : pending.options.confirmLabel ?? '确认'}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>}
    </AlertDialog>
  </ConfirmContext.Provider>;
}

export function useConfirmAction() {
  const ask = useContext(ConfirmContext);
  if (!ask) throw new Error('ConfirmProvider is required');
  return ask;
}
