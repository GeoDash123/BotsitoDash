import { Client, Events, GatewayIntentBits, ApplicationCommandOptionType, MessageFlags, REST } from 'discord.js';
import descargar, { NOMBRES_DE_SITIOS } from './descargar.mjs';
import audio from './audio.mjs';
import img from './img.mjs';
import youtube from './youtube.mjs';
import emoji from './emoji.mjs';
import avatar from './avatar.mjs';
import duelo from './duelo.mjs';
import historial from './historial.mjs';
import waifu from './waifu.mjs';
import editar, { resumen as resumenDeEditar } from './editar.mjs';
import tag, { guardarComoTag } from './tags.mjs';
import { PREFIJO, leerComando, puedeLeerMensajes, usarComando } from './prefijo.mjs';

const intents = [GatewayIntentBits.Guilds];
if (await puedeLeerMensajes(new REST().setToken(process.env.DISCORD_TOKEN))) {
  intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
} else {
  console.warn(`Los comandos con "${PREFIJO}" están apagados. Activa "Message Content Intent" en el portal de Discord y reinicia el bot.`);
}
const client = new Client({ intents });

const comandos = [
  {
    name: 'neko',
    description: 'Manda una neko al azar',
    ejecutar: async (i) => {
      await i.deferReply();

      try {
        const res = await fetch(
          `https://api.nekosia.cat/api/v1/images/catgirl?rating=safe&session=id&id=${i.user.id}`,
          { signal: AbortSignal.timeout(10_000) }
        );
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message);

        const artista = data.attribution?.artist?.username;

        await i.editReply({
          embeds: [{
            title: 'Neko 🐱',
            url: data.source?.url ?? undefined,
            color: data.colors?.main ? parseInt(data.colors.main.slice(1), 16) : undefined,
            image: { url: data.image.compressed.url },
            footer: { text: artista ? `Arte de ${artista}` : 'Vía Nekosia' },
          }],
        });
      } catch (error) {
        console.error(error);
        await i.editReply('No pude conseguir una neko, intenta de nuevo.');
      }
    },
  },
  {
    name: 'proyectarse',
    description: 'Te proyectas',
    ejecutar: (i) => {
      const gifs = [
        'https://media.giphy.com/media/DvRqzITM6Z6pODrW1Y/giphy.gif',
        'https://media.giphy.com/media/fGcbkQr33E8x4nFR8L/giphy.gif',
        'https://media.giphy.com/media/uYMTx6c51DKgoNuaeN/giphy.gif',
        'https://media.giphy.com/media/todf3yPtHPe5jgFArd/giphy.gif',
        'https://media.giphy.com/media/dlSgtDm2LCkHu3xbh9/giphy.gif',
        'https://media.giphy.com/media/8jGQVhsc20LN7ThIOQ/giphy.gif',
        'https://media.giphy.com/media/aAII8EtVv28aC4WZgJ/giphy.gif',
        'https://media.giphy.com/media/DQ6N8dq4DXEyTlDlaU/giphy.gif',
        'https://media.giphy.com/media/SyDmM89TjLE2shTsfY/giphy.gif',
        'https://media.giphy.com/media/bmvSjJJShLhaFP6Hmy/giphy.gif',
        'https://media.giphy.com/media/VHyjmdK0NyFctLvc96/giphy.gif',
        'https://media.giphy.com/media/otH9mqhJZV3SELARBe/giphy.gif',
        'https://media.giphy.com/media/q4eXnb3AanIivD6Q0j/giphy.gif',
        'https://media.giphy.com/media/823x6pHFCWgIPYJice/giphy.gif',
      ];
      const gif = gifs[Math.floor(Math.random() * gifs.length)];

      return i.reply({
        content: `*${i.user.displayName}* se está proyectando`,
        embeds: [{ image: { url: gif } }],
      });
    },
  },
  {
    name: 'theweeknd',
    description: 'Andrik sabe para que es',
    ejecutar: (i) => {
      const gifs = [
        'https://media.giphy.com/media/KB7Moe2Oj0BXeDjvDp/giphy.gif',
        'https://media.giphy.com/media/2KVfyCSkwyh4IWNHHk/giphy.gif',
      ];
      const gif = gifs[Math.floor(Math.random() * gifs.length)];

      return i.reply({
        content: `CUT TO THE WEEKND`,
        embeds: [{ image: { url: gif } }],
      });
    },
  },
  {
    name: 'decir',
    description: 'Repite lo que escribas',
    options: [
      {
        name: 'texto',
        description: 'Lo que quieres que diga',
        type: ApplicationCommandOptionType.String,
        required: true,
        maxLength: 2000, // lo máximo que admite un mensaje de Discord
      },
    ],
    responder: (i) => i.options.getString('texto'),
  },
    {
    name: 'ayuda',
    description: 'Muestra cómo usar el bot',
    ejecutar: (i) => i.reply({
      embeds: [{
        title: '📖 Cómo usar el bot',
        description: `Escribe \`/\` y elige un comando de la lista. Todos funcionan también con \`${PREFIJO}\`, por ejemplo \`${PREFIJO}neko\`.`,
        color: 0x5865f2,
        fields: [
          {
            name: '📥 Descargas',
            value: [
              '`/descargar [URL]` descarga un video (también `/download` y `/dl`)',
              `\`${PREFIJO}dl\` sin enlace usa el del mensaje al que respondes, o el último del chat`,
              '`/audio [URL]` extrae el audio en MP3',
              '`/saturar [URL]` extrae el audio y lo satura',
            ].join('\n'),
          },
          {
            name: '🎉 Diversión',
            value: [
              '`/img [TEXTO]` busca imágenes en Google',
              '`/yt [TEXTO]` busca videos en YouTube',
              `\`${PREFIJO}e [EMOJI]\` manda un emoji en grande (también \`/emoji\`)`,
              '`/avatar [USUARIO]` muestra el avatar de alguien',
              '`/duelo [USUARIO]` reta a alguien a un duelo',
              '`/historial` muestra las victorias en duelos',
              '`/neko` manda una neko al azar',
              '`/waifu` manda una streamer o waifu de anime para votar 👍, 👎 o ❓',
              '`/proyectarse` te proyectas con un GIF',
              '`/decir [TEXTO]` el bot repite lo que escribas',
              '`/theweeknd` no me acuerdo',
            ].join('\n'),
          },
          { name: '🖼️ Editar imágenes', value: resumenDeEditar },
          {
            name: '🏷️ Tags (`t` y `tag` hacen lo mismo)',
            value: [
              `\`${PREFIJO}t [NOMBRE]\` manda un tag (con slash es \`/t usar\`)`,
              `\`${PREFIJO}t list\` muestra todos, o solo los de quien menciones`,
              `\`${PREFIJO}t add [NOMBRE] [ENLACE]\` agrega uno nuevo`,
              `\`${PREFIJO}t add [NOMBRE]\` respondiendo a un mensaje, guarda lo que tenga`,
              `\`${PREFIJO}t remove [NOMBRE]\` elimina uno tuyo`,
              `\`${PREFIJO}t random\` manda uno al azar`,
              'También puedes mantener presionado un mensaje > Aplicaciones > Guardar como tag',
            ].join('\n'),
          },
          {
            name: 'ℹ️ Sobre las descargas',
            value: `Se pueden descargar de ${NOMBRES_DE_SITIOS}.`,
          },
        ],
      }],
      flags: MessageFlags.Ephemeral, // solo lo ve quien pidió la ayuda
    }),
  },
];

for (const name of ['descargar', 'download', 'dl']) {
  comandos.push({ ...descargar, name });
}

comandos.push(audio);

comandos.push(img);

comandos.push(youtube, { ...youtube, name: 'youtube', soloPrefijo: true });

comandos.push(emoji, { ...emoji, name: 'e', soloPrefijo: true });

comandos.push(avatar);

comandos.push(duelo, historial);

comandos.push(waifu);

comandos.push(tag, { ...tag, name: 't' }, guardarComoTag);

comandos.push(...editar);

comandos.push({ ...audio, name: 'saturar', description: 'Extrae el audio y lo satura' });

client.once(Events.ClientReady, async (c) => {
  const guild = await c.guilds.fetch(process.env.GUILD_ID);
  await guild.commands.set(
    comandos.filter((c) => !c.soloPrefijo).map(({ responder, ejecutar, ejecutarConPrefijo, autocompletar, alPulsar, ...datos }) => datos)
  );
  console.log(`Conectado como ${c.user.tag}`);
});

async function avisarError(interaction) {
  if (interaction.replied) return; // ya recibió su respuesta
  const content = 'Algo salió mal, intenta de nuevo.';
  try {
    if (interaction.deferred) await interaction.editReply(content);
    else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  } catch (error) {
    console.error('No pude avisar del error:', error);
  }
}

async function ejecutar(comando, interaction) {
  if (comando.ejecutar) {
    await comando.ejecutar(interaction);
  } else {
    await interaction.reply({
      content: comando.responder(interaction),
      allowedMentions: { parse: ['users'] }, // evita que /decir haga @everyone
    });
  }
}

client.on(Events.MessageCreate, async (mensaje) => {
  const usado = leerComando(comandos, mensaje);
  if (usado) await usarComando(ejecutar, usado, mensaje, avisarError);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton() && interaction.customId.startsWith('waifu:')) {
    try {
      await waifu.alPulsar(interaction);
    } catch (error) {
      console.error('Error en los botones de /waifu:', error);
      await avisarError(interaction);
    }
    return;
  }

  const comando = comandos.find((c) => c.name === interaction.commandName);
  if (!comando) return;

  if (interaction.isAutocomplete()) {
    try {
      await comando.autocompletar(interaction);
    } catch (error) {
      console.error(`Error en las sugerencias de /${interaction.commandName}:`, error);
    }
    return;
  }

  // Un error sin capturar aquí cerraría el bot
  try {
    await ejecutar(comando, interaction);
  } catch (error) {
    console.error(`Error en /${interaction.commandName}:`, error);
    await avisarError(interaction);
  }
});

client.login(process.env.DISCORD_TOKEN);