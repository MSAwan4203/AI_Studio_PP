# AI Studio extension feasibility — research note

Date: 2026-12-28

## Question

Can the DeepSeek++ extension be recreated for `aistudio.google.com`?

## What was inspected

- Repository: DeepSeek++ (WXT/React/TypeScript MV3 extension, Apache-2.0, version 1.14.0).
- Core/product: memory, Skills, presets, projects, saved snippets, side panel/floating chat, MCP, tools, export, automation, browser control, multimodal media.
- DeepSeek-specific integration: `core/deepseek/*` (API routes, auth token, request/stream codecs, tool XML parser), `entrypoints/content.ts` (large page/chat bootstrap), `entrypoints/content/adapters/*`, `wxt.config.ts` host/content matches for `chat.deepseek.com`.
- Provider seams: `core/inline-agent/pi/provider-port.ts`, `official-api-provider.ts`, tool authorization/runtime. The official-API path is OpenAI-compatible and DeepSeek-specific in model/tool mapping.
- Existing Gemini support: `core/multimodal/*` supports a Gemini API key/base URL for media analysis only. It is not a full chat/tool provider.
- License: Apache-2.0; code reuse is allowed, but DeepSeek branding/name is not reusable.

## AI Studio notes

- Google describes AI Studio as a Gemini API playground/build tool; it can use a Gemini API key (`x-goog-api-key`) against `generativelanguage.googleapis.com`.
- AI Studio has different modes (playground vs build apps) and may handle credentials differently. Build-mode apps can use server-side secrets; the playground/web UI credential path was not verified.
- The extension does not currently have a Gemini chat/tool provider. A side-panel companion using the user's own Gemini API key is the lowest-risk path.
- Whether the AI Studio web page itself calls the Gemini API directly (and can be intercepted safely) is unknown. It may use a Google backend/session or protected internal requests.

## Conclusion

Technically feasible, but not a copy-paste. Most product features can carry over; a new AI Studio/Gemini adapter and new page-integration work are required. Full DeepSeek parity is a large, ongoing project. A useful first step is a read-only network spike plus a side-panel companion, not page injection.

## Proposed order

1. Spike: capture AI Studio request/response/stream/tool/auth behavior for one simple turn; test a harmless modification; write go/no-go/risks. Use the user's own account/test key; do not bypass protections.
2. Provider contract: isolate DeepSeek-specific code; add a Gemini provider and tool mapping; keep existing behavior/tests green.
3. Companion v1: side panel/floating chat with Gemini, memory, Skills, presets, projects, tools, export. Reuse existing UI/core.
4. Optional page integration: inject prompt/memory into AI Studio, show tool results/export only if the spike proves it is safe and stable; graceful fallback to native behavior.
5. Validate Chrome/Edge/Firefox, manifests, packaging; new name/branding; store review if publishing.

## Open decisions

- Personal use vs published extension (store review/branding).
- Must-have scope: memory/Skills/prompt only vs tools/automation/browser control.
- Browsers: Chrome/Edge only or Firefox too.
- Auth: user Gemini API key (recommended) vs Google session/sign-in.
- Required features: images/video, MCP, browser automation.
- Whether the user wants injection inside AI Studio or only a side-panel assistant.

## No code changes made in this note.
