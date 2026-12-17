// k6: how many events per second one ingest process and one worker can take.
// See docs/development/15-load-test-results.md for how to run it and what came out.
import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { uuidv4 } from './uuid.js';

const EVENTS_PER_BATCH = Number(__ENV.EVENTS || 100);
const rate = Number(__ENV.EVENTS_PER_SECOND || 1000) / EVENTS_PER_BATCH;

export const options = {
  scenarios: {
    ingest: {
      executor: 'constant-arrival-rate',
      rate,
      timeUnit: '1s',
      duration: __ENV.DURATION || '60s',
      preAllocatedVUs: 50,
      maxVUs: 200,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.001'],
    http_req_duration: ['p(95)<100'],
  },
};

const keys = __ENV.KEYS.split(',');

export default function sendBatch() {
  const now = Date.now();
  const events = Array.from({ length: EVENTS_PER_BATCH }, () => ({
    occurredAt: new Date(now - Math.random() * 5000).toISOString(),
    method: 'GET',
    route: `/items/${Math.floor(Math.random() * 50)}/:id`,
    status: Math.random() < 0.98 ? 200 : 500,
    durationMs: Math.exp(3 + Math.random() * 2),
    errorCategory: 'NONE',
  }));
  const response = http.post(
    `${__ENV.BASE_URL}/api/v1/ingestion/events`,
    JSON.stringify({
      batchId: uuidv4(),
      environment: 'development',
      sdk: { name: 'k6', version: '0' },
      events,
    }),
    {
      headers: {
        authorization: `Bearer ${keys[exec.scenario.iterationInTest % keys.length]}`,
        'content-type': 'application/json',
      },
    },
  );
  check(response, { accepted: (r) => r.status === 202 });
}
