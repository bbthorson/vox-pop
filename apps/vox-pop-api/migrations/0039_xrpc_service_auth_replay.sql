-- Migration 0039: Replay-protection table for AT Protocol XRPC service-auth JWTs
-- (`@phonicfactory/atproto-cf-auth/service-auth` `PostgresReplayGuard` default schema).

CREATE TABLE IF NOT EXISTS seen_tokens (
    id text PRIMARY KEY,
    expires_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS seen_tokens_expiry ON seen_tokens (expires_at);
