# Flow MCP tool audit — 2026-11-06

Task T1 of `odd/tasks/flow-full-repair.md` (S2, S6). This was a live audit through the public interface: `node src/index.js` driven by an MCP stdio client (`@modelcontextprotocol/sdk` from `node_modules`). It ran against the shared Chrome (`flow-chrome.service`, CDP :9222, es-419 UI, flow.google.com) on branch `feat/flow-full-repair`. DOM facts were read over CDP with a read-only Playwright probe. No source, test or config file was changed.

Safety record (S6):
- Generate was never clicked in Video mode.
- `flow_generate_video` ran only with `auto_confirm: false`. It staged at 24 credits and spent nothing.
- The only paid-looking action was `flow_create_character` with `auto_confirm: true`. It was run after checking that the character page offers only image models and shows no credit cost. See its section below.
- Every MCP call that accepts `campaign` was given `campaign: "flow-audit"`.
- `flow_discover_ui` rewrites the tracked `config/selectors.map.json`. After each run, the file was restored byte-for-byte from a backup, and `git diff --quiet` confirmed the restore.
- At the end, the tab was put back on its starting URL (`/project/32ba7818…`, Video mode, empty prompt).

Account email is written as `<account>` below.

## Summary

| Tool | Verdict | One-line cause |
|------|---------|----------------|
| flow_connect | PARTIAL | Connects, but always navigates the shared tab to Flow home. It left project 32ba7818 (`index.js:308` → `launch-profile.js:66`). The account check is "assumed". |
| flow_disconnect | WORKS | Detaches CDP only, and Chrome and its tabs survive. The description says "Close the browser", which does not match. |
| flow_status | BROKEN | Reports `flowAccessible:false` on flow.google.com because it checks for `labs.google` (`flow-status.js:24`). `account` is always null because it reads `textContent` (`:30`). `full` is ignored. |
| flow_account_check | BROKEN | It never verifies anything. The email is in the chip's `aria-label`, but the code reads `textContent` (`account-check.js:20`), which is `""`. It always returns `verified:true, method:"assumed"` (`:76`). |
| flow_discover_ui | PARTIAL | `main` and `scenes` work. `tools-gallery`, `grid-architect` and `characters` land on Flow's 404 (`discover-ui.js:56-57,95`). Every run rewrites the tracked `config/selectors.map.json` (`:33`). |
| flow_generate_image | WORKS | One 1:1 Nano Banana 2 image was generated and saved, about 30 s. `reference_images` is still ignored (known S5 residual). |
| flow_compile_video_prompt | PARTIAL | The output is correct. But this pure function auto-connects and navigates the tab home. Live, it threw away a staged video prompt in project 50fe123f (`index.js:270-275,291`). |
| flow_generate_video (auto_confirm false) | WORKS | Staged Omni 1.2 Flash, 9:16, 8 s, with 1 ingredient chip. `credits_estimate` 24. Nothing spent. |
| flow_download_latest (`urls`) | WORKS | Saved the image JPEG through the session cookies. |
| flow_download_latest (no args) | PARTIAL | Returns `not_found` with a clear "pass urls" message, but with `isError:false`. The download control lives in each tile's ⋮ menu ("download Descargar"), never at page level (`download-latest.js:87-88`). |
| flow_create_character | PARTIAL | The first character in a project works for both `auto_confirm` values: it was created and renamed "Audit Bot". On a project that already has a character, the code would type into the main project prompt and click "Crear colección" or Generate (`create-character.js:43-45,161-175`). That path is unsafe. |
| flow_import_character | BROKEN | Goes to `/project/<id>/characters`, which is now a 404 (`import-character.js:59`). It finds no `input[type=file]` and returns `discovery_needed`. |
| flow_open_characters | BROKEN | `/project/<id>/characters` is a 404 (`open-characters.js:28`). The tool still returns `status:"opened"` with the 404 page's elements. |
| flow_list_mention_options | PARTIAL | Lists the right assets, but the names keep the Spanish type label and icon ligature: `"accessibility_newAudit BotCarácter"`, `"Ceramic coffee mug on tableImagen"` (`mentions.js:40`). Popup detection gives a false positive on the header search input (`mentions.js:20-23,73`). |
| flow_create_scene | BROKEN | Reads `args.description`, but the schema sends `prompt` (`create-scene.js:48`). "Scenes" is now a filter and the sidebar is missing on sub-pages. It clicked the ingredient "add" button and returned `ready_for_confirmation` without creating a scene. |
| flow_open_tools_gallery | BROKEN | Takes no project context. From home or 404 there is no "Herramientas" link, so it returns `status:"opened"` on a 404 page (`open-tools-gallery.js:10`). It never reads the tool cards (`flow-applet-card`). |
| flow_use_grid_architect | BROKEN (unsafe) | The `gridArchitect` icon `dashboard` matches the sidebar "Todos los elementos multimedia" button (`grid-architect.js:35`). The theme prompt was then typed into the main project prompt while Flow was in Video mode (`:82`). It returned `ready_for_confirmation`. |
| flow_use_tool | BROKEN | "Grid Architect" clicked "Todos los elementos multimedia". "Image Editor" fell back to `labs.google/fx/tools/flow/tools/image-editor` → 404 (`use-flow-tool.js:27,35-36`). Both returned `tool_opened`. |
| flow_screenshot | WORKS | Saves a PNG of the current tab. |
| flow_queue_status | PARTIAL | `history_limit` is ignored and no history is returned (`job-queue.js:183` takes no argument), but the description promises "completed and failed job history". The queue is per process. |
| flow_queue_reset | WORKS | Resets this process's in-memory queue. It cannot see jobs in other MCP processes. |

No tool was NOT TESTED-PAID. Video staging stopped at the cost screen. The character render used an image model and showed no cost.

## Runs (MCP stdio processes)

| Run | Calls | Notes |
|-----|-------|-------|
| P1 | status, queue_status, connect, status{full}, account_check, screenshot, queue_status, queue_reset, disconnect, status | Tab started on `/project/32ba7818…`. After connect it was on `https://flow.google.com/`. |
| P1b | discover_ui main / tools-gallery / grid-architect, open_tools_gallery | Three 404s. |
| P1c | open_characters {campaign} | Created project A `bfd414f6…`. |
| P2 | open_characters, create_character{auto_confirm:false}, create_scene, import_character, discover_ui characters/scenes, use_grid_architect, use_tool ×2, open_tools_gallery, queue_status | Created project B `50fe123f…` with the same campaign. |
| P3 | discover_ui{url: B}, generate_image{auto_confirm:true}, list_mention_options, download_latest{} | `discover_ui` with `url` was the only way to start a process inside B without creating a new project. |
| P4 | discover_ui{url: B}, create_character{auto_confirm:true}, list_mention_options, download_latest{urls} | |
| P5 | compile_video_prompt (bad mode → clear error), discover_ui{url: B}, generate_video{auto_confirm:false, reference_images:[jpg]}, screenshot | |
| P6 | compile_video_prompt | Tab went from B, with the staged video prompt, to `https://flow.google.com/`. |

## Evidence for tools that are not WORKS

### flow_connect — PARTIAL
- Args `{}`. Result: `status:"connected"`, `url:"https://flow.google.com/"`, `accountVerified.method:"assumed"`.
- Before the call, CDP `/json/list` showed the tab on `https://flow.google.com/project/32ba7818-…`. After the call it was on `https://flow.google.com/`.
- Code:
  - `src/index.js:307-308` calls `navigateToFlow(page)` unless `open_flow:false`.
  - `src/browser/launch-profile.js:66` runs `page.goto(FLOW_URL)` unconditionally.
  - `FLOW_URL` is `https://labs.google/fx/tools/flow` (`config/flow.config.json`), which redirects to `flow.google.com`.
  - `launch-profile.js:41` attaches to `ctx.pages()[0]`, whatever that page is.
- Screenshot: `screenshots-debug/2026-11-06T18-41-55-196Z_audit-after-connect.png`.

### flow_status — BROKEN
- Args `{full:true}`. Result: `browser:true`, `flowAccessible:false`, `account:null`, `currentUrl:"https://flow.google.com/"`. No screenshot was returned.
- Code:
  - `src/tools/flow-status.js:24` sets `flowAccessible = currentUrl.includes('labs.google')`. Live Flow is served from `flow.google.com`.
  - `:28-30` reads `textContent()` of `[aria-label*="gmail"]`.
  - `full` is never read.
- DOM: the account chip is `<a aria-label="Cuenta de Google: … (<account>), Membresía de Google">` with `textContent === ""`.

### flow_account_check — BROKEN
- Args `{}`. Result: `{verified:true, account:"<account>", method:"assumed"}`.
- Code:
  - `src/browser/account-check.js:18` finds the chip correctly.
  - `:20` compares its `textContent`, which is empty, with the expected email.
  - `:41-71` probes `__NEXT_DATA__`, which does not exist (the probe shows `nextData:false`).
  - `:76` returns `assumed`, so a wrong account can never be detected.
- DOM: the email appears only in that `aria-label`.

### flow_discover_ui — PARTIAL
- Results:
  - `page:"main"` → `discovered`, with the home buttons.
  - `page:"tools-gallery"` → `url:"https://flow.google.com/404?tab=GALLERY"`, H1 "Error: 404".
  - `page:"grid-architect"` → `https://flow.google.com/404`.
  - `page:"characters"` → 404.
  - `page:"scenes"` → the project grid. "Escenas" is a sidebar filter on the same URL.
- Code:
  - `src/tools/discover-ui.js:56-57` hard-codes `labs.google/fx/tools/flow/tools?tab=GALLERY` and `/tools/grid-architect`.
  - `:95` builds `/project/<id>/characters`.
  - `:33` writes the tracked `config/selectors.map.json` on every call. That is a 143-line diff after one run.
- Live routes: tools are at `/project/<id>/tools` (an `a[href$="/tools"]` in `flow-project-nav-list`). A new character form is at `/project/<id>/character`. A character is at `/project/<id>/character/<cid>`. A scene is at `/project/<id>/scene/<sid>`.
- Screenshots: `…18-42-49-345Z_discover-tools-gallery.png`, `…18-42-55-529Z_discover-grid-architect.png`, `…18-48-15-221Z_discover-characters.png`.

### flow_compile_video_prompt — PARTIAL
- Args `{mode:"product_showcase", subject, action, context, product, ambient, duration:8}`. Result: prompt, keyframe_prompt, Omni Flash, 9:16, 8s, no warnings. A bad mode (`"product"`) returned a clear error listing the valid modes.
- Side effect: the tab moved from `/project/50fe123f…`, where a video prompt was staged, to `https://flow.google.com/`.
- Code: `src/index.js:270-275` `NO_AUTOCONNECT` omits `flow_compile_video_prompt` (and `flow_queue_reset`). So `:297-298` → `ensureBrowserConnected` → `:291` `navigateToFlow`.

### flow_download_latest (no args) — PARTIAL
- Args `{}` on project B's grid with one image. Result: `{status:"not_found", message:"No download button found. Pass the \"urls\" argument …"}`, `isError:false`.
- Code: `src/tools/download-latest.js:87-88` looks for a page-level `selectorFor('download')`.
- DOM: hovering a `flow-image-tile` shows only "Agregar a Favoritos", "Volver a usar la instrucción" and "Más opciones (more_vert)". The ⋮ menu holds "download Descargar" among 11 items. Nothing at page level matches.
- This meets the S5 fallback ("clear error telling the caller to pass urls"), except it is not flagged as an error. The tool description still promises a working click path.
- Screenshot: `…18-50-33-254Z_download-btn-not-found.png`.

### flow_create_character — PARTIAL
- First character in an empty project:
  - `auto_confirm:false` filled the description on `/project/<id>/character` and returned `ready_for_confirmation`. Screenshot: `…18-47-53-408Z_audit-character-staged.png`.
  - `auto_confirm:true` clicked "Iniciar generación" on the character page. It reached `/character/0d76966e…`, renamed the character to "Audit Bot" and returned `success` in 12.8 s, while the render was still at 14%. Screenshot: `…18-52-34-645Z_audit-character-created.png`.
- Cost check before confirming: the character page's model menu lists only "Nano Banana Pro / Nano Banana 2 Lite / Nano Banana 2.1", which are image models. No "crédito" text appears anywhere on the page.
- Unsafe path, verified on the DOM and not triggered:
  - Once a project has a character, the sidebar "Personajes" button only filters the grid. The URL stays `/project/<id>`.
  - `create-character.js:43-45` treats any `[contenteditable="true"]:visible` as the create form. That matches the main project prompt "¿Qué quieres crear?".
  - `:78` would then type the description there, in whatever mode the project is in. Video was the default in both audit projects.
  - The submit chain at `:161-167` resolves `selectorFor('newCharacter')` first. Its aria term `crear` matches the sidebar button "Crear colección", so the tool would create a collection.
  - If the sidebar is collapsed, the next candidate `selectorFor('submit')` is "Iniciar generación" on the main prompt. In Video mode that is a paid generation.
- `PROMPT_EDITOR_SELECTOR` (Slate, `:44,76`) matches nothing live. The editor is ProseMirror (`div.ProseMirror[role=textbox]`).
- Live entry point for a new character: the header "add" menu (aria "Agregar menú de contenido multimedia") → "account_circle Crear un personaje".

### flow_import_character — BROKEN
- Args `{file_path:"<scratch>/character.json", campaign}` with `{"name":"Audit Bot","description":"…","image_path":"ref.png"}`. That is the format documented in `import-character.js:14-21`.
- Result: `{status:"discovery_needed", message:"Characters page opened. File input for import not auto-detected."}` on `https://flow.google.com/404`.
- Code:
  - `src/tools/import-character.js:59` builds `labs.google/…/project/<id>/characters`, which is a 404.
  - `:65` needs `input[type=file]`. None exists on the new-character page; uploads go through a "upload Subir" button that opens a native chooser.
  - `:67` calls `detectPageElements()` with no page argument.
- Screenshot: `…18-48-02-864Z_characters-import.png`.

### flow_open_characters — BROKEN
- Args `{campaign}`. Result: `status:"opened"`, `url:"https://flow.google.com/404"`, H1 "Error: 404".
- Code: `src/tools/open-characters.js:28`.
- Live:
  - With no characters, the sidebar "accessibility_new Personajes" button opens `/project/<id>/character`.
  - With characters, it filters the grid on the same URL.
- Screenshot: `…18-47-38-277Z_characters-page.png`.

### flow_list_mention_options — PARTIAL
- Result: `["accessibility_newAudit BotCarácter", "Ceramic coffee mug on tableImagen"]`.
- Live DOM after typing "@": `flow-add-menu-popover-content` with `[role=option]` rows such as "Ceramic coffee mug on table Imagen". The picker opens correctly, and the prompt was left empty afterwards.
- Code:
  - `src/navigation/mentions.js:40` strips only English type labels and keeps the icon ligature.
  - `:20-23` `inputSelectorFor('search')` also matches the always-visible header input "Buscar". So `:73` treats the popup as open even when it is not.
  - In P4 the call ran on the character page and typed "@" into that page's "¿Qué quieres cambiar?" box, because `list-mentions.js` takes the first visible contenteditable.

### flow_create_scene — BROKEN
- Args `{prompt, characters:["Audit Bot"], campaign}`. Result: `status:"ready_for_confirmation"` and a list of elements. No scene was created.
- What happened:
  - The tab was on the character page, which has no sidebar. `navigateToSidebar('Scenes')` failed (`…sidebar-Scenes-not-found.png`).
  - `:40-45` then clicked the first match for `newScene`/`create`. That was the "add" ingredient button, which opened the asset picker (`…18-47-58-054Z_audit-after-scene.png`).
  - `:48` reads `args.description`, but the schema (`index.js:195`) only defines `prompt`, so nothing was typed. `reference_image` is read but is not in the schema.
- Live scene model (probed with CDP, not the tool):
  - Header "add" menu → "play_movies Nueva escena" creates a scene at once (`/project/<id>/scene/<sid>`, "Untitled Scene 11-06 18:54:38").
  - It opens a timeline editor (`flow-scene-builder`, `flow-scene-timeline`) whose prompt box (`flow-edit-video-prompt-box`) defaults to Omni 1.1 Flash. A scene is a video timeline, so generating into it is paid.

### flow_open_tools_gallery — BROKEN
- Args `{}`. Result: `status:"opened"`, `url:"https://flow.google.com/404"` (P1b and P2).
- Code: `src/tools/open-tools-gallery.js:10` calls `navigateToSidebar(page, 'Tools')` with no project context, and the result is ignored. The returned `elements` never include tools.
- Live: inside a project, "apps_spark_2 Herramientas" is `a[href="/project/<id>/tools"]`. That page has the tabs "Mis herramientas / Comunidad / Plantillas". Tools are `flow-applet-card` elements with `.applet-name`; 34 cards were found, Grid Architect is in "Plantillas", and the cards are not a/button.
- Screenshot: `…18-49-01-978Z_tools-section.png`.

### flow_use_grid_architect — BROKEN (unsafe)
- Args `{theme_prompt:"audit theme: pastel product shots of a ceramic mug", shot_prompts:["mug on a table"], engine:"Nano Banana 2", ratio:"16:9", campaign}`.
- Result: `ready_for_confirmation`, "Grid Architect setup complete…". The screenshot `…18-48-42-543Z_audit-after-grid.png` shows the project grid with the theme text in the main prompt, chip "Video · 720p · 8 s".
- Code:
  - `src/tools/grid-architect.js:35` uses `selectorFor('gridArchitect')`, whose first branch is `button:has-text("dashboard")`. Live, that resolves to "dashboard Todos los elementos multimedia".
  - `:82` types into the first `textarea, [contenteditable="true"]`, which is the main project prompt.
  - Shots `:93-110` look for `text="Shot 1"`. Engine and ratio click `button:has-text(...)` on the wrong page.
- Live: clicking the Grid Architect card opens `/project/<id>/tool/<toolId>?mode=APP` and immediately creates a "Remix of Grid Architect" tool in the project. The applet UI (ENGINE, FORMAT RATIO, VISUAL LOGIC, theme `<textarea placeholder="E.g. High-fashion editorial photoshoot…">`) is inside a cross-origin iframe (`*.scf.usercontent.goog/flow-applet-runner`). The page-level contenteditable is the tool-builder chat ("Creador de herramientas", `flow-applet-chat-sidebar`).

### flow_use_tool — BROKEN
- `{tool_name:"Grid Architect"}` → `tool_opened`, url `/project/50fe123f…` (it clicked "Todos los elementos multimedia").
- `{tool_name:"Image Editor"}` → `tool_opened`, url `https://flow.google.com/404`.
- Code:
  - `src/tools/use-flow-tool.js:27`: `selectorForUiName` maps "Grid Architect" to the same `gridArchitect` label as above. Unmapped names look for `a/button:has-text(name)`, but the cards are `flow-applet-card`.
  - `:35-36` falls back to `labs.google/fx/tools/flow/tools/<slug>`, which no longer exists.
  - `params` fill only `[name]/[placeholder]/[aria-label]` on the top page. Applet inputs are in the cross-origin iframe.

### flow_queue_status — PARTIAL
- `{history_limit:5}` → `{hasActiveJob:false, currentJob:null, totalJobs:2}`. No history.
- Code: `src/index.js:432` passes `history_limit`, but `src/queue/job-queue.js:183` `getStatus()` has no parameter and no history.

## S3 / S5 suspect findings

**(a) Campaign persistence — confirmed.**
- The registry `config/flow.projects.json` had 18 entries before and 20 after.
- P1 `flow_open_characters {campaign:"flow-audit"}` added `{id:"proj_1793990610911", url:"…/project/bfd414f6-7da8-4d21-9338-57410792977a", name:"Project 11/6/2026"}` with no `campaign` key.
- P2, a new process with the same campaign, added a second project `…/project/50fe123f-3ec8-4ec2-875f-a68182109911`, also without `campaign`.
- Cause: `createNewProject` builds the entry without `campaign` (`src/navigation/project-navigator.js:306-313`), and the lookup at `:385-387` requires `p.campaign`. The registry name "Project 11/6/2026" also does not match Flow's own default title ("nov 06 - 18:43").

**(b) A fresh process navigates the tab away — confirmed, and broader than `flow_connect`.**
- Every first tool call in a new process (except connect, disconnect, status and queue_status) runs `ensureBrowserConnected` → `navigateToFlow` (`src/index.js:286-292`) → `page.goto(FLOW_URL)` (`launch-profile.js:66`). `flow_connect` does the same at `index.js:308`.
- Observed twice:
  - 32ba7818 → home (`flow_connect`).
  - 50fe123f, with a staged video prompt → home (`flow_compile_video_prompt`). The staged prompt and ingredient chip were gone when I came back; Flow does not keep prompt drafts across navigation.
- Then `ensureProjectInContext` finds no `/project/` in the URL and, because of (a), creates a new project.
- There is no cross-process lock. `jobQueue` is an in-memory singleton per process (`src/queue/job-queue.js:47-57`), so a second MCP process can drive the same tab during another process's generation.
- `flow_queue_reset` only affects its own process.

**(c) Rename branch (`project-navigator.js:103-202`) — when it presses Enter.**
- It runs only when `project_name` is passed. `ensureProjectInContext.maybeApplyName` (`:339-352`) calls it:
  - when the tab is already in a project (`:359`),
  - on session-project resume (`:372`),
  - on a campaign match (`:398`),
  - from `createNewProject` (`:300-302`),
  - whenever `context.name !== _sessionProjectName`. That is null in every fresh process, so the rename always runs on the first named call.
- In `generate-video.js:383-396` and `generate-image.js:86-98` it runs before `clearPrompt`, so any prompt left in the box is still there.
- It renames whatever project the tab is in, including one another agent is using.
- Strategy A (`:110-160`):
  - Clicks the first visible `more_vert`/"más opciones" button, then a menu item matching `rename` (icon `edit`).
  - Live, the first `more_vert` is "Más opciones para el proyecto", whose menu is "edit Cambiar nombre / Ver papelera / delete Borrar". Clicking "Cambiar nombre" focuses `flow-editable-text input.editable-text-input` (verified live, then Escape).
  - The visibility gate at `:140-144` includes `input[type="text"]:visible`, which is always true (the title input and the header search). So `Control+a`, type, `Enter` (`:145-147`) go to whatever has focus, even if the rename click did not focus the title.
- Strategy B (`:163-197`):
  - Runs when A fails: no visible more button, no rename item, or an exception.
  - It triple-clicks the first visible title selector, then sends `Control+a` + name + `Enter` to the focused element without checking what it is. `target` is computed and discarded at `:186`.
  - On today's project page none of its 8 selectors match (all counts were 0), so it returns false and takes a screenshot.
  - It would press Enter into the prompt editor if a selector matched and focus stayed in the editor, or (in A) if the menu click left focus in the editor.
- `src/video/flow-video-ui.js:180` documents that "Enter submits" in Flow's prompt box. In Video mode that means a paid generation.
- This was not triggered live.

**(d) Stale shared code — callers.**
- `safe-actions.configureGenerationUI` (`src/browser/safe-actions.js:238`): no caller in `src/` or `test/`. It is only mentioned in a comment at `src/video/flow-video-ui.js:43`.
- `readCurrentGenerationMode` (`:188`) and `safeClick/safeFill/safePress/waitForText/safeGoto/getVisibleTexts` have no callers outside `safe-actions.js`. Only `detectPageElements` is used.
- `project-navigator.switchToImageMode` (`src/navigation/project-navigator.js:531`): no caller.
- `PROMPT_EDITOR_SELECTOR` (`src/browser/selectors.js:94`): used only by `src/tools/create-character.js:11,44,76`, and matches nothing live.

Other facts for the repair:
- `flowUrl` in `config/flow.config.json` is still `https://labs.google/fx/tools/flow`. `buildProjectUrl('https://labs.google/fx/tools/flow', id)` is hard-coded in `open-characters.js:28`, `import-character.js:59` and `discover-ui.js:95`.
- The `labs.google/…/project/<id>` URL does redirect to `flow.google.com/project/<id>`, but `/characters`, `/tools?tab=GALLERY` and `/tools/<slug>` all end in `/404`.

## Proposed fix units (disjoint files)

| Unit | Scope (S#) | Files it would touch |
|------|-----------|----------------------|
| U1 Connection and cross-process safety | S5(b), S2 (connect, status, account_check, compile, queue_*) | `src/index.js`, `src/browser/launch-profile.js`, `src/browser/connect.js`, `src/browser/account-check.js`, `src/tools/flow-status.js`, `src/queue/job-queue.js`, `test/job-queue.test.js` (+ new test) |
| U2 Project context and rename safety | S3, S5(rename), S5(stale `switchToImageMode`) | `src/navigation/project-navigator.js`, `config/flow.config.example.json` (flowUrl), new `test/project-navigator.test.js` |
| U3 Characters and scenes | S4, S5(`PROMPT_EDITOR_SELECTOR`) | `src/tools/create-character.js`, `src/tools/open-characters.js`, `src/tools/import-character.js`, `src/tools/create-scene.js`, `src/navigation/character-rename.js`, `src/browser/selectors.js`, `config/ui-labels.json`, `test/selectors.test.js` (+ new tests) |
| U4 Tools gallery, Grid Architect, use_tool, discover_ui | S4, S2 | `src/tools/open-tools-gallery.js`, `src/tools/grid-architect.js`, `src/tools/use-flow-tool.js`, `src/tools/discover-ui.js` (+ new tests) |
| U5 Mentions | S4 | `src/navigation/mentions.js`, `src/tools/list-mentions.js` (+ new test) |
| U6 Download fallback and image references | S5(download, reference_images) | `src/tools/download-latest.js`, `src/tools/generate-image.js`, `test/generate-image.test.js` |
| U7 Dead code and test logging | S5(stale `configureGenerationUI`, test logs) | `src/browser/safe-actions.js`, `src/utils/logger.js`, `test/generate-video.test.js` (log isolation only) |

What each unit would do:
- **U1**
  - Add `flow_compile_video_prompt` and `flow_queue_reset` to `NO_AUTOCONNECT`.
  - Attach to the Flow tab instead of `pages()[0]`.
  - Do not `goto` when the tab is already on a Flow origin.
  - Add a cross-process lock (a lock file under a gitignored dir) around jobs that drive the tab.
  - Read the account from the chip's `aria-label`.
  - Accept `flow.google.com` in status.
  - Return job history.
  - Own all `TOOL_DEFINITIONS` text, and apply the description and schema changes that U2–U6 report (for example `create_scene` `prompt`/`reference_image`, `download_latest`, `disconnect`).
- **U2**
  - Persist `campaign` in `createNewProject`.
  - Reuse the current project when no hints are given.
  - Build URLs from the page origin or `flow.google.com`.
  - Rename only after verifying that `document.activeElement` is `flow-editable-text input`, and never press Enter otherwise.
  - Do not rename a project the session did not create or open by campaign.
  - Delete `switchToImageMode`.
  - Export a `projectSubUrl(page, suffix)` helper (U3/U4 can derive the URL from `page.url()` meanwhile).
- **U3**
  - Enter character creation through the header "add" menu → "Crear un personaje" (or `/project/<id>/character`).
  - Scope the editor to `flow-character-prompt-box`.
  - Submit only through `flow-character-prompt-box flow-generate-icon-button`.
  - List characters through the "Personajes" filter.
  - Import through a file chooser (`page.waitForEvent('filechooser')` on "upload Subir").
  - Scenes: "Nueva escena" → stage the prompt in `flow-edit-video-prompt-box`, return the credit estimate, never Generate.
  - Drop the aria `crear` from `newCharacter`/`newScene`, and `dashboard` from `gridArchitect`, in `ui-labels.json`.
  - Remove `PROMPT_EDITOR_SELECTOR`.
- **U4**
  - Navigate to `/project/<id>/tools` and read `flow-applet-card .applet-name` across the three tabs.
  - Open a card by its name.
  - Drive applet inputs through `page.frameLocator` on the `flow-applet-runner` iframe.
  - Never type into the main prompt or the tool-builder chat.
  - Fix the `discover_ui` page URLs.
  - Stop rewriting the tracked `selectors.map.json`. This needs an owner decision: write to a gitignored path, or untrack the file.
- **U5**
  - Anchor the popup on `flow-add-menu-popover-content` and read `[role=option]` rows.
  - Strip the leading icon ligature and localized type labels (`Imagen`, `Carácter`, …).
  - Pick the editor inside `flow-base-prompt-box` of the current view.
- **U6**
  - No-argument download: open the newest tile's ⋮ menu → "download" item, or return `isError` with the "pass urls" message.
  - Implement `reference_images` with the existing `attachReferenceImages` from `src/video/flow-video-ui.js` (read-only use).
- **U7**
  - Delete `configureGenerationUI`, `readCurrentGenerationMode` and the unused `safe*` helpers.
  - Point the logger to a temp dir under tests.

Ordering:
- U1–U7 have no shared files.
- U1's description edits should land after the others report their final behavior.
- U3 and U4 both depend on U2's campaign and URL fix for live verification, but not for their code.

## Flow artifacts created by this audit

| Artifact | Where | Created by |
|----------|-------|------------|
| Project A "nov 06 - 18:43" | `https://flow.google.com/project/bfd414f6-7da8-4d21-9338-57410792977a` | `flow_open_characters {campaign:"flow-audit"}` (P1c) |
| Tool "Remix of Grid Architect" | project A, `/tool/d8fde4cc-5a66-44af-a876-9f39e126e54d` | CDP probe clicking the Grid Architect template card (not an MCP tool) |
| Project B "nov 06 - 18:47" | `https://flow.google.com/project/50fe123f-3ec8-4ec2-875f-a68182109911` | `flow_open_characters {campaign:"flow-audit"}` (P2) |
| Image "Ceramic coffee mug on table" | project B, uuid `66a5b13c-6f11-4e38-937f-3af465929999` | `flow_generate_image` (P3) |
| Character "Audit Bot" | project B, `/character/0d76966e-f8c0-47dd-a4a1-b166df9e07b6` | `flow_create_character {auto_confirm:true}` (P4) |
| Upload "flow-1793991157966-0.jpg" | project B assets | `flow_generate_video {auto_confirm:false, reference_images}` (P5) |
| Scene "Untitled Scene 11-06 18:54:38" | project B, `/scene/fb274f44-03de-45cb-8dbe-909035192390` | CDP probe clicking header "add" → "Nueva escena" (not an MCP tool) |

Local side effects:
- `downloads/flow-1793991031477-0.jpg` and `downloads/flow-1793991157966-0.jpg`.
- Two new entries in the gitignored `config/flow.projects.json`.
- Screenshots `screenshots-debug/2026-11-06T18-41…` through `T18-53…`.
- Log lines in `logs/`.
- Scratch dir `~/.cache/flow-audit.zqx5`.
