-- =====================================================================
--  GESTÃO DE FROTAS — schema do Supabase
--  Rode este arquivo inteiro no SQL Editor do Supabase (uma vez).
--  Ele pode ser rodado de novo sem perder dados (é idempotente).
-- =====================================================================

create schema if not exists privado;   -- funções internas (não expostas pela API)
revoke all on schema privado from public;

-- ---------------------------------------------------------------- tabelas
create table if not exists public.usuarios (
  id            uuid primary key references auth.users(id) on delete cascade,
  nome          text not null,
  email         text not null,
  perfil        text not null check (perfil in ('master', 'gestor', 'motorista')),
  telefone      text,
  cnh           text,
  cnh_categoria text,
  cnh_validade  date,
  gestor_id     uuid references public.usuarios(id),
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now()
);
create unique index if not exists ux_usuarios_email on public.usuarios (lower(email));

create table if not exists public.veiculos (
  id             bigint generated always as identity primary key,
  placa          text not null,
  marca          text not null,
  modelo         text not null,
  ano            int,
  cor            text,
  renavam        text,
  km             int not null default 0 check (km >= 0),
  status         text not null default 'ativo' check (status in ('ativo', 'manutencao', 'inativo')),
  gestor_id      uuid not null references public.usuarios(id),
  motorista_id   uuid references public.usuarios(id),
  criado_em      timestamptz not null default now(),
  removido_em    timestamptz,
  removido_por   uuid references public.usuarios(id),
  motivo_remocao text,
  -- Regra central: todo veículo que está na frota tem um motorista responsável
  constraint veiculo_na_frota_tem_motorista check (removido_em is not null or motorista_id is not null)
);
-- Placa única entre os veículos que estão na frota
create unique index if not exists ux_veiculos_placa_ativa on public.veiculos (placa) where removido_em is null;
-- Um motorista é responsável por no máximo um veículo por vez
create unique index if not exists ux_veiculos_motorista_ativo on public.veiculos (motorista_id)
  where removido_em is null and motorista_id is not null;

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
  acao        text not null,
  entidade    text,
  entidade_id text,
  criado_em   timestamptz not null default now()
);

-- ---------------------------------------------------------------- perfil do usuário logado
-- Usado pelas políticas de RLS. Retorna null se o usuário não tem cadastro ou está desativado.
create or replace function public.perfil_atual() returns text
language sql stable security definer set search_path = public as $$
  select perfil from public.usuarios where id = auth.uid() and ativo
$$;

-- ---------------------------------------------------------------- RLS (leitura)
-- Ninguém escreve direto nas tabelas: toda escrita passa pelas funções abaixo,
-- que validam as regras. As políticas só controlam o que cada perfil pode VER.
alter table public.usuarios    enable row level security;
alter table public.veiculos    enable row level security;
alter table public.atribuicoes enable row level security;
alter table public.auditoria   enable row level security;

drop policy if exists usuarios_select on public.usuarios;
create policy usuarios_select on public.usuarios for select to authenticated using (
  id = auth.uid()
  or (select public.perfil_atual()) = 'master'
  or ((select public.perfil_atual()) = 'gestor' and gestor_id = auth.uid())
);

drop policy if exists veiculos_select on public.veiculos;
create policy veiculos_select on public.veiculos for select to authenticated using (
  (select public.perfil_atual()) = 'master'
  or ((select public.perfil_atual()) = 'gestor' and gestor_id = auth.uid())
  or ((select public.perfil_atual()) = 'motorista' and motorista_id = auth.uid() and removido_em is null)
);

drop policy if exists atribuicoes_select on public.atribuicoes;
create policy atribuicoes_select on public.atribuicoes for select to authenticated using (
  exists (select 1 from public.veiculos v where v.id = veiculo_id)  -- segue a visibilidade do veículo
);

drop policy if exists auditoria_select on public.auditoria;
create policy auditoria_select on public.auditoria for select to authenticated using (
  (select public.perfil_atual()) = 'master'
);

-- ---------------------------------------------------------------- views para o front
-- security_invoker: a view respeita o RLS de quem consulta
create or replace view public.vw_usuarios with (security_invoker = true) as
select u.id, u.nome, u.email, u.perfil, u.telefone, u.cnh, u.cnh_categoria, u.cnh_validade,
       u.gestor_id, u.ativo, u.criado_em,
       g.nome  as gestor_nome,
       v.id    as veiculo_id,
       v.placa as veiculo_placa,
       v.modelo as veiculo_modelo,
       (select count(*) from public.veiculos x where x.gestor_id = u.id and x.removido_em is null) as total_veiculos,
       (select count(*) from public.usuarios y where y.gestor_id = u.id and y.ativo) as total_motoristas
from public.usuarios u
left join public.usuarios g on g.id = u.gestor_id
left join public.veiculos v on v.motorista_id = u.id and v.removido_em is null;

create or replace view public.vw_veiculos with (security_invoker = true) as
select v.*,
       m.nome         as motorista_nome,
       m.telefone     as motorista_telefone,
       m.cnh_validade as motorista_cnh_validade,
       g.nome         as gestor_nome,
       r.nome         as removido_por_nome,
       (select a.inicio from public.atribuicoes a
         where a.veiculo_id = v.id and a.fim is null order by a.id desc limit 1) as responsavel_desde
from public.veiculos v
left join public.usuarios m on m.id = v.motorista_id
left join public.usuarios g on g.id = v.gestor_id
left join public.usuarios r on r.id = v.removido_por;

create or replace view public.vw_atribuicoes with (security_invoker = true) as
select a.*, m.nome as motorista_nome, p.nome as atribuido_por_nome
from public.atribuicoes a
left join public.usuarios m on m.id = a.motorista_id
left join public.usuarios p on p.id = a.atribuido_por;

create or replace view public.vw_auditoria with (security_invoker = true) as
select a.*, u.nome as usuario_nome, u.perfil as usuario_perfil
from public.auditoria a
left join public.usuarios u on u.id = a.usuario_id;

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
  return u;
end $$;

create or replace function privado.audit(p_ator uuid, p_acao text, p_entidade text, p_entidade_id text) returns void
language sql set search_path = public as $$
  insert into public.auditoria (usuario_id, acao, entidade, entidade_id) values (p_ator, p_acao, p_entidade, p_entidade_id)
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

create or replace function privado.validar_gestor(p_id uuid) returns public.usuarios
language plpgsql stable set search_path = public as $$
declare g public.usuarios;
begin
  select * into g from public.usuarios where id = p_id;
  if not found or g.perfil <> 'gestor' or not g.ativo then
    raise exception 'Selecione um gestor de frota ativo';
  end if;
  return g;
end $$;

-- Motorista precisa existir, estar ativo, ser da equipe do gestor do veículo
-- e não ser responsável por outro veículo.
create or replace function privado.validar_motorista(p_motorista uuid, p_gestor uuid, p_veiculo bigint) returns public.usuarios
language plpgsql stable set search_path = public as $$
declare m public.usuarios; o_id bigint; o_placa text;
begin
  if p_motorista is null then
    raise exception 'É obrigatório designar o motorista responsável pelo veículo';
  end if;
  select * into m from public.usuarios where id = p_motorista;
  if not found or m.perfil <> 'motorista' then raise exception 'Motorista inválido'; end if;
  if not m.ativo then raise exception '% está desativado', m.nome; end if;
  if m.gestor_id is distinct from p_gestor then
    raise exception '% não pertence à equipe do gestor deste veículo', m.nome;
  end if;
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

create or replace function privado.trocar_responsavel(p_veiculo bigint, p_motorista uuid, p_ator uuid, p_obs text) returns void
language sql set search_path = public as $$
  update public.atribuicoes set fim = now() where veiculo_id = p_veiculo and fim is null;
  update public.veiculos set motorista_id = p_motorista where id = p_veiculo;
  insert into public.atribuicoes (veiculo_id, motorista_id, atribuido_por, observacao)
  values (p_veiculo, p_motorista, p_ator, p_obs);
$$;

-- Master gerencia gestores e motoristas; gestor gerencia apenas os próprios motoristas.
create or replace function privado.alvo_gerenciavel(a public.usuarios, p_alvo uuid) returns public.usuarios
language plpgsql stable set search_path = public as $$
declare t public.usuarios;
begin
  select * into t from public.usuarios where id = p_alvo;
  if not found or t.perfil = 'master' then raise exception 'Usuário não encontrado'; end if;
  if a.perfil = 'master' then return t; end if;
  if a.perfil = 'gestor' and t.perfil = 'motorista' and t.gestor_id = a.id then return t; end if;
  raise exception 'Sem permissão sobre este usuário' using errcode = '42501';
end $$;

create or replace function privado.veiculo_editavel(a public.usuarios, p_id bigint) returns public.veiculos
language plpgsql stable set search_path = public as $$
declare v public.veiculos;
begin
  if a.perfil not in ('master', 'gestor') then raise exception 'Sem permissão para esta ação' using errcode = '42501'; end if;
  select * into v from public.veiculos where id = p_id and removido_em is null;
  if not found or (a.perfil = 'gestor' and v.gestor_id <> a.id) then raise exception 'Veículo não encontrado'; end if;
  return v;
end $$;

-- ---------------------------------------------------------------- RPCs chamadas pelo front
create or replace function public.painel() returns jsonb
language plpgsql stable security invoker set search_path = public as $$
-- security invoker: as contagens já saem filtradas pelo RLS de quem chama
declare p text := public.perfil_atual();
begin
  if p is null then raise exception 'Seu usuário não tem acesso à plataforma' using errcode = '42501'; end if;
  if p = 'motorista' then
    return jsonb_build_object('veiculo',
      (select to_jsonb(v) from public.veiculos v where v.motorista_id = auth.uid() and v.removido_em is null));
  end if;
  return jsonb_build_object(
    'veiculos',      (select count(*) from public.veiculos where removido_em is null),
    'em_manutencao', (select count(*) from public.veiculos where removido_em is null and status = 'manutencao'),
    'sem_motorista', (select count(*) from public.veiculos where removido_em is null and motorista_id is null),
    'motoristas',    (select count(*) from public.usuarios where perfil = 'motorista' and ativo),
    'motoristas_livres', (select count(*) from public.usuarios m where m.perfil = 'motorista' and m.ativo
                            and not exists (select 1 from public.veiculos v where v.motorista_id = m.id and v.removido_em is null)),
    'gestores',      case when p = 'master' then (select count(*) from public.usuarios where perfil = 'gestor' and ativo) end,
    'cnh_alerta',    coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nome', nome, 'cnh_validade', cnh_validade) order by cnh_validade)
                       from public.usuarios where perfil = 'motorista' and ativo and cnh_validade <= current_date + 30), '[]'::jsonb),
    'ultimas_acoes', case when p = 'master' then coalesce((select jsonb_agg(x order by x.id desc)
                       from (select id, acao, usuario_nome, criado_em from public.vw_auditoria order by id desc limit 8) x), '[]'::jsonb) end
  );
end $$;

create or replace function public.cadastrar_veiculo(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  d public.veiculos;
  g uuid;
  m public.usuarios;
  vid bigint;
begin
  if a.perfil not in ('master', 'gestor') then raise exception 'Sem permissão para esta ação' using errcode = '42501'; end if;
  d := privado.dados_veiculo(p);
  if a.perfil = 'gestor' then g := a.id;
  else g := (privado.validar_gestor(privado.uuid_ou_nulo(p ->> 'gestor_id'))).id;
  end if;
  if exists (select 1 from public.veiculos where placa = d.placa and removido_em is null) then
    raise exception 'A placa % já está cadastrada na frota', d.placa;
  end if;
  m := privado.validar_motorista(privado.uuid_ou_nulo(p ->> 'motorista_id'), g, null);

  insert into public.veiculos (placa, marca, modelo, ano, cor, renavam, km, status, gestor_id, motorista_id)
  values (d.placa, d.marca, d.modelo, d.ano, d.cor, d.renavam, d.km, d.status, g, m.id)
  returning id into vid;
  insert into public.atribuicoes (veiculo_id, motorista_id, atribuido_por, observacao)
  values (vid, m.id, a.id, 'Cadastro do veículo');
  perform privado.audit(a.id, format('cadastrou o veículo %s com responsável %s', d.placa, m.nome), 'veiculo', vid::text);
  return vid;
end $$;

create or replace function public.editar_veiculo(p_id bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(auth.uid());
  v public.veiculos;
  d public.veiculos;
  novo_gestor uuid;
  m public.usuarios;
begin
  v := privado.veiculo_editavel(a, p_id);
  d := privado.dados_veiculo(p);
  if exists (select 1 from public.veiculos where placa = d.placa and removido_em is null and id <> v.id) then
    raise exception 'A placa % já está cadastrada na frota', d.placa;
  end if;
  novo_gestor := v.gestor_id;
  -- Master pode transferir o veículo para outro gestor; aí precisa designar um motorista da nova equipe.
  if a.perfil = 'master' and privado.uuid_ou_nulo(p ->> 'gestor_id') is not null
     and privado.uuid_ou_nulo(p ->> 'gestor_id') <> v.gestor_id then
    novo_gestor := (privado.validar_gestor(privado.uuid_ou_nulo(p ->> 'gestor_id'))).id;
    m := privado.validar_motorista(privado.uuid_ou_nulo(p ->> 'motorista_id'), novo_gestor, v.id);
  end if;

  update public.veiculos set placa = d.placa, marca = d.marca, modelo = d.modelo, ano = d.ano, cor = d.cor,
    renavam = d.renavam, km = d.km, status = d.status, gestor_id = novo_gestor
  where id = v.id;
  if m.id is not null then
    perform privado.trocar_responsavel(v.id, m.id, a.id, 'Transferência de gestor');
  end if;
  perform privado.audit(a.id, format('editou o veículo %s%s', d.placa,
    case when m.id is not null then ' (transferido de gestor, responsável ' || m.nome || ')' else '' end), 'veiculo', v.id::text);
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
  m := privado.validar_motorista(p_motorista_id, v.gestor_id, v.id);
  perform privado.trocar_responsavel(v.id, m.id, a.id, nullif(left(btrim(p_observacao), 300), ''));
  perform privado.audit(a.id, format('designou %s como responsável pelo veículo %s', m.nome, v.placa), 'veiculo', v.id::text);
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
  perform privado.audit(a.id, format('removeu o veículo %s da frota%s', v.placa, coalesce(': ' || motivo, '')), 'veiculo', v.id::text);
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
  v_gestor uuid;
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
  if v_perfil = 'motorista' then
    if a.perfil = 'gestor' then v_gestor := a.id;
    else v_gestor := (privado.validar_gestor(privado.uuid_ou_nulo(p ->> 'gestor_id'))).id;
    end if;
    if privado.txt(p, 'cnh', 20) is null then raise exception 'CNH é obrigatória para motoristas'; end if;
    v_validade := privado.data(p, 'cnh_validade', 'Validade da CNH');
  end if;

  if p_id is null then return null; end if;  -- apenas validação

  insert into public.usuarios (id, nome, email, perfil, telefone, cnh, cnh_categoria, cnh_validade, gestor_id)
  values (p_id, v_nome, v_email, v_perfil, privado.txt(p, 'telefone', 30),
          case when v_perfil = 'motorista' then privado.txt(p, 'cnh', 20) end,
          case when v_perfil = 'motorista' then privado.txt(p, 'cnh_categoria', 5) end,
          v_validade, v_gestor);
  perform privado.audit(a.id, format('cadastrou %s %s', v_perfil, v_nome), 'usuario', p_id::text);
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
  v_gestor uuid;
  v_novo_gestor uuid := privado.uuid_ou_nulo(p ->> 'gestor_id');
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
  v_gestor := t.gestor_id;
  if mot and a.perfil = 'master' and v_novo_gestor is not null and v_novo_gestor is distinct from t.gestor_id then
    v_gestor := (privado.validar_gestor(v_novo_gestor)).id;
    select placa into v_placa from public.veiculos where motorista_id = t.id and removido_em is null;
    if found then
      raise exception 'O motorista é responsável pelo veículo %. Designe outro motorista para ele antes de trocar o gestor.', v_placa;
    end if;
  end if;
  if mot and privado.txt(p, 'cnh', 20) is null then raise exception 'CNH é obrigatória para motoristas'; end if;

  update public.usuarios set
    nome = v_nome, email = v_email, telefone = privado.txt(p, 'telefone', 30),
    cnh = case when mot then privado.txt(p, 'cnh', 20) end,
    cnh_categoria = case when mot then privado.txt(p, 'cnh_categoria', 5) end,
    cnh_validade = case when mot then privado.data(p, 'cnh_validade', 'Validade da CNH') end,
    gestor_id = v_gestor
  where id = t.id;
  perform privado.audit(a.id, format('editou %s %s%s', t.perfil, v_nome,
    case when coalesce(p ->> 'senha', '') <> '' then ' (senha redefinida)' else '' end), 'usuario', t.id::text);
  return t.email;
end $$;

create or replace function public.admin_desativar_usuario(p_ator uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(p_ator);
  t public.usuarios;
  v_placa text;
  nv int; nm int;
begin
  t := privado.alvo_gerenciavel(a, p_id);
  if t.perfil = 'motorista' then
    select placa into v_placa from public.veiculos where motorista_id = t.id and removido_em is null;
    if found then
      raise exception '% é responsável pelo veículo %. Designe outro motorista para o veículo antes de desativar.', t.nome, v_placa;
    end if;
  else
    select count(*) into nv from public.veiculos where gestor_id = t.id and removido_em is null;
    select count(*) into nm from public.usuarios where gestor_id = t.id and ativo;
    if nv > 0 or nm > 0 then
      raise exception '% ainda tem % veículo(s) e % motorista(s). Transfira-os para outro gestor antes de desativar.', t.nome, nv, nm;
    end if;
  end if;
  update public.usuarios set ativo = false where id = t.id;
  perform privado.audit(a.id, format('desativou %s %s', t.perfil, t.nome), 'usuario', t.id::text);
end $$;

create or replace function public.admin_reativar_usuario(p_ator uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  a public.usuarios := privado.ator(p_ator);
  t public.usuarios;
begin
  t := privado.alvo_gerenciavel(a, p_id);
  if t.perfil = 'motorista' and not exists (select 1 from public.usuarios where id = t.gestor_id and ativo) then
    raise exception 'O gestor deste motorista está desativado. Edite o motorista e escolha outro gestor antes de reativar.';
  end if;
  update public.usuarios set ativo = true where id = t.id;
  perform privado.audit(a.id, format('reativou %s %s', t.perfil, t.nome), 'usuario', t.id::text);
end $$;

-- ---------------------------------------------------------------- permissões
-- Tabelas: só leitura para usuários logados (escrita apenas via funções acima)
revoke all on public.usuarios, public.veiculos, public.atribuicoes, public.auditoria from anon, authenticated;
revoke all on public.vw_usuarios, public.vw_veiculos, public.vw_atribuicoes, public.vw_auditoria from anon, authenticated;
grant select on public.usuarios, public.veiculos, public.atribuicoes, public.auditoria to authenticated;
grant select on public.vw_usuarios, public.vw_veiculos, public.vw_atribuicoes, public.vw_auditoria to authenticated;

-- Funções internas: ninguém de fora executa
revoke all on all functions in schema privado from public;

-- RPCs do front: só usuários logados
revoke all on function public.perfil_atual() from public, anon;
revoke all on function public.painel() from public, anon;
revoke all on function public.cadastrar_veiculo(jsonb) from public, anon;
revoke all on function public.editar_veiculo(bigint, jsonb) from public, anon;
revoke all on function public.designar_motorista(bigint, uuid, text) from public, anon;
revoke all on function public.remover_veiculo(bigint, text) from public, anon;
revoke all on function public.atualizar_meus_dados(text, text) from public, anon;
grant execute on function public.perfil_atual(), public.painel(), public.cadastrar_veiculo(jsonb),
  public.editar_veiculo(bigint, jsonb), public.designar_motorista(bigint, uuid, text),
  public.remover_veiculo(bigint, text), public.atualizar_meus_dados(text, text) to authenticated;

-- Gestão de usuários: só a Edge Function (service_role)
revoke all on function public.admin_registrar_usuario(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.admin_editar_usuario(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.admin_desativar_usuario(uuid, uuid) from public, anon, authenticated;
revoke all on function public.admin_reativar_usuario(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_registrar_usuario(uuid, uuid, jsonb), public.admin_editar_usuario(uuid, uuid, jsonb),
  public.admin_desativar_usuario(uuid, uuid), public.admin_reativar_usuario(uuid, uuid) to service_role;
