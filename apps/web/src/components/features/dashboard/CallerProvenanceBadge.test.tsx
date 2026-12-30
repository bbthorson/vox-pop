import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ReplyCallerProvenance } from 'shared/types/off-protocol-identity';
import {
    CallerProvenanceBadge,
    getCallerProvenanceBadgeMeta,
} from './CallerProvenanceBadge';

describe('getCallerProvenanceBadgeMeta', () => {
    it('maps carrier_attested (STIR A) to STIR A with honest carrier label', () => {
        const meta = getCallerProvenanceBadgeMeta({
            channel: 'phone',
            confidence: 'carrier_attested',
            stirAttestation: 'passed_a',
        });
        expect(meta.tier).toBe('carrier_attested');
        expect(meta.label).toBe('STIR A');
        expect(meta.description).toBe('Verified by carrier');
        expect(meta.tooltip).toBe('Verified by carrier');
        expect(meta.toneClass).toContain('text-info');
    });

    it('maps sms_verified to SMS Verified', () => {
        const meta = getCallerProvenanceBadgeMeta({
            channel: 'phone',
            confidence: 'sms_verified',
        });
        expect(meta.tier).toBe('sms_verified');
        expect(meta.label).toBe('SMS Verified');
        expect(meta.description).toBe('Verified by text');
        expect(meta.tooltip).toBe('Verified by text');
        expect(meta.toneClass).toContain('text-success');
    });

    it('maps non-failed unverified states to Unverified', () => {
        const cases: ReplyCallerProvenance[] = [
            { channel: 'phone', confidence: 'unverified' },
            { channel: 'phone', confidence: 'unverified', stirAttestation: 'none' },
            { channel: 'phone', confidence: 'unverified', stirAttestation: 'passed_b' },
            { channel: 'phone', confidence: 'unverified', stirAttestation: 'passed_c' },
        ];
        for (const provenance of cases) {
            const meta = getCallerProvenanceBadgeMeta(provenance);
            expect(meta.tier).toBe('unverified');
            expect(meta.label).toBe('Unverified');
            expect(meta.description).toBe('Unverified caller ID');
            expect(meta.tooltip).toBe('Unverified caller ID');
            expect(meta.toneClass).toContain('text-warning');
        }
    });

    it('maps unverified with failed STIR attestation to Verification Failed', () => {
        const meta = getCallerProvenanceBadgeMeta({
            channel: 'phone',
            confidence: 'unverified',
            stirAttestation: 'failed',
        });
        expect(meta.tier).toBe('verification_failed');
        expect(meta.label).toBe('Verification Failed');
        expect(meta.description).toBe('Unverified caller ID (attestation failed)');
        expect(meta.tooltip).toBe('Unverified caller ID (attestation failed)');
        expect(meta.toneClass).toContain('text-destructive');
    });

    it('maps did_authenticated to Bluesky Verified', () => {
        const meta = getCallerProvenanceBadgeMeta({
            channel: 'phone',
            confidence: 'did_authenticated',
        });
        expect(meta.tier).toBe('did_authenticated');
        expect(meta.label).toBe('Bluesky Verified');
        expect(meta.description).toBe('Verified by Bluesky');
        expect(meta.tooltip).toBe('Verified by Bluesky');
        expect(meta.toneClass).toContain('text-success');
    });

    it('appends forwarded call context to tooltip when forwarded is true', () => {
        const meta = getCallerProvenanceBadgeMeta({
            channel: 'phone',
            confidence: 'unverified',
            stirAttestation: 'none',
            forwarded: true,
        });
        expect(meta.tooltip).toBe('Unverified caller ID · Forwarded call');
    });
});

describe('CallerProvenanceBadge', () => {
    it('renders nothing when provenance is undefined or null', () => {
        const { container: c1 } = render(<CallerProvenanceBadge provenance={undefined} />);
        const { container: c2 } = render(<CallerProvenanceBadge provenance={null} />);
        expect(c1.firstChild).toBeNull();
        expect(c2.firstChild).toBeNull();
    });

    it('renders the badge with tier attribute and tooltip for every state', () => {
        const cases: Array<{
            provenance: ReplyCallerProvenance;
            label: string;
            tier: string;
            tooltip: string;
        }> = [
            {
                provenance: { channel: 'phone', confidence: 'carrier_attested', stirAttestation: 'passed_a' },
                label: 'STIR A',
                tier: 'carrier_attested',
                tooltip: 'Verified by carrier',
            },
            {
                provenance: { channel: 'phone', confidence: 'sms_verified' },
                label: 'SMS Verified',
                tier: 'sms_verified',
                tooltip: 'Verified by text',
            },
            {
                provenance: { channel: 'phone', confidence: 'unverified', stirAttestation: 'none', forwarded: true },
                label: 'Unverified',
                tier: 'unverified',
                tooltip: 'Unverified caller ID · Forwarded call',
            },
            {
                provenance: { channel: 'phone', confidence: 'unverified', stirAttestation: 'failed' },
                label: 'Verification Failed',
                tier: 'verification_failed',
                tooltip: 'Unverified caller ID (attestation failed)',
            },
            {
                provenance: { channel: 'phone', confidence: 'did_authenticated' },
                label: 'Bluesky Verified',
                tier: 'did_authenticated',
                tooltip: 'Verified by Bluesky',
            },
        ];

        for (const { provenance, label, tier, tooltip } of cases) {
            const { unmount } = render(<CallerProvenanceBadge provenance={provenance} />);
            const badge = screen.getByTestId('caller-provenance-badge');
            expect(badge.textContent).toBe(label);
            expect(badge.getAttribute('data-provenance-tier')).toBe(tier);
            expect(badge.getAttribute('title')).toBe(tooltip);
            expect(badge.tagName).toBe('SPAN');
            unmount();
        }
    });
});
