import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PIXEL_VAGAS, htmlTemPixel, publicoVagas, objetivoVagas,
  proximoNumero, nomeCampanha, nomeConjunto, nomeAnuncio,
} from '../supabase/functions/rh-campanha-ia/regras.mjs';

test('nomes seguem [número] + objetivo/local/formato', () => {
  assert.equal(nomeCampanha(7, 'LEADS', 'Vaga de Emprego — Padeiro'), '[07] [LEADS] Vaga de Emprego — Padeiro');
  assert.equal(nomeConjunto(1), '[01] [Goiânia 10 km] [Aberto 18-65+]');
  assert.equal(nomeAnuncio(1, 'feed'), '[01] [Imagem Feed 1x1]');
  assert.equal(nomeAnuncio(2, 'story'), '[02] [Imagem Story 9x16]');
});

test('número continua do maior já usado, contando as campanhas antigas', () => {
  assert.equal(proximoNumero([], 0), 1);
  assert.equal(proximoNumero(['[TRAFEGO] [FORMS] Vaga de Emprego', null], 6), 7);
  assert.equal(proximoNumero(['[07] [LEADS] Vaga', '[12] [TRAFEGO] Outra'], 6), 13);
});

test('com Pixel vai de Leads; sem Pixel ou por escolha, Tráfego', () => {
  const leads = objetivoVagas(true, undefined);
  assert.equal(leads.objetivo, 'OUTCOME_LEADS');
  assert.deepEqual(leads.promoted_object, { pixel_id: PIXEL_VAGAS, custom_event_type: 'LEAD' });
  assert.equal(objetivoVagas(false, 'candidaturas').objetivo, 'OUTCOME_TRAFFIC');
  assert.equal(objetivoVagas(true, 'cliques').objetivo, 'OUTCOME_TRAFFIC');
});

test('Pixel reconhecido só quando o script e o número estão no site', () => {
  assert.ok(htmlTemPixel(`fbevents.js fbq('init', '${PIXEL_VAGAS}')`));
  assert.ok(!htmlTemPixel('<html></html>'));
  assert.ok(!htmlTemPixel('fbevents.js outro pixel'));
});

test('público: 10 km do endereço, só Facebook e Instagram', () => {
  const p = publicoVagas();
  assert.deepEqual(p.geo_locations.custom_locations, [
    { latitude: -16.7261, longitude: -49.2489, radius: 10, distance_unit: 'kilometer' },
  ]);
  assert.deepEqual(p.publisher_platforms, ['facebook', 'instagram']);
});
