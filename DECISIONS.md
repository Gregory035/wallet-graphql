# Decisions

Why this project is built the way it is.


## Money type

Chosen: `NUMERIC(18, 2)` in PostgreSQL (`Decimal` in Prisma, integer cents `bigint` in domain math, `Float` scalar in GraphQL).

Storing money in `DOUBLE PRECISION` (`Float`) introduces binary IEEE-754 representation drift right on the seed data: for example, summing `COMPLETED` transactions on Alice's USD account `101` (`0.10 + 0.20 + 0.30`, `33.33 * 3`, etc.) in raw IEEE-754 double precision yields `5723.679999999999` instead of `5723.68`, and Bob's USD account `201` (`0.10 * 3`, `88.88`, `75.25`) yields `620.5699999999999` instead of `620.57`. I added a migration converting `transactions.amount` to `NUMERIC(18, 2)`, perform all balance and monthly aggregation in exact integer cents (`bigint`), and serialize amounts as GraphQL `Float` rounded strictly from exact cents so the required GraphQL query contract returns clean numbers (`5723.68`, `620.57`) without binary tails.


## Primary keys and seed data

Chosen: `SERIAL` ids with sequence synchronization via `setval(pg_get_serial_sequence(...), MAX(id))`.

The seed migration (`20261201132417_data`) inserts explicit primary keys (`users` `1..10`, `accounts` `101..1001`, `transactions` `1..70`). In PostgreSQL, explicit `INSERT` values do not advance a `SERIAL` sequence, so the very first mutation (`INSERT INTO transactions`) after seeding would draw `nextval = 1` and crash with a `23505` unique constraint violation on `transactions_pkey`. Without modifying the already-existing seed migration, I added a follow-up migration (`20261218180000_fix_money_sequences_and_indexes`) that calls `setval` with `MAX(id)` on all three sequences so new rows start cleanly at `id = 71`.


## Balance and available

Chosen: `balance` sums settled (`COMPLETED`) inflows minus outflows; `available` is `balance` minus unresolved outgoing `HELD` amounts (`src/wallet/ledger-calculator.ts`).

- `COMPLETED` transactions settle funds onto `balance`: `+amount` when `account_to = account.id`, `-amount` when `account_from = account.id`. `FAILED` rows never change `balance`.
- An outgoing `HELD` row (`account_from = account.id`) reserves funds and reduces `available` **only while it has no resolving child** (`parent_id = hold.id` with `status IN ('COMPLETED', 'FAILED')`):
  - **Captured hold (`#4` -> `#5`, `#23` -> `#24`):** on account `101`, `#23` holds `80.00` and `#24` (`parent_id = 23`, `COMPLETED`) captures `64.50`. Once `#24` exists, `64.50` is deducted from `balance` and the remaining `15.50` of the `80.00` hold is released.
  - **Voided / failed hold (`#25` -> `#26`):** `#25` holds `25.00`, and `#26` (`parent_id = 25`, `FAILED`) releases the hold, so neither `balance` nor `available` is reduced.
  - **Open outgoing hold (`#22` for `300.00` on `101`, `#32` for `200.00` on `102`, `#50` for `60.00` on `201`, `#56` for `33.33` on `203`):** has no child yet, so it leaves `balance` unchanged and subtracts from `available` (e.g., on `101`: `balance = 5723.68`, `available = 5423.68`).
  - **Incoming hold (`#27` `NULL -> 101` for `1000.00`, `#64` `NULL -> 302` for `300.00`):** pending incoming funds cannot be spent before settlement, so incoming `HELD` rows affect neither `balance` nor `available`.


## Monthly stats

Chosen: UTC calendar months (`YYYY-MM`), per-currency buckets, excluding own-account transfers and netting refunds against the original flow (`src/wallet/ledger-calculator.ts`).

- **Time zone cut:** PostgreSQL stores `TIMESTAMPTZ` in UTC regardless of the literal offset used on `INSERT`. Slicing months in UTC makes buckets deterministic across servers: e.g., `#11` (`2026-01-31 23:30:00-05` = `2026-02-01 04:30:00Z`) lands in `2026-02`, `#21` (`2026-03-01 01:00:00+03` = `2026-02-28 22:00:00Z`) lands in `2026-02`, `#45` (`2026-02-28 23:59:59.999-08` = `2026-03-01 07:59:59.999Z`) lands in `2026-03`, and `#58` (`2025-12-31 23:00:00-02` = `2026-01-01 01:00:00Z`) lands in `2026-01`.
- **Own-account transfers:** moving money between two accounts owned by the same user (`101 -> 102` `#6`, `102 -> 101` `#31`, `202 <-> 203` `#54`/`#55`) does not change the user's net worth and is excluded from `monthlyStats` (while Cross-FX leg `#19` `101 -> 901` USD and `#20` `902 -> 103` EUR goes through external `FX Desk` user `9`, so it is recorded as USD outflow and EUR inflow).
- **Refunds and chargebacks:** an incoming `COMPLETED` transaction whose `parent_id` points to an earlier `COMPLETED` outgoing payment from the same account (`#9`, `#13`, `#21` refunding `#8`; `#36` refunding `#34`; `#52` refunding `#46`; `#62` refunding `#61`) is a refund, not new income — it reduces `expense` in the month the refund settles (which can yield a negative net expense in a month with only a prior-month refund, such as Charlie's `2026-03` `-120`). If that refund is later reversed/charged back (`#53` `201 -> 801` with `parent_id = 52` in `2026-04`), it restores `+400` to `expense`, making `2026-04` net `0` across the `2` events (`#52` and `#53`).
- **Multiple currencies:** currencies cannot be summed without exchange rates, so stats are grouped by `(month, currency)` (and `MonthlyStatType` exposes `currency`, while `AccountType` also exposes single-account `monthlyStats`).


## Mutations and concurrency

Chosen: PostgreSQL row-level pessimistic locking (`SELECT ... FOR UPDATE`) inside `prisma.$transaction`, locking multiple accounts in ascending `id` order (`src/wallet/wallet.service.ts`).

When two stateless Node.js replicas run behind round-robin `nginx` (`server app:3000 resolve` resolves Docker DNS to both replica IPs without sticky sessions), in-process `Map` locks or in-memory balance caches do nothing against requests hitting different replicas simultaneously. Wrapping `withdraw` and `transfer` in a database transaction that executes `SELECT id, user_id, currency FROM accounts WHERE id = ... FOR UPDATE` serializes concurrent operations on the same account at the PostgreSQL row level across all replicas. For `transfer(fromAccountId, toAccountId)`, locking `WHERE id IN (minId, maxId) ORDER BY id ASC FOR UPDATE` guarantees a global lock acquisition order and prevents deadlocks on simultaneous opposite transfers (`A -> B` and `B -> A`).


## Nested data in GraphQL

Chosen: `@ResolveField` resolvers backed by a request-scoped `WalletRequestLoader` (`src/wallet/wallet.resolver.ts`, `src/wallet/wallet-request.loader.ts`).

`Query.user` fetches only the `users` row (`SELECT id, name FROM users WHERE name = $1 ORDER BY id ASC LIMIT 1` — exact case-sensitive match so `'Alice'` does not collide with `'alice'` or `'Alice Jr'`). Within a single GraphQL request, `WalletRequestLoader` memoizes the user's `accounts` promise and the combined `transactions` (+ ancestor `parent_id` rows if needed) promise. Therefore, for the `README` query — whether `transactions` is selected or omitted — at most **3 indexed SQL queries** hit PostgreSQL (`users`, `accounts WHERE user_id = $1`, and `transactions WHERE account_from IN (...) OR account_to IN (...)`), with zero N+1 queries across accounts.


## Database initialization

Chosen: Dedicated one-shot `migrate` service in `docker-compose.yml` (`target: migrator`) before starting `app` replicas.

Running `prisma migrate deploy` inside every replica's startup command causes both replicas to race against `_prisma_migrations` at boot and forces the production runtime image to ship the Prisma CLI and build toolchain. Instead, `docker-compose.yml` runs a separate `migrate` container (`restart: "no"`) once `db` is `service_healthy`, and the two `app` replicas declare `depends_on: migrate: condition: service_completed_successfully`. Migrations execute **exactly once** before traffic starts.


## Dockerfile

Chosen: 3-stage `node:24-alpine` build (`builder`, `migrator`, `runner`) running as non-root `USER node` (`Dockerfile`, `.dockerignore`).

The original 5-line `Dockerfile` copied the raw working tree without installing dependencies, generating the Prisma client, or running `nest build`, so `npm run start:prod` failed immediately. The multi-stage build compiles TypeScript and the generated Prisma client in `builder`, keeps Prisma CLI only in `migrator`, and produces a lean `runner` image containing only production `node_modules` (`npm ci --omit=dev --ignore-scripts`) and compiled `dist/`. On Alpine Linux, the compressed image footprint is ~160 MB (unpacked ~765 MB) and a replica boots to a healthy GraphQL endpoint in ~2–3 seconds.


## Template conventions

Chosen: Replaced misleading `.claude/skills` rules with production-safe multi-replica patterns and removed agent prompt files from the repository.

- **Rejected from `.claude/skills`:**
  - `wallet` skill's `Float` money math, in-memory `AccountLockService` (`Map<accountId, Promise>`), and 30 s in-memory `BalanceCacheService` — unsafe across two unpinned replicas behind round-robin `nginx`.
  - `nestjs-graphql` skill's `numberScalarMode: 'integer'` — would break fractional money amounts by typing every `number` as GraphQL `Int`.
  - `nestjs` skill's default port `3917` — conflicts with `nginx.conf` (`upstream app { server app:3000 resolve; }`).
  - `architecture` skill's 3-app TCP microservice monorepo + CQRS — unnecessary operational complexity for a single-database transactional ledger.
  - `docker` skill's single-stage image with `make` and per-replica `prisma migrate deploy` — causes migration races and bloats the runtime container.
- **Kept:** strict TypeScript (`noImplicitAny: true`, no `any`), clean ESLint + Prettier passes, immutable historical migrations (new changes in a new migration), and English code/documentation.


## What I delegated

Chosen: Manual architecture, data audit, SQL/locking design, and live Docker multi-replica verification.

All domain rules (exact `NUMERIC(18, 2)` and cent-based calculation, hold resolution via `parent_id`, refund/chargeback accounting in UTC monthly stats, `SERIAL` sequence repair, deadlock-free `SELECT ... FOR UPDATE` ordering across 2 replicas, and one-shot Compose migration) were designed against the actual seed rows in `20261201132417_data` and verified end-to-end against two running `app` containers behind `nginx` using live GraphQL queries and concurrent overdraft/deadlock tests.
