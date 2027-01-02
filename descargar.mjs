import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApplicationCommandOptionType, MessageFlags } from 'discord.js';
import { MENSAJES_ATRAS, PREFIJO, buscarEnChat } from './prefijo.mjs';
import { MAX_MINUTOS, explicarError, explicarRechazo } from './motivos.mjs';

const run = promisify(execFile);
const LIMITE = 19 * 1024 * 1024;
const SITIOS = [
  'youtube.com', 'youtu.be', 'tiktok.com', 'facebook.com', 'fb.watch',
  'instagram.com', 'kkinstagram.com', 'twitter.com', 'x.com',
];
export const NOMBRES_DE_SITIOS = 'YouTube, TikTok, Facebook, Instagram y Twitter (X)';

export function permitido(texto) {
  try {
    const { protocol, hostname } = new URL(texto);
    return protocol === 'https:' &&
      SITIOS.some((s) => hostname === s || hostname.endsWith('.' + s));
  } catch {
    return false;
  }
}

// kkinstagram solo cambia el dominio para que Discord muestre el video. yt-dlp necesita el enlace original
function ponerOriginal(enlace) {
  return enlace.replace(/^https:\/\/(?:[\w-]+\.)*kkinstagram\.com(?=[/?#]|$)/i, 'https://www.instagram.com');
}

async function descargar(i, url) {
  if (!permitido(url)) return i.reply(`Solo acepto ${NOMBRES_DE_SITIOS}.`);

  await i.deferReply(); // descargar tarda más de 3 segundos
  const carpeta = await mkdtemp(path.join(tmpdir(), 'video-'));
  try {
    const { ruta, motivo } = await bajar(url, carpeta);
    if (motivo) return await i.editReply(motivo);
    try {
      await i.editReply({ files: [ruta] });
    } catch (error) {
      console.error('No pude subir el video:', error);
      await i.editReply('Descargué el video, pero Discord no me dejó subirlo.');
    }
  } finally {
    await rm(carpeta, { recursive: true, force: true });
  }
}

// Devuelve { ruta } con el video, o { motivo } si no se pudo
async function bajar(url, carpeta) {
  const datos = path.join(carpeta, 'datos.json');
  let salida;
  try {
    salida = await run('yt-dlp', [
      '--no-playlist',
      // Se guarda antes del filtro, para saber por cuál condición no pasó
      '--print-to-file', 'pre_process:%(.{age_limit,duration,is_live,live_status})j', datos,
      '--match-filters', `age_limit<?18 & duration<?${MAX_MINUTOS * 60} & !is_live`,
      '--max-filesize', '19M',
      '-S', 'res:480,vcodec:h264,acodec:aac',
      '--merge-output-format', 'mp4',
      '-o', path.join(carpeta, 'video.%(ext)s'),
      '--', url,
    ], { timeout: 120_000 });
  } catch (error) {
    console.error(error);
    return { motivo: explicarError(error) };
  }

  // Si el video o el audio pasa del límite, yt-dlp deja el otro suelto como
  // "video.f140.m4a"; el archivo completo siempre queda como "video.ext"
  const archivo = (await readdir(carpeta)).find((f) => /^video\.[^.]+$/.test(f));
  const ruta = archivo && path.join(carpeta, archivo);
  const pesado = ruta ? (await stat(ruta)).size > LIMITE : salida.stdout.includes('larger than max-filesize');
  if (ruta && !pesado) return { ruta };
  return { motivo: explicarRechazo(await readFile(datos, 'utf8').catch(() => ''), pesado) };
}

// Busca en el texto, en los cuadros (como los de .yt) y en los mensajes reenviados
function buscarEnlace(mensaje) {
  const enlaces = sacarEnlaces(mensaje);
  return enlaces.find(permitido) ?? enlaces[0]; // si ninguno sirve, el comando avisa qué sitios acepta
}

function sacarEnlaces(mensaje) {
  return [mensaje, ...(mensaje.messageSnapshots?.values() ?? [])].flatMap((m) => [
    ...(m.content?.match(/https?:\/\/[^\s<>()|]+/gi) ?? []),
    ...(m.embeds ?? []).map((e) => e.url).filter(Boolean),
  ]);
}

// Crea las dos formas de usar un comando que recibe un enlace. Sin enlace usa el del mensaje al que
// respondes y, si no respondes a nada, el último del canal que se pueda descargar
export function conEnlace(accionOriginal) {
  const accion = (i, url) => accionOriginal(i, ponerOriginal(url));
  const usarElUltimo = async (i, antesDe) => {
    const url = await buscarEnChat(i.channel, (m) => sacarEnlaces(m).find(permitido), antesDe);
    if (url) return accion(i, url);
    return i.reply({
      content: `No encontré ningún enlace en los últimos ${MENSAJES_ATRAS} mensajes. Usa \`${PREFIJO}${i.commandName} [url]\`, o responde con \`${PREFIJO}${i.commandName}\` a un mensaje que lo tenga.`,
      flags: MessageFlags.Ephemeral,
    });
  };

  return {
    ejecutar: (i) => {
      const url = i.options.getString('url');
      return url ? accion(i, url) : usarElUltimo(i);
    },
    ejecutarConPrefijo: async (i, texto, mensaje) => {
      const escrito = texto.replace(/^<(https?:\/\/\S+)>$/, '$1'); // <enlace> evita la vista previa en Discord
      if (escrito) return accion(i, escrito);
      if (!mensaje.reference) return usarElUltimo(i, mensaje.id);

      const respondido = await mensaje.fetchReference().catch(() => null); // pudo haberse borrado
      const url = respondido && buscarEnlace(respondido);
      return url ? accion(i, url) : i.reply('No encontré ningún enlace en ese mensaje.');
    },
  };
}

export const opcionEnlace = {
  name: 'url',
  description: 'Enlace del video. Vacío usa el último del chat',
  type: ApplicationCommandOptionType.String,
};

export default {
  name: 'descargar',
  description: 'Descarga un video corto',
  options: [opcionEnlace],
  ...conEnlace(descargar),
};
