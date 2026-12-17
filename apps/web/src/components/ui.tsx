'use client';

import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';

const BUTTON = {
  primary: 'bg-accent text-on-accent hover:opacity-90',
  secondary: 'border border-line hover:bg-surface',
  danger: 'border border-danger text-danger hover:bg-surface',
};

export const buttonClass = (kind: keyof typeof BUTTON = 'primary') =>
  `inline-flex items-center justify-center rounded-md px-3.5 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60 ${BUTTON[kind]}`;

export function Button({
  kind = 'primary',
  pending = false,
  children,
  className = '',
  ...props
}: ComponentProps<'button'> & { kind?: keyof typeof BUTTON; pending?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled === true || pending}
      className={`${buttonClass(kind)} ${className}`}
    >
      {pending ? 'Please wait…' : children}
    </button>
  );
}

const INPUT =
  'w-full rounded-md border border-line bg-surface px-3 py-2 text-base sm:text-sm aria-invalid:border-danger';

interface FieldProps {
  label: string;
  error?: string | undefined;
  hint?: string;
}

/** Connects label, hint and error to the input, so screen readers announce them together. */
function useFieldIds({ error, hint }: FieldProps) {
  const id = useId();
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': described || undefined,
  };
}

function FieldFrame({
  id,
  label,
  error,
  hint,
  children,
}: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextField({ label, error, hint, ...props }: FieldProps & ComponentProps<'input'>) {
  const ids = useFieldIds({ label, error, ...(hint && { hint }) });
  return (
    <FieldFrame id={ids.id} label={label} error={error} {...(hint && { hint })}>
      <input {...props} {...ids} className={INPUT} />
    </FieldFrame>
  );
}

export function SelectField({
  label,
  error,
  hint,
  ...props
}: FieldProps & ComponentProps<'select'>) {
  const ids = useFieldIds({ label, error, ...(hint && { hint }) });
  return (
    <FieldFrame id={ids.id} label={label} error={error} {...(hint && { hint })}>
      <select {...props} {...ids} className={INPUT} />
    </FieldFrame>
  );
}

export function Notice({
  kind = 'info',
  children,
}: {
  kind?: 'info' | 'error';
  children: ReactNode;
}) {
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={`rounded-md border bg-surface px-4 py-3 text-sm ${kind === 'error' ? 'border-danger text-danger' : 'border-line'}`}
    >
      {children}
    </div>
  );
}

/** Shows why something failed, and the ID that finds it in the server log. */
export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const known = error instanceof ApiError ? error : null;
  return (
    <Notice kind="error">
      <p>{known?.message ?? 'Something went wrong. Reload the page and try again.'}</p>
      {known && known.status >= 500 && known.requestId && (
        <p className="mt-1 text-xs">Reference: {known.requestId}</p>
      )}
    </Notice>
  );
}

export function Loading({ what = 'Loading' }: { what?: string }) {
  return (
    <p role="status" className="py-10 text-sm text-muted">
      {what}…
    </p>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-line px-6 py-12 text-center">
      <h2 className="font-medium">{title}</h2>
      {children && <div className="mx-auto mt-2 max-w-md text-sm text-muted">{children}</div>}
    </div>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children}
    </div>
  );
}

export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-5 border-t border-line py-8 first:border-t-0 first:pt-0 md:grid-cols-[14rem_1fr] md:gap-10">
      <div>
        <h2 className="font-medium">{title}</h2>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      <div className="max-w-xl min-w-0">{children}</div>
    </section>
  );
}

/** A native dialog: the browser keeps the focus inside and closes it with Escape. */
export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (open) ref.current?.showModal();
    else ref.current?.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-lg border border-line bg-canvas p-6 text-ink backdrop:bg-black/50"
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {title}
      </h2>
      {open && <div className="mt-4">{children}</div>}
    </dialog>
  );
}

export function formatDate(value: string | null): string {
  if (!value) return 'Never';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value),
  );
}

export const ROLE_LABEL = {
  OWNER: 'Owner',
  ADMIN: 'Admin',
  DEVELOPER: 'Developer',
  VIEWER: 'Viewer',
} as const;

export const ENVIRONMENT_LABEL = {
  DEVELOPMENT: 'Development',
  STAGING: 'Staging',
  PRODUCTION: 'Production',
} as const;
