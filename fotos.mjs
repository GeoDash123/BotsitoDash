import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { apisConClave, buscar, elegirImagen } from './img.mjs';

const DURACION = 30 * 24 * 60 * 60_000; // se vuelve a buscar cada mes, para no gastar las búsquedas de Google
const MAX_FOTOS = 5; // de cada una, para que no salga siempre la misma
const TAMANO_MINIMO = 300;
const NOMBRE_CORTO = 7; // "Espe" o "Abby" también son otras personas

// Miniaturas de videos, dibujos de fans y páginas que no publican fotos suyas
const SITIOS_MALOS = /(^|\.)(youtube|ytimg|twitch|twitchtracker|streamscharts|fandom|deviantart|pixiv|pinterest|redbubble|reddit|onlyfans|fansly)\./i;
const TITULOS_MALOS = /onlyfans|fansly|filtrad|leak|desnud|nude|naked|porn|xxx|nsfw|\bpack\b|\bhot\b|sexy|deepfake|\bia\b|\bai\b|fan ?art|dibujo|drawing|logo|emote/i;

// ───── Revisar que sea ella ─────

const limpiar = (texto) => texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const juntar = (texto) => limpiar(texto).replace(/[^a-z0-9]/g, '');

// Busca el nombre completo aunque esté separado: "Ari Gameplays" vale para "arigameplays", pero "especial" no vale para "espe"
function nombra(texto, clave) {
  const palabras = limpiar(texto).split(/[^a-z0-9_.]+/).map(juntar).filter(Boolean);
  return palabras.some((_, n) => {
    let unidas = '';
    for (let m = n; m < palabras.length && unidas.length < clave.length; m++) unidas += palabras[m];
    return unidas === clave;
  });
}

// Los nombres cortos solo se usan si no tiene uno largo
function crearClaves(nombres) {
  const claves = [...new Set(nombres.map(juntar).filter(Boolean))];
  const largas = claves.filter((clave) => clave.length >= NOMBRE_CORTO);
  return largas.length ? largas : claves;
}

// No se mira la cara: se confía en la página, que debe nombrarla en el título o en el enlace
function esSuya(resultado, claves) {
  const titulo = resultado.title ?? '';
  let pagina;
  let texto;
  try {
    pagina = new URL(resultado.link);
    texto = `${titulo} ${decodeURI(pagina.pathname)}`;
  } catch {
    return false; // enlace mal escrito
  }
  if (SITIOS_MALOS.test(pagina.hostname) || TITULOS_MALOS.test(texto)) return false;
  return claves.some((clave) => nombra(texto, clave)
    && (clave.length >= NOMBRE_CORTO || /twitch|streamer|youtuber|creadora/i.test(titulo)));
}

const ancho = (r) => r.original_width ?? r.imageWidth ?? 0;
const alto = (r) => r.original_height ?? r.imageHeight ?? 0;

// Primero las de Instagram y luego las verticales, que suelen ser selfies o de cuerpo completo
const puntos = (r) => (/(^|\.)instagram\.com$/i.test(new URL(r.link).hostname) ? 2 : 0) + (alto(r) > ancho(r) ? 1 : 0);

// ───── Guardar lo encontrado ─────

// { "rivers_gg": { "fecha": 1767225600000, "fotos": [{ "original": "...", "thumbnail": "..." }] } }
const archivos = new Map();

function cargar(botId) {
  if (archivos.has(botId)) return archivos.get(botId);
  const ruta = new URL(`./waifu-fotos-${botId}.json`, import.meta.url);
  let guardadas = {};
  try {
    guardadas = JSON.parse(readFileSync(ruta, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('No pude leer las fotos guardadas, se buscan otra vez:', error);
  }
  const archivo = { ruta, guardadas };
  archivos.set(botId, archivo);
  return archivo;
}

function guardar({ ruta, guardadas }) {
  const temporal = new URL(`${ruta.href}.tmp`);
  writeFileSync(temporal, JSON.stringify(guardadas, null, 2));
  renameSync(temporal, ruta);
}

// Devuelve el enlace de una foto de la streamer, o null si no hay ninguna confirmada. Falla si no se puede buscar
export async function buscarFoto({ canal, nombre, alias = [] }, botId) {
  const archivo = cargar(botId);
  let suyas = archivo.guardadas[canal];

  if (!suyas || Date.now() - suyas.fecha > DURACION) {
    if (!apisConClave().length) throw new Error('falta SERPAPI_KEY o SERPER_KEY en el .env');
    const resultados = await buscar(`"${alias.at(-1) ?? nombre}" streamer selfie instagram`);
    if (resultados) {
      const claves = crearClaves([canal, nombre, ...alias]);
      const fotos = resultados
        .filter((r) => esSuya(r, claves) && (!ancho(r) || Math.min(ancho(r), alto(r)) >= TAMANO_MINIMO))
        .sort((a, b) => puntos(b) - puntos(a))
        .slice(0, MAX_FOTOS)
        .map(({ original, thumbnail }) => ({ original, thumbnail }));
      suyas = { fecha: Date.now(), fotos };
      archivo.guardadas[canal] = suyas;
      guardar(archivo);
    } else if (!suyas) {
      throw new Error('Google no respondió o se acabaron las búsquedas');
    }
  }

  const foto = suyas.fotos[Math.floor(Math.random() * suyas.fotos.length)];
  return foto ? elegirImagen(foto) : null;
}
