# Custom CSS and Theme Preset Policy

Status: no-go for arbitrary custom CSS in the desktop browser extension.

AI Studio++ should not inject user-authored or remote CSS into Google AI Studio (`aistudio.google.com`) pages. The feature has a poor store-review posture, broad breakage risk on Google AI Studio DOM changes, and a high support cost because styling bugs can look like product regressions.

Allowed theme work is limited to bounded first-party controls:

- Built-in light/dark theme detection and synchronization already supported by the extension (`core/aistudio/dom-adapter.ts` and `core/aistudio/context-bar.ts`).
- First-party appearance controls scoped to extension-owned Shadow DOM and sidepanel surfaces with explicit user action.
- Future first-party theme presets only if they are shipped in the extension bundle, do not fetch remote CSS, and can be disabled without affecting prompt, memory, Skill, local backend, MCP, or export behavior.

Rejected:

- Remote CSS URLs.
- Arbitrary text-area CSS injection into Google AI Studio pages.
- Marketplace/theme sharing that executes unreviewed styling payloads.
- CSS that alters Google AI Studio prompt submission, authentication, sync, or tool execution surfaces.

This keeps desktop extension product polish compatible with Chrome Web Store, Edge Add-ons, and Firefox Add-ons review policies while leaving room for bounded built-in presets later.
