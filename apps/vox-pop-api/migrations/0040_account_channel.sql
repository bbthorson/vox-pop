-- The account channel (`specs/future/account-channel.md`): what a creator chose
-- about prompts they published to their own AT Protocol account from other apps.
CREATE TABLE IF NOT EXISTS account_channel (
    uid             text        PRIMARY KEY REFERENCES users (uid) ON DELETE CASCADE,
    mode            text        NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'ask')),
    -- The last attempt to read the account, and why it failed if it did.
    last_checked_at timestamptz,
    last_error      text,
    -- The newest page of prompts from the last successful read: what a second
    -- visit inside five minutes is answered from.
    last_page       jsonb
);

CREATE TABLE IF NOT EXISTS account_channel_dismissals (
    uid        text        NOT NULL REFERENCES users (uid) ON DELETE CASCADE,
    remote_uri text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (uid, remote_uri)
);

ALTER TABLE personal_pds_prompts
    -- Which side wrote the record: `voxpop`, or `account` for one collected.
    ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'voxpop' CHECK (source IN ('voxpop', 'account')),
    -- The audio when collecting began, to tell an edit that replaced it.
    ADD COLUMN IF NOT EXISTS audio_cid text,
    ADD COLUMN IF NOT EXISTS changed_at timestamptz,
    ADD COLUMN IF NOT EXISTS stopped_because text CHECK (stopped_because IN ('too-long', 'not-a-prompt'));
