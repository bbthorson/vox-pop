// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { ATMOSPHERE_POST_SCOPE } from './posting-scope';
import {
    PDS_PROMPT_SCOPE,
    hasGrantedScope,
    joinUniqueScopes,
    scopeStorageKey,
} from './pds-prompt-scope';

describe('pds-prompt-scope', () => {
    it('keys persisted scope beside oauth:{did}', () => {
        expect(scopeStorageKey('did:plc:alice')).toBe('oauth-scope:did:plc:alice');
    });

    it('deduplicates scope tokens while preserving order', () => {
        expect(
            joinUniqueScopes(ATMOSPHERE_POST_SCOPE, null, undefined, PDS_PROMPT_SCOPE, ATMOSPHERE_POST_SCOPE),
        ).toBe(`${ATMOSPHERE_POST_SCOPE} ${PDS_PROMPT_SCOPE}`);
    });

    it('matches exact and union granted scopes', () => {
        const union = `atproto ${ATMOSPHERE_POST_SCOPE} ${PDS_PROMPT_SCOPE}`;
        expect(hasGrantedScope(PDS_PROMPT_SCOPE, PDS_PROMPT_SCOPE, 'did:plc:alice')).toBe(true);
        expect(hasGrantedScope(union, PDS_PROMPT_SCOPE, 'did:plc:alice')).toBe(true);
        expect(hasGrantedScope(union, ATMOSPHERE_POST_SCOPE, 'did:plc:alice')).toBe(true);
    });

    it('rejects missing, empty, or partial grants', () => {
        expect(hasGrantedScope(null, PDS_PROMPT_SCOPE, 'did:plc:alice')).toBe(false);
        expect(hasGrantedScope('', PDS_PROMPT_SCOPE, 'did:plc:alice')).toBe(false);
        expect(hasGrantedScope('atproto', PDS_PROMPT_SCOPE, 'did:plc:alice')).toBe(false);
        expect(hasGrantedScope('repo:dev.antiphony.audio.post?action=create&action=delete', PDS_PROMPT_SCOPE, 'did:plc:alice')).toBe(false);
        expect(hasGrantedScope('blob:audio/*', PDS_PROMPT_SCOPE, 'did:plc:alice')).toBe(false);
        expect(hasGrantedScope(ATMOSPHERE_POST_SCOPE, PDS_PROMPT_SCOPE, 'did:plc:alice')).toBe(false);
    });
});
