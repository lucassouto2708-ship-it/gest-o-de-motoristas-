# Gestão da Escala

Plataforma web de gestão de frotas.

- **Backend:** [Supabase](https://supabase.com): banco Postgres com as regras de negócio, login (Supabase Auth) e uma Edge Function para criar usuários.
- **Frontend:** site estático na pasta `docs/`, publicado no **GitHub Pages**: https://lucassouto2708-ship-it.github.io/gest-o-de-motoristas-/

**Multiempresa:** cada cliente é uma **empresa**, com os próprios veículos, gestores e motoristas. Uma empresa nunca vê os dados de outra. O master vê todas.

| Perfil | O que pode fazer |
|---|---|
| **Master** (você) | Cadastra **empresas** (clientes) e pode suspender ou reativar o acesso de cada uma. Cria os logins dos gestores de cada empresa, vê e gerencia veículos, motoristas e auditoria de **todas** as empresas (com filtro por empresa), vincula veículos a uma empresa e transfere veículos e motoristas entre empresas. |
| **Gestor de frota** | Vê **só a própria empresa**. Cadastra e remove veículos, cria os logins dos motoristas e **monta a escala do dia** (qual motorista fica com qual veículo). Uma empresa pode ter vários gestores, e todos veem a frota inteira dela. |
| **Motorista** | Entra e vê o veículo sob sua responsabilidade. Pode trocar a própria senha. |

## Regras de negócio (garantidas pelo banco)

- **Isolamento entre empresas**: o próprio banco (Row Level Security) só entrega a cada usuário os dados da empresa dele, mesmo que alguém tente acessar a API direto.
- **Empresa suspensa**: todos os usuários dela perdem o acesso na hora; os dados ficam guardados.
- **Veículo pode ficar sem motorista**: cadastre a frota primeiro e escale os motoristas depois.
- **Escala do dia** (menu do master e do gestor): uma linha por veículo com o motorista de cada um; troque motoristas entre veículos e salve tudo de uma vez. O motorista continua no veículo até a escala mudar.
- O **motorista** vê o **Carro do dia**: o veículo com ele agora e desde quando.
- O motorista escalado precisa ser da mesma empresa do veículo, estar ativo e estar em um só veículo por vez.
- A placa é única dentro de cada empresa.
- Um motorista com veículo não pode ser desativado nem mudar de empresa: antes, designe outro motorista para o veículo.
- Ao transferir um veículo para outra empresa, o motorista atual sai; o master pode já escolher um motorista da nova empresa.
- Veículo removido sai da frota, mas o histórico fica guardado (tela **Removidos**).
- Toda troca de responsável fica no **histórico do veículo**; toda ação fica na **auditoria**, com a empresa (só o master vê).
- **Modo escuro**: botão na barra lateral (e na tela de login). A escolha fica salva no navegador; sem escolha, segue o tema do sistema.
- **Relatório mensal em PDF** por veículo (botão **Relatório** em Veículos e em Removidos): mostra, dia a dia, quem era o motorista responsável, inclusive trocas no meio do dia. Abre a janela de impressão do navegador; escolha **Salvar como PDF**.
- O painel alerta CNHs vencidas ou vencendo em até 30 dias.
- Só existe um jeito de virar master: rodando `criar_master.sql` no Supabase. Ninguém se promove pela plataforma.

---

## Como publicar (passo a passo)

### 1. Criar o projeto no Supabase

1. Crie uma conta em https://supabase.com e clique em **New project**.
2. Escolha um nome, uma senha para o banco e a região (ex.: *South America (São Paulo)*).

### 2. Criar o banco

1. No projeto, abra **SQL Editor** > **New query**.
2. Cole **todo** o conteúdo de [`supabase/schema.sql`](supabase/schema.sql) e clique em **Run**.

### 3. Publicar a Edge Function `usuarios` (é ela que cria os logins)

**Pelo painel (sem instalar nada):**

1. Abra **Edge Functions** > **Deploy a new function** > **Via Editor**.
2. Nome da função: `usuarios` (exatamente assim).
3. Apague o código de exemplo, cole **todo** o conteúdo de [`supabase/functions/usuarios/index.ts`](supabase/functions/usuarios/index.ts) e clique em **Deploy function**.
4. Nos detalhes da função, **desligue** a opção **Verify JWT** (ou *Enforce JWT verification*). A própria função confere quem está logado antes de qualquer coisa.

**Ou pela linha de comando** (se você usa a [Supabase CLI](https://supabase.com/docs/guides/cli)):

```bash
supabase functions deploy usuarios --no-verify-jwt --project-ref SEU_PROJECT_REF
```

### 4. Criar o seu usuário master

1. Abra **Authentication** > **Users** > **Add user** > **Create new user**.
2. Informe seu e-mail e senha e marque **Auto Confirm User**.
3. Abra o **SQL Editor**, cole o conteúdo de [`supabase/criar_master.sql`](supabase/criar_master.sql), troque `SEU NOME AQUI` e `seu-email@exemplo.com` pelos seus dados e clique em **Run**. Tem que aparecer uma linha com `perfil = master`.

### 5. Fechar o cadastro público (recomendado)

Em **Authentication** > **Sign In / Providers**, desligue **Allow new users to sign up**.
Assim, só quem você (ou um gestor) cadastrar dentro da plataforma consegue ter login. Criar usuários pela plataforma continua funcionando.

### 6. Configurar o front

1. Em **Project Settings** > **API** (ou **API Keys**), copie:
   - a **Project URL** (ex.: `https://abcdefghijkl.supabase.co`);
   - a chave **anon** ou **publishable** (é pública; pode ficar no site).
2. Edite [`docs/config.js`](docs/config.js) e preencha:

```js
window.APP_CONFIG = {
  SUPABASE_URL: 'https://abcdefghijkl.supabase.co',
  SUPABASE_KEY: 'sua-chave-anon-ou-publishable',
};
```

> ⚠️ **Nunca** coloque a chave `service_role` / `secret` no `config.js`: ela daria acesso total ao banco para qualquer pessoa.

### 7. Publicar no GitHub Pages

1. Crie um repositório no GitHub e envie este projeto (com o `docs/config.js` preenchido).
2. No repositório: **Settings** > **Pages** > **Build and deployment**:
   - **Source:** *Deploy from a branch*
   - **Branch:** `main`, pasta **`/docs`** > **Save**
3. Em 1–2 minutos o site fica em `https://SEU-USUARIO.github.io/NOME-DO-REPO/`.
4. (Opcional) No Supabase, em **Authentication** > **URL Configuration**, coloque esse endereço em **Site URL**.

### 8. Usar

1. Entre com o seu e-mail e senha de master.
2. Em **Empresas**, cadastre cada cliente.
3. Em **Gestores**, cadastre o gestor de cada empresa (escolha a empresa, o nome, o e-mail e a senha inicial). O login é criado na hora; passe o e-mail e a senha para a pessoa.
4. O gestor entra e cadastra os **Motoristas** e os **Veículos** da empresa dele, e monta a **Escala do dia**.
5. No topo do menu, o seletor **Empresa** filtra todas as telas por empresa (ou mostra todas).

### Atualizar o banco depois de uma nova versão

Rode de novo o `supabase/schema.sql` inteiro no SQL Editor. Ele atualiza sem apagar dados.

---

## Problemas comuns

| Mensagem | O que fazer |
|---|---|
| “Falta conectar o site ao seu projeto Supabase” | Preencha o `docs/config.js` (passo 6) e faça commit. |
| “Seu login existe, mas não tem cadastro na plataforma” | Rode o `criar_master.sql` com o seu e-mail (passo 4). Para os outros usuários, crie-os pela plataforma, não pelo painel do Supabase. |
| “Não foi possível chamar a função usuarios” | A Edge Function não foi publicada com o nome `usuarios` (passo 3). |
| Erro 401 ao criar usuário | Desligue o **Verify JWT** da função (passo 3, item 4). |
| “Função sem SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY” | Em **Edge Functions** > **Secrets**, crie o segredo `SERVICE_ROLE_KEY` com a chave *service_role* / *secret* do projeto. |

## Estrutura

```
supabase/schema.sql                  tabelas, regras, segurança (RLS) e funções do banco
supabase/criar_master.sql            transforma o seu login em master
supabase/functions/usuarios/index.ts Edge Function: cria/edita/desativa logins
docs/                                site (GitHub Pages): index.html, app.js, styles.css, config.js
tests/run_sql_tests.sh               testes do banco (instalação nova e atualização) num Postgres local
```

## Como funciona a segurança

- O site só usa a chave pública. O que cada pessoa pode **ver** é decidido pelo **RLS** (Row Level Security) do Postgres: o gestor só recebe a frota dele, o motorista só o próprio veículo.
- Ninguém grava direto nas tabelas. Toda alteração passa por funções do banco que conferem perfil, equipe e regras antes de gravar.
- Criar ou editar login exige a chave `service_role`, que fica **só** dentro da Edge Function, no servidor do Supabase. A função confere o token de quem chamou e pede ao banco para validar a permissão antes de criar o login.
- Usuário desativado perde o acesso aos dados na hora e fica bloqueado para novos logins.

## Testes

Os testes do banco precisam do PostgreSQL 15 ou mais novo instalado localmente:

```bash
./tests/run_sql_tests.sh
```
