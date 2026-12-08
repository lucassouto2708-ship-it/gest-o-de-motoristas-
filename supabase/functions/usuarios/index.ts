// =====================================================================
//  Edge Function "usuarios" — cria, edita, desativa e reativa usuários.
//
//  Criar login no Supabase Auth exige a chave service_role, que nunca pode
//  ficar no navegador. Por isso o front chama esta função, que:
//    1. confere quem está chamando (token do usuário logado);
//    2. pede ao banco para validar as regras (funções admin_* do schema.sql);
//    3. cria/atualiza o login no Auth.
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BANIDO = '876000h'; // ~100 anos

class Erro extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const responder = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function traduzirErroAuth(msg: string): string {
  if (/already (been )?registered|already exists/i.test(msg)) return 'Já existe um login com este e-mail';
  if (/password/i.test(msg)) return 'Senha recusada pelo Supabase: ' + msg;
  if (/email/i.test(msg)) return 'E-mail recusado pelo Supabase: ' + msg;
  return msg;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder(405, { erro: 'Método não permitido' });

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SERVICE_ROLE_KEY');
  if (!url || !serviceKey) {
    return responder(500, { erro: 'Função sem SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY. Veja o README.' });
  }
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    // 1. Quem está chamando?
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!token) throw new Erro(401, 'Não autenticado');
    const { data: auth, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !auth?.user) throw new Erro(401, 'Sessão expirada, faça login novamente');
    const ator = auth.user.id;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') throw new Erro(400, 'Corpo da requisição inválido');
    const dados = (body.dados ?? {}) as Record<string, unknown>;

    const rpc = async (fn: string, args: Record<string, unknown>) => {
      const { data, error } = await admin.rpc(fn, args);
      if (error) throw new Erro(error.code === '42501' ? 403 : 400, error.message);
      return data;
    };

    switch (body.acao) {
      // ------------------------------------------------------------ criar
      case 'criar': {
        const email = String(dados.email ?? '').trim().toLowerCase();
        const senha = String(dados.senha ?? '');
        if (!EMAIL_RE.test(email)) throw new Erro(400, 'E-mail inválido');
        if (senha.length < 6) throw new Erro(400, 'A senha deve ter ao menos 6 caracteres');
        const payload = { ...dados, email };
        delete (payload as Record<string, unknown>).senha;

        // valida permissões e dados ANTES de criar o login
        await rpc('admin_registrar_usuario', { p_ator: ator, p_id: null, p: payload });

        const { data: criado, error } = await admin.auth.admin.createUser({
          email, password: senha, email_confirm: true,
          user_metadata: { nome: String(dados.nome ?? '') },
        });
        if (error || !criado?.user) throw new Erro(400, traduzirErroAuth(error?.message ?? 'Falha ao criar login'));

        try {
          await rpc('admin_registrar_usuario', { p_ator: ator, p_id: criado.user.id, p: payload });
        } catch (e) {
          await admin.auth.admin.deleteUser(criado.user.id); // desfaz o login criado
          throw e;
        }
        return responder(201, { id: criado.user.id });
      }

      // ------------------------------------------------------------ editar
      case 'editar': {
        const id = String(body.id ?? '');
        const email = String(dados.email ?? '').trim().toLowerCase();
        const senha = String(dados.senha ?? '');
        if (senha && senha.length < 6) throw new Erro(400, 'A senha deve ter ao menos 6 caracteres');
        const payload = { ...dados, email };
        delete (payload as Record<string, unknown>).senha;
        if (senha) (payload as Record<string, unknown>).senha = 'redefinida'; // só para a auditoria

        const emailAnterior = await rpc('admin_editar_usuario', { p_ator: ator, p_id: id, p: payload }) as string;

        const mudancas: Record<string, unknown> = {};
        if (email && email !== String(emailAnterior).toLowerCase()) { mudancas.email = email; mudancas.email_confirm = true; }
        if (senha) mudancas.password = senha;
        if (Object.keys(mudancas).length) {
          const { error } = await admin.auth.admin.updateUserById(id, mudancas);
          if (error) {
            // volta o e-mail no cadastro para ficar igual ao login
            if (mudancas.email) await admin.from('usuarios').update({ email: emailAnterior }).eq('id', id);
            throw new Erro(400, traduzirErroAuth(error.message));
          }
        }
        return responder(200, { ok: true });
      }

      // ------------------------------------------------------------ desativar / reativar
      case 'desativar': {
        const id = String(body.id ?? '');
        await rpc('admin_desativar_usuario', { p_ator: ator, p_id: id });
        await admin.auth.admin.updateUserById(id, { ban_duration: BANIDO }); // bloqueia novos logins
        return responder(200, { ok: true });
      }
      case 'reativar': {
        const id = String(body.id ?? '');
        await rpc('admin_reativar_usuario', { p_ator: ator, p_id: id });
        await admin.auth.admin.updateUserById(id, { ban_duration: 'none' });
        return responder(200, { ok: true });
      }

      default:
        throw new Erro(400, 'Ação inválida');
    }
  } catch (e) {
    if (e instanceof Erro) return responder(e.status, { erro: e.message });
    console.error(e);
    return responder(500, { erro: 'Erro interno: ' + (e instanceof Error ? e.message : String(e)) });
  }
});
