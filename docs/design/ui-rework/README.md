# Heimdall UI rework: design prototype

A copy of the owner's design canvas (a private claude.ai artifact), kept here so agents can read it.
The functional brief it was built from is [`docs/design-prototype-brief.md`](../../design-prototype-brief.md).

Each `*.dc.html` file is one artboard: plain HTML with inline styles, plus a small `<script type="text/x-dc">`
block whose `renderVals()` holds the sample data. `{{name}}` holes and `<sc-for>` / `<sc-if>` / `<dc-import>`
tags are the design tool's templating (loops, conditionals, imported components); read them as such.
`support.js` is the design tool's runtime and is not included, so the files do not render in a plain browser.
Treat them as the visual spec: colours, fonts, spacing, layout and copy. The sample data is invented.
Controls marked "Prototype" (such as the "view task as" state switcher on `Task.dc.html`) exist only to preview
states in the design tool: don't build them.

| File | Screen |
|---|---|
| `Sidebar.dc.html` | Sidebar component (imported by every page) |
| `Topbar.dc.html` | Usage header component (5h / Week bars) |
| `Main.dc.html` | Home |
| `Well.dc.html` | Urd's Well |
| `Task.dc.html` | Task detail, including the Yggdrasil lifecycle panel (folded track and the whole tree) |
| `Saga.dc.html` | Saga: new task |
| `Thor.dc.html` | Thor |
| `Forseti.dc.html` | Forseti |
| `Review.dc.html` | Standalone review detail |
| `Settings.dc.html` | Settings |
| `Lifecycle.dc.html` | Task lifecycle diagram (reference, not a page) |
| `canvas.json` | The canvas index: artboard sizes and titles |

The canvas is the source of truth. If it changes, copy the changed artboards here again.
