-- Personal public prompts written to the author's own AT Protocol PDS
-- and registered with Antiphony audio-service mode (`docs/decisions/pds-prompts.md`).
CREATE TABLE IF NOT EXISTS personal_pds_prompts (
    post_id    text        PRIMARY KEY,
    author_uid text        NOT NULL REFERENCES users (uid) ON DELETE CASCADE,
    author_did text        NOT NULL,
    remote_uri text        NOT NULL UNIQUE,
    remote_cid text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS personal_pds_prompts_author_created_idx
    ON personal_pds_prompts (author_uid, created_at DESC, post_id DESC);
