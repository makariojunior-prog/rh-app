// Aba Treinamentos: o que pode ser enviado e quem enxerga a tela.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carregarTreinamentos, HTML } from './treinamentos.mjs';

const { erroArquivoTreinamento, linkDasObservacoes } = carregarTreinamentos();
const MB = 1024 * 1024;
const arq = (name, type, size = MB) => ({ name, type, size });

test('aceita PDF e imagem até 50 MB', () => {
  assert.equal(erroArquivoTreinamento(arq('camara.pdf', 'application/pdf')), null);
  assert.equal(erroArquivoTreinamento(arq('foto.JPG', 'image/jpeg')), null);
  assert.equal(erroArquivoTreinamento(arq('foto.heic', '')), null);
  assert.equal(erroArquivoTreinamento(arq('limite.pdf', 'application/pdf', 50 * MB)), null);
});

test('recusa arquivo grande, vídeo, Word e outros tipos', () => {
  assert.match(erroArquivoTreinamento(arq('g.pdf', 'application/pdf', 50 * MB + 1)), /50 MB/);
  assert.match(erroArquivoTreinamento(arq('aula.mp4', 'video/mp4')), /Drive/);
  assert.match(erroArquivoTreinamento(arq('aula.MOV', '')), /Drive/);
  assert.match(erroArquivoTreinamento(arq('camara.docx', '')), /PDF/);
  assert.match(erroArquivoTreinamento(arq('pacote.zip', 'application/zip')), /apenas PDF ou imagem/);
  assert.match(erroArquivoTreinamento(null), /Selecione/);
});

test('acha o link do vídeo nas observações, só http(s)', () => {
  assert.equal(linkDasObservacoes('Vídeo: https://drive.google.com/file/d/abc/view.'), 'https://drive.google.com/file/d/abc/view');
  assert.equal(linkDasObservacoes('javascript:alert(1)'), null);
  assert.equal(linkDasObservacoes(null), null);
});

test('tela está no menu, na lista de permissões, nos administradores e na rota', () => {
  assert.match(HTML, /\{k:'treinamentos', l:'🎓 Treinamentos'\}/);
  assert.match(HTML, /\{k:'treinamentos',l:'🎓 Treinamentos'\}/);
  assert.match(HTML, /const paginasPermitidas = isAdmin\s*\? \[[^\]]*'treinamentos'/);
  assert.match(HTML, /page==="treinamentos"&&<TreinamentosPage/);
});

test('Normas & NRs não mistura os treinamentos com os documentos legais', () => {
  assert.match(HTML, /\.neq\('categoria',CATEGORIA_TREINAMENTO\)/);
});
