/**
 * ESLint rule: vox-pop/no-primary-fill-as-ink
 *
 * Enforces `specs/design-system.md` § 6: `primary` is a FILL (`bg-primary`),
 * and the brand colour drawn on a ground is `primary-ink` (`text-primary-ink`,
 * `border-primary-ink`, `ring-primary-ink`, …).
 *
 * The two tokens hold the same value today, so using the wrong one looks
 * correct on screen. That is what happened with `--border` and `--input`: call
 * sites drifted across the line while the values matched, and nothing showed it
 * until they were split. `text-primary` is also the stock shadcn spelling, so
 * pasted components bring it back. The first skin with a light brand colour
 * would then have unreadable links.
 *
 * Still allowed, because each paints or belongs to a fill: `bg-primary`,
 * gradient stops, `shadow-primary/25` (a filled button's glow), and
 * `accent-primary` (the filled box of a native checkbox).
 *
 * Detection is on string literals and template chunks anywhere in the file,
 * like `no-hardcoded-colors`. ESLint does not read `.astro` files here, so
 * those are a review concern. apps/mobile has not adopted the split yet.
 */

/** `text-primary`, `hover:border-l-primary/50`; not `text-primary-foreground`. */
const FILL_AS_INK =
    /(?<![\w-])((?:text|border(?:-[trblxyse])?|ring|stroke|fill|decoration|outline|divide|caret)-primary)(?![\w-])/;

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
    meta: {
        type: "problem",
        docs: {
            description:
                "Require `primary-ink`, not the `primary` fill, for brand-coloured text, icons, borders and rings. See specs/design-system.md § 6.",
        },
        messages: {
            fillAsInk:
                "`{{ match }}` draws with the fill token. Use `{{ match }}-ink`: `primary` is for fills (`bg-primary`), `primary-ink` for brand-coloured text, icons, borders and rings. They match today but a skin can separate them. See specs/design-system.md § 6.",
        },
        schema: [],
    },
    create(context) {
        function check(node, value) {
            if (typeof value !== "string") return;
            const match = FILL_AS_INK.exec(value);
            if (match) {
                context.report({ node, messageId: "fillAsInk", data: { match: match[1] } });
            }
        }

        return {
            Literal(node) {
                check(node, node.value);
            },
            TemplateElement(node) {
                check(node, node.value.cooked);
            },
        };
    },
};

export default rule;
