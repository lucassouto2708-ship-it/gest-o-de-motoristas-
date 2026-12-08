-- =====================================================================
--  Transforma um login já criado no Supabase Auth no usuário MASTER.
--
--  1) No painel do Supabase: Authentication > Users > Add user > Create new user
--     (preencha e-mail e senha e marque "Auto Confirm User").
--  2) Troque o e-mail e o nome abaixo e rode este arquivo no SQL Editor.
-- =====================================================================
insert into public.usuarios (id, nome, email, perfil)
select id, 'SEU NOME AQUI', email, 'master'
from auth.users
where lower(email) = lower('seu-email@exemplo.com')
on conflict (id) do update set perfil = 'master', ativo = true, empresa_id = null;

-- Deve mostrar 1 linha com perfil = master. Se vier vazio, o e-mail não existe em Authentication > Users.
select id, nome, email, perfil from public.usuarios where perfil = 'master';
