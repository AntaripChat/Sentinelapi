# 15. Load test results

First baseline, measured on 17 December 2026. **A laptop, not a server:** Apple M2 with 8 GB memory, Docker limited to 4 GB, everything including the load generator on the same machine. Use the numbers to compare versions, not to plan hardware.

## Ingestion

One `ingest`, one `worker`, one PostgreSQL and one Redis container. 60 seconds each, 100 events per batch, 50 routes, 5 projects.

| Events per second | Response P95 | Refused or lost | Waiting batches | Worker CPU | PostgreSQL CPU |
| --- | --- | --- | --- | --- | --- |
| 1,000 | 6.6 ms | 0 | 0 | 20% | 7% |
| 2,000 | 4.0 ms | 0 | 0 | 38% | 13% |
| 4,000 | 3.9 ms | 0 | 0 to 1 | 58% | 26% |

100% CPU means one core. Every event was found in the database afterwards: 60,000, 120,100 and 240,100. The highest rate was chosen by us and is not a limit that was reached. The worker would get there first, and more workers can run side by side.

## Dashboard queries

One environment with 50 endpoints that were busy in every minute of the last 24 hours, 60 requests each.

| Request | P50 | P95 |
| --- | --- | --- |
| Metrics, 24 hours | 74 ms | 90 ms |
| Endpoints, 24 hours | 69 ms | 78 ms |
| Metrics, 14 days | 30 ms | 41 ms |
| Project health | 64 ms | 85 ms |

The first version needed **1,301 ms** at P95 for the same 24 hours. A custom SQL function that adds histograms was the reason. Replacing it with 48 built-in sums fixed it.

## SDK overhead

25,000 requests each, alternating, inside one process without a network.

| | P50 | P95 | P99 |
| --- | --- | --- | --- |
| Without the SDK | 0.008 ms | 0.011 ms | 0.016 ms |
| With the SDK | 0.010 ms | 0.014 ms | 0.019 ms |

## Outages

1,360 requests to the demo API, one every 20 ms or so, while Redis, PostgreSQL and the ingest process were stopped for 12 seconds each, one after the other. The demo API answered every request normally. All 1,360 were counted afterwards, none twice.

## Not measured yet

- The highest possible rate, and several hours of load
- Many tenants at once: this used 5 projects
- A database larger than memory
- Real network delays

## Run it again

Create a few development keys in the app, then:

```bash
docker run --rm --network sentinelapi_default -v "$PWD/scripts/load:/load:ro" -e BASE_URL=http://ingest:4101 -e KEYS=key1,key2 -e EVENTS_PER_SECOND=1000 grafana/k6 run /load/ingest.js
```

One key may send 600 batches per minute, so use one key for every 1,000 events per second.

```bash
pnpm --filter @sentinelapi/node build && node packages/sdk-node/bench.mjs
```
