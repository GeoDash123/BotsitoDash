import { copyFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  ApplicationCommandOptionType, ApplicationCommandType, ButtonStyle, ComponentType, MessageFlags, TextInputStyle,
} from 'discord.js';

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
const RESPALDO = new URL('./tags-antes-de-migrar.json', import.meta.url);

// Archivos subidos a Discord. Sus enlaces vencen, así que hay que renovarlos antes de usarlos
const ARCHIVOS = /https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\/[^\s<>]+/g;

// ───── Guardado ─────

// { "migracion": "pendiente" | "hecha", "tags": [{ "nombre", "contenido", "autor", "creado" }] }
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
  if (!nombre) return 'Ese nombre no sirve, prueba con otro.';
  if (contenido.includes('/ephemeral-attachments/')) return 'Ese archivo es temporal y Discord lo va a borrar. Súbelo en un mensaje normal.';
  if (sacarTexto(contenido).length > MAX_TEXTO) return 'Ese mensaje es muy largo para un tag.';

  const datos = cargar();
  const tag = buscarTag(datos.tags, nombre);
  if (tag && tag.autor !== autor) return `El tag \`${nombre}\` ya existe y es de <@${tag.autor}>.`;

  if (tag) tag.contenido = contenido;
  else datos.tags.push({ nombre, contenido, autor, creado: new Date().toISOString() });
  guardar(datos);
  return `Tag \`${nombre}\` ${tag ? 'actualizado' : 'guardado'}. Úsalo con \`/t usar ${nombre}\`.`;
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

let migrando = false;

async function migrar(i) {
  const { migracion, tags } = cargar();
  const avisar = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
  if (migracion === 'hecha') return avisar('La migración ya se hizo, este comando solo funciona una vez.');
  if (migracion !== 'pendiente') return avisar('No hay tags para migrar. Falta poner el archivo `tags.json` en la carpeta del bot.');
  if (migrando) return avisar('Ya se está haciendo la migración, espera a que termine.');

  migrando = true;
  try {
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

    // Que no sirva ninguno es señal de otra falla, así que no se borra nada
    if (enlaces.length && ![...estados.values()].includes('bien')) {
      return await i.editReply('No pude abrir ningún archivo, así que no borré nada. Intenta más tarde con `/tag migrate`.');
    }

    const estadosDe = (t) => sacarArchivos(t.contenido).map((e) => estados.get(e));
    const rotos = ordenar(tags.filter((t) => {
      const lista = estadosDe(t);
      return lista.length > 0 && lista.every((e) => e === 'roto');
    }));
    const pendientes = ordenar(tags.filter((t) => estadosDe(t).includes('pendiente')));

    // Se vuelve a leer por si alguien cambió un tag mientras tanto
    const datos = cargar();
    const contenidoRoto = new Map(rotos.map((t) => [t.nombre, t.contenido]));
    copyFileSync(RUTA, RESPALDO);
    datos.tags = datos.tags.filter((t) => contenidoRoto.get(t.nombre) !== t.contenido);
    for (const tag of datos.tags) {
      tag.contenido = tag.contenido.replace(ARCHIVOS, (enlace) => nuevos.get(enlace) ?? enlace);
    }
    datos.migracion = pendientes.length ? 'pendiente' : 'hecha';
    guardar(datos);

    const autores = new Map();
    for (const { autor } of [...rotos, ...pendientes]) {
      if (!autores.has(autor)) autores.set(autor, (await i.client.users.fetch(autor).catch(() => null))?.username ?? autor);
    }
    const crearLista = (titulo, lista) => [
      `${titulo} (${lista.length})`,
      ...lista.map((t) => `${t.nombre} | de ${autores.get(t.autor)} | ${t.contenido}`),
    ].join('\r\n');
    const secciones = [
      rotos.length && crearLista('ROTOS, YA ELIMINADOS', rotos),
      pendientes.length && crearLista('SIN REVISAR, SIGUEN GUARDADOS', pendientes),
    ].filter(Boolean);

    await i.editReply({
      content: [
        pendientes.length ? '⚠️ **Migración incompleta**' : '✅ **Migración terminada**',
        `Tags guardados: **${datos.tags.length}**`,
        `Rotos y eliminados: **${rotos.length}**`,
        pendientes.length && `Sin poder revisar: **${pendientes.length}**. Usa \`/tag migrate\` otra vez para revisarlos.`,
        secciones.length && 'La lista está en el archivo.',
      ].filter(Boolean).join('\n'),
      files: secciones.length ? [{ attachment: Buffer.from(secciones.join('\r\n\r\n')), name: 'tags-rotos.txt' }] : [],
    });
    if (datos.migracion === 'hecha') await quitarMigrate(i.guild);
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

async function listar(i) {
  const usuario = i.options.getUser('usuario');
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

function agregar(i) {
  const enlace = i.options.getString('enlace').trim();
  const avisar = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
  if (!/^https?:\/\/\S+$/i.test(enlace) || !URL.canParse(enlace)) return avisar('Eso no es un enlace. Debe empezar con `https://`.');
  if (/^https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\//i.test(enlace)) {
    return avisar('Ese es el enlace del mensaje, no del archivo. Mantén presionado el mensaje (o haz clic derecho) y usa **Aplicaciones > Guardar como tag**.');
  }
  return i.reply({ content: crearTag(i.options.getString('nombre'), enlace, i.user.id), allowedMentions: { parse: [] } });
}

function quitar(i) {
  const datos = cargar();
  const tag = buscarTag(datos.tags, i.options.getString('nombre'));
  if (!tag) return avisarQueNoExiste(i);
  if (tag.autor !== i.user.id) {
    return i.reply({ content: `Solo <@${tag.autor}> puede eliminar ese tag.`, flags: MessageFlags.Ephemeral });
  }
  datos.tags = datos.tags.filter((t) => t !== tag);
  guardar(datos);
  return i.reply(`Tag \`${tag.nombre}\` eliminado.`);
}

const acciones = {
  usar: (i) => {
    const tag = buscarTag(cargar().tags, i.options.getString('nombre'));
    return tag ? mandarTag(i, tag) : avisarQueNoExiste(i);
  },
  list: listar,
  add: agregar,
  remove: quitar,
  random: (i) => {
    const { tags } = cargar();
    if (!tags.length) return i.reply({ content: 'Todavía no hay tags.', flags: MessageFlags.Ephemeral });
    const tag = tags[Math.floor(Math.random() * tags.length)];
    return mandarTag(i, tag, `🎲 \`${tag.nombre}\``);
  },
  migrate: migrar,
};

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
    return cargar().migracion === 'pendiente';
  } catch (error) {
    console.error('No pude leer tags.json:', error); // los demás comandos del bot deben seguir funcionando
    return false;
  }
}

// "migrate" solo aparece mientras haya tags de NotSoBot sin revisar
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
    ? [subcomando('migrate', 'Revisa los tags de NotSoBot y elimina los rotos. Solo funciona una vez')]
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
