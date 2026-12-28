import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, stat, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApplicationCommandOptionType } from 'discord.js';
import { permitido } from './descargar.mjs';

const run = promisify(execFile);

export default {
  name: 'audio',
  description: 'Extrae el audio de un video',
  options: [{
    name: 'url',
    description: 'Enlace del video',
    type: ApplicationCommandOptionType.String,
    required: true,
  }],
  ejecutar: async (i) => {
    const url = i.options.getString('url');
    if (!permitido(url)) return i.reply('Ese sitio no está permitido.');

    await i.deferReply();
    const carpeta = await mkdtemp(path.join(tmpdir(), 'audio-'));
    try {
      await run('yt-dlp', [
        '--no-playlist',
        '--match-filters', 'age_limit<?18 & duration<?600 & !is_live',
        '--max-filesize', '100M',
        '-f', 'ba/b', // solo audio, si el sitio lo ofrece aparte
        '-x', '--audio-format', 'mp3', '--audio-quality', '128K',
        '--restrict-filenames', // quita espacios y caracteres raros
        '-o', path.join(carpeta, '%(uploader,channel|cuenta).30B_-_%(title|audio).60B.%(ext)s'),
        '--', url,
      ], { timeout: 120_000 });

      const archivo = (await readdir(carpeta)).find((f) => f.endsWith('.mp3'));
        const ruta = archivo && path.join(carpeta, archivo);
        const info = ruta ? await stat(ruta) : null;
      if (!info || info.size > 19 * 1024 * 1024) {
        return await i.editReply('No se puede: es muy pesado, muy largo, en vivo o +18.');
      }
      let final = ruta;
      if (i.commandName === 'saturar') {
        final = path.join(carpeta, `SATURADO_${archivo}`);
        await run('ffmpeg', [
          '-i', ruta,
          '-af', 'volume=30dB,aformat=sample_fmts=s16', // el recorte es lo que satura
          '-b:a', '128k',
          final,
        ], { timeout: 60_000 });
      }
      await i.editReply({ files: [final] });
    } catch (error) {
      console.error(error.stderr || error);
      await i.editReply('No pude extraer el audio.');
    } finally {
      await rm(carpeta, { recursive: true, force: true });
    }
  },
};