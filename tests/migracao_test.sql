\set ON_ERROR_STOP 1
\set QUIET 1
-- Simula quem já rodou a versão 1 (sem empresas) com dados e depois roda o schema novo.
-- Etapa 1 (este arquivo, parte A) roda depois de tests/schema_v1.sql; a parte B, depois de supabase/schema.sql.
\if :{?parte_b}
\else
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000001', 'master@t.com'),
  ('00000000-0000-0000-0000-000000000002', 'g@t.com'),
  ('00000000-0000-0000-0000-000000000003', 'm@t.com');
insert into public.usuarios (id, nome, email, perfil) values ('00000000-0000-0000-0000-000000000001', 'Master', 'master@t.com', 'master');
set role service_role;
select public.admin_registrar_usuario('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', '{"perfil":"gestor","nome":"Gestor V1","email":"g@t.com"}');
select public.admin_registrar_usuario('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000003', '{"nome":"Mot V1","email":"m@t.com","cnh":"1"}');
reset role;
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000002"}', false);
select public.cadastrar_veiculo('{"placa":"AAA1111","marca":"Fiat","modelo":"Uno","motorista_id":"00000000-0000-0000-0000-000000000003"}');
reset role;
\echo dados da versão 1 criados
\quit
\endif

-- parte B: depois do schema novo
do $$
declare e bigint;
begin
  select id into e from public.empresas where nome = 'Empresa padrão';
  if e is null or (select count(*) from public.empresas) <> 1 then raise exception 'FALHOU: Empresa padrão não criada'; end if;
  if (select count(*) from public.usuarios where empresa_id = e) <> 2 then raise exception 'FALHOU: gestor/motorista sem empresa'; end if;
  if (select empresa_id from public.usuarios where perfil = 'master') is not null then raise exception 'FALHOU: master ganhou empresa'; end if;
  if (select empresa_id from public.veiculos where placa = 'AAA1111') <> e then raise exception 'FALHOU: veículo sem empresa'; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and column_name = 'gestor_id') then
    raise exception 'FALHOU: coluna gestor_id antiga continua existindo';
  end if;
  if (select count(*) from public.auditoria where empresa_id = e) < 2 then raise exception 'FALHOU: auditoria antiga sem empresa'; end if;
  raise notice 'ok - dados antigos migrados para a "Empresa padrão"';
end $$;
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000002"}', false);
do $$ begin
  if (select count(*) from public.vw_veiculos) <> 1 or (public.painel() ->> 'veiculos')::int <> 1 then
    raise exception 'FALHOU: gestor antigo não vê a frota depois da migração';
  end if;
  raise notice 'ok - gestor antigo continua vendo a frota';
end $$;
reset role;
\echo MIGRAÇÃO OK
