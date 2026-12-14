# Kody signed Twilio smoke test

Run this only from an approved GratiText package revision, as a package
operator. It calls the existing Kody endpoint, not the Twilio API or the Fly
endpoint. It does not change routing, `SMS_LIVE`, or the send job.

1. Make sure the `twilio-sms` Kody webhook is approved. For the smoke run,
   select the same Key as its trigger-level `twilio` mapping using the run's
   credential picker. A direct export run does not inherit a webhook trigger's
   mapping. The Key must permit signing for `kody.codes`; Kody currently lists
   `api.twilio.com` only for `gratitextTwilio`. An owner must explicitly approve
   the host before this test can run. Do not extract the Key or claim the
   signature is for a different host.
2. In
   [GratiText Webhooks settings](https://kody.codes/@kentcdodds/gratitext/settings#webhooks),
   reveal the current URL. From a trusted operator terminal, use parameterized
   `storageQuery` in the package bucket (with `writable: true`) to create the
   one-shot setup table and insert the URL as a bound parameter. Do not put the
   URL in chat, shell history, source, logs, or export inputs.

   ```sql
   CREATE TABLE IF NOT EXISTS "TwilioSmokeSetup" (
     "id" TEXT PRIMARY KEY,
     "endpoint" TEXT NOT NULL
   );
   INSERT INTO "TwilioSmokeSetup" ("id", "endpoint") VALUES ('twilio-sms', ?);
   ```

3. Invoke `./twilio-sms-smoke` in the package with
   `{"confirm":"gratitext-signed-fixture-only"}`. Run once at a time and do not
   seed another URL while a test is running. The export consumes the URL row
   before signing and never returns the URL or signature. It aborts if the
   reserved Ofcom fixture `+447700900927` already belongs to a user, recipient,
   or opt-out. It signs STOP and START inside Kody. It expects signed STOP to
   create an opt-out (200), START with the STOP signature to be rejected (401)
   without changing that row, and signed START to remove it (200).
4. Check `pass: true` and `cleaned: true`. If the run failed during a delivery
   or was interrupted, inspect only the fixture's opt-out and the setup row
   before retrying. Do not alter a pre-existing opt-out. After the exercise,
   remove any unused setup URL row and drop the now-empty setup table.
