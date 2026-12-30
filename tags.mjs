import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  ApplicationCommandOptionType, ApplicationCommandType, ButtonStyle, ComponentType, MessageFlags, TextInputStyle,
} from 'discord.js';
import { PREFIJO, buscarUsuario } from './prefijo.mjs';

const LIMITE = 19 * 1024 * 1024;
const MAX_NOMBRE = 50;
const MAX_TEXTO = 2000; // lo máximo que admite un mensaje de Discord
const MAX_ARCHIVOS = 10; // lo máximo que admite un mensaje de Discord
const LETRAS_POR_PAGINA = 1500;
const INACTIVIDAD = 2 * 60_000; // los botones se quitan tras 2 minutos sin uso
const DURACION_MAXIMA = 14 * 60_000; // Discord deja editar la respuesta durante 15 minutos
const POR_TANDA = 50; // enlaces que Discord renueva en cada petición
const A_LA_VEZ = 8; // archivos que se revisan al mismo tiempo en /tag migrate

const RUTA = new URL('./tags.json', import.meta.url);
const RUTA_NOTSOBOT = new URL('./tags-notsobot.json', import.meta.url);
const RESPALDO = new URL('./tags-antes-de-migrar.json', import.meta.url);

// Archivos subidos a Discord. Sus enlaces vencen, así que hay que renovarlos antes de usarlos
const ARCHIVOS = /https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\/[^\s<>]+/g;

// ───── Guardado ─────

// Con el prefijo estas palabras son acciones (.t list), así que un tag no puede empezar con ellas
const RESERVADAS = /^(?:list|add|remove|random|migrate)(?: |$)/;

// { "tags": [{ "nombre", "contenido", "autor", "creado" }], "porMigrar": ["nombre"] }
// "porMigrar" no existe hasta usar /tag migrate, y queda vacío cuando termina
// Se lee cada vez, así se puede cambiar el archivo sin reiniciar el bot
function cargar() {
  try {
    return JSON.parse(readFileSync(RUTA, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { tags: [] }; // todavía no hay tags
    throw error;
  }
}

// Se escribe aparte y se cambia al final: si el bot se cierra a la mitad, no se dañan los tags
function guardar(datos) {
  const temporal = new URL(`${RUTA.href}.tmp`);
  writeFileSync(temporal, JSON.stringify(datos, null, 2));
  renameSync(temporal, RUTA);
}

const limpiarNombre = (nombre) => nombre.replaceAll('`', '').trim().replace(/\s+/g, ' ').toLowerCase();
const buscarTag = (tags, nombre) => tags.find((t) => t.nombre === limpiarNombre(nombre));
const ordenar = (tags) => tags.toSorted((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
const sacarArchivos = (contenido) => [...new Set(contenido.match(ARCHIVOS) ?? [])];
const sacarTexto = (contenido) => contenido.replace(ARCHIVOS, '').trim();

// Guarda el tag y devuelve el mensaje para quien lo creó
function crearTag(nombreEscrito, contenido, autor) {
  const nombre = limpiarNombre(nombreEscrito);
  if (!nombre || nombre.length > MAX_NOMBRE) return `El nombre debe tener de 1 a ${MAX_NOMBRE} letras.`;
  if (RESERVADAS.test(nombre)) return 'Un tag no puede empezar con `list`, `add`, `remove`, `random` ni `migrate`.';
  if (contenido.includes('/ephemeral-attachments/')) return 'Ese archivo es temporal y Discord lo va a borrar. Súbelo en un mensaje normal.';
  if (sacarTexto(contenido).length > MAX_TEXTO) return 'Ese mensaje es muy largo para un tag.';

  const datos = cargar();
  const tag = buscarTag(datos.tags, nombre);
  if (tag && tag.autor !== autor) return `El tag \`${nombre}\` ya existe y es de <@${tag.autor}>.`;

  if (tag) tag.contenido = contenido;
  else datos.tags.push({ nombre, contenido, autor, creado: new Date().toISOString() });
  guardar(datos);
  return `Tag \`${nombre}\` ${tag ? 'actualizado' : 'guardado'}. Úsalo con \`${PREFIJO}t ${nombre}\` o \`/t usar\`.`;
}

// ───── Enlaces de Discord ─────

// Devuelve un Map de enlace viejo a enlace nuevo. Los que no se pudieron renovar no aparecen
async function renovar(rest, enlaces) {
  const nuevos = new Map();
  for (let n = 0; n < enlaces.length; n += POR_TANDA) {
    const tanda = enlaces.slice(n, n + POR_TANDA);
    try {
      const { refreshed_urls: lista } = await rest.post('/attachments/refresh-urls', { body: { attachment_urls: tanda } });
      for (const { original, refreshed } of lista) if (refreshed) nuevos.set(original, refreshed);
    } catch (error) {
      if (error.status === 400 && tanda.length > 1) {
        // Un solo enlace mal escrito hace fallar a toda la tanda, así que se prueban por separado
        for (const enlace of tanda) for (const par of await renovar(rest, [enlace])) nuevos.set(...par);
      } else {
        console.error('No pude renovar enlaces de tags:', error);
      }
    }
  }
  return nuevos;
}

// "ex" es la fecha en que vence el enlace, en segundos y en hexadecimal
const vigente = (enlace) => parseInt(new URL(enlace).searchParams.get('ex'), 16) * 1000 > Date.now();

const nombreDeArchivo = (enlace) => decodeURIComponent(new URL(enlace).pathname.split('/').pop());

// Devuelve { archivo } listo para mandar, { enlace } si es muy pesado o falló, o { borrado: true }
async function bajar(enlace, espacio) {
  try {
    const res = await fetch(enlace, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok || Number(res.headers.get('content-length')) > espacio) {
      await res.body?.cancel();
      // Un enlace vencido también da 404, por eso solo cuenta si está vigente
      return res.status === 404 && vigente(enlace) ? { borrado: true } : { enlace };
    }
    const attachment = Buffer.from(await res.arrayBuffer());
    return attachment.length > espacio ? { enlace } : { archivo: { attachment, name: nombreDeArchivo(enlace) } };
  } catch (error) {
    console.error('No pude bajar el archivo de un tag:', error);
    return { enlace };
  }
}

async function mandarTag(i, tag, titulo) {
  await i.deferReply(); // bajar el archivo puede tardar más de 3 segundos

  const originales = sacarArchivos(tag.contenido);
  const nuevos = originales.length ? await renovar(i.client.rest, originales) : new Map();

  const files = [];
  const partes = [titulo, sacarTexto(tag.contenido)];
  let espacio = LIMITE;
  let borrados = 0;
  for (const original of originales) {
    const { archivo, enlace, borrado } = await bajar(nuevos.get(original) ?? original, files.length < MAX_ARCHIVOS ? espacio : 0);
    if (borrado) borrados++;
    if (enlace) partes.push(enlace);
    if (archivo) {
      files.push(archivo);
      espacio -= archivo.attachment.length;
    }
  }
  if (borrados) partes.push(`⚠️ El archivo de \`${tag.nombre}\` ya no existe en Discord.`);

  await i.editReply({
    content: partes.filter(Boolean).join('\n').slice(0, MAX_TEXTO),
    files,
    allowedMentions: { parse: [] },
  });
}

// ───── /tag migrate ─────

// 'bien', 'roto' o 'pendiente'. Solo es 'roto' si Discord confirma que el archivo no existe
async function revisarArchivo(enlace) {
  if (!enlace || !vigente(enlace)) return 'pendiente';
  for (let intento = 1; intento <= 3; intento++) {
    try {
      // Pide un solo byte, para no bajar el archivo completo
      const res = await fetch(enlace, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(15_000) });
      await res.body?.cancel();
      if (res.ok) return 'bien';
      if (res.status === 404) return 'roto';
    } catch {
      // Falló la conexión, se intenta otra vez
    }
    await new Promise((r) => setTimeout(r, intento * 1000));
  }
  return 'pendiente';
}

// Los enlaces cambian al renovarse, así que se comparan sin la parte que vence
const sinVencimiento = (contenido) => contenido
  .replaceAll('media.discordapp.net', 'cdn.discordapp.com')
  .replace(ARCHIVOS, (enlace) => enlace.split('?')[0]);
const esElMismo = (a, b) => a.autor === b.autor && sinVencimiento(a.contenido) === sinVencimiento(b.contenido);

let migrando = false;

// Suma los tags de NotSoBot a los que ya hay. Nunca cambia uno que haya creado alguien en este bot
async function migrar(i) {
  const avisar = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
  const { porMigrar } = cargar();
  if (porMigrar && !porMigrar.length) return avisar('La migración ya se hizo, este comando solo funciona una vez.');
  if (!existsSync(RUTA_NOTSOBOT)) return avisar('Falta poner el archivo `tags-notsobot.json` en la carpeta del bot.');
  if (migrando) return avisar('Ya se está haciendo la migración, espera a que termine.');

  migrando = true;
  try {
    const esPrimeraVez = !porMigrar;
    const tags = ordenar(JSON.parse(readFileSync(RUTA_NOTSOBOT, 'utf8')).tags)
      .filter((t) => esPrimeraVez || porMigrar.includes(t.nombre));
    await i.reply(`🔎 Revisando ${tags.length} tags, puede tardar unos minutos...`);

    const enlaces = [...new Set(tags.flatMap((t) => sacarArchivos(t.contenido)))];
    const nuevos = await renovar(i.client.rest, enlaces);
    const estados = new Map();
    const cola = [...enlaces];
    await Promise.all(Array.from({ length: A_LA_VEZ }, async () => {
      for (let enlace = cola.pop(); enlace; enlace = cola.pop()) {
        estados.set(enlace, await revisarArchivo(nuevos.get(enlace)));
      }
    }));

    // Que no sirva ninguno es señal de otra falla, así que no se cambia nada
    if (esPrimeraVez && enlaces.length && ![...estados.values()].includes('bien')) {
      return await i.editReply('No pude abrir ningún archivo, así que no cambié nada. Intenta más tarde con `/tag migrate`.');
    }

    // Se lee hasta aquí por si alguien cambió un tag mientras tanto
    const datos = cargar();
    const agregados = [];
    const rotos = [];
    const pendientes = [];
    const repetidos = [];
    for (const tag of tags) {
      const revisados = sacarArchivos(tag.contenido).map((e) => estados.get(e));
      const roto = revisados.length > 0 && revisados.every((e) => e === 'roto');
      const actual = buscarTag(datos.tags, tag.nombre);
      const esDeOtro = actual && !esElMismo(actual, tag);

      if (roto) {
        rotos.push(tag);
        if (actual && !esDeOtro) datos.tags = datos.tags.filter((t) => t !== actual);
        continue;
      }
      if (esDeOtro) {
        repetidos.push(tag);
        continue;
      }
      if (revisados.includes('pendiente')) pendientes.push(tag);
      const contenido = tag.contenido.replace(ARCHIVOS, (enlace) => nuevos.get(enlace) ?? enlace);
      if (actual) {
        actual.contenido = contenido;
      } else if (esPrimeraVez) { // en las demás, si no está es porque alguien lo eliminó
        datos.tags.push({ ...tag, contenido });
        agregados.push(tag);
      }
    }
    delete datos.migracion; // la usaba la versión anterior
    datos.porMigrar = pendientes.map((t) => t.nombre);
    if (existsSync(RUTA)) copyFileSync(RUTA, RESPALDO);
    guardar(datos);

    const autores = new Map();
    for (const { autor } of [...rotos, ...pendientes, ...repetidos]) {
      if (!autores.has(autor)) autores.set(autor, (await i.client.users.fetch(autor).catch(() => null))?.username ?? autor);
    }
    const secciones = [
      ['ROTOS, NO SE GUARDARON', rotos],
      ['SIN PODER REVISAR, SE GUARDARON', pendientes],
      ['YA HABÍA OTRO CON ESE NOMBRE, SE QUEDÓ EL DE ESTE BOT', repetidos],
    ].filter(([, lista]) => lista.length).map(([titulo, lista]) => [
      `${titulo} (${lista.length})`,
      ...lista.map((t) => `${t.nombre} | de ${autores.get(t.autor)} | ${t.contenido}`),
    ].join('\r\n'));

    await i.editReply({
      content: [
        pendientes.length ? '⚠️ **Migración incompleta**' : '✅ **Migración terminada**',
        `Tags agregados: **${agregados.length}** (ahora hay **${datos.tags.length}**)`,
        `Rotos: **${rotos.length}**`,
        repetidos.length && `Con un nombre que ya existía: **${repetidos.length}**. Se quedó el que ya tenían.`,
        pendientes.length && `Sin poder revisar: **${pendientes.length}**. Usa \`/tag migrate\` otra vez para revisarlos.`,
        secciones.length && 'La lista está en el archivo.',
      ].filter(Boolean).join('\n'),
      files: secciones.length ? [{ attachment: Buffer.from(secciones.join('\r\n\r\n')), name: 'tags-migrados.txt' }] : [],
    });
    if (!pendientes.length) await quitarMigrate(i.guild);
  } finally {
    migrando = false;
  }
}

// ───── /tag list ─────

function crearPaginas(tags) {
  const paginas = [''];
  for (const { nombre } of ordenar(tags)) {
    const texto = `\`${nombre}\``;
    if (paginas.at(-1).length + texto.length > LETRAS_POR_PAGINA) paginas.push('');
    paginas[paginas.length - 1] += (paginas.at(-1) && ' · ') + texto;
  }
  return paginas;
}

async function listar(i, usuario) {
  const tags = cargar().tags.filter((t) => !usuario || t.autor === usuario.id);
  if (!tags.length) {
    return i.reply({ content: usuario ? 'Esa persona no tiene tags.' : 'Todavía no hay tags.', flags: MessageFlags.Ephemeral });
  }

  const paginas = crearPaginas(tags);
  let pagina = 0;
  const crearMensaje = (conBotones = true) => ({
    embeds: [{
      title: usuario ? `🏷️ Tags de ${usuario.displayName}` : '🏷️ Todos los tags',
      description: paginas[pagina],
      color: 0x5865f2,
      footer: { text: `${tags.length} tags · página ${pagina + 1} de ${paginas.length}` },
    }],
    components: conBotones && paginas.length > 1 ? [{
      type: ComponentType.ActionRow,
      components: [
        { type: ComponentType.Button, style: ButtonStyle.Secondary, customId: 'tag_anterior', label: '◀' },
        { type: ComponentType.Button, style: ButtonStyle.Secondary, customId: 'tag_siguiente', label: '▶' },
      ],
    }] : [],
  });

  await i.reply(crearMensaje());
  if (paginas.length === 1) return;

  const mensaje = await i.fetchReply();
  const colector = mensaje.createMessageComponentCollector({
    componentType: ComponentType.Button,
    idle: INACTIVIDAD,
    time: DURACION_MAXIMA,
  });
  colector.on('collect', async (boton) => {
    // Un error sin capturar aquí cerraría el bot
    try {
      if (boton.user.id !== i.user.id) {
        await boton.reply({ content: 'Solo quien pidió la lista puede usar estos botones.', flags: MessageFlags.Ephemeral });
        return;
      }
      pagina = (pagina + (boton.customId === 'tag_siguiente' ? 1 : -1) + paginas.length) % paginas.length;
      await boton.update(crearMensaje());
    } catch (error) {
      console.error('Error en los botones de /tag list:', error);
    }
  });
  // Falla si borraron el mensaje, y no importa
  colector.on('end', () => i.editReply(crearMensaje(false)).catch(() => {}));
}

// ───── Los demás subcomandos ─────

const avisarQueNoExiste = (i) => i.reply({ content: 'Ese tag no existe. Mira todos con `/tag list`.', flags: MessageFlags.Ephemeral });

function usar(i, nombre) {
  const tag = buscarTag(cargar().tags, nombre);
  return tag ? mandarTag(i, tag) : avisarQueNoExiste(i);
}

function agregar(i, nombre, enlace) {
  const avisar = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
  if (!/^https?:\/\/\S+$/i.test(enlace) || !URL.canParse(enlace)) return avisar('Eso no es un enlace. Debe empezar con `https://`.');
  if (/^https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\//i.test(enlace)) {
    return avisar(`Ese es el enlace del mensaje, no del archivo. Responde a ese mensaje con \`${PREFIJO}t add nombre\`, o mantenlo presionado y usa **Aplicaciones > Guardar como tag**.`);
  }
  return i.reply({ content: crearTag(nombre, enlace, i.user.id), allowedMentions: { parse: [] } });
}

function quitar(i, nombre) {
  const datos = cargar();
  const tag = buscarTag(datos.tags, nombre);
  if (!tag) return avisarQueNoExiste(i);
  if (tag.autor !== i.user.id) {
    return i.reply({
      content: `Solo <@${tag.autor}> puede eliminar ese tag.`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  }
  datos.tags = datos.tags.filter((t) => t !== tag);
  guardar(datos);
  return i.reply(`Tag \`${tag.nombre}\` eliminado.`);
}

const yaSalieron = new Set(); // nombres que ya mandó random, el último al final

// No repite ninguno hasta que salgan todos, y al empezar otra vuelta tampoco repite el último
function elegirAlAzar(tags) {
  let opciones = tags.filter((t) => !yaSalieron.has(t.nombre));
  if (!opciones.length) {
    const ultimo = [...yaSalieron].at(-1);
    yaSalieron.clear();
    opciones = tags.length > 1 ? tags.filter((t) => t.nombre !== ultimo) : tags;
  }
  const tag = opciones[Math.floor(Math.random() * opciones.length)];
  yaSalieron.add(tag.nombre);
  return tag;
}

function mandarAlAzar(i) {
  const { tags } = cargar();
  if (!tags.length) return i.reply({ content: 'Todavía no hay tags.', flags: MessageFlags.Ephemeral });
  const tag = elegirAlAzar(tags);
  return mandarTag(i, tag, `🎲 \`${tag.nombre}\``);
}

const acciones = {
  usar: (i) => usar(i, i.options.getString('nombre')),
  list: (i) => listar(i, i.options.getUser('usuario')),
  add: (i) => agregar(i, i.options.getString('nombre'), i.options.getString('enlace').trim()),
  remove: (i) => quitar(i, i.options.getString('nombre')),
  random: mandarAlAzar,
  migrate: migrar,
};

// ───── Con prefijo ─────

const quitarComillas = (texto) => texto.trim().replace(/^"(.+)"$/, '$1');

// .t add nombre enlace, o .t add nombre con un archivo adjunto o respondiendo a un mensaje
async function agregarConPrefijo(i, texto, mensaje) {
  const enlace = texto.match(/https?:\/\/[^\s<>]+/i);
  const nombre = quitarComillas((enlace ? texto.slice(0, enlace.index) : texto).replace(/<$/, ''));
  if (!nombre) return i.reply(`Falta el nombre. Se usa así: \`${PREFIJO}t add nombre enlace\``);
  if (enlace) return agregar(i, nombre, enlace[0]);

  const adjuntos = mensaje.attachments.map((a) => a.url).join('\n');
  const contenido = adjuntos || (mensaje.reference && leerMensaje(await mensaje.fetchReference()));
  if (!contenido) {
    return i.reply(`No encontré qué guardar. Pon un enlace, adjunta un archivo o responde a un mensaje que lo tenga con \`${PREFIJO}t add nombre\`.`);
  }
  return i.reply({ content: crearTag(nombre, contenido, i.user.id), allowedMentions: { parse: [] } });
}

async function listarConPrefijo(i, texto, mensaje) {
  if (!texto || texto.toLowerCase() === 'all') return listar(i, null);
  const persona = await buscarUsuario(mensaje, texto);
  return persona ? listar(i, persona.user) : i.reply('No encontré a esa persona. Menciónala con @.');
}

const accionesConPrefijo = {
  list: listarConPrefijo,
  add: agregarConPrefijo,
  remove: (i, texto) => (texto ? quitar(i, quitarComillas(texto)) : i.reply(`Falta el nombre. Se usa así: \`${PREFIJO}t remove nombre\``)),
  random: mandarAlAzar,
  migrate: migrar,
};

// Si no es una acción, es el nombre de un tag: .t ejemplo
function ejecutarConPrefijo(i, texto, mensaje) {
  if (!texto) {
    return i.reply(`Usa \`${PREFIJO}t nombre\` para mandar un tag. También puedes usar \`${PREFIJO}t list\`, \`add\`, \`remove\` o \`random\`.`);
  }
  if (!RESERVADAS.test(limpiarNombre(texto))) return usar(i, quitarComillas(texto));
  const [, accion, resto] = texto.match(/^(\S+)\s*([\s\S]*)$/);
  return accionesConPrefijo[accion.toLowerCase()](i, resto, mensaje);
}

const subcomando = (name, description, options = []) => ({
  type: ApplicationCommandOptionType.Subcommand, name, description, options,
});
const opcionNombre = (extra) => ({
  name: 'nombre',
  description: 'Nombre del tag',
  type: ApplicationCommandOptionType.String,
  required: true,
  maxLength: MAX_NOMBRE,
  ...extra,
});

function faltaMigrar() {
  try {
    return cargar().porMigrar?.length !== 0;
  } catch (error) {
    console.error('No pude leer tags.json:', error); // los demás comandos del bot deben seguir funcionando
    return false;
  }
}

// "migrate" solo aparece hasta que termine la migración
const crearOpciones = () => [
  subcomando('usar', 'Manda un tag', [opcionNombre({ autocomplete: true })]),
  subcomando('list', 'Muestra todos los tags, o solo los de una persona', [{
    name: 'usuario',
    description: 'De quién quieres ver los tags. Vacío muestra los de todos',
    type: ApplicationCommandOptionType.User,
  }]),
  subcomando('add', 'Agrega un tag nuevo', [opcionNombre(), {
    name: 'enlace',
    description: 'Enlace del video, foto o audio',
    type: ApplicationCommandOptionType.String,
    required: true,
    maxLength: MAX_TEXTO,
  }]),
  subcomando('remove', 'Elimina un tag tuyo', [opcionNombre({ autocomplete: true })]),
  subcomando('random', 'Manda un tag al azar'),
  ...(faltaMigrar()
    ? [subcomando('migrate', 'Agrega los tags de NotSoBot que todavía sirven. Solo funciona una vez')]
    : []),
];

// Vuelve a registrar /tag y /t, ya sin "migrate"
async function quitarMigrate(guild) {
  try {
    const registrados = await guild.commands.fetch();
    for (const comando of registrados.filter((c) => ['tag', 't'].includes(c.name)).values()) {
      await comando.edit({ options: crearOpciones() });
    }
  } catch (error) {
    // No importa: ya no funciona, y desaparece al reiniciar el bot
    console.error('No pude quitar /tag migrate de la lista:', error);
  }
}

export default {
  name: 'tag',
  description: 'Guarda y manda videos, fotos y audios',
  options: crearOpciones(),
  ejecutar: (i) => acciones[i.options.getSubcommand()](i),
  ejecutarConPrefijo,
  autocompletar: (i) => {
    const escrito = limpiarNombre(i.options.getFocused());
    const soloMios = i.options.getSubcommand() === 'remove'; // solo se pueden eliminar los propios
    const tags = ordenar(cargar().tags).filter((t) => t.nombre.includes(escrito) && (!soloMios || t.autor === i.user.id));
    const empiezan = tags.filter((t) => t.nombre.startsWith(escrito));
    const contienen = tags.filter((t) => !t.nombre.startsWith(escrito));
    return i.respond([...empiezan, ...contienen].slice(0, 25).map(({ nombre }) => ({ name: nombre, value: nombre })));
  },
};

// ───── Guardar como tag ─────

// Los mensajes reenviados traen lo suyo en una copia aparte
function leerMensaje(mensaje) {
  const { content, attachments, embeds } = mensaje.messageSnapshots?.first() ?? mensaje;
  const partes = [content, ...attachments.map((a) => a.url)].filter(Boolean);
  if (!partes.length) partes.push(...embeds.map((e) => e.video?.url ?? e.image?.url ?? e.url).filter(Boolean));
  return partes.join('\n');
}

// Un comando con / no puede responder a un mensaje, así que esto sale en el menú del mensaje
export const guardarComoTag = {
  name: 'Guardar como tag',
  type: ApplicationCommandType.Message,
  ejecutar: async (i) => {
    const contenido = leerMensaje(i.targetMessage);
    if (!contenido) return i.reply({ content: 'Ese mensaje no tiene nada que guardar.', flags: MessageFlags.Ephemeral });

    const customId = `tag_ventana_${i.id}`; // distinto cada vez, para no mezclar ventanas
    await i.showModal({
      customId,
      title: 'Guardar como tag',
      components: [{
        type: ComponentType.Label,
        label: 'Nombre del tag',
        component: {
          type: ComponentType.TextInput,
          customId: 'nombre',
          style: TextInputStyle.Short,
          maxLength: MAX_NOMBRE,
          required: true,
        },
      }],
    });
    const ventana = await i.awaitModalSubmit({ filter: (v) => v.customId === customId, time: INACTIVIDAD }).catch(() => null);
    if (!ventana) return; // la cerraron sin enviarla

    let respuesta;
    try {
      respuesta = crearTag(ventana.fields.getTextInputValue('nombre'), contenido, i.user.id);
    } catch (error) {
      console.error('Error en Guardar como tag:', error);
      respuesta = 'No pude guardar el tag, intenta de nuevo.';
    }
    await ventana.reply({ content: respuesta, allowedMentions: { parse: [] } });
  },
};
