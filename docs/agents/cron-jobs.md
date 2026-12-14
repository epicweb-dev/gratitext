# Cron jobs and scheduling

- Cron processing is implemented in `app/utils/cron.server.ts`.
- `init()` starts a `setIntervalAsync` loop every 5 seconds to send due texts.
- `sendNextTexts()`:
  - Queries recipients via typed SQL (`getrecipientsforcron`).
  - Processes a 30-minute reminder window.
	- Uses sentinel dates for invalid cron strings to prevent reprocessing.

## Kody

- The disabled `send-due-texts` job looks 30 minutes ahead, can catch a send up
  to 10 minutes late, and reconciles pending send claims. `SMS_LIVE=true` is
  required both to schedule workflows and to send. Kody recipient and queue
  edits refresh the upcoming run; the workflow discards stale slots and drafts.
- The workflow checks the current slot and queue before claiming; the database
  claim also checks opt-outs and excludes competing scheduled sends. Twilio
  lookups can resolve a pending claim but a missing or inconclusive match
  cannot reopen it. A recipient with an unresolved claim is blocked for
  scheduled sends until the outcome is reconciled. Check Twilio and resolve the
  claim before resuming; do not clear it merely because the lookup found nothing.
