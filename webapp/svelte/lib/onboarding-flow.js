'use strict';

/* Onboarding beat-modal flow — the scripted first-voyage state machine that opens the climate / bio /
 * harvest / claim teaching modals (and the first-voyage finale) at the right beat, once each, gated to
 * the right route. It sets S.onboardingBeatModal; OnboardingBeatModal.svelte renders it.
 *
 * Leaf module: it imports app-state (S), the pure onboarding model (constants + predicates from
 * onboarding-objectives.js) and audio (playUiSound) directly, and receives the two app-only couplings
 * — localStorage persistence and the live GAME config — via setOnboardingFlowHooks (same pattern as
 * setObjectiveHooks/setSseHooks), so the import graph stays acyclic. The routing guards
 * (applyOnboardingGate/isOnboardingRouteBlocked/onboardingSafeRoute) stay in app-core's _doNavigate.
 */

import { S } from './app-state.js';
import { fmtNumber } from './format.js';
import { playUiSound } from './audio.js';
import {
  FIRST_OBJECTIVE_LOAD_TARGET, FIRST_OBJECTIVE_CLIMATE_RANGES, FIRST_OBJECTIVE_BIO_CHAIN,
  climateAttributeLabel, isOnboardingObjective, onboardingStep,
  onboardingModalRouteForObjective, onboardingModalCanOpen, onboardingObjectivesMatch,
} from './onboarding-objectives.js';

// App couplings injected by app-core so this module stays a leaf. persist = safeSetItem (localStorage
// write with a one-time quota warning); getGame returns the live GAME cost config.
const _hooks = { persist: () => true, getGame: () => ({}) };
function setOnboardingFlowHooks(h) { Object.assign(_hooks, h); }

// Fire the first-voyage celebration exactly once, on the 4/4 -> done transition.
// firstObjectiveState only returns null after the player claims the colony (owned
// count leaves 1), so a cleared objective that was just at '4/4' is an unambiguous win.
function maybeCelebrateOnboardingComplete() {
  const step = onboardingStep();
  if (step) { S.lastOnboardingStep = step; return; }
  if (S.lastOnboardingStep === '4/4' && S.player) {
    const key = `onboardingComplete:${S.player.id}`;
    if (!localStorage.getItem(key)) {
      _hooks.persist(key, '1');
      openOnboardingCompleteModal();
    }
  }
  S.lastOnboardingStep = null;
}

// The climate/bio/harvest/claim beat modals are planet-route; OnboardingBeatModal.svelte renders them
// from S.onboardingBeatModal, so leaving the planet screen just clears that state (the 'complete' finale
// has no route gate).
function closeOnboardingViewModalsOutsideRoute(route = S.route) {
  const beat = S.onboardingBeatModal?.beat;
  if (beat && beat !== 'complete' && route !== 'planet') S.onboardingBeatModal = null;
}

// The beat modals are rendered by svelte/OnboardingBeatModal.svelte from S.onboardingBeatModal. These
// open* builders just compute the structured copy and set that state; the scripted timing, route-gating
// and one-time localStorage keys stay in the maybeShow*/queueOnboardingModalAfterGesture logic below.
// Uniform shape: { beat, title, copy: string|string[], stats: [{label,value}], cta }.
function openOnboardingClimateModal(climate = {}) {
  const label = climate.label || climateAttributeLabel(climate.attribute);
  const directionLabel = climate.direction === 'decrease' ? 'Lower' : 'Raise';
  const targetLevel = Number(climate.targetLevel || 1);
  const range = climate.range || FIRST_OBJECTIVE_CLIMATE_RANGES[targetLevel] || FIRST_OBJECTIVE_CLIMATE_RANGES[1];
  const value = Number(climate.value ?? S.missionTargetPlanet?.[climate.attribute] ?? 0);
  const reason = targetLevel > 1
    ? 'A stronger climate band raises the planet level, opening room for the next biosphere tier.'
    : 'Life needs a stable climate band before the first biosphere layer can survive.';
  S.onboardingBeatModal = {
    beat: 'climate',
    title: `TUNE ${String(label || 'CLIMATE').toUpperCase()}`,
    copy: `Atmosphere and Temperature set the planet level. ${reason}`,
    stats: [
      { label: 'Control', value: String(label) },
      { label: 'Current', value: `${fmtNumber(value)} / ${fmtNumber(100)}` },
      { label: 'Target band', value: `Level ${fmtNumber(targetLevel)}: ${fmtNumber(range.min)}-${fmtNumber(range.max)}` },
      { label: 'Next action', value: `${directionLabel} ${label}` },
    ],
    cta: 'Show control',
  };
}

function maybeShowOnboardingClimateModal(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind, attribute] = String(objective.action || '').split(':');
  if (kind !== 'terraform' || !attribute) return;
  if (!onboardingModalCanOpen(objective)) return;
  const climate = objective.climate || {};
  const key = `onboardingClimateModal:${S.player.id}`;
  if (localStorage.getItem(key)) return;
  _hooks.persist(key, '1');
  openOnboardingClimateModal({
    ...climate,
    attribute,
    label: climate.label || climateAttributeLabel(attribute),
  });
}

function openOnboardingBioModal(bio = {}) {
  const nextType = bio.type || String(S.missionObjective?.action || '').split(':')[1] || 'grass';
  const nextStep = FIRST_OBJECTIVE_BIO_CHAIN.find(step => step.type === nextType) || FIRST_OBJECTIVE_BIO_CHAIN[0];
  const nextTier = Number(bio.targetCount || 1);
  const chainText = FIRST_OBJECTIVE_BIO_CHAIN.map(step => step.label).join(' > ');
  S.onboardingBeatModal = {
    beat: 'bio',
    title: 'BUILD THE BIOSPHERE',
    copy: 'Homeworld grows in layers. Add each life form in order to complete the first food chain. The full chain raises Stability, and Stability increases Red Ball production.',
    stats: [
      { label: 'Chain', value: chainText },
      { label: 'Next', value: `Add ${nextStep.label} ${fmtNumber(nextTier)}` },
      { label: 'Payoff', value: 'Stability up, production up' },
    ],
    cta: 'Show biology',
  };
}

function maybeShowOnboardingBioModal(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind] = String(objective.action || '').split(':');
  if (kind !== 'bio') return;
  if (!onboardingModalCanOpen(objective)) return;
  const key = `onboardingBioModal:${S.player.id}`;
  if (localStorage.getItem(key)) return;
  _hooks.persist(key, '1');
  openOnboardingBioModal(objective.bio || {});
}

function openOnboardingHarvestModal(harvest = {}) {
  const colorLabel = harvest.colorLabel || 'Red';
  const planetBalls = Number(harvest.planetBalls || 0);
  const shipBalls = Number(harvest.shipBalls || 0);
  const cargoNeed = Number(harvest.cargoNeed || FIRST_OBJECTIVE_LOAD_TARGET);
  const deficit = Number(harvest.deficit || Math.max(0, cargoNeed - planetBalls));
  const etaText = harvest.etaText || 'soon';
  const stats = [{ label: 'Deposit', value: `${fmtNumber(planetBalls)} / ${fmtNumber(cargoNeed)} ${colorLabel} Balls` }];
  if (shipBalls > 0) stats.push({ label: 'Aboard', value: `${fmtNumber(shipBalls)} / ${fmtNumber(FIRST_OBJECTIVE_LOAD_TARGET)}` });
  stats.push({ label: 'Need', value: `${fmtNumber(deficit)} more` });
  stats.push({ label: 'ETA', value: etaText });
  S.onboardingBeatModal = {
    beat: 'harvest',
    title: 'LET THE HARVEST BUILD UP',
    copy: 'Red Balls are coming in. Hold position for a moment, then open the Deposit and load enough to claim the colony.',
    stats,
    cta: 'Hold position',
  };
}

function maybeShowOnboardingHarvestModal(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind] = String(objective.action || '').split(':');
  if (kind !== 'wait-harvest') return;
  if (!onboardingModalCanOpen(objective)) return;
  const key = `onboardingHarvestModal:${S.player.id}`;
  if (localStorage.getItem(key)) return;
  _hooks.persist(key, '1');
  openOnboardingHarvestModal(objective.harvest || {});
}

function openOnboardingClaimModal() {
  const GAME = _hooks.getGame();
  const planetName = S.currentPlanet && !S.currentPlanet.owner_id ? S.currentPlanet.name : 'this planet';
  const claimCost = GAME.CLAIM_RED_BALL_COST || FIRST_OBJECTIVE_LOAD_TARGET;
  S.onboardingBeatModal = {
    beat: 'claim',
    title: 'CLAIM THE COLONY',
    copy: 'You are in orbit of the colony target. Name it, then claim the planet to make your first outpost official.',
    stats: [
      { label: 'Target', value: String(planetName) },
      { label: 'Cost', value: `${fmtNumber(claimCost)} Red Balls from cargo` },
      { label: 'Result', value: 'The planet joins your empire' },
    ],
    cta: 'Show claim',
  };
}

function maybeShowOnboardingClaimModal(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind] = String(objective.action || '').split(':');
  if (kind !== 'claim') return;
  if (!onboardingModalCanOpen(objective)) return;
  const key = `onboardingClaimModal:${S.player.id}`;
  if (localStorage.getItem(key)) return;
  _hooks.persist(key, '1');
  openOnboardingClaimModal();
}

function showQueuedOnboardingModal() {
  const objective = S.pendingOnboardingModalObjective || S.missionObjective;
  const modalRoute = S.pendingOnboardingModalRoute || onboardingModalRouteForObjective(objective);
  S.pendingOnboardingModalObjective = null;
  S.pendingOnboardingModalRoute = null;
  S.onboardingModalGestureArmed = false;
  if (!objective || !isOnboardingObjective(objective)) return;
  if (!onboardingObjectivesMatch(objective, S.missionObjective)) {
    queueOnboardingModalAfterGesture(S.missionObjective);
    return;
  }
  if (modalRoute && S.route !== modalRoute) {
    queueOnboardingModalAfterGesture(objective);
    return;
  }
  maybeShowOnboardingClimateModal(objective);
  maybeShowOnboardingBioModal(objective);
  maybeShowOnboardingHarvestModal(objective);
  maybeShowOnboardingClaimModal(objective);
}

function queueOnboardingModalAfterGesture(objective = S.missionObjective) {
  if (!S.player || !objective || !isOnboardingObjective(objective)) return;
  const [kind] = String(objective.action || '').split(':');
  const modalRoute = onboardingModalRouteForObjective(objective);
  const key = kind === 'terraform'
    ? `onboardingClimateModal:${S.player.id}`
    : kind === 'bio'
      ? `onboardingBioModal:${S.player.id}`
      : kind === 'wait-harvest'
        ? `onboardingHarvestModal:${S.player.id}`
        : kind === 'claim'
          ? `onboardingClaimModal:${S.player.id}`
        : null;
  if (!key || !modalRoute || localStorage.getItem(key)) return;

  S.pendingOnboardingModalObjective = objective;
  S.pendingOnboardingModalRoute = modalRoute;
  if (S.onboardingModalGestureArmed) return;
  S.onboardingModalGestureArmed = true;

  const onGesture = () => {
    document.removeEventListener('pointerdown', onGesture, true);
    document.removeEventListener('touchstart', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
    setTimeout(showQueuedOnboardingModal, 0);
  };
  document.addEventListener('pointerdown', onGesture, { once: true, capture: true });
  document.addEventListener('touchstart', onGesture, { once: true, capture: true });
  document.addEventListener('keydown', onGesture, { once: true, capture: true });
}

// First-voyage finale: a one-time emotional payoff when the scripted onboarding completes. Rendered by
// OnboardingBeatModal.svelte from S.onboardingBeatModal (Italian copy, like the announcer/conquister).
function openOnboardingCompleteModal() {
  playUiSound('mission');
  S.onboardingBeatModal = {
    beat: 'complete',
    title: 'FIRST VOYAGE',
    copy: [
      'La raccolta di palle di Natale ordinata da Re Norelec sbloccò il regno. Si scoprì che le sfere servivano a costruire un motore a curvatura, il cui progetto era nella cantina reale.',
      'Doronzo, umiliato dal sovrano, si vendicò: rubò i piani scientifici e fuggì nello spazio, fondando lo spietato Impero Doronzo per sottomettere la galassia e cancellare quel Natale.',
      "Il Regno di Norelec rispose con un'industrializzazione forzata, trasformando villaggi in spazioporti e i sudditi in pionieri.",
      "Ora la flotta è pronta. Al comando della tua fazione, la tua missione è esplorare strani, nuovi mondi, portare nuova vita nel cosmo e sconfiggere l'Impero Doronzo.",
    ],
    stats: [],
    cta: 'Explore the galaxy',
    closeOnBackdrop: true,
  };
}

export {
  setOnboardingFlowHooks,
  maybeCelebrateOnboardingComplete, closeOnboardingViewModalsOutsideRoute,
  queueOnboardingModalAfterGesture, showQueuedOnboardingModal,
};
