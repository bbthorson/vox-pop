-- The look a creator chose for their public pages, prompts, embeds and share
-- cards: the id of a skin in `packages/design-tokens/src/skins.mjs`. NULL is
-- the house look. No CHECK on the value: the API validates writes, and a skin we
-- retire should fall back to the house look rather than need a migration.
ALTER TABLE users ADD COLUMN IF NOT EXISTS page_skin text;
