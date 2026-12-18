'use client';

import {
  CHECK_INTERVALS_SECONDS,
  setTargetSchema,
  targetResponseSchema,
  type Environment,
  type Target,
} from '@sentinelapi/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { api } from '@/lib/api';
import { Form } from './form';
import { useCurrentOrganization } from './organization-context';
import { Button, ENVIRONMENT_LABEL, ErrorNotice, Loading, SelectField, TextField } from './ui';

const formSchema = z.object({
  baseUrl: setTargetSchema.shape.baseUrl,
  healthPath: z.string().regex(/^\/[\w\-./~%]*$/, 'Start with "/" and leave out query strings'),
  checkIntervalSeconds: z.coerce.number<string>(),
  safeChecksEnabled: z.boolean(),
});

function Verification({
  target,
  path,
  onVerified,
}: {
  target: Target;
  path: string;
  onVerified: () => unknown;
}) {
  const { organization } = useCurrentOrganization();
  const [authorized, setAuthorized] = useState(false);
  const { dnsName, dnsValue, fileUrl, fileContent } = target.verification;
  const verify = useMutation({
    mutationFn: (method: 'DNS_TXT' | 'WELL_KNOWN_FILE') =>
      api('POST', `${path}/verify`, {
        org: organization.id,
        body: { method, authorized },
        schema: targetResponseSchema,
      }),
    onSuccess: onVerified,
  });
  const code = 'block rounded-md border border-line bg-surface p-2 text-xs break-all';
  return (
    <div className="space-y-4 rounded-md border border-line p-4 text-sm">
      <p className="font-medium">Prove that you control this host</p>
      <p className="text-muted">Checks start afterwards. Use one of the two ways.</p>
      <div className="space-y-1.5">
        <p>1. Serve this text at this address:</p>
        <code className={code}>{fileUrl}</code>
        <code className={code}>{fileContent}</code>
      </div>
      <div className="space-y-1.5">
        <p>2. Or add this DNS record of type TXT:</p>
        <code className={code}>{dnsName}</code>
        <code className={code}>{dnsValue}</code>
      </div>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={authorized}
          onChange={(event) => setAuthorized(event.target.checked)}
        />
        I am allowed to monitor this host.
      </label>
      <ErrorNotice error={verify.error} />
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={!authorized || verify.isPending}
          onClick={() => verify.mutate('WELL_KNOWN_FILE')}
        >
          Check file
        </Button>
        <Button
          kind="secondary"
          disabled={!authorized || verify.isPending}
          onClick={() => verify.mutate('DNS_TXT')}
        >
          Check DNS
        </Button>
      </div>
    </div>
  );
}

/** Uptime checks of one environment: address, proof of control, interval. */
export function TargetSettings({ environment }: { environment: Environment }) {
  const { organization, may } = useCurrentOrganization();
  const queryClient = useQueryClient();
  const org = organization.id;
  const path = `/environments/${environment.id}/target`;
  const query = {
    queryKey: ['target', environment.id],
    queryFn: () => api('GET', path, { org, schema: targetResponseSchema }),
  };
  const { data, error, isPending } = useQuery(query);
  const reload = () => queryClient.invalidateQueries(query);
  const remove = useMutation({
    mutationFn: () => api('DELETE', path, { org }),
    onSuccess: reload,
  });
  const label = ENVIRONMENT_LABEL[environment.type];
  if (isPending) return <Loading />;
  if (error) return <ErrorNotice error={error} />;
  const { target } = data;
  const editable = may('project:write');

  return (
    <details className="border-t border-line py-4 last:border-b">
      <summary className="cursor-pointer text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted">
          {' '}
          {target
            ? `${target.baseUrl} · ${target.verifiedAt ? 'active' : 'waiting for proof'}`
            : 'not set up'}
        </span>
      </summary>
      <div className="mt-5 space-y-6">
        {target && !target.verifiedAt && editable && (
          <Verification target={target} path={path} onVerified={reload} />
        )}
        {editable && (
          <Form
            key={target?.baseUrl ?? ''}
            schema={formSchema}
            defaultValues={{
              baseUrl: target?.baseUrl ?? '',
              healthPath: target?.healthPath ?? '/health',
              checkIntervalSeconds: String(target?.checkIntervalSeconds ?? 60),
              safeChecksEnabled: target?.safeChecksEnabled ?? true,
            }}
            submitLabel="Save"
            onSubmit={async (body) => {
              await api('PUT', path, { org, body, schema: targetResponseSchema });
              await reload();
            }}
          >
            {({ register, formState: { errors } }) => (
              <>
                <TextField
                  label="Address of your API"
                  placeholder="https://api.example.com"
                  error={errors.baseUrl?.message}
                  {...register('baseUrl')}
                />
                <TextField
                  label="Health path"
                  hint="Answers with a status below 400 while everything works."
                  error={errors.healthPath?.message}
                  {...register('healthPath')}
                />
                <SelectField label="Check every" {...register('checkIntervalSeconds')}>
                  {CHECK_INTERVALS_SECONDS.map((seconds) => (
                    <option key={seconds} value={seconds}>
                      {seconds === 60 ? 'minute' : `${seconds / 60} minutes`}
                    </option>
                  ))}
                </SelectField>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" {...register('safeChecksEnabled')} />
                  <span>
                    Daily security scans may send up to five harmless requests to this host: no
                    credentials, no data, nothing that changes anything.
                  </span>
                </label>
              </>
            )}
          </Form>
        )}
        {target && editable && (
          <>
            <ErrorNotice error={remove.error} />
            <Button kind="danger" pending={remove.isPending} onClick={() => remove.mutate()}>
              Remove uptime checks
            </Button>
          </>
        )}
      </div>
    </details>
  );
}
