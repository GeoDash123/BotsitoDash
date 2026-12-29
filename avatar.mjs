import { ApplicationCommandOptionType } from 'discord.js';
import { PREFIJO, buscarUsuario } from './prefijo.mjs';

const GRANDE = { size: 4096, extension: 'png' }; // los que se mueven salen en GIF de todos modos

function mandar(i, user, member) {
  // Alguien puede tener un avatar distinto en cada server
  const delServer = member?.avatar ? member.displayAvatarURL(GRANDE) : null;
  const normal = user.displayAvatarURL(GRANDE);
  const nombre = member?.displayName ?? user.displayName;

  return i.reply({
    embeds: [{
      title: `Avatar de ${nombre}`.slice(0, 256),
      url: delServer ?? normal,
      description: delServer ? `[Avatar del server](${delServer}) · [Avatar normal](${normal})` : undefined,
      color: 0x5865f2,
      image: { url: delServer ?? normal },
    }],
  });
}

export default {
  name: 'avatar',
  description: 'Muestra el avatar de alguien en grande',
  options: [{
    name: 'usuario',
    description: 'De quién, si no pones a nadie muestra el tuyo',
    type: ApplicationCommandOptionType.User,
  }],
  ejecutar: (i) => {
    const user = i.options.getUser('usuario');
    return user ? mandar(i, user, i.options.getMember('usuario')) : mandar(i, i.user, i.member);
  },
  ejecutarConPrefijo: async (i, texto, mensaje) => {
    if (texto) {
      const persona = await buscarUsuario(mensaje, texto);
      if (!persona) return i.reply(`No encontré a esa persona. Usa \`${PREFIJO}avatar\` con su mención o su ID.`);
      return mandar(i, persona.user, persona.member);
    }
    // Sin nombre: el del mensaje respondido, o el de quien lo pidió
    const respondido = mensaje.reference && await mensaje.fetchReference().catch(() => null);
    if (!respondido) return mandar(i, i.user, i.member);
    const member = await mensaje.guild.members.fetch(respondido.author.id).catch(() => null);
    return mandar(i, respondido.author, member);
  },
};
