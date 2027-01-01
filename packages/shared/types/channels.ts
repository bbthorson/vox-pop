import { z } from 'zod';

/**
 * Channels — the user-facing inbound/outbound surface over the connector
 * control-plane. See `specs/channels.md`.
 *
 * Phase 1 is a **read-model only**: `GET /api/v1/users/me/channels` projects the
 * scattered per-user channel state (the `telephony` connector envelope, the SIP
 * enrichment doc, the profile's linked Bluesky identity, plus the always-on web
 * / RSS / embed surfaces) into one uniform list. No storage migration — this
 * file defines the projection's shape and the static descriptor registry that
 * both the API (overlaying per-user state) and the settings UI (rendering rows)
 * agree on.
 */

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/**
 * The known channels. Distinct from `ConnectorTypeSchema` (the storage-layer
 * connector allowlist, currently just `telephony`): a channel is the *product*
 * concept, which may map onto a connector, an always-on surface, or a
 * not-yet-built capability.
 */
export const ChannelTypeSchema = z.enum([
    // inbound
    'web-capture',
    'phone',
    // source
    'atproto-account',
    // outbound
    'bluesky-publishing',
    'phone-voicemail',
    'embed',
    'sms-invites',
]);
export type ChannelType = z.infer<typeof ChannelTypeSchema>;

/** `inbound` brings replies in, `outbound` sends prompts out, `source` finds prompts made elsewhere. */
export const ChannelDirectionSchema = z.enum(['inbound', 'outbound', 'bidirectional', 'source']);
export type ChannelDirection = z.infer<typeof ChannelDirectionSchema>;

/**
 * Generic, render-without-channel-knowledge lifecycle. The first five mirror
 * `ConnectorStatus.state`; `coming-soon` marks a registered-but-unbuilt channel
 * so the UI can show it greyed without a special case.
 */
export const ChannelStateSchema = z.enum([
    'active',
    'pending',
    'disabled',
    'unconfigured',
    'error',
    'coming-soon',
]);
export type ChannelState = z.infer<typeof ChannelStateSchema>;

// ---------------------------------------------------------------------------
// Per-channel view (one row in the settings UI)
// ---------------------------------------------------------------------------

export const ChannelViewSchema = z.object({
    type: ChannelTypeSchema,
    direction: ChannelDirectionSchema,
    /** Human label, e.g. "Phone", "Bluesky publishing". */
    label: z.string(),
    /** One-line explanation rendered under the label. */
    description: z.string(),
    /** Generic lifecycle state the UI renders as a status pill. */
    state: ChannelStateSchema,
    /** Channel-specific human detail (e.g. a verification failure reason). */
    statusDetail: z.string().nullable().optional(),
    /** Whether the channel is currently switched on for this user. */
    enabled: z.boolean(),
    /** Always-on surfaces (web capture, RSS, embed) — no real disable. */
    alwaysOn: z.boolean(),
    /** Whether there's a per-channel config screen to open. */
    configurable: z.boolean(),
    /** Requires a paid tier to use (see `docs/feature-gates.md`). */
    gated: z.boolean(),
    /**
     * A prerequisite that must be satisfied elsewhere before this channel works,
     * e.g. `'bluesky-identity'` for Bluesky publishing. Null when self-contained.
     */
    dependsOn: z.string().nullable().optional(),
});
export type ChannelView = z.infer<typeof ChannelViewSchema>;

/**
 * What the account channel does with a prompt it finds. Collecting without
 * asking is a later phase (`specs/future/account-channel.md` § 6).
 */
export const AccountChannelModeSchema = z.enum(['off', 'ask']);
export type AccountChannelMode = z.infer<typeof AccountChannelModeSchema>;

/** A prompt source: a channel plus how it is set and when it last looked. */
export const SourceChannelViewSchema = ChannelViewSchema.extend({
    mode: AccountChannelModeSchema,
    /** When Vox Pop last tried to read the account (ISO 8601), whether or not it could. */
    lastCheckedAt: z.string().nullable(),
});
export type SourceChannelView = z.infer<typeof SourceChannelViewSchema>;

/** Why a prompt found in the account can't collect replies. */
export const AccountPromptBlockSchema = z.enum(['too-long']);

/** A public prompt in the viewer's own account that Vox Pop isn't collecting replies on. */
export const AccountPromptSchema = z.object({
    uri: z.string(),
    cid: z.string(),
    title: z.string(),
    createdAt: z.string(),
    /** The writing app's own claim. Absent when it made none. */
    durationMs: z.number().int().min(0).optional(),
    /** The CID of the audio, for `GET /users/me/channels/account/audio/{cid}`. */
    audioCid: z.string(),
    /** Set when the prompt is listed but can't be collected. */
    blocked: AccountPromptBlockSchema.optional(),
});
export type AccountPrompt = z.infer<typeof AccountPromptSchema>;

export const AccountPromptPageSchema = z.object({
    items: z.array(AccountPromptSchema),
    nextCursor: z.string().nullable(),
});
export type AccountPromptPage = z.infer<typeof AccountPromptPageSchema>;

/** The `GET /users/me/channels` response payload (inside the standard envelope). */
export const ChannelsResponseSchema = z.object({
    inbound: z.array(ChannelViewSchema),
    outbound: z.array(ChannelViewSchema),
    sources: z.array(SourceChannelViewSchema),
});
export type ChannelsResponse = z.infer<typeof ChannelsResponseSchema>;

// ---------------------------------------------------------------------------
// Static descriptor registry — product metadata, identical for every user.
// The API overlays per-user `state` / `enabled` / `statusDetail` on top.
// ---------------------------------------------------------------------------

export interface ChannelDescriptor {
    type: ChannelType;
    direction: ChannelDirection;
    label: string;
    description: string;
    /** No stored config; presence-only status row. */
    alwaysOn: boolean;
    /** Has a config screen (Phase 1 surfaces the flag; screens come later). */
    configurable: boolean;
    /** Paid-tier gated. */
    gated: boolean;
    /** Cross-channel prerequisite (rendered as a "needs …" hint). */
    dependsOn: string | null;
    /** Registered but not built yet — forces `state: 'coming-soon'`. */
    comingSoon: boolean;
}

/**
 * The single source of truth for which channels exist and how they present.
 * Order within each direction is the display order in the settings UI.
 */
export const CHANNEL_DESCRIPTORS: readonly ChannelDescriptor[] = [
    // ── Inbound ──────────────────────────────────────────────────────────
    {
        type: 'web-capture',
        direction: 'inbound',
        label: 'Web capture',
        description: 'Replies left on your public prompt page and embedded widgets.',
        alwaysOn: true,
        configurable: false,
        gated: false,
        dependsOn: null,
        comingSoon: false,
    },
    {
        type: 'phone',
        direction: 'inbound',
        // Inbound voice, through call forwarding. A SIP address would be a
        // second ingress of this same channel, not a channel of its own, but
        // none is provisioned yet (`telephony.sip` is planned).
        label: 'Phone',
        description: 'Forward calls to your Vox Pop inbox, and set what callers hear.',
        alwaysOn: false,
        configurable: true,
        gated: false,
        dependsOn: null,
        comingSoon: false,
    },
    // ── Sources ──────────────────────────────────────────────────────────
    {
        type: 'atproto-account',
        direction: 'source',
        label: 'Your account',
        description: 'Collect replies on prompts you publish from other apps.',
        alwaysOn: false,
        configurable: true,
        gated: false,
        dependsOn: 'bluesky-identity',
        comingSoon: false,
    },
    // ── Outbound ─────────────────────────────────────────────────────────
    {
        type: 'bluesky-publishing',
        direction: 'outbound',
        label: 'Bluesky publishing',
        description: 'Publish your prompts to Bluesky.',
        alwaysOn: false,
        configurable: true,
        gated: false,
        dependsOn: 'bluesky-identity',
        comingSoon: false,
    },
    {
        type: 'phone-voicemail',
        direction: 'outbound',
        // The outbound face of telephony: when a caller reaches the line, the
        // IVR plays the creator's voicemail prompt as the greeting and offers
        // any prompt with a keypad code (apps/telephony IvrService). Both are
        // edited on the Call routing settings screen.
        label: 'Phone voicemail',
        description: 'Callers hear your prompt as the voicemail greeting, then leave a reply.',
        alwaysOn: false,
        configurable: false,
        gated: false,
        dependsOn: null,
        comingSoon: false,
    },
    {
        type: 'embed',
        direction: 'outbound',
        label: 'Embed widget',
        description: 'Drop a capture widget onto your own site.',
        alwaysOn: true,
        configurable: false,
        gated: false,
        dependsOn: null,
        comingSoon: false,
    },
    {
        type: 'sms-invites',
        direction: 'outbound',
        label: 'SMS invites',
        description: 'Text a prompt link to your audience.',
        alwaysOn: false,
        configurable: true,
        gated: true,
        dependsOn: null,
        comingSoon: true,
    },
] as const;

/** Lookup a descriptor by type. */
export function getChannelDescriptor(type: ChannelType): ChannelDescriptor {
    const d = CHANNEL_DESCRIPTORS.find((c) => c.type === type);
    // Exhaustive by construction — every ChannelType has a descriptor above.
    if (!d) throw new Error(`No channel descriptor for type: ${type}`);
    return d;
}

// ---------------------------------------------------------------------------
// Call forwarding — client-side capability flags
// ---------------------------------------------------------------------------

/**
 * Whether the **dedicated-number** (paid) forwarding tier is offered to users.
 *
 * Every dedicated number is a real recurring Twilio purchase (~$1.15/mo) that
 * has to be released by hand, and `setupForwarding` buys one the moment a
 * `tier: 'paid'` request lands — so the option stays off while the flow is
 * being tested.
 *
 * **This constant only controls what the UI offers.** The enforcing half is
 * `TELEPHONY_DEDICATED_NUMBERS_ENABLED` on the telephony service, which 503s a
 * paid setup regardless of what any client sends. Re-enabling means flipping
 * BOTH:
 *
 *   1. this constant, and
 *   2. `"TELEPHONY_DEDICATED_NUMBERS_ENABLED": "true"` in the `vars` of
 *      `apps/telephony/wrangler.jsonc`, then deploy the telephony Worker.
 *
 * It lives here rather than in either client because there are now two of them
 * (apps/web's `CallForwardingSetup`, apps/mobile's `CallRoutingScreen`), and a
 * flag copied per app is a flag that gets flipped in one of them.
 */
export const DEDICATED_NUMBERS_ENABLED = false;
