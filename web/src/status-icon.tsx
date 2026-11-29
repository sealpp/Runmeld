import type { TicketStatus } from '../../src/core/types.ts';
import { statusView } from './labels.ts';
import type { RunStatus } from './labels.ts';

export function StatusIcon({ status, reason }: { status: RunStatus; reason?: string | null }) {
  const { icon: Icon, tone, label } = statusView(status, reason);
  return <span className={`status-icon tone-${tone}`} data-status={status} role="img" aria-label={label} title={label}>
    <Icon size={15} strokeWidth={2.3} aria-hidden="true" />
  </span>;
}

const TICKET_KEY: ReadonlyArray<{ status: TicketStatus; reason?: string }> = [
  { status: 'CREATED' }, { status: 'READY' }, { status: 'RUNNING' }, { status: 'VERIFYING' }, { status: 'WAITING_INPUT' }, { status: 'WAITING_REVIEW' }, { status: 'PAUSED' }, { status: 'COMPLETED' },
  { status: 'BLOCKED', reason: 'dependencies_pending' }, { status: 'READY', reason: 'retry_requested' },
  { status: 'BLOCKED' }, { status: 'FAILED' }, { status: 'CANCELLED' },
];

export function TicketStatusKey() {
  return <details className="ticket-status-key"><summary>状态图例</summary><ul>
    {TICKET_KEY.map(({ status, reason }) => {
      const { icon: Icon, tone, label } = statusView(status, reason);
      return <li key={label}><span className={`status-icon tone-${tone}`} aria-hidden="true"><Icon size={15} /></span>{label}</li>;
    })}
  </ul></details>;
}
