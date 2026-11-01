import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: ['class'],
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'system-ui', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'monospace'],
      },
      colors: {
        bg: {
          deep: 'var(--bg-deep)',
          DEFAULT: 'var(--bg)',
        },
        // Hue discipline: the raw Tailwind palette is aliased onto the app's
        // token channels so legacy class names resolve to the SAME ramp.
        // slate -> surface/text ramp (kills the competing blacks),
        // cyan/blue/indigo -> accent, emerald/rose/amber/red -> the three
        // signal hues. Nothing new may use these as free colors.
        slate: {
          200: 'rgb(var(--rgb-text-primary) / <alpha-value>)',
          300: 'rgb(var(--rgb-text-primary) / <alpha-value>)',
          400: 'rgb(var(--rgb-text-secondary) / <alpha-value>)',
          500: 'rgb(var(--rgb-text-secondary) / <alpha-value>)',
          800: 'rgb(var(--rgb-surface-2) / <alpha-value>)',
          900: 'rgb(var(--rgb-surface) / <alpha-value>)',
          950: 'rgb(var(--rgb-bg-deep) / <alpha-value>)',
        },
        cyan: {
          200: 'rgb(var(--rgb-accent-light) / <alpha-value>)',
          300: 'rgb(var(--rgb-accent-light) / <alpha-value>)',
          400: 'rgb(var(--rgb-accent) / <alpha-value>)',
          500: 'rgb(var(--rgb-accent) / <alpha-value>)',
        },
        blue: {
          400: 'rgb(var(--rgb-accent) / <alpha-value>)',
          500: 'rgb(var(--rgb-accent) / <alpha-value>)',
        },
        indigo: {
          600: 'rgb(var(--rgb-accent) / <alpha-value>)',
        },
        emerald: {
          300: 'rgb(var(--rgb-healthy) / <alpha-value>)',
          400: 'rgb(var(--rgb-healthy) / <alpha-value>)',
          500: 'rgb(var(--rgb-healthy) / <alpha-value>)',
          600: 'rgb(var(--rgb-healthy) / <alpha-value>)',
          950: 'rgb(var(--rgb-healthy-dim) / <alpha-value>)',
        },
        rose: {
          200: 'rgb(var(--rgb-stopped) / <alpha-value>)',
          300: 'rgb(var(--rgb-stopped) / <alpha-value>)',
          400: 'rgb(var(--rgb-stopped) / <alpha-value>)',
          500: 'rgb(var(--rgb-stopped) / <alpha-value>)',
          600: 'rgb(var(--rgb-stopped) / <alpha-value>)',
          800: 'rgb(var(--rgb-stopped) / <alpha-value>)',
          950: 'rgb(var(--rgb-stopped-dim) / <alpha-value>)',
        },
        amber: {
          300: 'rgb(var(--rgb-caution) / <alpha-value>)',
          400: 'rgb(var(--rgb-caution) / <alpha-value>)',
          500: 'rgb(var(--rgb-caution) / <alpha-value>)',
          800: 'rgb(var(--rgb-caution) / <alpha-value>)',
          950: 'rgb(var(--rgb-caution-dim) / <alpha-value>)',
        },
        red: {
          50: 'rgb(255 235 235 / <alpha-value>)',
          300: 'rgb(var(--rgb-stopped) / <alpha-value>)',
          400: 'rgb(var(--rgb-stopped) / <alpha-value>)',
          500: 'rgb(var(--rgb-stopped) / <alpha-value>)',
        },
        gray: {
          200: 'rgb(var(--rgb-text-primary) / <alpha-value>)',
          300: 'rgb(var(--rgb-text-primary) / <alpha-value>)',
          400: 'rgb(var(--rgb-text-secondary) / <alpha-value>)',
          500: 'rgb(var(--rgb-text-secondary) / <alpha-value>)',
        },
        surface: {
          DEFAULT: 'var(--surface-solid)',
          2: 'var(--surface-2)',
        },
        border: {
          DEFAULT: 'var(--border)',
          strong: 'var(--border-strong)',
        },
        ink: {
          primary: 'var(--text-primary)',
          secondary: 'var(--text-secondary)',
        },
        accent: {
          DEFAULT: 'var(--accent)',
          dim: 'var(--accent-dim)',
        },
        signal: {
          healthy: 'var(--signal-healthy)',
          caution: 'var(--signal-caution)',
          stopped: 'var(--signal-stopped)',
        },
        background: 'var(--background)',
        foreground: 'var(--foreground)',
        card: {
          DEFAULT: 'var(--card)',
          foreground: 'var(--card-foreground)',
        },
        popover: {
          DEFAULT: 'var(--popover)',
          foreground: 'var(--popover-foreground)',
        },
        primary: {
          DEFAULT: 'var(--primary)',
          foreground: 'var(--primary-foreground)',
        },
        secondary: {
          DEFAULT: 'var(--secondary)',
          foreground: 'var(--secondary-foreground)',
        },
        muted: {
          DEFAULT: 'var(--muted)',
          foreground: 'var(--muted-foreground)',
        },
        destructive: {
          DEFAULT: 'var(--destructive)',
          foreground: 'var(--destructive-foreground)',
        },
        input: 'var(--input)',
        ring: 'var(--ring)',
        chart: {
          '1': 'var(--chart-1)',
          '2': 'var(--chart-2)',
          '3': 'var(--chart-3)',
          '4': 'var(--chart-4)',
          '5': 'var(--chart-5)',
        },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 4px)',
        sm: 'calc(var(--radius) - 8px)',
      },
      keyframes: {
        'accordion-down': {
          from: { height: '0' },
          to: { height: 'var(--radix-accordion-content-height)' },
        },
        'accordion-up': {
          from: { height: 'var(--radix-accordion-content-height)' },
          to: { height: '0' },
        },
      },
      animation: {
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
};
export default config;
