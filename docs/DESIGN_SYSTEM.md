# CreateCV Design System

## Principles

1. **Task first:** editing, reviewing, and exporting take precedence over marketing content.
2. **Truth over spectacle:** AI output is advisory, explicitly labelled, and never invents personal facts.
3. **Readable by people and machines:** the preview and PDF remain semantic, selectable text.
4. **Bilingual by default:** components work in LTR and RTL without separate layouts.
5. **Calm confidence:** the Ember palette — warm parchment surfaces with restrained burnt-orange accents, clear status colors, and minimal motion.

## Color roles

The interface uses semantic CSS tokens rather than hard-coded component colors.

| Role | Light intent | Dark intent | Use |
|---|---|---|---|
| Background | cool off-white | deep navy | Application canvas |
| Card | white | raised navy | Editor cards, dialogs, preview chrome |
| Surface | subtle cool gray | soft navy | Inputs and secondary areas |
| Text | near-black navy | near-white | Primary copy |
| Muted | slate | light slate | Hints and secondary labels |
| Primary | burnt orange #C2410C | orange #F97316 | Selection, links, focus, progress |
| Primary action | burnt orange | orange | Print/export and affirmative actions |
| Success | green | mint green | Saved/complete states |
| Warning | amber | warm amber | Demo and caution states |
| Danger | red | light red | Validation and destructive actions |

Text and interactive states must meet WCAG AA contrast. Color is always paired with text, an icon, or structure.

## Typography

- UI Latin: **Geist** with system fallbacks; display headings in **Instrument Serif**.
- UI Arabic: **Noto Sans Arabic** body with **Reem Kufi** display headings.
- Resume document: conservative, ATS-safe system/font stack.
- Body text: 14–16 px depending on context, never below 12 px for meaningful UI content.
- Headings use a compact scale and weight contrast rather than oversized display type.
- Long-form text uses a 1.5–1.7 line height.

## Spacing and shape

- Base spacing unit: 4 px.
- Common steps: 4, 8, 12, 16, 20, 24, 32, 40 px.
- Input and button height: 44 px minimum; mobile preview action: 48 px.
- Field gaps: 12–16 px; section padding: 16–24 px.
- Control radius: 8–10 px; cards: 12–16 px; status pills: fully rounded.
- Shadows communicate elevation only for floating menus/dialogs and raised cards.

## Components

### Buttons

- Primary: one per immediate decision area; solid indigo with high-contrast text.
- Secondary: outlined/soft surface for reversible actions.
- Toolbar: neutral by default, clear hover/focus state, 44 px target.
- Danger: reserved for destructive confirmation only.
- Icon-only buttons require a translated accessible name.

### Inputs

- Persistent visible label; placeholders are examples, never labels.
- Error messages are adjacent and associated with `aria-describedby`.
- Validation starts on blur, then updates while correcting.
- Required fields use semantic `required`/`aria-required` where appropriate.

### Cards and empty states

- Each resume section is a semantic region with a heading and a short task-focused hint.
- Empty states explain what belongs in the section and whether it is optional.
- Dynamic cards use labelled group semantics and return focus predictably after removal.

### Dialogs and panels

- Labelled with a visible title and `aria-modal`.
- Background is isolated; Tab is trapped; Escape closes; focus returns to the opener.
- Content fits within `calc(100vw - 40px)` on mobile and scrolls internally when necessary.
- Animations use opacity/scale/vertical motion only and are disabled under reduced motion.

### Status and feedback

- Autosave exposes saving, saved, failed, and shared/read-only states.
- Toasts confirm transient actions but never carry the only copy of critical information.
- Busy controls disable repeated submission and preserve a readable label.

## Responsive behavior

- Desktop: two-column editor and sticky preview.
- Tablet: single-column editor with an explicit preview control.
- Mobile: compact brand/status row plus a single horizontally scrollable action row; export appears first.
- Mobile preview: full-screen, text-native A4 canvas with a sticky close header.
- No page-level horizontal overflow at 390 px.

## RTL rules

- Direction is set at the document root.
- Layout uses logical properties (`inline-start`, `inline-end`) wherever practical.
- Icon meaning is not inferred from direction alone.
- Centered dialogs never use the positioned-dialog `translate(-50%, -50%)` animation.
- Arabic accessible names and dynamic field labels come from the same i18n dictionary as visible text.

## Motion and accessibility

- Focus rings remain visible on every interactive element.
- Touch targets are at least 44 × 44 px.
- `prefers-reduced-motion` removes non-essential animations and smooth scrolling.
- Preview content, print output, and links remain keyboard and screen-reader accessible.
- Content is usable at browser zoom and reflows without page-level horizontal scrolling.
