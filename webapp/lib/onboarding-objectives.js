'use strict';

/* Onboarding objective model — the first-objective tuning constants (climate bands, biosphere chain,
 * load target) and the pure helpers that read a planet's state to decide the next climate/biosphere
 * step. Depends only on format.fmtNumber — a leaf module. The stateful firstObjectiveState (which
 * also needs GAME / onboarding flags / voyage target) stays in app-core and imports these.
 */

import { fmtNumber } from './format.js';
import { S } from './app-state.js';
import { ballColorName, ballQty, ballItemId, ballEtaToAfford } from './ball-utils.js';
import { shipAtNode, shipVisuallyArrived } from './game-time.js';

const FIRST_OBJECTIVE_LOAD_TARGET = 3600;  // matches CLAIM_RED_BALL_COST: load the harvest needed to claim the colony
const FIRST_OBJECTIVE_CLIMATE_TARGET_LEVEL = 1;
const FIRST_OBJECTIVE_BIO_TARGET_LEVEL = 1;
const FIRST_OBJECTIVE_CLIMATE_RANGES = {
  1: { min: 9, max: 89 },
  2: { min: 19, max: 79 },
  3: { min: 29, max: 69 },
  4: { min: 39, max: 59 },
  5: { min: 49, max: 51 },
};
const FIRST_OBJECTIVE_BIO_CHAIN = [
  { type: 'grass', attr: 'grass', label: 'Grass' },
  { type: 'plant', attr: 'plants', label: 'Plant' },
  { type: 'tree', attr: 'trees', label: 'Tree' },
  { type: 'herbivore', attr: 'herbivores', label: 'Herbivore' },
  { type: 'carnivore', attr: 'carnivores', label: 'Carnivore' },
];

function climateAttributeLabel(attribute) {
  return attribute === 'temperature' ? 'Temperature' : 'Atmosphere';
}

function firstObjectiveClimateAdjustment(p, targetLevel = FIRST_OBJECTIVE_CLIMATE_TARGET_LEVEL) {
  const range = FIRST_OBJECTIVE_CLIMATE_RANGES[targetLevel] || FIRST_OBJECTIVE_CLIMATE_RANGES[1];
  for (const attribute of ['atmosphere', 'temperature']) {
    const value = Number(p?.[attribute] || 0);
    if (value < range.min) {
      return { attribute, direction: 'increase', value, range, targetLevel, label: climateAttributeLabel(attribute) };
    }
    if (value > range.max) {
      return { attribute, direction: 'decrease', value, range, targetLevel, label: climateAttributeLabel(attribute) };
    }
  }
  return null;
}

function firstObjectiveBioBody(step) {
  if ((step?.targetCount || 1) > 1) {
    return `Add another ${step.label}. This raises the food chain toward Stability ${fmtNumber(step.targetCount)}.`;
  }
  const bodies = {
    grass: 'Start the biosphere with Grass. It is the base layer that lets larger life take hold on Homeworld.',
    plant: 'Add Plant next. Plants thicken the biosphere and prepare the planet for trees.',
    tree: 'Add Tree next. Trees complete the plant base that herbivores need.',
    herbivore: 'Add Herbivore once grass, plants, and trees are present. This creates the prey layer that carnivores need.',
    carnivore: "Add Carnivore to complete Homeworld's first full food chain. Stability rises and production doubles.",
  };
  return bodies[step?.type] || 'Build Homeworld through the full biosphere chain. Each layer prepares the next.';
}

function firstObjectiveMissingBioStep(p, targetLevel = FIRST_OBJECTIVE_BIO_TARGET_LEVEL) {
  for (let tier = 1; tier <= targetLevel; tier += 1) {
    for (const step of FIRST_OBJECTIVE_BIO_CHAIN) {
      if ((p?.[step.attr] || 0) < tier) return { ...step, targetCount: tier };
    }
  }
  return null;
}

// Stateful objective resolution: app couplings injected by app-core (setObjectiveHooks) so this
// module stays a leaf. getGame returns the live GAME config; the other two are app-core helpers.
const _hooks = { getGame: () => ({}), onboardingFlags: () => ({}), firstVoyageDestination: () => null };
function setObjectiveHooks(h) { Object.assign(_hooks, h); }

function firstObjectiveState(p, shipHere, planetItems = [], shipItems = []) {
  const GAME = _hooks.getGame();
  if (!p?.is_capital) return null;

  const color = p.ball_color || 'red';
  const colorLabel = ballColorName(color);
  const planetBalls = ballQty(planetItems, color);
  const shipBalls = ballQty(shipItems, color);
  const shipEnergy = S.ship?.energy || 0;
  const voyageDestination = _hooks.firstVoyageDestination(p);
  const voyageNodeId = voyageDestination?.node_id ?? null;
  const arrivedAtVoyageDestination = voyageNodeId
    ? shipAtNode(S.ship, voyageNodeId)
    : (!shipHere && shipVisuallyArrived(S.ship));
  const flags = _hooks.onboardingFlags();
  if (flags.complete) return null;
  const homeDone = flags.home || (Number(p.stability || 0) >= FIRST_OBJECTIVE_BIO_TARGET_LEVEL);
  const cargoDone = flags.cargo || shipBalls >= FIRST_OBJECTIVE_LOAD_TARGET;
  const voyageDone = flags.voyage || arrivedAtVoyageDestination;
  const colonyDone = flags.claim || flags.complete;

  const checks = [
    { label: 'Homeworld biosphere raised', done: homeDone },
    { label: `${FIRST_OBJECTIVE_LOAD_TARGET} balls loaded aboard`, done: cargoDone },
    { label: `Reached ${voyageDestination?.name || 'a nearby world'}`, done: voyageDone },
    { label: 'New colony claimed', done: colonyDone },
  ];

  // Beat 1 — Tune Homeworld's climate, then complete the biosphere to raise output.
  if (!homeDone) {
    if (!shipHere) {
      return {
        step: '1/4',
        title: 'Bring the ship home',
        body: 'Adding life draws on your ship’s energy, so the ship must be in orbit of Homeworld.',
        action: 'map',
        cta: 'Open map',
        checks,
      };
    }
    const climateAdjustment = firstObjectiveClimateAdjustment(p);
    if (climateAdjustment) {
      if (shipEnergy < GAME.TERRAFORM_ENERGY_COST) {
        return {
          step: '1/4',
          title: 'Charge ship energy',
          body: `Terraforming uses ${fmtNumber(GAME.TERRAFORM_ENERGY_COST)} ship energy per adjustment. Current energy: ${fmtNumber(shipEnergy)}. Keep the ship in orbit while the generator charges; once it is ready, the Planet tab will be highlighted again.`,
          action: 'ship',
          cta: 'Open ship',
          checks,
          energyWait: {
            requiredEnergy: GAME.TERRAFORM_ENERGY_COST,
            returnRoute: 'planet',
          },
        };
      }
      return {
        step: '1/4',
        title: `${climateAdjustment.direction === 'increase' ? 'Raise' : 'Adjust'} ${climateAdjustment.label}`,
        body: `Tune Homeworld's climate into the Level ${fmtNumber(climateAdjustment.targetLevel)} band before adding the first biosphere chain. ${climateAdjustment.label} target: ${fmtNumber(climateAdjustment.range.min)}-${fmtNumber(climateAdjustment.range.max)}. Current ${climateAdjustment.label}: ${fmtNumber(climateAdjustment.value)}/${fmtNumber(100)}.`,
        action: `terraform:${climateAdjustment.attribute}:${climateAdjustment.direction}`,
        cta: `${climateAdjustment.direction === 'increase' ? 'Raise' : 'Adjust'} ${climateAdjustment.label}`,
        checks,
        climate: climateAdjustment,
      };
    }
    const missingBio = firstObjectiveMissingBioStep(p);
    if (shipEnergy < GAME.BIO_ENERGY_COST) {
      return {
        step: '1/4',
        title: 'Charge ship energy',
        body: `Adding life uses ${fmtNumber(GAME.BIO_ENERGY_COST)} ship energy. Current energy: ${fmtNumber(shipEnergy)}. Keep the ship in orbit while the generator charges; once it is ready, the Planet tab will be highlighted again.`,
        action: 'ship',
        cta: 'Open ship',
        checks,
        energyWait: {
          requiredEnergy: GAME.BIO_ENERGY_COST,
          returnRoute: 'planet',
        },
      };
    }
    return {
      step: '1/4',
      title: `Add ${missingBio?.label || 'life'} ${fmtNumber(missingBio?.targetCount || 1)}`,
      body: firstObjectiveBioBody(missingBio),
      action: `bio:${missingBio?.type || 'carnivore'}`,
      cta: `Add ${missingBio?.label || 'life'}`,
      checks,
      bio: missingBio,
    };
  }

  // Beat 2 — Load the harvest into the ship.
  if (!cargoDone) {
    const cargoNeed = Math.max(0, FIRST_OBJECTIVE_LOAD_TARGET - shipBalls);
    const productionRate = Number(p.production_rate ?? 0);
    if (!shipHere) {
      return {
        step: '2/4',
        title: 'Bring the ship home',
        body: `${colorLabel} balls are produced on Homeworld. Your ship must be in orbit before it can load cargo.`,
        action: p?.node_id ? `map:${p.node_id}` : 'map',
        cta: 'Open map',
        checks,
      };
    }
    if (cargoNeed > 0 && planetBalls < cargoNeed) {
      const deficit = cargoNeed - planetBalls;
      const etaText = ballEtaToAfford(cargoNeed, planetBalls, productionRate);
      return {
        step: '2/4',
        title: 'Let the harvest build up',
        body: 'Red Balls are coming in. Hold position for a moment, then open the Deposit and load enough to claim the colony.',
        action: 'wait-harvest',
        cta: etaText ? `Ready in ${etaText}` : 'Hold position',
        checks,
        harvest: {
          color,
          colorLabel,
          planetBalls,
          shipBalls,
          cargoNeed,
          deficit,
          etaText,
          productionRate,
        },
      };
    }
    return {
      step: '2/4',
      title: `Load ${fmtNumber(cargoNeed || FIRST_OBJECTIVE_LOAD_TARGET)} ${colorLabel} Balls`,
      body: planetBalls > 0
        ? `Move ${colorLabel.toLowerCase()} balls from Homeworld into the ship hold — the harvest to carry on your first voyage.`
        : `Homeworld is producing now. Wait for the next tick, then load ${colorLabel.toLowerCase()} balls from Planet Inventory.`,
      action: `load-balls:${ballItemId(planetItems, color) || ''}:${color}`,
      cta: planetBalls > 0 ? 'Load balls' : 'Check inventory',
      checks,
    };
  }

  // Beat 3 — Travel to the server-created colony target.
  if (!voyageDone) {
    return {
      step: '3/4',
      title: `Reach ${voyageDestination?.name || 'a nearby world'}`,
      body: voyageDestination?.name
        ? `Open the Space Map, select ${voyageDestination.name}, tap Move Here, then wait for arrival.`
        : 'Open the Space Map, select the colony target, tap Move Here, then wait for arrival.',
      action: voyageNodeId ? `map:${voyageNodeId}` : 'map',
      cta: 'Open map',
      checks,
    };
  }

  if (!arrivedAtVoyageDestination) {
    return {
      step: '4/4',
      title: `Return to ${voyageDestination?.name || 'the colony'}`,
      body: 'The first voyage is complete. Return to the colony target so the ship can claim it.',
      action: voyageNodeId ? `map:${voyageNodeId}` : 'map',
      cta: 'Open map',
      checks,
    };
  }

  // Beat 4 — Claim the colony for the player; completes when the backend marks it complete.
  return {
    step: '4/4',
    title: 'Claim the planet',
    body: 'You’ve arrived. Name your new colony and claim it to make this world yours.',
    action: 'claim',
    cta: 'Claim',
    checks,
  };
}

// ── Onboarding predicates (pure: read S.missionObjective / S.route + string parsing) ──────────────
// The scripted onboarding tags its objectives with a `step` like '1/4'..'4/4'; these helpers classify
// the current objective and map its `action` to a route. Shared by app-core's routing guards and
// onboarding-flow's beat-modal state machine, so they live in this leaf to keep the graph acyclic.
function onboardingStep() {
  const o = S.missionObjective;
  return (o && typeof o.step === 'string' && o.step.endsWith('/4')) ? o.step : null;
}

function isOnboardingObjective(objective = S.missionObjective) {
  return !!(objective && typeof objective.step === 'string' && objective.step.endsWith('/4'));
}

function onboardingRouteForAction(action) {
  const kind = String(action || '').split(':')[0];
  if (kind === 'map') return 'map';
  if (kind === 'ship') return 'ship';
  return 'planet';
}

function onboardingModalRouteForObjective(objective = S.missionObjective) {
  if (!objective || !isOnboardingObjective(objective)) return null;
  const [kind] = String(objective.action || '').split(':');
  if (kind === 'terraform' || kind === 'bio' || kind === 'wait-harvest' || kind === 'claim') {
    return onboardingRouteForAction(objective.action);
  }
  return null;
}

function onboardingObjectivesMatch(a, b) {
  return !!(
    a && b &&
    a.step === b.step &&
    a.action === b.action
  );
}

function onboardingModalCanOpen(objective = S.missionObjective) {
  const route = onboardingModalRouteForObjective(objective);
  return !route || S.route === route;
}

export {
  firstObjectiveState, setObjectiveHooks,
  FIRST_OBJECTIVE_LOAD_TARGET, FIRST_OBJECTIVE_CLIMATE_TARGET_LEVEL, FIRST_OBJECTIVE_BIO_TARGET_LEVEL,
  FIRST_OBJECTIVE_CLIMATE_RANGES, FIRST_OBJECTIVE_BIO_CHAIN,
  climateAttributeLabel, firstObjectiveClimateAdjustment, firstObjectiveBioBody, firstObjectiveMissingBioStep,
  onboardingStep, isOnboardingObjective, onboardingRouteForAction,
  onboardingModalRouteForObjective, onboardingObjectivesMatch, onboardingModalCanOpen,
};
