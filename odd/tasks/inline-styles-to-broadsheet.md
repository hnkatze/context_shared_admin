# inline-styles-to-broadsheet — the panel's ~210 inline declarations become classes

`CLAUDE.md` records this as debt item 3: the pages carry ~210 static `style="…"` attributes that
belong to Broadsheet component classes. An inline declaration cannot be overridden, cannot carry
`:hover`/`:focus`/media queries, and has already killed designed states once.

The migration is a **move, not a retune**: each declaration leaves the markup and reappears, value
verbatim, inside the one stylesheet the panel has. What changes is where it lives, never what it
renders.

Branch: `refactor/inline-styles`, from `development` (`7832cb9`).

## Specs

**S1.** No `style="…"` attribute remains in `src/pages/*.astro` or `src/layouts/Layout.astro`.
A declaration that genuinely cannot be static is allowed only if it is listed in the Log with the
reason it must stay dynamic.

**S2.** Nothing looks different. Every declaration that moves into `src/styles/broadsheet.css`
keeps its value verbatim. No tuning, no cleanup "while we are here", no new spacing.

**S3.** Reuse before invention. Where an existing Broadsheet class already expresses the
declaration (`.text-muted`, `.card-body`, `.card-title`, `.eyebrow`, `.mono`, `.display`, `.shell`,
`.input`, `.btn-*`, `.tag-*`), the element takes that class instead of a new one.

**S4.** New classes are named and grouped by page area, not by element, and two identical inline
declarations on a page collapse into one class. No class named after a line, an index, or a hash.

**S5.** Broadsheet stays the only stylesheet: no `<style>` block inside a page or layout, and no
second CSS file.

**S6.** Where the system already documents a state (hover/active on rows and buttons, focus-visible
rings, `aria-current` on nav links), a class that now owns the resting declarations must not
outrank those state rules.

**S7.** `npm run check` reports 0 errors and `npm run build` succeeds after every page.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1-S7 | inline (cards.astro + class vocabulary) | `f6defd1` |
| T2 | S1-S7 | inline (health.astro) | `ff86e3d` |
| T3 | S1-S7 | inline (keys.astro) | `759ac3c` |
| T4 | S1-S7 | worker (index.astro) | — |
| T5 | S1-S7 | inline (login.astro + Layout.astro) | `11df5c9` |
| T6 | S1-S7 | inline (projects.astro) | `66c4aed` |
| T7 | S1, S4 | inline (CLAUDE.md debt line, final count) | `66c4aed` |

## Log

**L1** user: "Vamos a trabajar en 2 proyectos al mismo tiempo, context share y el web, miremos pls
que fue lo ultimo que trabajamos"
**L2** user, on what to do in the panel: "Commitear CLAUDE.md y bajar la deuda de inline styles",
with the detail "empezando por cards.astro" (45 inline declarations in `health.astro`, 59 in
`cards.astro`).
**L3** taken: the uncommitted `CLAUDE.md` update (which already recorded the built screens and
renumbered the debt) is committed as the first commit of this branch, `65b9885`, because the debt
line it names is what this feature changes.
**L4** decision: the migration is mechanical and per page. One page per work unit, `cards.astro`
first because it is the largest and it sets the class vocabulary the rest follow.
**L5** slice boundary: `f6defd1` (cards) and `ff86e3d` (health) close the first review slice at
+566 authored lines, past the ~400 line unit; T3-T7 are the second. Choose the delivery shape
(one PR, or chained per page) when publishing — not before.
**L6** every page so far also carried its styles as hoisted `*_STYLE` constants in the frontmatter
(`NOTICE_STYLE`, `ALERT_STYLE`, `SECTION_HEADING_STYLE`, `LIST_STYLE`, `STATUS_STYLE`). Those are
inline declarations with a variable name, and they blocked states exactly the same way; they became
classes too. `keys.astro` added 36 blocks, not the 31 the debt line counted.
**L7** the card row is not cards-specific: the board renders the same row, so `cards-key-line`,
`cards-key`, `cards-summary-text`, `cards-meta`, `cards-meta-line`, `cards-meta-project` and
`cards-meta-caret` became `row-*` and moved into the shared block, and `cards-tag-count`,
`cards-empty`, `health-alert` and `health-signals-head` became `tag-count`, `empty-note`,
`alert-banner` and `section-head`. Each rename is a name swap in one already-committed page plus one
CSS move; together they are the difference between four pages with one vocabulary and four pages
with four.
**L8** the board's selected chip was the one declaration in these pages already pretending to be a
state — spliced into a template literal. It is `board-chip-active` now, which is the point of this
whole feature in one line.
**L9** closed. `grep -rn 'style=' src --include=*.astro` returns exactly one line: the health
meter's fill. Six pages and the layout went from ~210 blocks to one, and the shared vocabulary at
the top of the stylesheet is what let the last three pages cost so little: `page-intro`,
`page-lead`, `section-heading`, `section-head`, `alert-banner`, `alert-title`, `alert-detail`,
`plain-rows`, `row-*`, `tag-count`, `sep`, `panel-main`. Two more states stopped being strings
(`board-chip-active`, `projects-row-editing`) — an inline style cannot carry a state, so those were
not style debt, they were fake states.
**L10** the verification that made this safe to do at that speed: for every page, an exact
normalised comparison of every declaration in the removed `style="…"` attributes against the
stylesheet, plus a check that no page-specific class is used without being defined and none is
defined without being used. Values moved verbatim, so the check is decisive; it caught nothing at
the end but reported a real mismatch twice along the way.
