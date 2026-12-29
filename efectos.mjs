import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Un problema que se le puede explicar a quien usó el comando
export class Aviso extends Error {}

const RECURSOS = new URL('./recursos/', import.meta.url);
const ANCHOS = JSON.parse(readFileSync(new URL('anchos.json', RECURSOS), 'utf8')); // lo que mide cada letra de Anton.ttf
const ALTO_DE_LINEA = 1.25;

// ───── Texto ─────

// Quita lo que la letra no puede dibujar, como los emojis
function limpiarTexto(texto) {
  const limpio = [...texto.normalize('NFC')].filter((c) => c === '\n' || ANCHOS[c]).join('').replace(/[^\S\n]+/g, ' ').trim();
  if (!limpio) throw new Aviso('Ese texto no se puede poner en una imagen. Los emojis no funcionan, usa letras.');
  return limpio;
}

const medir = (texto) => [...texto].reduce((suma, c) => suma + ANCHOS[c], 0);

// Acomoda el texto en renglones. "ancho" se mide en letras de tamaño 1
function partir(texto, ancho) {
  const lineas = [];
  for (const parrafo of texto.split('\n')) {
    let linea = '';
    for (let palabra of parrafo.split(' ')) {
      if (linea && medir(`${linea} ${palabra}`) <= ancho) {
        linea += ` ${palabra}`;
        continue;
      }
      if (linea) lineas.push(linea);
      while (medir(palabra) > ancho && palabra.length > 1) { // una palabra que no cabe ni sola
        let n = palabra.length - 1;
        while (n > 1 && medir(palabra.slice(0, n)) > ancho) n--;
        lineas.push(palabra.slice(0, n));
        palabra = palabra.slice(n);
      }
      linea = palabra;
    }
    lineas.push(linea);
  }
  return lineas;
}

// Achica la letra hasta que quepa. Devuelve los renglones, el tamaño y lo que miden de alto
function acomodar(texto, { ancho, alto, letra }) {
  const limpio = limpiarTexto(texto);
  let tamano = Math.max(8, Math.round(letra));
  let lineas = partir(limpio, ancho / tamano);
  while (tamano > 8 && lineas.length * tamano * ALTO_DE_LINEA > alto) {
    tamano = Math.max(8, Math.floor(tamano * 0.92));
    lineas = partir(limpio, ancho / tamano);
  }
  return { lineas, tamano, alto: Math.ceil(lineas.length * tamano * ALTO_DE_LINEA) };
}

// El texto va en archivos aparte: así nada de lo que escriban se confunde con instrucciones de ffmpeg
function dibujar(m, { lineas, tamano }, y, extra = 'fontcolor=black', x = '(w-text_w)/2') {
  copyFileSync(new URL('Anton.ttf', RECURSOS), path.join(m.carpeta, 'letra.ttf'));
  return lineas.map((linea, n) => {
    if (!linea) return null;
    m.textos = (m.textos ?? 0) + 1;
    const archivo = `texto${m.textos}.txt`;
    writeFileSync(path.join(m.carpeta, archivo), linea);
    const base = Math.round(y + n * tamano * ALTO_DE_LINEA + tamano * 1.06);
    return `drawtext=fontfile=letra.ttf:textfile=${archivo}:expansion=none:fontsize=${tamano}:x=${x}:y=${base}-ascent:${extra}`;
  }).filter(Boolean).join(',') || 'null';
}

// "arriba | abajo"
const separar = (texto) => {
  const [primero, ...resto] = texto.split('|');
  return [primero.trim(), resto.join('|').trim()];
};

// ───── Banderas y deformaciones ─────

const pintar = (franjas) => franjas.map(([color, x, y, w, h]) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${color}:t=fill`).join(',');

function repartir(total, partes) {
  const cortes = Array.from({ length: partes + 1 }, (_, n) => Math.round((total * n) / partes));
  return cortes.slice(0, -1).map((inicio, n) => [inicio, cortes[n + 1] - inicio]);
}

const encima = (m, dibujo, opacidad) => (
  `color=c=black:s=${m.w}x${m.h}:r=${m.fps},format=rgb24,${dibujo},format=rgba,colorchannelmixer=aa=${opacidad}[capa];`
  + '[e][capa]overlay=format=rgb:shortest=1'
);

// Calcula de dónde sale cada pixel. "mover" recibe y devuelve posiciones de -1 a 1, con el centro en 0
function deformar(mover) {
  return (m) => {
    const W = m.w * 2; // se trabaja al doble y luego se achica, para que los bordes salgan suaves
    const H = m.h * 2;
    const mapas = { x: Buffer.alloc(W * H * 2), y: Buffer.alloc(W * H * 2) };
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const [nx, ny] = mover((2 * x) / (W - 1) - 1, (2 * y) / (H - 1) - 1);
        const n = (y * W + x) * 2;
        mapas.x.writeUInt16BE(Math.round(Math.max(0, Math.min(1, (nx + 1) / 2)) * (W - 1)), n);
        mapas.y.writeUInt16BE(Math.round(Math.max(0, Math.min(1, (ny + 1) / 2)) * (H - 1)), n);
      }
    }
    for (const [eje, datos] of Object.entries(mapas)) {
      writeFileSync(path.join(m.carpeta, `mapa_${eje}.pgm`), Buffer.concat([Buffer.from(`P5\n${W} ${H}\n65535\n`), datos]));
    }
    return 'movie=mapa_x.pgm,format=gray16le[mx];movie=mapa_y.pgm,format=gray16le[my];'
      + `[e]scale=${W}:${H}:flags=bicubic,format=gbrap[grande];[grande][mx][my]remap,scale=${m.w}:${m.h}:flags=area,format=rgba`;
  };
}

// Mueve los pixeles hacia el centro o hacia afuera, solo dentro del círculo
const radial = (cambiar) => deformar((x, y) => {
  const r = Math.hypot(x, y);
  if (!r || r >= 1) return [x, y];
  const k = cambiar(r) / r;
  return [x * k, y * k];
});

// ───── Efectos ─────

const VUELTA = 2; // segundos que duran los efectos animados con una foto

// filtro: lo que hace ffmpeg. Empieza en [e], que se puede omitir
// animado: convierte las fotos en GIF
// texto: 'obligatorio' u 'opcional', con su "ejemplo"
export const EFECTOS = {
  caption: {
    grupo: 'texto',
    descripcion: 'pone texto arriba, en una franja blanca',
    texto: 'obligatorio',
    ejemplo: 'cuando no hiciste la tarea',
    filtro: (m) => {
      const texto = acomodar(m.texto, { ancho: m.w * 0.92, alto: Math.max(m.h, m.w * 0.5), letra: m.w / 9 });
      const margen = Math.round(texto.tamano * 0.35);
      const franja = texto.alto + margen * 2;
      return `pad=${m.w}:${m.h + franja}:0:${franja}:color=white,${dibujar(m, texto, margen)}`;
    },
  },
  meme: {
    grupo: 'texto',
    descripcion: 'texto de meme arriba y abajo, separado con |',
    texto: 'obligatorio',
    ejemplo: 'arriba | abajo',
    filtro: (m) => {
      const [arriba, abajo] = separar(m.texto).map((t) => t && acomodar(t.toUpperCase(), { ancho: m.w * 0.94, alto: m.h * 0.4, letra: m.w / 7 }));
      if (!arriba && !abajo) throw new Aviso('Falta el texto.');
      const margen = Math.round(m.h * 0.02);
      const estilo = (t) => `fontcolor=white:bordercolor=black:borderw=${Math.max(1, Math.round(t.tamano / 14))}`;
      return [
        arriba && dibujar(m, arriba, margen, estilo(arriba)),
        abajo && dibujar(m, abajo, m.h - abajo.alto - margen, estilo(abajo)),
      ].filter(Boolean).join(',');
    },
  },
  demotivate: {
    grupo: 'texto',
    descripcion: 'póster desmotivacional, con título y texto separados con |',
    texto: 'obligatorio',
    ejemplo: 'TÍTULO | texto de abajo',
    filtro: (m) => {
      const [titulo, abajo] = separar(m.texto);
      if (!titulo && !abajo) throw new Aviso('Falta el texto.');
      const borde = Math.max(2, Math.round(m.w / 200));
      const lado = Math.round(m.w * 0.1);
      const W = m.w + lado * 2;
      const grande = titulo && acomodar(titulo.toUpperCase(), { ancho: W * 0.9, alto: m.w * 0.5, letra: m.w / 8 });
      const chico = abajo && acomodar(abajo, { ancho: W * 0.9, alto: m.w * 0.5, letra: m.w / 18 });
      const inicio = lado + m.h + Math.round(lado * 0.5);
      const finTitulo = inicio + (grande ? grande.alto : 0);
      const H = finTitulo + (chico ? chico.alto : 0) + Math.round(lado * 0.5);
      return [
        `pad=${W}:${H}:${lado}:${lado}:color=black`,
        `drawbox=x=${lado - borde * 3}:y=${lado - borde * 3}:w=${m.w + borde * 6}:h=${m.h + borde * 6}:color=white:t=${borde}`,
        grande && dibujar(m, grande, inicio, 'fontcolor=white'),
        chico && dibujar(m, chico, finTitulo, 'fontcolor=white'),
      ].filter(Boolean).join(',');
    },
  },

  gay: {
    grupo: 'encima',
    descripcion: 'pone la bandera del orgullo',
    filtro: (m) => {
      const colores = ['0xE40303', '0xFF8C00', '0xFFED00', '0x008026', '0x24408E', '0x732982'];
      return encima(m, pintar(repartir(m.h, 6).map(([y, alto], n) => [colores[n], 0, y, m.w, alto])), 0.45);
    },
  },
  mexican: {
    grupo: 'encima',
    descripcion: 'pone la bandera de México 🇲🇽',
    filtro: (m) => {
      copyFileSync(new URL('aguila.png', RECURSOS), path.join(m.carpeta, 'aguila.png'));
      const colores = ['0x006847', '0xFFFFFF', '0xCE1126'];
      const lado = Math.max(2, Math.round(Math.min(m.w / 3, m.h * 0.6)));
      const bandera = encima(m, pintar(repartir(m.w, 3).map(([x, ancho], n) => [colores[n], x, 0, ancho, m.h])), 0.45);
      return `${bandera}[conbandera];movie=aguila.png,scale=${lado}:${lado},format=rgba,colorchannelmixer=aa=0.6[aguila];`
        + '[conbandera][aguila]overlay=(W-w)/2:(H-h)/2:format=rgb';
    },
  },
  wasted: {
    grupo: 'encima',
    descripcion: 'pantalla de muerte de GTA',
    filtro: (m) => {
      const texto = acomodar('WASTED', { ancho: m.w * 0.8, alto: m.h * 0.3, letra: m.w / 5 });
      const franja = Math.round(texto.alto * 1.2);
      const y = Math.round((m.h - franja) / 2);
      return `hue=s=0.15,format=rgba,drawbox=x=0:y=${y}:w=${m.w}:h=${franja}:color=black@0.55:t=fill,`
        + dibujar(m, texto, y + Math.round((franja - texto.alto) / 2), `fontcolor=0xC8232C:bordercolor=black:borderw=${Math.max(1, Math.round(texto.tamano / 25))}`);
    },
  },
  triggered: {
    grupo: 'encima',
    descripcion: 'tiembla con el letrero "Triggered"',
    animado: 1,
    filtro: (m) => {
      const texto = acomodar('TRIGGERED', { ancho: m.w * 0.85, alto: m.w * 0.25, letra: m.w / 5 });
      return `${temblar(m, 0.08)},drawbox=x=0:y=0:w=${m.w}:h=${m.h}:color=red@0.25:t=fill,`
        + `pad=${m.w}:${m.h + texto.alto}:0:0:color=0xFF3A1F,`
        + dibujar(m, texto, m.h, 'fontcolor=white', `(w-text_w)/2+${(m.w * 0.015).toFixed(1)}*sin(n*5.3)`);
    },
  },

  deepfry: {
    grupo: 'color',
    descripcion: 'la deja quemada y saturada',
    filtro: () => 'eq=contrast=1.8:brightness=0.04:saturation=3,colorbalance=rs=0.25:rm=0.2:bs=-0.2,unsharp=7:7:3,noise=alls=22:allf=t',
    calidad: 0.6,
  },
  jpeg: { grupo: 'color', descripcion: 'le baja la calidad a lo feo', filtro: () => 'null', calidad: 0.3 },
  invert: { grupo: 'color', descripcion: 'invierte los colores', filtro: () => 'negate' },
  grayscale: { grupo: 'color', descripcion: 'la pone en blanco y negro', filtro: () => 'hue=s=0' },
  rainbow: {
    grupo: 'color',
    descripcion: 'arcoíris en movimiento',
    animado: VUELTA,
    filtro: (m) => `color=c=red:s=${m.w}x${m.h}:r=${m.fps},format=yuv444p,hue=H=2*PI*t/${VUELTA},format=rgba,colorchannelmixer=aa=0.4[capa];`
      + `[e]hue=H=2*PI*t/${VUELTA},format=rgba[color];[color][capa]overlay=format=rgb:shortest=1`,
  },
  blur: { grupo: 'color', descripcion: 'la pone borrosa', filtro: (m) => `gblur=sigma=${(Math.max(m.w, m.h) / 90).toFixed(2)}` },
  pixelate: {
    grupo: 'color',
    descripcion: 'la pixelea',
    filtro: (m) => {
      const cuadro = Math.max(m.w, m.h) / 48;
      return `scale=${Math.max(1, Math.round(m.w / cuadro))}:${Math.max(1, Math.round(m.h / cuadro))}:flags=area,scale=${m.w}:${m.h}:flags=neighbor`;
    },
  },
  sharpen: { grupo: 'color', descripcion: 'la hace más nítida', filtro: () => 'unsharp=5:5:2.5' },

  haah: { grupo: 'forma', descripcion: 'espejo de la mitad izquierda', filtro: () => 'crop=trunc(iw/2):ih:0:0,split[a][b];[b]hflip[c];[a][c]hstack' },
  waaw: { grupo: 'forma', descripcion: 'espejo de la mitad derecha', filtro: () => 'crop=trunc(iw/2):ih:iw-trunc(iw/2):0,split[a][b];[b]hflip[c];[c][a]hstack' },
  woow: { grupo: 'forma', descripcion: 'espejo de la mitad de arriba', filtro: () => 'crop=iw:trunc(ih/2):0:0,split[a][b];[b]vflip[c];[a][c]vstack' },
  flip: { grupo: 'forma', descripcion: 'la voltea de cabeza', filtro: () => 'vflip' },
  flop: { grupo: 'forma', descripcion: 'la voltea de lado', filtro: () => 'hflip' },
  rotate: {
    grupo: 'forma',
    descripcion: 'la gira 90 grados, o los que escribas',
    texto: 'opcional',
    ejemplo: '45',
    filtro: (m) => {
      const grados = m.texto ? Number(m.texto.replace(/°$/, '')) : 90;
      if (!Number.isFinite(grados)) throw new Aviso('Escribe los grados con un número, por ejemplo `45`.');
      const a = `${(((grados % 360) + 360) % 360)}*PI/180`;
      return `rotate=${a}:ow='max(2,round(rotw(${a})))':oh='max(2,round(roth(${a})))':c=none`;
    },
  },
  stretch: { grupo: 'forma', descripcion: 'la estira a lo ancho', filtro: (m) => `scale=${Math.round(m.w * 1.5)}:${Math.max(2, Math.round(m.h * 0.6))}` },
  resize: {
    grupo: 'forma',
    descripcion: 'cambia el tamaño: 50%, 300 o 300x200',
    texto: 'obligatorio',
    ejemplo: '300x200',
    lado: 2048,
    filtro: (m) => {
      const [, a, porciento, b] = m.texto.match(/^(\d{1,4})(?:(%)|\s*x\s*(\d{1,4}))?$/i) ?? [];
      if (!a) throw new Aviso('Escribe el tamaño así: `50%`, `300` o `300x200`.');
      const w = porciento ? (m.original.w * a) / 100 : Number(a);
      const h = b ? Number(b) : (w * m.original.h) / m.original.w;
      const maximo = m.tipo === 'foto' ? 2048 : 640;
      if (Math.min(w, h) < 8 || Math.max(w, h) > maximo) throw new Aviso(`Cada lado debe medir de 8 a ${maximo} pixeles. Con eso quedaría de ${Math.round(w)}x${Math.round(h)}.`);
      return `scale=${Math.round(w)}:${Math.round(h)}:flags=lanczos`;
    },
  },

  spin: {
    grupo: 'movimiento',
    descripcion: 'gira como disco',
    animado: VUELTA,
    filtro: (m) => {
      const lado = Math.min(m.w, m.h);
      const circulo = Buffer.alloc(lado * lado);
      const centro = (lado - 1) / 2;
      for (let n = 0; n < circulo.length; n++) {
        circulo[n] = Math.hypot((n % lado) - centro, Math.floor(n / lado) - centro) <= lado / 2 ? 255 : 0;
      }
      writeFileSync(path.join(m.carpeta, 'circulo.pgm'), Buffer.concat([Buffer.from(`P5\n${lado} ${lado}\n255\n`), circulo]));
      return `movie=circulo.pgm,format=gray,loop=-1:1[circulo];[e]crop=${lado}:${lado},rotate=2*PI*t/${VUELTA}:c=none,split[girando][copia];`
        + '[copia]alphaextract,format=gray[transparencia];[transparencia][circulo]blend=all_mode=multiply:shortest=1[recorte];[girando][recorte]alphamerge';
    },
  },
  shake: { grupo: 'movimiento', descripcion: 'tiembla', animado: 1, filtro: (m) => temblar(m, 0.12) },
  zoom: {
    grupo: 'movimiento',
    descripcion: 'se acerca y se aleja',
    animado: VUELTA,
    filtro: (m) => {
      const escala = `(1.75-0.75*cos(2*PI*t/${VUELTA}))`;
      return `scale=w='trunc(${m.w}*${escala})':h='trunc(${m.h}*${escala})':eval=frame,crop=${m.w}:${m.h}:(iw-ow)/2:(ih-oh)/2`;
    },
  },
  togif: { grupo: 'movimiento', descripcion: 'convierte una foto o un video en GIF', filtro: () => 'null', aGif: true },

  magik: { grupo: 'deformar', descripcion: 'la deforma toda', magik: { minimo: 0.5 } },
  gmagik: { grupo: 'deformar', descripcion: 'como magik, pero se va deformando', magik: { minimo: 0.3, progresivo: true, cuadros: 24 } },
  implode: { grupo: 'deformar', descripcion: 'la hunde hacia el centro', filtro: radial((r) => r ** 0.45) },
  explode: { grupo: 'deformar', descripcion: 'la infla desde el centro', filtro: radial((r) => r ** 1.9) },
  swirl: {
    grupo: 'deformar',
    descripcion: 'hace un remolino',
    filtro: deformar((x, y) => {
      const r = Math.hypot(x, y);
      if (r >= 1) return [x, y];
      const a = Math.PI * 1.2 * (1 - r) ** 2;
      return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
    }),
  },
  fisheye: {
    grupo: 'deformar',
    descripcion: 'como lente de ojo de pez',
    // Abarca toda la imagen, no solo el círculo
    filtro: deformar((x, y) => {
      const k = 0.35 + 0.65 * (Math.hypot(x, y) / Math.SQRT2) ** 1.3;
      return [x * k, y * k];
    }),
  },
  wave: { grupo: 'deformar', descripcion: 'le hace ondas', filtro: deformar((x, y) => [x, y + 0.09 * Math.sin(x * Math.PI * 3)]) },
};

function temblar(m, fuerza) {
  const W = Math.round(m.w * (1 + fuerza));
  const H = Math.round(m.h * (1 + fuerza));
  return `scale=${W}:${H},crop=${m.w}:${m.h}:x='(iw-ow)/2*(1+sin(n*7.3))':y='(ih-oh)/2*(1+cos(n*11.9))'`;
}

export const GRUPOS = {
  texto: 'Con texto',
  encima: 'Poner encima',
  color: 'Color y calidad',
  forma: 'Girar y cambiar forma',
  movimiento: 'Movimiento',
  deformar: 'Deformar',
};
