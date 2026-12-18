import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { SentinelEvent } from './event.js';
import type { Settings } from './options.js';
import { VERSION } from './version.js';

const gzipAsync = promisify(gzip);

const REQUEST_TIMEOUT_MS = 10_000;
const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 60_000;
/** A wrong key does not fix itself, so it is tried again only now and then. */
const REFUSED_RETRY_MS = 5 * 60_000;
/** Shows that the app is alive even without traffic. */
const HEARTBEAT_MS = 60_000;

interface Batch {
  id: string;
  events: SentinelEvent[];
  droppedCount: number;
}

/**
 * Keeps events in memory and sends them in the background.
 *
 * Nothing here may throw or wait on behalf of a request. When the server cannot be reached, the
 * buffer stops growing at its limit and the oldest events are dropped and counted.
 */
export class Reporter {
  readonly #settings: Settings;
  readonly #onError: (error: Error) => void;
  #events: SentinelEvent[] = [];
  #dropped = 0;
  /** The batch being sent. It keeps its ID on a retry, so the server can recognise a copy. */
  #pending: Batch | null = null;
  #sending: Promise<void> | null = null;
  #failures = 0;
  #notBefore = 0;
  #lastSentAt = 0;
  #timer: NodeJS.Timeout | undefined;

  constructor(settings: Settings, onError: (error: Error) => void) {
    this.#settings = settings;
    this.#onError = onError;
  }

  /** Sends a configuration report. Failures only count; the next check sends it again. */
  async sendPosture(posture: object): Promise<boolean> {
    try {
      const response = await fetch(this.#settings.postureUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.#settings.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          environment: this.#settings.environment,
          sdk: { name: '@sentinelapi/node', version: VERSION },
          posture,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.text().catch(() => '');
      if (!response.ok) this.#onError(new Error(`the server refused a report: ${response.status}`));
      return response.ok;
    } catch (error) {
      this.#onError(toError(error));
      return false;
    }
  }

  start(): void {
    this.#timer = setInterval(() => this.#flush(), this.#settings.flushIntervalMs);
    // Must not keep a process alive that has nothing else to do.
    this.#timer.unref();
  }

  add(event: SentinelEvent): void {
    this.#events.push(event);
    if (this.#events.length > this.#settings.maxBufferSize) {
      // Dropping a tenth at once is much cheaper than moving the whole list for every event.
      const excess = Math.max(1, Math.floor(this.#settings.maxBufferSize / 10));
      this.#events.splice(0, excess);
      this.#dropped += excess;
    }
    if (this.#events.length >= this.#settings.maxBatchSize) this.#flush();
  }

  /** Sends what is left, but never holds up a shutdown for longer than `timeoutMs`. */
  async stop(timeoutMs: number): Promise<void> {
    clearInterval(this.#timer);
    const deadline = Date.now() + timeoutMs;
    const giveUp = new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref());
    while ((this.#pending || this.#events.length > 0) && Date.now() < deadline) {
      const failures = this.#failures;
      this.#notBefore = 0;
      this.#flush();
      await Promise.race([this.#sending, giveUp]);
      if (this.#failures > failures) return;
    }
  }

  #flush(): void {
    if (this.#sending || Date.now() < this.#notBefore) return;
    this.#pending ??= this.#nextBatch();
    if (!this.#pending) return;
    this.#sending = this.#send(this.#pending)
      .catch((error: unknown) => this.#retryLater(toError(error)))
      .finally(() => {
        this.#sending = null;
        // Catch up at once after a busy moment, not one batch per interval.
        if (this.#failures === 0 && this.#events.length >= this.#settings.maxBatchSize) {
          this.#flush();
        }
      });
  }

  #nextBatch(): Batch | null {
    const heartbeatDue = Date.now() - this.#lastSentAt >= HEARTBEAT_MS;
    if (this.#events.length === 0 && !heartbeatDue) return null;
    const batch = {
      id: randomUUID(),
      events: this.#events.splice(0, this.#settings.maxBatchSize),
      droppedCount: this.#dropped,
    };
    this.#dropped = 0;
    return batch;
  }

  async #send(batch: Batch): Promise<void> {
    const body = await gzipAsync(
      JSON.stringify({
        batchId: batch.id,
        environment: this.#settings.environment,
        sdk: { name: '@sentinelapi/node', version: VERSION },
        droppedCount: batch.droppedCount,
        events: batch.events,
      }),
    );
    const response = await fetch(this.#settings.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.#settings.apiKey}`,
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      },
      body: new Uint8Array(body),
      // The key must not travel to another host.
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const answer = await response.text().catch(() => '');

    if (response.ok) {
      this.#done();
      return;
    }
    if (response.status === 429 || response.status >= 500) {
      const seconds = Number(response.headers.get('retry-after'));
      this.#retryLater(
        new Error(`the server answered ${response.status}`),
        Number.isFinite(seconds) ? seconds * 1000 : 0,
      );
      return;
    }
    // The server will never accept this batch, so keeping it would block everything behind it.
    this.#done();
    const refused = response.status === 401 || response.status === 409;
    if (refused) this.#notBefore = Date.now() + REFUSED_RETRY_MS;
    this.#onError(new Error(`the server refused a batch: ${response.status} ${titleOf(answer)}`));
  }

  #done(): void {
    this.#pending = null;
    this.#failures = 0;
    this.#notBefore = 0;
    this.#lastSentAt = Date.now();
  }

  #retryLater(error: Error, atLeastMs = 0): void {
    const delay = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** this.#failures);
    this.#failures += 1;
    // Spread out, so that many apps do not all come back in the same second.
    this.#notBefore = Date.now() + Math.max(atLeastMs, delay * (0.5 + Math.random() / 2));
    this.#onError(error);
  }
}

const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));

function titleOf(body: string): string {
  try {
    const { title } = JSON.parse(body) as { title?: unknown };
    return typeof title === 'string' ? title : '';
  } catch {
    return '';
  }
}
