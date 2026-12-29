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

function crearDescripcion(v) {
  const canal = v.channel && escapeMarkdown(v.channel).replace(/[[\]]/g, '\\$&');
  const enVivo = v.live_status === 'is_live';
  const datos = [
    enVivo && '🔴 En vivo',
    v.duration && `⏱️ ${leerDuracion(v.duration)}`,
    v.view_count != null && `👁️ ${conComas(v.view_count)} vistas`,
    enVivo && v.concurrent_view_count != null && `👁️ ${conComas(v.concurrent_view_count)} viendo`,
    // Discord convierte esto en "hace 2 años". YouTube no da la fecha exacta en las búsquedas
    v.live_status === 'is_upcoming' && v.release_timestamp ? `📅 Empieza <t:${v.release_timestamp}:R>`
      : v.timestamp && `📅 <t:${Math.floor(v.timestamp)}:R>`,
  ].filter(Boolean);

  return [
    canal && `Subido por ${v.channel_url ? `[${canal}](${v.channel_url})` : canal}`,
    datos.join(' · '),
    v.description && `> ${escapeMarkdown(v.description.slice(0, 500)).replace(/\s*\n\s*/g, '\n> ')}`,
  ].filter(Boolean).join('\n');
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

    const crearEmbed = (pagina) => {
      const v = videos[pagina];
      const miniatura = v.thumbnails?.at(-1)?.url ?? `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
      return {
        author: { name: `🔎 ${texto}` },
        title: v.title?.slice(0, 256) || 'Sin título',
        url: v.url,
        color: 0xff0000,
        description: crearDescripcion(v),
        image: { url: miniatura },
        footer: { text: `${pagina + 1} de ${videos.length} · YouTube` },
      };
    };

    // Un embed hecho por un bot no puede llevar video. Con el enlace como texto,
    // Discord pone su propio reproductor
    const play = { texto: '▶️ Play', alPulsar: (boton, pagina) => boton.reply(videos[pagina].url) };

    await mostrarPaginas(i, { total: videos.length, crearEmbed, nombre: 'video', titulo: 'Ir a un video', extra: play });
  },
};
