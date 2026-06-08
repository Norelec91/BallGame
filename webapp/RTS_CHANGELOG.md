# 90s Sci-Fi RTS Reskin Notes

## Emoji replacements
- Header notification bell -> `rts-bell` inline SVG.
- Bottom navigation: ship, planet, map, leaderboard -> `rts-ship`, `rts-planet`, `rts-map`, `rts-trophy`.
- Login rocket/title -> `rts-ship`.
- Resource color balls -> compact crystal resource chips using `rts-crystal` with per-color classes.
- Alerts -> `rts-ok`, `rts-warn`, `rts-info`.
- Transfer/equip/use buttons -> `rts-load`, `rts-unload`, `rts-gear`, `rts-play`.
- Planet/terraforming/biology/colonization labels -> `rts-planet`, `rts-atmo`, `rts-temp`, `rts-bio`, `rts-flag`.
- Leaderboard medals/ascension -> `rts-medal`, `rts-asc`.
- Rename/confirm/cancel controls -> `rts-edit`, `rts-ok`, `rts-close`.
- Map asteroid/station/empty-space markers -> `rts-asteroid`, `rts-station`, `rts-space`.

## Added assets/placeholders
- Inline SVG icon sprite in `index.html` for lightweight mobile rendering with no external fetches.

## CSS theme changes
- Added palette variables for metal panels, bevels, warning colors, panel screens, icon sizes, and tap sizing.
- Added dithered metal gradients, scanline/CRT overlays, tactile bevels, rivets, warning stripe accents, inset screens, pixel-style icons, active/disabled/pressed states, and mobile responsive tap targets.

- Replaced the crystal-style cost marker in parenthesized costs with a colored ball swatch again, keeping the compact 256-color RTS look.

- Simplified all ball-color displays so they render as the colored ball only (no boxed chip or text labels), including Planet and cost displays.

- Increased the ball marker used in action costs so it reads clearly as a sphere, while keeping it compact for mobile.

- Kept the module Unequip control as a clearly red danger button, with a stronger RTS metal bevel treatment.

- Reordered ship and planet inventory rows so item quantities appear after the action buttons.


- Removed example/helper placeholder text from form fields so inputs render cleanly.

- Reorganized the Ship screen so a compact Ship Command panel appears first, followed by a dedicated Primary Systems section for ship-wide actions.

- Applied a global UI clarity pass: lighter secondary panels, stronger Ship/Planet command panels, table-like inventories, compact module cards, and less prominent micro buttons.

- Reduced owner/profile button height in Planet, Space Map, and Leaderboard rows for a more compact hierarchy.

- Applied a visual clutter reduction pass: quieter secondary panels, smaller badges, tighter inventory rows, shorter command labels, and less prominent secondary section headers.

- Simplified ship and planet inventory action buttons to text-only labels (Load, Unload, Equip, Use).

- Sorted ship and planet inventory rows by quantity (highest first) and renamed the Qty header to Quantity.

- Moved the Planet management block above Planet Inventory so Terraforming appears before the inventory section.

- Hidden the Ship Fabrication Bay from the UI while keeping craft wiring guarded for future reactivation.

- Elevated the Ship Sensors panel to use the same highlighted command-panel treatment as Ship Command and Primary Systems.

- Removed the Ship Command and Planet Command section titles while keeping both panels visually highlighted.

- Stabilized the notification counter by removing the overlapping blinking unread dot and tightening the numeric badge CSS.

- Set the Ship Energy progress bar to yellow and the Hold/Cargo bar to a distinct cargo-blue tone.

- Replaced the Ship icon with a clearer spacecraft silhouette and the Space Map icon with a more readable tactical map icon.

- Refined the Ship and Space Map tab icons again: Ship now uses a clearer spacecraft silhouette, and Space Map uses a cleaner tactical/star-route icon.

- Removed the stray line under the Ship tab icon and flipped the ship icon orientation.

- Removed the ring from the Planet icon and simplified it to a cleaner planet silhouette.

- Removed the planet icon shown directly before the planet name in the Planet view header.

- Replaced the yellow striped handle on the Space Map planet-detail panel with a neutral metallic grip.

- Reworked the Planet icon into a cleaner filled planet silhouette with simple crater cutouts for better readability.

- Replaced the icon-only Installed Modules upgrade control with an explicit “Upgrade” label.

- Replaced the Battery module icon with a dedicated battery/cell icon instead of the generic tool icon.

- Normalized the optical weight of key inline SVG icons, especially Ship, Planet, Space Map, and Battery, while keeping the shared 16×16 icon grid.

- Changed the Ship icon to a solid triangular marker, matching the spatial-navigation feel used on the space map.

- Changed the Planet icon to a solid circle, matching the simple map marker style used in the space map.

- Made text inputs and select-style form controls more compact so they read as terminal fields rather than oversized command buttons.

- Reorganized Terraforming into compact Atmosphere and Temperature rows with value readouts and small −/+ controls.

- Removed the duplicated Atmosphere and Temperature rows from the main Planet panel; those values now live only in the Terraforming section.

- Fixed Terraforming −/+ controls so the adjacent Atmosphere and Temperature values refresh immediately after each action.

- Highlighted the Planet Biosphere panel so it reads as an important management section alongside Terraforming.

- Renamed the Ship view section title from Cargo Hold to Ship Inventory.

- Replaced the Weapon module icon with a dedicated weapon/cannon icon instead of reusing the attack symbol.

- Updated inventory sorting priority: quantity first, then equippable modules, then usable items, then name.

- Aligned Ship and Planet Level badges to the same compact visual height as the owner/profile box.

- Reordered Planet summary rows so Stability appears after Produces.

- Replaced the Weapon module icon with a simpler vertical cannon/turret silhouette.

- Moved Atmosphere and Temperature back into the main Planet panel below Stability; Terraforming now only shows compact −/+ controls.

- Moved Terraforming −/+ controls into the main Planet panel next to Atmosphere and Temperature, removing the separate Terraforming section.

- Updated inventory sorting priority to equippable items first, usable items second, then quantity, then name.

- Converted empty states to terse terminal-style labels such as EMPTY INVENTORY, NO CONTACTS, and NO NOTIFICATIONS.

- Audited remaining Installed Modules icons: Generator, Shields, Engine, Sensors, and Cloaking now use dedicated 13px-readable symbols.

- Replaced the Weapon module icon again with a clearer crosshair-style weapons-system symbol.

- Fixed inventory ball items so emoji color markers render as the in-game colored sphere instead of displaying raw emoji.

- Restored the Weapon module icon to the vertical cannon/turret silhouette.

- Refined the Weapon module icon into a more explicit vertical cannon/turret silhouette to avoid the vial/bottle look.

- Swapped the Installed Modules icons for Sensors and Cloaking.

- Fixed Sensor contact rows so Attack and Board are grouped in an actions column instead of being squeezed by the inventory Quantity column.

- Updated inventory ball items to render with the in-game sphere icon plus explicit labels such as Red Ball, Yellow Ball, and Blue Ball.

- Moved the in-game sphere icon after the inventory ball label, e.g. Red Ball followed by the colored ball icon.

- Removed icons from the Sensor contact Attack and Board buttons, leaving text-only controls.

- Colored Sensor combat actions explicitly: Attack uses danger red, while Board uses a tactical amber/gold warning tone.

- Removed the decorative leading dot from item names in Ship Inventory and Planet Inventory.

- Centered the Installed Modules unequip X optically by turning it into a true square icon button and tightening the close icon alignment.

- Restyled the Leaderboard as a compact terminal table matching Ship Inventory and Planet Inventory.

- Restyled Biosphere as a compact terminal table with Type, Count, and Names columns.

- Restyled My Planets as a compact table matching Inventory, Leaderboard, and Biosphere; planets are now listed by Planet, Level, Bio, and Stability.

- Fixed Leaderboard and My Planets table button glitches by styling table buttons as stable terminal-link controls instead of chunky buttons.

- Restyled Leaderboard and My Planets table buttons to match the compact beveled controls used in Ship Inventory.

- Fixed My Planets and Leaderboard table buttons so they keep compact inventory-style bevels without stretching across the full row.

- Aligned the Leaderboard Player column header with the player button text padding.

- Wrapped the Leaderboard table inside its own section/card so it visually matches the search block and other contained panels.

- Fixed Leaderboard header alignment so the Player column label is left-aligned with player names instead of drifting right.

- Wrapped the My Planets table inside its own section/card so it visually matches the My Planets header block and other contained panels.

- Moved the My Planets capital marker out of the planet name into a narrow dedicated column with a hidden header.

- Fixed My Planets capital column alignment so the capital star stays in its own narrow column next to the planet name instead of visually falling under Level.

- Moved the My Planets capital marker visually closer to the planet name while keeping it in a dedicated column.

- Fixed My Planets capital marker robustly by moving it into an inner micro-column beside the planet name, preventing it from aligning under Level.

- Restored the My Planets capital marker as a true external table column between Planet and Level, with fixed grid alignment.

- Centered the My Planets capital star by converting the capital badge into a fixed square icon cell.

- Replaced the My Planets capital chip with a bare centered star SVG icon in the dedicated capital column.

- Replaced the Ascension icon with a dedicated upward rank/progression symbol instead of the old star-like icon.

- Replaced the Ascension icon with a minimal metaphysical orb-over-pedestal symbol inspired by the selected second preview.

- Aligned contextual and micro buttons to the skeuomorphic Ship Upgrade button language, preserving semantic colors for danger/warning states.

- Fixed Ship and Planet rename editors so the text field and OK/Cancel controls align in a single inline row.

- Aligned the Installed Modules unequip X with the shared skeuomorphic micro-button behavior while preserving its red danger styling.

- Removed verbose Biosphere diagnostic/recommendation copy such as Balls/sec explanations; the panel now relies on output stats and layer states.

- Removed the decorative leading dot from ship names in Sensors contact rows.

- Replaced per-row Sensors Attack/Board buttons with a single Actions menu trigger that opens available contact actions.

- Aligned contextual buttons to the Ship Installed Modules Upgrade button behavior: same bevel, hover, pressed state, and compact sizing.

- Aligned Ship Primary Systems buttons with the Installed Modules Upgrade button behavior and skeuomorphic surface.

- Hid all disabled Biosphere action buttons; only the current actionable bio upgrade button is rendered inside its layer box.

- Aligned Ship and Planet rename pencil buttons with the shared skeuomorphic micro-button behavior.

- Added compact mobile-readable icons for Atmosphere, Temperature, Grass, Plants, Trees, Herbivores, and Carnivores in the planet climate and biosphere UI.

- Aligned Transfer modal Confirm and Cancel controls in a single action row with compact skeuomorphic button behavior.

- Aligned Back-to navigation buttons with the shared compact skeuomorphic button behavior.

- Aligned Space Map contextual action buttons with the shared compact skeuomorphic button behavior.



- Updated the Space Map contextual Planet detail button to use the filled planet-circle icon, matching the Planet view.

- Removed visible Sensors action buttons; tapping/clicking the whole detected ship row now opens the contextual menu.

- Removed the baseline from the Atmosphere cloud icon and redrew it as a compact 16px filled cloud for mobile readability.

- Matched the Space Map Planet detail contextual action icon to Manage planet by using the same filled planet icon.

- Hid the Space Map Move ship here action when the selected node is already the ship's current travel destination.

- Centered Notifications Mark read/close controls and Mission Log close control vertically in their drawer headers.

- Re-centered Notifications and Mission Log header titles vertically with their drawer controls.

- Aligned remaining full-width action buttons including auth, profile save, mission CTA, and legacy command buttons with the shared skeuomorphic button behavior.

- Raised the active bottom toolbar tab so its cyan accent stripe covers the gray top lip of the tab bar.

- Removed visible Position/coordinate rows and coordinate labels from Ship, Planet, Space Map, My Planets, and player profile views while preserving internal movement/map logic.

- Fixed Ship screen registration by exporting shipDestName after removing visible coordinate labels.

- Removed obsolete defensive CSS for hidden My Planets coordinates after coordinate markup was removed.

- Added left/right breathing room to Notifications and Mission Log drawer headers so their titles and controls are not flush against the panel edge.

- Raised the account menu stacking level so it is not covered by Notifications or Mission Log drawers.

- Kept the Capital badge inline beside the planet name in Planet detail and Space Map context panels instead of stacking below it.

## Cleanup consolidation

- Removed obsolete UI CSS for removed Biosphere recommendation copy, Sensors action buttons, and My Planets coordinate display.
- Consolidated accumulated button overrides into one shared skeuomorphic button system for primary, danger, warning, micro, contextual, and full-width controls.
- Consolidated Notifications/Mission Log drawer header alignment and menu stacking fixes.
- Kept coordinate/path logic internal while avoiding visible coordinate labels.

- Replaced app favicon/PWA icons with the existing red ball visual language used in the UI.

- Replaced the ship glyph in the login title with the red ball mark.

- Removed the login subtitle/tagline under the Ball Game title.

- Added a left-aligned top bar brand with the red ball mark and Ball Game title.


- Matched the top bar brand styling to the login title treatment, including red ball size, spacing, glow, and tracking.

- Hid account, notifications, and mission controls while on the login screen, leaving only the top bar brand visible.

- Hid the entire top bar on the login screen for a cleaner unauthenticated entry view.

- Added confirm password field to registration and client-side mismatch validation.

- Changed the Unclaimed owner icon from station/marker to the muted planet icon for clearer meaning.

- Added a dedicated Repair icon and replaced the generic tool icon on the Ship repair action.

- Replaced the Repair icon cross with a compact wrench/spanner repair glyph.

- Aligned parenthesized action costs vertically with button labels and normalized inline ball icons inside costs.

- Converted the Planet viewer border into a 10-step circular completion ring driven by 5 planet Level steps plus 5 Stability steps.

- Corrected the Planet completion indicator to affect only the viewer border, without pseudo-elements or canvas styling.

- Fixed the Planet completion border fill by driving the conic gradient with an explicit degree angle instead of a fractional calc expression.


- Fixed the Ship combat summary Powered YES/NO chip so it remains compact instead of stretching across the row.

- Changed the Ship Hull vitals icon from Repair to Ship.

- Normalized Ship module status labels: generator now shows SURPLUS/BALANCED/DEFICIT, battery shows LOW/READY/CHARGED, and active modules use module-specific states.

- Simplified Ship module status labels so operational modules display ACTIVE and inactive modules display OFFLINE.

- Renamed Ship module operational status from ACTIVE to ONLINE, keeping OFFLINE unchanged.

- Brightened all Ship sections so Sensors, Installed Modules, and Ship Inventory use the same illuminated panel/title treatment as the main Ship command blocks.

- Brightened Planet screen sections so management, inventory, biosphere, conquest, nearby/empty-space panels use the same illuminated treatment as Planet command.

- Integrated RTS UI sound pack, added persistent Sound/Music toggles in the account menu, and wired button/alert/notification sound hooks.

- Repositioned My Planets on the Space Map into its own left-side territory dock, separated from the Sensor control on the right, with the owned-planets panel opening from the same side.

- Restyled My Planets as a territory dashboard with summary tiles, searchable planet cards, compact vitals, climate readouts, and aligned Open/Move actions.

## My Planets label polish
- Replaced abbreviated labels with full `Atmosphere`, `Temperature`, and `Level` copy.
- Removed the ambiguous `Visible` summary tile from My Planets.
- Replaced `Here` with `Current planet` for the ship-location state.
- Tightened the My Planets search input sizing so the field background stays inside its frame.


## My Planets search containment polish
- Fixed the My Planets search input using border-box sizing and strict panel containment, avoiding visual overflow on mobile.
- Kept the current-location label as "YOU ARE HERE".


## My Planets search aligned to Leaderboard
- Reused the Leaderboard form-group/search structure for the My Planets screen.
- Removed local search-field overrides and previous width/height exceptions.
- Kept the current-location label as YOU ARE HERE.

## My Planets search spacing cleanup
- Removed the extra My Planets grid gap above the search field.
- Kept the Leaderboard search form structure without adding new `!important` rules or input-specific exceptions.


## My Planets summary cleanup
- Removed the redundant Capital Planet summary tile; capital is still shown directly on the capital planet card.

## My Planets collapsible rows
- Made each My Planets planet card behave like the Ship/Planet Inventory disclosure rows: details and actions are hidden by default, rows toggle open/closed, and only one row stays expanded at a time.
- Reused the existing inventory expand indicator and `item-row-actionable`/`is-expanded` interaction language for visual consistency.
