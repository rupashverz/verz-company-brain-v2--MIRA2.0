import type { Config } from "tailwindcss";

/**
 * The console's design system. Roadmap §2.10.5.
 *
 * Colours are the VERZ HOUSE PALETTE, not shadcn's default slate — orange
 * F27835, teal 13A99B, charcoal 3A3838, read off the real template. An internal
 * tool that looks like every other bootstrapped admin panel is a missed
 * opportunity for nothing in return, and the palette already exists.
 *
 * Everything is declared as an HSL CHANNEL TRIPLE (`24 88% 58%`, not
 * `hsl(...)`) because that is what lets Tailwind compose opacity —
 * `bg-brand/10` for a tint of the same colour is used constantly in this UI and
 * cannot work against a baked `hsl()` string.
 *
 * TWO FONTS, DELIBERATELY. Poppins is the brand face and it is a geometric
 * display font: excellent at 24px in a heading, mediocre at 12px in a table of
 * 126 rows, where a tall x-height and unambiguous digits matter more than
 * character. So Poppins carries headings and Inter carries everything dense.
 * Both are self-hosted by next/font at build time, so no external request is
 * made at runtime and no font-src exception is needed.
 */
const config: Config = {
  darkMode: ["class"],
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        brand: {
          DEFAULT: "hsl(var(--brand))",
          foreground: "hsl(var(--brand-foreground))",
          muted: "hsl(var(--brand-muted))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        // Status colours are named for what they MEAN, not what they look
        // like. A screen that says `text-red-600` cannot be re-themed, and
        // more importantly it cannot be read: `text-danger` says why.
        danger: {
          DEFAULT: "hsl(var(--danger))",
          foreground: "hsl(var(--danger-foreground))",
          muted: "hsl(var(--danger-muted))",
        },
        warning: {
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))",
          muted: "hsl(var(--warning-muted))",
        },
        success: {
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))",
          muted: "hsl(var(--success-muted))",
        },
      },
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
        display: ["var(--font-poppins)", "var(--font-inter)", "system-ui", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "fade-in": {
          from: { opacity: "0", transform: "translateY(2px)" },
          to: { opacity: "1", transform: "none" },
        },
      },
      animation: {
        "fade-in": "fade-in 140ms ease-out",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};

export default config;
