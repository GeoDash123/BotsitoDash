import { readFileSync, renameSync, writeFileSync } from 'node:fs';

const MAX_LISTA = 20;

// Cada bot tiene su archivo, así los duelos del bot de test no se mezclan con los del principal.
// Guarda un marcador por pareja: { "idA-idB": { "idA": 2, "idB": 1, "empates": 0 } }
const archivos = new Map();

function cargar(botId) {
  if (archivos.has(botId)) return archivos.get(botId);

  const ruta = new URL(`./historial-${botId}.json`, import.meta.url);
  let duelos = {};
  try {
    duelos = JSON.parse(readFileSync(ruta, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') { // ENOENT: todavía no hay historial
      console.error('No pude leer el historial de duelos:', error);
      // Se aparta el archivo dañado para no perderlo al guardar uno nuevo
      if (error instanceof SyntaxError) renameSync(ruta, new URL(`${ruta.href}.roto-${Date.now()}`));
      else throw error;
    }
  }

  const archivo = { ruta, duelos };
  archivos.set(botId, archivo);
  return archivo;
}

const crearClave = (a, b) => [a, b].sort().join('-');

// Marcador entre dos personas, o null si nunca han terminado un duelo
export function verMarcador(botId, a, b) {
  return cargar(botId).duelos[crearClave(a, b)] ?? null;
}

// "ganador" es el id de quien ganó, o null si empataron
export function guardarDuelo(botId, a, b, ganador) {
  const { ruta, duelos } = cargar(botId);
  const marcador = duelos[crearClave(a, b)] ??= { [a]: 0, [b]: 0, empates: 0 };
  marcador[ganador ?? 'empates']++;

  // Se escribe aparte y se cambia al final: si el bot se cierra a la mitad, no se daña el historial
  const temporal = new URL(`${ruta.href}.tmp`);
  writeFileSync(temporal, JSON.stringify(duelos, null, 2));
  renameSync(temporal, ruta);
}

function sumarTotales(botId) {
  const totales = {};
  for (const { empates, ...victorias } of Object.values(cargar(botId).duelos)) {
    const ids = Object.keys(victorias);
    ids.forEach((id, n) => {
      const total = totales[id] ??= { id, ganados: 0, perdidos: 0, empates: 0 };
      total.ganados += victorias[id];
      total.perdidos += victorias[ids[1 - n]];
      total.empates += empates;
    });
  }
  return Object.values(totales).sort((a, b) => b.ganados - a.ganados || a.perdidos - b.perdidos);
}

export default {
  name: 'historial',
  description: 'Muestra las victorias en duelos de todos',
  ejecutar: (i) => {
    const totales = sumarTotales(i.client.user.id).slice(0, MAX_LISTA);
    const lineas = totales.map(({ id, ganados, perdidos, empates }, n) => (
      `${['🥇', '🥈', '🥉'][n] ?? `**${n + 1}.**`} <@${id}> · ganados **${ganados}** · perdidos **${perdidos}** · empates **${empates}**`
    ));
    return i.reply({
      embeds: [{
        title: '🏆 Historial de duelos',
        description: lineas.join('\n') || 'Todavía no hay duelos. Reta a alguien con `/duelo`.',
        color: 0xfee75c,
      }],
    });
  },
};
