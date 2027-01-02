// Explica por qué no se pudo descargar un video, según lo que contestó yt-dlp

export const MAX_MINUTOS = 10;

// Va en orden: gana el primero que coincida
const ERRORES = [
  [/rate.?limit|not a bot|captcha|too many requests|error 429|redirected to the login page|ip address is blocked/i,
    'El sitio está bloqueando al bot por ahora. Intenta más tarde.'],
  [/restricted video|nsfw tweet|age.?restricted|confirm your age|age.?(?:verification|check)|inappropriate|comfortable for some audiences/i,
    'El video es +18 o tiene restricción de edad, y el sitio solo lo muestra con una cuenta.'],
  [/certain audiences|available to everyone/i,
    'Instagram solo muestra ese video a ciertas personas, casi siempre porque es +18. Hace falta una cuenta y el bot no tiene.'],
  [/\bprivate\b|protected tweet|not authorized|follow this account|do not have permission/i,
    'El video es privado.'],
  // El sitio contesta sin video y sin decir la causa
  [/empty media response|no video found\. check/i,
    'El sitio no le mostró el video al bot. Puede ser +18, privado o estar borrado.'],
  [/geo.?restrict|(?:your|this) (?:country|location)/i,
    'El video está bloqueado en el país del bot.'],
  [/\bdrm\b/i,
    'El video está protegido contra copias.'],
  [/unsupported url:.*\/login/i,
    'El sitio pidió iniciar sesión en vez de mostrar el video. Prueba con el enlace directo, no el de compartir.'],
  // Twitter contesta igual si el tweet no tiene video que si lo esconde
  [/no video could be found in this tweet/i,
    'No encontré un video en ese tweet. Si sí lo tiene, puede ser +18, y Twitter solo lo muestra con una cuenta.'],
  [/no video in this post|is not a video|unsupported url|no video formats/i,
    'Ese enlace no tiene un video. Puede ser una foto o un perfil.'],
  [/premieres in|will begin in|not currently live|livestream has ended/i,
    'Es un en vivo o un estreno que no se puede descargar ahora.'],
  [/members.?only|join this channel/i,
    'El video es solo para miembros del canal.'],
  [/registered users|requiring login|log.?in (?:for|to) access|sign in|need to log in|content is unreachable/i,
    'El sitio pide iniciar sesión para ver ese video, y el bot no tiene cuenta.'],
  [/requested format/i,
    'El sitio no ofrece ese video en un formato que el bot pueda descargar.'],
  [/tweet is unavailable|no status found|suspended|video (?:is )?(?:unavailable|not available|no longer available)|been removed|been terminated|does not exist|error 404|error 410/i,
    'El video no está disponible. Puede que lo hayan borrado.'],
  [/timed out|unable to connect|failed to resolve|getaddrinfo|connection (?:refused|reset|aborted)|error 5\d\d/i,
    'No pude conectarme con el sitio. Intenta más tarde.'],
  [/error 403/i,
    'El sitio rechazó la descarga. Intenta más tarde.'],
];

// yt-dlp escribe "ERROR: [Sitio] id: mensaje. Use --cookies..."
function leerError(stderr) {
  const linea = stderr.split('\n').findLast((l) => l.startsWith('ERROR:'));
  return linea?.replace(/^ERROR:\s*(?:\[[^\]]+\]\s*(?:[\w-]+:\s)?)?/, '').trim();
}

export function explicarError(error) {
  if (error.code === 'ENOENT') return 'Falta instalar `yt-dlp` en la computadora del bot.';
  if (error.killed) return 'La descarga tardó demasiado y la cancelé.';

  const mensaje = leerError(error.stderr ?? '');
  if (!mensaje) return 'No pude descargar ese video y no sé por qué.';
  const conocido = ERRORES.find(([patron]) => patron.test(mensaje));
  if (conocido) return conocido[1];

  const corto = mensaje
    .split(/;? ?please report this|\(caused by|\.? Use --/i)[0]
    .replace(/https?:\/\/\S+/g, '')
    .replaceAll('`', "'")
    .trim()
    .slice(0, 200);
  return `No pude descargar ese video. El error fue: \`${corto || 'desconocido'}\``;
}

// "datos" trae una línea por video, con lo que yt-dlp leyó antes de decidir si lo descargaba
export function explicarRechazo(datos, pesado) {
  const videos = datos.split('\n').filter(Boolean).map((linea) => JSON.parse(linea));
  if (videos.some((v) => v.age_limit >= 18)) return 'El video es +18.';
  if (videos.some((v) => v.is_live || v.live_status === 'is_live')) return 'El video está en vivo. Intenta cuando termine.';
  if (videos.some((v) => v.duration >= MAX_MINUTOS * 60)) return `El video es muy largo. Debe durar menos de ${MAX_MINUTOS} minutos.`;
  if (pesado) return 'El video es muy pesado. El máximo es de 19 MB.';
  return 'No encontré ningún video en ese enlace.';
}
