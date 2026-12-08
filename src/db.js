const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'frota.db'));
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');

db.exec(`
CREATE TABLE IF NOT EXISTS usuarios (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  nome        TEXT NOT NULL,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash  TEXT NOT NULL,
  perfil      TEXT NOT NULL CHECK (perfil IN ('master','gestor','motorista')),
  telefone    TEXT,
  cnh         TEXT,
  cnh_categoria TEXT,
  cnh_validade  TEXT,
  gestor_id   INTEGER REFERENCES usuarios(id),
  ativo       INTEGER NOT NULL DEFAULT 1,
  criado_em   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS veiculos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  placa        TEXT NOT NULL,
  marca        TEXT NOT NULL,
  modelo       TEXT NOT NULL,
  ano          INTEGER,
  cor          TEXT,
  renavam      TEXT,
  km           INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','manutencao','inativo')),
  gestor_id    INTEGER NOT NULL REFERENCES usuarios(id),
  motorista_id INTEGER REFERENCES usuarios(id),
  criado_em    TEXT NOT NULL DEFAULT (datetime('now')),
  removido_em  TEXT,
  removido_por INTEGER REFERENCES usuarios(id),
  motivo_remocao TEXT
);

-- Placa única entre veículos que ainda estão na frota
CREATE UNIQUE INDEX IF NOT EXISTS ux_veiculos_placa_ativa
  ON veiculos(placa) WHERE removido_em IS NULL;

-- Um motorista é responsável por no máximo um veículo da frota por vez
CREATE UNIQUE INDEX IF NOT EXISTS ux_veiculos_motorista_ativo
  ON veiculos(motorista_id) WHERE removido_em IS NULL AND motorista_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS atribuicoes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  veiculo_id    INTEGER NOT NULL REFERENCES veiculos(id),
  motorista_id  INTEGER NOT NULL REFERENCES usuarios(id),
  atribuido_por INTEGER NOT NULL REFERENCES usuarios(id),
  inicio        TEXT NOT NULL DEFAULT (datetime('now')),
  fim           TEXT,
  observacao    TEXT
);

CREATE TABLE IF NOT EXISTS auditoria (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER REFERENCES usuarios(id),
  acao       TEXT NOT NULL,
  entidade   TEXT,
  entidade_id INTEGER,
  detalhes   TEXT,
  criado_em  TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Segredo do JWT: variável de ambiente ou um arquivo gerado uma vez em data/
function jwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(DATA_DIR, '.jwt_secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

// Cria o usuário master na primeira execução
function seedMaster() {
  const existe = db.prepare("SELECT id FROM usuarios WHERE perfil = 'master' LIMIT 1").get();
  if (existe) return;
  const email = process.env.MASTER_EMAIL || 'master@frota.local';
  const senha = process.env.MASTER_PASSWORD || 'master123';
  db.prepare(`INSERT INTO usuarios (nome, email, senha_hash, perfil) VALUES (?, ?, ?, 'master')`)
    .run(process.env.MASTER_NAME || 'Master', email, bcrypt.hashSync(senha, 10));
  console.log(`\n[setup] Usuário master criado: ${email}`);
  if (!process.env.MASTER_PASSWORD) {
    console.log(`[setup] Senha padrão: ${senha}  -> troque em "Minha conta" após o primeiro login.\n`);
  }
}

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function audit(usuarioId, acao, entidade, entidadeId, detalhes) {
  db.prepare(`INSERT INTO auditoria (usuario_id, acao, entidade, entidade_id, detalhes) VALUES (?, ?, ?, ?, ?)`)
    .run(usuarioId ?? null, acao, entidade ?? null, entidadeId ?? null, detalhes ?? null);
}

module.exports = { db, jwtSecret, seedMaster, transaction, audit, DATA_DIR };
