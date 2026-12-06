/**
 * Captures d'ecran de la demo TNR : maquettes d'un site hotelier fictif ("Brand 1"), dessinees
 * pixel par pixel et encodees en PNG avec zlib (aucune dependance, aucune image externe).
 * Chaque capture montre l'etat de la page qui explique l'echec du test.
 */
import { crc32, deflateSync } from 'node:zlib';

type Rgb = [number, number, number];

/** PNG RGB 8 bits, filtre 0 sur chaque ligne. https://www.w3.org/TR/png-3/ */
export function encodePng(width: number, height: number, pixels: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) rows.set(pixels.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// Police bitmap 5x7 (majuscules, chiffres, ponctuation courante) : 7 lignes de 5 bits par glyphe.
const GLYPHS: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31], 3: [31, 2, 4, 2, 1, 17, 14],
  4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14], 6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8],
  8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 2, 12],
  '.': [0, 0, 0, 0, 0, 12, 12], ',': [0, 0, 0, 0, 12, 4, 8], ':': [0, 12, 12, 0, 12, 12, 0], '-': [0, 0, 0, 31, 0, 0, 0],
  '!': [4, 4, 4, 4, 4, 0, 4], '?': [14, 17, 1, 2, 4, 0, 4], '/': [1, 1, 2, 4, 8, 16, 16], '@': [14, 17, 23, 21, 23, 16, 14],
  "'": [4, 4, 8, 0, 0, 0, 0], '*': [0, 4, 21, 14, 21, 4, 0], '(': [2, 4, 8, 8, 8, 4, 2], ')': [8, 4, 2, 2, 2, 4, 8],
  '+': [0, 4, 4, 31, 4, 4, 0], '>': [8, 4, 2, 1, 2, 4, 8], '<': [2, 4, 8, 16, 8, 4, 2], '%': [24, 25, 2, 4, 8, 19, 3],
  '€': [7, 8, 30, 8, 30, 8, 7],
};

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

class Canvas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  constructor(width: number, height: number, background: Rgb) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height * 3);
    this.rect(0, 0, width, height, background);
  }

  rect(x: number, y: number, w: number, h: number, color: Rgb): void {
    const x0 = Math.max(0, Math.round(x));
    const x1 = Math.min(this.width, Math.round(x + w));
    for (let row = Math.max(0, Math.round(y)); row < Math.min(this.height, Math.round(y + h)); row++) {
      for (let col = x0; col < x1; col++) this.pixels.set(color, (row * this.width + col) * 3);
    }
  }

  frame(x: number, y: number, w: number, h: number, color: Rgb, thickness = 2): void {
    this.rect(x, y, w, thickness, color);
    this.rect(x, y + h - thickness, w, thickness, color);
    this.rect(x, y, thickness, h, color);
    this.rect(x + w - thickness, y, thickness, h, color);
  }

  /** Anneau incomplet (indicateur de chargement). */
  spinner(cx: number, cy: number, radius: number, thickness: number, color: Rgb, track: Rgb): void {
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) {
        const d = Math.hypot(x, y);
        if (d > radius || d < radius - thickness) continue;
        const angle = Math.atan2(y, x);
        this.rect(cx + x, cy + y, 1, 1, angle > -Math.PI / 2 && angle < Math.PI / 2.4 ? color : track);
      }
    }
  }

  /** Texte en police bitmap ; renvoie la largeur dessinee. */
  text(x: number, y: number, value: string, scale: number, color: Rgb): number {
    let cursor = x;
    for (const char of plain(value)) {
      const glyph = GLYPHS[char];
      if (glyph) {
        glyph.forEach((bits, row) => {
          for (let col = 0; col < 5; col++) if (bits & (16 >> col)) this.rect(cursor + col * scale, y + row * scale, scale, scale, color);
        });
      }
      cursor += 6 * scale;
    }
    return cursor - x - scale;
  }

  textWidth(value: string, scale: number): number {
    return plain(value).length * 6 * scale - scale;
  }

  /** Lignes de texte simulees (barres grises), comme une maquette fil de fer. */
  lines(x: number, y: number, widths: number[], color: Rgb, height = 10, gap = 18): void {
    widths.forEach((w, i) => this.rect(x, y + i * gap, w, height, color));
  }

  png(): Buffer {
    return encodePng(this.width, this.height, this.pixels);
  }
}

const W = 1280;
const H = 720;
const C = {
  page: [246, 247, 250] as Rgb,
  white: [255, 255, 255] as Rgb,
  ink: [28, 33, 48] as Rgb,
  muted: [120, 128, 146] as Rgb,
  bar: [214, 219, 228] as Rgb,
  line: [226, 230, 237] as Rgb,
  brand: [43, 89, 195] as Rgb,
  brandDark: [27, 58, 133] as Rgb,
  red: [200, 48, 48] as Rgb,
  redSoft: [253, 236, 236] as Rgb,
  sand: [236, 226, 208] as Rgb,
  sky: [82, 132, 196] as Rgb,
  green: [46, 125, 80] as Rgb,
};

/** Navigateur Playwright (barre d'adresse) et en-tete du site fictif. */
function chrome(c: Canvas, url: string): void {
  c.rect(0, 0, W, 44, [222, 225, 231]);
  ([[255, 95, 86], [255, 189, 46], [39, 201, 63]] as Rgb[]).forEach((color, i) => c.rect(20 + i * 20, 16, 12, 12, color));
  c.rect(90, 9, 760, 26, C.white);
  c.text(104, 15, url, 2, C.muted);
  c.rect(0, 44, W, 72, C.white);
  c.rect(0, 115, W, 1, C.line);
  c.rect(40, 62, 36, 36, C.brand);
  c.text(48, 70, 'B', 3, C.white);
  c.text(88, 70, 'BRAND 1', 3, C.ink);
  let x = 640;
  for (const item of ['HOTELS', 'OFFRES', 'FIDELITE', 'MON COMPTE']) x += c.text(x, 74, item, 2, item === 'MON COMPTE' ? C.brand : C.ink) + 36;
}

function footer(c: Canvas): void {
  c.rect(0, H - 60, W, 60, C.ink);
  c.text(40, H - 38, '(C) 2026 BRAND 1 - SITE DE DEMONSTRATION', 2, [170, 176, 192]);
}

/** Login_Ok : apres connexion, la page affiche une erreur au lieu du titre "Bonjour Jane". */
function loginError(): Buffer {
  const c = new Canvas(W, H, C.page);
  chrome(c, 'https://staging.brand-1.example.com/fr-fr/mon-compte');
  c.text(40, 140, 'ACCUEIL  >  MON COMPTE', 2, C.muted);
  c.rect(40, 180, 820, 420, C.white);
  c.frame(40, 180, 820, 420, C.line, 1);
  c.rect(72, 212, 756, 84, C.redSoft);
  c.rect(72, 212, 6, 84, C.red);
  c.text(100, 228, 'UNE ERREUR EST SURVENUE', 3, C.red);
  c.text(100, 266, 'IMPOSSIBLE DE CHARGER VOTRE PROFIL. REESSAYEZ PLUS TARD.', 2, C.ink);
  c.lines(72, 330, [520, 460, 380], C.bar);
  c.rect(72, 410, 240, 52, C.brand);
  c.text(72 + (240 - c.textWidth('REESSAYER', 2)) / 2, 430, 'REESSAYER', 2, C.white);
  c.text(72, 490, 'CODE : 500 - REF. 7F3A-21C9', 2, C.muted);
  c.rect(890, 180, 350, 420, C.white);
  c.frame(890, 180, 350, 420, C.line, 1);
  c.text(918, 208, 'MES AVANTAGES', 2, C.ink);
  for (let i = 0; i < 4; i++) {
    c.rect(918, 248 + i * 80, 48, 48, C.bar);
    c.lines(982, 252 + i * 80, [200, 140], C.bar);
  }
  footer(c);
  return c.png();
}

/** Login_Remember_Ok : le bouton de connexion reste en chargement, le test expire. */
function loginTimeout(): Buffer {
  const c = new Canvas(W, H, C.page);
  chrome(c, 'https://staging.brand-1.example.com/fr-fr/connexion');
  const x = 400;
  // Voile de chargement sur toute la page.
  for (let y = 116; y < H - 60; y += 2) c.rect(0, y, W, 1, [236, 238, 243]);
  c.rect(x, 150, 480, 470, C.white);
  c.frame(x, 150, 480, 470, C.line, 1);
  c.text(x + (480 - c.textWidth('CONNEXION', 3)) / 2, 182, 'CONNEXION', 3, C.ink);
  c.text(x + 40, 240, 'E-MAIL', 2, C.muted);
  c.rect(x + 40, 262, 400, 44, C.page);
  c.text(x + 54, 278, 'JANE.DOE@EXAMPLE.COM', 2, C.ink);
  c.text(x + 40, 326, 'MOT DE PASSE', 2, C.muted);
  c.rect(x + 40, 348, 400, 44, C.page);
  c.text(x + 54, 364, '**********', 2, C.ink);
  c.rect(x + 40, 412, 18, 18, C.brand);
  c.text(x + 42, 414, '+', 2, C.white);
  c.text(x + 70, 414, 'SE SOUVENIR DE MOI', 2, C.ink);
  c.rect(x + 40, 454, 400, 52, C.brandDark);
  c.spinner(x + 240, 480, 14, 4, C.white, [88, 116, 180]);
  c.text(x + 40, 540, 'CONNEXION EN COURS...', 2, C.muted);
  footer(c);
  return c.png();
}

/** Banner_Displayed : page d'accueil avec moteur de reservation et bandeau cookies. */
function homeBanner(): Buffer {
  const c = new Canvas(W, H, C.page);
  chrome(c, 'https://staging.brand-1.example.com/fr-fr/');
  // Visuel : ciel, mer, plage.
  c.rect(0, 116, W, 150, C.sky);
  c.rect(0, 266, W, 60, [58, 104, 168]);
  c.rect(0, 326, W, 90, C.sand);
  c.text(60, 160, 'VOS PROCHAINES VACANCES', 4, C.white);
  c.text(60, 204, 'JUSQU\'A -20 % POUR LES MEMBRES', 2, C.white);
  // Moteur de reservation.
  c.rect(60, 380, 1160, 84, C.white);
  c.frame(60, 380, 1160, 84, C.line, 1);
  const fields = ['DESTINATION', 'ARRIVEE', 'DEPART', 'VOYAGEURS'];
  fields.forEach((label, i) => {
    const fx = 84 + i * 250;
    c.text(fx, 396, label, 2, C.muted);
    c.rect(fx, 420, 220, 28, C.page);
  });
  c.rect(1084, 398, 116, 50, C.brand);
  c.text(1084 + (116 - c.textWidth('OK', 3)) / 2, 413, 'OK', 3, C.white);
  for (let i = 0; i < 3; i++) {
    c.rect(60 + i * 395, 490, 370, 60, C.white);
    c.lines(80 + i * 395, 504, [220, 160], C.bar);
  }
  // Bandeau cookies (celui que le test verifie).
  c.rect(0, H - 140, W, 140, C.ink);
  c.text(40, H - 116, 'NOUS UTILISONS DES COOKIES', 2, C.white);
  c.lines(40, H - 86, [700, 560], [70, 78, 98]);
  c.rect(W - 420, H - 104, 170, 48, [70, 78, 98]);
  c.text(W - 420 + (170 - c.textWidth('REFUSER', 2)) / 2, H - 87, 'REFUSER', 2, C.white);
  c.rect(W - 230, H - 104, 190, 48, C.green);
  c.text(W - 230 + (190 - c.textWidth('ACCEPTER', 2)) / 2, H - 87, 'ACCEPTER', 2, C.white);
  return c.png();
}

let cache: Record<string, Buffer> | null = null;

/** Les captures de la demo, par nom de test (calculees une fois, ~quelques dizaines de ms). */
export function demoScreenshots(): Record<'Login_Ok' | 'Login_Remember_Ok' | 'Banner_Displayed', Buffer> {
  cache ??= { Login_Ok: loginError(), Login_Remember_Ok: loginTimeout(), Banner_Displayed: homeBanner() };
  return cache as ReturnType<typeof demoScreenshots>;
}
