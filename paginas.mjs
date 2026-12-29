import { ButtonStyle, ComponentType, MessageFlags, TextInputStyle } from 'discord.js';

const INACTIVIDAD = 2 * 60_000; // los botones se quitan tras 2 minutos sin uso
const DURACION_MAXIMA = 14 * 60_000; // Discord deja editar la respuesta durante 15 minutos

function crearBotones(total, extra) {
  const boton = (customId, label, style = ButtonStyle.Secondary) => ({ type: ComponentType.Button, style, customId, label });
  const cambiarPagina = [
    boton('pagina_anterior', '◀'),
    boton('pagina_siguiente', '▶'),
    boton('pagina_azar', '🎲'),
    boton('pagina_numero', '#'),
  ];
  const filas = [[...(total > 1 ? cambiarPagina : []), boton('pagina_borrar', '🗑️', ButtonStyle.Danger)]];
  if (extra) filas.push([boton('pagina_extra', extra.texto, ButtonStyle.Success)]); // en una fila solo caben 5
  return filas.map((components) => ({ type: ComponentType.ActionRow, components }));
}

// Abre una ventana para escribir un número; devuelve null si la cierran sin enviarla
async function pedirNumero(boton, total, nombre, titulo) {
  const customId = `pagina_ventana_${boton.id}`; // distinto cada vez, para no mezclar ventanas
  await boton.showModal({
    customId,
    title: titulo,
    components: [{
      type: ComponentType.Label,
      label: `Número de ${nombre} (1 a ${total})`,
      component: {
        type: ComponentType.TextInput,
        customId: 'numero',
        style: TextInputStyle.Short,
        maxLength: String(total).length,
        required: true,
      },
    }],
  });
  return boton.awaitModalSubmit({ filter: (v) => v.customId === customId, time: INACTIVIDAD }).catch(() => null);
}

// Muestra resultados de uno en uno, con botones para pasar entre ellos.
// "crearEmbed" recibe el número de página, desde 0. "nombre" y "titulo" son textos de la ventana del botón #.
// "extra" es opcional: agrega un botón { texto, alPulsar }, y alPulsar recibe el botón y la página actual
export async function mostrarPaginas(i, { total, crearEmbed, nombre, titulo, extra }) {
  let pagina = 0;
  const mensaje = await i.editReply({ embeds: [await crearEmbed(pagina)], components: crearBotones(total, extra) });

  const limite = Date.now() + DURACION_MAXIMA;
  const colector = mensaje.createMessageComponentCollector({
    componentType: ComponentType.Button,
    idle: INACTIVIDAD,
    time: DURACION_MAXIMA,
  });

  // "pulsado" es el botón o la ventana del número
  const irA = async (nueva, pulsado) => {
    pagina = nueva;
    await pulsado.deferUpdate();
    const embed = await crearEmbed(nueva);
    // Si mientras tanto cambiaron de página o borraron el mensaje, esta ya no se muestra
    if (nueva === pagina && !colector.ended) await i.editReply({ embeds: [embed] });
  };

  const avisar = (pulsado, content) => pulsado.reply({ content, flags: MessageFlags.Ephemeral });

  const acciones = {
    pagina_anterior: (boton) => irA((pagina - 1 + total) % total, boton),
    pagina_siguiente: (boton) => irA((pagina + 1) % total, boton),
    // Suma entre 1 y total - 1, así nunca repite la página actual
    pagina_azar: (boton) => irA((pagina + 1 + Math.floor(Math.random() * (total - 1))) % total, boton),
    pagina_numero: async (boton) => {
      const ventana = await pedirNumero(boton, total, nombre, titulo);
      if (!ventana) return;
      if (colector.ended) return avisar(ventana, 'Esta búsqueda ya terminó.');
      colector.resetTimer({ time: limite - Date.now() }); // escribir el número también cuenta como uso

      const escrito = ventana.fields.getTextInputValue('numero').trim();
      const numero = /^\d+$/.test(escrito) ? Number(escrito) : 0;
      if (numero < 1 || numero > total) return avisar(ventana, `Escribe un número del 1 al ${total}.`);
      await irA(numero - 1, ventana);
    },
    pagina_extra: (boton) => extra.alPulsar(boton, pagina),
    pagina_borrar: async (boton) => {
      await boton.deferUpdate();
      await i.deleteReply();
      colector.stop('borrado');
    },
  };

  colector.on('collect', async (boton) => {
    // Un error sin capturar aquí cerraría el bot
    try {
      if (boton.user.id !== i.user.id) {
        await avisar(boton, 'Solo quien hizo la búsqueda puede usar estos botones.');
      } else {
        await acciones[boton.customId]?.(boton);
      }
    } catch (error) {
      console.error(`Error en los botones de /${i.commandName}:`, error);
    }
  });

  colector.on('end', (_, motivo) => {
    if (motivo === 'borrado') return;
    // Falla si borraron el mensaje de otra forma, y no importa
    i.editReply({ components: [] }).catch(() => {});
  });
}
