---
name: google-flow-generate
description: "Generate images and Higgsfield-grade videos (UGC, unboxing, product review, product showcase, TV spot) on Google Flow through the google-flow MCP server, using the owner's Google AI Pro plan. Trigger: any request to generate, create or render an image or a video when no other service is named."
metadata:
  version: "3.0"
  platform: linux
  host: servidor-rodrigo
  source: ~/Documentos/trabajos/google-flow-mcp/skills/google-flow-generate/SKILL.md
---

## What this is

`google-flow` is an MCP server that drives the real Google Flow web app in a
dedicated Chrome over the DevTools Protocol. Tool names by agent:

- Hermes: `flow_*`
- Claude Code: `mcp__google-flow__flow_*`
- Gentle / Pi: through codemode, `tools.mcp__google_flow__flow_*`
  (find them with `searchTools('flow')`)

**Images are free.** **Video spends the monthly credit pool.** Measured on
2026-11-06 at 720p: Omni 1.2 Flash (what "Omni Flash" resolves to) costs 24
credits for 8 s, Omni 1.1 Flash 12, Veo 3.1 Lite 10 and Veo 3.1 Fast 20.
Staging a video returns Flow's own `credits_estimate`. Quote that number, not
this table.

Pass the same `campaign` (for example the brand or client name) on every call
of one job. Calls reuse the project the Flow tab is already in. A fresh MCP
process that starts outside a project creates a new Flow project, and today the
campaign is not saved when that happens, so keep one job inside one session.

## STEP 0 — Check the browser

```
systemctl --user is-active flow-chrome.service
```

- `active` → continue.
- Anything else → `systemctl --user restart flow-chrome.service`, wait ~10 s, retry.

Never launch Chrome by hand. The service owns `~/.config/google-chrome-flow` and
clears its lock files on start.

## STEP 1 — Connect

Tools reconnect on their own. Call `flow_connect` only to inspect the session or
after an authentication error.

- `oauth_required` → STOP. Only the owner can sign in again (VNC to display :98).
- `WRONG_GOOGLE_ACCOUNT` → STOP, setup mismatch.
- `accountVerified.method: "assumed"` means unverified, not a green light.

## STEP 2 — Images (free)

Write a faithful prompt: keep every element the requester named, add only
supporting detail (subject, setting, lighting, composition, style), add nothing
unasked, keep explicit constraints verbatim, phrase everything positively.

`flow_generate_image` with `auto_confirm: true`, `model: "Nano Banana Pro"` for
anything that needs fidelity, and `ratio` matched to the use. It returns
`files[]` (saved on disk) and `image_urls` (signed, expire in hours).

Open every image and compare it with the request element by element. If it
misses, sharpen the failing element and regenerate, up to 3 times. It is free.

## STEP 3 — Video: the Higgsfield pipeline

Higgsfield's quality does not come from a secret prompt. It comes from a
reference frame, a short positive prompt (under ~200 tokens) and directed audio.
This pipeline reproduces that on Flow.

1. **Compile the brief.** Call `flow_compile_video_prompt`:
   - `mode`: `ugc` (default), `ugc_how_to`, `ugc_unboxing`, `product_review`
     (a presenter speaks), `product_showcase` or `tv_spot`.
   - `subject`, `action` (one clear chain of actions), `context`, `product`,
     optional `style`.
   - `dialogue`: `{ speaker, line, delivery }`. Write the exact words in the
     language the owner wants. Keep it under 2.5 words per second (about 20
     words for 8 s). Without dialogue a presenter usually stays silent.
   - `ambient` always, `sfx` when an action makes a sound.
   - `camera` only when the owner asks for a move: `handheld_selfie`,
     `handheld_tracking`, `dolly_in`, `dolly_zoom`, `crash_zoom`, `orbit_180`,
     `fpv_drone`, `crane_up`, `macro_push`.
   - `beats` (`[{ start, end, shot }]`) only for a multi-shot clip.

   Fix every entry in `warnings` (rephrase negations positively, shorten, add
   dialogue) and compile again. Errors name the valid values.
2. **Get the reference frame.** Use the owner's product or person photo when
   there is one. Otherwise generate the keyframe for free with
   `flow_generate_image`, using the returned `keyframe_prompt`,
   `model: "Nano Banana Pro"` and the same `ratio`. Check it against the brief
   and regenerate until it is right. The frame is what keeps the product and the
   face stable.
3. **Compile again** with `reference_count` set to the number of images. The
   prompt now describes motion, camera and audio only, and does not redescribe
   the frame.
4. **Stage for free.** Call `flow_generate_video` with `prompt`, `model`,
   `ratio` and `duration` exactly as compiled, `reference_images: [paths]` and
   `auto_confirm: false`. Read `credits_estimate` and the screenshot.
5. **Ask before spending**, every time, unless already authorized in this
   conversation. State the model, the duration and `credits_estimate`.
6. **Generate.** Make the same call with `auto_confirm: true`. It returns
   `video_urls` and `files` (the mp4).
7. **Verify.**
   - `ffprobe -v error -show_entries format=duration:stream=codec_type -of compact <mp4>`:
     the duration must match, and an `audio` stream must exist when dialogue
     was requested.
   - `ffmpeg -v error -ss 4 -i <mp4> -frames:v 1 <frame>.png`: open the frame
     and check the product and the face against the reference.
   - If the speech is missing or the product drifted, fix the brief (shorter
     line, one clear action, better keyframe) and ask again before
     regenerating, because it spends credits.
8. **Deliver.** In Hermes, `MEDIA:<path>` attaches the file. Always include the
   path in the text too.

**Model choice.** Default `Omni Flash`: the newest version, up to 7 references,
4/6/8/10 s. Pin `Omni 1.1 Flash` for half-price drafts. `Veo 3.1 - Lite` and
`Veo 3.1 - Fast` take 8 s only and up to 3 references. `Veo 3.1 - Quality` takes
no references.

## Failure map

| Error | Action |
|---|---|
| `oauth_required`, `MANUAL_VERIFICATION_REQUIRED` | STOP. Only the owner can sign in or solve a captcha. |
| `WRONG_GOOGLE_ACCOUNT` | STOP. Setup problem, not a retry. |
| `BROWSER_NOT_CONNECTED`, `NOT_LOGGED_IN`, `FLOW_PAGE_NOT_FOUND` | Rerun STEP 0, then STEP 1. |
| `INVALID_PARAMS`, `MODEL_NOT_AVAILABLE`, `RATIO_NOT_AVAILABLE` | Fix the arguments; the message names the valid values. |
| "Refusing to generate: ..." (`UNKNOWN_UI_CHANGE`, model mismatch, references not attached) | Nothing was spent. Call `flow_discover_ui`, report, retry once. |
| `GENERATION_FAILED` | Flow rejected the job, often a safety filter on the prompt or the dialogue. Rephrase, then ask before retrying. |
| `GENERATION_TIMEOUT` | Check Flow's project grid before regenerating; the video may still arrive. |
| `GOOGLE_LIMIT_REACHED` | Credits exhausted. Report it; do not retry. |
| `download_error` in a completed result, or `DOWNLOAD_FAILED` | Call `flow_download_latest({ urls: video_urls })`. Never regenerate: the credits were already spent. |

Never call `flow_download_latest` without `urls`; the no-argument fallback
clicks a UI control that is labelled in English while this account gets the
Spanish UI.

## Beyond generating

Reusable characters (`flow_create_character`, `flow_import_character`), scenes
(`flow_create_scene`), the tools gallery (`flow_open_tools_gallery`) and Grid
Architect (`flow_use_grid_architect`) are available when a request needs
consistency across several outputs. Their UI automation predates Flow's
2026-11 interface and has not been revalidated; verify the result.
