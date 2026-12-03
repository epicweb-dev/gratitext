# Setup

We use Bun for package management and scripts. Use `bun install` and `bun run`
for the commands below.

Start with:

```
git clone https://github.com/kentcdodds/gratitext.git
cd gratitext
rm -f prisma/sqlite.db prisma/sqlite.db-journal
bun install
bun run setup:env
bun run setup:local
```

The `bun run setup:local` script does the following:

- Build the app
- Apply pending SQL migrations to the local SQLite database
- Seed the DB
- Install the Playwright browsers

For CI-like setup (used in GitHub Actions), run `bun run setup:env` to copy the
env file, migrate the DB, and build icons. `prisma/schema.prisma` and
`prisma/migrations/` remain the schema and migration-authoring sources; app
queries use Kysely over `SqlStorage`.

You can then run `bun run validate` to verify everything is working before you
get started working.
