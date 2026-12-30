import { BadgeCheck, ShieldAlert, ShieldCheck, ShieldX, type LucideIcon } from 'lucide-react';
import {
    callerProvenanceLabel,
    type ReplyCallerProvenance,
} from 'shared/types/off-protocol-identity';
import { cn } from '@vox-pop/ui/lib/utils';

export type CallerProvenanceBadgeTier =
    | 'did_authenticated'
    | 'sms_verified'
    | 'carrier_attested'
    | 'unverified'
    | 'verification_failed';

export interface CallerProvenanceBadgeMeta {
    tier: CallerProvenanceBadgeTier;
    label: string;
    description: string;
    tooltip: string;
    toneClass: string;
    Icon: LucideIcon;
}

/**
 * Map a reply's structured `ReplyCallerProvenance` to its short badge label,
 * accessible tooltip/description (via `callerProvenanceLabel`), semantic tone,
 * and icon. Status never relies on color alone — every state pairs a word and
 * a distinct icon.
 */
export function getCallerProvenanceBadgeMeta(
    provenance: ReplyCallerProvenance,
): CallerProvenanceBadgeMeta {
    const description = callerProvenanceLabel(provenance);
    const tooltip = provenance.forwarded ? `${description} · Forwarded call` : description;

    switch (provenance.confidence) {
        case 'did_authenticated':
            return {
                tier: 'did_authenticated',
                label: 'Bluesky Verified',
                description,
                tooltip,
                toneClass: 'bg-success/10 text-success',
                Icon: ShieldCheck,
            };
        case 'sms_verified':
            return {
                tier: 'sms_verified',
                label: 'SMS Verified',
                description,
                tooltip,
                toneClass: 'bg-success/10 text-success',
                Icon: BadgeCheck,
            };
        case 'carrier_attested':
            return {
                tier: 'carrier_attested',
                label: 'STIR A',
                description,
                tooltip,
                toneClass: 'bg-info/10 text-info',
                Icon: ShieldCheck,
            };
        case 'unverified':
            if (provenance.stirAttestation === 'failed') {
                return {
                    tier: 'verification_failed',
                    label: 'Verification Failed',
                    description,
                    tooltip,
                    toneClass: 'bg-destructive/10 text-destructive',
                    Icon: ShieldX,
                };
            }
            return {
                tier: 'unverified',
                label: 'Unverified',
                description,
                tooltip,
                toneClass: 'bg-warning/10 text-warning',
                Icon: ShieldAlert,
            };
    }
}

interface CallerProvenanceBadgeProps {
    provenance?: ReplyCallerProvenance | null;
    className?: string;
}

/**
 * Inline trust badge displaying how a reply's caller/sender was verified.
 * Uses a `<span>` so it is valid inside both inline metadata lines (such as
 * `ReplyListItem`'s `metaLine`) and block containers (`ReplyDetailPanel`).
 */
export function CallerProvenanceBadge({
    provenance,
    className,
}: CallerProvenanceBadgeProps) {
    if (!provenance) return null;

    const meta = getCallerProvenanceBadgeMeta(provenance);
    const { Icon } = meta;

    return (
        <span
            data-testid="caller-provenance-badge"
            data-provenance-tier={meta.tier}
            title={meta.tooltip}
            className={cn(
                'inline-flex items-center gap-1 rounded-full border border-transparent px-2 py-0.5 text-2xs font-medium leading-none shrink-0 whitespace-nowrap',
                meta.toneClass,
                className,
            )}
        >
            <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{meta.label}</span>
        </span>
    );
}
