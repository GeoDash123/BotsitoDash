import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApplicationCommandOptionType } from 'discord.js';
import { PREFIJO } from './prefijo.mjs';

const run = promisify(execFile);
const LIMITE = 19 * 1024 * 1024;
const SITIOS = ['youtube.com', 'youtu.be', 'tiktok.com', 'facebook.com', 'fb.watch', 'instagram.com'];

export function permitido(texto) {
  try {
    const { protocol, hostname } = new URL(texto);
    return protocol === 'https:' &&
      SITIOS.some((s) => hostname === s || hostname.endsWith('.' + s));
  } catch {
    return false;
  }
}


async function descargar(i) {
  const url = i.options.getString('url');
  if (!permitido(url)) return i.reply('Solo acepto YouTube, TikTok, Facebook e Instagram.');

  await i.deferReply(); // descargar tarda más de 3 segundos
  const carpeta = await mkdtemp(path.join(tmpdir(), 'video-'));
  try {
    await run('yt-dlp', [
      '--no-playlist',
      '--match-filters', 'age_limit<?18 & duration<?600 & !is_live',
      '--max-filesize', '19M',
      '-S', 'res:480,vcodec:h264,acodec:aac',
      '--merge-output-format', 'mp4',
      '-o', path.join(carpeta, 'video.%(ext)s'),
      '--', url,
    ], { timeout: 120_000 });

    // Si el video o el audio pasa del límite, yt-dlp deja el otro suelto como
    // "video.f140.m4a"; el archivo completo siempre queda como "video.ext"
    const archivo = (await readdir(carpeta)).find((f) => /^video\.[^.]+$/.test(f));
    const ruta = archivo && path.join(carpeta, archivo);
    if (!ruta || (await stat(ruta)).size > LIMITE) {
      return await i.editReply('No se puede: es muy pesado, muy largo, en vivo o +18.');
    }
    await i.editReply({ files: [ruta] });
  } catch (error) {
    console.error(error);
    await i.editReply('No pude descargar ese video.');
  } finally {
    await rm(carpeta, { recursive: true, force: true });
  }
}

// Busca en el texto, en los cuadros (como los de .yt) y en los mensajes reenviados
function buscarEnlace(mensaje) {
  const enlaces = [mensaje, ...(mensaje.messageSnapshots?.values() ?? [])].flatMap((m) => [
    ...(m.content?.match(/https?:\/\/[^\s<>()|]+/gi) ?? []),
    ...(m.embeds ?? []).map((e) => e.url).filter(Boolean),
  ]);
  return enlaces.find(permitido) ?? enlaces[0]; // si ninguno sirve, descargar() avisa qué sitios acepta
}

// .dl enlace, o .dl respondiendo a un mensaje que tenga el enlace
async function descargarConPrefijo(i, texto, mensaje) {
  let url = texto.replace(/^<(https?:\/\/\S+)>$/, '$1'); // <enlace> evita la vista previa en Discord
  if (!url && mensaje.reference) {
    const respondido = await mensaje.fetchReference().catch(() => null); // pudo haberse borrado
    url = respondido && buscarEnlace(respondido);
    if (!url) return i.reply('No encontré ningún enlace en ese mensaje.');
  }
  if (!url) return i.reply(`Falta el enlace. Usa \`${PREFIJO}${i.commandName} [url]\`, o responde con \`${PREFIJO}${i.commandName}\` a un mensaje que lo tenga.`);
  i.valores.url = url;
  return descargar(i);
}

export default {
  name: 'descargar',
  description: 'Descarga un video corto',
  options: [{
    name: 'url',
    description: 'Enlace del video',
    type: ApplicationCommandOptionType.String,
    required: true,
  }],
  ejecutar: descargar,
  ejecutarConPrefijo: descargarConPrefijo,
};
