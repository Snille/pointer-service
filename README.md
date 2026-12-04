# Pointer Service

A small service that knows **where things are in a workshop** and **points at them** with laser
pointers. Any system can ask it to "point at X": a storage system, Home Assistant, a voice agent,
a game, or an AI agent over MCP.

![The teach UI: a list of targets on the left, the pan and tilt controls and the saved aims for the chosen target on the right, and the tour settings below](docs/screenshot.png)

- **Pointers**: ESPHome laser pointers (pan/tilt servos + laser). Any number of them.
- **Targets**: a name for a place. A Storage System `location_id` (for example `IVAR-A-H3-P2`)
  or a free name (`lodstation`).
- **Aims**: for each target, one or more (pointer, pan, tilt), in a preferred order.

`point_at` uses the first **online** pointer in the target's order. With `all: true` every
online pointer that has an aim lights the target.

## Run

Needs Node.js 24.14 or newer. No dependencies.

```sh
cp .env.example .env     # POINTER_DRIVER=fake works without hardware
npm run dev              # http://localhost:3240
npm run check            # syntax, tests, git diff --check
```

Docker, local build:

```sh
docker compose up --build
```

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3240` | HTTP port. |
| `POINTER_DB` | `./data/pointer-service.sqlite` | SQLite file (`/data/...` in the image). |
| `POINTER_DRIVER` | `ha` | Driver for new pointers: `ha` or `fake`. Each pointer stores its own driver. |
| `POINTER_API_KEY` | empty | When set, `/api/*` and `/mcp` need it in `x-api-key` or `Authorization: Bearer`. |
| `HA_URL`, `HA_TOKEN` | empty | Home Assistant URL and long-lived access token for the `ha` driver. |
| `STORAGESYSTEM_URL`, `STORAGESYSTEM_KEY` | empty | Storage System Base URL and management key, for the location import. |
| `POINTER_TOUR_SECONDS` | `3` | Default: a tour over several targets shows each one this long (0.5–60 s). A value saved in the web UI (**Tour**) wins. |
| `POINTER_TOUR_ROUNDS` | `2` | Default: how many times a tour shows each target (0–10). A value saved in the web UI wins. After the last round the dot goes back to the first target and stays. `0` = only the first target. |

## Drivers

- **fake**: no hardware. Keeps the last angles in memory. For tests and UI work.
- **ha**: calls the ESPHome actions through the Home Assistant REST API.
  - `haDevice` = the ESPHome node name: `laser_pointer_01` → `esphome.laser_pointer_01_point_to`
    (`pan`, `tilt`) and `esphome.laser_pointer_01_laser_off`.
  - `haEntity` = the entity id prefix: `workshop_study_laser_pointer_01` → the online check reads
    `switch.workshop_study_laser_pointer_01_laser`. `unavailable` or `unknown` means offline.
    Without `haEntity` the pointer counts as online.

A direct driver (ESPHome web_server or native API) can be added later behind the same interface
(`move`, `off`, `status` in `src/drivers.js`).

## Teach UI

Open `/`. Add the pointers in the Pointers panel. Then:

1. Pick a target (or press **Import from Storage System**).
2. Pick a pointer. With **Live** on, the dot follows the sliders. Arrow keys and ‹ › move it 0.1° (Shift and « »: 1°).
3. Press **Save aim**. Order several aims with ↑ ↓.

**Tour** (in the web UI): seconds per place and rounds for an answer with several places.
Saved in the database, so a restart or a new image keeps them. Rounds 0 = only the first place.

The page uses [Snille's WebUI Kit](https://github.com/Snille/Snilles-WebUI-Kit) (private). Its copy
lives in `web/kit/` and the favicons in `web/`. To update the kit, run its `tools/copy_kit.py web`
from this folder. `src/server.js` serves every file in `web/kit/` whose type it knows (`kitTypes`).
The theme switch in the top right is kept per browser; dark is the default.

**Hardware controller.** A controller with knobs (for example the ESPHome
`workshop-study-pointer-controller`) can teach without the mouse. The UI tells the service which
target is chosen (`PUT /api/teach`); the controller moves the dot itself and its **Save** button
calls `POST /api/teach/save`. The UI checks every 2 seconds and reloads the aims after such a save.
The controller reads the pointers, their **Host** (the pointer's own address) and their Reverse
flags from `GET /api/pointers`, so set **Host** on each pointer in the Pointers panel.

If left/right or up/down feel the wrong way, tick **Reverse** on that axis. It is saved for the
pointer and only flips the controls; the saved angles stay the same.

## REST API

| Method and path | Body | Does |
| --- | --- | --- |
| `GET /healthz` | | Health and version. No key needed. |
| `GET /api/pointers` | | Pointers with online status. |
| `POST /api/pointers` | `{id, name?, driver?, haDevice?, haEntity?, host?, enabled?, reversePan?, reverseTilt?}` | Add or update a pointer. A reverse flag or `host` that is left out keeps its value. |
| `DELETE /api/pointers/:id` | | Delete a pointer and its aims. |
| `GET /api/targets?query=` | | Targets with their aims. |
| `POST /api/targets` | `{name, title?}` | Add a target. |
| `GET` / `DELETE /api/targets/:name` | | Read or delete one target (URL-encode the name). |
| `PUT /api/targets/:name/aims/:pointer` | `{pan, tilt, priority?}` | Save an aim. |
| `DELETE /api/targets/:name/aims/:pointer` | | Delete an aim. |
| `POST /api/point-at` | `{target, all?}` | Point at a target. 404 unknown, 409 untaught, 503 no pointer reached it. |
| `POST /api/point-at` | `{targets, all?, seconds?, rounds?}` | Tour: point at the first target now, then at each target in turn (see `POINTER_TOUR_*`), and end on the first. Unknown and untaught targets are left out (`tour.skipped`). The answer comes after the first point. A new point, raw move or laser off ends the tour. |
| `GET` / `PUT /api/settings/tour` | `{seconds?, rounds?}` | Read or save the tour settings (0.5–60 s, 0–10 rounds). A field that is left out keeps its value. |
| `POST /api/point-raw` | `{pointer, pan, tilt}` | Move to angles (0–180, step 0.1) and switch the laser on. |
| `POST /api/laser-off` | `{pointer?}` | One laser off, or all. |
| `GET` / `PUT /api/teach` | `{target}` | The target chosen in the teach UI (`null` = none), with `revision`, which counts controller saves. The UI sets it when a target is picked. |
| `POST /api/teach/save` | `{pointer, pan, tilt}` | Save an aim for the chosen target (a hardware controller's **Save** button). 409 when no target is chosen. |
| `POST /api/import/storagesystem` | | Import every Storage System location as a target. Keeps aims. |

Browsers from another origin are refused, so a web page cannot drive the lasers.

## MCP

Streamable HTTP at `POST /mcp` (JSON answers). Tools: `list_targets`, `list_pointers`,
`point_at`, `point_raw`, `laser_off`.

```sh
claude mcp add --transport http --scope user pointer-service http://<host>:3240/mcp
```

## Storage System link (Home Assistant)

Storage System needs no change. Its Home Assistant integration fires the event
`storagesystem_result` after every search or question. `location_id` holds the place of the best match.
From storagesystem-ha 1.0.9, `location_ids` holds every place of the answer, best first.

**Node-RED** (no Home Assistant restart needed): an `events: all` node for `storagesystem_result` →
a function node that reads `msg.payload.event.location_ids` (or `location_id` on older versions; stop when it is empty) and sets
`msg.payload = { targets }` → an `http request` node, `POST http://<host>:3240/api/point-at`, return a parsed JSON object.

**Home Assistant automation**, as an alternative (a new `rest_command` needs a restart):

```yaml
# configuration.yaml
rest_command:
  pointer_point_at:
    url: "http://<host>:3240/api/point-at"
    method: POST
    content_type: application/json
    payload: '{"target": "{{ target }}"}'
```

```yaml
# automation
triggers:
  - trigger: event
    event_type: storagesystem_result
conditions:
  - condition: template
    value_template: "{{ trigger.event.data.location_id | default('') != '' }}"
actions:
  - action: rest_command.pointer_point_at
    data:
      target: "{{ trigger.event.data.location_id }}"
```

## Deploy (Portainer)

1. Bump `VERSION`, add the entry to `docs/HISTORY.md`, run `npm run check` and commit.
2. Tag and push: `git tag v<version>` and `git push origin main v<version>`. GitHub Actions runs the tests,
   publishes `ghcr.io/snille/pointer-service:<version>` and `:latest`, and creates the release.
3. In Portainer, create the stack once from `compose.portainer.yaml`. Set `HA_URL`, `HA_TOKEN`
   and the other variables in the stack environment. The stack uses `:latest`, so for each new
   release you only click **Pull and redeploy**. Set `POINTER_IMAGE` to a version tag to stay on one version.
4. Check `GET /healthz`.

## Later

- Aims for box ids, so a box with its own position wins over its location.
- A direct driver (ESPHome web_server REST or native API), if the Docker host can reach the IoT network.

## Version

`VERSION` is the only version source. Every change that bumps it adds an entry to
[docs/HISTORY.md](docs/HISTORY.md) in the same commit.
