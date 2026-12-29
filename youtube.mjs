import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ApplicationCommandOptionType, escapeMarkdown } from 'discord.js';
import { mostrarPaginas } from './paginas.mjs';

const run = promisify(execFile);
const CANTIDAD = 15;

const conComas = (numero) => numero.toLocaleString('es-MX');

async function buscar(texto) {
  const { stdout } = await run('yt-dlp', [
    '--flat-playlist', // solo lee la lista de resultados, sin abrir cada video
    '--extractor-args', 'youtubetab:approximate_date', // sin esto no viene la fecha
    '-J',
    '--', `ytsearch${CANTIDAD}:${texto}`,
  ], { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 });
  return (JSON.parse(stdout).entries ?? []).filter((v) => v?.id && v.url);
}

// 3725 segundos se muestra como 1:02:05
function leerDuracion(segundos) {
  const dos = (n) => String(n).padStart(2, '0');
  const total = Math.round(segundos);
  const horas = Math.floor(total / 3600);
  const minutos = Math.floor(total / 60) % 60;
  return horas ? `${horas}:${dos(minutos)}:${dos(total % 60)}` : `${minutos}:${dos(total % 60)}`;
}

function crearDatos(v) {
  const enVivo = v.live_status === 'is_live';
  return [
    v.channel && `**${escapeMarkdown(v.channel)}**`,
    enVivo && '🔴 En vivo',
    v.duration && `⏱️ ${leerDuracion(v.duration)}`,
    v.view_count != null && `👁️ ${conComas(v.view_count)} vistas`,
    enVivo && v.concurrent_view_count != null && `👁️ ${conComas(v.concurrent_view_count)} viendo`,
    // Discord convierte esto en "hace 2 años". YouTube no da la fecha exacta en las búsquedas
    v.live_status === 'is_upcoming' && v.release_timestamp ? `📅 Empieza <t:${v.release_timestamp}:R>`
      : v.timestamp && `📅 <t:${Math.floor(v.timestamp)}:R>`,
  ].filter(Boolean).join(' · ');
}

export default {
  name: 'yt',
  description: 'Busca videos en YouTube',
  options: [{
    name: 'texto',
    description: 'Lo que quieres buscar',
    type: ApplicationCommandOptionType.String,
    required: true,
    maxLength: 200,
  }],
  ejecutar: async (i) => {
    const texto = i.options.getString('texto');
    await i.deferReply();

    let videos;
    try {
      videos = await buscar(texto);
    } catch (error) {
      console.error('Error al buscar en YouTube:', error.stderr || error);
      return i.editReply('No pude buscar en YouTube, intenta más tarde.');
    }
    if (!videos.length) return i.editReply('No encontré videos de eso.');

    // Un embed hecho por un bot no puede llevar video. Con el enlace como texto,
    // Discord pone su propio reproductor
    const crearPagina = (pagina) => {
      const v = videos[pagina];
      return {
        content: `${crearDatos(v)}\n-# ${pagina + 1} de ${videos.length}\n${v.url}`,
        allowedMentions: { parse: [] }, // el nombre de un canal puede traer @everyone
      };
    };

    await mostrarPaginas(i, { total: videos.length, crearPagina, nombre: 'video', titulo: 'Ir a un video' });
  },
};
