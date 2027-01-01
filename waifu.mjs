import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { ButtonStyle, ComponentType } from 'discord.js';

const ESPERA = 10_000;
const INTENTOS = 5; // un canal puede cerrar o cambiar de nombre
const SIN_REPETIR = 15; // cuántas de las últimas no vuelven a salir

const alAzar = (lista) => lista[Math.floor(Math.random() * lista.length)];

// ───── Streamers ─────

// Twitch no dice si un canal es de hombre o mujer, así que la lista se escribe a mano.
// Son nombres de canales de Twitch. Solo van streamers mayores de edad
const STREAMERS = [
  'rivers_gg', 'arigameplays', 'mayichi', 'cristinini', 'paracetamor', 'biyin_', 'lakshartnia', 'gemita',
  'nissaxter', 'staryuuki', 'missasinfonia', 'aroyitt', 'amablitz', 'pokimane', 'emiru', 'valkyrae',
  'qtcinderella', 'extraemily', 'cinna', 'jinnytty', 'lilypichu', 'fuslie', 'kyedae', '39daph', 'loeya',
  'itshafu', 'missmikkaa', 'sweet_anita',
];

async function buscarStreamer(canal) {
  const res = await fetch(`https://api.ivr.fi/v2/twitch/user?login=${canal}`, { signal: AbortSignal.timeout(ESPERA) });
  if (!res.ok) throw new Error(`La API de Twitch respondió ${res.status}`);
  const [datos] = await res.json();
  if (!datos?.logo || datos.banned) return null;
  return {
    clave: `t-${canal}`,
    nombre: datos.displayName,
    enlace: `https://www.twitch.tv/${canal}`,
    imagen: datos.logo,
    detalle: 'Streamer de Twitch',
    color: 0x9146ff,
  };
}

// ───── Anime ─────

const PAGINAS = 20; // de 50 personajes cada una, empezando por los favoritos de AniList
const POR_CONSULTA = 5; // AniList acepta varias páginas en una sola consulta
const PERSONAJES = `characters(sort: FAVOURITES_DESC) {
  id name { full } gender age siteUrl image { large }
  media(perPage: 1, sort: POPULARITY_DESC) { nodes { isAdult title { romaji } } }
}`;

// La edad es texto, por ejemplo "19-21" o "23 (física), 77 (real)". Todos los números deben ser de adulta.
// Los de más de 99 suelen ser personajes de cientos de años que parecen niñas, así que tampoco salen
function esAdulta(edad) {
  const numeros = edad?.match(/\d+/g) ?? [];
  return numeros.length > 0 && numeros.every((n) => n >= 18 && n <= 99);
}

async function pedirPaginas(primera) {
  const partes = Array.from({ length: POR_CONSULTA }, (_, n) => `p${n}: Page(page: ${primera + n}, perPage: 50) { ${PERSONAJES} }`);
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: `{ ${partes.join('\n')} }` }),
    signal: AbortSignal.timeout(ESPERA),
  });
  if (!res.ok) throw new Error(`AniList respondió ${res.status}`);
  const { data } = await res.json();
  return Object.values(data).flatMap((pagina) => pagina.characters);
}

let personajes = null; // se piden una sola vez y se guardan hasta que se apague el bot

async function buscarPersonajes() {
  if (personajes) return personajes;
  const primeras = Array.from({ length: PAGINAS / POR_CONSULTA }, (_, n) => 1 + n * POR_CONSULTA);
  const todos = (await Promise.all(primeras.map(pedirPaginas))).flat();
  personajes = todos
    .filter((p) => p.gender === 'Female' && esAdulta(p.age) && p.image?.large && !p.media.nodes[0]?.isAdult)
    .map((p) => ({
      clave: `a-${p.id}`,
      nombre: p.name.full,
      enlace: p.siteUrl,
      imagen: p.image.large,
      detalle: p.media.nodes[0]?.title.romaji ?? 'Anime',
      color: 0xff7eb6,
    }));
  return personajes;
}

// ───── Elegir una ─────

const recientes = [];

const TIPOS = {
  streamer: () => {
    const libres = STREAMERS.filter((canal) => !recientes.includes(`t-${canal}`));
    return buscarStreamer(alAzar(libres));
  },
  anime: async () => {
    const libres = (await buscarPersonajes()).filter((p) => !recientes.includes(p.clave));
    return alAzar(libres);
  },
};

async function elegir() {
  let tipo = alAzar(Object.keys(TIPOS));
  for (let n = 0; n < INTENTOS; n++) {
    try {
      const waifu = await TIPOS[tipo]();
      if (waifu) {
        recientes.push(waifu.clave);
        if (recientes.length > SIN_REPETIR) recientes.shift();
        return waifu;
      }
    } catch (error) {
      console.error(`No pude conseguir una waifu (${tipo}):`, error);
      tipo = tipo === 'anime' ? 'streamer' : 'anime'; // si una API falla, se usa la otra
    }
  }
  return null;
}

// ───── Votos ─────

// Cada bot tiene su archivo, igual que el historial de duelos.
// Guarda el voto de cada persona: { "t-pokimane": { "idA": "si", "idB": "no" } }
const archivos = new Map();

function cargar(botId) {
  if (archivos.has(botId)) return archivos.get(botId);

  const ruta = new URL(`./waifu-${botId}.json`, import.meta.url);
  let votos = {};
  try {
    votos = JSON.parse(readFileSync(ruta, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') { // ENOENT: todavía no hay votos
      console.error('No pude leer los votos de /waifu:', error);
      // Se aparta el archivo dañado para no perderlo al guardar uno nuevo
      if (error instanceof SyntaxError) renameSync(ruta, new URL(`${ruta.href}.roto-${Date.now()}`));
      else throw error;
    }
  }

  const archivo = { ruta, votos };
  archivos.set(botId, archivo);
  return archivo;
}

function contar(botId, clave) {
  const votos = Object.values(cargar(botId).votos[clave] ?? {});
  const si = votos.filter((voto) => voto === 'si').length;
  return { si, no: votos.length - si };
}

// Un voto por persona. Pulsar el otro botón lo cambia y repetir el mismo lo quita
function votar(botId, clave, usuario, voto) {
  const { ruta, votos } = cargar(botId);
  const suyos = votos[clave] ??= {};
  if (suyos[usuario] === voto) delete suyos[usuario];
  else suyos[usuario] = voto;

  const temporal = new URL(`${ruta.href}.tmp`);
  writeFileSync(temporal, JSON.stringify(votos, null, 2));
  renameSync(temporal, ruta);
}

// ───── Mensaje ─────

function crearResultado({ si, no }) {
  if (!si && !no) return '🗳️ Nadie ha votado todavía';
  const estado = si > no ? '🏆 **Va ganando**' : si < no ? '💀 **Va perdiendo**' : '🤝 **Van empatados**';
  return `${estado} · 👍 ${si} · 👎 ${no}`;
}

const crearBotones = (clave, { si, no }) => [{
  type: ComponentType.ActionRow,
  components: [
    { type: ComponentType.Button, customId: `waifu:si:${clave}`, label: `Sí · ${si}`, emoji: { name: '👍' }, style: ButtonStyle.Success },
    { type: ComponentType.Button, customId: `waifu:no:${clave}`, label: `No · ${no}`, emoji: { name: '👎' }, style: ButtonStyle.Danger },
  ],
}];

export default {
  name: 'waifu',
  description: 'Manda una streamer o una waifu de anime al azar para votar',
  ejecutar: async (i) => {
    await i.deferReply();
    const waifu = await elegir();
    if (!waifu) return i.editReply('No pude conseguir una waifu, intenta de nuevo.');

    const cuenta = contar(i.client.user.id, waifu.clave);
    return i.editReply({
      embeds: [{
        title: waifu.nombre,
        url: waifu.enlace,
        description: crearResultado(cuenta),
        color: waifu.color,
        image: { url: waifu.imagen },
        footer: { text: waifu.detalle },
      }],
      components: crearBotones(waifu.clave, cuenta),
    });
  },
  // Lo que hace falta va en el botón, así los mensajes viejos siguen sirviendo aunque se reinicie el bot
  alPulsar: async (boton) => {
    const [, voto, clave] = boton.customId.split(':');
    const botId = boton.client.user.id;
    votar(botId, clave, boton.user.id, voto);
    const cuenta = contar(botId, clave);
    const embed = boton.message.embeds[0]?.toJSON();
    await boton.update({
      embeds: embed ? [{ ...embed, description: crearResultado(cuenta) }] : [],
      components: crearBotones(clave, cuenta),
    });
  },
};
