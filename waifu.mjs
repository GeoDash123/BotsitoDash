import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as esperar } from 'node:timers/promises';
import { ButtonStyle, ComponentType } from 'discord.js';

const ESPERA = 10_000;
const INTENTOS = 5; // un canal puede cerrar o cambiar de nombre
const SIN_REPETIR = 50; // cuántas de las últimas no vuelven a salir
const ENTRE_CAMBIOS = 1_000; // entre cada actualización del contador

// Twitch no dice si un canal es de hombre o mujer, así que las dos listas se armaron aparte y vienen en un archivo.
// "streamers" son nombres de canales de Twitch, todos de habla hispana. "anime" son las favoritas de AniList.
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
// 👍 y 👎 se pueden repetir, así que se guarda el total. De ❓ se guarda quién lo pulsó, porque cuenta una vez por persona:
// { "t-rivers_gg": { "si": 12, "no": 3, "nose": ["idA"] } }
const archivos = new Map();

// Antes se guardaba un voto por persona: { "idA": "si", "idB": "no" }
function actualizarFormato(guardado) {
  if (Array.isArray(guardado.nose)) return guardado;
  const personas = Object.entries(guardado);
  const total = (voto) => personas.filter(([, suyo]) => suyo === voto).length;
  return { si: total('si'), no: total('no'), nose: personas.filter(([, suyo]) => suyo === 'nose').map(([id]) => id) };
}

function cargar(botId) {
  if (archivos.has(botId)) return archivos.get(botId);

  const ruta = new URL(`./waifu-${botId}.json`, import.meta.url);
  let votos = {};
  try {
    votos = JSON.parse(readFileSync(ruta, 'utf8'));
    for (const clave of Object.keys(votos)) votos[clave] = actualizarFormato(votos[clave]);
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
  const { si, no, nose } = cargar(botId).votos[clave] ?? { si: 0, no: 0, nose: [] };
  return { si, no, nose: nose.length };
}

// 👍 y 👎 suman uno cada vez. Repetir ❓ lo quita
function votar(botId, clave, usuario, voto) {
  const { ruta, votos } = cargar(botId);
  const suyos = votos[clave] ??= { si: 0, no: 0, nose: [] };
  if (voto !== 'nose') suyos[voto]++;
  else if (suyos.nose.includes(usuario)) suyos.nose = suyos.nose.filter((id) => id !== usuario);
  else suyos.nose.push(usuario);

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

const crearBotones = (clave) => [{
  type: ComponentType.ActionRow,
  components: [
    ['si', '👍', ButtonStyle.Success],
    ['no', '👎', ButtonStyle.Danger],
    ['nose', '❓', ButtonStyle.Secondary],
  ].map(([voto, emoji, style]) => ({ type: ComponentType.Button, customId: `waifu:${voto}:${clave}`, emoji: { name: emoji }, style })),
}];

// Si pulsan muy rápido, Discord no deja editar el mensaje por cada voto. Los votos se guardan al momento
// y el contador se actualiza como mucho una vez por segundo, siempre con el total más nuevo
const pendientes = new Map(); // id del mensaje: último botón pulsado, o null si ya está al día

async function actualizarContador(boton, clave) {
  const { id, embeds } = boton.message;
  const ocupado = pendientes.has(id);
  pendientes.set(id, boton);
  if (ocupado) return;

  try {
    while (pendientes.get(id)) {
      const ultimo = pendientes.get(id);
      pendientes.set(id, null);
      const resultado = crearResultado(contar(boton.client.user.id, clave));
      const embed = embeds[0]?.toJSON();
      try {
        await ultimo.editReply({
          embeds: embed ? [{ ...embed, description: resultado }] : [],
          components: crearBotones(clave), // los mensajes viejos pueden tener otros botones
        });
      } catch (error) {
        console.error('No pude actualizar el contador de /waifu:', error); // los votos ya están guardados
      }
      await esperar(ENTRE_CAMBIOS);
    }
  } finally {
    pendientes.delete(id);
  }
}

export default {
  name: 'waifu',
  description: 'Manda una streamer o una waifu de anime al azar para votar',
  ejecutar: async (i) => {
    await i.deferReply();
    const waifu = await elegir();
    if (!waifu) return i.editReply('No pude conseguir una waifu, intenta de nuevo.');

    return i.editReply({
      embeds: [{
        title: waifu.nombre,
        url: waifu.enlace,
        description: crearResultado(contar(i.client.user.id, waifu.clave)),
        color: waifu.color,
        image: { url: waifu.imagen },
        footer: { text: waifu.detalle },
      }],
      components: crearBotones(waifu.clave),
    });
  },
  // Lo que hace falta va en el botón, así los mensajes viejos siguen sirviendo aunque se reinicie el bot
  alPulsar: async (boton) => {
    const [, voto, clave] = boton.customId.split(':');
    votar(boton.client.user.id, clave, boton.user.id, voto);
    await boton.deferUpdate();
    await actualizarContador(boton, clave);
  },
};
