-- Keep historical messages and blocks; restore the opportunity to accept later.
UPDATE "Conversation" AS c
SET "status" = 'pending',
    "consentRequired" = true,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE c."status" = 'declined';
