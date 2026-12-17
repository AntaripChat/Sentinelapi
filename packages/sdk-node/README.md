# @sentinelapi/node

Sends monitoring data from a [Fastify](https://fastify.dev) 5 app to SentinelAPI.

> Not published to npm yet.

```ts
import { SentinelAPI } from '@sentinelapi/node';

app.register(
  SentinelAPI({
    apiKey: process.env.SENTINEL_API_KEY,
    endpoint: 'https://sentinel.example.com',
    environment: 'production',
  }),
);
```

Register it **before** your routes, and keep the key out of your code.

## What is sent

For each request: method, route pattern (`/users/:id`), status code, duration, time, error category and request ID.

**Never read:** bodies, query strings, header and cookie values, the requested address. Requests to unknown addresses are reported as `__unmatched__`.

A request ID is sent only if it has at most 64 letters, digits, `-` or `_`.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Turn everything off |
| `flushIntervalMs` | `5000` | Longest wait before sending |
| `maxBatchSize` | `500` | Events per request |
| `maxBufferSize` | `10000` | Beyond this, the oldest events are dropped and counted |
| `ignoreRoutes` | `[]` | Route patterns that are never reported |
| `beforeSend` | none | Change an event, or drop it by returning `null` |
| `onError` | logs a warning | Told about problems of the SDK itself |

## If something goes wrong

Your app is never affected. Events wait in a buffer with a fixed maximum, sending is retried with growing pauses, and a wrong setting turns monitoring off with a warning. On shutdown the SDK sends what it has, waiting 2 seconds at most.
