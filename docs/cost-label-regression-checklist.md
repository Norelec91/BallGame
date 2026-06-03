# Cost Label Regression Checklist

Every price the player sees must equal what the server actually charges. The
recurring bug is a **client-recomputed formula drifting from the backend** (the
ship-upgrade exponent mismatch was one). This checklist enumerates every visible
cost/stat label so a reviewer can confirm none has regressed.

## The rule

A visible cost label may get its value from exactly one of:

1. **Server payload field** — the backend computes the number and ships it in the
   response (e.g. `ship.upgrade_cost`, `ship.repair_cost`). Preferred for anything
   derived by a formula.
2. **Served constant** — a flat value from `GET /config/game-constants`, mirrored
   in the `GAME` object in `webapp/app-core.js`. Fine for *flat* costs only.

A label must **never** recompute a backend formula in JavaScript. When a formula
is involved, move it to a server payload field backed by a shared helper in
`game/economy.py`, and delete the client copy (and any now-unused served
constant, so it can't seed a new client formula).

Backend source of truth: `game/constants.py` (values) and `game/economy.py`
(formulas). Drift guard for served constants: `api/services/client_constants_check.py`
(runs at startup; compares the `GAME` fallback object to `game/constants.py`).
Note this guard only checks constant *values* — it cannot catch a duplicated
*formula*, which is exactly why formula-backed prices belong in payloads.

## Labels

Status key: ✅ server-driven · 🟢 flat served constant · ⚠️ client-recomputed formula (drift risk)

| # | Label / action | Client location | Source today | Backend authority | Status |
|---|----------------|-----------------|--------------|-------------------|--------|
| 1 | Ship **upgrade** cost | `app-ship.js` `renderPrimarySystems` (`s.upgrade_cost`) | Server payload | `economy.next_ship_upgrade_cost` → `ShipResponse.upgrade_cost`, `_ship_payload` | ✅ |
| 2 | Ship **repair** cost | `app-ship.js` `renderShipVitals` (`s.repair_cost`) | Server payload | `economy.ship_repair_cost` → `ShipResponse.repair_cost`, `_ship_payload` | ✅ |
| 3 | **Terraform** energy cost | `app-planet.js` (`GAME.TERRAFORM_ENERGY_COST`) | Flat served constant | `constants.TERRAFORM_ENERGY_COST` (charged in planet terraform service) | 🟢 |
| 4 | **Biosphere** add-species energy cost | `app-planet.js` (`GAME.BIO_ENERGY_COST`) | Flat served constant | `constants.BIO_ENERGY_COST` | 🟢 |
| 5 | **Forge** materials total / caps | `app-forge.js` (`GAME.MAX_MODULE_*`, `CRAFT_*_PER_BONUS`, `CRAFT_RED_FACTOR`, `EXCEPTIONAL_CHANCE`) | Player-selected levels + served constants | `module_action_service._create_module`, `economy.craft_color_cost` / `craft_color_bonus`, `constants.CRAFT_*` / `MAX_MODULE_*` | ⚠️ accepted |
| 6 | **Forge** resulting-bonus preview | `app-forge.js` (`_craftColorCost`, `_craftColorBonus`) | Client formula (hypothetical) | `_create_module`: `craft_red_bonus`, `_calc_color_bonus` | ⚠️ accepted |
| 7 | Planet **ball capacity** | `app-planet.js` (`p.ball_capacity`) | Server payload | `economy.ball_capacity` → `PlanetResponse.ball_capacity`, `_planet_payload` | ✅ |
| 8 | Planet **production rate** | `app-planet.js` (`p.production_rate`) | Server payload | `economy.ball_production_rate` → `PlanetResponse.production_rate`, `_planet_payload` | ✅ |
| 9 | Ship **energy** view (battery cap / generator output / idle+moving consumption) | `app-ship.js` + `app-core.js` (`s.battery_capacity`, `s.generator_production`, `s.energy_consumption_idle/_moving`) | Server payload | `economy.battery_capacity` / `generator_production` / `energy_consumption` (shared by tick & API) → `ShipResponse` + `_ship_payload` | ✅ |
| 10 | Ship **combat** stats (effective attack / defense, powered) | `app-ship.js` `shipCombatDiagnostics`, `app-core.js` `shipCombatPreviewStats` (`s.effective_attack`, `s.effective_defense`, `s.powered`) | Server payload | `economy.effective_attack_value` / `effective_defense_value` / `is_powered` → `ShipResponse` + `_ship_payload` | ✅ |

### Notes on the remaining ⚠️ items

- **#5/#6 Forge preview** is a *hypothetical* calculator over not-yet-submitted
  ball inputs, so there is no server object to read a value from — true
  single-sourcing needs a dedicated, debounced `POST /…/forge/preview` endpoint.
  The client currently mirrors `economy.craft_color_cost` / `craft_color_bonus`
  with served, drift-checked constants, so it is left client-side as an accepted
  exception. Build the preview endpoint if forge math grows again.
Migrated prices/stats (#1, #2, #7, #8, #9, #10) are now computed once in
`game/economy.py` and shipped in the response, so the client cannot drift. Two
migrations also **fixed latent bugs**: #9 (the client's generator-output formula
omitted the yellow-bonus term that `generator_production` includes) and #10 (the
client's attack/defense recompute used only `weapon.bonus`/`shields.bonus`,
omitting the orange-bonus terms `effective_attack`/`effective_defense` add). #10's
pure helpers (`is_powered`, `effective_attack_value`, `effective_defense_value`)
also back the DB-aware `ship_powered`/`effective_attack`/`effective_defense`, so
the tick, combat, and payloads share one formula.

## Reviewing a change that touches pricing

- [ ] No new label recomputes a backend formula in JS. If a formula is needed, it
      lives in `game/economy.py` and reaches the client via a payload field.
- [ ] Any new charged price is exposed as a server payload field (✅), not a
      client constant multiply.
- [ ] If a served constant became unused on the client, it was removed from both
      `GAME` (`app-core.js`) and `SERVED_CONSTANTS` (`api/endpoints/config.py`)
      together, keeping `client_constants_check` green.
- [ ] Payload fields that feed a label are present in **both** `ShipResponse`
      (REST) **and** `_ship_payload` (SSE), so live updates don't blank the label.
- [ ] `python -c "from api.services.client_constants_check import check_client_constants; print(check_client_constants('webapp') or 'consistent')"` prints `consistent`.
- [ ] Spot-check the visible number against the backend for a non-trivial case
      (e.g. a damaged, non–level-1 ship) — label equals what the action charges.
