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
\set GA  '''00000000-0000-0000-0000-00000000000a'''
\set GA2 '''00000000-0000-0000-0000-0000000000a2'''
\set GB  '''00000000-0000-0000-0000-00000000000b'''
\set MA1 '''00000000-0000-0000-0000-0000000000a3'''
\set MA2 '''00000000-0000-0000-0000-0000000000a4'''
\set MB1 '''00000000-0000-0000-0000-0000000000b1'''
\set MB2 '''00000000-0000-0000-0000-0000000000b2'''
\set X   '''00000000-0000-0000-0000-000000000099'''

insert into auth.users (id, email) values
  (:MASTER, 'master@t.com'), (:GA, 'ga@a.com'), (:GA2, 'ga2@a.com'), (:GB, 'gb@b.com'),
  (:MA1, 'ma1@a.com'), (:MA2, 'ma2@a.com'), (:MB1, 'mb1@b.com'), (:MB2, 'mb2@b.com'), (:X, 'intruso@t.com');

-- master (como no criar_master.sql)
insert into public.usuarios (id, nome, email, perfil)
select id, 'Master', email, 'master' from auth.users where email = 'master@t.com'
on conflict (id) do update set perfil = 'master', ativo = true, empresa_id = null;

-- ---------------------------------------------------------------- empresas (master)
set role authenticated;
select teste.como(:MASTER);
select salvar_empresa(null, '{"nome":"Transportes Alfa","cnpj":"11.222.333/0001-81"}') as ea \gset
select salvar_empresa(null, '{"nome":"Beta Logística"}') as eb \gset
select teste.ok((select cnpj from empresas where id = :ea) = '11222333000181', 'CNPJ guardado só com números');
select teste.erro($$select salvar_empresa(null, '{"nome":"Outra","cnpj":"11222333000181"}')$$, 'Já existe uma empresa', 'CNPJ duplicado');
select teste.erro($$select salvar_empresa(null, '{"nome":"Outra","cnpj":"123"}')$$, '14 números', 'CNPJ inválido');
select teste.erro($$select salvar_empresa(null, '{}')$$, 'obrigatório', 'nome da empresa obrigatório');
reset role;

-- ---------------------------------------------------------------- usuários (Edge Function = service_role)
set role service_role;
select admin_registrar_usuario(:MASTER, :GA,  json_build_object('perfil','gestor','nome','Gestor A','email','ga@a.com','empresa_id',:ea)::jsonb);
select admin_registrar_usuario(:MASTER, :GA2, json_build_object('perfil','gestor','nome','Gestor A2','email','ga2@a.com','empresa_id',:ea)::jsonb);
select admin_registrar_usuario(:MASTER, :GB,  json_build_object('perfil','gestor','nome','Gestor B','email','gb@b.com','empresa_id',:eb)::jsonb);
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-000000000001', null, '{"perfil":"gestor","nome":"X","email":"x@t.com"}')$$,
  'Selecione a empresa', 'master precisa escolher a empresa do usuário');
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-000000000001', null, '{"perfil":"master","nome":"X","email":"x@t.com"}')$$,
  'Perfil inválido', 'ninguém cria master pela plataforma');
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-000000000099', null, '{"nome":"X","email":"x@t.com","cnh":"1"}')$$,
  'acesso', 'login sem cadastro não cria usuários');
-- gestor cria motorista: sempre na própria empresa, mesmo pedindo outra
select admin_registrar_usuario(:GA, :MA1, json_build_object('nome','Mot A1','email','ma1@a.com','cnh','1','cnh_validade','2030-01-01','perfil','gestor','empresa_id',:eb)::jsonb);
select admin_registrar_usuario(:GA, :MA2, '{"nome":"Mot A2","email":"ma2@a.com","cnh":"2","cnh_validade":"2026-01-01"}');
select admin_registrar_usuario(:GB, :MB1, '{"nome":"Mot B1","email":"mb1@b.com","cnh":"3"}');
select teste.erro($$select admin_registrar_usuario('00000000-0000-0000-0000-00000000000a', null, '{"nome":"X","email":"x@t.com"}')$$,
  'CNH', 'gestor só cria motorista (exige CNH)');
reset role;
select teste.ok((select perfil = 'motorista' and empresa_id = :ea from usuarios where id = :MA1), 'motorista criado pelo gestor A fica na empresa A');
select teste.erro($$insert into public.usuarios (id, nome, email, perfil) values ('00000000-0000-0000-0000-000000000099', 'x', 'x@x.com', 'motorista')$$,
  'usuario_empresa_conforme_perfil', 'banco exige empresa para gestor/motorista');

-- ---------------------------------------------------------------- permissões diretas
set role anon;
select teste.erro('select count(*) from public.empresas', 'permission denied', 'anon não lê tabelas');
select teste.erro('select public.painel()', 'permission denied', 'anon não chama RPCs');
reset role;

set role authenticated;
select teste.como(:GA);
select teste.erro($$update public.veiculos set empresa_id = 1$$, 'permission denied', 'não dá para alterar tabela direto');
select teste.erro($$update public.usuarios set perfil = 'master'$$, 'permission denied', 'não dá para se promover a master');
select teste.erro($$select public.admin_registrar_usuario('00000000-0000-0000-0000-00000000000a', null, '{}')$$, 'permission denied', 'front não chama admin direto');
select teste.erro($$select privado.audit(null, null, 'x', null, null)$$, 'permission denied', 'funções internas inacessíveis');
select teste.erro($$select salvar_empresa(null, '{"nome":"Minha"}')$$, 'Somente o master', 'gestor não cria empresa');
select teste.erro(format('select definir_status_empresa(%s, false)', :eb), 'Somente o master', 'gestor não suspende empresa');

-- ---------------------------------------------------------------- veículos
select teste.erro(format('select cadastrar_veiculo(%L)', json_build_object('placa','ABC1D23','marca','Fiat','modelo','Strada','motorista_id',:MB1)),
  'não pertence a esta empresa', 'motorista de outra empresa é recusado');
select cadastrar_veiculo(json_build_object('placa','abc-1d23','marca','Fiat','modelo','Strada','motorista_id',:MA1,'empresa_id',:eb)::jsonb) as va \gset
select teste.ok((select empresa_id from veiculos where id = :va) = :ea, 'gestor cadastra sempre na própria empresa');
select teste.erro(format('select cadastrar_veiculo(%L)', json_build_object('placa','ABC1D23','marca','VW','modelo','Gol','motorista_id',:MA2)),
  'já está cadastrada', 'placa duplicada na mesma empresa');
select teste.erro(format('select cadastrar_veiculo(%L)', json_build_object('placa','XYZ9876','marca','VW','modelo','Gol','motorista_id',:MA1)),
  'já é responsável', 'motorista já ocupado');

select teste.como(:GB);
select cadastrar_veiculo(json_build_object('placa','ABC1D23','marca','Ford','modelo','Ka','motorista_id',:MB1)::jsonb) as vb \gset
select teste.ok(:vb > 0, 'mesma placa pode existir em outra empresa');

-- ---------------------------------------------------------------- isolamento entre empresas
select teste.ok((select count(*) from vw_veiculos) = 1, 'gestor B só vê o veículo da empresa B');
select teste.ok((select count(*) from vw_usuarios) = 2, 'gestor B só vê pessoas da empresa B');
select teste.ok((select count(*) from vw_empresas) = 1 and (select nome from vw_empresas) = 'Beta Logística', 'gestor B só vê a própria empresa');
select teste.ok((select count(*) from vw_atribuicoes) = 1, 'gestor B só vê histórico da empresa B');
select teste.ok((select count(*) from vw_auditoria) = 0, 'gestor não vê auditoria');
select teste.ok((painel() ->> 'veiculos')::int = 1 and (painel() ->> 'motoristas')::int = 1, 'painel do gestor B só conta a empresa B');
select teste.ok((painel(:ea) ->> 'veiculos')::int = 1 and (painel(:ea) ->> 'gestores')::int = 1, 'gestor não usa o filtro de empresa para espiar outra');
select teste.erro(format('select designar_motorista(%s, %L)', :va, :MB1), 'não encontrado', 'gestor B não mexe no veículo da A');
select teste.erro(format('select remover_veiculo(%s)', :va), 'não encontrado', 'gestor B não remove veículo da A');

select teste.como(:GA2);
select teste.ok((select count(*) from vw_veiculos) = 1 and (select count(*) from vw_usuarios where perfil = 'motorista') = 2,
  'segundo gestor da empresa A vê a frota inteira da A');
select designar_motorista(:va, :MA2, 'troca pelo gestor A2');
select teste.ok((select motorista_id from veiculos where id = :va) = :MA2, 'qualquer gestor da empresa designa motorista');

select teste.como(:MA2);
select teste.ok(painel() -> 'veiculo' ->> 'placa' = 'ABC1D23', 'motorista vê o próprio veículo');
select teste.ok((select count(*) from vw_usuarios) = 1 and (select count(*) from vw_empresas) = 1, 'motorista só vê a si e à própria empresa');
select teste.erro($$select cadastrar_veiculo('{"placa":"XYZ9876","marca":"a","modelo":"b"}')$$, 'Sem permissão', 'motorista não cadastra veículo');
reset role;

set role service_role;
select teste.erro(format('select admin_desativar_usuario(%L, %L)', :GB, :MA1), 'não encontrado', 'gestor B não mexe em motorista da A');
select teste.erro(format('select admin_desativar_usuario(%L, %L)', :GA, :GA2), 'Somente o master', 'gestor não desativa outro gestor');
select teste.erro(format('select admin_desativar_usuario(%L, %L)', :GA, :MA2), 'responsável pelo veículo', 'não desativa motorista com veículo');
select teste.erro(format('select admin_editar_usuario(%L, %L, %L)', :GA, :MASTER, '{}'), 'não encontrado', 'ninguém edita o master');
select teste.ok(admin_editar_usuario(:GA, :MA1, '{"nome":"Mot A1","email":"novo.ma1@a.com","cnh":"1"}') = 'ma1@a.com', 'editar retorna e-mail anterior');
-- master move motorista sem veículo para outra empresa
select admin_editar_usuario(:MASTER, :MA1, json_build_object('nome','Mot A1','email','novo.ma1@a.com','cnh','1','empresa_id',:eb)::jsonb);
select teste.erro(format('select admin_editar_usuario(%L, %L, %L)', :MASTER, :MA2, json_build_object('nome','Mot A2','email','ma2@a.com','cnh','2','empresa_id',:eb)),
  'responsável pelo veículo', 'não move de empresa motorista com veículo');
reset role;
select teste.ok((select empresa_id from usuarios where id = :MA1) = :eb, 'motorista movido para a empresa B');

-- ---------------------------------------------------------------- master
set role authenticated;
select teste.como(:MASTER);
select teste.ok((select count(*) from vw_veiculos) = 2 and (select count(*) from vw_empresas) = 2, 'master vê todas as empresas');
select teste.ok((painel() ->> 'empresas')::int = 2 and (painel() ->> 'veiculos')::int = 2, 'painel geral do master');
select teste.ok((painel(:ea) ->> 'veiculos')::int = 1 and (painel(:ea) ->> 'gestores')::int = 2, 'painel do master filtrado por empresa');
select teste.ok((select count(*) from vw_auditoria where empresa_id = :ea) >= 5, 'auditoria registra a empresa de cada ação');
select teste.ok(not exists (select 1 from vw_auditoria where empresa_id = :eb and acao like '%Mot A2%'), 'ações da empresa A não aparecem na B');
select teste.ok(jsonb_array_length(painel(:ea) -> 'cnh_alerta') = 1, 'alerta de CNH vencida por empresa');

-- suspender empresa B
select definir_status_empresa(:eb, false);
select teste.como(:GB);
select teste.erro('select painel()', 'acesso', 'empresa suspensa perde acesso');
select teste.ok((select count(*) from vw_veiculos) = 0, 'empresa suspensa não vê veículos');
select teste.ok((select ativo from empresas where id = :eb) = false, 'usuário da empresa suspensa consegue ver que ela está suspensa');
reset role;
set role service_role;
select teste.erro(format('select admin_registrar_usuario(%L, null, %L)', :GB, '{"nome":"X","email":"x@t.com","cnh":"1"}'), 'suspens', 'empresa suspensa não cria usuários');
reset role;

set role authenticated;
select teste.como(:MASTER);
select teste.erro(format('select editar_veiculo(%s, %L)', :va, json_build_object('placa','ABC1D23','marca','Fiat','modelo','Strada','empresa_id',:eb,'motorista_id',:MA1)),
  'suspensa', 'não transfere veículo para empresa suspensa');
select definir_status_empresa(:eb, true);
reset role;
set role service_role;
select admin_registrar_usuario(:MASTER, :MB2, json_build_object('perfil','motorista','nome','Mot B2','email','mb2@b.com','cnh','4','empresa_id',:eb)::jsonb);
reset role;

-- transferir veículo da A para a B
set role authenticated;
select teste.como(:MASTER);
select teste.erro(format('select editar_veiculo(%s, %L)', :va, json_build_object('placa','ABC1D23','marca','Fiat','modelo','Strada','empresa_id',:eb,'motorista_id',:MB2)),
  'já está cadastrada', 'não transfere se a placa já existe na empresa de destino');
select editar_veiculo(:va, json_build_object('placa','ABC1D24','marca','Fiat','modelo','Strada','empresa_id',:eb,'motorista_id',:MB2)::jsonb);
select teste.ok((select empresa_id = :eb and motorista_id = :MB2 from veiculos where id = :va), 'veículo transferido para a empresa B');
select teste.como(:GA);
select teste.ok((select count(*) from vw_veiculos) = 0, 'empresa A deixou de ver o veículo transferido');
select teste.como(:GB);
select remover_veiculo(:va, 'vendido');
select teste.ok((select motivo_remocao from vw_veiculos where id = :va) = 'vendido', 'removido continua visível no histórico da empresa');
select teste.ok((select count(*) from vw_atribuicoes where veiculo_id = :va and fim is null) = 0, 'atribuições encerradas');
reset role;

-- ---------------------------------------------------------------- veículo sem motorista e escala do dia
\set MA3 '''00000000-0000-0000-0000-0000000000a5'''
insert into auth.users (id, email) values (:MA3, 'ma3@a.com');
set role service_role;
select admin_registrar_usuario(:GA, :MA3, '{"nome":"Mot A3","email":"ma3@a.com","cnh":"5"}');
reset role;

set role authenticated;
select teste.como(:GA);
select cadastrar_veiculo('{"placa":"ESC1A11","marca":"Fiat","modelo":"Mobi"}') as vc1 \gset
select cadastrar_veiculo('{"placa":"ESC2B22","marca":"Fiat","modelo":"Argo","motorista_id":""}') as vc2 \gset
select teste.ok((select count(*) from veiculos where id in (:vc1, :vc2) and motorista_id is null) = 2, 'cadastra veículo sem motorista');
select teste.ok((select count(*) from atribuicoes where veiculo_id in (:vc1, :vc2)) = 0, 'veículo sem motorista não cria histórico');
select teste.ok((painel() ->> 'sem_motorista')::int = 2, 'painel conta veículos sem motorista');

select teste.ok(montar_escala(json_build_array(json_build_object('veiculo_id', :vc1, 'motorista_id', :MA2),
                                              json_build_object('veiculo_id', :vc2, 'motorista_id', null))::jsonb) = 1, 'escala do dia: 1 mudança');
select teste.ok((select motorista_id from veiculos where id = :vc1) = :MA2, 'escala coloca o motorista no veículo');
-- troca: MA2 vai para o vc2 e MA3 assume o vc1, no mesmo salvamento
select teste.ok(montar_escala(json_build_array(json_build_object('veiculo_id', :vc1, 'motorista_id', :MA3),
                                              json_build_object('veiculo_id', :vc2, 'motorista_id', :MA2))::jsonb) = 2, 'escala troca motoristas entre veículos');
select teste.ok((select motorista_id from veiculos where id = :vc1) = :MA3 and (select motorista_id from veiculos where id = :vc2) = :MA2,
  'cada um no veículo novo');
select teste.ok((select count(*) from atribuicoes where veiculo_id = :vc1 and motorista_id = :MA2 and fim is not null) = 1
  and (select count(*) from atribuicoes where veiculo_id in (:vc1, :vc2) and fim is null) = 2, 'histórico registra a troca');
select teste.ok(montar_escala(json_build_array(json_build_object('veiculo_id', :vc1, 'motorista_id', :MA3),
                                              json_build_object('veiculo_id', :vc2, 'motorista_id', :MA2))::jsonb) = 0, 'salvar a mesma escala não muda nada');
select teste.erro(format('select montar_escala(%L)', json_build_array(json_build_object('veiculo_id', :vc1, 'motorista_id', :MA2),
                                              json_build_object('veiculo_id', :vc2, 'motorista_id', :MA2))),
  'mais de um veículo', 'mesmo motorista em dois veículos é recusado');
select teste.ok((select motorista_id from veiculos where id = :vc1) = :MA3, 'escala recusada não grava nada (tudo ou nada)');
select teste.erro(format('select montar_escala(%L)', json_build_array(json_build_object('veiculo_id', :vc1, 'motorista_id', :MB2))),
  'não pertence a esta empresa', 'escala não aceita motorista de outra empresa');
select teste.erro($$select montar_escala('[]')$$, 'vazia', 'escala vazia');

select teste.como(:MA2);
select teste.ok(painel() -> 'veiculo' ->> 'placa' = 'ESC2B22' and painel() -> 'veiculo' ->> 'desde' is not null, 'motorista vê o carro do dia e desde quando');
select teste.erro(format('select montar_escala(%L)', json_build_array(json_build_object('veiculo_id', :vc1, 'motorista_id', null))),
  'Sem permissão', 'motorista não monta escala');

select teste.como(:GB);
select teste.erro(format('select montar_escala(%L)', json_build_array(json_build_object('veiculo_id', :vc1, 'motorista_id', null))),
  'não encontrado', 'gestor B não mexe na escala da A');
select teste.erro(format('select retirar_motorista(%s)', :vc1), 'não encontrado', 'gestor B não retira motorista da A');

select teste.como(:MASTER);
select teste.erro(format('select montar_escala(%L)', json_build_array(json_build_object('veiculo_id', :vc1, 'motorista_id', :MA3),
                                              json_build_object('veiculo_id', :vb, 'motorista_id', :MB1))),
  'uma empresa por vez', 'escala de uma empresa por vez');

select teste.como(:GA);
select retirar_motorista(:vc1, 'fim do turno');
select teste.ok((select motorista_id from veiculos where id = :vc1) is null
  and (select count(*) from atribuicoes where veiculo_id = :vc1 and fim is null) = 0, 'retirar motorista deixa o veículo livre');
select teste.erro(format('select retirar_motorista(%s)', :vc1), 'já está sem motorista', 'não retira de veículo vazio');

-- master transfere veículo para outra empresa sem escolher motorista: o motorista antigo sai
select teste.como(:MASTER);
select editar_veiculo(:vc2, json_build_object('placa','ESC2B22','marca','Fiat','modelo','Argo','empresa_id',:eb)::jsonb);
select teste.ok((select empresa_id = :eb and motorista_id is null from veiculos where id = :vc2)
  and (select count(*) from atribuicoes where veiculo_id = :vc2 and fim is null) = 0, 'transferência sem motorista libera o motorista antigo');
reset role;
\echo
\echo TODOS OS TESTES PASSARAM
