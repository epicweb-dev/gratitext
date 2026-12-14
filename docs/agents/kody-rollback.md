# GratiText data rollback

The rollback tool reads Kody SQL through the signed-in operator's CLI. It does
not expose rows through a public package export or apply anything to Fly.

1. After final import and verification, while writes and sending are still
   frozen, capture the Kody baseline:
   `bun scripts/gratitext-rollback.ts snapshot kentcdodds PACKAGE_ID BASELINE.json`.
2. If reverting, freeze Kody writes (including inbound SMS) and stop sending
   before capturing the second snapshot with the same command and a new path.
   Pagination is not an atomic snapshot; do not lift the freeze mid-export.
3. Run
   `bun scripts/gratitext-rollback.ts delta BASELINE.json CURRENT.json DELTA.json`.
   Review inserts, updates and deletes, especially message send state, pending
   claims and opt-outs. Reconcile ambiguous sends with Twilio before restarting
   the Fly sender. Do not replay a pending claim as a send.

These files contain private data, including password hashes. Use an
operator-only directory, never commit or paste the files, and remove them after
the rollback window. Sessions and internal tables are excluded. `SendClaim` is
Kody-only for the current Fly schema; use it to reconcile delivery state, not as
a Fly table to restore.
