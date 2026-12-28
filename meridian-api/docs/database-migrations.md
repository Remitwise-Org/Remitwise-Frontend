# Database Migrations

`meridian-api` manages its PostgreSQL schema through TypeORM migrations located in `src/database/migrations/`.

## Configuration

Keep `POSTGRES_SYNC=false` in `.env` (already the default in `.env.example`). Never enable `synchronize` in production — schema changes must go through migrations.

When `DATABASE_URL` is set, the application runs with `synchronize: false` and `migrationsRun: true`.

## Commands

Run all commands from `meridian-api/`:

```bash
# Apply all pending migrations
npm run migration:run

# Revert the most recently applied migration
npm run migration:revert
```

## Baseline Migration

`1786900000000-baseline-schema.ts` creates the initial tables, enums, indexes, foreign keys, and join tables required before the incremental migrations (`1787000000000+`) run. Subsequent migrations remain idempotent on top of the baseline using `IF NOT EXISTS` guards.

## Verification

With a reachable PostgreSQL instance:

```bash
npm run migration:run
npm run test:e2e -- test/migrations.e2e-spec.ts
```

When PostgreSQL is unreachable, `test/migrations.e2e-spec.ts` skips cleanly like the other e2e specs.
