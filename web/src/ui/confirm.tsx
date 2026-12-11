import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/components/ui/alert-dialog';
import { Button } from '@/shared/components/ui/button';

type Confirmation = { title: string; message: string; confirmLabel?: string; danger?: boolean };
type Pending = { options: Confirmation; trigger: HTMLElement | null; resolve: (confirmed: boolean) => void };
const ConfirmContext = createContext<((options: Confirmation) => Promise<boolean>) | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const active = useRef<Pending | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const cancel = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const accept = useRef<HTMLButtonElement | HTMLAnchorElement>(null);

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
    if (!item) return;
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
        <AlertDialogFooter>
          <Button ref={cancel} variant="secondary" onClick={() => finish(false)}>取消</Button>
          <Button ref={accept} variant={pending.options.danger ? 'destructive' : 'primary'} onClick={() => finish(true)}>{pending.options.confirmLabel ?? '确认'}</Button>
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
