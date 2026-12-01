/** @type {import('tailwindcss').Config} */
//
// Design tokens — "bench instrument" system.
//
// Use the semantic names (abyss, panel, raised, sunken, rule, ink, ink-2, ink-3,
// signal, ...) in new and converted code. The older names (background, surface,
// surface-2, border, foreground, muted, text-secondary, accent, ...) are kept as
// aliases onto the same values so unconverted components keep rendering — do not
// use them in new code.
//
const palette = {
  abyss: "#0A0E10", //   app background — near-black with a faint subsea cast
  panel: "#10161A", //   cards, sidebar, the plot display surface
  raised: "#172026", //  hover, selected rows, secondary buttons
  sunken: "#0C1114", //  inputs and wells sitting below the panel
  rule: "#1F2A31", //    hairline borders and dividers
  "rule-strong": "#2C3A43", // hover / focus borders
  ink: "#E6ECEF", //     primary text
  "ink-2": "#A2B1BA", // secondary text, labels (≈8:1 on panel)
  "ink-3": "#7A8B95", // meta text, placeholders (≈4.9:1 on panel — AA for small text)
  signal: "#CCFF00", //  the brand lime: primary action, selection, focus, cursors — nothing else
  "signal-hover": "#B8E600",
  "signal-ink": "#0A0E10", // text on a signal-filled surface
  alert: "#FF6B5E",
  caution: "#F2B23C",
  good: "#3DDC97",
  info: "#4FC3F7",
  // Cable diagram surroundings: sea water (a muted info) and seabed sediment (a muted tan).
  water: "#3D8DB5",
  sediment: "#B08D57",
};

export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        ...palette,
        // ── legacy aliases (do not use in new code) ──
        background: palette.abyss,
        surface: palette.panel,
        "surface-2": palette.raised,
        border: palette.rule,
        "border-accent": palette["rule-strong"],
        foreground: palette.ink,
        muted: palette["ink-3"],
        "text-secondary": palette["ink-2"],
        accent: palette.signal,
        "accent-hover": palette["signal-hover"],
        "accent-dim": "rgba(204,255,0,0.12)",
        "accent-mid": "rgba(204,255,0,0.24)",
        success: palette.good,
        error: palette.alert,
        warning: palette.caution,
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', "system-ui", "Segoe UI", "sans-serif"],
        mono: ['"IBM Plex Mono"', "ui-monospace", "Consolas", "monospace"],
        // `font-display` is an alias for Plex Sans, kept so any remaining usage
        // renders in the interface face; remove it when converting.
        display: ['"IBM Plex Sans"', "system-ui", "sans-serif"],
      },
      fontSize: {
        // The whole UI uses these five sizes plus the readout. Nothing below 11px.
        meta: ["11px", { lineHeight: "16px" }],
        label: ["12px", { lineHeight: "16px" }],
        body: ["13px", { lineHeight: "20px" }],
        heading: ["14px", { lineHeight: "20px", fontWeight: "600" }],
        title: ["16px", { lineHeight: "24px", fontWeight: "600" }],
        readout: ["24px", { lineHeight: "28px", fontWeight: "500" }],
      },
      borderRadius: {
        sm: "4px",
        DEFAULT: "6px",
        md: "6px",
        lg: "8px",
        xl: "10px",
      },
      boxShadow: {
        pop: "0 8px 24px rgba(0,0,0,0.45), 0 0 0 1px #1F2A31",
      },
    },
  },
  plugins: [],
};
