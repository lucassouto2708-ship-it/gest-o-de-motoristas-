# Gestão de Frotas

Plataforma web para gestão de frotas com três perfis de acesso.

| Perfil | O que pode fazer |
|---|---|
| **Master** | Vê e controla tudo: cadastra/desativa gestores e motoristas, vê todos os veículos de todas as frotas, transfere veículos entre gestores, acompanha a auditoria completa. |
| **Gestor de frota** | Cadastra e remove veículos da sua frota, cadastra motoristas da sua equipe e **designa o motorista responsável por cada veículo**. Só enxerga a própria frota. |
| **Motorista** | Entra e vê o veículo que está sob sua responsabilidade. |

## Regras de negócio

- **Todo veículo precisa de um motorista responsável.** Não é possível cadastrar um veículo sem designar um motorista.
- O motorista designado precisa ser da equipe do gestor dono do veículo, estar ativo e não ser responsável por outro veículo (um motorista ↔ um veículo).
- Não é possível desativar um motorista que é responsável por um veículo: antes, designe outro motorista para o veículo.
- Não é possível desativar um gestor que ainda tem veículos ou motoristas: o master transfere primeiro.
- Ao transferir um veículo para outro gestor, o master precisa designar um motorista da nova equipe.
- Remover um veículo tira ele da frota, mas o histórico fica guardado (tela **Removidos**).
- Toda troca de responsável fica no **histórico do veículo** (quem, desde quando, até quando, quem designou).
- Toda ação fica registrada na **auditoria** (visível só para o master).
- O painel alerta CNHs vencidas ou vencendo nos próximos 30 dias.

## Como rodar

Requisito: Node.js 22.13 ou mais novo (usa o SQLite embutido no Node, sem instalar banco).

```bash
npm install
```

```bash
npm start
```

Acesse http://localhost:3000.

Na primeira execução é criado o usuário master:

- E-mail: `master@frota.local`
- Senha: `master123`

Troque a senha em **Minha conta** logo após entrar, ou defina antes da primeira execução:

```bash
MASTER_EMAIL=voce@empresa.com MASTER_PASSWORD='senha-forte' MASTER_NAME='Seu Nome' npm start
```

### Variáveis de ambiente

| Variável | Padrão | Uso |
|---|---|---|
| `PORT` | `3000` | Porta HTTP |
| `DATA_DIR` | `./data` | Onde fica o banco `frota.db` |
| `JWT_SECRET` | gerado em `data/.jwt_secret` | Segredo dos tokens de login |
| `MASTER_EMAIL` / `MASTER_PASSWORD` / `MASTER_NAME` | ver acima | Usuário master inicial |

### Testes

```bash
npm test
```

## Estrutura

```
src/db.js       esquema do banco (SQLite), criação do master, auditoria
src/server.js   API REST (Express) com autenticação JWT e regras por perfil
public/         frontend (HTML/CSS/JS, sem build)
test/           teste de integração da API
```

## API (resumo)

Todas as rotas (exceto login) exigem `Authorization: Bearer <token>`.

| Método | Rota | Quem |
|---|---|---|
| POST | `/api/auth/login` | todos |
| GET/PUT | `/api/me`, PUT `/api/me/senha` | todos |
| GET | `/api/painel` | todos (conteúdo por perfil) |
| GET/POST | `/api/usuarios` | master, gestor (só motoristas próprios) |
| PUT/DELETE | `/api/usuarios/:id`, POST `/api/usuarios/:id/reativar` | master, gestor |
| GET | `/api/veiculos` | todos (filtrado por perfil) |
| POST | `/api/veiculos` (exige `motorista_id`) | master, gestor |
| PUT/DELETE | `/api/veiculos/:id` | master, gestor |
| PUT | `/api/veiculos/:id/motorista` | master, gestor |
| GET | `/api/veiculos/:id/historico`, `/api/veiculos/removidos` | conforme perfil |
| GET | `/api/auditoria` | master |
