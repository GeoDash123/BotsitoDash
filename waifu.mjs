import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { ButtonStyle, ComponentType } from 'discord.js';

const ESPERA = 10_000;
const INTENTOS = 5; // un canal puede cerrar o cambiar de nombre
const SIN_REPETIR = 50; // cuántas de las últimas no vuelven a salir

// Twitch no dice si un canal es de hombre o mujer, así que las dos listas se armaron aparte y vienen en un archivo.
// "streamers" son nombres de canales de Twitch, casi todos sacados de Wikidata. "anime" son las favoritas de AniList.
// Solo van streamers mayores de edad y personajes que tienen 18 años o más en su ficha
const { streamers: STREAMERS, anime: PERSONAJES } = JSON.parse(readFileSync(new URL('./recursos/waifus.json', import.meta.url), 'utf8'));

const alAzar = (lista) => lista[Math.floor(Math.random() * lista.length)];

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

const crearPersonaje = ({ id, nombre, anime, imagen }) => ({
  clave: `a-${id}`,
  nombre,
  enlace: `https://anilist.co/character/${id}`,
  imagen,
  detalle: anime,
  color: 0xff7eb6,
});

// ───── Elegir una ─────

const recientes = [];

const TIPOS = {
  streamer: () => buscarStreamer(alAzar(STREAMERS.filter((canal) => !recientes.includes(`t-${canal}`)))),
  anime: () => crearPersonaje(alAzar(PERSONAJES.filter(({ id }) => !recientes.includes(`a-${id}`)))),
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
      console.error('No pude conseguir una streamer:', error);
      tipo = 'anime'; // las de anime no dependen de ninguna API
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
  const cuenta = { si: 0, no: 0, nose: 0 };
  for (const voto of Object.values(cargar(botId).votos[clave] ?? {})) cuenta[voto]++;
  return cuenta;
}

// Un voto por persona. Pulsar otro botón lo cambia y repetir el mismo lo quita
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

// Los ❓ son de quienes no la conocen y no cambian si gana o pierde
function crearResultado({ si, no, nose }) {
  if (!si && !no && !nose) return '🗳️ Nadie ha votado todavía';
  let estado = '🤝 **Van empatados**';
  if (si > no) estado = '🏆 **Va ganando**';
  else if (si < no) estado = '💀 **Va perdiendo**';
  else if (!si) estado = '❓ **Nadie la conoce**';
  return `${estado} · 👍 ${si} · 👎 ${no} · ❓ ${nose}`;
}

const crearBotones = (clave, cuenta) => [{
  type: ComponentType.ActionRow,
  components: [
    ['si', '👍', 'Sí', ButtonStyle.Success],
    ['no', '👎', 'No', ButtonStyle.Danger],
    ['nose', '❓', 'No la conozco', ButtonStyle.Secondary],
  ].map(([voto, emoji, texto, style]) => (
    { type: ComponentType.Button, customId: `waifu:${voto}:${clave}`, label: `${texto} · ${cuenta[voto]}`, emoji: { name: emoji }, style }
  )),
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
