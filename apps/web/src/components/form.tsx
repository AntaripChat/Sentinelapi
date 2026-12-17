'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState, type ReactNode } from 'react';
import {
  useForm,
  type DefaultValues,
  type FieldValues,
  type Path,
  type UseFormReturn,
} from 'react-hook-form';
import type { z } from 'zod';
import { ApiError } from '@/lib/api';
import { Button, ErrorNotice } from './ui';

interface FormProps<Input extends FieldValues, Output> {
  schema: z.ZodType<Output, Input>;
  defaultValues: DefaultValues<Input>;
  onSubmit: (values: Output) => Promise<unknown>;
  submitLabel: string;
  danger?: boolean;
  /** Clears the fields afterwards, for forms that can be used again. */
  resetAfter?: boolean;
  children: (form: UseFormReturn<Input, unknown, Output>) => ReactNode;
}

/**
 * Checks with the same schema as the server, then shows what the server objects to on the field
 * it belongs to, or above the button when it belongs to none.
 */
export function Form<Input extends FieldValues, Output>({
  schema,
  defaultValues,
  onSubmit,
  submitLabel,
  danger = false,
  resetAfter = false,
  children,
}: FormProps<Input, Output>) {
  const form = useForm<Input, unknown, Output>({ resolver: zodResolver(schema), defaultValues });
  const [failure, setFailure] = useState<unknown>(null);

  const submit = form.handleSubmit(async (values) => {
    setFailure(null);
    try {
      await onSubmit(values);
      if (resetAfter) form.reset();
    } catch (error) {
      const fields = error instanceof ApiError ? error.fields : [];
      const known = fields.filter((field) => field.path in form.getValues());
      known.forEach(({ path, message }, index) =>
        form.setError(path as Path<Input>, { message }, { shouldFocus: index === 0 }),
      );
      if (known.length === 0) setFailure(error);
    }
  });

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="space-y-5">
      {children(form)}
      <ErrorNotice error={failure} />
      <Button
        type="submit"
        kind={danger ? 'danger' : 'primary'}
        pending={form.formState.isSubmitting}
      >
        {submitLabel}
      </Button>
    </form>
  );
}
