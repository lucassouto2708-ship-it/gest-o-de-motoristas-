const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'frota-test-'));
process.env.MASTER_EMAIL = 'master@teste.com';
process.env.MASTER_PASSWORD = 'segredo123';
const app = require('../src/server');

let server, base;
before(() => new Promise((r) => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}/api`; r(); }); }));
after(() => { server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

async function call(token, method, url, body) {
  const res = await fetch(base + url, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
const login = async (email, senha) => (await call(null, 'POST', '/auth/login', { email, senha })).body.token;

test('fluxo completo de perfis e regras da frota', async () => {
  const master = await login('master@teste.com', 'segredo123');
  assert.ok(master);

  // master cria dois gestores
  const g1 = (await call(master, 'POST', '/usuarios', { perfil: 'gestor', nome: 'Gestor Um', email: 'g1@t.com', senha: '123456' })).body;
  const g2 = (await call(master, 'POST', '/usuarios', { perfil: 'gestor', nome: 'Gestor Dois', email: 'g2@t.com', senha: '123456' })).body;
  const tg1 = await login('g1@t.com', '123456');
  const tg2 = await login('g2@t.com', '123456');

  // gestor não pode criar gestor (vira motorista, que exige CNH)
  assert.equal((await call(tg1, 'POST', '/usuarios', { perfil: 'gestor', nome: 'X', email: 'x@t.com', senha: '123456' })).status, 400);

  // gestor cria motoristas da sua equipe
  const m1 = (await call(tg1, 'POST', '/usuarios', { nome: 'Mot Um', email: 'm1@t.com', senha: '123456', cnh: '111' })).body;
  const m2 = (await call(tg1, 'POST', '/usuarios', { nome: 'Mot Dois', email: 'm2@t.com', senha: '123456', cnh: '222' })).body;
  const m3 = (await call(tg2, 'POST', '/usuarios', { nome: 'Mot Tres', email: 'm3@t.com', senha: '123456', cnh: '333' })).body;
  assert.equal(m1.gestor_id, g1.id);

  // veículo sem motorista é recusado
  let r = await call(tg1, 'POST', '/veiculos', { placa: 'ABC1D23', marca: 'Fiat', modelo: 'Strada' });
  assert.equal(r.status, 400);
  assert.match(r.body.erro, /motorista responsável/);

  // motorista de outra equipe é recusado
  r = await call(tg1, 'POST', '/veiculos', { placa: 'ABC1D23', marca: 'Fiat', modelo: 'Strada', motorista_id: m3.id });
  assert.equal(r.status, 400);

  // cadastro válido
  r = await call(tg1, 'POST', '/veiculos', { placa: 'abc-1d23', marca: 'Fiat', modelo: 'Strada', motorista_id: m1.id });
  assert.equal(r.status, 201);
  const v1 = r.body;
  assert.equal(v1.placa, 'ABC1D23');
  assert.equal(v1.motorista_nome, 'Mot Um');

  // placa duplicada e motorista já ocupado
  assert.equal((await call(tg1, 'POST', '/veiculos', { placa: 'ABC1D23', marca: 'VW', modelo: 'Gol', motorista_id: m2.id })).status, 409);
  assert.equal((await call(tg1, 'POST', '/veiculos', { placa: 'XYZ9876', marca: 'VW', modelo: 'Gol', motorista_id: m1.id })).status, 409);

  // gestor 2 não vê nem mexe no veículo do gestor 1
  assert.equal((await call(tg2, 'GET', '/veiculos')).body.length, 0);
  assert.equal((await call(tg2, 'DELETE', `/veiculos/${v1.id}`)).status, 404);

  // motorista vê só o próprio veículo e não pode cadastrar
  const tm1 = await login('m1@t.com', '123456');
  assert.equal((await call(tm1, 'GET', '/painel')).body.veiculo.placa, 'ABC1D23');
  assert.equal((await call(tm1, 'POST', '/veiculos', { placa: 'XYZ9876' })).status, 403);
  assert.equal((await call(tm1, 'GET', '/auditoria')).status, 403);

  // não dá para desativar motorista responsável por veículo
  assert.equal((await call(tg1, 'DELETE', `/usuarios/${m1.id}`)).status, 409);

  // troca de responsável gera histórico
  r = await call(tg1, 'PUT', `/veiculos/${v1.id}/motorista`, { motorista_id: m2.id, observacao: 'férias' });
  assert.equal(r.status, 200);
  assert.equal(r.body.motorista_nome, 'Mot Dois');
  const hist = (await call(master, 'GET', `/veiculos/${v1.id}/historico`)).body;
  assert.equal(hist.length, 2);
  assert.ok(hist[1].fim);
  assert.equal(hist[0].fim, null);

  // agora m1 pode ser desativado e não loga mais
  assert.equal((await call(tg1, 'DELETE', `/usuarios/${m1.id}`)).status, 200);
  assert.equal((await call(tm1, 'GET', '/me')).status, 401);

  // master vê tudo e transfere veículo para outro gestor exigindo motorista da nova equipe
  assert.equal((await call(master, 'GET', '/veiculos')).body.length, 1);
  const dados = { placa: 'ABC1D23', marca: 'Fiat', modelo: 'Strada', gestor_id: g2.id };
  assert.equal((await call(master, 'PUT', `/veiculos/${v1.id}`, dados)).status, 400);
  r = await call(master, 'PUT', `/veiculos/${v1.id}`, { ...dados, motorista_id: m3.id });
  assert.equal(r.status, 200);
  assert.equal(r.body.gestor_id, g2.id);
  assert.equal(r.body.motorista_nome, 'Mot Tres');

  // gestor 2 remove o veículo; vai para "removidos"
  assert.equal((await call(tg2, 'DELETE', `/veiculos/${v1.id}`, { motivo: 'vendido' })).status, 200);
  assert.equal((await call(tg2, 'GET', '/veiculos')).body.length, 0);
  assert.equal((await call(master, 'GET', '/veiculos/removidos')).body[0].motivo_remocao, 'vendido');

  // auditoria registrou as ações
  const aud = (await call(master, 'GET', '/auditoria')).body.map((a) => a.acao);
  assert.ok(aud.some((a) => a.includes('cadastrou o veículo ABC1D23')));
  assert.ok(aud.some((a) => a.includes('removeu o veículo ABC1D23')));
});
