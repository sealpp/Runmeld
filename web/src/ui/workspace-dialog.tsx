import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import './ui.css';

export function WorkspaceDialog({ open, onOpenChange, title, kicker, children, className = '' }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  kicker?: string;
  children: ReactNode;
  className?: string;
}) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="workspace-dialog-overlay" />
      <Dialog.Content className={`workspace-dialog ${className}`} aria-describedby={undefined}>
        <header className="workspace-dialog-header">
          <div><Dialog.Title className="workspace-dialog-title">{title}</Dialog.Title>{kicker && <Dialog.Description className="workspace-dialog-kicker">{kicker}</Dialog.Description>}</div>
          <Dialog.Close asChild><button type="button" className="icon-control" aria-label={`关闭${title}`}><X size={17} /></button></Dialog.Close>
        </header>
        <div className="workspace-dialog-body">{children}</div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

