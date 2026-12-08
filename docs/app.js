'use strict';
// ------------------------------------------------------------------ configuração
const CFG = window.APP_CONFIG || {};
const configurado = /^https?:\/\/.+/.test(CFG.SUPABASE_URL || '') && (CFG.SUPABASE_KEY || '').length > 20;
const sb = configurado
  ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;

// ------------------------------------------------------------------ estado e utilidades
const state = { user: null };
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PERFIL = { master: 'Master', gestor: 'Gestor de frota', motorista: 'Motorista' };
const STATUS = { ativo: 'Ativo', manutencao: 'Em manutenção', inativo: 'Inativo' };
const mesmoId = (a, b) => String(a) === String(b);

function fmtData(s, comHora = false) {
  if (!s) return '—';
  const d = new Date(String(s).length <= 10 ? s + 'T00:00:00' : s);
  if (isNaN(d)) return esc(s);
  return comHora ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : d.toLocaleDateString('pt-BR');
}
const fmtKm = (n) => (Number(n) || 0).toLocaleString('pt-BR') + ' km';
const placa = (p) => `<span class="placa">${esc(p && p.length === 7 ? p.slice(0, 3) + '-' + p.slice(3) : p)}</span>`;
const statusBadge = (s) => `<span class="badge b-${esc(s)}">${esc(STATUS[s] || s)}</span>`;
function cnhBadge(validade) {
  if (!validade) return '';
  const dias = Math.floor((new Date(validade + 'T00:00:00') - new Date()) / 86400000);
  if (dias < 0) return ' <span class="badge b-danger">CNH vencida</span>';
  if (dias <= 30) return ` <span class="badge b-manutencao">CNH vence em ${dias}d</span>`;
  return '';
}

// ------------------------------------------------------------------ acesso ao Supabase
function mensagemErro(error) {
  const msg = error?.message || String(error);
  if (/JWT expired|invalid JWT|refresh token/i.test(msg)) return 'Sessão expirada, faça login novamente';
  if (/permission denied/i.test(msg)) return 'Sem permissão para esta ação';
  if (/Failed to fetch|NetworkError/i.test(msg)) return 'Sem conexão com o Supabase. Verifique a internet e o config.js.';
  return msg;
}
// Executa uma consulta do supabase-js e devolve os dados (ou lança o erro em português)
async function q(consulta) {
  const { data, error } = await consulta;
  if (error) throw new Error(mensagemErro(error));
  return data;
}
const rpc = (nome, args) => q(sb.rpc(nome, args));

// Gestão de usuários passa pela Edge Function "usuarios" (cria o login no Supabase Auth)
async function funcaoUsuarios(acao, extra = {}) {
  const { data, error } = await sb.functions.invoke('usuarios', { body: { acao, ...extra } });
  if (error) {
    let msg = error.message;
    try {
      const corpo = await error.context.json();
      if (corpo?.erro) msg = corpo.erro;
    } catch { /* resposta sem JSON */ }
    if (/Failed to send|Failed to fetch|not found/i.test(msg)) {
      msg = 'Não foi possível chamar a função "usuarios". Confira se ela foi publicada no Supabase (veja o README).';
    }
    throw new Error(msg);
  }
  return data;
}

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4500);
}

// ------------------------------------------------------------------ modal genérico
function modal({ title, body, submitLabel = 'Salvar', danger = false, onSubmit, wide = false }) {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-bg">
      <form class="modal" style="${wide ? 'max-width:760px' : ''}" novalidate>
        <header><h2>${esc(title)}</h2><button type="button" class="x" data-close>&times;</button></header>
        <div class="body"><div class="error" hidden></div>${body}</div>
        <footer>
          <button type="button" class="btn" data-close>${onSubmit ? 'Cancelar' : 'Fechar'}</button>
          ${onSubmit ? `<button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="submit">${esc(submitLabel)}</button>` : ''}
        </footer>
      </form>
    </div>`;
  const form = $('form', root);
  const close = () => (root.innerHTML = '');
  root.querySelectorAll('[data-close]').forEach((b) => (b.onclick = close));
  $('.modal-bg', root).addEventListener('mousedown', (e) => { if (e.target.classList.contains('modal-bg')) close(); });
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!onSubmit) return close();
    const btn = $('button[type=submit]', form); btn.disabled = true;
    const errBox = $('.error', form); errBox.hidden = true;
    try {
      const data = Object.fromEntries(new FormData(form).entries());
      const msg = await onSubmit(data, form);
      close();
      if (msg) toast(msg);
      render();
    } catch (err) {
      errBox.textContent = err.message; errBox.hidden = false; btn.disabled = false;
    }
  };
  const first = form.querySelector('input:not([type=hidden]), select, textarea');
  if (first) first.focus();
  return form;
}

const field = (label, input, { req = false, hint = '' } = {}) =>
  `<div class="field"><label class="${req ? 'req' : ''}">${esc(label)}</label>${input}${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
const input = (name, value = '', attrs = '') => `<input name="${name}" value="${esc(value)}" ${attrs}>`;
const select = (name, options, value = '', attrs = '') =>
  `<select name="${name}" ${attrs}>${options.map(([v, l]) => `<option value="${esc(v)}" ${mesmoId(v, value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

// ------------------------------------------------------------------ configuração pendente
function renderSetup() {
  $('#app').innerHTML = `
    <div class="login-wrap">
      <div class="login-card setup">
        <h1>🚚 Gestão de Frotas</h1>
        <p>Falta conectar o site ao seu projeto Supabase.</p>
        <ol>
          <li>Abra o arquivo <code>docs/config.js</code> no repositório.</li>
          <li>Preencha <code>SUPABASE_URL</code> e <code>SUPABASE_KEY</code> (chave <b>anon</b> / <b>publishable</b>) com os dados de <i>Project Settings &gt; API</i>.</li>
          <li>Faça commit; o GitHub Pages atualiza em 1–2 minutos.</li>
        </ol>
        <p class="small muted">O passo a passo completo está no README do projeto.</p>
      </div>
    </div>`;
}

// ------------------------------------------------------------------ login
function renderLogin(aviso = '') {
  $('#modal-root').innerHTML = '';
  $('#app').innerHTML = `
    <div class="login-wrap">
      <form class="login-card" id="login">
        <h1>🚚 Gestão de Frotas</h1>
        <p>Entre com sua conta para continuar</p>
        <div class="error" ${aviso ? '' : 'hidden'}>${esc(aviso)}</div>
        ${field('E-mail', input('email', '', 'type="email" autocomplete="username" required'))}
        ${field('Senha', input('senha', '', 'type="password" autocomplete="current-password" required'))}
        <button class="btn btn-primary" style="width:100%;padding:10px">Entrar</button>
      </form>
    </div>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target; const err = $('.error', f); const btn = $('button', f);
    btn.disabled = true; err.hidden = true;
    const { email, senha } = Object.fromEntries(new FormData(f));
    const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password: senha });
    if (error) {
      btn.disabled = false;
      err.textContent = /invalid login/i.test(error.message) ? 'E-mail ou senha inválidos'
        : /banned/i.test(error.message) ? 'Usuário desativado. Fale com o gestor ou o master.'
        : /not confirmed/i.test(error.message) ? 'E-mail ainda não confirmado no Supabase.'
        : mensagemErro(error);
      err.hidden = false;
      return;
    }
    state.user = null;
    location.hash = '';
    render();
  };
}

async function logout(aviso = '') {
  state.user = null;
  await sb.auth.signOut().catch(() => {});
  location.hash = '';
  renderLogin(aviso);
}

// Carrega o cadastro (perfil) do usuário logado
async function carregarUsuario() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const u = await q(sb.from('usuarios').select('*').eq('id', session.user.id).maybeSingle());
  if (!u) {
    await logout('Seu login existe, mas não tem cadastro na plataforma. Se você é o master, rode o arquivo criar_master.sql no Supabase.');
    return undefined;
  }
  if (!u.ativo) {
    await logout('Usuário desativado. Fale com o gestor ou o master.');
    return undefined;
  }
  return u;
}

// ------------------------------------------------------------------ rotas
const ROUTES = {
  painel:        { label: 'Painel',       perfis: ['master', 'gestor'],              view: viewPainel },
  veiculos:      { label: 'Veículos',     perfis: ['master', 'gestor'],              view: viewVeiculos },
  gestores:      { label: 'Gestores',     perfis: ['master'],                        view: viewGestores },
  motoristas:    { label: 'Motoristas',   perfis: ['master', 'gestor'],              view: viewMotoristas },
  removidos:     { label: 'Removidos',    perfis: ['master', 'gestor'],              view: viewRemovidos },
  auditoria:     { label: 'Auditoria',    perfis: ['master'],                        view: viewAuditoria },
  'meu-veiculo': { label: 'Meu veículo',  perfis: ['motorista'],                     view: viewMeuVeiculo },
  conta:         { label: 'Minha conta',  perfis: ['master', 'gestor', 'motorista'], view: viewConta },
};

let renderizando = false;
async function render() {
  if (!sb) return renderSetup();
  if (renderizando) return;
  renderizando = true;
  try {
    if (!state.user) {
      let u;
      try { u = await carregarUsuario(); } catch (e) { return renderLogin(e.message); }
      if (u === undefined) return;     // já mostrou a tela de login com aviso
      if (!u) return renderLogin();
      state.user = u;
    }
    const u = state.user;
    const allowed = Object.entries(ROUTES).filter(([, r]) => r.perfis.includes(u.perfil));
    let key = location.hash.replace(/^#\//, '');
    if (!allowed.some(([k]) => k === key)) key = allowed[0][0];

    if (!$('.layout')) {
      $('#app').innerHTML = `
        <div class="layout">
          <aside class="sidebar">
            <div class="brand">🚚 Gestão de Frotas</div>
            <nav class="nav"></nav>
            <div class="me"><div><strong></strong><span class="perfil"></span></div><button class="btn btn-ghost btn-sm" id="sair">Sair</button></div>
          </aside>
          <main class="main" id="main"></main>
        </div>`;
      $('#sair').onclick = () => logout();
    }
    $('.nav').innerHTML = allowed.map(([k, r]) => `<a href="#/${k}" class="${k === key ? 'active' : ''}">${r.label}</a>`).join('');
    $('.me strong').textContent = u.nome;
    $('.me .perfil').textContent = PERFIL[u.perfil];
    const main = $('#main');
    try { await ROUTES[key].view(main); }
    catch (e) {
      if (/acesso à plataforma|Sessão expirada/.test(e.message)) return logout(e.message);
      main.innerHTML = `<div class="error">${esc(e.message)}</div>`;
    }
  } finally {
    renderizando = false;
  }
}
window.addEventListener('hashchange', render);

// ------------------------------------------------------------------ painel
async function viewPainel(main) {
  const p = await rpc('painel');
  const isMaster = state.user.perfil === 'master';
  main.innerHTML = `
    <div class="page-head"><div><h1>Painel</h1><p>${isMaster ? 'Visão geral de todas as frotas' : 'Visão geral da sua frota'}</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar veículo</button></div>
    <div class="stats">
      <div class="stat"><div class="label">Veículos na frota</div><div class="value">${p.veiculos}</div></div>
      <div class="stat ${p.sem_motorista ? 'alert' : ''}"><div class="label">Sem motorista responsável</div><div class="value">${p.sem_motorista}</div></div>
      <div class="stat ${p.em_manutencao ? 'warn' : ''}"><div class="label">Em manutenção</div><div class="value">${p.em_manutencao}</div></div>
      <div class="stat"><div class="label">Motoristas ativos</div><div class="value">${p.motoristas}</div></div>
      <div class="stat"><div class="label">Motoristas sem veículo</div><div class="value">${p.motoristas_livres}</div></div>
      ${isMaster ? `<div class="stat"><div class="label">Gestores de frota</div><div class="value">${p.gestores}</div></div>` : ''}
    </div>
    <div class="grid-2">
      <div class="card"><h2>CNH vencida ou vencendo (30 dias)</h2>
        ${p.cnh_alerta.length ? `<ul class="list-plain">${p.cnh_alerta.map((m) => `<li>${esc(m.nome)} — ${fmtData(m.cnh_validade)}${cnhBadge(m.cnh_validade)}</li>`).join('')}</ul>` : '<div class="muted">Nenhum alerta.</div>'}
      </div>
      ${isMaster ? `<div class="card"><h2>Últimas ações</h2>
        ${p.ultimas_acoes.length ? `<ul class="list-plain">${p.ultimas_acoes.map((a) => `<li><strong>${esc(a.usuario_nome || '—')}</strong> ${esc(a.acao)}<div class="muted small">${fmtData(a.criado_em, true)}</div></li>`).join('')}</ul>` : '<div class="muted">Nada ainda. Comece cadastrando um gestor de frota em <a href="#/gestores">Gestores</a>.</div>'}
        <div style="margin-top:10px"><a href="#/auditoria">Ver auditoria completa →</a></div></div>` : ''}
    </div>`;
  $('#novo').onclick = () => formVeiculo();
}

// ------------------------------------------------------------------ veículos
const listarGestores = () =>
  q(sb.from('vw_usuarios').select('id,nome').eq('perfil', 'gestor').eq('ativo', true).order('nome'));

async function viewVeiculos(main) {
  const isMaster = state.user.perfil === 'master';
  const filtroGestor = sessionStorage.getItem('filtroGestor') || '';
  let consulta = sb.from('vw_veiculos').select('*').is('removido_em', null).order('placa');
  if (isMaster && filtroGestor) consulta = consulta.eq('gestor_id', filtroGestor);
  const [veiculos, gestores] = await Promise.all([q(consulta), isMaster ? listarGestores() : Promise.resolve([])]);
  main.innerHTML = `
    <div class="page-head"><div><h1>Veículos</h1><p>${veiculos.length} veículo(s) na frota</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar veículo</button></div>
    <div class="card">
      <div class="toolbar">
        <input id="busca" placeholder="Buscar por placa, modelo ou motorista…">
        ${isMaster ? select('fg', [['', 'Todos os gestores'], ...gestores.map((g) => [g.id, g.nome])], filtroGestor, 'id="fg"') : ''}
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Placa</th><th>Veículo</th><th>Status</th><th>Motorista responsável</th>${isMaster ? '<th>Gestor</th>' : ''}<th>KM</th><th></th></tr></thead>
        <tbody>${veiculos.length ? veiculos.map((v) => `
          <tr data-busca="${esc((v.placa + ' ' + v.marca + ' ' + v.modelo + ' ' + (v.motorista_nome || '')).toLowerCase())}">
            <td>${placa(v.placa)}</td>
            <td><strong>${esc(v.marca)} ${esc(v.modelo)}</strong><div class="muted small">${esc(v.ano || '')} ${esc(v.cor || '')}</div></td>
            <td>${statusBadge(v.status)}</td>
            <td>${v.motorista_nome ? `${esc(v.motorista_nome)}${cnhBadge(v.motorista_cnh_validade)}<div class="muted small">desde ${fmtData(v.responsavel_desde)}</div>` : '<span class="badge b-danger">Sem motorista</span>'}</td>
            ${isMaster ? `<td>${esc(v.gestor_nome)}</td>` : ''}
            <td>${fmtKm(v.km)}</td>
            <td class="actions">
              <button class="btn btn-sm" data-act="motorista" data-id="${v.id}">Trocar motorista</button>
              <button class="btn btn-sm" data-act="hist" data-id="${v.id}">Histórico</button>
              <button class="btn btn-sm" data-act="edit" data-id="${v.id}">Editar</button>
              <button class="btn btn-sm btn-danger" data-act="del" data-id="${v.id}">Remover</button>
            </td>
          </tr>`).join('') : `<tr><td colspan="7" class="empty">Nenhum veículo cadastrado.</td></tr>`}
        </tbody></table></div>
    </div>`;
  $('#novo').onclick = () => formVeiculo();
  $('#busca').oninput = (e) => {
    const t = e.target.value.toLowerCase();
    main.querySelectorAll('tbody tr[data-busca]').forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(t)));
  };
  if ($('#fg')) $('#fg').onchange = (e) => { sessionStorage.setItem('filtroGestor', e.target.value); render(); };
  main.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => {
    const v = veiculos.find((x) => mesmoId(x.id, b.dataset.id));
    ({ motorista: formTrocarMotorista, hist: verHistorico, edit: formVeiculo, del: removerVeiculo })[b.dataset.act](v);
  }));
}

// Motoristas ativos da equipe de um gestor que não têm veículo (inclui o atual do veículo, se houver)
async function opcoesMotorista(gestorId, veiculo) {
  const lista = await q(sb.from('vw_usuarios').select('*')
    .eq('perfil', 'motorista').eq('gestor_id', gestorId).eq('ativo', true).order('nome'));
  return lista.filter((m) => !m.veiculo_id || (veiculo && mesmoId(m.veiculo_id, veiculo.id)));
}
const motoristaOptions = (lista) =>
  [['', lista.length ? 'Selecione o motorista…' : 'Nenhum motorista disponível'],
    ...lista.map((m) => [m.id, m.nome + (m.cnh_categoria ? ` (CNH ${m.cnh_categoria})` : '')])];

async function formVeiculo(v = null) {
  try {
    const isMaster = state.user.perfil === 'master';
    const gestores = isMaster ? await listarGestores() : [];
    if (isMaster && !gestores.length) return toast('Cadastre um gestor de frota primeiro (menu Gestores).', true);
    const gestorInicial = v ? v.gestor_id : (isMaster ? gestores[0].id : state.user.id);
    const motoristas = await opcoesMotorista(gestorInicial, v);
    if (!v && !motoristas.length && !isMaster) {
      return toast('Não há motorista disponível. Cadastre um motorista antes de cadastrar o veículo.', true);
    }
    const anoMax = new Date().getFullYear() + 1;
    const form = modal({
      title: v ? `Editar veículo ${v.placa}` : 'Cadastrar veículo',
      body: `
        ${!v ? '<div class="notice">Todo veículo precisa de um motorista responsável designado.</div>' : ''}
        <div class="row">
          ${field('Placa', input('placa', v?.placa, 'required maxlength="8" placeholder="ABC1D23" style="text-transform:uppercase"'), { req: true })}
          ${field('Status', select('status', Object.entries(STATUS), v?.status || 'ativo'))}
        </div>
        <div class="row">
          ${field('Marca', input('marca', v?.marca, 'required'), { req: true })}
          ${field('Modelo', input('modelo', v?.modelo, 'required'), { req: true })}
        </div>
        <div class="row">
          ${field('Ano', input('ano', v?.ano, `type="number" min="1950" max="${anoMax}"`))}
          ${field('Cor', input('cor', v?.cor))}
        </div>
        <div class="row">
          ${field('RENAVAM', input('renavam', v?.renavam))}
          ${field('Quilometragem', input('km', v?.km ?? 0, 'type="number" min="0"'))}
        </div>
        ${isMaster ? field('Gestor de frota', select('gestor_id', gestores.map((g) => [g.id, g.nome]), gestorInicial, 'id="sel-gestor"'), { req: true }) : ''}
        <div id="campo-motorista" ${v ? 'hidden' : ''}>
          ${field('Motorista responsável', select('motorista_id', motoristaOptions(motoristas), '', 'id="sel-motorista"'),
            { req: true, hint: 'Somente motoristas da equipe do gestor que ainda não têm veículo.' })}
        </div>`,
      onSubmit: async (d) => {
        if (v) {
          await rpc('editar_veiculo', { p_id: v.id, p: d });
          return 'Veículo atualizado';
        }
        await rpc('cadastrar_veiculo', { p: d });
        return 'Veículo cadastrado';
      },
    });
    const selG = $('#sel-gestor', form);
    if (selG) selG.onchange = async () => {
      const lista = await opcoesMotorista(selG.value, v);
      $('#sel-motorista', form).innerHTML = motoristaOptions(lista).map(([val, l]) => `<option value="${esc(val)}">${esc(l)}</option>`).join('');
      // Na edição, o campo só aparece se o veículo muda de gestor (precisa de responsável da nova equipe)
      if (v) $('#campo-motorista', form).hidden = mesmoId(selG.value, v.gestor_id);
    };
  } catch (e) { toast(e.message, true); }
}

async function formTrocarMotorista(v) {
  try {
    const lista = (await opcoesMotorista(v.gestor_id, null)).filter((m) => !mesmoId(m.id, v.motorista_id));
    if (!lista.length) return toast('Não há outro motorista disponível nesta equipe. Cadastre um novo motorista primeiro.', true);
    modal({
      title: `Motorista responsável — ${v.placa}`,
      body: `
        <p>Responsável atual: <strong>${esc(v.motorista_nome || 'nenhum')}</strong></p>
        ${field('Novo motorista responsável', select('motorista_id', motoristaOptions(lista)), { req: true })}
        ${field('Observação', '<textarea name="observacao" rows="2" maxlength="300" placeholder="Motivo da troca (opcional)"></textarea>')}`,
      submitLabel: 'Designar',
      onSubmit: async (d) => {
        if (!d.motorista_id) throw new Error('Selecione o novo motorista responsável');
        await rpc('designar_motorista', { p_veiculo_id: v.id, p_motorista_id: d.motorista_id, p_observacao: d.observacao || null });
        return 'Motorista designado';
      },
    });
  } catch (e) { toast(e.message, true); }
}

async function verHistorico(v) {
  try {
    const h = await q(sb.from('vw_atribuicoes').select('*').eq('veiculo_id', v.id).order('id', { ascending: false }));
    modal({
      title: `Histórico de responsáveis — ${v.placa}`, wide: true,
      body: h.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Motorista</th><th>Início</th><th>Fim</th><th>Designado por</th><th>Obs.</th></tr></thead>
        <tbody>${h.map((a) => `<tr><td>${esc(a.motorista_nome || '—')}</td><td>${fmtData(a.inicio, true)}</td>
          <td>${a.fim ? fmtData(a.fim, true) : '<span class="badge b-ativo">Atual</span>'}</td>
          <td>${esc(a.atribuido_por_nome || '—')}</td><td class="muted">${esc(a.observacao || '')}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty">Sem histórico.</div>',
    });
  } catch (e) { toast(e.message, true); }
}

function removerVeiculo(v) {
  modal({
    title: `Remover ${v.placa} da frota`,
    body: `<p>O veículo <strong>${esc(v.marca)} ${esc(v.modelo)}</strong> sairá da frota e ${esc(v.motorista_nome || 'o motorista')} deixará de ser responsável por ele. O histórico continua guardado.</p>
      ${field('Motivo', '<textarea name="motivo" rows="2" maxlength="300" placeholder="Venda, sinistro, fim de contrato…"></textarea>')}`,
    submitLabel: 'Remover', danger: true,
    onSubmit: async (d) => { await rpc('remover_veiculo', { p_id: v.id, p_motivo: d.motivo || null }); return 'Veículo removido da frota'; },
  });
}

async function viewRemovidos(main) {
  const lista = await q(sb.from('vw_veiculos').select('*').not('removido_em', 'is', null).order('removido_em', { ascending: false }));
  const isMaster = state.user.perfil === 'master';
  main.innerHTML = `
    <div class="page-head"><div><h1>Veículos removidos</h1><p>Veículos que já saíram da frota</p></div></div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Placa</th><th>Veículo</th>${isMaster ? '<th>Gestor</th>' : ''}<th>Removido em</th><th>Por</th><th>Motivo</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((v) => `<tr><td>${placa(v.placa)}</td><td>${esc(v.marca)} ${esc(v.modelo)}</td>
        ${isMaster ? `<td>${esc(v.gestor_nome)}</td>` : ''}<td>${fmtData(v.removido_em, true)}</td><td>${esc(v.removido_por_nome || '—')}</td>
        <td class="muted">${esc(v.motivo_remocao || '')}</td><td class="actions"><button class="btn btn-sm" data-id="${v.id}">Histórico</button></td></tr>`).join('')
        : '<tr><td colspan="7" class="empty">Nenhum veículo removido.</td></tr>'}</tbody></table></div></div>`;
  main.querySelectorAll('[data-id]').forEach((b) => (b.onclick = () => verHistorico(lista.find((v) => mesmoId(v.id, b.dataset.id)))));
}

// ------------------------------------------------------------------ usuários
async function listarUsuarios(perfil, inativos) {
  let c = sb.from('vw_usuarios').select('*').eq('perfil', perfil);
  if (!inativos) c = c.eq('ativo', true);
  return q(c.order('ativo', { ascending: false }).order('nome'));
}

async function viewGestores(main) {
  const mostrarInativos = sessionStorage.getItem('inativosG') === '1';
  const lista = await listarUsuarios('gestor', mostrarInativos);
  main.innerHTML = `
    <div class="page-head"><div><h1>Gestores de frota</h1><p>Quem cadastra veículos e designa motoristas</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar gestor</button></div>
    <div class="card">
      <div class="toolbar"><label><input type="checkbox" id="inat" style="width:auto" ${mostrarInativos ? 'checked' : ''}> Mostrar desativados</label></div>
      <div class="table-wrap"><table>
      <thead><tr><th>Nome</th><th>E-mail (login)</th><th>Telefone</th><th>Veículos</th><th>Motoristas</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((g) => `<tr>
        <td><strong>${esc(g.nome)}</strong> ${g.ativo ? '' : '<span class="badge b-off">Desativado</span>'}</td>
        <td>${esc(g.email)}</td><td>${esc(g.telefone || '—')}</td><td>${g.total_veiculos}</td><td>${g.total_motoristas}</td>
        <td class="actions">${acoesUsuario(g)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">Nenhum gestor cadastrado. Clique em “Cadastrar gestor”.</td></tr>'}
      </tbody></table></div></div>`;
  $('#novo').onclick = () => formUsuario('gestor');
  $('#inat').onchange = (e) => { sessionStorage.setItem('inativosG', e.target.checked ? '1' : ''); render(); };
  ligarAcoesUsuario(main, lista);
}

async function viewMotoristas(main) {
  const isMaster = state.user.perfil === 'master';
  const mostrarInativos = sessionStorage.getItem('inativosM') === '1';
  const lista = await listarUsuarios('motorista', mostrarInativos);
  main.innerHTML = `
    <div class="page-head"><div><h1>Motoristas</h1><p>${lista.filter((m) => m.ativo).length} motorista(s) ativo(s)</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar motorista</button></div>
    <div class="card">
      <div class="toolbar">
        <input id="busca" placeholder="Buscar por nome, e-mail ou placa…">
        <label><input type="checkbox" id="inat" style="width:auto" ${mostrarInativos ? 'checked' : ''}> Mostrar desativados</label>
      </div>
      <div class="table-wrap"><table>
      <thead><tr><th>Nome</th><th>Contato</th><th>CNH</th>${isMaster ? '<th>Gestor</th>' : ''}<th>Veículo sob responsabilidade</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((m) => `<tr data-busca="${esc((m.nome + ' ' + m.email + ' ' + (m.veiculo_placa || '')).toLowerCase())}">
        <td><strong>${esc(m.nome)}</strong> ${m.ativo ? '' : '<span class="badge b-off">Desativado</span>'}</td>
        <td>${esc(m.email)}<div class="muted small">${esc(m.telefone || '')}</div></td>
        <td>${esc(m.cnh || '—')} ${m.cnh_categoria ? `<span class="muted">(${esc(m.cnh_categoria)})</span>` : ''}
          <div class="muted small">validade ${fmtData(m.cnh_validade)}${cnhBadge(m.cnh_validade)}</div></td>
        ${isMaster ? `<td>${esc(m.gestor_nome || '—')}</td>` : ''}
        <td>${m.veiculo_id ? `${placa(m.veiculo_placa)} <span class="muted">${esc(m.veiculo_modelo)}</span>` : '<span class="muted">Sem veículo</span>'}</td>
        <td class="actions">${acoesUsuario(m)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">Nenhum motorista cadastrado.</td></tr>'}
      </tbody></table></div></div>`;
  $('#novo').onclick = () => formUsuario('motorista');
  $('#inat').onchange = (e) => { sessionStorage.setItem('inativosM', e.target.checked ? '1' : ''); render(); };
  $('#busca').oninput = (e) => {
    const t = e.target.value.toLowerCase();
    main.querySelectorAll('tbody tr[data-busca]').forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(t)));
  };
  ligarAcoesUsuario(main, lista);
}

const acoesUsuario = (u) => u.ativo
  ? `<button class="btn btn-sm" data-uact="edit" data-id="${u.id}">Editar</button>
     <button class="btn btn-sm btn-danger" data-uact="off" data-id="${u.id}">Desativar</button>`
  : `<button class="btn btn-sm" data-uact="on" data-id="${u.id}">Reativar</button>`;

function ligarAcoesUsuario(main, lista) {
  main.querySelectorAll('[data-uact]').forEach((b) => (b.onclick = async () => {
    const u = lista.find((x) => mesmoId(x.id, b.dataset.id));
    if (b.dataset.uact === 'edit') return formUsuario(u.perfil, u);
    if (b.dataset.uact === 'off') {
      return modal({
        title: `Desativar ${u.nome}`, danger: true, submitLabel: 'Desativar',
        body: `<p>${esc(u.nome)} não conseguirá mais entrar na plataforma. Você pode reativar depois.</p>`,
        onSubmit: async () => { await funcaoUsuarios('desativar', { id: u.id }); return 'Usuário desativado'; },
      });
    }
    b.disabled = true;
    try { await funcaoUsuarios('reativar', { id: u.id }); toast('Usuário reativado'); render(); }
    catch (e) { toast(e.message, true); b.disabled = false; }
  }));
}

async function formUsuario(perfil, u = null) {
  try {
    const isMaster = state.user.perfil === 'master';
    const mot = perfil === 'motorista';
    const gestores = isMaster && mot ? await listarGestores() : [];
    if (isMaster && mot && !gestores.length) return toast('Cadastre um gestor de frota primeiro (menu Gestores).', true);
    modal({
      title: `${u ? 'Editar' : 'Cadastrar'} ${mot ? 'motorista' : 'gestor de frota'}`,
      body: `
        ${!u ? `<div class="notice">Será criado um login com este e-mail e senha. Passe os dados para a pessoa; ela pode trocar a senha em “Minha conta”.</div>` : ''}
        ${field('Nome completo', input('nome', u?.nome, 'required'), { req: true })}
        <div class="row">
          ${field('E-mail (login)', input('email', u?.email, 'type="email" required'), { req: true })}
          ${field('Telefone', input('telefone', u?.telefone, 'placeholder="(11) 99999-9999"'))}
        </div>
        ${mot ? `<div class="row">
          ${field('Nº da CNH', input('cnh', u?.cnh, 'required'), { req: true })}
          ${field('Categoria', select('cnh_categoria', [['', '—'], ...['A', 'B', 'AB', 'C', 'D', 'E', 'AC', 'AD', 'AE'].map((c) => [c, c])], u?.cnh_categoria || ''))}
        </div>
        ${field('Validade da CNH', input('cnh_validade', u?.cnh_validade, 'type="date"'))}` : ''}
        ${isMaster && mot ? field('Gestor de frota responsável', select('gestor_id', gestores.map((g) => [g.id, g.nome]), u?.gestor_id || ''), { req: true }) : ''}
        ${field(u ? 'Nova senha' : 'Senha inicial', input('senha', '', `type="password" minlength="6" autocomplete="new-password" ${u ? '' : 'required'}`),
          { req: !u, hint: u ? 'Deixe em branco para manter a senha atual.' : 'Mínimo de 6 caracteres.' })}`,
      onSubmit: async (d) => {
        d.perfil = perfil;
        if (u) { await funcaoUsuarios('editar', { id: u.id, dados: d }); return 'Cadastro atualizado'; }
        await funcaoUsuarios('criar', { dados: d });
        return `${mot ? 'Motorista' : 'Gestor'} cadastrado. Login: ${d.email}`;
      },
    });
  } catch (e) { toast(e.message, true); }
}

// ------------------------------------------------------------------ auditoria
async function viewAuditoria(main) {
  const lista = await q(sb.from('vw_auditoria').select('*').order('id', { ascending: false }).limit(500));
  main.innerHTML = `
    <div class="page-head"><div><h1>Auditoria</h1><p>Tudo o que foi feito na plataforma, por quem e quando (últimas 500 ações)</p></div></div>
    <div class="card">
      <div class="toolbar"><input id="busca" placeholder="Filtrar…"></div>
      <div class="table-wrap"><table>
      <thead><tr><th>Quando</th><th>Usuário</th><th>Perfil</th><th>Ação</th></tr></thead>
      <tbody>${lista.length ? lista.map((a) => `<tr data-busca="${esc(((a.usuario_nome || '') + ' ' + a.acao).toLowerCase())}">
        <td class="muted" style="white-space:nowrap">${fmtData(a.criado_em, true)}</td><td>${esc(a.usuario_nome || '—')}</td>
        <td class="muted">${esc(PERFIL[a.usuario_perfil] || '')}</td><td>${esc(a.acao)}</td></tr>`).join('')
        : '<tr><td colspan="4" class="empty">Nenhuma ação registrada ainda.</td></tr>'}</tbody></table></div></div>`;
  $('#busca').oninput = (e) => {
    const t = e.target.value.toLowerCase();
    main.querySelectorAll('tbody tr[data-busca]').forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(t)));
  };
}

// ------------------------------------------------------------------ motorista
async function viewMeuVeiculo(main) {
  const { veiculo: v } = await rpc('painel');
  main.innerHTML = `
    <div class="page-head"><div><h1>Meu veículo</h1><p>Veículo sob sua responsabilidade</p></div></div>
    ${v ? `<div class="card"><h2>${placa(v.placa)} &nbsp;${esc(v.marca)} ${esc(v.modelo)}</h2>
      <dl class="kv">
        <dt>Status</dt><dd>${statusBadge(v.status)}</dd>
        <dt>Ano</dt><dd>${esc(v.ano || '—')}</dd>
        <dt>Cor</dt><dd>${esc(v.cor || '—')}</dd>
        <dt>RENAVAM</dt><dd>${esc(v.renavam || '—')}</dd>
        <dt>Quilometragem</dt><dd>${fmtKm(v.km)}</dd>
      </dl></div>`
      : '<div class="card empty">Nenhum veículo está sob sua responsabilidade no momento.</div>'}`;
}

// ------------------------------------------------------------------ conta
async function viewConta(main) {
  const u = state.user;
  main.innerHTML = `
    <div class="page-head"><div><h1>Minha conta</h1><p>${esc(PERFIL[u.perfil])} · ${esc(u.email)}</p></div></div>
    <div class="grid-2">
      <form class="card" id="f-dados"><h2>Dados</h2>
        ${field('Nome', input('nome', u.nome, 'required'), { req: true })}
        ${field('Telefone', input('telefone', u.telefone))}
        <button class="btn btn-primary">Salvar</button></form>
      <form class="card" id="f-senha"><h2>Trocar senha</h2>
        ${field('Senha atual', input('senha_atual', '', 'type="password" required autocomplete="current-password"'))}
        ${field('Nova senha', input('nova_senha', '', 'type="password" minlength="6" required autocomplete="new-password"'))}
        <button class="btn btn-primary">Alterar senha</button></form>
    </div>`;
  $('#f-dados').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    try {
      await rpc('atualizar_meus_dados', { p_nome: d.nome, p_telefone: d.telefone || null });
      state.user = { ...state.user, nome: d.nome.trim(), telefone: d.telefone };
      toast('Dados salvos'); render();
    } catch (ex) { toast(ex.message, true); }
  };
  $('#f-senha').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    try {
      if (d.nova_senha.length < 6) throw new Error('A nova senha deve ter ao menos 6 caracteres');
      const conf = await sb.auth.signInWithPassword({ email: u.email, password: d.senha_atual });
      if (conf.error) throw new Error('Senha atual incorreta');
      const { error } = await sb.auth.updateUser({ password: d.nova_senha });
      if (error) throw new Error(mensagemErro(error));
      e.target.reset(); toast('Senha alterada');
    } catch (ex) { toast(ex.message, true); }
  };
}

// ------------------------------------------------------------------ início
if (sb) {
  sb.auth.onAuthStateChange((evento) => {
    if (evento === 'SIGNED_OUT' && state.user) { state.user = null; renderLogin('Sua sessão foi encerrada.'); }
  });
}
render();
