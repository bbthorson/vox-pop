import { RuleTester } from "eslint";
import rule from "./no-primary-fill-as-ink.mjs";

/**
 * Rule tests for `no-primary-fill-as-ink`.
 *
 * Run with: `node --test eslint-rules/no-primary-fill-as-ink.test.mjs`
 */

const ruleTester = new RuleTester();
const invalid = (classes, match) => ({
    code: `const c = '${classes}';`,
    errors: [{ messageId: "fillAsInk", data: { match } }],
});

ruleTester.run("no-primary-fill-as-ink", rule, {
    valid: [
        // Ink.
        "const c = 'text-primary-ink hover:border-primary-ink/50 border-l-primary-ink';",
        // What sits on the fill.
        "const c = 'bg-primary text-primary-foreground';",
        // Fills, and the things that belong to one.
        "const c = 'bg-primary/10 from-primary/20 to-primary/5';",
        "const c = 'shadow-lg shadow-primary/25 accent-primary';",
        // Not a class.
        "const c = 'primary';",
        "const c = 'my-text-primary';",
    ],
    invalid: [
        invalid("text-sm text-primary", "text-primary"),
        invalid("text-primary/60", "text-primary"),
        invalid("hover:border-primary/50", "border-primary"),
        invalid("data-[state=open]:border-l-primary", "border-l-primary"),
        invalid("focus:ring-2 focus:ring-primary", "ring-primary"),
        invalid("[&_a]:text-primary", "text-primary"),
        invalid("decoration-primary/40", "decoration-primary"),
        {
            code: "const c = `base ${x} fill-primary`;",
            errors: [{ messageId: "fillAsInk" }],
        },
    ],
});
