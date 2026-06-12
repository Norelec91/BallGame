// Modal open-state store. Each modal is a writable holding its props (or null when closed). Opening a
// modal sets the slice; the modal component renders when non-null. Combat previews carry an onConfirm
// callback, mirroring app-core's openAttackPreviewModal(target, onConfirm) contract.
import { writable } from 'svelte/store';

const mk = () => writable(null);

export const transferModal = mk();        // { direction, itemId, itemName, max, planetId }
export const attackPreviewModal = mk();   // { target, onConfirm }
export const conquerPreviewModal = mk();  // { planet, onConfirm }
export const combatResultModal = mk();    // { result, name, kind: 'attack' | 'conquer' }
export const onboardingModal = mk();      // { kind: 'climate'|'bio'|'harvest'|'claim'|'complete', data }

const all = [transferModal, attackPreviewModal, conquerPreviewModal, combatResultModal, onboardingModal];
export function closeAllModals() { all.forEach((s) => s.set(null)); }
