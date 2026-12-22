# Design

Visual theme for Kripa Leads, derived from kripa.tech so both surfaces feel like one firm.

## Color strategy

**Restrained.** Teal brand carries ≤10% of surface (primary actions, selection, state indicators). Gold accent ≤5% (CTAs, active states, small highlights). Everything else neutral/ivory. Light mode default with a dark-mode counterpart.

## Palette (OKLCH)

| Role | Token | OKLCH | Hex | Use |
|------|-------|-------|-----|-----|
| brand | --brand | oklch(0.235 0.018 162) | #0B3B36 | brand surfaces, primary buttons, selected state |
| brand-ink | --brand-ink | oklch(0.96 0.005 90) | #FDFBF4 | text on brand |
| brand-dark | --teal-900 | oklch(0.17 0.014 164) | #072B27 | footer, darkest surface |
| brand-bg | --teal-700 | oklch(0.30 0.022 160) | #0F4F47 | cal cards, forms inside dark panels |
| brand-600 | --teal-600 | oklch(0.375 0.028 158) | #166157 | borders inside dark panels |
| accent | --accent | oklch(0.70 0.13 85) | #C9A227 | CTAs, active indicators |
| accent-ink | --accent-ink | oklch(0.18 0.012 70) | #2A2205 | text on gold |
| accent-soft | --accent-soft | oklch(0.84 0.11 88) | #E3C766 | accent on dark |
| page bg | --page | oklch(0.965 0.006 85) | #F7F4EC | document background |
| surface | --surface | oklch(0.988 0.004 85) | #FFFDF7 | card/sheet background |
| surface-2 | --surface-2 | oklch(0.94 0.012 88) | #EFEADD | secondary panels, table zebra |
| ink | --text | oklch(0.125 0.004 295) | #17211F | body text, headings |
| text-dim | --text-dim | oklch(0.45 0.012 195) | #5E6E6A | secondary labels, captions |
| rule | --rule | oklch(0.88 0.008 75) | #DED8C8 | hairline borders, dividers |
| success | --ok | oklch(0.50 0.022 150) | #3E7C5A | success state |
| warning | --warn | oklch(0.56 0.085 75) | #B4722B | warning state |
| urgent | --urgent | oklch(0.50 0.075 30) | #A8412A | error/danger state |

Semantic layer: --text-dim for secondary, --rule for hairlines, --ok/--warn/--urgent for status. Never gray text on tinted bg — use a darker shade of the bg's own hue or a transparency of ink.

## Typography

- **Headings:** Fraunces (serif), Georgia fallback. Weight 600. letter-spacing ≥ -0.04em (floor). `text-wrap: balance` on h1–h3.
- **Body:** Karla (sans-serif), system-ui fallback. Weight 400/500. font-size 17px, line-height 1.62.
- **Mono:** IBM Plex Mono, ui-monospace fallback. Used for labels, eyebrowns, tabular numbers, facts, chips.
- Scale ratio 1.125–1.2 between steps. Fixed rem scale (no clamp headings in product UI). H1 max clamp 4.1rem. Body line length ≤ 65–75ch for prose.

## Layout

- Max content width 1120px; gutters clamp(20px, 5vw, 56px).
- Responsive behavior structural: collapse panels, responsive tables, breakpoint-driven columns.
- Cards only where they're the best affordance; radii: small 6px, medium 12px, large 20px. No 24px+ card rounding.
- Hairline 1px borders (--rule) on cards; subtle hover (border color → accent, slight lift ≤ 3px). No ghost borders + wide shadows together.
- Semantic z-index: dropdown → sticky → modal-backdrop → modal → toast → tooltip.

## Components

Every interactive component: default, hover, focus, active, disabled, loading, error.

- **Buttons:** pill (999px radius), font-weight 600, padding 11px 20px, 1.5px border. Primary: gold fill + accent-ink text. Ghost: hairline border + ink text. Active: translateY 1px. No gradient text.
- **Focus:** 2.5px solid accent outline, 3px offset, 2px radius.
- **Tables:** dense, many rows fine; zebra via surface-2; hairline rules.
- **Inputs:** hairline border, rounded small (6px), focus ring gold.
- **Empty states:** teach the interface, not "nothing here."
- **Skeletons:** for loading, not spinners in content.

## Motion

- 150–250 ms transitions; ease-out-quart/quint/expo. Motion conveys state only (change, feedback, loading, reveal). No page-load orchestration. Reduced motion: instant/crossfade, durations .001ms.

## Register notes

Product register (design serves the product). Earned familiarity over surprise. Consistency screen-to-screen is a virtue; delight saved for moments.

## Application shell

- **Routes:** Dashboard `/`, New run `/runs/new`, Runs `/runs`, Run detail `/runs/:id`, Settings `/settings` (admin only; hidden from reviewers), Not found.
- **Shared chrome:** `Layout` provides the sticky navbar, footer attribution, and signed-in role indicator; `Modal` handles confirmations; `ExplainPanel` presents component-level score evidence, verified quotes, and watch-outs.
- **Patterns:** review cards and inline editing for prospects, status/band chips in mono labels, staged progress for runs, a three-step New run wizard, and admin Settings sections with an explicit confirmation step for changes.
- **Role-aware UI:** hide admin-only navigation and controls from reviewers, but always pair that with server-side `requireAdmin` checks; never rely on the UI alone for authorization.

## Alignment to kripa.tech

Navbar: sticky, blur backdrop, hairline bottom rule, Fraunces brand mark + Karla links, gold CTA button. Hero: dark teal bg, gold radial accent, serif H1, mono facts. Sections: ivory/alt-surface bands, hairline cards, mono eyebrow tags, numbered process steps where sequence matters. Dark mode mirrors light with teal-900 page and ink→EDE7DA.
