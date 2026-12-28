import { ApplicationCommandOptionType, ButtonStyle, ComponentType, MessageFlags } from 'discord.js';

const VIDAS = 3;
const MAX_RONDAS = 10; // junto con TURNO evita pasar los 15 minutos que Discord deja editar la respuesta
const TURNO = 60_000; // tiempo para aceptar el reto y para elegir en cada ronda

// Cada jugada le gana a una y pierde contra la otra
const JUGADAS = {
  ataque: { nombre: 'Ataque', emoji: '⚔️', leGanaA: 'fuerte', texto: 'atacó antes de que saliera el golpe fuerte' },
  fuerte: { nombre: 'Golpe fuerte', emoji: '💥', leGanaA: 'defensa', texto: 'rompió la defensa' },
  defensa: { nombre: 'Defensa', emoji: '🛡️', leGanaA: 'ataque', texto: 'bloqueó el ataque y contraatacó' },
};

const REGLAS = '⚔️ le gana a 💥 · 💥 le gana a 🛡️ · 🛡️ le gana a ⚔️';

const crearFila = (...botones) => [{
  type: ComponentType.ActionRow,
  components: botones.map(([customId, label, emoji, style]) => ({ type: ComponentType.Button, customId, label, emoji: { name: emoji }, style })),
}];

export default {
  name: 'duelo',
  description: 'Reta a alguien a un duelo',
  options: [{
    name: 'usuario',
    description: 'A quién quieres retar',
    type: ApplicationCommandOptionType.User,
    required: true,
  }],
  ejecutar: async (i) => {
    const rival = i.options.getUser('usuario');
    const rechazar = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
    if (rival.id === i.user.id) return rechazar('No puedes retarte a ti mismo.');
    if (rival.bot) return rechazar('No puedes retar a un bot.');
    if (!i.options.getMember('usuario')) return rechazar('Esa persona no está en el server.');

    const jugadores = [i.user, rival].map(({ id }) => ({ id, vidas: VIDAS, jugada: null }));
    const [retador, retado] = jugadores;
    let ronda = 0; // 0 mientras no acepten el reto
    let resumen = ''; // lo que pasó en la última ronda
    let final = null; // texto con el resultado cuando el duelo termina
    let limite;
    let reloj;
    let colector;

    const crearMensaje = () => {
      const cuenta = `<t:${Math.floor(limite / 1000)}:R>`;
      if (!ronda) {
        return {
          embeds: [{
            title: '⚔️ Duelo',
            description: final ?? `<@${retador.id}> retó a <@${retado.id}>.\nEl reto vence ${cuenta}.`,
            color: 0xed4245,
            fields: final ? [] : [{ name: 'Reglas', value: `${VIDAS} vidas cada uno. Quien pierde la ronda pierde una vida.\n${REGLAS}` }],
          }],
          components: final ? [] : crearFila(
            ['duelo_aceptar', 'Aceptar', '✅', ButtonStyle.Success],
            ['duelo_rechazar', 'Rechazar', '✖️', ButtonStyle.Danger],
          ),
        };
      }

      const marcador = jugadores.map(({ id, vidas, jugada }) => {
        const estado = final ? '' : jugada ? ' · ✅ ya eligió' : ' · 🤔 eligiendo';
        return `${'❤️'.repeat(vidas)}${'🖤'.repeat(VIDAS - vidas)} <@${id}>${estado}`;
      });
      return {
        embeds: [{
          title: final ? '⚔️ Fin del duelo' : `⚔️ Duelo · Ronda ${ronda} de ${MAX_RONDAS}`,
          description: [marcador.join('\n'), resumen, final ?? `Elijan su jugada, el tiempo se acaba ${cuenta}.`].filter(Boolean).join('\n\n'),
          color: final ? 0xfee75c : 0xed4245,
          footer: final ? undefined : { text: REGLAS },
        }],
        // El número de ronda evita que un doble clic cuente para la ronda siguiente
        components: final ? [] : crearFila(...Object.entries(JUGADAS).map(
          ([clave, { nombre, emoji }]) => [`duelo_${clave}_${ronda}`, nombre, emoji, ButtonStyle.Secondary]
        )),
      };
    };

    const terminar = (texto) => {
      final = texto;
      colector.stop();
    };

    const seAcaboElTiempo = () => {
      const listos = jugadores.filter((j) => j.jugada);
      if (!ronda) terminar(`<@${retado.id}> no respondió al reto de <@${retador.id}>.`);
      else if (listos.length) terminar(`⏰ El otro no eligió a tiempo. 🏆 ¡Gana <@${listos[0].id}>!`);
      else terminar('⏰ Nadie eligió a tiempo, el duelo se canceló.');
      i.editReply(crearMensaje()).catch((error) => console.error('Error al cerrar /duelo:', error));
    };

    const iniciarReloj = () => {
      clearTimeout(reloj);
      limite = Date.now() + TURNO;
      reloj = setTimeout(seAcaboElTiempo, TURNO);
    };

    const siguienteRonda = () => {
      ronda++;
      for (const j of jugadores) j.jugada = null;
      iniciarReloj();
    };

    const resolverRonda = () => {
      const [a, b] = jugadores;
      const eligieron = jugadores.map((j) => `<@${j.id}> ${JUGADAS[j.jugada].emoji}`).join(' contra ');
      if (a.jugada === b.jugada) {
        resumen = `**Ronda ${ronda}:** ${eligieron}\nEmpate, nadie pierde vidas.`;
      } else {
        const [gana, pierde] = JUGADAS[a.jugada].leGanaA === b.jugada ? [a, b] : [b, a];
        pierde.vidas--;
        resumen = `**Ronda ${ronda}:** ${eligieron}\n<@${gana.id}> ${JUGADAS[gana.jugada].texto}.`;
        if (!pierde.vidas) return terminar(`🏆 ¡Gana <@${gana.id}>!`);
      }

      if (ronda < MAX_RONDAS) return siguienteRonda();
      if (a.vidas === b.vidas) return terminar('🤝 Se acabaron las rondas y quedaron empatados.');
      terminar(`🏆 Se acabaron las rondas. ¡Gana <@${(a.vidas > b.vidas ? a : b).id}> por tener más vidas!`);
    };

    // Cambia el duelo según el botón. Si no se puede usar, devuelve el motivo
    const pulsar = (id, customId) => {
      const jugador = jugadores.find((j) => j.id === id);
      if (!jugador) return 'Este duelo no es tuyo.';

      const [, accion, numero] = customId.split('_');
      if (accion === 'aceptar' || accion === 'rechazar') {
        if (ronda) return; // clic atrasado, el duelo ya empezó
        if (accion === 'aceptar') {
          if (jugador !== retado) return 'Espera a que la otra persona acepte.';
          siguienteRonda();
        } else {
          terminar(jugador === retado
            ? `<@${retado.id}> rechazó el duelo de <@${retador.id}>.`
            : `<@${retador.id}> canceló el reto.`);
        }
        return;
      }

      if (Number(numero) !== ronda) return; // clic atrasado de otra ronda
      if (jugador.jugada) return 'Ya elegiste, espera a tu rival.';
      jugador.jugada = accion;
      if (jugadores.every((j) => j.jugada)) resolverRonda();
    };

    limite = Date.now() + TURNO;
    const respuesta = await i.reply({
      content: `<@${retado.id}>, te retaron a un duelo.`,
      allowedMentions: { users: [retado.id] },
      ...crearMensaje(),
      withResponse: true,
    });

    colector = respuesta.resource.message.createMessageComponentCollector({ componentType: ComponentType.Button });
    iniciarReloj();

    colector.on('collect', async (boton) => {
      // Un error sin capturar aquí cerraría el bot
      try {
        const aviso = pulsar(boton.user.id, boton.customId);
        if (aviso) return await boton.reply({ content: aviso, flags: MessageFlags.Ephemeral });
        await boton.deferUpdate();
        await i.editReply(crearMensaje());
      } catch (error) {
        console.error('Error en los botones de /duelo:', error);
      }
    });

    // También ocurre si borran el mensaje
    colector.on('end', () => clearTimeout(reloj));
  },
};
