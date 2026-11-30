import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { carregarCartaz } from './cartaz.mjs';

const qrcode = createRequire(import.meta.url)('qrcode-generator');
const C = carregarCartaz();
const URL_OUV = 'https://ouvidoria.cantinaemcasa.com/';

// Contexto de canvas falso: registra as chamadas e mede texto de forma proporcional.
function ctxFalso() {
  const chamadas = [];
  const estado = {};
  return new Proxy({}, {
    get(_, nome) {
      if (nome === 'chamadas') return chamadas;
      if (nome === 'measureText') return (t) => ({ width: String(t).length * parseFloat(estado.font) * 0.55 });
      if (nome in estado) return estado[nome];
      return (...args) => { chamadas.push([nome, ...args]); };
    },
    set(_, nome, v) { estado[nome] = v; return true; },
  });
}

test('matriz do QR: quadrada, com os 3 marcadores de posição', () => {
  const m = C.ouvidoriaQrMatriz(qrcode, URL_OUV);
  const n = m.length;
  assert.ok(n >= 25 && n <= 41, `tamanho inesperado: ${n}`);
  assert.ok(m.every((l) => l.length === n));
  // Marcador 7x7: borda escura, anel claro, centro 3x3 escuro — nos cantos sup. esq., sup. dir. e inf. esq.
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    assert.ok(m[r0][c0] && m[r0][c0 + 6] && m[r0 + 6][c0] && m[r0 + 6][c0 + 6], 'cantos do marcador');
    assert.ok(!m[r0 + 1][c0 + 1] && !m[r0 + 5][c0 + 5], 'anel claro');
    assert.ok(m[r0 + 3][c0 + 3] && m[r0 + 2][c0 + 2] && m[r0 + 4][c0 + 4], 'centro escuro');
  }
});

test('o mesmo endereço sempre gera o mesmo QR; endereço diferente gera outro', () => {
  const a = C.ouvidoriaQrMatriz(qrcode, URL_OUV);
  const b = C.ouvidoriaQrMatriz(qrcode, URL_OUV);
  const c = C.ouvidoriaQrMatriz(qrcode, 'https://rh.cantinaemcasa.com/ouvidoria');
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('endereço padrão e versão curta para o cartaz', () => {
  assert.equal(C.OUV_URL_PADRAO, URL_OUV);
  assert.equal(C.ouvidoriaUrlCurta(URL_OUV), 'ouvidoria.cantinaemcasa.com');
  assert.equal(C.ouvidoriaUrlCurta('http://x.com/a/'), 'x.com/a');
});

test('desenharQr pinta um quadrado por módulo escuro', () => {
  const m = [[true, false], [false, true]];
  const ctx = ctxFalso();
  C.desenharQr(ctx, m, 10, 20, 4, '#000');
  const rects = ctx.chamadas.filter((c) => c[0] === 'fillRect');
  assert.deepEqual(rects, [['fillRect', 10, 20, 4, 4], ['fillRect', 14, 24, 4, 4]]);
});

test('QR avulso: zona de silêncio de 4 módulos, módulos inteiros e tamanho total devolvido', () => {
  const m = C.ouvidoriaQrMatriz(qrcode, URL_OUV);
  const n = m.length;
  const ctx = ctxFalso();
  const total = C.desenharQrAvulso(ctx, m, 1200);
  const mod = Math.floor(1200 / (n + 8));
  assert.equal(total, mod * (n + 8));
  assert.ok(total <= 1200);
  const rects = ctx.chamadas.filter((c) => c[0] === 'fillRect');
  assert.deepEqual(rects[0], ['fillRect', 0, 0, total, total]); // fundo branco
  // nenhum módulo escuro encosta na borda: tudo começa a partir de 4 módulos
  assert.ok(rects.slice(1).every(([, x, y]) => x >= 4 * mod && y >= 4 * mod));
});

test('cartaz A4: desenha o QR dentro da página e escreve o endereço e os textos principais', () => {
  const m = C.ouvidoriaQrMatriz(qrcode, URL_OUV);
  const W = 2480, H = 3508;
  const ctx = ctxFalso();
  C.desenharCartazOuvidoria(ctx, W, H, m, { url: URL_OUV });
  const textos = ctx.chamadas.filter((c) => c[0] === 'fillText').map((c) => c[1]);
  assert.ok(textos.includes('CANAL DE OUVIDORIA'));
  assert.ok(textos.includes('ouvidoria.cantinaemcasa.com'));
  assert.ok(textos.includes('Lumar Alimentos · Cantina em Casa')); // padrão
  assert.ok(textos.some((t) => /Aponte a câmera/.test(t)));
  assert.ok(textos.some((t) => /Não grava seu nome/.test(t)));
  // todo texto cabe na largura (nada cortado nas bordas)
  assert.ok(ctx.chamadas.filter((c) => c[0] === 'fillText').every(([, , x]) => x > 0 && x < W));
  // quadrados do QR: módulo inteiro e dentro da página
  const mods = ctx.chamadas.filter((c) => c[0] === 'fillRect' && c[3] === c[4] && c[3] < 60);
  assert.ok(mods.length > 300, 'poucos módulos desenhados');
  assert.ok(mods.every(([, x, y, w]) => x >= 0 && y >= 0 && x + w <= W && y + w <= H));
  // o QR no cartaz fica com ao menos 1 mm por módulo (leitura confiável após impressão)
  const mmPorModulo = mods[0][3] / (W / 210);
  assert.ok(mmPorModulo >= 1.0, `módulo de ${mmPorModulo.toFixed(2)} mm`);
});

test('cartaz usa o texto de empresa informado', () => {
  const m = C.ouvidoriaQrMatriz(qrcode, URL_OUV);
  const ctx = ctxFalso();
  C.desenharCartazOuvidoria(ctx, 2480, 3508, m, { url: URL_OUV, empresa: 'Lumar Alimentos' });
  const textos = ctx.chamadas.filter((c) => c[0] === 'fillText').map((c) => c[1]);
  assert.ok(textos.includes('Lumar Alimentos'));
});

test('PDF vetorial do QR: página quadrada com um retângulo por módulo escuro', () => {
  const m = C.ouvidoriaQrMatriz(qrcode, URL_OUV);
  const escuros = m.flat().filter(Boolean).length;
  let formato = null; const rects = [];
  class FakeDoc {
    constructor(o) { formato = o.format; }
    setFillColor() {}
    rect(x, y, w, h, estilo) { rects.push([x, y, w, h, estilo]); }
  }
  const doc = C.ouvidoriaQrPdf({ jsPDF: FakeDoc }, m, 100);
  assert.ok(doc instanceof FakeDoc);
  assert.deepEqual(formato, [100, 100]);
  assert.equal(rects.length, escuros);
  assert.ok(rects.every((r) => r[4] === 'F' && r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= 100.05 && r[1] + r[3] <= 100.05));
});
