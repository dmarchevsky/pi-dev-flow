---
name: flow-design
description: >
  Create or capture a project's design system: tokens (colour, type, spacing,
  radii, shadows) in one stylesheet, base controls built only on them, and a
  rendered catalog page, then point the dev-flow playbook at them
  (designSystem, designCatalog, mockupWidths) so --ui mockups are held to it.
  Extracts the system an existing UI already has, or generates a small one
  from brand inputs. Use for "set up a design system", "extract our tokens",
  "make a style guide", "component catalog", "our screens all look different".
argument-hint: "[extract | new] [area...]"
---

# flow-design

The design system lives in the repo as code, never in the playbook. The playbook
only points at it, and the `--ui` approve gate holds every mockup to it. This
skill builds what the playbook points at. Order of importance: **one source of
truth, what the app already looks like, as little system as covers it.**

## 0. Where this runs

- Inside a dev-flow feature, so the system is planned, approved, checked and
  merged like any change: `flow start design-system --ui`. Bound to no flow →
  start one; never write the system on the default branch.
- This flow creates the system and wires the playbook. It does **not** move
  existing screens onto it. Each screen to migrate is parked with
  `flow roadmap add` and done in its own flow, so no PR rewrites the whole UI.
- Pick the path with the operator: **extract** (an app with screens: the
  common case) or **new** (no UI yet, or the operator wants a fresh look).
  An existing app that wants a new look is extract first, then a separate
  restyle flow.

## 1. Find what is already there

Read before you write. The repo may already hold half a system:
- a CSS file full of `--custom-properties`, a Tailwind config / `@theme`,
  `tokens.json` (Tokens Studio / Style Dictionary), shadcn `components.json`,
  `.storybook/`, a `components/ui/` folder;
- the playbook's `designSystem` / `designCatalog` keys (`flow status`, or
  `.dev-flow/project.md` under `## global`).

What exists is the starting point. Extend it, never fork a second one beside it.

## 2. Extract: capture the system the code already has

Like a `--baseline` spec capture: write down what the UI does today, without
redesigning it.

1. **Audit.** Script it, don't eyeball it (a short node script in the plan's
   scratch or `scripts/`): every distinct colour, font family, font size, line
   height, spacing value, radius, shadow and media-query breakpoint across the
   app's CSS / CSS-in-JS / class names, each with its use count and a few
   files. Normalize first (`#FFF` = `#ffffff` = `rgb(255,255,255)`).
2. **Cluster.** Near-duplicates are one value the app lost track of:
   colours within a small perceptual distance (ΔE ≲ 3 in OKLab/Lab), sizes
   within 1–2px. The most-used value of a cluster wins. A one-off used once
   is a candidate to drop. List it, don't silently map it.
3. **Propose the scale** in design.md (plan.md under `specs = plan`): one table
   per group: token name, value, the old values it absorbs, use count. Name
   tokens by role, not by look: `--color-fg`, `--color-fg-muted`,
   `--color-accent`, `--color-danger`, `--space-1…n`, `--radius-sm/md`,
   `--font-sans`, `--text-sm/md/lg`. Keep the theme's light/dark split if the
   app has one.
4. **Inventory the controls.** Buttons, inputs, selects, checkboxes, cards,
   badges, tabs, dialogs, toasts, whatever the screens use. For each, list the
   variants and states (hover, focus, disabled, error, loading) and where it
   appears. Two hand-rolled versions of one control are a finding: the plan
   picks one.
5. **Show it.** Render the catalog draft (§4) as the plan's mockup, plus one
   "before" strip of a real screen, so the operator approves a picture and not
   just a table.

## 3. New: generate a small system from brand inputs

Ask for what only the operator knows: one or two brand colours, a font (or
"system"), and the feel (dense tool / roomy consumer app / editorial). Then
generate the least that covers a UI:
- a neutral ramp (about 9 steps) and an accent ramp, derived in OKLCH so steps
  are even; semantic roles on top (`fg`, `fg-muted`, `bg`, `surface`,
  `border`, `accent`, `danger`, `warning`, `success`);
- text contrast at least WCAG AA (4.5:1 body, 3:1 large text and UI
  outlines). Check it with a script, don't trust a guess;
- a type scale (about 5 sizes), a 4px spacing scale, two or three radii, two
  shadows, focus ring;
- dark mode only if asked, as the same roles with other values.

A token file from a design tool (Tokens Studio JSON, a Figma variables export)
is the input when the operator has one: convert it, don't reinvent it.

## 4. The output, always in the repo

- **Tokens:** one stylesheet of custom properties, for example
  `src/styles/tokens.css`, in the project's existing styles folder. Tailwind
  projects map them in the theme (`@theme` or `theme.extend`) so utilities and
  CSS read the same values.
- **Base controls:** in the project's own framework and folder, styled only
  through tokens. A raw hex or pixel font size inside a control is a bug. Keep
  to the controls the inventory found (extract) or the handful a first screen
  needs (new).
- **Catalog:** one static page, for example `design-system/catalog.html`. It
  links the tokens stylesheet, shows every token (swatches with names and
  values, type ramp, spacing bars, radii, shadows) and every control in every
  state, at the project's widths. Render it with the plan stage's
  headless-chromium recipe and embed the shots. Mockups copy markup from it.
  A project that already runs Storybook puts the controls' stories there
  instead, and the catalog key points at Storybook.
- **Token check:** a script such as `scripts/check-tokens.mjs` that lists raw
  colours and font families outside the tokens file (and the vendored and
  generated folders the operator names). In an extracted app it will find
  plenty, so it starts as a **report**: it prints the offenders and exits 0.
  The operator decides when it becomes a hard check (exit 1); each screen
  migrated off the roadmap shrinks the list.

## 5. Wire the playbook

The playbook can't be edited by hand on the default branch. Inside this flow,
apply the answers to the worktree copy, show the diff and let the operator
confirm:

```
flow init --answers designSystem="src/styles/tokens.css" designCatalog=design-system/catalog.html mockupWidths="390, 1280" check.tokens="node scripts/check-tokens.mjs"
```

- `designSystem`: the stylesheet(s) every `--ui` mockup must link. Approve?
  refuses a mockup that links none of them, or that sets its own colours or
  fonts.
- `designCatalog`: where the controls are shown. The plan brief tells the
  agent to compose mockups from it and to name any new control as a
  requirement.
- `mockupWidths`: the widths every mockup is rendered at.
- Optional: a `- [ ] (ui) new controls added to the catalog` checklist item
  under `## implement`, and a `protect src/styles/tokens.css :: …` guard if
  tokens should change only with design sign-off.

## 6. Verify and report

- `flow-verify` steps: `run` the token check and the catalog render; `look`
  at the catalog shots at every width; `test` any control the framework can
  test.
- Report: the token counts (old distinct values → tokens), the controls
  captured, the one-offs dropped or left, the token-check total, and the
  roadmap items parked for migration.

## Never

- Copy tokens or a component list into `.dev-flow/project.md`.
- Redesign during an extract: a value changes only when it was a
  near-duplicate the operator approved merging.
- Migrate screens in this flow, or delete an old style the app still uses.
- Add a design-tool dependency (Style Dictionary, a Figma plugin) the
  project doesn't already have. A short script does the conversion.
