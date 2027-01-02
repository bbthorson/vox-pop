import { baseConfig } from "../../eslint-config/base.mjs";
import astro from "eslint-plugin-astro";
import voxPop from "../../eslint-rules/index.mjs";

const config = [
    {
        ignores: ["dist/", ".astro/", "node_modules/", ".next/", "e2e/", "playwright.config.ts", "playwright-report/", "test-results/"],
    },
    ...baseConfig,
    // Teaches ESLint to parse `.astro` files (frontmatter, markup, `class:list`),
    // so the baseline and the design-token rules below cover the pages too.
    // After baseConfig, whose TypeScript parser would otherwise claim them.
    // Pinned to 1.x: 2.x and up need ESLint 10.
    ...astro.configs["flat/base"],
    {
        // `is:inline` scripts ship to the browser exactly as written, and one of
        // them is the error reporter, so they stay in plain old syntax. The plugin
        // lints each script as a virtual file under its page.
        files: ["src/**/*.astro/*.{js,ts}"],
        rules: { "no-var": "off" },
    },
    {
        // Build-time config files run in plain Node, not in the browser or the
        // Workers runtime — `process` is legitimately available there.
        files: ["*.mjs", "*.ts"],
        languageOptions: {
            globals: { process: "readonly", console: "readonly" },
        },
    },
    // Design-token discipline (specs/design-system.md § 6). apps/public is the
    // editorial register, so its colors come from the `.theme-editorial`
    // overlay's ink/rule/surface ramp — same rule, different token names.
    // See the apps/web config for the token gaps these waited on.
    {
        files: ["src/**/*.{ts,tsx,astro}"],
        // Tests name class strings as fixtures; exempt them.
        ignores: ["src/**/*.test.{ts,tsx}"],
        plugins: { "vox-pop": voxPop },
        rules: {
            "vox-pop/no-hardcoded-colors": "error",
            "vox-pop/no-arbitrary-font-size": "error",
            "vox-pop/no-primary-fill-as-ink": "error",
        },
    },
    {
        files: ["src/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: ["firebase-admin", "firebase-admin/*"],
                        message: "apps/public must stay free of the Firebase Admin SDK — it runs as a pure client of the BFF and never needs privileged credentials (and the SDK does not run on workerd). See specs/apps-public-split.md § Gotcha 2 & 9."
                    }
                ]
            }]
        }
    },
];

export default config;
