import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { ApplicationCommandOptionType, MessageFlags } from 'discord.js';
import { Aviso, EFECTOS, GRUPOS } from './efectos.mjs';
import { MENSAJES_ATRAS, PREFIJO, buscarEnChat } from './prefijo.mjs';

const run = promisify(execFile);
const LIMITE = 19 * 1024 * 1024;
const MAX_BAJAR = 50 * 1024 * 1024;
const MAX_PIXELES = 50_000_000;
const MAX_TEXTO = 300;
const TIEMPO = 2 * 60_000; // lo máximo que puede tardar cada paso

// Lado más grande de cada tipo. Si el resultado pesa mucho, se intenta con el siguiente
const TIPOS = {
  foto: { lados: [1024, 768], fps: 20, segundos: 1 },
  gif: { lados: [480, 360, 240], fps: 20, segundos: 15 },
  video: { lados: [640, 480, 320], fps: 30, segundos: 30 },
};
const LADO_MINIMO = 320; // las imágenes muy chicas se agrandan para que se note el efecto
const LADO_MAGIK = { foto: 600, gif: 280, video: 280 }; // más grande tarda demasiado
const FPS_MAGIK = 12;

// Solo fotos, GIFs y videos. Otros formatos pueden hacer que ffmpeg abra archivos o páginas
const FORMATOS = 'png_pipe,apng,jpeg_pipe,webp_pipe,gif,bmp_pipe,mov,matroska';
const LEER = ['-protocol_whitelist', 'file', '-format_whitelist', FORMATOS];

// ───── Encontrar la imagen ─────

const esMedio = (a) => /^(?:image|video)\//.test(a.contentType ?? '');
const esGifDeSitio = (enlace) => /^https:\/\/(?:[\w-]+\.)*(?:tenor|giphy)\.com\//.test(enlace ?? '');

// Devuelve { url, sinSonido } o null. De los enlaces se usa la copia de Discord, así el bot no abre páginas de otros
function buscarImagen(mensaje) {
  // Los mensajes reenviados traen lo suyo en una copia aparte
  const { attachments, embeds, stickers } = mensaje.messageSnapshots?.first() ?? mensaje;
  const adjunto = attachments?.find(esMedio);
  if (adjunto) return { url: adjunto.url };

  const sticker = stickers?.first();
  if (sticker) {
    if (sticker.format === 3) throw new Aviso('Ese sticker no se puede editar, es de los que vienen con Discord.');
    return { url: sticker.url };
  }

  for (const e of embeds ?? []) {
    const video = e.video?.proxyURL ?? (esGifDeSitio(e.video?.url) ? e.video.url : null);
    if (video) return { url: video, sinSonido: e.data?.type === 'gifv' };
    const imagen = e.image?.proxyURL ?? e.thumbnail?.proxyURL;
    if (imagen) return { url: imagen };
  }
  return null;
}

// Lo último del canal que se pueda editar. La vista previa de un enlace a una página no cuenta como imagen
function buscarUltima(canal, antesDe) {
  return buscarEnChat(canal, (mensaje) => {
    const { attachments, stickers, embeds } = mensaje.messageSnapshots?.first() ?? mensaje;
    return buscarImagen({
      attachments,
      stickers: stickers?.filter((s) => s.format !== 3), // esos no se pueden editar
      embeds: embeds?.filter((e) => !['link', 'article', 'video'].includes(e.data?.type)),
    });
  }, antesDe);
}

async function bajar(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok || Number(res.headers.get('content-length')) > MAX_BAJAR) {
    await res.body?.cancel();
    throw new Aviso(res.ok ? 'Ese archivo es muy pesado.' : 'No pude bajar esa imagen, puede que ya no exista.');
  }
  return Buffer.from(await res.arrayBuffer());
}

// ───── Editar ─────

const opciones = (carpeta) => ({ cwd: carpeta, timeout: TIEMPO, maxBuffer: 10 * 1024 * 1024, windowsHide: true });
const ffmpeg = (carpeta, args) => run('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], opciones(carpeta));

async function analizar(carpeta, archivo, extra = []) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', ...extra, '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=width,height,avg_frame_rate,nb_read_packets:format=format_name,duration', '-of', 'json', archivo,
  ], opciones(carpeta));
  const { streams: [video], format } = JSON.parse(stdout);
  if (!video?.width) throw new Error('No tiene imagen');
  const [a, b] = video.avg_frame_rate.split('/').map(Number);
  return {
    w: video.width,
    h: video.height,
    fps: a && b ? a / b : 0,
    cuadros: Number(video.nb_read_packets),
    segundos: Number(format.duration) || 0,
    esVideo: /mov|matroska/.test(format.format_name),
  };
}

// Deja la imagen en un tamaño manejable y en un formato que no pierde calidad
async function preparar(carpeta, original, tipo, lado, fps) {
  const mayor = Math.max(original.w, original.h);
  const escala = Math.max(Math.min(LADO_MINIMO, lado), Math.min(mayor, lado)) / mayor;
  const filtros = `scale='max(16,round(iw*${escala}))':'max(16,round(ih*${escala}))':flags=bicubic,setsar=1,format=rgba`;
  const archivo = tipo === 'foto' ? 'base.png' : 'base.mkv';
  await ffmpeg(carpeta, [
    ...LEER, '-t', String(TIPOS[tipo].segundos), '-i', 'entrada',
    ...(tipo === 'foto'
      ? ['-vf', filtros, '-frames:v', '1']
      : ['-map', '0:v:0', ...(tipo === 'video' ? ['-map', '0:a:0?', '-c:a', 'pcm_s16le'] : []), '-vf', `fps=${fps},${filtros}`, '-c:v', 'ffv1', '-pix_fmt', 'bgra']),
    archivo,
  ]);
  return { archivo, ...await analizar(carpeta, archivo) };
}

function deformarConMagik(datos) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./magik.mjs', import.meta.url), { workerData: datos });
    const reloj = setTimeout(() => {
      worker.terminate();
      reject(new Error('magik tardó demasiado'));
    }, TIEMPO);
    worker.once('error', reject);
    worker.once('exit', (codigo) => {
      clearTimeout(reloj);
      if (codigo) reject(new Error(`magik terminó con ${codigo}`));
      else resolve();
    });
  });
}

const SALIDAS = {
  png: { filtro: '', args: ['-frames:v', '1'] },
  gif: {
    filtro: ',split[p1][p2];[p1]palettegen=stats_mode=diff[paleta];[p2][paleta]paletteuse=dither=bayer:bayer_scale=4',
    args: ['-an'],
  },
  mp4: {
    // El MP4 no tiene transparencia, así que lo transparente queda negro. También necesita medidas pares
    filtro: ',premultiply=inplace=1,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
    args: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'],
  },
};

async function intentar(carpeta, efecto, original, tipo, texto, lado) {
  const fps = Math.min(efecto.magik ? FPS_MAGIK : TIPOS[tipo].fps, Math.max(5, Math.round(original.fps) || 10));
  const base = await preparar(carpeta, original, tipo, lado, fps);
  const animada = tipo === 'foto' && (efecto.animado || efecto.magik?.cuadros);
  const formato = tipo === 'video' ? 'mp4' : tipo === 'gif' || animada || efecto.aGif ? 'gif' : 'png';
  const m = { carpeta, tipo, texto, original, w: base.w, h: base.h, fps: tipo === 'foto' ? TIPOS.foto.fps : fps };

  let entrada = efecto.animado && animada
    ? ['-loop', '1', '-framerate', String(m.fps), '-t', String(efecto.animado), '-i', base.archivo]
    : ['-i', base.archivo];
  let filtro = efecto.filtro?.(m) ?? 'null';

  if (efecto.magik) {
    await ffmpeg(carpeta, ['-i', base.archivo, '-map', '0:v', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'entrada.raw']);
    await deformarConMagik({
      entrada: path.join(carpeta, 'entrada.raw'),
      salida: path.join(carpeta, 'salida.raw'),
      w: m.w,
      h: m.h,
      total: base.cuadros,
      ...efecto.magik,
      cuadros: animada ? efecto.magik.cuadros : 0,
    });
    entrada = [
      '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${m.w}x${m.h}`, '-framerate', String(animada ? FPS_MAGIK : fps), '-i', 'salida.raw',
      '-i', base.archivo, // de aquí sale el sonido
    ];
  }

  if (efecto.calidad) {
    // Se guarda como JPEG, chica y con la peor calidad. Los cuadros feos salen al agrandarla
    const inicio = filtro.startsWith('[') ? filtro : `[e]${filtro}`;
    await ffmpeg(carpeta, [
      ...entrada,
      '-filter_complex', `[0:v]premultiply=inplace=1,format=rgb24[e];${inicio},scale='max(16,trunc(iw*${efecto.calidad}))':'max(16,trunc(ih*${efecto.calidad}))',format=yuvj420p[v]`,
      '-map', '[v]', '-c:v', 'mjpeg', '-q:v', '31', '-qmax', '31', 'fea.mkv',
    ]);
    entrada = ['-i', 'fea.mkv', '-i', base.archivo];
    filtro = `scale=${m.w}:${m.h}:flags=neighbor`;
  }

  const { filtro: final, args } = SALIDAS[formato];
  const inicio = /^\[e\]|\[e\]/.test(filtro) ? filtro : `[e]${filtro}`;
  const conSonido = entrada.filter((a) => a === '-i').length - 1; // el sonido está en la última entrada
  await ffmpeg(carpeta, [
    ...entrada,
    '-filter_complex', `[0:v]format=rgba[e];${inicio},format=rgba${final}[v]`,
    '-map', '[v]',
    ...(formato === 'mp4' ? ['-map', `${conSonido}:a?`] : []),
    ...args, `salida.${formato}`,
  ]);
  return `salida.${formato}`;
}

// Devuelve { archivo, recortado }
export async function editar(nombre, imagen, { texto = '', sinSonido = false } = {}) {
  const efecto = EFECTOS[nombre];
  const carpeta = await mkdtemp(path.join(tmpdir(), 'editar-'));
  try {
    await writeFile(path.join(carpeta, 'entrada'), imagen);
    const original = await analizar(carpeta, 'entrada', LEER).catch((error) => {
      console.error(error.stderr || error);
      throw new Aviso('No pude abrir ese archivo. Funciona con fotos, GIFs y videos.');
    });
    if (original.w * original.h > MAX_PIXELES) throw new Aviso('Esa imagen es demasiado grande.');

    let tipo = 'foto';
    if (original.cuadros > 1) tipo = original.esVideo && !sinSonido && !efecto.aGif ? 'video' : 'gif';

    const lados = efecto.magik ? [LADO_MAGIK[tipo]] : [...(efecto.lado && tipo === 'foto' ? [efecto.lado] : []), ...TIPOS[tipo].lados];
    for (const lado of lados) {
      const salida = path.join(carpeta, await intentar(carpeta, efecto, original, tipo, texto, lado));
      if ((await stat(salida)).size > LIMITE) continue;
      return {
        archivo: { attachment: await readFile(salida), name: `${nombre}${path.extname(salida)}` },
        recortado: tipo !== 'foto' && original.segundos > TIPOS[tipo].segundos + 0.5 ? TIPOS[tipo].segundos : 0,
      };
    }
    throw new Aviso('El resultado pesa demasiado para mandarlo.');
  } finally {
    await rm(carpeta, { recursive: true, force: true });
  }
}

// ───── Comandos ─────

// Se edita una a la vez, para no trabar la computadora
let fila = Promise.resolve();
function enFila(tarea) {
  const turno = fila.then(tarea);
  fila = turno.catch(() => {});
  return turno;
}

const comoSeUsa = (nombre) => {
  const { texto, ejemplo } = EFECTOS[nombre];
  return `\`${PREFIJO}${nombre}${texto ? ` ${ejemplo}` : ''}\``;
};

async function responder(i, nombre, imagen, texto) {
  const efecto = EFECTOS[nombre];
  if (!imagen) {
    return i.reply({ content: `No encontré ninguna imagen. Súbela junto con ${comoSeUsa(nombre)}, o responde con eso a un mensaje que tenga una.`, flags: MessageFlags.Ephemeral });
  }
  if (efecto.texto === 'obligatorio' && !texto) {
    return i.reply({ content: `Falta el texto. Se usa así: ${comoSeUsa(nombre)}`, flags: MessageFlags.Ephemeral });
  }
  if (texto.length > MAX_TEXTO) {
    return i.reply({ content: `Eso es muy largo, el máximo es de ${MAX_TEXTO} letras.`, flags: MessageFlags.Ephemeral });
  }

  await i.deferReply(); // editar tarda más de 3 segundos
  try {
    const { archivo, recortado } = await enFila(async () => editar(nombre, await bajar(imagen.url), { texto, sinSonido: imagen.sinSonido }));
    await i.editReply({
      content: recortado ? `Es muy largo, usé los primeros ${recortado} segundos.` : '',
      files: [archivo],
    });
  } catch (error) {
    if (!(error instanceof Aviso)) console.error(`Error en ${nombre}:`, error.stderr || error);
    await i.editReply(error instanceof Aviso ? error.message : 'No pude editar esa imagen.');
  }
}

// Las menciones y los emojis del server llegan como <@123> y <:nombre:123>
const ponerNombres = (texto, mensaje) => texto
  .replace(/<@!?(\d+)>/g, (_, id) => {
    const persona = mensaje.mentions.members?.get(id)?.displayName ?? mensaje.mentions.users.get(id)?.displayName;
    return persona ? `@${persona}` : '';
  })
  .replace(/<a?:\w+:\d+>/g, '')
  .trim();

async function usarConPrefijo(i, nombre, texto, mensaje) {
  let imagen;
  try {
    imagen = buscarImagen(mensaje);
    if (!imagen && mensaje.reference) {
      const respondido = await mensaje.fetchReference().catch(() => null); // pudo haberse borrado
      imagen = respondido && buscarImagen(respondido);
    } else if (!imagen) {
      imagen = await buscarUltima(mensaje.channel, mensaje.id);
    }
  } catch (error) {
    if (error instanceof Aviso) return i.reply(error.message);
    throw error;
  }
  const limpio = ponerNombres(texto, mensaje);
  if (texto && !limpio && EFECTOS[nombre].texto) return i.reply('Los emojis no funcionan en las imágenes, usa letras.');
  return responder(i, nombre, imagen, limpio);
}

const lista = (separador, crear) => Object.entries(GRUPOS).map(([grupo, titulo]) => (
  crear(titulo, Object.entries(EFECTOS).filter(([, e]) => e.grupo === grupo))
)).join(separador);

// Para /ayuda
export const resumen = [
  lista('\n', (titulo, efectos) => `**${titulo}:** ${efectos.map(([nombre]) => `\`${nombre}\``).join(' ')}`),
  `Sube una imagen con \`${PREFIJO}magik\`, responde así a una, o escríbelo solo para usar la última del chat. \`${PREFIJO}editar\` dice qué hace cada uno`,
].join('\n');

const crearLista = () => ({
  embeds: [{
    title: '🖼️ Editar imágenes',
    description: [
      `Sube una foto, GIF o video junto con el comando, o responde a uno. Por ejemplo \`${PREFIJO}magik\`. Si no, se usa lo último que haya en los ${MENSAJES_ATRAS} mensajes anteriores.`,
      lista('\n\n', (titulo, efectos) => [`**${titulo}**`, ...efectos.map(([nombre, e]) => `${comoSeUsa(nombre)} ${e.descripcion}`)].join('\n')),
    ].join('\n\n'),
    color: 0x5865f2,
  }],
});

// Con / todos van en un solo comando, para no llenar la lista de Discord
const editarConSlash = {
  name: 'editar',
  description: 'Edita una foto, un GIF o un video',
  options: [
    { name: 'efecto', description: 'Qué quieres hacerle', type: ApplicationCommandOptionType.String, required: true, autocomplete: true },
    { name: 'imagen', description: 'La foto, GIF o video. Vacío usa lo último del chat', type: ApplicationCommandOptionType.Attachment },
    { name: 'texto', description: 'Solo para caption, meme, demotivate, rotate y resize', type: ApplicationCommandOptionType.String, maxLength: MAX_TEXTO },
  ],
  ejecutar: async (i) => {
    const nombre = i.options.getString('efecto').trim().toLowerCase();
    if (!Object.hasOwn(EFECTOS, nombre)) return i.reply({ ...crearLista(), content: 'Ese efecto no existe.', flags: MessageFlags.Ephemeral });
    const adjunto = i.options.getAttachment('imagen');
    if (adjunto && !esMedio(adjunto)) return i.reply({ content: 'Ese archivo no es una foto, GIF ni video.', flags: MessageFlags.Ephemeral });
    return responder(i, nombre, adjunto ? { url: adjunto.url } : await buscarUltima(i.channel), (i.options.getString('texto') ?? '').trim());
  },
  ejecutarConPrefijo: (i, texto, mensaje) => {
    const [, nombre, resto] = texto.match(/^(\S*)\s*([\s\S]*)$/);
    const efecto = nombre.toLowerCase();
    return Object.hasOwn(EFECTOS, efecto) ? usarConPrefijo(i, efecto, resto, mensaje) : i.reply(crearLista());
  },
  autocompletar: (i) => {
    const escrito = i.options.getFocused().trim().toLowerCase();
    const opcionesDeLista = Object.entries(EFECTOS)
      .filter(([nombre, e]) => nombre.includes(escrito) || e.descripcion.toLowerCase().includes(escrito))
      .map(([nombre, e]) => ({ name: `${nombre}: ${e.descripcion}`.slice(0, 100), value: nombre }));
    return i.respond(opcionesDeLista.slice(0, 25)); // lo máximo que admite Discord
  },
};

export default [
  editarConSlash,
  ...Object.keys(EFECTOS).map((name) => ({
    name,
    soloPrefijo: true,
    ejecutarConPrefijo: (i, texto, mensaje) => usarConPrefijo(i, name, texto, mensaje),
  })),
];
