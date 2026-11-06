# Feature: Higgsfield-grade video generation on the Google Flow MCP

Repo: `~/Documentos/trabajos/google-flow-mcp`, branch `feat/higgsfield-video`. Both Hermes (`~/.hermes/config.yaml`) and Claude Code (`~/.claude.json`) run `src/index.js` from this working tree.
The worktree carried 18 uncommitted files from August before this feature started; they are NOT part of this feature and must never be staged by it.

## Specs

S1. Goal, verbatim (L2): "ya el objetivo es que lo arregles y que funcione tan bien como todos los videos que se geenran con el mcp oficial de higsfield".
Sources for what makes Higgsfield output good: official skill `higgsfield-ai/skills@2700040` (`higgsfield-generate/SKILL.md`, `references/prompt-engineering.md`, `references/marketing-modes.md`, cloned at `~/Downloads/higgsfield-ref/skills`) and Google's "Ultimate prompting guide for Veo 3.1". Quoted rules:
- "Keep it under ~200 tokens. Models distort with very long prompts."
- "`--start-image` anchors the first frame. Prompt describes motion." / "Don't redescribe the static frame — model already has it."
- "Most models don't expose a `negative_prompt`. Phrase positively"
- Google formula: "[Cinematography] + [Subject] + [Action] + [Context] + [Style & Ambiance]"
- Google audio: "Dialogue: Use quotation marks for specific speech (e.g., A woman says, \"We have to leave now.\")", "Sound effects (SFX): ... (e.g., SFX: thunder cracks in the distance)", "Ambient noise: ... (e.g., Ambient noise: the quiet hum of a starship bridge)"
- Google timestamps: "[00:00-00:02] Medium shot from behind ..."
- Marketing Studio modes: `ugc`, `ugc_how_to`, `ugc_unboxing`, `product_showcase`, `product_review`, `tv_spot`.

S2. Review finding, verbatim: "Desconectado. Ni el MCP ni las skills lo usan, y los scripts tampoco lo importan: copian los prompts a mano." Fix: a `flow_compile_video_prompt` MCP tool, the single prompt engine for Hermes and Claude, replacing `higgsfield_engine.py`.

S3. Verbatim: "La duración y el formato escritos en el texto no hacen nada. Lo que los controla son los parámetros del MCP (`ratio`, `duration`). La prueba: el motor pide 5 s, pero tus dos videos de prueba salieron de 8,0 s y 720x1280. Además, 5 s es una combinación inválida con Veo 3.1 Lite, que solo acepta 8 s." Fix: the compiler returns `model`, `ratio`, `duration` as parameters, never writes duration or aspect ratio into the prompt text, and rejects invalid model x duration pairs.

S4. Verbatim: "`mode_data['aspect']` nunca se usa (`:64`). Por eso `tv_spot` dice "16:9 widescreen" y a la vez "Aspect Ratio: 9:16"." Fix: the mode decides the default ratio; an explicit ratio overrides it.

S5. Verbatim: "Si escribís mal un modo o una cámara, no avisa (`:58-59`): usa `ugc`/`handheld_selfie` en silencio." Fix: an unknown mode or camera is an error naming the valid values.

S6. Verbatim: "`dolly_in` dice "over 6 seconds" cuando la duración por defecto es 5." Fix: camera presets carry no fixed timing.

S7. Verbatim: "No hay capa de audio ni de diálogo. Para UGC con Veo esto es lo más grave. La guía de Google pide el diálogo entre comillas con quién lo dice, más indicaciones de sonido; sin eso, la persona termina sin hablar." Fix: dialogue, SFX and ambient fields rendered in Google's format; a warning when the dialogue is too long to be spoken in the clip duration.

S8. Verbatim: "Solo usa texto. Higgsfield UGC primero genera una imagen del producto y después hace imagen→video con esa referencia. El MCP ya acepta `reference_images` e `ingredients` (Omni Flash admite hasta 7 referencias), pero no se aprovechan." Fix: the compiler returns a `keyframe_prompt` for the free Nano Banana keyframe, and when a reference/start frame is used the video prompt describes motion, camera and audio instead of redescribing the frame.

S9. Verbatim: "Usa muchas negaciones ("no artificial studio lights", "zero clutter"). Veo funciona mejor con descripciones en positivo." Fix: presets phrased positively; the compiler warns on negations and on prompts over ~200 tokens.

S10. Verbatim: "en este MCP, `flow_generate_video` nunca aprieta "Generar". Llena el prompt, deja todo listo y corta ahí (`generate-video.js:153`)." and "que `flow_generate_video` genere y descargue de verdad, y que suba las imágenes de referencia." Fix: `auto_confirm=true` clicks Generate, accepts Flow's confirmation, waits for the video, returns its URL(s) and saves the mp4; `auto_confirm=false` (default) stays a free staging step; `reference_images` paths are really uploaded; `duration` accepts `8` or `"8s"`.

S11. Verbatim: "La skill de Claude Code (`~/.claude/skills/google-flow-generate`) es la v1.0, que usa un script de PowerShell (`.ps1`). En este Linux no funciona." and "que la skill de Flow lo llame en el paso de armar el prompt." Fix: Hermes and Claude skills use compile -> optional keyframe -> generate, Linux steps only.

S12. Existing rule kept, verbatim from the Hermes skill: "Ask before spending, every time, unless already authorized in this conversation."

S13. Verbatim (L5): "y para que lo use gentle tmb pss". Fix: register the google-flow MCP server in Gentle Shell / Pi (`~/.gentle-shell/agent/mcp.json`) and install the same skill in `~/.agents/skills/google-flow-generate/`.

## Tasks

| ID | Specs | Route | Status | Commit |
|----|-------|-------|--------|--------|
| T1 | S2-S9 | worker A: `src/prompting/**`, `src/tools/compile-video-prompt.js`, `test/video-prompt.test.js` | done (29 tests) | 353744c |
| T2 | S10 | worker B: `src/tools/generate-video.js`, `src/video/**`, `test/generate-video.test.js` | done (23 tests; paid path proven only by T5) | e3e8727, f3a2e24 |
| T3 | S2, S10 | inline: register/update tool definitions in `src/index.js`; verified over MCP stdio | done | 353744c, f3a2e24 |
| T4 | S11, S12 | inline: canonical `skills/google-flow-generate/SKILL.md` v3.0 copied to `~/.hermes/skills/`, `~/.claude/skills/` (backups `SKILL.md.bak-*`) | done (4 identical copies) | this docs commit |
| T5 | S1, S10, S12 | inline: live run, free keyframe + one video after credit approval, ffprobe audio/duration check | done: paid run approved (L10), 24 credits, see L11 | n/a (live run) |
| T7 | S8, S10 | worker C: make `flow_generate_image` work on the current Flow UI (free keyframe step) by reusing `src/video/flow-video-ui.js` | done (live keyframe) | 2921c26 (after August snapshot 7ba497b) |
| T8 | S10, S12 | worker D: fix the verifier's must-fix findings (L8) with regression tests | done (RED 9 -> GREEN 103/103, free live checks) | 4763ef3 |
| T6 | S13 | inline: Pi `mcp.json` entry + `~/.agents/skills/google-flow-generate/SKILL.md`; canonical skill kept in `skills/google-flow-generate/SKILL.md` | done; loads on the next Gentle session (not visible in the current one) | n/a (outside repo) |

## Log

L1 (user, 2026-11-06): "tenemos una conexcion de flow pero tambien extrajimos pronts enginair para que funcione como higsfield esta bien confiugrado revisa"
L2 (user, 2026-11-06): "ya el objetivo es que lo arregles y que funcione tan bien como todos los videos que se geenran con el mcp oficial de higsfield"
L3 (evidence): `flow_generate_video` has no submit path in `src/` nor in `dist/index.js`; the Hermes skill v2.1 claim that `auto_confirm: true` generates video is false.
L4 (evidence): Higgsfield's default video model is Seedance 2.5 and Marketing Studio assembles prompts server-side with avatars, products and hooks; Flow only offers Veo 3.1 and Omni Flash, so parity is pursued through the same pipeline (reference keyframe -> image-to-video, directed audio, short positive prompts), not guaranteed.
L5 (user, 2026-11-06): "y para que lo use gentle tmb pss"
L7 (evidence, T5a live run): `flow_generate_image` (auto_confirm true, Nano Banana Pro, 9:16) failed: `configureGenerationUI` found no image tab (`screenshots-debug/2026-11-06T17-39-07-829Z_configure-ui-no-image-tab.png`), fell back to clicking `locator('button').nth(1)` = "Más opciones para el proyecto", blocked by a `cdk-overlay-transparent-backdrop` for 30 s (`...17-39-39-103Z_generate-image-error.png`). `ensureProjectInContext` created a new Flow project because no project_name was passed (`...17-39-07-307Z_new-project.png`). The free keyframe step of S8 is therefore broken, and so is image generation for Hermes today.
L8 (evidence, independent gentle-ai-verify on the paid path, fake-page probes, 89/89 tests): PASS 1 (no click/Enter/spend without auto_confirm === true), PASS 2 (one Generate click per call), PASS 6, PASS 7. FAIL 3: `readVideoTiles` (`src/video/flow-video-ui.js:569`) keys any tile with an image, so a still-rendering video tile with a placeholder is taken as done (`readImageTiles` has the check at `:586`). FAIL 4: after the paid click the URL lookup (`generate-video.js:267-271` -> `flow-video-ui.js:601` hover) can throw and the call fails with no `video_urls` or project URL, losing a paid video. FAIL 5: `generate-image.js:163` lets a null credit estimate through, and `clickNewConfirmButton` (`flow-video-ui.js:444`, default `:73`) accepts spend buttons in the image path. Recommended: stop accepting spend dialogs after the first accepted confirmation; video wait = jobTimeoutMs minus ~90 s; report partially failed downloads when quantity > 1.
L6 (evidence): live Flow (2026-11-06) lists Omni 1.2 Flash (3-15 s, 24 credits at 8 s 720p), Omni 1.1 Flash (4/6/8/10 s, 12 credits), Veo 3.1 Lite (8 s, 10), Veo 3.1 Fast (8 s, 20). The compiler table was corrected (RED 4 tests -> GREEN 78/78) so Veo 3.1 Fast/Quality accept 8 s only and pinned Omni versions are accepted.
L9 (evidence, T8): verifier findings fixed with 14 regression tests (103/103). Free live: image generated (768x1376 JPEG, project bedb2a61), video staged at 24 credits, Generate never clicked in Video mode. Residual: campaign is not persisted when ensureProjectInContext creates a project (project-navigator.js, outside scope); unit tests write fake 'Clicking Generate' lines to logs/; a video already rendering from another process could be taken as ours if it finishes during our wait.
L10 (owner decisions, 2026-11-06): "Omni 1.2 Flash — 24 créditos (Recommended)"; "Commitear lo de agosto aparte (Recommended)"; "Sí, reiniciar ahora (Recommended)".
L11 (evidence, T5b paid run): flow_compile_video_prompt (ugc, reference_count 1) -> flow_generate_video staged (Omni 1.2 Flash, 9:16, 8 s, 1 ingredient, credits_estimate 24) -> auto_confirm true: one Generate click, flow_mode direct, 1 new video, saved downloads/flow-1793989094325-0.mp4 (copy: ~/Documentos/trabajos/higgsfield_flow/video_ugc_pipeline_nuevo.mp4), project https://flow.google.com/project/32ba7818-ab9a-4f2b-92f1-1c3a88f0f638. ffprobe: 8.04 s, h264 720x1280 24 fps + aac audio; volumedetect max -12.5 dB; whisper-cli transcript: "Okay, this serum fixed my dry skin in one week." (exact dialogue). Frames at 0.5/3/6.5 s keep the keyframe's woman, sweater, bedroom and bottle and follow the action (shows bottle, dropper drop on the back of the hand, taps it in). Side-by-side with the earlier tests: ~/Documentos/trabajos/higgsfield_flow/comparacion_normal_vs_higgsfield_vs_nuevo.png. Clean export of HEAD: 103/103 tests.
