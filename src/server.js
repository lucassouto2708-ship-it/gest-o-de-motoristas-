const path = require('node:path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db, jwtSecret, seedMaster, transaction, audit } = require('./db');

seedMaster();
const SECRET = jwtSecret();
const app = express();
app.use(express.json({ limit: '100kb' }));

// ---------------------------------------------------------------- helpers
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, msg) => { throw new HttpError(status, msg); };

const str = (v, max = 200) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max));
const optStr = (v, max) => { const s = str(v, max); return s === '' ? null : s; };
const intOrNull = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) fail(400, `Valor numérico inválido: ${v}`);
  return n;
};
const normPlaca = (p) => str(p, 10).toUpperCase().replace(/[^A-Z0-9]/g, '');
const PLACA_RE = /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/; // antiga (ABC1234) e Mercosul (ABC1D23)
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUS_VEICULO = ['ativo', 'manutencao', 'inativo'];

const publicUser = (u) => u && ({
  id: u.id, nome: u.nome, email: u.email, perfil: u.perfil, telefone: u.telefone,
  cnh: u.cnh, cnh_categoria: u.cnh_categoria, cnh_validade: u.cnh_validade,
  gestor_id: u.gestor_id, ativo: !!u.ativo, criado_em: u.criado_em,
});

const getUser = (id) => db.prepare('SELECT * FROM usuarios WHERE id = ?').get(id);
const getVeiculo = (id) => db.prepare('SELECT * FROM veiculos WHERE id = ? AND removido_em IS NULL').get(id);

// ---------------------------------------------------------------- auth
function auth(req, _res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Não autenticado'));
  try {
    const payload = jwt.verify(token, SECRET);
    const u = getUser(payload.sub);
    if (!u || !u.ativo) return next(new HttpError(401, 'Usuário inativo ou inexistente'));
    req.user = u;
    next();
  } catch {
    next(new HttpError(401, 'Sessão expirada, faça login novamente'));
  }
}
const allow = (...perfis) => (req, _res, next) =>
  perfis.includes(req.user.perfil) ? next() : next(new HttpError(403, 'Sem permissão para esta ação'));

app.post('/api/auth/login', (req, res) => {
  const email = str(req.body.email).toLowerCase();
  const senha = String(req.body.senha || '');
  const u = db.prepare('SELECT * FROM usuarios WHERE email = ?').get(email);
  if (!u || !bcrypt.compareSync(senha, u.senha_hash)) fail(401, 'E-mail ou senha inválidos');
  if (!u.ativo) fail(403, 'Usuário desativado. Fale com o administrador.');
  const token = jwt.sign({ sub: u.id, perfil: u.perfil }, SECRET, { expiresIn: '12h' });
  audit(u.id, 'login', 'usuario', u.id);
  res.json({ token, usuario: publicUser(u) });
});

app.use('/api', auth);

app.get('/api/me', (req, res) => res.json(publicUser(req.user)));

app.put('/api/me', (req, res) => {
  const nome = str(req.body.nome, 120) || fail(400, 'Nome é obrigatório');
  db.prepare('UPDATE usuarios SET nome = ?, telefone = ? WHERE id = ?')
    .run(nome, optStr(req.body.telefone, 30), req.user.id);
  res.json(publicUser(getUser(req.user.id)));
});

app.put('/api/me/senha', (req, res) => {
  const { senha_atual, nova_senha } = req.body;
  if (!bcrypt.compareSync(String(senha_atual || ''), req.user.senha_hash)) fail(400, 'Senha atual incorreta');
  if (!nova_senha || String(nova_senha).length < 6) fail(400, 'A nova senha deve ter ao menos 6 caracteres');
  db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(bcrypt.hashSync(String(nova_senha), 10), req.user.id);
  audit(req.user.id, 'alterou a própria senha', 'usuario', req.user.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- painel
app.get('/api/painel', (req, res) => {
  const u = req.user;
  if (u.perfil === 'motorista') {
    const v = db.prepare('SELECT * FROM veiculos WHERE motorista_id = ? AND removido_em IS NULL').get(u.id);
    return res.json({ veiculo: v || null });
  }
  const scope = u.perfil === 'gestor' ? 'AND v.gestor_id = ' + Number(u.id) : '';
  const mscope = u.perfil === 'gestor' ? 'AND gestor_id = ' + Number(u.id) : '';
  const count = (sql) => db.prepare(sql).get().n;
  res.json({
    veiculos: count(`SELECT COUNT(*) n FROM veiculos v WHERE removido_em IS NULL ${scope}`),
    em_manutencao: count(`SELECT COUNT(*) n FROM veiculos v WHERE removido_em IS NULL AND status = 'manutencao' ${scope}`),
    sem_motorista: count(`SELECT COUNT(*) n FROM veiculos v WHERE removido_em IS NULL AND motorista_id IS NULL ${scope}`),
    motoristas: count(`SELECT COUNT(*) n FROM usuarios WHERE perfil = 'motorista' AND ativo = 1 ${mscope}`),
    motoristas_livres: count(`SELECT COUNT(*) n FROM usuarios m WHERE perfil = 'motorista' AND ativo = 1 ${mscope}
      AND NOT EXISTS (SELECT 1 FROM veiculos v WHERE v.motorista_id = m.id AND v.removido_em IS NULL)`),
    gestores: u.perfil === 'master' ? count(`SELECT COUNT(*) n FROM usuarios WHERE perfil = 'gestor' AND ativo = 1`) : undefined,
    cnh_alerta: db.prepare(`SELECT id, nome, cnh_validade FROM usuarios
      WHERE perfil = 'motorista' AND ativo = 1 AND cnh_validade IS NOT NULL
        AND date(cnh_validade) <= date('now', '+30 days') ${mscope}
      ORDER BY cnh_validade`).all(),
    ultimas_acoes: u.perfil === 'master'
      ? db.prepare(`SELECT a.*, us.nome usuario_nome FROM auditoria a LEFT JOIN usuarios us ON us.id = a.usuario_id
          WHERE a.acao <> 'login' ORDER BY a.id DESC LIMIT 8`).all()
      : undefined,
  });
});

// ---------------------------------------------------------------- usuários
// Master gerencia gestores e motoristas; gestor gerencia apenas os próprios motoristas.
function assertCanManage(actor, alvo) {
  if (!alvo || alvo.perfil === 'master') fail(404, 'Usuário não encontrado');
  if (actor.perfil === 'master') return;
  if (actor.perfil === 'gestor' && alvo.perfil === 'motorista' && alvo.gestor_id === actor.id) return;
  fail(403, 'Sem permissão sobre este usuário');
}

app.get('/api/usuarios', allow('master', 'gestor'), (req, res) => {
  const perfil = req.user.perfil === 'gestor' ? 'motorista' : (req.query.perfil || null);
  const where = ["u.perfil <> 'master'"];
  const params = [];
  if (perfil) { where.push('u.perfil = ?'); params.push(perfil); }
  if (req.user.perfil === 'gestor') { where.push('u.gestor_id = ?'); params.push(req.user.id); }
  else if (req.query.gestor_id) { where.push('u.gestor_id = ?'); params.push(Number(req.query.gestor_id)); }
  if (req.query.inativos !== '1') where.push('u.ativo = 1');
  const rows = db.prepare(`
    SELECT u.*, g.nome gestor_nome,
      v.id veiculo_id, v.placa veiculo_placa, v.modelo veiculo_modelo,
      (SELECT COUNT(*) FROM veiculos x WHERE x.gestor_id = u.id AND x.removido_em IS NULL) total_veiculos,
      (SELECT COUNT(*) FROM usuarios y WHERE y.gestor_id = u.id AND y.ativo = 1) total_motoristas
    FROM usuarios u
    LEFT JOIN usuarios g ON g.id = u.gestor_id
    LEFT JOIN veiculos v ON v.motorista_id = u.id AND v.removido_em IS NULL
    WHERE ${where.join(' AND ')}
    ORDER BY u.ativo DESC, u.nome COLLATE NOCASE`).all(...params);
  res.json(rows.map((r) => ({
    ...publicUser(r), gestor_nome: r.gestor_nome,
    veiculo: r.veiculo_id ? { id: r.veiculo_id, placa: r.veiculo_placa, modelo: r.veiculo_modelo } : null,
    total_veiculos: r.total_veiculos, total_motoristas: r.total_motoristas,
  })));
});

function validarGestor(id) {
  const g = getUser(id);
  if (!g || g.perfil !== 'gestor' || !g.ativo) fail(400, 'Selecione um gestor de frota ativo');
  return g;
}

app.post('/api/usuarios', allow('master', 'gestor'), (req, res) => {
  const b = req.body;
  const perfil = req.user.perfil === 'gestor' ? 'motorista' : b.perfil;
  if (!['gestor', 'motorista'].includes(perfil)) fail(400, 'Perfil inválido');
  const nome = str(b.nome, 120) || fail(400, 'Nome é obrigatório');
  const email = str(b.email, 160).toLowerCase();
  if (!EMAIL_RE.test(email)) fail(400, 'E-mail inválido');
  if (!b.senha || String(b.senha).length < 6) fail(400, 'A senha deve ter ao menos 6 caracteres');
  if (db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email)) fail(409, 'Já existe um usuário com este e-mail');

  let gestorId = null;
  if (perfil === 'motorista') {
    gestorId = req.user.perfil === 'gestor' ? req.user.id : validarGestor(Number(b.gestor_id)).id;
    if (!str(b.cnh)) fail(400, 'CNH é obrigatória para motoristas');
  }
  const r = db.prepare(`INSERT INTO usuarios (nome, email, senha_hash, perfil, telefone, cnh, cnh_categoria, cnh_validade, gestor_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    nome, email, bcrypt.hashSync(String(b.senha), 10), perfil, optStr(b.telefone, 30),
    perfil === 'motorista' ? optStr(b.cnh, 20) : null,
    perfil === 'motorista' ? optStr(b.cnh_categoria, 5) : null,
    perfil === 'motorista' ? optStr(b.cnh_validade, 10) : null,
    gestorId);
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, `cadastrou ${perfil} ${nome}`, 'usuario', id);
  res.status(201).json(publicUser(getUser(id)));
});

app.put('/api/usuarios/:id', allow('master', 'gestor'), (req, res) => {
  const alvo = getUser(Number(req.params.id));
  assertCanManage(req.user, alvo);
  const b = req.body;
  const nome = str(b.nome, 120) || fail(400, 'Nome é obrigatório');
  const email = str(b.email, 160).toLowerCase();
  if (!EMAIL_RE.test(email)) fail(400, 'E-mail inválido');
  if (db.prepare('SELECT 1 FROM usuarios WHERE email = ? AND id <> ?').get(email, alvo.id)) fail(409, 'Já existe um usuário com este e-mail');

  let gestorId = alvo.gestor_id;
  if (alvo.perfil === 'motorista' && req.user.perfil === 'master' && b.gestor_id && Number(b.gestor_id) !== alvo.gestor_id) {
    gestorId = validarGestor(Number(b.gestor_id)).id;
    const v = db.prepare('SELECT placa FROM veiculos WHERE motorista_id = ? AND removido_em IS NULL').get(alvo.id);
    if (v) fail(409, `O motorista é responsável pelo veículo ${v.placa}. Designe outro motorista para ele antes de trocar o gestor.`);
  }
  db.prepare(`UPDATE usuarios SET nome = ?, email = ?, telefone = ?, cnh = ?, cnh_categoria = ?, cnh_validade = ?, gestor_id = ? WHERE id = ?`)
    .run(nome, email, optStr(b.telefone, 30),
      alvo.perfil === 'motorista' ? optStr(b.cnh, 20) : null,
      alvo.perfil === 'motorista' ? optStr(b.cnh_categoria, 5) : null,
      alvo.perfil === 'motorista' ? optStr(b.cnh_validade, 10) : null,
      gestorId, alvo.id);
  if (b.senha) {
    if (String(b.senha).length < 6) fail(400, 'A senha deve ter ao menos 6 caracteres');
    db.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ?').run(bcrypt.hashSync(String(b.senha), 10), alvo.id);
  }
  audit(req.user.id, `editou ${alvo.perfil} ${nome}${b.senha ? ' (senha redefinida)' : ''}`, 'usuario', alvo.id);
  res.json(publicUser(getUser(alvo.id)));
});

app.delete('/api/usuarios/:id', allow('master', 'gestor'), (req, res) => {
  const alvo = getUser(Number(req.params.id));
  assertCanManage(req.user, alvo);
  if (alvo.perfil === 'motorista') {
    const v = db.prepare('SELECT placa FROM veiculos WHERE motorista_id = ? AND removido_em IS NULL').get(alvo.id);
    if (v) fail(409, `${alvo.nome} é responsável pelo veículo ${v.placa}. Designe outro motorista para o veículo antes de desativar.`);
  } else {
    const nv = db.prepare('SELECT COUNT(*) n FROM veiculos WHERE gestor_id = ? AND removido_em IS NULL').get(alvo.id).n;
    const nm = db.prepare('SELECT COUNT(*) n FROM usuarios WHERE gestor_id = ? AND ativo = 1').get(alvo.id).n;
    if (nv || nm) fail(409, `${alvo.nome} ainda tem ${nv} veículo(s) e ${nm} motorista(s). Transfira-os para outro gestor antes de desativar.`);
  }
  db.prepare('UPDATE usuarios SET ativo = 0 WHERE id = ?').run(alvo.id);
  audit(req.user.id, `desativou ${alvo.perfil} ${alvo.nome}`, 'usuario', alvo.id);
  res.json({ ok: true });
});

app.post('/api/usuarios/:id/reativar', allow('master', 'gestor'), (req, res) => {
  const alvo = getUser(Number(req.params.id));
  assertCanManage(req.user, alvo);
  if (alvo.perfil === 'motorista') {
    const g = getUser(alvo.gestor_id);
    if (!g || !g.ativo) fail(409, 'O gestor deste motorista está desativado. Edite o motorista e escolha outro gestor.');
  }
  db.prepare('UPDATE usuarios SET ativo = 1 WHERE id = ?').run(alvo.id);
  audit(req.user.id, `reativou ${alvo.perfil} ${alvo.nome}`, 'usuario', alvo.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- veículos
function assertCanSeeVeiculo(user, v) {
  if (!v) fail(404, 'Veículo não encontrado');
  if (user.perfil === 'master') return;
  if (user.perfil === 'gestor' && v.gestor_id === user.id) return;
  if (user.perfil === 'motorista' && v.motorista_id === user.id) return;
  fail(404, 'Veículo não encontrado');
}
const assertCanEditVeiculo = (user, v) => {
  assertCanSeeVeiculo(user, v);
  if (user.perfil === 'motorista') fail(403, 'Sem permissão para esta ação');
};

// Regra central: todo veículo da frota precisa de um motorista responsável,
// que pertença ao mesmo gestor e não seja responsável por outro veículo.
function validarMotorista(motoristaId, gestorId, veiculoIdAtual = null) {
  if (!motoristaId) fail(400, 'É obrigatório designar o motorista responsável pelo veículo');
  const m = getUser(Number(motoristaId));
  if (!m || m.perfil !== 'motorista') fail(400, 'Motorista inválido');
  if (!m.ativo) fail(400, `${m.nome} está desativado`);
  if (m.gestor_id !== gestorId) fail(400, `${m.nome} não pertence à equipe do gestor deste veículo`);
  const outro = db.prepare('SELECT id, placa FROM veiculos WHERE motorista_id = ? AND removido_em IS NULL').get(m.id);
  if (outro && outro.id !== veiculoIdAtual) fail(409, `${m.nome} já é responsável pelo veículo ${outro.placa}`);
  return m;
}

function lerDadosVeiculo(b) {
  const placa = normPlaca(b.placa);
  if (!PLACA_RE.test(placa)) fail(400, 'Placa inválida (use ABC1234 ou ABC1D23)');
  const marca = str(b.marca, 60) || fail(400, 'Marca é obrigatória');
  const modelo = str(b.modelo, 60) || fail(400, 'Modelo é obrigatório');
  const ano = intOrNull(b.ano);
  if (ano !== null && (ano < 1950 || ano > new Date().getFullYear() + 1)) fail(400, 'Ano inválido');
  const status = b.status || 'ativo';
  if (!STATUS_VEICULO.includes(status)) fail(400, 'Status inválido');
  return { placa, marca, modelo, ano, cor: optStr(b.cor, 30), renavam: optStr(b.renavam, 20), km: intOrNull(b.km) ?? 0, status };
}

const VEICULO_SELECT = `
  SELECT v.*, m.nome motorista_nome, m.telefone motorista_telefone, m.cnh_validade motorista_cnh_validade,
         g.nome gestor_nome,
         (SELECT a.inicio FROM atribuicoes a WHERE a.veiculo_id = v.id AND a.fim IS NULL ORDER BY a.id DESC LIMIT 1) responsavel_desde
  FROM veiculos v
  LEFT JOIN usuarios m ON m.id = v.motorista_id
  LEFT JOIN usuarios g ON g.id = v.gestor_id`;

app.get('/api/veiculos', (req, res) => {
  const where = ['v.removido_em IS NULL'];
  const params = [];
  if (req.user.perfil === 'gestor') { where.push('v.gestor_id = ?'); params.push(req.user.id); }
  if (req.user.perfil === 'motorista') { where.push('v.motorista_id = ?'); params.push(req.user.id); }
  if (req.user.perfil === 'master' && req.query.gestor_id) { where.push('v.gestor_id = ?'); params.push(Number(req.query.gestor_id)); }
  res.json(db.prepare(`${VEICULO_SELECT} WHERE ${where.join(' AND ')} ORDER BY v.placa`).all(...params));
});

app.get('/api/veiculos/removidos', allow('master', 'gestor'), (req, res) => {
  const scope = req.user.perfil === 'gestor' ? 'AND v.gestor_id = ?' : '';
  const params = req.user.perfil === 'gestor' ? [req.user.id] : [];
  res.json(db.prepare(`SELECT v.*, g.nome gestor_nome, r.nome removido_por_nome FROM veiculos v
    LEFT JOIN usuarios g ON g.id = v.gestor_id LEFT JOIN usuarios r ON r.id = v.removido_por
    WHERE v.removido_em IS NOT NULL ${scope} ORDER BY v.removido_em DESC`).all(...params));
});

app.post('/api/veiculos', allow('master', 'gestor'), (req, res) => {
  const d = lerDadosVeiculo(req.body);
  const gestorId = req.user.perfil === 'gestor' ? req.user.id : validarGestor(Number(req.body.gestor_id)).id;
  if (db.prepare('SELECT 1 FROM veiculos WHERE placa = ? AND removido_em IS NULL').get(d.placa)) fail(409, `A placa ${d.placa} já está cadastrada na frota`);
  const m = validarMotorista(req.body.motorista_id, gestorId);
  const id = transaction(() => {
    const r = db.prepare(`INSERT INTO veiculos (placa, marca, modelo, ano, cor, renavam, km, status, gestor_id, motorista_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(d.placa, d.marca, d.modelo, d.ano, d.cor, d.renavam, d.km, d.status, gestorId, m.id);
    const vid = Number(r.lastInsertRowid);
    db.prepare('INSERT INTO atribuicoes (veiculo_id, motorista_id, atribuido_por, observacao) VALUES (?, ?, ?, ?)')
      .run(vid, m.id, req.user.id, 'Cadastro do veículo');
    audit(req.user.id, `cadastrou o veículo ${d.placa} com responsável ${m.nome}`, 'veiculo', vid);
    return vid;
  });
  res.status(201).json(db.prepare(`${VEICULO_SELECT} WHERE v.id = ?`).get(id));
});

app.put('/api/veiculos/:id', allow('master', 'gestor'), (req, res) => {
  const v = getVeiculo(Number(req.params.id));
  assertCanEditVeiculo(req.user, v);
  const d = lerDadosVeiculo(req.body);
  if (db.prepare('SELECT 1 FROM veiculos WHERE placa = ? AND removido_em IS NULL AND id <> ?').get(d.placa, v.id)) fail(409, `A placa ${d.placa} já está cadastrada na frota`);

  // Master pode transferir o veículo para outro gestor; nesse caso precisa designar um motorista da nova equipe.
  let gestorId = v.gestor_id;
  let novoMotorista = null;
  if (req.user.perfil === 'master' && req.body.gestor_id && Number(req.body.gestor_id) !== v.gestor_id) {
    gestorId = validarGestor(Number(req.body.gestor_id)).id;
    novoMotorista = validarMotorista(req.body.motorista_id, gestorId, v.id);
  }
  transaction(() => {
    db.prepare(`UPDATE veiculos SET placa = ?, marca = ?, modelo = ?, ano = ?, cor = ?, renavam = ?, km = ?, status = ?, gestor_id = ? WHERE id = ?`)
      .run(d.placa, d.marca, d.modelo, d.ano, d.cor, d.renavam, d.km, d.status, gestorId, v.id);
    if (novoMotorista) trocarResponsavel(v, novoMotorista, req.user, 'Transferência de gestor');
    audit(req.user.id, `editou o veículo ${d.placa}${novoMotorista ? ' (transferido de gestor)' : ''}`, 'veiculo', v.id);
  });
  res.json(db.prepare(`${VEICULO_SELECT} WHERE v.id = ?`).get(v.id));
});

function trocarResponsavel(v, m, actor, observacao) {
  db.prepare("UPDATE atribuicoes SET fim = datetime('now') WHERE veiculo_id = ? AND fim IS NULL").run(v.id);
  db.prepare('UPDATE veiculos SET motorista_id = ? WHERE id = ?').run(m.id, v.id);
  db.prepare('INSERT INTO atribuicoes (veiculo_id, motorista_id, atribuido_por, observacao) VALUES (?, ?, ?, ?)')
    .run(v.id, m.id, actor.id, observacao);
}

app.put('/api/veiculos/:id/motorista', allow('master', 'gestor'), (req, res) => {
  const v = getVeiculo(Number(req.params.id));
  assertCanEditVeiculo(req.user, v);
  if (Number(req.body.motorista_id) === v.motorista_id) fail(400, 'Este motorista já é o responsável pelo veículo');
  const m = validarMotorista(req.body.motorista_id, v.gestor_id, v.id);
  transaction(() => {
    trocarResponsavel(v, m, req.user, optStr(req.body.observacao, 300));
    audit(req.user.id, `designou ${m.nome} como responsável pelo veículo ${v.placa}`, 'veiculo', v.id);
  });
  res.json(db.prepare(`${VEICULO_SELECT} WHERE v.id = ?`).get(v.id));
});

app.delete('/api/veiculos/:id', allow('master', 'gestor'), (req, res) => {
  const v = getVeiculo(Number(req.params.id));
  assertCanEditVeiculo(req.user, v);
  const motivo = optStr(req.body && req.body.motivo, 300);
  transaction(() => {
    db.prepare("UPDATE atribuicoes SET fim = datetime('now') WHERE veiculo_id = ? AND fim IS NULL").run(v.id);
    db.prepare("UPDATE veiculos SET removido_em = datetime('now'), removido_por = ?, motivo_remocao = ?, motorista_id = NULL WHERE id = ?")
      .run(req.user.id, motivo, v.id);
    audit(req.user.id, `removeu o veículo ${v.placa} da frota${motivo ? ': ' + motivo : ''}`, 'veiculo', v.id);
  });
  res.json({ ok: true });
});

app.get('/api/veiculos/:id/historico', (req, res) => {
  const v = db.prepare('SELECT * FROM veiculos WHERE id = ?').get(Number(req.params.id));
  assertCanSeeVeiculo(req.user, v);
  res.json(db.prepare(`SELECT a.*, m.nome motorista_nome, p.nome atribuido_por_nome FROM atribuicoes a
    JOIN usuarios m ON m.id = a.motorista_id JOIN usuarios p ON p.id = a.atribuido_por
    WHERE a.veiculo_id = ? ORDER BY a.id DESC`).all(v.id));
});

// ---------------------------------------------------------------- auditoria
app.get('/api/auditoria', allow('master'), (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 300, 1000);
  res.json(db.prepare(`SELECT a.*, u.nome usuario_nome, u.perfil usuario_perfil FROM auditoria a
    LEFT JOIN usuarios u ON u.id = a.usuario_id ORDER BY a.id DESC LIMIT ?`).all(limit));
});

// ---------------------------------------------------------------- erros e front
app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Rota não encontrada')));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ erro: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido' });
  if (String(err.code || '').startsWith('ERR_SQLITE') && /UNIQUE/.test(err.message)) {
    return res.status(409).json({ erro: 'Registro duplicado (placa, e-mail ou motorista já em uso)' });
  }
  console.error(err);
  res.status(500).json({ erro: 'Erro interno do servidor' });
});

const PORT = Number(process.env.PORT) || 3000;
if (require.main === module) {
  app.listen(PORT, () => console.log(`Gestão de Frotas rodando em http://localhost:${PORT}`));
}
module.exports = app;
