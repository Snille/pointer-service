# History

Newest first.

## 0.7.0 — 2026-12-04

- **Teach with a hardware controller.** The service remembers the target chosen in the teach UI
  (`GET`/`PUT /api/teach`, saved in the settings table). `POST /api/teach/save` saves an aim for
  that target, for a controller's Save button; 409 when no target is chosen. The UI sets the
  target when one is picked, picks it again on load, and polls `/api/teach` every 2 s so a save
  from the controller shows up in the aims table.
- **Host per pointer** in the Pointers panel and table. A controller reads it from
  `GET /api/pointers` to talk to the pointer directly. A save that leaves `host` out keeps it, so
  ticking Reverse no longer clears it.
- Tests for the teach target, the controller save and keeping the host.

## 0.6.0 — 2026-12-01

- **Snille's WebUI Kit.** The web UI uses the kit (0.4.3, copied to `web/kit/`): its colours,
  fonts, buttons, fields, tables, tags and Lucide icons, the Snille skin, and the kit's dark/light
  switch (dark by default, kept per browser). `web/style.css` keeps only the layout. The kit's
  crosshair favicons (`favicon.ico`, `favicon.svg`, `apple-touch-icon.png`) replace the old one.
  `src/server.js` serves every file in `web/kit/` whose type it knows.
- The hint under the sliders said Shift moves 2°; it moves 1°.
- A test checks that the page loads the kit, that every icon it uses is in the kit, that
  `style.css` has no colours of its own, and that the server sends the kit files.
- README shows a screenshot (`docs/screenshot.png`).

## 0.5.0 — 2026-11-30

- **Tour settings in the web UI.** A **Tour** panel sets seconds per place and rounds.
  They are saved in the database (new `settings` table) and win over `POINTER_TOUR_SECONDS`
  and `POINTER_TOUR_ROUNDS`, which are now only the defaults. `GET` / `PUT
  /api/settings/tour` read and save them.

## 0.4.0 — 2026-11-30

- **Tour over several places.** `POST /api/point-at` and the MCP tool `point_at` take
  `targets` (a list). The dot shows each place in turn for `POINTER_TOUR_SECONDS` (default 3),
  the whole list `POINTER_TOUR_ROUNDS` times (default 2), and then goes back to the first place
  and stays. A request can give its own `seconds` and `rounds`. A new point, raw move or laser
  off ends the tour. `GET /api/info` shows the tour settings.
- Reason: an answer can name two places, and before this only the first one was shown.

## 0.3.0 — 2026-11-29

- Angles go in steps of **0.1°** instead of 0.5°, so a dot can be aimed more exactly.
  The firmware of the laser pointers (v1.1.2) takes the same step.
- Teach UI: arrow keys and ‹ › move 0.1°, Shift and « » move 1°.
- Saved angles do not change.

## 0.2.0 — 2026-11-28

- **Reverse** check box on the Pan and Tilt rows of the teach UI. It is saved per pointer
  (`reversePan`, `reverseTilt`), because the direction depends on the wall the pointer hangs on.
  It flips the slider, the nudge buttons and the arrow keys. Saved angles do not change.
- Databases from 0.1.0 get the two new columns at start.

## 0.1.0 — 2026-11-28

First version.

- Pointers, targets and aims in SQLite. Any number of pointers; each target keeps a preferred order of aims.
- Core service shared by the REST API, MCP (`list_targets`, `list_pointers`, `point_at`, `point_raw`, `laser_off`) and the UI.
- `point_at` uses the first online pointer, or every online pointer with `all`.
- Drivers: `fake` (no hardware) and `ha` (ESPHome actions through the Home Assistant REST API, online check on the laser switch).
- Storage System import of every location id as a target.
- Teach UI: dark by default with a theme toggle, live sliders, arrow keys, aim order.
- Optional API key. Requests from other browser origins are refused.
- Dockerfile that runs the tests in the build, local compose file and Portainer stack file.
- GitHub Actions: tests on every push; a `v*` tag publishes the image to ghcr.io and creates the release.
