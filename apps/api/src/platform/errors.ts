import { STATUS_CODES } from 'node:http';
import type { ErrorCode, Problem } from '@sentinelapi/shared';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';

/** An expected failure. Its message is shown to the caller, so it must not contain internals. */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;

  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code: ErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The same answer whether something does not exist or belongs to someone else. */
export const notFound = () => new AppError(404, 'NOT_FOUND', 'Not found');

const CODE_BY_STATUS: Record<number, ErrorCode> = {
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
  503: 'OVERLOADED',
};

function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  problem: Pick<Problem, 'title' | 'status' | 'code' | 'errors'>,
) {
  const body: Problem = {
    type: `urn:sentinelapi:error:${problem.code.toLowerCase().replaceAll('_', '-')}`,
    ...problem,
    requestId: request.id,
  };
  // Serialized here so that a route's own response schema cannot reject an error body.
  return reply
    .code(problem.status)
    .header('content-type', 'application/problem+json; charset=utf-8')
    .serializer((payload: unknown) => JSON.stringify(payload))
    .send(body);
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) =>
    sendProblem(request, reply, { status: 404, code: 'NOT_FOUND', title: 'Not found' }),
  );

  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) {
      if (error.retryAfterSeconds !== undefined) {
        reply.header('retry-after', error.retryAfterSeconds);
      }
      return sendProblem(request, reply, {
        status: error.status,
        code: error.code,
        title: error.message,
      });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return sendProblem(request, reply, {
        status: 400,
        code: 'VALIDATION_FAILED',
        title: 'Request validation failed',
        errors: error.validation.map((issue) => ({
          path: issue.instancePath.slice(1).replaceAll('/', '.'),
          message: issue.message ?? 'Invalid value',
        })),
      });
    }
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      // Raised by Fastify itself, for example malformed JSON or a body that is too large.
      return sendProblem(request, reply, {
        status,
        code: CODE_BY_STATUS[status] ?? 'BAD_REQUEST',
        title: STATUS_CODES[status] ?? 'Bad request',
      });
    }
    request.log.error({ err: error }, 'unhandled error');
    return sendProblem(request, reply, {
      status: 500,
      code: 'INTERNAL_ERROR',
      title: 'Something went wrong on our side',
    });
  });
}
