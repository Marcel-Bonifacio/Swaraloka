/** Token colour helper: CSS variables hold RGB channels (see src/styles/globals.css). */
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;
/** Plain colour for places that take no opacity modifier (typography plugin variables). */
const solid = (name) => `rgb(var(--${name}))`;

/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Text"',
          '"Segoe UI Variable Text"',
          '"Segoe UI"',
          'system-ui',
          'sans-serif',
        ],
        mono: ['ui-monospace', '"SF Mono"', '"Cascadia Mono"', 'Consolas', 'monospace'],
      },
      fontSize: {
        // Type scale (Apple-style). Weights: 400/500/600 for UI, 700 only for display and largetitle.
        caption: ['11px', { lineHeight: '14px' }],
        small: ['12px', { lineHeight: '16px' }],
        // 13px: list meta lines, settings section titles, small buttons.
        footnote: ['13px', { lineHeight: '18px' }],
        body: ['14px', { lineHeight: '20px' }],
        title: ['15px', { lineHeight: '20px', fontWeight: '600' }],
        // 17px: dialog and empty-state titles, the sidebar wordmark.
        headline: ['17px', { lineHeight: '22px', fontWeight: '600' }],
        heading: ['20px', { lineHeight: '26px', fontWeight: '600', letterSpacing: '-0.01em' }],
        display: ['28px', { lineHeight: '34px', fontWeight: '700', letterSpacing: '-0.02em' }],
        largetitle: ['34px', { lineHeight: '40px', fontWeight: '700', letterSpacing: '-0.022em' }],
      },
      colors: {
        // Swaraloka tokens
        canvas: token('canvas'),
        bg: token('bg'),
        panel: token('panel'),
        raised: token('raised'),
        sidebar: token('sidebar'),
        subtle: token('subtle'),
        // Translucent fills (no opacity modifier): secondary buttons, hovers, inputs, chips.
        fill: 'var(--fill)',
        'fill-strong': 'var(--fill-strong)',
        border: token('border'),
        ink: token('ink'),
        text: token('text'),
        muted: {
          DEFAULT: token('muted'),
          foreground: token('muted'),
        },
        brand: token('brand'),
        'brand-2': token('brand-2'),
        'on-brand': token('on-brand'),
        rec: token('rec'),
        'on-rec': token('on-rec'),
        ok: token('ok'),
        warn: token('warn'),
        // Legacy accents: no visible accent colour in the monochrome theme.
        cyan: token('muted'),
        violet: token('muted'),

        // Older names still used by screens that have not been restyled yet,
        // mapped onto the monochrome tokens above.
        background: token('bg'),
        foreground: token('ink'),
        input: token('border'),
        ring: token('brand'),
        primary: { DEFAULT: token('brand'), foreground: token('on-brand') },
        secondary: { DEFAULT: token('subtle'), foreground: token('ink') },
        card: { DEFAULT: token('panel'), foreground: token('text') },
        popover: { DEFAULT: token('raised'), foreground: token('text') },
        accent: { DEFAULT: token('subtle'), foreground: token('ink') },
        destructive: { DEFAULT: token('rec'), foreground: token('on-brand') },
      },
      textColor: {
        // Red text uses a darker red in light mode so it meets WCAG AA (--rec is 3.55:1 on white).
        rec: token('rec-text'),
      },
      backgroundColor: {
        // `bg-muted` meant a light surface in the old theme.
        muted: token('subtle'),
      },
      borderRadius: {
        sm: '4px',
        control: 'var(--radius-control)',
        card: 'var(--radius-card)',
        dialog: 'var(--radius-dialog)',
        panel: 'var(--radius-panel)',
      },
      boxShadow: {
        pop: 'var(--shadow-pop)',
        panel: 'var(--shadow-panel)',
      },
      transitionTimingFunction: {
        // 150ms ease-out for hover, press and selected states.
        DEFAULT: 'cubic-bezier(0, 0, 0.2, 1)',
      },
      transitionDuration: {
        DEFAULT: '150ms',
      },
      typography: {
        // Prose (summaries) in the token colours, so it follows light/dark without extra classes.
        DEFAULT: {
          css: {
            '--tw-prose-body': solid('text'),
            '--tw-prose-headings': solid('ink'),
            '--tw-prose-lead': solid('text'),
            '--tw-prose-links': solid('ink'),
            '--tw-prose-bold': solid('ink'),
            '--tw-prose-counters': solid('muted'),
            '--tw-prose-bullets': solid('muted'),
            '--tw-prose-hr': solid('border'),
            '--tw-prose-quotes': solid('ink'),
            '--tw-prose-quote-borders': solid('border'),
            '--tw-prose-captions': solid('muted'),
            '--tw-prose-kbd': solid('ink'),
            '--tw-prose-code': solid('ink'),
            '--tw-prose-pre-code': solid('ink'),
            '--tw-prose-pre-bg': solid('subtle'),
            '--tw-prose-th-borders': solid('border'),
            '--tw-prose-td-borders': solid('border'),
          },
        },
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
};
