'use strict';

/* Player/owner colour palette: the 12 commander colours and override-aware resolution. Depends only
 * on app-state (S.player), so it's a leaf module ready for the Vue port.
 */

import { S } from './app-state.js';

const PLAYER_COLORS = ['#2f5fe0','#e23a3a','#2eb344','#e8d22e','#2bc2c2','#c43cd6','#9b9b9b','#e88a2a','#8b4513','#ff6ea9','#7d4fff','#9acd32'];

const _playerColorOverrides = {};   // playerId (signed) -> 1-based color_index
function noteOwnerColors(planets) {
  for (const p of planets || []) {
    if (p && p.owner_id != null && p.owner && p.owner.color_index != null) {
      _playerColorOverrides[p.owner_id] = p.owner.color_index;
    }
  }
  if (S.player && S.player.color_index != null) _playerColorOverrides[S.player.id] = S.player.color_index;
}
function playerColor(ownerId) {
  const id = Math.trunc(Number(ownerId));   // keep the sign: NPCs have negative ids
  const n = PLAYER_COLORS.length;
  const chosen = _playerColorOverrides[id];
  if (chosen != null && chosen >= 1 && chosen <= n) return PLAYER_COLORS[chosen - 1];
  // NPCs (id < 0) count from the end: -1 -> last color, -2 -> second to last, ... (wraps).
  // Real players (id >= 0) count from the start: id 1 -> color 1 (the modulo keeps id 0 in range).
  const index = id < 0 ? (n - 1) - ((-id - 1) % n) : ((id - 1) % n + n) % n;
  return PLAYER_COLORS[index];
}

export { PLAYER_COLORS, noteOwnerColors, playerColor };
