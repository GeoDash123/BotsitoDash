import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { ApplicationCommandOptionType, MessageFlags } from 'discord.js';
import { Resvg, initWasm } from './recursos/resvg/index.mjs';
import { PREFIJO } from './prefijo.mjs';

const run = promisify(execFile);
const LIMITE = 19 * 1024 * 1024;
const MAX_EMOJIS = 10; // lo máximo que admite un mensaje de Discord
const TAMANO = 512;
const TAMANO_MINIMO = 8;
const TAMANO_MAXIMO = 2048;
const MAX_GIF = 512; // un GIF más grande pesa y tarda demasiado

const COMO_SE_USA = `Pon un emoji, por ejemplo \`${PREFIJO}e 😩\`, o responde con \`${PREFIJO}e\` a un mensaje que tenga uno.`;

// ───── Diseños ─────

const GITHUB = 'https://raw.githubusercontent.com';
const NOTO = `${GITHUB}/googlefonts/noto-emoji/v2.051`; // las versiones nuevas ya no traen los PNG grandes

// Cada emoji es un archivo con el nombre de sus códigos. FE0F solo pide "a color" y cada diseño lo escribe a su manera
const sinColor = (codigos) => codigos.filter((c) => c !== 'fe0f');
const conCeros = (codigos) => codigos.map((c) => c.padStart(4, '0'));

// Devuelven los enlaces donde puede estar, en orden
const DISENOS = {
  twemoji: (codigos) => [sinColor(codigos), codigos]
    .map((c) => `${GITHUB}/jdecked/twemoji/main/assets/svg/${c.join('-')}.svg`),
  apple: (codigos) => [codigos, [...codigos, 'fe0f'], sinColor(codigos)]
    .map((c) => `${GITHUB}/iamcal/emoji-data/master/img-apple-160/${conCeros(c).join('-')}.png`),
  google: (codigos) => {
    const nombre = `emoji_u${conCeros(sinColor(codigos)).join('_')}`;
    return [`${NOTO}/png/512/${nombre}.png`, `${NOTO}/third_party/region-flags/waved-svg/${nombre}.svg`]; // las banderas van aparte
  },
};
const NOMBRES = { twemoji: 'Twemoji (el de Discord)', apple: 'Apple', google: 'Google' };

// ───── Leer el mensaje ─────

const letras = new Intl.Segmenter('es', { granularity: 'grapheme' });
const ES_EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|\u20e3/u;

// Los del server llegan como <:nombre:123>, o <a:nombre:123> si se mueven
export function buscarEmojis(texto) {
  const emojis = new Map(); // sin repetidos
  for (const [parte, animado, nombre, id] of texto.matchAll(/<(a?):(\w+):(\d{17,20})>|[^<]+|</g)) {
    if (id) {
      emojis.set(id, { id, nombre, animado: Boolean(animado) });
      continue;
    }
    for (const { segment } of letras.segment(parte)) {
      if (!ES_EMOJI.test(segment)) continue;
      const codigos = [...segment].map((c) => c.codePointAt(0).toString(16));
      emojis.set(sinColor(codigos).join('-'), { nombre: codigos.join('-'), codigos });
    }
  }
  return [...emojis.values()];
}

// Separa "-type apple" y "-size 1024" del resto
export function leerOpciones(texto) {
  let tipo = 'twemoji';
  let tamano = TAMANO;
  const resto = texto.replace(/(?:^|\s)-(type|tipo|size|tamaño)(?:\s+(\S+))?/gi, (_, opcion, valor = '') => {
    if (/^t[iy]p/i.test(opcion)) tipo = valor.toLowerCase();
    else tamano = Number(valor || NaN);
    return ' ';
  });
  return { resto: resto.trim(), tipo, tamano };
}

// ───── Crear la imagen ─────

async function bajar(enlaces) {
  for (const enlace of enlaces) {
    const res = await fetch(enlace, { signal: AbortSignal.timeout(20_000) });
    if (res.ok) return { datos: Buffer.from(await res.arrayBuffer()), esSvg: enlace.endsWith('.svg') };
    await res.body?.cancel();
    if (res.status !== 404) throw new Error(`${enlace} respondió ${res.status}`);
  }
  return null;
}

let resvg = null;
async function dibujarSvg(svg, tamano) {
  resvg ??= readFile(new URL('./recursos/resvg/index_bg.wasm', import.meta.url)).then(initWasm);
  await resvg;
  const dibujo = new Resvg(svg, { fitTo: { mode: 'width', value: tamano } });
  try {
    return Buffer.from(dibujo.render().asPng());
  } finally {
    dibujo.free();
  }
}

async function agrandar(imagen, tamano, animado) {
  const escala = `scale=${tamano}:${tamano}:force_original_aspect_ratio=decrease:flags=lanczos`;
  const args = animado
    ? ['-f', 'gif', '-i', 'pipe:0', '-filter_complex', `[0:v]format=rgba,${escala},split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none`, '-f', 'gif']
    : ['-f', 'png_pipe', '-i', 'pipe:0', '-vf', `format=rgba,${escala}`, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe'];
  const proceso = run('ffmpeg', ['-v', 'error', ...args, 'pipe:1'], {
    encoding: 'buffer', timeout: 60_000, maxBuffer: 100 * 1024 * 1024, windowsHide: true,
  });
  proceso.child.stdin.on('error', () => {}); // si ffmpeg se cierra antes, el error útil es el suyo
  proceso.child.stdin.end(imagen);
  return (await proceso).stdout;
}

// Devuelve el archivo listo para mandar, o null si ese diseño no tiene el emoji
export async function crearImagen({ id, nombre, animado, codigos }, tipo, tamano) {
  const extension = animado ? 'gif' : 'png';
  const original = await bajar(id ? [`https://cdn.discordapp.com/emojis/${id}.${extension}`] : DISENOS[tipo](codigos));
  if (!original) return null;

  const lado = animado ? Math.min(tamano, MAX_GIF) : tamano;
  const attachment = original.esSvg
    ? await dibujarSvg(original.datos, lado)
    : await agrandar(original.datos, lado, animado);
  return { attachment, name: `${nombre}.${extension}` };
}

// ───── Comando ─────

async function mandar(i, texto, tipo, tamano) {
  const avisar = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
  if (!Object.hasOwn(DISENOS, tipo)) return avisar(`Ese diseño no existe. Puedes usar: ${Object.keys(DISENOS).map((d) => `\`${d}\``).join(', ')}.`);
  if (!Number.isInteger(tamano) || tamano < TAMANO_MINIMO || tamano > TAMANO_MAXIMO) {
    return avisar(`El tamaño va de ${TAMANO_MINIMO} a ${TAMANO_MAXIMO}.`);
  }
  const emojis = buscarEmojis(texto);
  if (!emojis.length) return avisar(`No encontré ningún emoji. ${COMO_SE_USA}`);

  await i.deferReply();
  const resultados = await Promise.allSettled(emojis.slice(0, MAX_EMOJIS).map((e) => crearImagen(e, tipo, tamano)));
  const files = [];
  let peso = 0;
  let faltan = 0;
  for (const { value, reason } of resultados) {
    if (reason) console.error('Error al crear un emoji:', reason.stderr?.toString() || reason);
    if (!value || peso + value.attachment.length > LIMITE) {
      faltan++;
      continue;
    }
    peso += value.attachment.length;
    files.push(value);
  }

  if (!files.length) return i.editReply('No pude conseguir ese emoji. Prueba con otro diseño o un tamaño más chico.');
  const avisos = [
    faltan && `No pude mandar ${faltan} de los emojis.`,
    emojis.length > MAX_EMOJIS && `Solo mando los primeros ${MAX_EMOJIS}.`,
  ].filter(Boolean);
  await i.editReply({ content: avisos.join(' '), files });
}

export default {
  name: 'emoji',
  description: 'Manda un emoji en grande',
  options: [
    { name: 'emoji', description: 'Uno o varios emojis, también los del server', type: ApplicationCommandOptionType.String, required: true, maxLength: 1000 },
    {
      name: 'tipo',
      description: 'El diseño, solo para los emojis normales',
      type: ApplicationCommandOptionType.String,
      choices: Object.entries(NOMBRES).map(([value, name]) => ({ name, value })),
    },
    { name: 'tamaño', description: `De ${TAMANO_MINIMO} a ${TAMANO_MAXIMO}, normalmente ${TAMANO}`, type: ApplicationCommandOptionType.Integer, minValue: TAMANO_MINIMO, maxValue: TAMANO_MAXIMO },
  ],
  ejecutar: (i) => mandar(
    i,
    i.options.getString('emoji'),
    i.options.getString('tipo') ?? 'twemoji',
    i.options.getInteger('tamaño') ?? TAMANO,
  ),
  ejecutarConPrefijo: async (i, texto, mensaje) => {
    const { resto, tipo, tamano } = leerOpciones(texto);
    let emojis = resto;
    if (!emojis && mensaje.reference) {
      const respondido = await mensaje.fetchReference().catch(() => null); // pudo haberse borrado
      emojis = (respondido?.messageSnapshots?.first() ?? respondido)?.content ?? '';
    }
    return mandar(i, emojis, tipo, tamano);
  },
};
