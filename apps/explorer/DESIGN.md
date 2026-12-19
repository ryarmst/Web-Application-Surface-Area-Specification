# Explorer design system

Every view in the explorer follows this document. The tokens it names are defined in [`src/design/tokens.css`](src/design/tokens.css), and `src/design/tokens.test.ts` checks the contrast figures below, so a change to a colour that breaks a rule fails the tests.

The explorer is a work tool for people mapping and testing web applications. They keep it open for hours next to a proxy and a terminal, and they scan dense lists more than they read prose. The style follows from that: dark by default, quiet surfaces, small type, and colour reserved for meaning.

## Themes

Dark is the default. Light is one click away (the theme button in the top bar) and is remembered per browser. Both themes are sets of CSS custom properties on `:root[data-theme]`; components use only the tokens, never literal colours.

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--bg-0` | `#0D0F12` | `#F3F4F6` | Application background, behind panes |
| `--bg-1` | `#13161B` | `#FFFFFF` | Pane and view surfaces |
| `--bg-2` | `#1A1E24` | `#EDEFF2` | Hover, table header, inputs |
| `--bg-3` | `#232830` | `#E2E5E9` | Pressed and selected rows |
| `--line` | `#262B33` | `#DDE0E5` | 1 px separators between panes, rows and fields |
| `--line-strong` | `#363C46` | `#C6CAD1` | Focused field borders, resize handles |
| `--fg-1` | `#E4E6EA` | `#16191E` | Primary text |
| `--fg-2` | `#A8AEB8` | `#474E59` | Secondary text, labels |
| `--fg-3` | `#8C939E` | `#5C636E` | Tertiary text: counts, ids, hints |
| `--accent` | `#4CB0C9` | `#08667C` | Selection, focus ring, the active view tab. Nothing else. |

The backgrounds are neutral graphite and neutral grey: no blue, green or warm tint.

## Colour carries meaning only

Apart from the accent, colour appears only where it encodes one of these meanings. Each meaning colour has at least 4.5:1 contrast against all four backgrounds in its theme, so it is legible as text, not only as a dot.

| Meaning | Values and tokens |
| --- | --- |
| Disposition | `--d-allowed`, `--d-partial`, `--d-unauthenticated`, `--d-denied`, `--d-not-found`, `--d-invalid`, `--d-error`, `--d-rate-limited`, `--d-redirected`, `--d-blocked`, `--d-other` |
| HTTP method | `--m-get`, `--m-post`, `--m-put`, `--m-patch`, `--m-delete` (other methods use `--fg-2`) |
| Finding severity | `--sev-critical`, `--sev-high`, `--sev-medium`, `--sev-low`, `--sev-info` |
| Validation level | `--v-error`, `--v-mapped`, `--v-scan-ready` |

Lowest measured contrast: 4.61:1 (dark, `--d-denied` on `--bg-3`) and 4.80:1 (light, `--fg-3` on `--bg-3`).

**Colour is never the only signal.** Every coloured mark is paired with text or a shape:

| Disposition | Glyph | | Disposition | Glyph |
| --- | --- | --- | --- | --- |
| allowed | `✓` | | invalid | `!` |
| partial | `◐` | | error | `‼` |
| unauthenticated | `⊘` | | rate-limited | `⧖` |
| denied | `✕` | | redirected | `↪` |
| not-found | `∅` | | blocked | `▣` |
| other | `?` | | untested | dotted ring, no fill |

Methods and severities are always written out (`GET`, `high`). Validation levels use the level name or a count with its label.

## Type

- **Interface text:** IBM Plex Sans, 13 px base, weights 400, 500 and 600.
- **Machine text:** JetBrains Mono for paths, ids, HTTP, JSON, expressions and every number in a table or count (`font-variant-numeric: tabular-nums`).
- Sizes: 11 px (ids, badges), 12 px (tables, secondary), 13 px (body), 15 px (view headings), 18 px (page headings on the Apps and Glossary pages only).
- Both fonts are under the SIL Open Font License and are bundled through `@fontsource`; nothing loads from a CDN.

## Density and spacing

- Top bar 40 px, status bar 24 px.
- Spacing scale `--sp-1` 4 px, `--sp-2` 8 px, `--sp-3` 12 px, `--sp-4` 16 px. Nothing in between.
- Table rows 28 px (compact) or 32 px (comfortable); compact is the default.
- Panes are separated by 1 px `--line` borders, not gaps or shadows.
- Corner radius 3 px for controls and badges, 4 px for menus and dialogs.
- Shadows only on floating layers (menus, popovers, the command palette, dialogs): `--shadow-float`.
- Focus is a 2 px `--accent` outline offset 1 px, on every focusable element.

## Components

- **Badges** are rectangular with a 3 px radius and a 1 px border in the meaning colour, text in the meaning colour, and no fill (or a 12% tint of it for selected states).
- **Buttons:** one primary style (accent border and text), one default (line border, `--fg-1` text), and icon buttons (24 × 24, no border until hover). Labels are verbs: "Import files", not "Files".
- **Headings** sit directly on the surface. A view heading is one line at 15 px with optional counts in `--fg-3` mono beside it.
- **Empty states** say what is missing and how to add it, in one sentence, with the action as a button.
- **Type icons** come from Lucide (ISC licence), 14 px, stroke 1.75, in `--fg-2`. Each object type has one icon, defined in `src/design/objectTypes.ts`.

## Not used

- Inter or Roboto, or system UI fonts as the primary face.
- Purple or indigo, gradients of any colour, glass and blur effects.
- Uppercase small labels above headings ("eyebrows").
- Fully rounded pill badges.
- Cards nested inside padded cards; card grids for content that is really a list or table.
- Decorative illustrations and emoji in the interface.
- Animation beyond 120 ms opacity and transform transitions for menus and pane collapse. Motion respects `prefers-reduced-motion`.
