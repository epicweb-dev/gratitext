CREATE TABLE "SendClaim" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('message', 'reminder')),
    "messageId" TEXT,
    "recipientId" TEXT NOT NULL,
    "scheduledAt" TEXT NOT NULL,
    "status" TEXT NOT NULL CHECK ("status" IN ('pending', 'sent', 'failed')),
    "twilioSid" TEXT,
    "error" TEXT,
    "claimedAt" TEXT NOT NULL,
    "sentAt" TEXT
);

CREATE UNIQUE INDEX "SendClaim_messageId_key" ON "SendClaim"("messageId");
CREATE INDEX "SendClaim_status_claimedAt_idx" ON "SendClaim"("status", "claimedAt");
