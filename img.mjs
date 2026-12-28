import { ApplicationCommandOptionType, ButtonStyle, ComponentType, MessageFlags } from 'discord.js';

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

function crearBotones() {
  const boton = (customId, label) => ({ type: ComponentType.Button, style: ButtonStyle.Secondary, customId, label });
  return [{ type: ComponentType.ActionRow, components: [boton('img_anterior', '◀'), boton('img_siguiente', '▶')] }];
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

    let pagina = 0;
    const mensaje = await i.editReply({
      embeds: [await crearEmbed(pagina)],
      components: resultados.length > 1 ? crearBotones() : [],
    });
    if (resultados.length === 1) return;

    const colector = mensaje.createMessageComponentCollector({
      componentType: ComponentType.Button,
      idle: INACTIVIDAD,
      time: DURACION_MAXIMA,
    });

    colector.on('collect', async (boton) => {
      // Un error sin capturar aquí cerraría el bot
      try {
        if (boton.user.id !== i.user.id) {
          return await boton.reply({ content: 'Solo quien hizo la búsqueda puede cambiar la imagen.', flags: MessageFlags.Ephemeral });
        }
        const paso = boton.customId === 'img_siguiente' ? 1 : -1;
        const nueva = pagina = (pagina + paso + resultados.length) % resultados.length;
        await boton.deferUpdate();
        const embed = await crearEmbed(nueva);
        // Si mientras tanto pulsaron otra vez, solo se muestra la última página
        if (nueva === pagina) await i.editReply({ embeds: [embed] });
      } catch (error) {
        console.error('Error en los botones de /img:', error);
      }
    });

    colector.on('end', () => {
      // Falla si borraron el mensaje, y no importa
      i.editReply({ components: [] }).catch(() => {});
    });
  },
};
