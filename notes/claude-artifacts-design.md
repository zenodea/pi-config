# Testing a design across platforms: what to borrow from Claude

**Keep the browser canvas. Make it clear what each preview proves.** An interactive iPhone-sized settings screen can answer “can someone find this switch?” It cannot tell us whether a SwiftUI `Toggle` works with VoiceOver or how the real keyboard changes the layout. For those questions, run the target app. This is a distinction between test environments, not a restriction on which language pi can help write.

## From source to a decision

**Start with the existing product.** Anthropic’s [Claude Design launch](https://www.anthropic.com/news/claude-design-anthropic-labs) describes importing screenshots, codebases, and design files, capturing website elements, and reusing a team design system. In pi, a designer can already drop a screenshot onto the [canvas](../extensions/artifact/assets/kinds/canvas/page.js) or publish files from the [working or temp directory](../extensions/artifact/source.ts). The [publisher](../extensions/artifact/index.ts) copies explicitly mapped assets; this is not an importer that turns a repository’s native components into editable boards.

**Try it in the right runtime.** Anthropic’s [file creation guide](https://support.claude.com/en/articles/12111783-create-and-edit-files-with-claude) lists HTML and React apps as artifact examples and separately describes executing code in a container to create files. Neither that guide nor the Design launch documents running SwiftUI or Android Compose inside the design canvas. Pi’s [board contract](../extensions/artifact/assets/kinds/canvas/guide.txt) is explicit: self-contained HTML, static markup for comparison, scripts in Play. Its [server policy](../extensions/artifact/server.ts) permits inline board scripts and styles, not remote dependencies. A React/TypeScript author could prebuild and inline browser output; publishing doesn’t compile TSX or resolve npm imports. A screenshot produced by a native build is evidence of that build’s appearance, not a running native control in the board.

**Hand off the decision, not just the picture.** Anthropic describes a [Claude Code handoff bundle](https://www.anthropic.com/news/claude-design-anthropic-labs) for implementation after review. Pi already has comments, user versions and tweakable alternatives in the [canvas guide](../extensions/artifact/assets/kinds/canvas/guide.txt). [Download board as HTML](../extensions/artifact/assets/kinds/canvas/page.js) embeds current tweak values; it downloads one board, not a target-platform project. [Artifact edits](../extensions/artifact/index.ts) update the published version, not the original files in the checkout.

## Priorities

1. **Label the preview before building it.** Ask what decision the user wants to make. Use a browser mock for layout or flow; for native rendering, start from a simulator/device capture and label its origin. For behavior that depends on the OS, test on the target rather than adding an emulator to the canvas.
2. **Start from one real screen.** Ask for its source path, one screenshot and the tokens/components it uses. Compare two versions of the same task at the same viewport. For a web component, use the project’s existing build if needed; don’t introduce a canvas package installer.
3. **Give the implementer one handoff note.** Record the selected board/version, final tweak values, target source path and one target-platform acceptance check. Use the exported HTML as reference, not as a claim that the native app has been built.

## Implemented in Pi

`/artifacts from` creates the reference board from a screenshot or selected UI source pointer. An artboard’s **Build this version** sends the chosen saved version, effective tweaks, target file and acceptance check to its owning chat. Neither action builds or runs a native app.

The [private GitHub library](../README.md) syncs published files and saved page data. Local project paths, conversations, review threads and live command permissions stay on the originating machine.

Scope: first-party product documentation and inspection of this checkout’s publish, canvas and export paths. No hosted Claude session, compilation benchmark, simulator or device test was run.
