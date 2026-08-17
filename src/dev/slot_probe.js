import registry from '../action/index.js';

/**
 * ARCHIVO DE PRUEBA — se borra cuando el core esté validado.
 *
 * Prueba el slot único y el catálogo contra un servidor real. Lo que un bot
 * falso no puede responder es si los plugins de mineflayer obedecen el corte.
 *
 * La señal de fallo es doble:
 *   - el mensaje "no soltó el slot en 10000ms" del ActionSlot, o
 *   - un desenganche alto en las pruebas 2 y 3 (la 1 mide de más, ver abajo).
 *
 * Uso: en nila.js, dentro del `once('spawn')`:
 *   runProbe(this.bot, this.slot, 'todas')
 */

// ── Ajustá esto a tu mundo ───────────────────────────────────────────────────
const PLAYER = 'Piero';   // un jugador que esté cerca del bot
const BLOCK = 'dirt';     // un bloque que haya alrededor
// ─────────────────────────────────────────────────────────────────────────────

const DESENGANCHE_OK_MS = 1500;

/** Corre una acción del catálogo por su nombre, validando los argumentos. */
function act(slot, name, args = {}, opts = {}) {
  const action = registry.get(name);
  if (!action) throw new Error(`no existe la acción '${name}'`);

  const check = registry.validate(name, args);
  if (!check.ok) throw new Error(`args inválidos: ${check.errors.join('; ')}`);
  for (const n of check.notes) console.log(`      ~ ${n}`);

  return slot.run(`test:${name}`, (bot) => action.execute(bot, check.args), {
    timeoutMs: opts.timeoutMs ?? action.timeoutMs,
  });
}

/**
 * Prueba UNA acción suelta con los argumentos que le pases. Para probar a
 * mano las que dependen del mundo (craftear, dormir, pescar, plantar).
 *
 *   await tryAction(this.bot, this.slot, 'craftItem', {itemName: 'stick'});
 */
export async function tryAction(bot, slot, name, args = {}) {
  console.log(`\n─── ${name}(${JSON.stringify(args)}) ───`);
  try {
    const r = await act(slot, name, args);
    console.log(`   status=${r.status}  reportable=${r.reportable}`);
    if (r.error) console.log(`   error: ${r.error}`);
    console.log(`   narración: ${r.narration || '(vacía)'}`);
    return r;
  } catch (err) {
    console.error(`   no llegó a ejecutarse: ${err.message}`);
    return null;
  }
}

export async function runProbe(bot, slot, which = 'todas') {
  console.log('\n══════════ PRUEBA DEL SLOT Y EL CATÁLOGO ══════════');
  console.log(`jugador=${PLAYER}  bloque=${BLOCK}  acciones=${registry.names().length}\n`);

  const probes = {
    0: ['contrato y validación (sin servidor)', () => contractProbe()],
    1: ['minar vs caminar', () => mineVsWalk(bot, slot)],
    2: ['seguir vs detener', () => followVsStop(bot, slot)],
    3: ['atacar vs detener', () => attackVsStop(bot, slot)],
    4: ['timeout', () => timeoutProbe(bot, slot)],
  };

  const toRun = which === 'todas' ? Object.keys(probes) : [String(which)];

  for (const key of toRun) {
    const entry = probes[key];
    if (!entry) {
      console.log(`(no existe la prueba ${key})`);
      continue;
    }
    const [name, fn] = entry;
    console.log(`\n─── ${key}. ${name} ───`);
    try {
      await fn();
    } catch (err) {
      console.error(`   ERROR inesperado en la prueba: ${err.message}`);
    }
    await sleep(2000);
  }

  console.log('\n══════════ FIN ══════════');
  console.log('Revisá: ningún "no soltó el slot", y desenganche por debajo de');
  console.log(`${DESENGANCHE_OK_MS}ms en las pruebas 2 y 3.\n`);
}

// ── 0. El contrato: validación y docs ────────────────────────────────────────
// No toca el mundo. Verifica que el registro rechaza lo que tiene que
// rechazar y corrige lo que tiene que corregir.
function contractProbe() {
  const casos = [
    ['mineBlock', {blockType: 'dirt', count: 2}, 'válido'],
    ['mineBlock', {blockType: 'bloque_inventado'}, 'debe rechazar: bloque inexistente'],
    ['mineBlock', {blockType: 'dirt', count: 999}, 'debe ajustar count al máximo'],
    ['mineBlock', {}, 'debe rechazar: falta blockType'],
    ['goToPlayer', {playerName: PLAYER}, 'válido, distance por defecto'],
    ['chat', {message: 'hola', color: 'rojo'}, 'debe ignorar el arg inventado'],
  ];

  for (const [name, args, esperado] of casos) {
    const r = registry.validate(name, args);
    const detalle = r.ok
      ? `ok  args=${JSON.stringify(r.args)}`
      : `rechazado: ${r.errors.join('; ')}`;
    console.log(`   ${name}(${JSON.stringify(args)})`);
    console.log(`      → ${detalle}`);
    if (r.notes.length) console.log(`      notas: ${r.notes.join(' | ')}`);
    console.log(`      esperado: ${esperado}`);
  }

  console.log('\n   ── Docs generadas para el prompt (primeras líneas) ──');
  console.log(registry.docs().split('\n').slice(0, 8).map(l => `   ${l}`).join('\n'));
}

// ── 1. Minar interrumpido por caminar ────────────────────────────────────────
// NOTA: acá el "desenganche" incluye lo que tarda goToPlayer en caminar de
// verdad, porque se espera a que terminen las dos. El desenganche real se
// mide en las pruebas 2 y 3, donde la acción nueva es instantánea.
async function mineVsWalk(bot, slot) {
  const larga = act(slot, 'mineBlock', {blockType: BLOCK, count: 4});

  await sleep(2500);
  console.log('   → disparando goToPlayer para interrumpir el minado');
  const t0 = Date.now();

  const corta = act(slot, 'goToPlayer', {playerName: PLAYER});

  const [r1, r2] = await Promise.all([larga, corta]);
  report(r1, r2, t0, {mideDesenganche: false});
}

// ── 2. Seguir interrumpido por detenerse ─────────────────────────────────────
// followPlayer ahora sostiene el slot con un bucle, así que hay algo real que
// interrumpir (antes fijaba el goal y retornaba al instante).
async function followVsStop(bot, slot) {
  const larga = act(slot, 'followPlayer', {playerName: PLAYER});

  await sleep(2500);
  console.log('   → disparando stopMoving');
  const t0 = Date.now();

  const corta = act(slot, 'stopMoving');

  const [r1, r2] = await Promise.all([larga, corta]);
  report(r1, r2, t0);
  console.log(`      goal del pathfinder tras cortar: ${bot.pathfinder.goal ? 'SIGUE PUESTO ✗' : 'limpio ✓'}`);
}

// ── 3. Atacar interrumpido ───────────────────────────────────────────────────
async function attackVsStop(bot, slot) {
  const larga = act(slot, 'attackPlayer', {playerName: PLAYER, seconds: 12});

  await sleep(2500);
  console.log('   → disparando stopMoving');
  const t0 = Date.now();

  const corta = act(slot, 'stopMoving');

  const [r1, r2] = await Promise.all([larga, corta]);
  report(r1, r2, t0);
  console.log(`      target de pvp tras cortar: ${bot.pvp?.target ? 'SIGUE ATACANDO ✗' : 'limpio ✓'}`);
}

// ── 4. Timeout ───────────────────────────────────────────────────────────────
async function timeoutProbe(bot, slot) {
  const t0 = Date.now();
  const r = await act(slot, 'mineBlock', {blockType: BLOCK, count: 4}, {timeoutMs: 3000});

  const total = Date.now() - t0;
  console.log(`   status=${r.status}  reportable=${r.reportable}  total=${total}ms`);
  console.log(`   narración: ${r.narration || '(vacía)'}`);
  console.log(
    r.status === 'timeout' && total < 3000 + DESENGANCHE_OK_MS
      ? '   ✓ cortó por timeout a tiempo'
      : '   ✗ esperado status=timeout en ~3000ms',
  );
}

// ── Reporte ──────────────────────────────────────────────────────────────────

function report(larga, corta, t0, {mideDesenganche = true} = {}) {
  const transcurrido = Date.now() - t0;

  console.log(`   interrumpida : status=${larga.status}  reportable=${larga.reportable}`);
  if (larga.error) console.log(`                  error=${larga.error}`);
  if (larga.narration) console.log(`                  narración="${larga.narration}"`);
  console.log(`   nueva        : status=${corta.status}`);
  if (corta.error) console.log(`                  error=${corta.error}`);
  if (corta.narration) console.log(`                  narración="${corta.narration}"`);
  console.log(`   transcurrido : ${transcurrido}ms${mideDesenganche ? '' : ' (incluye lo que tardó la acción nueva)'}`);

  const checks = [
    [larga.status === 'interrupted', 'la acción larga quedó como interrupted'],
    [larga.reportable === false, 'interrumpida NO es reportable (invariante 4)'],
  ];
  if (mideDesenganche) {
    checks.push([transcurrido < DESENGANCHE_OK_MS, `desenganche < ${DESENGANCHE_OK_MS}ms`]);
  }

  for (const [ok, texto] of checks) {
    console.log(`   ${ok ? '✓' : '✗'} ${texto}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
