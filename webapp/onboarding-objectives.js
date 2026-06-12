'use strict';

/* Onboarding objective model — the first-objective tuning constants (climate bands, biosphere chain,
 * load target) and the pure helpers that read a planet's state to decide the next climate/biosphere
 * step. Depends only on format.fmtNumber — a leaf module. The stateful firstObjectiveState (which
 * also needs GAME / onboarding flags / voyage target) stays in app-core and imports these.
 */

import { fmtNumber } from './format.js';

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

export {
  FIRST_OBJECTIVE_LOAD_TARGET, FIRST_OBJECTIVE_CLIMATE_TARGET_LEVEL, FIRST_OBJECTIVE_BIO_TARGET_LEVEL,
  FIRST_OBJECTIVE_CLIMATE_RANGES, FIRST_OBJECTIVE_BIO_CHAIN,
  climateAttributeLabel, firstObjectiveClimateAdjustment, firstObjectiveBioBody, firstObjectiveMissingBioStep,
};
