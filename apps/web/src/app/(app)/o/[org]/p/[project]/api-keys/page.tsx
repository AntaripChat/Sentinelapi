'use client';

import {
  apiKeyPageSchema,
  createApiKeySchema,
  createdApiKeySchema,
  type ApiKey,
  type Environment,
} from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from '@/components/form';
import { useCurrentOrganization, useCurrentProject } from '@/components/organization-context';
import {
  Button,
  Dialog,
  ENVIRONMENT_LABEL,
  ErrorNotice,
  formatDate,
  Loading,
  PageHeader,
  Section,
  TextField,
} from '@/components/ui';
import { api } from '@/lib/api';

/** The only moment the full key can be seen. */
function NewKey({ value, onDone }: { value: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Copy this key now and store it as a secret. It will not be shown again.
      </p>
      <code className="block rounded-md border border-line bg-surface p-3 text-sm break-all">
        {value}
      </code>
      <div className="flex gap-3">
        <Button
          onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}
        >
          {copied ? 'Copied' : 'Copy key'}
        </Button>
        <Button kind="secondary" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

function EnvironmentKeys({ environment }: { environment: Environment }) {
  const queryClient = useQueryClient();
  const { organization, may } = useCurrentOrganization();
  const [dialog, setDialog] = useState<'create' | { key: string } | { revoke: ApiKey } | null>(
    null,
  );
  const org = organization.id;
  const path = `/environments/${environment.id}/api-keys`;
  const queryKey = ['api-keys', environment.id];
  const { data, error, isPending } = useQuery({
    queryKey,
    queryFn: () => api('GET', `${path}?limit=100`, { org, schema: apiKeyPageSchema }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api('DELETE', `/api-keys/${id}`, { org }),
    onSuccess: () => {
      setDialog(null);
      return queryClient.invalidateQueries({ queryKey });
    },
  });
  const close = () => {
    setDialog(null);
    revoke.reset();
  };
  const active = data?.data.filter((key) => !key.revokedAt) ?? [];
  const mayCreate = may(
    environment.type === 'PRODUCTION' ? 'api_key:write_production' : 'api_key:write',
  );
  const label = ENVIRONMENT_LABEL[environment.type];

  return (
    <Section title={label}>
      {isPending && <Loading />}
      <ErrorNotice error={error} />
      {data && active.length === 0 && <p className="text-sm text-muted">No active keys.</p>}
      {active.length > 0 && (
        <ul className="divide-y divide-line border-y border-line">
          {active.map((key) => (
            <li key={key.id} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{key.name}</p>
                <p className="mt-0.5 text-sm text-muted">
                  <code>{key.prefix}…</code> · Last used: {formatDate(key.lastUsedAt)}
                </p>
              </div>
              {may('api_key:write') && (
                <Button kind="danger" onClick={() => setDialog({ revoke: key })}>
                  Revoke<span className="sr-only"> {key.name}</span>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mayCreate && (
        <Button kind="secondary" className="mt-4" onClick={() => setDialog('create')}>
          Create {label.toLowerCase()} key
        </Button>
      )}
      <Dialog
        open={dialog !== null}
        title={
          dialog === 'create'
            ? `New ${label.toLowerCase()} key`
            : dialog && 'key' in dialog
              ? 'Your new key'
              : 'Revoke this key?'
        }
        onClose={close}
      >
        {dialog === 'create' && (
          <Form
            schema={createApiKeySchema}
            defaultValues={{ name: '' }}
            submitLabel="Create key"
            onSubmit={async (body) => {
              const { key } = await api('POST', path, { org, body, schema: createdApiKeySchema });
              setDialog({ key });
              await queryClient.invalidateQueries({ queryKey });
            }}
          >
            {({ register, formState: { errors } }) => (
              <TextField
                label="Name"
                hint="Where it will be used, for example “web server”."
                error={errors.name?.message}
                {...register('name')}
              />
            )}
          </Form>
        )}
        {dialog && typeof dialog === 'object' && 'key' in dialog && (
          <NewKey value={dialog.key} onDone={close} />
        )}
        {dialog && typeof dialog === 'object' && 'revoke' in dialog && (
          <div className="space-y-5">
            <p className="text-sm text-muted">
              Anything using “{dialog.revoke.name}” stops sending data at once. This cannot be
              undone.
            </p>
            <ErrorNotice error={revoke.error} />
            <div className="flex gap-3">
              <Button
                kind="danger"
                pending={revoke.isPending}
                onClick={() => revoke.mutate(dialog.revoke.id)}
              >
                Revoke key
              </Button>
              <Button kind="secondary" onClick={close}>
                Keep it
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </Section>
  );
}

export default function ApiKeysPage() {
  const project = useCurrentProject();
  return (
    <>
      <PageHeader title="API keys" />
      <p className="-mt-4 mb-8 max-w-xl text-sm text-muted">
        Your API uses a key to send monitoring data for {project.name}. A key can only send data,
        never read it.
      </p>
      {project.environments.map((environment) => (
        <EnvironmentKeys key={environment.id} environment={environment} />
      ))}
    </>
  );
}
