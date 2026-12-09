-- =====================================================================
--  GESTÃO DE FROTAS (multiempresa) — schema do Supabase
--
--  Rode este arquivo inteiro no SQL Editor do Supabase.
--  - Instalação nova: cria tudo.
--  - Já rodou a versão anterior: atualiza sem perder dados. Gestores,
--    motoristas e veículos que já existiam vão para uma "Empresa padrão".
--  Pode ser rodado de novo quantas vezes quiser.
-- =====================================================================

create schema if not exists privado;   -- funções internas (não expostas pela API)
revoke all on schema privado from public;

-- ---------------------------------------------------------------- tabelas
create table if not exists public.empresas (
  id         bigint generated always as identity primary key,
  nome       text not null,
  cnpj       text,
  telefone   text,
  email      text,
  ativo      boolean not null default true,
  criado_em  timestamptz not null default now()
);
create unique index if not exists ux_empresas_cnpj on public.empresas (cnpj) where cnpj is not null;

create table if not exists public.usuarios (
  id            uuid primary key references auth.users(id) on delete cascade,
  nome          text not null,
  email         text not null,
  perfil        text not null check (perfil in ('master', 'gestor', 'motorista')),
  empresa_id    bigint references public.empresas(id),
  telefone      text,
  cnh           text,
  cnh_categoria text,
  cnh_validade  date,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now()
);
create unique index if not exists ux_usuarios_email on public.usuarios (lower(email));

create table if not exists public.veiculos (
  id             bigint generated always as identity primary key,
  empresa_id     bigint references public.empresas(id),
  placa          text not null,
  marca          text not null,
  modelo         text not null,
  ano            int,
  cor            text,
  renavam        text,
  km             int not null default 0 check (km >= 0),
  status         text not null default 'ativo' check (status in ('ativo', 'manutencao', 'inativo')),
  motorista_id   uuid references public.usuarios(id),
  criado_em      timestamptz not null default now(),
  removido_em    timestamptz,
  removido_por   uuid references public.usuarios(id),
  motivo_remocao text
);

create table if not exists public.atribuicoes (
  id            bigint generated always as identity primary key,
  veiculo_id    bigint not null references public.veiculos(id),
  motorista_id  uuid not null references public.usuarios(id),
  atribuido_por uuid not null references public.usuarios(id),
  inicio        timestamptz not null default now(),
  fim           timestamptz,
  observacao    text
);
create index if not exists ix_atribuicoes_veiculo on public.atribuicoes (veiculo_id);

create table if not exists public.auditoria (
  id          bigint generated always as identity primary key,
  usuario_id  uuid references public.usuarios(id) on delete set null,
  empresa_id  bigint references public.empresas(id),
  acao        text not null,
  entidade    text,
  entidade_id text,
  criado_em   timestamptz not null default now()
);

-- ---------------------------------------------------------------- atualização da versão anterior (sem empresas)
alter table public.usuarios  add column if not exists empresa_id bigint references public.empresas(id);
alter table public.veiculos  add column if not exists empresa_id bigint references public.empresas(id);
alter table public.auditoria add column if not exists empresa_id bigint references public.empresas(id);

do $$
declare e bigint;
begin
  if exists (select 1 from public.usuarios where perfil <> 'master' and empresa_id is null)
     or exists (select 1 from public.veiculos where empresa_id is null) then
    insert into public.empresas (nome) values ('Empresa padrão') returning id into e;
    update public.usuarios set empresa_id = e where perfil <> 'master' and empresa_id is null;
    update public.veiculos set empresa_id = e where empresa_id is null;
    update public.auditoria set empresa_id = e where empresa_id is null and usuario_id in
      (select id from public.usuarios where empresa_id = e);
  end if;
end $$;

-- objetos que dependem de colunas antigas são recriados mais abaixo
drop view if exists public.vw_usuarios, public.vw_veiculos, public.vw_atribuicoes, public.vw_auditoria, public.vw_empresas;
drop policy if exists usuarios_select on public.usuarios;
drop policy if exists veiculos_select on public.veiculos;
drop policy if exists atribuicoes_select on public.atribuicoes;
drop policy if exists auditoria_select on public.auditoria;
drop policy if exists empresas_select on public.empresas;
alter table public.veiculos drop column if exists gestor_id;
alter table public.usuarios drop column if exists gestor_id;
drop index if exists public.ux_veiculos_placa_ativa;
drop function if exists public.painel();
drop function if exists privado.audit(uuid, text, text, text);
drop function if exists privado.validar_gestor(uuid);
drop function if exists privado.validar_motorista(uuid, uuid, bigint);

alter table public.veiculos alter column empresa_id set not null;
-- O motorista do veículo é opcional: a frota é cadastrada antes e a escala é montada depois.
-- (versões anteriores exigiam motorista em todo veículo da frota)
alter table public.veiculos drop constraint if exists veiculo_na_frota_tem_motorista;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'usuario_empresa_conforme_perfil') then
    -- master não pertence a empresa; gestor e motorista pertencem a exatamente uma
    alter table public.usuarios add constraint usuario_empresa_conforme_perfil
      check ((perfil = 'master') = (empresa_id is null));
  end if;
end $$;

create index if not exists ix_usuarios_empresa on public.usuarios (empresa_id);
create index if not exists ix_veiculos_empresa on public.veiculos (empresa_id);
create index if not exists ix_auditoria_empresa on public.auditoria (empresa_id);
-- Placa única dentro da empresa, entre os veículos que estão na frota
create unique index if not exists ux_veiculos_placa_empresa on public.veiculos (empresa_id, placa) where removido_em is null;
-- Um motorista é responsável por no máximo um veículo por vez
create unique index if not exists ux_veiculos_motorista_ativo on public.veiculos (motorista_id)
  where removido_em is null and motorista_id is not null;

-- ---------------------------------------------------------------- usuário logado
-- Perfil de quem está logado. Null se não tem cadastro, está desativado ou a empresa está suspensa.
create or replace function public.perfil_atual() returns text
language sql stable security definer set search_path = public as $$
  select u.perfil from public.usuarios u
  left join public.empresas e on e.id = u.empresa_id
  where u.id = auth.uid() and u.ativo and (u.perfil = 'master' or e.ativo)
$$;

-- Empresa de quem está logado (null para o master)
create or replace function public.minha_empresa() returns bigint
language sql stable security definer set search_path = public as $$
  select empresa_id from public.usuarios where id = auth.uid()
$$;

-- ---------------------------------------------------------------- RLS (leitura)
-- Ninguém escreve direto nas tabelas: toda escrita passa pelas funções abaixo,
-- que validam as regras. As políticas só controlam o que cada um pode VER:
-- o master vê tudo; os demais, só a própria empresa.
alter table public.empresas    enable row level security;
alter table public.usuarios    enable row level security;
alter table public.veiculos    enable row level security;
alter table public.atribuicoes enable row level security;
alter table public.auditoria   enable row level security;

create policy empresas_select on public.empresas for select to authenticated using (
  (select public.perfil_atual()) = 'master'
  or id = (select public.minha_empresa())   -- a própria empresa (inclusive para saber se está suspensa)
);

create policy usuarios_select on public.usuarios for select to authenticated using (
  id = auth.uid()
  or (select public.perfil_atual()) = 'master'
  or ((select public.perfil_atual()) = 'gestor' and empresa_id = (select public.minha_empresa()))
);

create policy veiculos_select on public.veiculos for select to authenticated using (
  (select public.perfil_atual()) = 'master'
  or ((select public.perfil_atual()) = 'gestor' and empresa_id = (select public.minha_empresa()))
  or ((select public.perfil_atual()) = 'motorista' and motorista_id = auth.uid() and removido_em is null)
);

create policy atribuicoes_select on public.atribuicoes for select to authenticated using (
  exists (select 1 from public.veiculos v where v.id = veiculo_id)  -- segue a visibilidade do veículo
);

create policy auditoria_select on public.auditoria for select to authenticated using (
  (select public.perfil_atual()) = 'master'
);

-- ---------------------------------------------------------------- views para o front
-- security_invoker: a view respeita o RLS de quem consulta
create view public.vw_empresas with (security_invoker = true) as
select e.*,
       (select count(*) from public.usuarios u where u.empresa_id = e.id and u.perfil = 'gestor' and u.ativo)    as total_gestores,
       (select count(*) from public.usuarios u where u.empresa_id = e.id and u.perfil = 'motorista' and u.ativo) as total_motoristas,
       (select count(*) from public.veiculos v where v.empresa_id = e.id and v.removido_em is null)              as total_veiculos
from public.empresas e;

create view public.vw_usuarios with (security_invoker = true) as
select u.id, u.nome, u.email, u.perfil, u.empresa_id, u.telefone, u.cnh, u.cnh_categoria, u.cnh_validade,
       u.ativo, u.criado_em,
       e.nome   as empresa_nome,
       v.id     as veiculo_id,
       v.placa  as veiculo_placa,
       v.modelo as veiculo_modelo
from public.usuarios u
left join public.empresas e on e.id = u.empresa_id
left join public.veiculos v on v.motorista_id = u.id and v.removido_em is null;

create view public.vw_veiculos with (security_invoker = true) as
select v.*,
       e.nome         as empresa_nome,
       m.nome         as motorista_nome,
       m.telefone     as motorista_telefone,
       m.cnh_validade as motorista_cnh_validade,
       r.nome         as removido_por_nome,
       (select a.inicio from public.atribuicoes a
         where a.veiculo_id = v.id and a.fim is null order by a.id desc limit 1) as responsavel_desde
from public.veiculos v
left join public.empresas e on e.id = v.empresa_id
left join public.usuarios m on m.id = v.motorista_id
left join public.usuarios r on r.id = v.removido_por;

create view public.vw_atribuicoes with (security_invoker = true) as
select a.*, m.nome as motorista_nome, p.nome as atribuido_por_nome
from public.atribuicoes a
left join public.usuarios m on m.id = a.motorista_id
left join public.usuarios p on p.id = a.atribuido_por;

create view public.vw_auditoria with (security_invoker = true) as
select a.*, u.nome as usuario_nome, u.perfil as usuario_perfil, e.nome as empresa_nome
from public.auditoria a
left join public.usuarios u on u.id = a.usuario_id
left join public.empresas e on e.id = a.empresa_id;

-- ---------------------------------------------------------------- funções internas (schema privado)
create or replace function privado.ator(p_id uuid) returns public.usuarios
language plpgsql stable set search_path = public as $$
declare u public.usuarios;
begin
  if p_id is null then raise exception 'Não autenticado' using errcode = '42501'; end if;
  select * into u from public.usuarios where id = p_id;
  if not found or not u.ativo then
    raise exception 'Seu usuário não tem acesso à plataforma' using errcode = '42501';
  end if;
  if u.perfil <> 'master' and not exists (select 1 from public.empresas where id = u.empresa_id and ativo) then
    raise exception 'O acesso da sua empresa está suspenso' using errcode = '42501';
  end if;
  return u;
end $$;

create or replace function privado.audit(p_ator uuid, p_empresa bigint, p_acao text, p_entidade text, p_entidade_id text) returns void
language sql set search_path = public as $$
  insert into public.auditoria (usuario_id, empresa_id, acao, entidade, entidade_id)
  values (p_ator, p_empresa, p_acao, p_entidade, p_entidade_id)
$$;

create or replace function privado.txt(p jsonb, k text, maximo int default 200) returns text
language sql immutable as $$ select nullif(left(btrim(p ->> k), maximo), '') $$;

create or replace function privado.inteiro(p jsonb, k text, rotulo text) returns int
language plpgsql immutable as $$
declare s text := nullif(btrim(p ->> k), '');
begin
  if s is null then return null; end if;
  if s !~ '^[0-9]{1,9}$' then raise exception '% inválido: %', rotulo, s; end if;
  return s::int;
end $$;

create or replace function privado.data(p jsonb, k text, rotulo text) returns date
language plpgsql immutable as $$
declare s text := nullif(btrim(p ->> k), '');
begin
  if s is null then return null; end if;
  begin
    return s::date;
  exception when others then
    raise exception '% inválida: %', rotulo, s;
  end;
end $$;

create or replace function privado.uuid_ou_nulo(s text) returns uuid
language plpgsql immutable as $$
begin
  if s is null or btrim(s) = '' then return null; end if;
  return btrim(s)::uuid;
exception when invalid_text_representation then
  raise exception 'Identificador inválido: %', s;
end $$;

create or replace function privado.id_ou_nulo(s text) returns bigint
language plpgsql immutable as $$
begin
  if s is null or btrim(s) = '' then return null; end if;
  if btrim(s) !~ '^[0-9]{1,18}$' then raise exception 'Identificador inválido: %', s; end if;
  return btrim(s)::bigint;
end $$;

create or replace function privado.validar_empresa(p_id bigint) returns public.empresas
language plpgsql stable set search_path = public as $$
declare e public.empresas;
begin
  select * into e from public.empresas where id = p_id;
  if not found then raise exception 'Selecione a empresa'; end if;
  if not e.ativo then raise exception 'A empresa % está suspensa', e.nome; end if;
  return e;
end $$;

-- Empresa em que a ação acontece: o master escolhe (campo empresa_id); os demais usam a própria.
create or replace function privado.empresa_da_acao(a public.usuarios, p jsonb) returns bigint
language plpgsql stable set search_path = public as $$
begin
  if a.perfil = 'master' then
    return (privado.validar_empresa(privado.id_ou_nulo(p ->> 'empresa_id'))).id;
  end if;
  return a.empresa_id;
end $$;

-- Motorista precisa existir, estar ativo, ser da empresa do veículo
-- e não ser responsável por outro veículo.
create or replace function privado.validar_motorista(p_motorista uuid, p_empresa bigint, p_veiculo bigint) returns public.usuarios
language plpgsql stable set search_path = public as $$
declare m public.usuarios; o_id bigint; o_placa text;
begin
  if p_motorista is null then raise exception 'Selecione o motorista'; end if;
  select * into m from public.usuarios where id = p_motorista;
  if not found or m.perfil <> 'motorista' then raise exception 'Motorista inválido'; end if;
  if m.empresa_id is distinct from p_empresa then raise exception '% não pertence a esta empresa', m.nome; end if;
  if not m.ativo then raise exception '% está desativado', m.nome; end if;
  select id, placa into o_id, o_placa from public.veiculos where motorista_id = m.id and removido_em is null;
  if found and o_id is distinct from p_veiculo then
    raise exception '% já é responsável pelo veículo %', m.nome, o_placa;
  end if;
  return m;
end $$;

create or replace function privado.dados_veiculo(p jsonb) returns public.veiculos
language plpgsql stable as $$
declare v public.veiculos;
begin
  v.placa := upper(regexp_replace(coalesce(p ->> 'placa', ''), '[^A-Za-z0-9]', '', 'g'));
  if v.placa !~ '^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$' then
    raise exception 'Placa inválida (use ABC1234 ou ABC1D23)';
  end if;
  v.marca := privado.txt(p, 'marca', 60);
  if v.marca is null then raise exception 'Marca é obrigatória'; end if;
  v.modelo := privado.txt(p, 'modelo', 60);
  if v.modelo is null then raise exception 'Modelo é obrigatório'; end if;
  v.ano := privado.inteiro(p, 'ano', 'Ano');
  if v.ano is not null and (v.ano < 1950 or v.ano > extract(year from now())::int + 1) then
    raise exception 'Ano inválido';
  end if;
  v.cor := privado.txt(p, 'cor', 30);
  v.renavam := privado.txt(p, 'renavam', 20);
  v.km := coalesce(privado.inteiro(p, 'km', 'Quilometragem'), 0);
  v.status := coalesce(privado.txt(p, 'status', 20), 'ativo');
  if v.status not in ('ativo', 'manutencao', 'inativo') then raise exception 'Status inválido'; end if;
  return v;
end $$;

-- Encerra o responsável atual e (se p_motorista não for null) abre o novo no histórico.
create or replace function privado.trocar_responsavel(p_veiculo bigint, p_motorista uuid, p_ator uuid, p_obs text) returns void
language sql set search_path = public as $$
  update public.atribuicoes set fim = now() where veiculo_id = p_veiculo and fim is null;
  update public.veiculos set motorista_id = p_motorista where id = p_veiculo;
  insert into public.atribuicoes (veiculo_id, motorista_id, atribuido_por, observacao)
  select p_veiculo, p_motorista, p_ator, p_obs where p_motorista is not null;
$$;

-- Master gerencia gestores e motoristas de qualquer empresa;
-- gestor gerencia apenas os motoristas da própria empresa.
create or replace function privado.alvo_gerenciavel(a public.usuarios, p_alvo uuid) returns public.usuarios
language plpgsql stable set search_path = public as $$
declare t public.usuarios;
begin
  select * into t from public.usuarios where id = p_alvo;
  if not found or t.perfil = 'master' then raise exception 'Usuário não encontrado'; end if;
  if a.perfil = 'master' then return t; end if;
  if a.perfil = 'gestor' and t.empresa_id = a.empresa_id then
    if t.perfil = 'motorista' then return t; end if;
    raise exception 'Somente o master gerencia gestores' using errcode = '42501';
  end if;
  raise exception 'Usuário não encontrado';
end $$;

create or replace function privado.veiculo_editavel(a public.usuarios, p_id bigint) returns public.veiculos
language plpgsql stable set search_path = public as $$
declare v public.veiculos;
begin
  if a.perfil not in ('master', 'gestor') then raise exception 'Sem permissão para esta ação' using errcode = '42501'; end if;
  select * into v from public.veiculos where id = p_id and removido_em is null;
  if not found or (a.perfil = 'gestor' and v.empresa_id <> a.empresa_id) then raise exception 'Veículo não encontrado'; end if;
  return v;
end $$;

-- ---------------------------------------------------------------- RPCs chamadas pelo front
-- p_empresa: filtro opcional do master. Para os demais o RLS já limita à própria empresa.
create or replace function public.painel(p_empresa bigint default null) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare p text := public.perfil_atual();
begin
  if p is null then raise exception 'Seu usuário não tem acesso à plataforma' using errcode = '42501'; end if;
  if p = 'motorista' then
    return jsonb_build_object('veiculo',
      (select to_jsonb(v) || jsonb_build_object('desde',
                (select max(at.inicio) from public.atribuicoes at where at.veiculo_id = v.id and at.fim is null))
       from public.veiculos v where v.motorista_id = auth.uid() and v.removido_em is null));
  end if;
  if p <> 'master' then p_empresa := null; end if;
  return jsonb_build_object(
    'veiculos',      (select count(*) from public.veiculos where removido_em is null and (p_empresa is null or empresa_id = p_empresa)),
    'em_manutencao', (select count(*) from public.veiculos where removido_em is null and status = 'manutencao' and (p_empresa is null or empresa_id = p_empresa)),
    'sem_motorista', (select count(*) from public.veiculos where removido_em is null and motorista_id is null and (p_empresa is null or empresa_id = p_empresa)),
    'motoristas',    (select count(*) from public.usuarios where perfil = 'motorista' and ativo and (p_empresa is null or empresa_id = p_empresa)),
    'motoristas_livres', (select count(*) from public.usuarios m where m.perfil = 'motorista' and m.ativo
                            and (p_empresa is null or m.empresa_id = p_empresa)
                            and not exists (select 1 from public.veiculos v where v.motorista_id = m.id and v.removido_em is null)),
    'gestores',      (select count(*) from public.usuarios where perfil = 'gestor' and ativo and (p_empresa is null or empresa_id = p_empresa)),
    'empresas',      case when p = 'master' then (select count(*) from public.empresas where ativo) end,
    'cnh_alerta',    coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nome', nome, 'cnh_validade', cnh_validade) order by cnh_validade)
                       from public.usuarios where perfil = 'motorista' and ativo and cnh_validade <= current_date + 30
                         and (p_empresa is null or empresa_id = p_empresa)), '[]'::jsonb),
    'ultimas_acoes', case when p = 'master' then coalesce((select jsonb_agg(x order by x.id desc)
                       from (select id, acao, usuario_nome, empresa_nome, criado_em from public.vw_auditoria
                             where p_empresa is null or empresa_id = p_empresa order by id desc limit 8) x), '[]'::jsonb) end
  );
end $$;

-- Empresas: só o master
create or replace function public.salvar_empresa(p_id bigint, p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  v_nome text := privado.txt(p, 'nome', 120);
  v_cnpj text := nullif(regexp_replace(coalesce(p ->> 'cnpj', ''), '[^0-9]', '', 'g'), '');
  v_id bigint;
begin
  if a.perfil <> 'master' then raise exception 'Somente o master gerencia empresas' using errcode = '42501'; end if;
  if v_nome is null then raise exception 'Nome da empresa é obrigatório'; end if;
  if v_cnpj is not null and length(v_cnpj) <> 14 then raise exception 'CNPJ deve ter 14 números'; end if;
  if v_cnpj is not null and exists (select 1 from public.empresas where cnpj = v_cnpj and id is distinct from p_id) then
    raise exception 'Já existe uma empresa com este CNPJ';
  end if;
  if p_id is null then
    insert into public.empresas (nome, cnpj, telefone, email)
    values (v_nome, v_cnpj, privado.txt(p, 'telefone', 30), lower(privado.txt(p, 'email', 160)))
    returning id into v_id;
    perform privado.audit(a.id, v_id, format('cadastrou a empresa %s', v_nome), 'empresa', v_id::text);
  else
    update public.empresas set nome = v_nome, cnpj = v_cnpj, telefone = privado.txt(p, 'telefone', 30),
      email = lower(privado.txt(p, 'email', 160))
    where id = p_id returning id into v_id;
    if v_id is null then raise exception 'Empresa não encontrada'; end if;
    perform privado.audit(a.id, v_id, format('editou a empresa %s', v_nome), 'empresa', v_id::text);
  end if;
  return v_id;
end $$;

create or replace function public.definir_status_empresa(p_id bigint, p_ativo boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  e public.empresas;
begin
  if a.perfil <> 'master' then raise exception 'Somente o master gerencia empresas' using errcode = '42501'; end if;
  update public.empresas set ativo = p_ativo where id = p_id returning * into e;
  if e.id is null then raise exception 'Empresa não encontrada'; end if;
  perform privado.audit(a.id, e.id, format('%s a empresa %s', case when p_ativo then 'reativou' else 'suspendeu' end, e.nome), 'empresa', e.id::text);
end $$;

create or replace function public.cadastrar_veiculo(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  d public.veiculos;
  emp bigint;
  m public.usuarios;
  vid bigint;
begin
  if a.perfil not in ('master', 'gestor') then raise exception 'Sem permissão para esta ação' using errcode = '42501'; end if;
  d := privado.dados_veiculo(p);
  emp := privado.empresa_da_acao(a, p);
  if exists (select 1 from public.veiculos where empresa_id = emp and placa = d.placa and removido_em is null) then
    raise exception 'A placa % já está cadastrada na frota desta empresa', d.placa;
  end if;
  -- motorista é opcional no cadastro; se vier, precisa ser válido
  if privado.uuid_ou_nulo(p ->> 'motorista_id') is not null then
    m := privado.validar_motorista(privado.uuid_ou_nulo(p ->> 'motorista_id'), emp, null);
  end if;

  insert into public.veiculos (empresa_id, placa, marca, modelo, ano, cor, renavam, km, status, motorista_id)
  values (emp, d.placa, d.marca, d.modelo, d.ano, d.cor, d.renavam, d.km, d.status, m.id)
  returning id into vid;
  if m.id is not null then
    insert into public.atribuicoes (veiculo_id, motorista_id, atribuido_por, observacao)
    values (vid, m.id, a.id, 'Cadastro do veículo');
    perform privado.audit(a.id, emp, format('cadastrou o veículo %s com responsável %s', d.placa, m.nome), 'veiculo', vid::text);
  else
    perform privado.audit(a.id, emp, format('cadastrou o veículo %s sem motorista', d.placa), 'veiculo', vid::text);
  end if;
  return vid;
end $$;

create or replace function public.editar_veiculo(p_id bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  v public.veiculos;
  d public.veiculos;
  emp bigint;
  nova_emp bigint := privado.id_ou_nulo(p ->> 'empresa_id');
  m public.usuarios;
begin
  v := privado.veiculo_editavel(a, p_id);
  d := privado.dados_veiculo(p);
  emp := v.empresa_id;
  -- Master pode passar o veículo para outra empresa; o motorista atual (da empresa antiga) sai
  -- e, opcionalmente, já entra um motorista da nova empresa.
  if a.perfil = 'master' and nova_emp is not null and nova_emp <> v.empresa_id then
    emp := (privado.validar_empresa(nova_emp)).id;
    if privado.uuid_ou_nulo(p ->> 'motorista_id') is not null then
      m := privado.validar_motorista(privado.uuid_ou_nulo(p ->> 'motorista_id'), emp, v.id);
    end if;
  end if;
  if exists (select 1 from public.veiculos where empresa_id = emp and placa = d.placa and removido_em is null and id <> v.id) then
    raise exception 'A placa % já está cadastrada na frota desta empresa', d.placa;
  end if;

  update public.veiculos set empresa_id = emp, placa = d.placa, marca = d.marca, modelo = d.modelo, ano = d.ano,
    cor = d.cor, renavam = d.renavam, km = d.km, status = d.status
  where id = v.id;
  if emp <> v.empresa_id then
    if m.id is not null then
      perform privado.trocar_responsavel(v.id, m.id, a.id, 'Transferência de empresa');
    else
      perform privado.trocar_responsavel(v.id, null, a.id, null);
    end if;
    perform privado.audit(a.id, v.empresa_id, format('transferiu o veículo %s para outra empresa', d.placa), 'veiculo', v.id::text);
    perform privado.audit(a.id, emp, format('recebeu o veículo %s por transferência, %s', d.placa,
      coalesce('responsável ' || m.nome, 'sem motorista')), 'veiculo', v.id::text);
  else
    perform privado.audit(a.id, emp, format('editou o veículo %s', d.placa), 'veiculo', v.id::text);
  end if;
end $$;

create or replace function public.designar_motorista(p_veiculo_id bigint, p_motorista_id uuid, p_observacao text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  v public.veiculos;
  m public.usuarios;
begin
  v := privado.veiculo_editavel(a, p_veiculo_id);
  if p_motorista_id = v.motorista_id then raise exception 'Este motorista já é o responsável pelo veículo'; end if;
  m := privado.validar_motorista(p_motorista_id, v.empresa_id, v.id);
  perform privado.trocar_responsavel(v.id, m.id, a.id, nullif(left(btrim(p_observacao), 300), ''));
  perform privado.audit(a.id, v.empresa_id, format('designou %s como responsável pelo veículo %s', m.nome, v.placa), 'veiculo', v.id::text);
end $$;

-- Escala do dia: recebe a lista de veículos de UMA empresa com o motorista de cada um
-- ([{"veiculo_id": 1, "motorista_id": "uuid" | null}, ...]) e aplica tudo de uma vez.
-- Permite trocar motoristas entre veículos e deixar veículos sem motorista.
-- Tudo ou nada: se um item for inválido, nenhuma mudança é gravada. Retorna quantos veículos mudaram.
create or replace function public.montar_escala(p jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  item jsonb;
  v public.veiculos;
  m public.usuarios;
  novo uuid;
  emp bigint;
  mudou int := 0;
  nome_antigo text;
begin
  if a.perfil not in ('master', 'gestor') then raise exception 'Sem permissão para esta ação' using errcode = '42501'; end if;
  if jsonb_typeof(p) is distinct from 'array' or jsonb_array_length(p) = 0 then raise exception 'A escala está vazia'; end if;
  if exists (select 1 from jsonb_array_elements(p) e group by e ->> 'veiculo_id' having count(*) > 1) then
    raise exception 'Veículo repetido na escala';
  end if;
  select u.nome into nome_antigo
  from jsonb_array_elements(p) e join public.usuarios u on u.id = privado.uuid_ou_nulo(e ->> 'motorista_id')
  group by u.id, u.nome having count(*) > 1 limit 1;
  if found then raise exception '% foi escalado(a) em mais de um veículo', nome_antigo; end if;

  -- 1ª passada: confere os veículos e libera quem sai de cada um
  for item in select * from jsonb_array_elements(p) loop
    v := privado.veiculo_editavel(a, privado.id_ou_nulo(item ->> 'veiculo_id'));
    if emp is null then emp := v.empresa_id;
    elsif emp <> v.empresa_id then raise exception 'A escala é montada para uma empresa por vez'; end if;
    novo := privado.uuid_ou_nulo(item ->> 'motorista_id');
    if v.motorista_id is not null and v.motorista_id is distinct from novo then
      update public.atribuicoes set fim = now() where veiculo_id = v.id and fim is null;
      update public.veiculos set motorista_id = null where id = v.id;
      if novo is null then
        select nome into nome_antigo from public.usuarios where id = v.motorista_id;
        perform privado.audit(a.id, v.empresa_id, format('escala: retirou %s do veículo %s', nome_antigo, v.placa), 'veiculo', v.id::text);
        mudou := mudou + 1;
      end if;
    end if;
  end loop;

  -- 2ª passada: coloca os novos motoristas
  for item in select * from jsonb_array_elements(p) loop
    select * into v from public.veiculos where id = privado.id_ou_nulo(item ->> 'veiculo_id');
    novo := privado.uuid_ou_nulo(item ->> 'motorista_id');
    if novo is not null and v.motorista_id is distinct from novo then
      m := privado.validar_motorista(novo, v.empresa_id, v.id);
      perform privado.trocar_responsavel(v.id, m.id, a.id, 'Escala do dia');
      perform privado.audit(a.id, v.empresa_id, format('escala: %s no veículo %s', m.nome, v.placa), 'veiculo', v.id::text);
      mudou := mudou + 1;
    end if;
  end loop;
  return mudou;
end $$;

-- Deixa o veículo sem motorista (ex.: fim do turno/escala). O histórico registra até quando ele foi o responsável.
create or replace function public.retirar_motorista(p_veiculo_id bigint, p_observacao text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  v public.veiculos;
  nome_motorista text;
begin
  v := privado.veiculo_editavel(a, p_veiculo_id);
  if v.motorista_id is null then raise exception 'O veículo % já está sem motorista', v.placa; end if;
  select nome into nome_motorista from public.usuarios where id = v.motorista_id;
  update public.atribuicoes set fim = now(),
    observacao = concat_ws(' · ', observacao, 'Retirado: ' || nullif(left(btrim(p_observacao), 300), ''))
  where veiculo_id = v.id and fim is null;
  update public.veiculos set motorista_id = null where id = v.id;
  perform privado.audit(a.id, v.empresa_id, format('retirou %s do veículo %s', nome_motorista, v.placa), 'veiculo', v.id::text);
end $$;

create or replace function public.remover_veiculo(p_id bigint, p_motivo text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  v public.veiculos;
  motivo text := nullif(left(btrim(p_motivo), 300), '');
begin
  v := privado.veiculo_editavel(a, p_id);
  update public.atribuicoes set fim = now() where veiculo_id = v.id and fim is null;
  update public.veiculos set removido_em = now(), removido_por = a.id, motivo_remocao = motivo, motorista_id = null
  where id = v.id;
  perform privado.audit(a.id, v.empresa_id, format('removeu o veículo %s da frota%s', v.placa, coalesce(': ' || motivo, '')), 'veiculo', v.id::text);
end $$;

create or replace function public.atualizar_meus_dados(p_nome text, p_telefone text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a public.usuarios := privado.ator(auth.uid());
begin
  if nullif(btrim(p_nome), '') is null then raise exception 'Nome é obrigatório'; end if;
  update public.usuarios set nome = left(btrim(p_nome), 120), telefone = nullif(left(btrim(p_telefone), 30), '')
  where id = a.id;
end $$;

-- ---------------------------------------------------------------- gestão de usuários
-- Chamadas SOMENTE pela Edge Function "usuarios" (com a chave service_role),
-- que cria/edita o login no Supabase Auth. p_ator = quem está fazendo a ação.

-- p_id null = só valida (antes de criar o login); p_id preenchido = grava o cadastro.
create or replace function public.admin_registrar_usuario(p_ator uuid, p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(p_ator);
  v_perfil text;
  v_nome text := privado.txt(p, 'nome', 120);
  v_email text := lower(privado.txt(p, 'email', 160));
  v_empresa bigint;
  v_validade date;
begin
  if a.perfil not in ('master', 'gestor') then raise exception 'Sem permissão para cadastrar usuários' using errcode = '42501'; end if;
  v_perfil := case when a.perfil = 'gestor' then 'motorista' else p ->> 'perfil' end;
  if v_perfil is null or v_perfil not in ('gestor', 'motorista') then raise exception 'Perfil inválido'; end if;
  if v_nome is null then raise exception 'Nome é obrigatório'; end if;
  if v_email is null or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'E-mail inválido'; end if;
  if exists (select 1 from public.usuarios where lower(email) = v_email) then
    raise exception 'Já existe um usuário com este e-mail';
  end if;
  v_empresa := privado.empresa_da_acao(a, p);
  if v_perfil = 'motorista' then
    if privado.txt(p, 'cnh', 20) is null then raise exception 'CNH é obrigatória para motoristas'; end if;
    v_validade := privado.data(p, 'cnh_validade', 'Validade da CNH');
  end if;

  if p_id is null then return null; end if;  -- apenas validação

  insert into public.usuarios (id, nome, email, perfil, empresa_id, telefone, cnh, cnh_categoria, cnh_validade)
  values (p_id, v_nome, v_email, v_perfil, v_empresa, privado.txt(p, 'telefone', 30),
          case when v_perfil = 'motorista' then privado.txt(p, 'cnh', 20) end,
          case when v_perfil = 'motorista' then privado.txt(p, 'cnh_categoria', 5) end,
          v_validade);
  perform privado.audit(a.id, v_empresa, format('cadastrou %s %s', v_perfil, v_nome), 'usuario', p_id::text);
  return p_id;
end $$;

-- Retorna o e-mail anterior, para a Edge Function saber se precisa atualizar o login.
create or replace function public.admin_editar_usuario(p_ator uuid, p_id uuid, p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(p_ator);
  t public.usuarios;
  v_nome text := privado.txt(p, 'nome', 120);
  v_email text := lower(privado.txt(p, 'email', 160));
  v_empresa bigint;
  v_nova_empresa bigint := privado.id_ou_nulo(p ->> 'empresa_id');
  v_placa text;
  mot boolean;
begin
  t := privado.alvo_gerenciavel(a, p_id);
  mot := t.perfil = 'motorista';
  if v_nome is null then raise exception 'Nome é obrigatório'; end if;
  if v_email is null or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'E-mail inválido'; end if;
  if exists (select 1 from public.usuarios where lower(email) = v_email and id <> t.id) then
    raise exception 'Já existe um usuário com este e-mail';
  end if;
  v_empresa := t.empresa_id;
  if a.perfil = 'master' and v_nova_empresa is not null and v_nova_empresa <> t.empresa_id then
    v_empresa := (privado.validar_empresa(v_nova_empresa)).id;
    select placa into v_placa from public.veiculos where motorista_id = t.id and removido_em is null;
    if found then
      raise exception 'O motorista é responsável pelo veículo %. Retire-o do veículo antes de trocar de empresa.', v_placa;
    end if;
  end if;
  if mot and privado.txt(p, 'cnh', 20) is null then raise exception 'CNH é obrigatória para motoristas'; end if;

  update public.usuarios set
    nome = v_nome, email = v_email, telefone = privado.txt(p, 'telefone', 30), empresa_id = v_empresa,
    cnh = case when mot then privado.txt(p, 'cnh', 20) end,
    cnh_categoria = case when mot then privado.txt(p, 'cnh_categoria', 5) end,
    cnh_validade = case when mot then privado.data(p, 'cnh_validade', 'Validade da CNH') end
  where id = t.id;
  perform privado.audit(a.id, v_empresa, format('editou %s %s%s', t.perfil, v_nome,
    case when coalesce(p ->> 'senha', '') <> '' then ' (senha redefinida)' else '' end), 'usuario', t.id::text);
  return t.email;
end $$;

create or replace function public.admin_desativar_usuario(p_ator uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(p_ator);
  t public.usuarios;
  v_placa text;
begin
  t := privado.alvo_gerenciavel(a, p_id);
  if t.perfil = 'motorista' then
    select placa into v_placa from public.veiculos where motorista_id = t.id and removido_em is null;
    if found then
      raise exception '% é responsável pelo veículo %. Retire-o do veículo antes de desativar.', t.nome, v_placa;
    end if;
  end if;
  update public.usuarios set ativo = false where id = t.id;
  perform privado.audit(a.id, t.empresa_id, format('desativou %s %s', t.perfil, t.nome), 'usuario', t.id::text);
end $$;

create or replace function public.admin_reativar_usuario(p_ator uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(p_ator);
  t public.usuarios;
begin
  t := privado.alvo_gerenciavel(a, p_id);
  perform privado.validar_empresa(t.empresa_id);
  update public.usuarios set ativo = true where id = t.id;
  perform privado.audit(a.id, t.empresa_id, format('reativou %s %s', t.perfil, t.nome), 'usuario', t.id::text);
end $$;

-- ---------------------------------------------------------------- permissões
-- Tabelas e views: só leitura para usuários logados (escrita apenas via funções acima)
revoke all on public.empresas, public.usuarios, public.veiculos, public.atribuicoes, public.auditoria from anon, authenticated;
revoke all on public.vw_empresas, public.vw_usuarios, public.vw_veiculos, public.vw_atribuicoes, public.vw_auditoria from anon, authenticated;
grant select on public.empresas, public.usuarios, public.veiculos, public.atribuicoes, public.auditoria to authenticated;
grant select on public.vw_empresas, public.vw_usuarios, public.vw_veiculos, public.vw_atribuicoes, public.vw_auditoria to authenticated;

-- Funções internas: ninguém de fora executa
revoke all on all functions in schema privado from public;

-- RPCs do front: só usuários logados
revoke all on function public.perfil_atual(), public.minha_empresa(), public.painel(bigint),
  public.salvar_empresa(bigint, jsonb), public.definir_status_empresa(bigint, boolean),
  public.cadastrar_veiculo(jsonb), public.editar_veiculo(bigint, jsonb), public.designar_motorista(bigint, uuid, text),
  public.retirar_motorista(bigint, text), public.montar_escala(jsonb), public.remover_veiculo(bigint, text), public.atualizar_meus_dados(text, text) from public, anon;
grant execute on function public.perfil_atual(), public.minha_empresa(), public.painel(bigint),
  public.salvar_empresa(bigint, jsonb), public.definir_status_empresa(bigint, boolean),
  public.cadastrar_veiculo(jsonb), public.editar_veiculo(bigint, jsonb), public.designar_motorista(bigint, uuid, text),
  public.retirar_motorista(bigint, text), public.montar_escala(jsonb), public.remover_veiculo(bigint, text), public.atualizar_meus_dados(text, text) to authenticated;

-- Gestão de usuários: só a Edge Function (service_role)
revoke all on function public.admin_registrar_usuario(uuid, uuid, jsonb), public.admin_editar_usuario(uuid, uuid, jsonb),
  public.admin_desativar_usuario(uuid, uuid), public.admin_reativar_usuario(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_registrar_usuario(uuid, uuid, jsonb), public.admin_editar_usuario(uuid, uuid, jsonb),
  public.admin_desativar_usuario(uuid, uuid), public.admin_reativar_usuario(uuid, uuid) to service_role;
