import { ApplicationCommandOptionType, MessageFlags, Routes } from 'discord.js';

// Se puede cambiar en el .env, por ejemplo si hay dos bots en el mismo server
export const PREFIJO = process.env.PREFIJO || '.';

const ESCRIBIENDO = 9_000; // el aviso de "escribiendo..." dura 10 segundos
const MAX_ESCRIBIENDO = 5 * 60_000;
export const MENSAJES_ATRAS = 50; // cuántos se revisan para usar lo último que mandaron

// "Message Content Intent" se activa en el portal de Discord. Pedirlo sin activarlo no deja encender el bot
const PERMISOS_DE_LEER = (1 << 18) | (1 << 19);

export async function puedeLeerMensajes(rest) {
  try {
    const { flags } = await rest.get(Routes.currentApplication());
    return Boolean(flags & PERMISOS_DE_LEER);
  } catch (error) {
    console.error('No pude revisar si el bot puede leer mensajes:', error);
    return false;
  }
}

// Hace que un mensaje se use igual que un comando con /, así cada comando se escribe una sola vez
function crearInteraccion(mensaje, nombre) {
  let respuesta = null;
  let escribiendo = null;
  const valores = {};
  const leer = (opcion) => valores[opcion] ?? null;

  // Los mensajes normales no pueden ser privados. Tampoco se menciona a quien usó el comando
  const preparar = (contenido) => {
    const { flags, withResponse, ...datos } = typeof contenido === 'string' ? { content: contenido } : contenido;
    return { ...datos, flags: flags === MessageFlags.Ephemeral ? undefined : flags };
  };
  const dejarDeEscribir = () => clearInterval(escribiendo);

  const i = {
    id: mensaje.id,
    commandName: nombre,
    client: mensaje.client,
    user: mensaje.author,
    member: mensaje.member,
    guild: mensaje.guild,
    channel: mensaje.channel,
    replied: false,
    deferred: false,
    valores,
    options: { getString: leer, getUser: (opcion) => leer(opcion)?.user ?? null, getMember: (opcion) => leer(opcion)?.member ?? null },

    reply: async (contenido) => {
      dejarDeEscribir();
      const datos = preparar(contenido);
      respuesta = await mensaje.reply({
        failIfNotExists: false, // si borraron el mensaje, contesta de todos modos
        ...datos,
        allowedMentions: { ...(datos.allowedMentions ?? { parse: ['users'] }), repliedUser: false },
      });
      i.replied = true;
      return { resource: { message: respuesta } };
    },
    deferReply: async () => {
      i.deferred = true;
      const avisar = () => mensaje.channel.sendTyping().catch(() => {}); // si falla, no importa
      const inicio = Date.now();
      escribiendo = setInterval(() => (Date.now() - inicio > MAX_ESCRIBIENDO ? dejarDeEscribir() : avisar()), ESCRIBIENDO);
      await avisar();
    },
    editReply: async (contenido) => {
      if (respuesta) respuesta = await respuesta.edit(preparar(contenido));
      else await i.reply(contenido);
      return respuesta;
    },
    fetchReply: async () => respuesta,
    deleteReply: () => respuesta.delete(),
  };
  return i;
}

// Acepta una mención o un ID
export async function buscarUsuario(mensaje, texto) {
  const id = texto.match(/^(?:<@!?(\d+)>|(\d{17,20}))$/)?.slice(1).find(Boolean);
  const user = id && await mensaje.client.users.fetch(id).catch(() => null);
  return user ? { user, member: await mensaje.guild.members.fetch(id).catch(() => null) } : null;
}

// Revisa los últimos mensajes del canal, del más nuevo al más viejo, y devuelve lo primero que encuentre "buscar".
// "antesDe" es el mensaje del comando, para no contarlo
export async function buscarEnChat(canal, buscar, antesDe) {
  try {
    const mensajes = await canal.messages.fetch({ limit: MENSAJES_ATRAS, before: antesDe });
    for (const mensaje of mensajes.values()) {
      const encontrado = buscar(mensaje);
      if (encontrado) return encontrado;
    }
  } catch (error) {
    console.error('No pude leer los mensajes del canal:', error); // puede faltar el permiso "Leer el historial de mensajes"
  }
  return null;
}

// Pone lo escrito en la opción del comando. Si algo está mal, devuelve el aviso
async function leerOpcion(i, mensaje, comando, texto) {
  const opcion = comando.options?.[0];
  if (!opcion) return null;
  if (!texto) return opcion.required ? `Falta un dato. Se usa así: \`${PREFIJO}${i.commandName} [${opcion.name}]\`` : null;

  if (opcion.type === ApplicationCommandOptionType.User) {
    i.valores[opcion.name] = await buscarUsuario(mensaje, texto);
    return i.valores[opcion.name] ? null : 'No encontré a esa persona. Menciónala con @.';
  }
  if (texto.length > opcion.maxLength) return `Eso es muy largo, el máximo es de ${opcion.maxLength} letras.`;
  i.valores[opcion.name] = texto.replace(/^<(https?:\/\/\S+)>$/, '$1'); // <enlace> evita la vista previa en Discord
  return null;
}

// Devuelve { comando, texto } si el mensaje usa un comando del bot, o null
export function leerComando(comandos, mensaje) {
  if (mensaje.author.bot || mensaje.guildId !== process.env.GUILD_ID) return null;
  if (!mensaje.content.startsWith(PREFIJO)) return null;

  const [, nombre, texto] = mensaje.content.slice(PREFIJO.length).match(/^(\S*)\s*([\s\S]*)$/);
  // Los que tienen "type" son de menú, no se escriben
  const comando = comandos.find((c) => !c.type && c.name === nombre.toLowerCase());
  return comando ? { comando, texto: texto.trim() } : null;
}

export async function usarComando(ejecutar, { comando, texto }, mensaje, avisarError) {
  const i = crearInteraccion(mensaje, comando.name);
  // Un error sin capturar aquí cerraría el bot
  try {
    if (comando.ejecutarConPrefijo) return await comando.ejecutarConPrefijo(i, texto, mensaje);
    const aviso = await leerOpcion(i, mensaje, comando, texto);
    await (aviso ? i.reply(aviso) : ejecutar(comando, i));
  } catch (error) {
    console.error(`Error en ${PREFIJO}${comando.name}:`, error);
    await avisarError(i);
  }
}
