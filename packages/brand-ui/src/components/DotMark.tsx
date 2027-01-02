'use client';

import React from 'react';
import { m } from 'framer-motion';
import { cn } from '../utils/cn';

const DOT_LABEL_MIN = 140;

export type DotMarkVariant = 'filled' | 'empty' | 'ring' | 'ghost';
export type DotMarkTone = 'primary' | 'accent-warm' | 'muted';

interface DotMarkProps {
    children?: React.ReactNode;
    /**
     * Visual treatment:
     * - `filled`: solid surface, heavy border, shadow — "content lives here"
     * - `empty`: the same dot with a sunken face: "nothing recorded yet".
     *   For a recorder, whose button inside says what to do; it turns into
     *   `filled` when there is audio.
     * - `ring`: transparent with outlined stroke: "your turn", for a dot too
     *   small to hold a button. The stroke is full-strength (>= 3:1) because
     *   nothing else says it.
     * - `ghost`: muted, subtle — for merged or quiescent states
     */
    variant?: DotMarkVariant;
    /**
     * Color expression. `primary` is the canonical brand coral (used for both
     * listen and reply dots); `accent-warm` is an optional editorial terracotta;
     * `muted` removes chroma.
     */
    tone?: DotMarkTone;
    /** Explicit pixel size. Overrides `className` sizing. */
    size?: number;
    /** Tailwind size fallback when `size` is not given. */
    className?: string;
    /** Inline style passthrough (merged with size when provided). */
    style?: React.CSSProperties;
    /** Optional small caps label rendered inside the circle. */
    label?: string;
    labelPosition?: 'top' | 'bottom';
    /** Framer Motion layoutId for smooth transitions between instances. */
    layoutId?: string;
}

/**
 * DotMark — the circular visual primitive used across Vox Pop public pages.
 *
 * Evolves the previous `components/ui/Dot.tsx` with an explicit variant/tone
 * system so the editorial register can express filled vs ring vs ghost without
 * hardcoded colors in consumers. Children render as interior content
 * (`ListenDot`, `ReplyDot`, icons, typography).
 *
 * Outline widths and the shadow are shape tokens (`design-tokens/shape.css`). The
 * circle is not: two dots are the brand in every page theme.
 */
export function DotMark({
    children,
    variant = 'filled',
    tone = 'primary',
    size,
    className,
    style,
    label,
    labelPosition = 'bottom',
    layoutId,
}: DotMarkProps) {
    const showLabel = label && (!size || size >= DOT_LABEL_MIN);
    const labelPosClass = labelPosition === 'top' ? 'top-[18%]' : 'bottom-[18%]';

    const variantClass =
        variant === 'filled'
            ? // Playing (`ListenDot` sets `data-progress`): the outline becomes the
              // track its progress fills, so it goes quiet and the shadow rests.
              'bg-surface-raised border-(length:--dot-border) shadow-dot has-[[data-progress]]:shadow-none has-[[data-progress]]:[--dot-filled-edge:25%]'
            : variant === 'empty'
              ? 'bg-dot-empty border-(length:--dot-border) shadow-dot'
              : variant === 'ring'
                ? 'bg-transparent border-(length:--dot-border)'
                : 'bg-surface-sunken border-(length:--dot-border-quiet)';

    const toneBorderClass =
        variant === 'filled' || variant === 'empty'
            ? tone === 'primary'
                ? 'border-primary-ink/(--dot-filled-edge)'
                : tone === 'accent-warm'
                  ? 'border-accent-warm/(--dot-filled-edge)'
                  : 'border-rule'
            : variant === 'ring'
              ? // A ring means "your turn" — it carries meaning, so its stroke
                // must clear WCAG 1.4.11's 3:1 on every ground in every
                // register. No alpha: the old /60 and /70 strokes measured
                // 1.9-2.6:1 in the light registers. The muted ring takes the
                // control-boundary token, not `--rule` (1.6:1).
                tone === 'primary'
                  ? 'border-primary-ink'
                  : tone === 'accent-warm'
                    ? 'border-accent-warm'
                    : 'border-input'
              : 'border-rule/50';

    const mergedStyle: React.CSSProperties = size
        ? { width: size, height: size, ...style }
        : style ?? {};

    // Only enable Framer's `layout` animation when `layoutId` is provided.
    // The two features only make sense together here (shared-element
    // transitions across the merge-state swap in `EditorialPublicPrompt`).
    // With fluid sizing (`size-[clamp(...)]` via className), leaving
    // `layout` on unconditionally causes a vmin tick to retrigger layout
    // measurement, which cancels inner enter-animations — most visibly
    // the ReplyDot mic button, which stalled at opacity ~0.1 in embed
    // mode before this gate was added.
    const enableLayoutAnim = !!layoutId;

    return (
        <m.div
            layout={enableLayoutAnim}
            layoutId={layoutId}
            className={cn(
                'group/dot rounded-full relative flex items-center justify-center transition-colors',
                variantClass,
                toneBorderClass,
                className
            )}
            style={mergedStyle}
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
        >
            <div className="w-full h-full flex items-center justify-center">
                {children}
            </div>
            {showLabel && (
                <span
                    className={cn(
                        'absolute left-0 right-0 text-center pointer-events-none select-none',
                        'font-heading font-bold uppercase text-2xs tracking-[0.18em]',
                        // Always ink-subtle: terracotta at /70 is ~2:1, and this
                        // is real text, not decoration.
                        'text-ink-subtle',
                        'transition-opacity group-has-[[data-progress]]/dot:opacity-0',
                        labelPosClass
                    )}
                >
                    {label}
                </span>
            )}
        </m.div>
    );
}
