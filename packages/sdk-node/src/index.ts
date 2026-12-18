import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { categorize, safeCorrelationId, type ErrorCategory, type SentinelEvent } from './event.js';
import { resolveOptions, type SentinelOptions } from './options.js';
import { Posture } from './posture.js';
import { Reporter } from './reporter.js';

export type { ErrorCategory, SentinelEvent, SentinelOptions };

const SHUTDOWN_MS = 2_000;
/** Sent for a request whose caller went away. No client ever sees this status. */
const ABORTED_STATUS = 499;
const MAX_ROUTE_LENGTH = 300;
/** A report waits for some answers to look at, then is checked for changes every minute. */
const FIRST_REPORT_MS = 30_000;
const REPORT_CHECK_MS = 60_000;
const REPORT_AT_LEAST_EVERY_MS = 24 * 3_600_000;

/**
 * Creates the Fastify plugin:
 *
 *     app.register(SentinelAPI({ apiKey, endpoint, environment }));
 *
 * Register it before your routes. It runs after each response was sent and never changes one.
 * Whatever goes wrong in here, your app does not notice.
 */
export function SentinelAPI(options: SentinelOptions): FastifyPluginCallback {
  const plugin: FastifyPluginCallback = (app, _options, done) => {
    const report = (error: Error) => {
      try {
        if (options.onError) options.onError(error);
        else app.log.warn(`SentinelAPI: ${error.message}`);
      } catch {
        // A broken onError is not the app's problem either.
      }
    };
    if (options.enabled === false) {
      done();
      return;
    }

    let settings;
    try {
      settings = resolveOptions(options);
    } catch (error) {
      report(new Error(`monitoring is off: ${error instanceof Error ? error.message : 'unknown'}`));
      done();
      return;
    }
    const { ignoreRoutes, beforeSend } = settings;
    const reporter = new Reporter(settings, report);
    const recorded = new WeakSet<FastifyRequest>();
    const posture = settings.posture ? new Posture() : null;
    let reportTimer: NodeJS.Timeout | undefined;
    let lastSignature = '';
    let lastReportAt = 0;
    const reportPosture = async () => {
      if (!posture) return;
      const signature = posture.signature();
      const due = Date.now() - lastReportAt > REPORT_AT_LEAST_EVERY_MS;
      if (signature === lastSignature && !due) return;
      if (await reporter.sendPosture(posture.report())) {
        lastSignature = signature;
        lastReportAt = Date.now();
      }
    };
    const guarded = () => {
      reportPosture().catch((error: unknown) => {
        report(error instanceof Error ? error : new Error('could not send a report'));
      });
    };

    const record = (
      request: FastifyRequest,
      durationMs: number,
      status: number,
      errorCategory: ErrorCategory,
    ) => {
      try {
        if (recorded.has(request)) return;
        recorded.add(request);
        // Unknown addresses share one name. The address itself could contain anything.
        const route = (request.is404 ? undefined : request.routeOptions.url) ?? '__unmatched__';
        if (ignoreRoutes.has(route)) return;
        const correlationId = safeCorrelationId(request.id);
        const event: SentinelEvent = {
          occurredAt: new Date().toISOString(),
          method: request.method,
          route: route.slice(0, MAX_ROUTE_LENGTH),
          status,
          durationMs: Math.round(Math.max(0, durationMs) * 100) / 100,
          errorCategory,
          ...(correlationId !== undefined && { correlationId }),
        };
        const final = beforeSend ? beforeSend(event) : event;
        if (final) reporter.add(final);
      } catch (error) {
        report(error instanceof Error ? error : new Error('could not record a request'));
      }
    };

    app.addHook('onResponse', (request: FastifyRequest, reply: FastifyReply, next) => {
      record(request, reply.elapsedTime, reply.statusCode, categorize(reply.statusCode));
      try {
        // Headers are final here, including cookies that other plugins added while sending.
        posture?.observe(request, reply);
      } catch (error) {
        report(error instanceof Error ? error : new Error('could not observe a response'));
      }
      next();
    });
    app.addHook('onRoute', (route) => {
      try {
        posture?.addRoute(route);
      } catch (error) {
        report(error instanceof Error ? error : new Error('could not read a route'));
      }
    });
    const startedAt = new WeakMap<FastifyRequest, number>();
    app.addHook('onRequest', (request, _reply, next) => {
      startedAt.set(request, performance.now());
      next();
    });
    const sinceStart = (request: FastifyRequest) =>
      performance.now() - (startedAt.get(request) ?? performance.now());
    app.addHook('onTimeout', (request, _reply, next) => {
      record(request, sinceStart(request), 503, 'TIMEOUT');
      next();
    });
    app.addHook('onRequestAbort', (request, next) => {
      record(request, sinceStart(request), ABORTED_STATUS, 'ABORTED');
      next();
    });
    app.addHook('onReady', (next) => {
      reporter.start();
      if (posture) {
        posture.findPlugins((name) => app.hasPlugin(name));
        reportTimer = setTimeout(() => {
          guarded();
          reportTimer = setInterval(guarded, REPORT_CHECK_MS);
          reportTimer.unref();
        }, FIRST_REPORT_MS);
        reportTimer.unref();
      }
      next();
    });
    app.addHook('onClose', (_instance, next) => {
      clearTimeout(reportTimer);
      clearInterval(reportTimer);
      reporter.stop(SHUTDOWN_MS).then(
        () => next(),
        () => next(),
      );
    });
    done();
  };
  // Without this, Fastify would limit the hooks to routes inside the plugin itself.
  return fp(plugin, { name: '@sentinelapi/node', fastify: '5.x' });
}
