# Data access

- Use Kysely through `#app/utils/db.server.ts`; do not add Prisma Client runtime
  queries.
- Use `db.batch()` for atomic multi-statement writes. SqlStorage does not
  support interactive transactions.
- Page any query that can return more than 1000 rows.
- Keep `prisma/migrations/*/migration.sql` as the schema source and use Prisma
  CLI only to author migrations.
