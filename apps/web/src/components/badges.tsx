import type { Alert, HealthState, Severity } from '@sentinelapi/shared';

const DOT = 'size-2 shrink-0 rounded-full';
const FRAME = 'inline-flex items-center gap-2 text-sm whitespace-nowrap';

// Colour only supports the words next to it.
const HEALTH: Record<HealthState, [label: string, color: string]> = {
  HEALTHY: ['Healthy', 'bg-good'],
  DEGRADED: ['Needs attention', 'bg-warning'],
  DOWN: ['Down', 'bg-critical'],
  SILENT: ['Not reporting', 'border-2 border-muted'],
  NO_DATA: ['No data yet', 'border border-line'],
};
const SEVERITY: Record<Severity, [label: string, color: string]> = {
  CRITICAL: ['Critical', 'bg-critical'],
  HIGH: ['High', 'bg-serious'],
  MEDIUM: ['Medium', 'bg-warning'],
  LOW: ['Low', 'bg-chart-1'],
  INFORMATIONAL: ['Info', 'border border-muted'],
};

function Badge({ label, color }: { label: string; color: string }) {
  return (
    <span className={FRAME}>
      <span aria-hidden className={`${DOT} ${color}`} />
      {label}
    </span>
  );
}

export function HealthBadge({ state }: { state: HealthState }) {
  const [label, color] = HEALTH[state];
  return <Badge label={label} color={color} />;
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  const [label, color] = SEVERITY[severity];
  return <Badge label={label} color={color} />;
}

export const ALERT_STATUS_LABEL: Record<Alert['status'], string> = {
  OPEN: 'Open',
  ACKNOWLEDGED: 'Acknowledged',
  RESOLVED: 'Resolved',
};
