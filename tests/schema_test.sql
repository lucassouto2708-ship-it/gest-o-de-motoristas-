\set ON_ERROR_STOP 1
\set QUIET 1
-- ---------------------------------------------------------------- helpers
create schema teste;
grant usage on schema teste to public;
create function teste.como(uid text) returns void language sql as $$
  select set_config('request.jwt.claims', case when uid is null then '' else json_build_object('sub', uid)::text end, false)
$$;
create function teste.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception 'FALHOU: %', msg; end if;
  raise notice 'ok - %', msg;
end $$;
create function teste.erro(cmd text, padrao text, msg text) returns void language plpgsql as $$
begin
  begin
    execute cmd;
  exception when others then
    if sqlerrm !~* padrao then raise exception 'FALHOU: % -> erro inesperado: % (esperava ~ "%")', msg, sqlerrm, padrao; end if;
    raise notice 'ok - % (%)', msg, sqlerrm;
    return;
  end;
  raise exception 'FALHOU: % -> esperava erro, mas passou', msg;
end $$;
grant execute on all functions in schema teste to public;

-- ids fixos
\set MASTER '''00000000-0000-0000-0000-000000000001'''
\set G1 '''00000000-0000-0000-0000-000000000002'''
\set G2 '''00000000-0000-0000-0000-000000000003'''
\set M1 '''00000000-0000-0000-0000-000000000011'''
\set M2 '''00000000-0000-0000-0000-000000000012'''
\set M3 '''00000000-0000-0000-0000-000000000013'''
\set X  '''00000000-0000-0000-0000-000000000099'''

insert into auth.users (id, email) values
  (:MASTER, 'master@t.com'), (:G1, 'g1@t.com'), (:G2, 'g2@t.com'),
  (:M1, 'm1@t.com'), (:M2, 'm2@t.com'), (:M3, 'm3@t.com'), (:X, 'intruso@t.com');

-- ---------------------------------------------------------------- master (via criar_master.sql adaptado)
insert into public.usuarios (id, nome, email, perfil)
select id, 'Master', email, 'master' from auth.users where email = 'master@t.com';

-- ---------------------------------------------------------------- cadastro de usuários (Edge Function = service_role)
set role service_role;
select admin_registrar_usuario(:MASTER, :G1, '{"perfil":"gestor","nome":"Gestor Um","email":"g1@t.com"}');
select admin_registrar_usuario(:MASTER, :G2, '{"perfil":"gestor","nome":"Gestor Dois","email":"g2@t.com"}');
select teste.ok(admin_registrar_usuario(:MASTER, null, '{"perfil":"gestor","nome":"Y","email":"y@t.com"}') is null, 'modo validação não grava');
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-000000000002', null, '{"perfil":"gestor","nome":"X","email":"x@t.com"}')$$,
  'CNH', 'gestor não cria gestor (vira motorista e exige CNH)');
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-000000000001', null, '{"perfil":"master","nome":"X","email":"x@t.com"}')$$,
  'Perfil inválido', 'ninguém cria outro master pela plataforma');
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-000000000099', null, '{"nome":"X","email":"x@t.com","cnh":"1"}')$$,
  'acesso', 'login sem cadastro não cria usuários');
select admin_registrar_usuario(:G1, :M1, '{"nome":"Mot Um","email":"m1@t.com","cnh":"111","cnh_validade":"2030-01-01","perfil":"gestor"}');
select admin_registrar_usuario(:G1, :M2, '{"nome":"Mot Dois","email":"M2@t.com","cnh":"222","cnh_validade":"2026-01-01"}');
select admin_registrar_usuario(:MASTER, :M3, json_build_object('perfil','motorista','nome','Mot Tres','email','m3@t.com','cnh','333','gestor_id',:G2)::jsonb);
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-000000000001', null, '{"nome":"Z","email":"z@t.com","cnh":"9","perfil":"motorista"}')$$,
  'gestor de frota ativo', 'master precisa escolher o gestor do motorista');
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-000000000001', null, '{"perfil":"gestor","nome":"Dup","email":"G1@T.COM"}')$$,
  'Já existe', 'e-mail duplicado (sem diferenciar maiúsculas)');
reset role;
select teste.ok((select perfil from usuarios where id = :M1) = 'motorista' and (select gestor_id from usuarios where id = :M1) = :G1,
  'motorista criado pelo gestor fica na equipe dele, mesmo pedindo perfil gestor');

-- ---------------------------------------------------------------- permissões diretas
set role anon;
select teste.erro('select count(*) from public.usuarios', 'permission denied', 'anon não lê tabelas');
select teste.erro('select public.painel()', 'permission denied', 'anon não chama RPCs');
reset role;

set role authenticated;
select teste.como(:G1);
select teste.erro($$insert into public.veiculos (placa, marca, modelo, gestor_id, motorista_id) values ('AAA1111','a','b','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000011')$$,
  'permission denied', 'não dá para inserir direto na tabela');
select teste.erro($$update public.usuarios set perfil = 'master'$$, 'permission denied', 'não dá para se promover a master');
select teste.erro($$select public.admin_registrar_usuario('00000000-0000-0000-0000-000000000002', null, '{}')$$,
  'permission denied', 'front não chama funções admin direto');
select teste.erro($$select privado.audit(null, 'x', null, null)$$, 'permission denied', 'funções internas não são acessíveis');

-- ---------------------------------------------------------------- veículos (gestor 1)
select teste.erro($$select cadastrar_veiculo('{"placa":"ABC1D23","marca":"Fiat","modelo":"Strada"}')$$,
  'obrigatório designar o motorista', 'veículo sem motorista é recusado');
select teste.erro($$select cadastrar_veiculo('{"placa":"ABC1D23","marca":"Fiat","modelo":"Strada","motorista_id":"00000000-0000-0000-0000-000000000013"}')$$,
  'não pertence à equipe', 'motorista de outra equipe é recusado');
select teste.erro($$select cadastrar_veiculo('{"placa":"12345","marca":"Fiat","modelo":"Strada","motorista_id":"00000000-0000-0000-0000-000000000011"}')$$,
  'Placa inválida', 'placa inválida');
select teste.erro($$select cadastrar_veiculo('{"placa":"ABC1D23","marca":"Fiat","modelo":"Strada","ano":"abc","motorista_id":"00000000-0000-0000-0000-000000000011"}')$$,
  'Ano inválido', 'ano inválido');
select cadastrar_veiculo(json_build_object('placa','abc-1d23','marca','Fiat','modelo','Strada','ano','2023','motorista_id',:M1)::jsonb) as v1 \gset
select teste.ok((select placa from vw_veiculos where id = :v1) = 'ABC1D23', 'placa normalizada');
select teste.ok((select motorista_nome from vw_veiculos where id = :v1) = 'Mot Um', 'motorista responsável gravado');
select teste.erro($$select cadastrar_veiculo('{"placa":"ABC1D23","marca":"VW","modelo":"Gol","motorista_id":"00000000-0000-0000-0000-000000000012"}')$$,
  'já está cadastrada', 'placa duplicada');
select teste.erro($$select cadastrar_veiculo('{"placa":"XYZ9876","marca":"VW","modelo":"Gol","motorista_id":"00000000-0000-0000-0000-000000000011"}')$$,
  'já é responsável', 'motorista já ocupado');
select teste.ok((select count(*) from vw_usuarios where perfil = 'motorista') = 2, 'gestor vê só os 2 motoristas da equipe');
select teste.ok((select count(*) from vw_usuarios where perfil = 'gestor') = 1, 'gestor vê só a si mesmo entre gestores');
select teste.ok((painel() ->> 'veiculos')::int = 1 and (painel() ->> 'motoristas_livres')::int = 1, 'painel do gestor');
select teste.ok(jsonb_array_length(painel() -> 'cnh_alerta') = 1, 'alerta de CNH vencida');
select teste.ok((select count(*) from vw_auditoria) = 0, 'gestor não vê auditoria');

-- ---------------------------------------------------------------- isolamento entre gestores
select teste.como(:G2);
select teste.ok((select count(*) from vw_veiculos) = 0, 'gestor 2 não vê veículo do gestor 1');
select teste.erro(format('select remover_veiculo(%s)', :v1), 'não encontrado', 'gestor 2 não remove veículo do gestor 1');
select teste.erro(format('select designar_motorista(%s, %L)', :v1, :M3), 'não encontrado', 'gestor 2 não designa no veículo do gestor 1');

-- ---------------------------------------------------------------- motorista
select teste.como(:M1);
select teste.ok(painel() -> 'veiculo' ->> 'placa' = 'ABC1D23', 'motorista vê o próprio veículo');
select teste.erro($$select cadastrar_veiculo('{"placa":"XYZ9876"}')$$, 'Placa inválida|Sem permissão|Marca', 'motorista não cadastra');
select teste.erro($$select cadastrar_veiculo('{"placa":"XYZ9876","marca":"a","modelo":"b"}')$$, 'Sem permissão', 'motorista não cadastra (dados válidos)');
select teste.ok((select count(*) from vw_usuarios) = 1, 'motorista só vê o próprio cadastro');
select atualizar_meus_dados('Mot Um Silva', '1199');
select teste.ok((select nome from usuarios where id = :M1) = 'Mot Um Silva', 'motorista atualiza os próprios dados');

-- ---------------------------------------------------------------- troca de responsável e desativação
select teste.como(:G1);
select designar_motorista(:v1, :M2, 'férias');
select teste.ok((select count(*) from vw_atribuicoes where veiculo_id = :v1) = 2, 'histórico com 2 atribuições');
select teste.ok((select count(*) from vw_atribuicoes where veiculo_id = :v1 and fim is null) = 1, 'só uma atribuição em aberto');
select teste.erro(format('select designar_motorista(%s, %L)', :v1, :M2), 'já é o responsável', 'não redesigna o mesmo');
reset role;

set role service_role;
select teste.erro(format('select admin_desativar_usuario(%L, %L)', :G1, :M2), 'responsável pelo veículo', 'não desativa motorista com veículo');
select teste.erro(format('select admin_desativar_usuario(%L, %L)', :MASTER, :G1), 'ainda tem', 'não desativa gestor com frota');
select teste.erro(format('select admin_desativar_usuario(%L, %L)', :G2, :M1), 'Sem permissão', 'gestor 2 não mexe no motorista do gestor 1');
select teste.erro(format('select admin_editar_usuario(%L, %L, %L)', :G1, :MASTER, '{}'), 'não encontrado', 'ninguém edita o master');
select admin_desativar_usuario(:G1, :M1);
select teste.erro(format('select admin_editar_usuario(%L, %L, %L)', :MASTER, :M2, json_build_object('nome','Mot Dois','email','m2@t.com','cnh','222','gestor_id',:G2)),
  'responsável pelo veículo', 'não troca gestor de motorista com veículo');
select teste.ok(admin_editar_usuario(:G1, :M2, '{"nome":"Mot Dois","email":"mot2@t.com","cnh":"222"}') = 'm2@t.com', 'editar retorna e-mail anterior');
reset role;

set role authenticated;
select teste.como(:M1);
select teste.erro('select painel()', 'acesso', 'motorista desativado perde acesso');
select teste.ok((select count(*) from vw_veiculos) = 0, 'desativado não vê veículos');

-- ---------------------------------------------------------------- master
select teste.como(:MASTER);
select teste.ok((select count(*) from vw_veiculos) = 1, 'master vê tudo');
select teste.ok((painel() ->> 'gestores')::int = 2, 'painel do master conta gestores');
select teste.erro(format('select editar_veiculo(%s, %L)', :v1, json_build_object('placa','ABC1D23','marca','Fiat','modelo','Strada','gestor_id',:G2)),
  'obrigatório designar', 'transferir de gestor exige motorista da nova equipe');
select editar_veiculo(:v1, json_build_object('placa','ABC1D23','marca','Fiat','modelo','Strada','km','1500','gestor_id',:G2,'motorista_id',:M3)::jsonb);
select teste.ok((select gestor_id from veiculos where id = :v1) = :G2 and (select motorista_id from veiculos where id = :v1) = :M3, 'veículo transferido');
select teste.ok((select count(*) from vw_auditoria) >= 8, 'master vê auditoria');

select teste.como(:G2);
select remover_veiculo(:v1, 'vendido');
select teste.ok((select count(*) from vw_veiculos where removido_em is null) = 0, 'veículo saiu da frota');
select teste.ok((select motivo_remocao from vw_veiculos where id = :v1) = 'vendido', 'removido continua no histórico do gestor');
select teste.ok((select count(*) from vw_atribuicoes where veiculo_id = :v1 and fim is null) = 0, 'atribuições encerradas');
reset role;

select teste.erro(format('update public.veiculos set removido_em = null where id = %s', :v1), 'veiculo_na_frota_tem_motorista',
  'banco impede veículo na frota sem motorista');
\echo
\echo TODOS OS TESTES PASSARAM
