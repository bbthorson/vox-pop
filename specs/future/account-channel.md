---
status: design
last_validated: 2027-01-01
---

# Your account as a channel

> **Status: phase 1 is built (2027-01-01); phases 2 and 3 are not.** It has run
> only against stand-ins, so the checks that need a real account and a real
> phone call are still open (§ 6). It builds on [personal prompts on the user's PDS](../../docs/decisions/pds-prompts.md),
> which shipped the registration and reply plumbing, and on the channels model
> in [`channels.md`](../channels.md).

## 1. What this is for

A creator publishes a voice prompt to their own AT Protocol account from another
app, such as Takes. Today Vox Pop can't see it. It only knows the prompts made
on its own site, so the creator has to record the prompt again to get replies.

This channel connects the creator's account. Public prompts they publish
anywhere show up in Vox Pop, and they choose which ones collect replies. The
other app never calls Vox Pop, and Vox Pop never calls it: the record in the
creator's account is the whole interface.

## 2. What existed before phase 1

| Piece | Before |
| :--- | :--- |
| Register a public prompt by its URI | Built: `POST /api/v1/prompts/register-pds`. It checks that the URI belongs to the viewer's linked account, not which app wrote it |
| Collect private replies to it, by web, embed and phone | Built |
| Public page, archive, and cleanup when the record is deleted | Built |
| **Find prompts Vox Pop didn't write** | Missing |
| **Remember what the creator chose** | Missing |
| **A channel that brings prompts in** | Missing: channels are `inbound` (replies arrive) or `outbound` (prompts go out) |

## 3. Decisions

### 3.1 A third direction: prompt sources

`ChannelDirectionSchema` in `packages/shared/types/channels.ts` gains `source`,
and the response gains a `sources` list beside `inbound` and `outbound`. The
channel's type is `atproto-account`, with the label "Your account" and the
description "Collect replies on prompts you publish from other apps."

Listing it as inbound would be wrong. It doesn't bring in a single reply:
replies to these prompts still arrive by web, embed and phone. A later source,
such as a show's account (§ 7), joins the same group.

### 3.2 Off by default, then ask each time

The channel has three settings:

| Setting | What happens to a new prompt |
| :--- | :--- |
| **Off** (default) | Vox Pop doesn't look |
| **Ask me** (chosen when turned on) | It's listed, with "Collect replies" and "Not this one" |
| **Collect automatically** | It starts collecting, and the creator sees that it did |

Asking is the starting point because collecting replies creates a public page
and opens a prompt to strangers. Publishing a recording elsewhere isn't consent
to that.

"Collect automatically" covers prompts Vox Pop first sees after it was chosen.
Anything older stays in the list to be picked by hand, so switching it on never
opens a back catalogue.

### 3.3 No new permission

The records are public, so reading them needs no OAuth scope and no kept
session. Sign-in stays bare `atproto`, and nobody is asked to consent again.

This is separate from the existing "publish my prompts to my account"
connection, which writes and does need its own scope. Either works without the
other.

### 3.4 What counts as a prompt

A record is offered when all of these hold:

- It's a `dev.antiphony.audio.post` in the viewer's own linked account.
- It has no `reply`. That's what makes it a prompt.
- Its audio is in a `dev.antiphony.embed.audio`.
- Its record key is a TID from the past, as on every prompt Vox Pop writes.
- It isn't already in `personal_pds_prompts`, and the creator hasn't said "Not
  this one".

A prompt over Vox Pop's own limit (`PROMPT_MAX_DURATION_MS`, 90 seconds) is
listed but can't collect replies, and the row says why. The record's duration is
only the other app's claim. Antiphony learns the real one when it trims the
audio, which is after registration. So a prompt that claimed too little, or
nothing, is stopped then (`apps/vox-pop-api/src/lib/collected-prompts.ts`), and
its page tells the creator why. The limit has a second of slack, because a
recorder that stops at 90 seconds runs slightly over.

Private and unlisted prompts never appear. They aren't in the public account.

### 3.5 When Vox Pop looks

It looks when the creator opens Prompts, at most once every five minutes per
person, and when they press "Check now". It reads the newest 50 records, with
"Show older" for the rest. The last result is stored, a failure included, so the
five minutes hold across devices.

There's no background check in the first version. In automatic mode a prompt
therefore starts collecting the next time the creator opens Vox Pop, and the
setting says so. Phase 3 (§ 6) removes the wait.

### 3.6 Collecting never changes what callers hear

An untargeted voicemail goes to the creator's default prompt, or else to their
newest one (`apps/vox-pop-api/src/lib/newest-prompt.ts`). Without a rule, a
prompt collected from another app would become the newest and change the
greeting on the creator's phone line.

So prompts from this channel are left out of the newest-prompt fallback. The
creator can still choose one as the greeting or give it a keypad code. The
settings screens on web and mobile work out the greeting for themselves
(`newestLivePrompt` in `packages/shared/types/voicemail.ts`), so the same rule
is there too.

### 3.7 Stopping is not deleting

| Action | On Vox Pop | In the creator's account |
| :--- | :--- | :--- |
| **Stop collecting** | Archived: the page closes, existing replies stay | Untouched |
| **Delete** | Prompt removed | Record deleted, so it goes from every app |
| **Turn the channel off** | Stops looking. Prompts already collecting carry on | Untouched |

- Stop collecting is the main action, and it's the existing archive. The index
  row stays, so the prompt isn't offered again as new.
- **Not in phase 1:** the dashboard has no delete for any prompt yet. When it
  does, Delete says plainly that the prompt goes from the other app too. It needs the
  publishing scope. Without it, Vox Pop offers Stop collecting and says to
  delete the prompt in the app that made it.
- Vox Pop stops by itself when a prompt turns out to be over the limit, or is
  edited into a reply. It can't be started again while that is true.
- A prompt hidden by moderation stays hidden. Stopping and collecting again must
  not clear it (`docs/moderation.md`).

### 3.8 Changes made in the other app

- **Deleted there:** already handled. Antiphony notices and sends `remote.gone`.
- **Edited there:** Antiphony takes the new version and sends `remote.changed`,
  which Vox Pop logs as unexpected and ignores, because until now only it wrote
  these records. It becomes expected: update the stored `remote_cid`. If the
  audio changed, or can't be read to compare, mark the prompt "Changed since you started collecting" for the
  creator, because earlier replies answered a different question.

## 4. What people see

**Prompts.** A strip above the list, only when there's something to decide:
"2 prompts on your account aren't collecting replies." It opens the list, where
each row has the title, the date, the length, a play button and the two actions.
The list is on the settings screen, so it is in one place. The strip counts only
prompts that can collect replies. Audio plays through the BFF, because the web
app's security policy allows media only from known origins.
No count, no strip: a permanent "nothing new" row is what got the last channels
strip removed.

**A collected prompt** looks like any other, with "From your account" in its
details. We don't name the app that made it, because the record doesn't say.

**Settings.** A section of its own, "Your PDS", in the Inbound channels group,
whose label becomes "Channels" now that it holds more than reply ingress. It has
the settings from § 3.2 (off and on, until phase 2 adds automatic), when Vox Pop
last looked, and "Check now".

**When the account can't be reached,** the strip stays away and settings says
"Couldn't reach your account. Prompts already collecting aren't affected." It
never says there are no prompts when it couldn't look.

The words on screen are "your account" and "prompts". Record and repo stay in
the docs, and PDS appears only as the section's title (§ 8).

## 5. How it's built

### 5.1 Storage

One migration, with both tables cascading from `users`:

- `account_channel`: `uid` (key), `mode` (`off`, `ask`), `last_checked_at`,
  `last_error`, and `last_page`, the newest page as last read. Phase 2 adds
  `auto` and `auto_since`.
- `account_channel_dismissals`: `(uid, remote_uri)` (key), `created_at`.

`personal_pds_prompts` gains `source` (`voxpop` or `account`, default `voxpop`).
§ 3.6 and the "From your account" label read it. For collected prompts it also
keeps the audio's CID from when collecting began, when that audio was first seen
changed, and why Vox Pop stopped collecting, if it did.

This isn't a row in `connector_configs`. That table is for services that send
things in with their own credentials, and here Vox Pop does the reading.

### 5.2 Routes

| Route | Does |
| :--- | :--- |
| `GET /api/v1/users/me/channels` | Adds `sources`. This gives the read-model a client again |
| `PUT /api/v1/users/me/channels/account` | Sets the mode |
| `GET /api/v1/users/me/channels/account/prompts` | Lists prompts not yet decided on, paginated |
| `POST /api/v1/users/me/channels/account/dismissals` | "Not this one". `DELETE` undoes it |
| `GET /api/v1/users/me/channels/account/audio/{cid}` | Plays a prompt's audio from the account |
| `POST /api/v1/prompts/register-pds` | Takes an optional `source: "account"`. With it, the record is read from the account and checked before it is registered |

An account that can't be read is an error, `account_unreachable`, never an empty
list. The routes take a signed-in viewer only, not an API key, until someone needs them.

### 5.3 Reading the account

The BFF reads it, so web and mobile share one implementation. It finds the
host from the linked DID, then calls `com.atproto.repo.listRecords` for
`dev.antiphony.audio.post`.

The host's address comes from a document the user controls. The read is
therefore HTTPS only, refuses private and local addresses, follows no redirects
(`redirect: 'manual'`, see CLAUDE.md), and has limits on time and size. Every
record is parsed with Zod, and one that doesn't parse is skipped and counted,
not fatal. Logs carry the count and the DID, never a title or text.

This is `apps/vox-pop-api/src/lib/account-repo.ts`. Antiphony reads records the
same way to verify them, but its resolver isn't in any published package, and it
doesn't refuse private addresses. Share one when either changes next.

Only the host's name is checked, not what it resolves to. The Worker has no
private network behind it, so a public name pointing at a private address
reaches nothing.

### 5.4 Cost

Registering a prompt asks Antiphony to transcribe and trim it, so every collected
prompt costs something. Listing costs nothing, because it registers nothing.
Automatic mode collects at most five prompts per check and lists the rest, so an
app that publishes hundreds of records can't run up a bill.

Free on every plan, by the cost rule in `docs/feature-gates.md`: it costs what a
prompt recorded on Vox Pop costs.

## 6. Phases

1. **Ask me (built).** The `source` direction, storage, reading, the list, Collect
   replies, Not this one, and settings on web. Adds `prompts.account-channel` to
   `docs/features.yaml`. Useful by itself.
2. **Automatic, and mobile.** The automatic mode with its cap, and the list and
   setting in the app.
3. **Without opening Vox Pop.** Antiphony's planned notifications
   (phase D of its audio service mode) tell Vox Pop when a connected account
   publishes. If that isn't built by then, a bounded check on the BFF's existing
   cron does the job.

**Phase 1 is done when:**

- A prompt written by another app, straight into a real account, is listed,
  collects a web reply and a phone reply, and shows both in the inbox.
- Collecting it doesn't change which greeting a caller hears.
- Stopping leaves the record in the account and the replies in the inbox.
- Deleting or editing it in the other app shows correctly in Vox Pop.
- With the account unreachable, nothing is reported as missing or empty.

**Still to check for real:** every line above, with a prompt from another app in
a real account and a real call.

### What another app has to do

Nothing beyond writing a valid `dev.antiphony.audio.post`. Two things decide
whether it works well: convert the audio to MP3 before uploading, because
account hosts label browser recordings as video (see the decision record), and
keep it to 90 seconds. Takes needs both for its planned "Publish as a prompt"
route.

## 7. Not in this design

- **Other people's accounts.** Listening to prompts from people you follow is a
  feed, with its own moderation questions. `docs/roadmap.md` Phase 5 still
  defers it. This channel reads one account: the signed-in person's own.
- **A show's account.** The same channel for an organization, once account
  linking for organizations is switched on (`specs/organizations.md` § 5).
- **Replies written in other apps.** Replies stay in Vox Pop's private reply
  spaces.

## 8. Decided questions

Both on 2027-01-01.

1. **Longer prompts are not allowed, for now.** The 90 seconds protects callers,
   who hear the whole prompt, and a second limit for web-only prompts is easier
   to add than to take away.
2. **The settings section is called "Your PDS",** to tell it apart from the
   "Account" section. The channel itself stays "Your account".
