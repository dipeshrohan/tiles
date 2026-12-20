# Tiles load test

signals: 5,000 at 1 Hz · agents: 5 · batch: every 5 s · users: 5 · API: http://localhost:8000

**Passed** over 60 s measured.

- Readings stored: 5,000/s (target 5,000/s); 300,000 sent, 300,000 stored.
- Batches late: median 0 ms, 95th percentile 0 ms, worst 1 ms.

| Request | Answered | Per second | Median ms | 95th ms | 99th ms | Worst ms | Failed |
|---|---:|---:|---:|---:|---:|---:|---|
| ingest | 60 | 1.0 | 204 | 258 | 296 | 296 | - |
| ontology.graph | 43 | 0.7 | 30 | 66 | 75 | 75 | - |
| series.10min | 52 | 0.9 | 9 | 31 | 115 | 115 | - |
| series.day | 50 | 0.8 | 7 | 32 | 37 | 37 | - |
| signals.page | 50 | 0.8 | 106 | 155 | 197 | 197 | - |
| signals.search | 43 | 0.7 | 61 | 83 | 89 | 89 | - |
| warnings | 50 | 0.8 | 7 | 37 | 73 | 73 | - |
