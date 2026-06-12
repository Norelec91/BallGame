'use strict';

/* Static game enums — biosphere types and ship module slots, with their label and {value,label}
 * option tables. No dependencies — a leaf module.
 */

const BIO_TYPES = ['grass', 'plant', 'tree', 'herbivore', 'carnivore'];
const BIO_TYPE_LABELS = { grass: 'Grass', plant: 'Plant', tree: 'Tree', herbivore: 'Herbivore', carnivore: 'Carnivore' };
const BIO_TYPE_OPTIONS = BIO_TYPES.map(v => ({ value: v, label: BIO_TYPE_LABELS[v] }));

const SHIP_SLOTS = ['generator', 'battery', 'engine', 'terraform', 'weapon', 'shields', 'sensors', 'cloaking'];
const SHIP_SLOT_LABELS = { generator: 'Generator', battery: 'Battery', terraform: 'Terraform', weapon: 'Weapon', shields: 'Shields', engine: 'Engine', sensors: 'Sensors', cloaking: 'Cloaking' };
const SHIP_SLOT_OPTIONS = SHIP_SLOTS.map(v => ({ value: v, label: SHIP_SLOT_LABELS[v] }));

export { BIO_TYPES, BIO_TYPE_LABELS, BIO_TYPE_OPTIONS, SHIP_SLOTS, SHIP_SLOT_LABELS, SHIP_SLOT_OPTIONS };
