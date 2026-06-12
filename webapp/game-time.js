'use strict';

/* Time and ship travel-animation helpers derived from the shared state. DOM-free and app-logic-free
 * — depends only on app-state (S/RT), so it's a leaf module ready for the Vue port.
 */

import { S, RT } from './app-state.js';

function serverNowEpoch() {
  return Math.floor((Date.now() + S.serverClockOffsetMs) / 1000);
}

function shipEtaSecs(ship) {
  if (!ship) return 0;
  const final = ship.final_arrival_epoch_seconds;
  if (final && final > 0) return final - serverNowEpoch();
  return ship.arrival_epoch_seconds - serverNowEpoch();
}

function shipAtDestination(ship) {
  return ship &&
    ship.x === ship.dest_x &&
    ship.y === ship.dest_y &&
    ship.z === ship.dest_z;
}

function shipVisuallyArrived(ship) {
  return ship &&
    (ship.arrival_epoch_seconds === 0 ||
      (shipAtDestination(ship) && serverNowEpoch() >= ship.arrival_epoch_seconds));
}

function shipVisuallyTraveling(ship) {
  return ship &&
    ship.arrival_epoch_seconds > 0 &&
    !shipVisuallyArrived(ship) &&
    ship.dest_x != null &&
    ship.dest_y != null;
}

function shipAtNode(ship, nodeId) {
  return ship && nodeId != null && ship.current_node_id === nodeId && shipVisuallyArrived(ship);
}

function shipAtPlanet(ship, planet) {
  return shipAtNode(ship, planet?.node_id);
}

function createTravelAnim(ship, etaSeconds) {
  if (!ship || etaSeconds <= 0) return null;
  const dep = ship.departure_epoch_seconds;
  const arr = ship.arrival_epoch_seconds;
  let startMs, durationMs;
  if (dep && arr && arr > dep) {
    durationMs = (arr - dep) * 1000;
    const elapsedMs = Math.max(0, serverNowEpoch() - dep) * 1000;
    startMs = Date.now() - elapsedMs;
  } else {
    durationMs = etaSeconds * 1000;
    startMs = Date.now();
  }
  return {
    shipId: ship.id,
    fromX: ship.x,
    fromY: ship.y,
    fromZ: ship.z,
    destX: ship.dest_x,
    destY: ship.dest_y,
    destZ: ship.dest_z,
    departure: ship.departure_epoch_seconds,
    startMs,
    durationMs,
  };
}

function activeTravelAnim(ship) {
  if (!ship || !RT.travelAnim) return null;
  if (RT.travelAnim.shipId !== ship.id) return null;
  if (RT.travelAnim.fromX !== ship.x || RT.travelAnim.fromY !== ship.y) return null;
  if (RT.travelAnim.destX !== ship.dest_x || RT.travelAnim.destY !== ship.dest_y || RT.travelAnim.destZ !== ship.dest_z) return null;
  // Invalidate when the arc schedule shifted (e.g. resuming after a power outage)
  // so the animation is rebuilt from the fresh departure/arrival timestamps.
  if (RT.travelAnim.departure !== ship.departure_epoch_seconds) return null;
  if (!shipVisuallyTraveling(ship)) return null;
  return RT.travelAnim;
}

function travelAnimComplete(ship) {
  const anim = activeTravelAnim(ship);
  return !!anim && Date.now() - anim.startMs >= anim.durationMs;
}

export {
  serverNowEpoch, shipEtaSecs, shipAtDestination, shipVisuallyArrived, shipVisuallyTraveling,
  shipAtNode, shipAtPlanet, createTravelAnim, activeTravelAnim, travelAnimComplete,
};
