# Cron jobs and scheduling

- Cron processing is implemented in `app/utils/cron.server.ts`.
- `init()` starts a `setIntervalAsync` loop every 5 seconds to send due texts.
- `sendNextTexts()`:
  - Queries recipients via typed SQL (`getrecipientsforcron`).
  - Processes a 30-minute reminder window.
	- Uses sentinel dates for invalid cron strings to prevent reprocessing.

## Kody

- Kody does not use a recurring cron job. Each eligible recipient is driven by
  a self-scheduling durable workflow (`./scheduled-text`) created via
  `workflows.create({ runAt })`: queued messages run at the recipient's next
  `scheduleCron` slot, and empty-queue reminders run 30 minutes before the slot.
- `SMS_LIVE=true` is required both to schedule workflows and to send. Recipient,
  schedule, message-queue, and subscription edits refresh the recipient's next
  workflow, and each `./scheduled-text` run schedules the following slot when it
  finishes (`syncScheduledTexts` can seed or resync all eligible recipients).
- The workflow checks the current slot and queue before claiming; the database
  claim also checks opt-outs and excludes competing scheduled sends. Twilio
  lookups can resolve a pending claim but a missing or inconclusive match
  cannot reopen it. A recipient with an unresolved claim is blocked for
  scheduled sends until the outcome is reconciled. Check Twilio and resolve the
  claim before resuming; do not clear it merely because the lookup found nothing.
