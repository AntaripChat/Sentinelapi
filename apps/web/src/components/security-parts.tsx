'use client';

import type { Finding, SecurityScore } from '@sentinelapi/shared';
import Link from 'next/link';
import { FINDING_STATUS_LABEL } from '@/lib/security';
import { SeverityBadge } from './badges';
import { formatDate } from './ui';

/** The score is never shown without saying how much of the API it covers. */
export function ScoreCard({ score }: { score: SecurityScore }) {
  const assessed = score.score !== null;
  return (
    <section aria-label="Security score" className="rounded-lg border border-line bg-surface p-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <p className="text-sm text-muted">Security score</p>
          <p className="text-5xl font-semibold">
            {assessed ? score.score : '–'}
            {assessed && <span className="text-xl font-normal text-muted"> / 100</span>}
          </p>
        </div>
        <p className="pb-1.5 text-sm text-muted">
          {assessed
            ? `${score.checksRun} of ${score.checksTotal} checks ran in the last scan.`
            : 'Not assessed yet. Run a scan, or wait for the plugin’s first report.'}
          {score.acceptedRisks > 0 && ` ${score.acceptedRisks} accepted risks are not counted.`}
        </p>
      </div>
      {score.deductions.length > 0 && (
        <table className="mt-5 w-full text-left text-sm tabular-nums">
          <caption className="sr-only">Points deducted per rule</caption>
          <tbody>
            {score.deductions.map((deduction) => (
              <tr key={deduction.ruleId} className="border-t border-line">
                <td className="py-2 pr-4">{deduction.title}</td>
                <td className="py-2 pr-4">
                  <SeverityBadge severity={deduction.severity} />
                </td>
                <td className="py-2 pr-4 text-muted">
                  {deduction.findings > 1 ? `${deduction.findings} places` : ''}
                </td>
                <td className="py-2 text-right font-medium">−{deduction.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {score.skipped.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-muted">
            Not checked: {score.skipped.length} rules, and why
          </summary>
          <ul className="mt-3 space-y-2">
            {score.skipped.map((item) => (
              <li key={item.ruleId}>
                <span className="font-medium">{item.title}</span>
                <span className="block text-muted">{item.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function FindingList({ findings, base }: { findings: Finding[]; base: string }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {findings.map((finding) => (
        <li key={finding.id}>
          <Link href={`${base}/${finding.id}`} className="block px-2 py-3 hover:bg-surface">
            <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="font-medium">{finding.title}</span>
              <span className="flex gap-4 text-sm">
                <SeverityBadge severity={finding.severity} />
                <span className="text-muted">{FINDING_STATUS_LABEL[finding.status]}</span>
              </span>
            </span>
            <span className="mt-1 block text-sm text-muted">
              {finding.endpoint ? (
                <code>
                  {finding.endpoint.method} {finding.endpoint.route}
                </code>
              ) : (
                (finding.affectedConfig ?? 'Whole API')
              )}
              {' · '}
              {finding.status === 'FIXED' && finding.resolvedAt
                ? `Fixed ${formatDate(finding.resolvedAt)}`
                : `Found ${formatDate(finding.detectedAt)}`}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
