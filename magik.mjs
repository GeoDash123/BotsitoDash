// Deforma imágenes quitando los caminos de pixeles que menos se notan ("seam carving").
// Corre aparte (worker) porque son muchas cuentas y mientras tanto el bot no podría contestar
import { closeSync, openSync, readSync, writeSync } from 'node:fs';
import { workerData } from 'node:worker_threads';

const CANALES = 4; // rojo, verde, azul y transparencia

// Quita columnas de una imagen. Los pixeles van en Uint32, uno por número
function quitarColumnas({ pixeles, w, h }, cuantas) {
  const bytes = new Uint8Array(pixeles.buffer, pixeles.byteOffset, pixeles.length * CANALES);
  const luz = new Int16Array(w * h);
  for (let n = 0; n < luz.length; n++) luz[n] = (bytes[n * 4] * 3 + bytes[n * 4 + 1] * 6 + bytes[n * 4 + 2]) / 10;

  const costo = new Int32Array(w * h);
  let ancho = w;
  for (; cuantas > 0 && ancho > 2; cuantas--, ancho--) {
    // Cada fila suma el camino más barato para llegar desde arriba
    for (let y = 0; y < h; y++) {
      const fila = y * w;
      for (let x = 0; x < ancho; x++) {
        const n = fila + x;
        const izq = x ? n - 1 : n;
        const der = x < ancho - 1 ? n + 1 : n;
        const arriba = y ? n - w : n;
        let total = Math.abs(luz[der] - luz[izq]) + Math.abs(luz[n] - luz[arriba]);
        if (y) total += Math.min(costo[izq - w], costo[arriba], costo[der - w]);
        costo[n] = total;
      }
    }
    // Se sube por el camino más barato, quitando un pixel de cada fila
    let x = 0;
    const ultima = (h - 1) * w;
    for (let n = 1; n < ancho; n++) if (costo[ultima + n] < costo[ultima + x]) x = n;
    for (let y = h - 1; y >= 0; y--) {
      const n = y * w + x;
      const fin = y * w + ancho;
      pixeles.copyWithin(n, n + 1, fin);
      luz.copyWithin(n, n + 1, fin);
      if (!y) break;
      const arriba = n - w;
      let mejor = x;
      if (x && costo[arriba - 1] < costo[y * w - w + mejor]) mejor = x - 1;
      if (x < ancho - 1 && costo[arriba + 1] < costo[y * w - w + mejor]) mejor = x + 1;
      x = mejor;
    }
  }

  const salida = new Uint32Array(ancho * h);
  for (let y = 0; y < h; y++) salida.set(pixeles.subarray(y * w, y * w + ancho), y * ancho);
  return { pixeles: salida, w: ancho, h };
}

function voltear({ pixeles, w, h }) {
  const salida = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) salida[x * h + y] = pixeles[y * w + x];
  return { pixeles: salida, w: h, h: w };
}

function encoger(imagen, w, h) {
  const angosta = quitarColumnas(imagen, imagen.w - w);
  return voltear(quitarColumnas(voltear(angosta), angosta.h - h));
}

// Regresa la imagen a su tamaño, mezclando los pixeles vecinos
function agrandar({ pixeles, w, h }, W, H) {
  const de = new Uint8Array(pixeles.buffer);
  const a = new Uint8Array(W * H * CANALES);
  for (let y = 0; y < H; y++) {
    const fy = Math.max(0, Math.min(h - 1, ((y + 0.5) * h) / H - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(h - 1, y0 + 1);
    for (let x = 0; x < W; x++) {
      const fx = Math.max(0, Math.min(w - 1, ((x + 0.5) * w) / W - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(w - 1, x0 + 1);
      for (let c = 0; c < CANALES; c++) {
        const arriba = de[(y0 * w + x0) * 4 + c] * (1 - fx + x0) + de[(y0 * w + x1) * 4 + c] * (fx - x0);
        const abajo = de[(y1 * w + x0) * 4 + c] * (1 - fx + x0) + de[(y1 * w + x1) * 4 + c] * (fx - x0);
        a[(y * W + x) * 4 + c] = arriba * (1 - fy + y0) + abajo * (fy - y0) + 0.5;
      }
    }
  }
  return a;
}

// "cuadros" es cuántos crear a partir de una foto. Con GIFs y videos sale uno por cada uno que entra
const { entrada, salida, w, h, minimo, progresivo, cuadros, total } = workerData;
const lector = openSync(entrada, 'r');
const escritor = openSync(salida, 'w');
const medida = (lado, avance) => Math.max(2, Math.round(lado * (1 - (1 - minimo) * avance)));

const leerCuadro = () => {
  const pixeles = new Uint32Array(w * h);
  const leidos = readSync(lector, new Uint8Array(pixeles.buffer));
  return leidos === pixeles.byteLength ? { pixeles, w, h } : null;
};

if (cuadros) {
  let imagen = leerCuadro();
  for (let n = 0; n < cuadros; n++) {
    const avance = n / (cuadros - 1);
    imagen = encoger(imagen, medida(w, avance), medida(h, avance));
    writeSync(escritor, agrandar(imagen, w, h));
  }
} else {
  let imagen;
  for (let n = 0; (imagen = leerCuadro()); n++) {
    const avance = progresivo ? Math.min(1, n / Math.max(1, total - 1)) : 1;
    writeSync(escritor, agrandar(encoger(imagen, medida(w, avance), medida(h, avance)), w, h));
  }
}
closeSync(lector);
closeSync(escritor);
