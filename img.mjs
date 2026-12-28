import { ApplicationCommandOptionType, ButtonStyle, ComponentType, MessageFlags, TextInputStyle } from 'discord.js';

const INACTIVIDAD = 2 * 60_000; // los botones se quitan tras 2 minutos sin uso
const DURACION_MAXIMA = 14 * 60_000; // Discord deja editar la respuesta durante 15 minutos

const esEnlace = (texto) => /^https?:\/\//i.test(texto ?? '');

function pedirSerpApi(texto, clave, signal) {
  const params = new URLSearchParams({ engine: 'google_images', q: texto, hl: 'es', safe: 'active', api_key: clave });
  return fetch(`https://serpapi.com/search.json?${params}`, { signal });
}

function pedirSerper(texto, clave, signal) {
  return fetch('https://google.serper.dev/images', {
    method: 'POST',
    headers: { 'X-API-KEY': clave, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: texto, hl: 'es', safe: 'active' }),
    signal,
  });
}

// Se usan en este orden: si una falla o se queda sin búsquedas, sigue la siguiente.
// Las que no tienen clave en el .env se saltan
const APIS = [
  { variable: 'SERPAPI_KEY', pedir: pedirSerpApi },
  { variable: 'SERPER_KEY', pedir: pedirSerper },
];

const apisConClave = () => APIS.filter((api) => process.env[api.variable]);

// Deja los resultados de las dos APIs con los mismos nombres
function leerResultados(data) {
  const lista = data.images_results // SerpApi
    ?? data.images?.map((r) => ({ ...r, original: r.imageUrl, thumbnail: r.thumbnailUrl })) // Serper
    ?? [];
  return lista.filter((r) => esEnlace(r.original) || esEnlace(r.thumbnail));
}

async function buscar(texto) {
  for (const { variable, pedir } of apisConClave()) {
    try {
      const res = await pedir(texto, process.env[variable], AbortSignal.timeout(20_000));
      const data = await res.json().catch(() => ({}));
      if (res.ok) return leerResultados(data);
      console.error(`/img: ${variable} respondió ${res.status}: ${data.error ?? data.message}`);
    } catch (error) {
      console.error(`/img: ${variable} falló: ${error.message}`);
    }
  }
  return null; // ninguna funcionó
}

// Algunos sitios no dejan mostrar su imagen fuera de su página; en ese caso se usa la miniatura
async function elegirImagen({ original, thumbnail }) {
  if (!esEnlace(thumbnail)) return original;
  if (!esEnlace(original)) return thumbnail;
  try {
    const res = await fetch(original, { signal: AbortSignal.timeout(3_000) });
    await res.body?.cancel(); // basta con las cabeceras
    const tipo = res.headers.get('content-type') ?? '';
    return res.ok && /^image\/(?!svg)/i.test(tipo) ? original : thumbnail;
  } catch {
    return thumbnail;
  }
}

function crearBotones(total) {
  const boton = (customId, label, style = ButtonStyle.Secondary) => ({ type: ComponentType.Button, style, customId, label });
  const cambiarImagen = [
    boton('img_anterior', '◀'),
    boton('img_siguiente', '▶'),
    boton('img_azar', '🎲'),
    boton('img_numero', '#'),
  ];
  return [{
    type: ComponentType.ActionRow,
    components: [...(total > 1 ? cambiarImagen : []), boton('img_borrar', '🗑️', ButtonStyle.Danger)],
  }];
}

// Abre una ventana para escribir un número; devuelve null si la cierran sin enviarla
async function pedirNumero(boton, total) {
  const customId = `img_ventana_${boton.id}`; // distinto cada vez, para no mezclar ventanas
  await boton.showModal({
    customId,
    title: 'Ir a una imagen',
    components: [{
      type: ComponentType.Label,
      label: `Número de imagen (1 a ${total})`,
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

export default {
  name: 'img',
  description: 'Busca imágenes en Google',
  options: [{
    name: 'texto',
    description: 'Lo que quieres buscar',
    type: ApplicationCommandOptionType.String,
    required: true,
    maxLength: 200,
  }],
  ejecutar: async (i) => {
    if (!apisConClave().length) {
      return i.reply({ content: 'Falta configurar `SERPAPI_KEY` o `SERPER_KEY` en el bot.', flags: MessageFlags.Ephemeral });
    }

    const texto = i.options.getString('texto');
    await i.deferReply();

    const resultados = await buscar(texto);
    if (!resultados) return i.editReply('No pude buscar imágenes o se acabaron las búsquedas, intenta más tarde.');
    if (!resultados.length) return i.editReply('No encontré imágenes de eso.');

    const crearEmbed = async (pagina) => {
      const r = resultados[pagina];
      r.elegida ??= await elegirImagen(r); // se guarda por si vuelven a esta página
      return {
        author: { name: `🔎 ${texto}` },
        title: r.title?.slice(0, 256) || 'Sin título',
        url: esEnlace(r.link) ? r.link : undefined,
        color: 0x4285f4,
        image: { url: r.elegida },
        footer: { text: [`${pagina + 1} de ${resultados.length}`, r.source].filter(Boolean).join(' · ') },
      };
    };

    const total = resultados.length;
    let pagina = 0;
    const mensaje = await i.editReply({ embeds: [await crearEmbed(pagina)], components: crearBotones(total) });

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
      // Si mientras tanto cambiaron de imagen o borraron el mensaje, esta ya no se muestra
      if (nueva === pagina && !colector.ended) await i.editReply({ embeds: [embed] });
    };

    const avisar = (pulsado, content) => pulsado.reply({ content, flags: MessageFlags.Ephemeral });

    const acciones = {
      img_anterior: (boton) => irA((pagina - 1 + total) % total, boton),
      img_siguiente: (boton) => irA((pagina + 1) % total, boton),
      // Suma entre 1 y total - 1, así nunca repite la imagen actual
      img_azar: (boton) => irA((pagina + 1 + Math.floor(Math.random() * (total - 1))) % total, boton),
      img_numero: async (boton) => {
        const ventana = await pedirNumero(boton, total);
        if (!ventana) return;
        if (colector.ended) return avisar(ventana, 'Esta búsqueda ya terminó.');
        colector.resetTimer({ time: limite - Date.now() }); // escribir el número también cuenta como uso

        const escrito = ventana.fields.getTextInputValue('numero').trim();
        const numero = /^\d+$/.test(escrito) ? Number(escrito) : 0;
        if (numero < 1 || numero > total) return avisar(ventana, `Escribe un número del 1 al ${total}.`);
        await irA(numero - 1, ventana);
      },
      img_borrar: async (boton) => {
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
        console.error('Error en los botones de /img:', error);
      }
    });

    colector.on('end', (_, motivo) => {
      if (motivo === 'borrado') return;
      // Falla si borraron el mensaje de otra forma, y no importa
      i.editReply({ components: [] }).catch(() => {});
    });
  },
};
