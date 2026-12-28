import { ApplicationCommandOptionType, ButtonStyle, ComponentType, MessageFlags } from 'discord.js';
import { guardarDuelo, verMarcador } from './historial.mjs';

const VIDA = 100;
const ENERGIA = 2; // turnos ganados para poder usar el especial
const TIEMPO = 60_000; // tiempo para aceptar el reto y para elegir en cada turno
const PROB_CRITICO = 0.15;
const PROB_EVENTO = 0.16; // se reparte entre los de EVENTOS
const PROB_QUIETO = 0.02;
const CURACION = 20;

// En las frases, {g} es quien gana el turno y {p} quien la pierde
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

// El aviso sale al empezar el turno y la frase cuando alguien lo gana. Solo duran ese turno
const EVENTOS = {
  doble: {
    aviso: '🔥 Alguien le echó picante a las armas. **Daño doble** en este turno.',
    frases: [
      '🔥 A {p} le ardió hasta el apellido.',
      '🔥 {p} sintió el golpe hasta en la cuenta de Steam.',
    ],
  },
  critico: {
    aviso: '🎯 Los dos se pusieron los lentes. Quien gane este turno pega **crítico seguro**.',
    frases: [
      '🎯 {g} le dio justo donde más duele, en el orgullo.',
      '🎯 {g} apuntó con los ojos cerrados y aun así le atinó a {p}.',
    ],
  },
  pocion: {
    aviso: `🧪 Huele a poción. Quien gane este turno **se cura ${CURACION}**.`,
    frases: [
      '🧪 {g} recordó que tenía una poción y se la tomó de un trago.',
      '🧪 {g} encontró una poción en la mochila. Estaba caducada, pero funcionó.',
    ],
  },
  rayo: {
    aviso: '⚡ Se viene una tormenta. Quien gane este turno **llena su energía**.',
    frases: [
      '⚡ A {g} le cayó un rayo y, en vez de morirse, se cargó.',
      '⚡ {g} metió los dedos en el enchufe y ahora brilla.',
    ],
  },
};
const FRASE_POCION_SOBRANTE = '🧪 {g} recordó que tenía una poción, pero ya estaba al máximo y la tiró.';

// Evento aparte y más raro: a uno de los dos no le toca jugar
const AVISO_QUIETO = '{p} SE QUEDO QUIETO y pierde turno 👀';
const FRASES_QUIETO = [
  '{p} se quedó contestándole 👀 y {g} le pegó gratis.',
  'A {p} lo regañaron y se está disculpando 👀 {g} no perdonó.',
  '{g} le pegó a {p} a medio mensaje. Todavía dice "escribiendo..." 👀',
];

const QUIETO = 'quieto'; // jugada de quien pierde el turno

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
  const color = vida > VIDA / 2 ? '🟩' : vida > VIDA / 4 ? '🟨' : '🟥';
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
    let turno = 0; // 0 mientras no acepten el reto
    let evento = null; // clave de EVENTOS, si hay uno en este turno
    let ultima = i; // interacción más reciente
    let cambios = Promise.resolve();
    let resumen = ''; // lo que pasó en la último turno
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
      if (!turno) {
        return {
          embeds: [{
            title: '⚔️ Duelo',
            description: final ?? `<@${retador.id}> retó a <@${retado.id}>.\nEl reto vence ${cuenta}.`,
            color: 0xed4245,
            fields: final ? [] : [
              { name: 'Cómo se juega', value: `Los dos tienen ${VIDA} de vida y eligen su jugada en secreto. Ganar un turno da 1 ⚡.` },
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
        let estado = jugada ? ' · ✅ ya eligió' : ' · 🤔 eligiendo';
        if (jugada === QUIETO) estado = ' · 👀 quieto';
        if (final) estado = '';
        return `<@${id}>${estado}\n${crearBarra(vida)} **${vida}** · ⚡ ${energia}/${ENERGIA}`;
      });
      const quieto = jugadores.find((j) => j.jugada === QUIETO);
      const partes = [
        marcador.join('\n'),
        resumen,
        !final && EVENTOS[evento]?.aviso,
        !final && quieto && `**${ponerNombres(AVISO_QUIETO, quieto, quieto)}**`,
        final ?? `${quieto ? `<@${jugadores.find((j) => j !== quieto).id}>, elige` : 'Elijan'} su jugada, el tiempo se acaba ${cuenta}.`,
      ];
      const hayEspecial = jugadores.some((j) => j.energia >= ENERGIA);
      return {
        embeds: [{
          title: final ? '⚔️ Fin del duelo' : `⚔️ Duelo · Turno ${turno}`,
          description: partes.filter(Boolean).join('\n\n'),
          color: final ? 0xfee75c : 0xed4245,
          fields: final ? crearHistorial() : [{ name: '¿Quién le gana a quién?', value: REGLAS }],
        }],
        // El número de turno evita que un doble clic cuente para el turno siguiente
        components: final ? [] : crearFila(...Object.entries(JUGADAS).map(
          ([clave, { nombre, emoji }]) => (clave === 'especial'
            ? [`duelo_${clave}_${turno}`, nombre, emoji, ButtonStyle.Primary, !hayEspecial]
            : [`duelo_${clave}_${turno}`, nombre, emoji, ButtonStyle.Secondary])
        )),
      };
    };

    // Discord solo deja editar durante 15 minutos con cada interacción, así que se usa la del último botón.
    // Los cambios van en fila para que uno viejo no tape a uno nuevo
    const actualizar = () => {
      cambios = cambios
        .then(() => ultima.editReply(crearMensaje()))
        .catch((error) => console.error('Error al actualizar /duelo:', error));
      return cambios;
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
      if (!turno) {
        terminar(`⏰ ${ponerNombres(alAzar(FRASES_SIN_RESPUESTA), retador, retado)}`);
      } else if (listo) {
        const ausente = jugadores.find((j) => j !== listo);
        terminarYGuardar(`⏰ ${ponerNombres(alAzar(FRASES_ABANDONO), listo, ausente)}\n🏆 ¡Gana <@${listo.id}>!`, listo);
      } else {
        terminar(`⏰ ${alAzar(FRASES_NADIE)}`);
      }
      actualizar();
    };

    const iniciarReloj = () => {
      clearTimeout(reloj);
      limite = Date.now() + TIEMPO;
      reloj = setTimeout(seAcaboElTiempo, TIEMPO);
    };

    const siguienteTurno = () => {
      turno++;
      evento = null;
      for (const j of jugadores) j.jugada = null;

      const suerte = Math.random();
      if (suerte < PROB_QUIETO) alAzar(jugadores).jugada = QUIETO;
      else if (suerte < PROB_QUIETO + PROB_EVENTO) evento = alAzar(Object.keys(EVENTOS));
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
      const relato = pierde.jugada === QUIETO ? FRASES_QUIETO : frases;
      const critico = evento === 'critico' || Math.random() < PROB_CRITICO;
      const quitado = quitarVida(pierde, Math.round(entre(...dano) * (critico ? 1.5 : 1)));
      const lineas = [
        ponerNombres(alAzar(relato), gana, pierde),
        `${critico ? '💢 **¡Crítico!** ' : ''}<@${pierde.id}> pierde **${quitado}** de vida.`,
      ];

      // El especial gasta la energía, así que ganar con él no la carga
      if (gana.jugada !== 'especial') gana.energia = Math.min(ENERGIA, gana.energia + 1);
      if (evento === 'rayo') gana.energia = ENERGIA;
      if (evento) {
        const sobra = evento === 'pocion' && gana.vida === VIDA;
        lineas.push(ponerNombres(sobra ? FRASE_POCION_SOBRANTE : alAzar(EVENTOS[evento].frases), gana, pierde));
      }
      if (evento === 'pocion' && gana.vida < VIDA) {
        const antes = gana.vida;
        gana.vida = Math.min(VIDA, gana.vida + CURACION);
        lineas.push(`<@${gana.id}> recupera **${gana.vida - antes}** de vida.`);
      }
      return lineas.join('\n');
    };

    const resolverTurno = () => {
      const [a, b] = jugadores;
      const eligieron = jugadores.map((j) => `<@${j.id}> ${JUGADAS[j.jugada]?.emoji ?? '👀'}`).join(' contra ');
      for (const j of jugadores) if (j.jugada === 'especial') j.energia = 0;

      let relato;
      if (a.jugada === b.jugada) relato = chocar(a.jugada);
      else if (b.jugada === QUIETO || JUGADAS[a.jugada]?.leGanaA.includes(b.jugada)) relato = golpear(a, b);
      else relato = golpear(b, a);
      resumen = `**Turno ${turno}:** ${eligieron}\n${relato}`;

      const enPie = jugadores.filter((j) => j.vida);
      if (!enPie.length) return terminarYGuardar('🤝 ¡Cayeron los dos! El duelo queda en empate.');
      if (enPie.length === 1) return terminarYGuardar(`🏆 ¡Gana <@${enPie[0].id}>!`, enPie[0]);
      siguienteTurno();
    };

    // Cambia el duelo según el botón. Si no se puede usar, devuelve el motivo
    const pulsar = (id, customId) => {
      const jugador = jugadores.find((j) => j.id === id);
      if (!jugador) return 'Este duelo no es tuyo.';

      const [, accion, numero] = customId.split('_');
      if (accion === 'aceptar' || accion === 'rechazar') {
        if (turno) return; // clic atrasado, el duelo ya empezó
        if (accion === 'aceptar') {
          if (jugador !== retado) return 'Espera a que la otra persona acepte.';
          siguienteTurno();
        } else {
          terminar(jugador === retado
            ? `<@${retado.id}> rechazó el duelo de <@${retador.id}>.`
            : `<@${retador.id}> canceló el reto.`);
        }
        return;
      }

      if (Number(numero) !== turno) return; // clic atrasado de otro turno
      if (jugador.jugada === QUIETO) return 'Te quedaste quieto, este turno no juegas 👀';
      if (jugador.jugada) return 'Ya elegiste, espera a tu rival.';
      if (accion === 'especial' && jugador.energia < ENERGIA) return `Te falta energía: tienes ${jugador.energia} de ${ENERGIA} ⚡.`;
      jugador.jugada = accion;
      if (jugadores.every((j) => j.jugada)) resolverTurno();
    };

    limite = Date.now() + TIEMPO;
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
        ultima = boton;
        await actualizar();
      } catch (error) {
        console.error('Error en los botones de /duelo:', error);
      }
    });

    // También ocurre si borran el mensaje
    colector.on('end', () => clearTimeout(reloj));
  },
};
