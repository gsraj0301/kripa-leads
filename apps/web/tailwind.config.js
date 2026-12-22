/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: "var(--brand)",
        "brand-ink": "var(--brand-ink)",
        "teal-900": "var(--teal-900)",
        "teal-700": "var(--teal-700)",
        "teal-600": "var(--teal-600)",
        accent: "var(--accent)",
        "accent-ink": "var(--accent-ink)",
        "accent-soft": "var(--accent-soft)",
        page: "var(--page)",
        surface: "var(--surface)",
        "surface-2": "var(--surface-2)",
        text: "var(--text)",
        "text-dim": "var(--text-dim)",
        rule: "var(--rule)",
        ok: "var(--ok)",
        warn: "var(--warn)",
        urgent: "var(--urgent)",
      },
      fontFamily: {
        sans: ["Karla", "system-ui", "sans-serif"],
        serif: ["Fraunces", "Georgia", "serif"],
        mono: ["IBM Plex Mono", "ui-monospace", "monospace"],
      },
      borderRadius: {
        s: "var(--r-s)",
        m: "var(--r-m)",
        l: "var(--r-l)",
        pill: "999px",
      },
      spacing: {
        gut: "var(--gut)",
      },
    },
  },
  plugins: [],
};
