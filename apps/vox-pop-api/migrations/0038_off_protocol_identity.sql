-- Migration 0038: Off-protocol identity verification freshness & reply caller provenance
-- (`docs/decisions/off-protocol-identity.md`).

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS phone_verified_at         timestamptz,
    ADD COLUMN IF NOT EXISTS phone_verification_method text;

UPDATE users
   SET phone_verified_at         = COALESCE(phone_verified_at, updated_at, created_at, now()),
       phone_verification_method = COALESCE(phone_verification_method, 'legacy_backfill')
 WHERE phone_hash IS NOT NULL
   AND phone_verified = true
   AND phone_verified_at IS NULL;

ALTER TABLE reply_enrichments
    ADD COLUMN IF NOT EXISTS caller_channel          text,
    ADD COLUMN IF NOT EXISTS caller_confidence       text,
    ADD COLUMN IF NOT EXISTS caller_stir_attestation text,
    ADD COLUMN IF NOT EXISTS caller_forwarded        boolean,
    ADD COLUMN IF NOT EXISTS caller_verified_at      timestamptz;

ALTER TABLE caller_verifications
    ADD COLUMN IF NOT EXISTS reply_post_id text;

CREATE INDEX IF NOT EXISTS caller_verifications_unverified_uid_idx
    ON caller_verifications (unverified_uid, created_at DESC);
