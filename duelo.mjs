import { ApplicationCommandOptionType, ButtonStyle, ComponentType, MessageFlags } from 'discord.js';
import { guardarDuelo, verMarcador } from './historial.mjs';

const VIDA = 100;
const ENERGIA = 2; // rondas ganadas para poder usar el especial
const MAX_RONDAS = 10; // junto con TURNO evita pasar los 15 minutos que Discord deja editar la respuesta
const TURNO = 60_000; // tiempo para aceptar el reto y para elegir en cada ronda
const PROB_CRITICO = 0.15;
const PROB_EVENTO = 0.35;
const CURACION = 20;

// En las frases, {g} es quien gana la ronda y {p} quien la pierde
const JUGADAS = {
  ataque: {
    nombre: 'Ataque',
    emoji: '⚔️',
    leGanaA: ['fuerte'],
    dano: [15, 25],
    frases: [
      '{g} pegó primero mientras {p} seguía cargando su golpe.',
      '{p} se tardó tanto en cargar que {g} le pegó y le sobró tiempo.',
      '{p} alcanzó a decir no papu :"v antes de que {g} le pegara.',
      '{g} interrumpió a {p} con un golpe directo a la dignidad.',
      '{p} se proyectó a media pelea y {g} aprovechó para pegarle.',
    ],
  },
  fuerte: {
    nombre: 'Golpe fuerte',
    emoji: '💥',
    leGanaA: ['defensa'],
    dano: [22, 32],
    frases: [
      '{g} le partió el escudo a {p} como si fuera de cartón.',
      '{p} se cubrió, pero {g} le pegó con todo y escudo.',
      '{g} mandó a volar a {p} con escudo incluido.',
      '{p} dijo "noespatanto" y {g} le rompió el escudo en la cara.',
    ],
  },
  defensa: {
    nombre: 'Defensa',
    emoji: '🛡️',
    leGanaA: ['ataque'],
    dano: [12, 22],
    frases: [
      '{g} bloqueó el ataque y le devolvió el golpe a {p}.',
      '{p} atacó y se estrelló contra el escudo de {g}.',
      '{g} ni se movió. {p} todavía se está sobando la mano.',
    ],
  },
  especial: {
    nombre: 'Especial',
    emoji: '🌟',
    leGanaA: ['ataque', 'fuerte', 'defensa'],
    dano: [30, 40],
    frases: [
      '{g} soltó su golpe especial y {p} vio pasar toda su vida.',
      '{g} brilló, gritó algo en japonés y {p} salió volando.',
      '{p} no supo ni qué le pegó. Fue el especial de {g}.',
      '{g} le preguntó a {p} si quería pasar un "bad time" y no esperó la respuesta.',
      '{g} le pegó tan fuerte a {p} que terminó contando sus traumas. Buena proyectada.',
    ],
  },
};

const FRASES_CHOQUE = [
  'Los dos pensaron lo mismo y chocaron de frente.',
  'Se pegaron al mismo tiempo. Nadie quedó contento.',
  'Choque total, a los dos les dolió.',
  'Los dos dijeron "noespatanto", pero sí les dolió.',
];
const FRASES_DOBLE_DEFENSA = [
  'Ambos se defienden, quedaron :chens:',
  'Doble defensa. El público empieza a bostezar.',
];

// Cuando se acaba el tiempo. {g} es quien sí eligió y {p} quien no
const FRASES_ABANDONO = [
  '{p} se quedó pensando tanto que {g} ganó sin despeinarse.',
  '{p} se fue por los cigarros y no volvió. {g} gana por abandono.',
  '{g} se cansó de esperar a {p} y se llevó el duelo.',
];
const FRASES_NADIE = [
  'Los dos se quedaron dormidos a media pelea. El duelo se cancela.',
  'Nadie se movió en un minuto. El público pidió su reembolso y se fue.',
];
const FRASES_SIN_RESPUESTA = [
  '{p} dejó en visto el reto de {g}.',
  '{g} se quedó esperando y {p} nunca apareció.',
];

// Se anuncian al empezar la ronda y solo duran esa ronda
const EVENTOS = {
  doble: '🔥 **Daño doble:** todos los golpes de esta ronda duelen el doble.',
  critico: '🎯 **Crítico seguro:** quien gane esta ronda pega crítico.',
  pocion: `🧪 **Poción:** quien gane esta ronda se cura ${CURACION} de vida.`,
  rayo: '⚡ **Rayo:** quien gane esta ronda llena su energía.',
};

const REGLAS = [
  '⚔️ Ataque le gana a 💥 Golpe fuerte',
  '💥 Golpe fuerte le gana a 🛡️ Defensa',
  '🛡️ Defensa le gana a ⚔️ Ataque',
  `🌟 Especial les gana a todas (necesita ${ENERGIA} ⚡)`,
].join('\n');

const alAzar = (lista) => lista[Math.floor(Math.random() * lista.length)];
const ponerNombres = (frase, g, p) => frase.replaceAll('{g}', `<@${g.id}>`).replaceAll('{p}', `<@${p.id}>`);
const entre = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

function crearBarra(vida) {
  const llenos = Math.ceil(vida / (VIDA / 10));
  const color = vida > 50 ? '🟩' : vida > 25 ? '🟨' : '🟥';
  return color.repeat(llenos) + '⬛'.repeat(10 - llenos);
}

const crearFila = (...botones) => [{
  type: ComponentType.ActionRow,
  components: botones.map(([customId, label, emoji, style, disabled = false]) => (
    { type: ComponentType.Button, customId, label, emoji: { name: emoji }, style, disabled }
  )),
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

    const jugadores = [i.user, rival].map(({ id }) => ({ id, vida: VIDA, energia: 0, jugada: null }));
    const [retador, retado] = jugadores;
    const botId = i.client.user.id;
    let ronda = 0; // 0 mientras no acepten el reto
    let evento = null; // clave de EVENTOS, si hay uno en esta ronda
    let resumen = ''; // lo que pasó en la última ronda
    let final = null; // texto con el resultado cuando el duelo termina
    let limite;
    let reloj;
    let colector;

    // Discord no convierte los :emojis: que escribe un bot, hay que mandarlos con su ID
    const ponerEmojis = (frase) => frase.replace(/:(\w+):/g, (texto, nombre) => (
      i.guild?.emojis.cache.find((e) => e.name === nombre)?.toString() ?? texto
    ));

    const crearHistorial = () => {
      const marcador = verMarcador(botId, retador.id, retado.id);
      if (!marcador) return [];
      const victorias = jugadores.map(({ id }) => `<@${id}> **${marcador[id]}**`).join(' · ');
      return [{ name: '📜 Historial entre ustedes', value: `${victorias} · Empates **${marcador.empates}**` }];
    };

    const crearMensaje = () => {
      const cuenta = `<t:${Math.floor(limite / 1000)}:R>`;
      if (!ronda) {
        return {
          embeds: [{
            title: '⚔️ Duelo',
            description: final ?? `<@${retador.id}> retó a <@${retado.id}>.\nEl reto vence ${cuenta}.`,
            color: 0xed4245,
            fields: final ? [] : [
              { name: 'Cómo se juega', value: `Los dos tienen ${VIDA} de vida y eligen su jugada en secreto. Ganar una ronda da 1 ⚡.` },
              { name: '¿Quién le gana a quién?', value: REGLAS },
              ...crearHistorial(),
            ],
          }],
          components: final ? [] : crearFila(
            ['duelo_aceptar', 'Aceptar', '✅', ButtonStyle.Success],
            ['duelo_rechazar', 'Rechazar', '✖️', ButtonStyle.Danger],
          ),
        };
      }

      const marcador = jugadores.map(({ id, vida, energia, jugada }) => {
        const estado = final ? '' : jugada ? ' · ✅ ya eligió' : ' · 🤔 eligiendo';
        return `<@${id}>${estado}\n${crearBarra(vida)} **${vida}** · ⚡ ${energia}/${ENERGIA}`;
      });
      const partes = [
        marcador.join('\n'),
        resumen,
        !final && EVENTOS[evento],
        final ?? `Elijan su jugada, el tiempo se acaba ${cuenta}.`,
      ];
      const hayEspecial = jugadores.some((j) => j.energia >= ENERGIA);
      return {
        embeds: [{
          title: final ? '⚔️ Fin del duelo' : `⚔️ Duelo · Ronda ${ronda} de ${MAX_RONDAS}`,
          description: partes.filter(Boolean).join('\n\n'),
          color: final ? 0xfee75c : 0xed4245,
          fields: final ? crearHistorial() : [{ name: '¿Quién le gana a quién?', value: REGLAS }],
        }],
        // El número de ronda evita que un doble clic cuente para la ronda siguiente
        components: final ? [] : crearFila(...Object.entries(JUGADAS).map(
          ([clave, { nombre, emoji }]) => (clave === 'especial'
            ? [`duelo_${clave}_${ronda}`, nombre, emoji, ButtonStyle.Primary, !hayEspecial]
            : [`duelo_${clave}_${ronda}`, nombre, emoji, ButtonStyle.Secondary])
        )),
      };
    };

    const terminar = (texto) => {
      final = texto;
      colector.stop();
    };

    // Termina y lo suma al historial. Sin ganador es un empate
    const terminarYGuardar = (texto, ganador = null) => {
      terminar(texto);
      try {
        guardarDuelo(botId, retador.id, retado.id, ganador?.id ?? null);
      } catch (error) {
        console.error('No pude guardar el duelo:', error); // el resultado se muestra igual
      }
    };

    const seAcaboElTiempo = () => {
      const listo = jugadores.find((j) => j.jugada);
      if (!ronda) {
        terminar(`⏰ ${ponerNombres(alAzar(FRASES_SIN_RESPUESTA), retador, retado)}`);
      } else if (listo) {
        const ausente = jugadores.find((j) => j !== listo);
        terminarYGuardar(`⏰ ${ponerNombres(alAzar(FRASES_ABANDONO), listo, ausente)}\n🏆 ¡Gana <@${listo.id}>!`, listo);
      } else {
        terminar(`⏰ ${alAzar(FRASES_NADIE)}`);
      }
      i.editReply(crearMensaje()).catch((error) => console.error('Error al cerrar /duelo:', error));
    };

    const iniciarReloj = () => {
      clearTimeout(reloj);
      limite = Date.now() + TURNO;
      reloj = setTimeout(seAcaboElTiempo, TURNO);
    };

    const siguienteRonda = () => {
      ronda++;
      evento = ronda > 1 && Math.random() < PROB_EVENTO ? alAzar(Object.keys(EVENTOS)) : null;
      for (const j of jugadores) j.jugada = null;
      iniciarReloj();
    };

    const quitarVida = (jugador, dano) => {
      const total = evento === 'doble' ? dano * 2 : dano;
      jugador.vida = Math.max(0, jugador.vida - total);
      return total;
    };

    // Los dos eligieron lo mismo
    const chocar = (jugada) => {
      if (jugada === 'defensa') return ponerEmojis(alAzar(FRASES_DOBLE_DEFENSA));
      const dano = entre(5, 10);
      const [quitado] = jugadores.map((j) => quitarVida(j, dano));
      return `${alAzar(FRASES_CHOQUE)}\nLos dos pierden **${quitado}** de vida.`;
    };

    const golpear = (gana, pierde) => {
      const { dano, frases } = JUGADAS[gana.jugada];
      const critico = evento === 'critico' || Math.random() < PROB_CRITICO;
      const quitado = quitarVida(pierde, Math.round(entre(...dano) * (critico ? 1.5 : 1)));
      const lineas = [
        ponerNombres(alAzar(frases), gana, pierde),
        `${critico ? '💢 **¡Crítico!** ' : ''}<@${pierde.id}> pierde **${quitado}** de vida.`,
      ];

      // El especial gasta la energía, así que ganar con él no la carga
      if (gana.jugada !== 'especial') gana.energia = Math.min(ENERGIA, gana.energia + 1);
      if (evento === 'rayo') {
        gana.energia = ENERGIA;
        lineas.push(`⚡ <@${gana.id}> llenó su energía.`);
      }
      if (evento === 'pocion') {
        const antes = gana.vida;
        gana.vida = Math.min(VIDA, gana.vida + CURACION);
        if (gana.vida > antes) lineas.push(`🧪 <@${gana.id}> recupera **${gana.vida - antes}** de vida.`);
      }
      return lineas.join('\n');
    };

    const resolverRonda = () => {
      const [a, b] = jugadores;
      const eligieron = jugadores.map((j) => `<@${j.id}> ${JUGADAS[j.jugada].emoji}`).join(' contra ');
      for (const j of jugadores) if (j.jugada === 'especial') j.energia = 0;

      let relato;
      if (a.jugada === b.jugada) relato = chocar(a.jugada);
      else if (JUGADAS[a.jugada].leGanaA.includes(b.jugada)) relato = golpear(a, b);
      else relato = golpear(b, a);
      resumen = `**Ronda ${ronda}:** ${eligieron}\n${relato}`;

      const enPie = jugadores.filter((j) => j.vida);
      if (!enPie.length) return terminarYGuardar('🤝 ¡Cayeron los dos! El duelo queda en empate.');
      if (enPie.length === 1) return terminarYGuardar(`🏆 ¡Gana <@${enPie[0].id}>!`, enPie[0]);
      if (ronda < MAX_RONDAS) return siguienteRonda();
      if (a.vida === b.vida) return terminarYGuardar('🤝 Se acabaron las rondas y quedaron empatados.');
      const ganador = a.vida > b.vida ? a : b;
      terminarYGuardar(`🏆 Se acabaron las rondas. ¡Gana <@${ganador.id}> por tener más vida!`, ganador);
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
      if (accion === 'especial' && jugador.energia < ENERGIA) return `Te falta energía: tienes ${jugador.energia} de ${ENERGIA} ⚡.`;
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
