'use client';

import type { Metrics } from '@sentinelapi/shared';
import { useState, type ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type DotItemDotProps,
} from 'recharts';
import { formatCount, formatMs, formatPercent, withGaps, type Point } from '@/lib/monitoring';
import { Button } from './ui';

const HEIGHT = 220;
const AXIS = { fontSize: 12, fill: 'var(--muted)' };

interface Series {
  name: string;
  color: string;
  value: (point: Point) => number | undefined;
}

type Data = Metrics & { from: string; to: string };

const STATUS: Series[] = [
  { name: '2xx', color: 'var(--chart-1)', value: (p) => p.status?.['2xx'] },
  { name: '3xx', color: 'var(--chart-2)', value: (p) => p.status?.['3xx'] },
  { name: '4xx', color: 'var(--chart-3)', value: (p) => p.status?.['4xx'] },
  {
    name: 'Failed',
    color: 'var(--chart-4)',
    value: (p) => p.status && p.status['5xx'] + p.status.aborted,
  },
];
const LATENCY: Series[] = [
  { name: 'Average', color: 'var(--chart-1)', value: (p) => p.avgMs ?? undefined },
  { name: 'P95', color: 'var(--chart-line-2)', value: (p) => p.p95Ms ?? undefined },
  { name: 'P99', color: 'var(--chart-2)', value: (p) => p.p99Ms ?? undefined },
];
const ERROR_RATE: Series[] = [
  { name: 'Error rate', color: 'var(--chart-1)', value: (p) => p.errorRate ?? undefined },
];

/** Short on the axis: the time for up to a day, otherwise the date. */
function timeLabel(at: number, data: Data): string {
  const short = Date.parse(data.to) - Date.parse(data.from) <= 24 * 3_600_000;
  return new Intl.DateTimeFormat(
    undefined,
    short ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' },
  ).format(at);
}
const fullTime = (at: number) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at);

function ChartTooltip({
  active,
  payload,
  series,
  format,
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  series: Series[];
  format: (value: number) => string;
}) {
  const point = payload?.[0]?.payload as Point | undefined;
  if (!active || !point) return null;
  return (
    <div className="rounded-md border border-line bg-canvas px-3 py-2 text-sm shadow-sm">
      <p className="mb-1 text-muted">{fullTime(point.at)}</p>
      {series.map((item) => {
        const value = item.value(point);
        return (
          <p key={item.name} className="flex items-center gap-2">
            <Swatch color={item.color} line />
            <span className="font-semibold">{value === undefined ? 'No data' : format(value)}</span>
            <span className="text-muted">{item.name}</span>
          </p>
        );
      })}
    </div>
  );
}

/** An SVG, because the content security policy does not allow inline styles. */
function Swatch({ color, line = false }: { color: string; line?: boolean }) {
  return (
    <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" className="shrink-0">
      <rect
        x="0"
        y={line ? 5 : 1}
        width="12"
        height={line ? 2 : 10}
        rx={line ? 1 : 2}
        fill={color}
      />
    </svg>
  );
}

function DataTable({
  data,
  series,
  format,
}: {
  data: Data;
  series: Series[];
  format: (v: number) => string;
}) {
  const points = withGaps(data).filter((point) => point.requests !== undefined);
  return (
    <div className="max-h-72 overflow-auto" tabIndex={0} role="region" aria-label="Chart data">
      <table className="w-full text-left text-sm tabular-nums">
        <thead className="sticky top-0 bg-surface">
          <tr>
            <th className="py-1.5 pr-4 font-medium">Time</th>
            {series.map((item) => (
              <th key={item.name} className="py-1.5 pr-4 text-right font-medium">
                {item.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {points.map((point) => (
            <tr key={point.at} className="border-t border-line">
              <td className="py-1.5 pr-4 text-muted">{fullTime(point.at)}</td>
              {series.map((item) => {
                const value = item.value(point);
                return (
                  <td key={item.name} className="py-1.5 pr-4 text-right">
                    {value === undefined ? '–' : format(value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface CardProps {
  title: string;
  description?: string;
  data: Data;
  series: Series[];
  format: (value: number) => string;
  children: ReactNode;
}

function ChartCard({ title, description, data, series, format, children }: CardProps) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section aria-label={title} className="rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div>
          <h2 className="font-medium">{title}</h2>
          {description && <p className="text-sm text-muted">{description}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {series.length > 1 && (
            <ul className="flex flex-wrap gap-x-3 text-sm text-muted">
              {series.map((item) => (
                <li key={item.name} className="flex items-center gap-1.5">
                  <Swatch color={item.color} />
                  {item.name}
                </li>
              ))}
            </ul>
          )}
          <Button
            kind="secondary"
            className="px-2 py-1 text-xs"
            aria-pressed={asTable}
            onClick={() => setAsTable(!asTable)}
          >
            {asTable ? 'Show chart' : 'Show table'}
          </Button>
        </div>
      </div>
      {data.series.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted">No data in this period.</p>
      ) : asTable ? (
        <DataTable data={data} series={series} format={format} />
      ) : (
        children
      )}
    </section>
  );
}

/** Settings that every chart shares. A function, because Recharts looks at its direct children. */
const frame = (data: Data, format: (value: number) => string) => [
  <CartesianGrid key="grid" vertical={false} stroke="var(--line)" />,
  <XAxis
    key="x"
    dataKey="at"
    tick={AXIS}
    tickLine={false}
    axisLine={{ stroke: 'var(--line)' }}
    minTickGap={48}
    tickFormatter={(at: number) => timeLabel(at, data)}
  />,
  <YAxis key="y" tick={AXIS} tickLine={false} axisLine={false} width={64} tickFormatter={format} />,
];

export function RequestsChart({ data }: { data: Data }) {
  const points = withGaps(data);
  const format = formatCount;
  return (
    <ChartCard title="Requests" data={data} series={STATUS} format={format}>
      <ResponsiveContainer width="100%" height={HEIGHT}>
        <BarChart data={points} barCategoryGap={1} accessibilityLayer>
          {frame(data, format)}
          <Tooltip
            cursor={{ fill: 'var(--line)', opacity: 0.5 }}
            content={<ChartTooltip series={STATUS} format={format} />}
          />
          {STATUS.map((item) => (
            <Bar
              key={item.name}
              dataKey={item.value}
              name={item.name}
              stackId="status"
              fill={item.color}
              maxBarSize={24}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

function LinesChart({
  limit,
  ...card
}: Omit<CardProps, 'children'> & { limit?: { value: number; label: string } | undefined }) {
  const { data, series, format } = card;
  const points = withGaps(data);
  // A point without neighbours has no line to show it, so it gets a dot.
  const isAlone = (item: Series, index: number) =>
    [points[index - 1], points[index + 1]].every((p) => !p || item.value(p) === undefined);
  return (
    <ChartCard {...card}>
      <ResponsiveContainer width="100%" height={HEIGHT}>
        <LineChart data={points} accessibilityLayer>
          {frame(data, format)}
          <Tooltip
            cursor={{ stroke: 'var(--muted)' }}
            content={<ChartTooltip series={series} format={format} />}
          />
          {limit && (
            <ReferenceLine
              y={limit.value}
              ifOverflow="extendDomain"
              stroke="var(--muted)"
              strokeWidth={1.5}
              strokeDasharray="6 4"
              label={{ value: limit.label, position: 'insideTopRight', ...AXIS }}
            />
          )}
          {series.map((item) => (
            <Line
              key={item.name}
              dataKey={item.value}
              name={item.name}
              stroke={item.color}
              strokeWidth={2}
              type="linear"
              connectNulls={false}
              isAnimationActive={false}
              activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }}
              dot={({ key, cx, cy, index, value }: DotItemDotProps) =>
                typeof value === 'number' && isAlone(item, index) ? (
                  <circle key={key} cx={cx} cy={cy} r={2.5} fill={item.color} />
                ) : (
                  <g key={key} />
                )
              }
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

export interface Limits {
  errorRate?: number | undefined;
  p95Ms?: number | undefined;
}

export function LatencyChart({ data, limits }: { data: Data; limits?: Limits }) {
  const p95 = limits?.p95Ms;
  return (
    <LinesChart
      title="Response time"
      data={data}
      series={LATENCY}
      format={formatMs}
      limit={p95 ? { value: p95, label: `P95 alert limit ${formatMs(p95)}` } : undefined}
    />
  );
}

export function ErrorRateChart({ data, limits }: { data: Data; limits?: Limits }) {
  const rate = limits?.errorRate;
  return (
    <LinesChart
      title="Error rate"
      description="Share of requests with status 5xx, or aborted before an answer"
      data={data}
      series={ERROR_RATE}
      format={(value) => formatPercent(value)}
      limit={rate ? { value: rate, label: `Alert limit ${formatPercent(rate)}` } : undefined}
    />
  );
}
