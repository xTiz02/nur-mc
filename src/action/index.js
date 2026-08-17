import {ActionRegistry} from './registry.js';
import movement from './catalog/movement.js';
import mining from './catalog/mining.js';
import combat from './catalog/combat.js';
import items from './catalog/items.js';
import social from './catalog/social.js';
import survival from './catalog/survival.js';
import crafting from './catalog/crafting.js';

/**
 * El catálogo de acciones de Nila.
 *
 * Agregar una acción es agregar un objeto a uno de estos archivos: la
 * documentación del prompt, la validación de argumentos y el ejecutor salen
 * todos de esa misma declaración.
 *
 * Nota: `primitives.js` es la versión vieja de este catálogo y quedó como
 * referencia. Ya no lo usa nadie; se puede borrar cuando estés conforme.
 */
const registry = new ActionRegistry()
  .registerAll(movement)
  .registerAll(mining)
  .registerAll(combat)
  .registerAll(items)
  .registerAll(social)
  .registerAll(survival)
  .registerAll(crafting);

export default registry;
export {ActionRegistry, tiempoLimite} from './registry.js';
