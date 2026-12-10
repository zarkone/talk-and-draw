# System design patterns: how to draw them

Each pattern lists what to draw, the one thing to mark, the flow to play, and
the pitfall to say out loud. Draw with `create_diagram` (or `create_sequence`
where it says so), then `mark` the key point, then `play_flow` the main path.
Keep the diagram to the parts of the pattern: 3–7 nodes. Use the user's names
for the parts when the question is about their system.

Notation below: `node(kind)`, `a → b` sync edge, `a ⇢ b` async edge,
`a ↔ b` two-way.

## Caching

### Cache-aside (lazy loading)
- **Draw**: `app(service)`, `cache(cache)`, `db(database)`.
  `app → cache "1. get"`, `app → db "2. miss: read"`, `app ⇢ cache "3. set"`.
- **Mark**: `callout` on the cache: "may be stale until TTL / invalidation".
- **Flow**: hit path (step 1 only), then miss path (1, 2, 3).
- **Pitfall**: stale reads after a write; a thundering herd on a hot key
  that expires. Fix: delete the key on write, add jitter or a lock.

### Write-through / write-behind
- **Draw**: `app → cache "write"`, `cache → db` (through: sync) or
  `cache ⇢ db` (behind: async, batched).
- **Mark**: for write-behind, a `callout` on the async edge: "data lost if
  the cache dies before the flush".

## Messaging

### Publish / subscribe
- **Draw**: `producer(service) ⇢ topic(queue)`, `topic ⇢ consumer A`,
  `topic ⇢ consumer B`, `topic ⇢ consumer C`.
- **Mark**: `bracket` the consumers, label "each gets every event".
- **Flow**: publish, then the fan-out in one step (all three edges).
- **Pitfall**: ordering is per partition only; consumers must be idempotent.

### Competing consumers (work queue)
- **Draw**: `producer ⇢ queue(queue) ⇢ workers(worker)`.
- **Mark**: `callout` on the workers: "each message goes to one worker".
- **Pitfall**: a poison message blocks or loops: add a dead-letter queue.

### Transactional outbox
- **Draw**: `api(service)`, `db(database) "Orders DB"`,
  `outbox(database) "Outbox table"`, `relay(worker)`, `bus(queue)`.
  `api → db "INSERT order"`, `api → outbox "INSERT event"`,
  `relay → outbox "poll"`, `relay ⇢ bus "publish"`.
  Put `db` and `outbox` in one group: "same database".
- **Mark**: `encircle` both INSERT edges (or `db` + `outbox`): "one
  transaction". This is the whole point of the pattern.
- **Flow**: the two INSERTs (one step), poll, publish.
- **Pitfall**: at-least-once delivery: the relay can publish twice, so
  consumers must be idempotent. The dual write it replaces (write DB, then
  publish) loses events on a crash between the two.

### Idempotent consumer
- **Draw**: `bus(queue) ⇢ consumer(service)`, `consumer → seen(database)
  "processed ids"`, `consumer → db(database)`.
- **Mark**: `tick` on "processed ids"; `callout`: "skip if the id is there".
- **Pitfall**: the id check and the write must be one transaction.

### Retries, backoff, dead-letter queue
- **Draw**: `queue ⇢ consumer`, `consumer ⇢ retry(queue) "fail: retry later"`,
  `retry ⇢ consumer`, `consumer ⇢ dlq(queue) "after N tries"`.
- **Mark**: `callout` on the retry edge: "exponential backoff + jitter".

## Data

### CQRS
- **Draw**: `client(client)`, `commands(service)`, `writeDb(database)`,
  `bus(queue)`, `projector(worker)`, `readDb(database) "read model"`,
  `queries(service)`. `client → commands`, `commands → writeDb`,
  `commands ⇢ bus`, `bus ⇢ projector`, `projector → readDb`,
  `client → queries`, `queries → readDb`. Groups: "write side", "read side".
- **Mark**: `callout` on the read model: "eventually consistent".
- **Flow**: a command end to end, then a query.
- **Pitfall**: read-your-own-writes; say how the UI hides the lag.

### Event sourcing
- **Draw**: `cmd(service) → store(queue) "event log (append only)"`,
  `store ⇢ projection(worker) → view(database)`; a `create_table` of 3–4
  sample events (`seq | type | data`) next to the log.
- **Mark**: `bracket` the event rows: "state = fold(events)".
- **Pitfall**: schema changes of old events; snapshots for long streams.

### Leader–follower replication
- **Draw**, `direction: "down"`: `writes(client) → leader(database)`,
  `leader ⇢ f1(database) "replicate"`, `leader ⇢ f2(database)`,
  `reads(client) → f1`, `reads → f2`.
- **Mark**: `callout` on a replicate edge: "async: followers lag";
  for sync replication, say what a slow follower does to writes.
- **Pitfall**: failover can lose the last writes; split brain needs fencing.

### Sharding / partitioning
- **Draw**: `app → router(gateway) "hash(key)"`, `router → s1(database)
  "keys a–h"`, `router → s2 "i–p"`, `router → s3 "q–z"`.
- **Mark**: `highlight` the router: the partition key decides everything.
- **Pitfall**: hot keys; cross-shard queries; resharding (consistent
  hashing moves only ~1/n of the keys).

## Resilience

### Circuit breaker
- **Draw two things**: the call path `caller → breaker(gateway) →
  dependency(external)`, and the breaker's states with `create_diagram`:
  `start → closed(state)`, `closed → open "failures > threshold"`,
  `open → half(state) "after timeout"`, `half → closed "trial ok"`,
  `half → open "trial fails"`.
- **Mark**: `callout` on `open`: "fail fast, no calls".
- **Flow**: closed → open → half-open → closed.

### Rate limiter (token bucket)
- **Draw**: `client → limiter(gateway) → api(service)`,
  `refill(box) "+r tokens/s" ⇢ bucket(cache) "≤ b tokens"`,
  `limiter → bucket "take 1"`, `limiter ⇢ client "429 if empty"` (reply).
- **Mark**: `callout` on the bucket: "b = burst, r = steady rate".
- **Pitfall**: one bucket per key (user, IP); shared store across
  instances (Redis + a script, to stay atomic).

### Backpressure
- **Draw**: `fast(service) ⇢ buffer(queue) "bounded" ⇢ slow(worker)`,
  `slow ⇢ fast "slow down"` (style `plain`, dashed is fine).
- **Mark**: `highlight` the buffer; `callout`: "full → block, drop, or
  shed load". Name which one the system does.

## Distributed transactions

### Saga
- **Orchestrated**: `create_sequence` with `orch(service)`, `orders`,
  `payments`, `stock`. Messages: reserve stock, charge, confirm; then a
  failure branch: charge fails → `reply`, then compensations
  ("release stock") as `async` messages.
- **Choreographed**: `create_diagram` of services that react to each
  other's events through one `bus(queue)`, all edges async.
- **Mark**: `strike` the failed step; `callout` on the compensation:
  "undo, not rollback".
- **Pitfall**: compensations must be idempotent and may run late; there is
  no isolation between sagas.

### Two-phase commit (to contrast with sagas)
- **Draw**: `create_sequence`: coordinator → each participant "prepare",
  replies "yes", then "commit".
- **Mark**: `callout` on the coordinator: "blocks if it dies after prepare".
