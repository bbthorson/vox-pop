import type { Context } from 'hono';
import { VOXPOP_XRPC_NSID } from 'shared/nsid';
import { REPLY_MAX_DURATION_SECONDS } from 'shared/types/audio-limits';
import {
    connectorConfigService,
    loadUserProfile,
    screeningService,
} from './ports/bindings.js';
import { resolveVoicemailTargets } from './voicemail-routing-targets.js';
import { getSwitchboardClient, voxpopAppDid } from './switchboard-client.js';
import { phonePlaybackUrl } from './audio-rendition.js';
import { logger } from './logger.js';

/** Swap a target's audio for the version a phone call can play. */
function forPhone<T extends { audioUrl?: string }>(target: T): T {
    return target.audioUrl ? { ...target, audioUrl: phonePlaybackUrl(target.audioUrl) } : target;
}

/**
 * Push a creator's voicemail targets, local phone screening rules, forwarding
 * number, and Vox Pop callback URLs to Switchboard via `putScreeningConfig`.
 *
 * Best-effort: failures are logged at `warn` (never containing plaintext phone
 * numbers) so user config mutations never fail on transient Switchboard errors.
 */
export async function syncOwnerConfigToSwitchboard(c: Context, uid: string): Promise<void> {
    const client = getSwitchboardClient();
    if (!client) return;

    try {
        const profile = await loadUserProfile(uid);
        const ownerDid = profile?.bluesky?.did;
        if (!ownerDid) return;

        const [targets, activeRules, telephonyConfig] = await Promise.all([
            resolveVoicemailTargets(c, uid),
            screeningService.getActiveRules(uid),
            connectorConfigService.getConfig(uid, 'telephony'),
        ]);

        const rawForwarded = telephonyConfig?.settings?.phoneNumber;
        const forwardedPhone =
            typeof rawForwarded === 'string' && rawForwarded.trim().length > 0
                ? rawForwarded.trim()
                : undefined;

        const apiPublicUrl = (process.env.API_PUBLIC_URL?.trim() || 'https://api.voxpop.audio').replace(
            /\/+$/,
            '',
        );

        await client.putScreeningConfig({
            ownerDid,
            ownerUid: uid,
            defaultTarget: targets.default && forPhone(targets.default),
            options: targets.options.map(forPhone),
            bouncerListRules: [],
            localPhoneRules: activeRules.map((r) => ({
                id: r.id,
                action: r.action,
                e164: r.e164,
            })),
            recordMaxLengthSeconds: REPLY_MAX_DURATION_SECONDS,
            ...(forwardedPhone ? { forwardedPhone } : {}),
            callback: {
                audienceDid: voxpopAppDid(),
                recordingUrl: `${apiPublicUrl}/xrpc/${VOXPOP_XRPC_NSID.IngestTelephonyRecording}`,
                verificationUrl: `${apiPublicUrl}/xrpc/${VOXPOP_XRPC_NSID.HandleForwardingVerification}`,
                smsConfirmUrl: `${apiPublicUrl}/xrpc/${VOXPOP_XRPC_NSID.HandleCallerSmsConfirm}`,
                includeCallerE164: true,
            },
        });
    } catch (err) {
        logger.warn(
            { err, uid, requestId: c.get('requestId') },
            '[switchboard-sync] failed to sync owner config to Switchboard',
        );
    }
}
