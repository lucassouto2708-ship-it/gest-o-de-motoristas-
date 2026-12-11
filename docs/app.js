'use strict';
// ------------------------------------------------------------------ configuração
const CFG = window.APP_CONFIG || {};
const configurado = /^https?:\/\/.+/.test(CFG.SUPABASE_URL || '') && (CFG.SUPABASE_KEY || '').length > 20;
const sb = configurado
  ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;

// ------------------------------------------------------------------ estado e utilidades
const state = { user: null, empresa: null, empresas: [] };
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PERFIL = { master: 'Master', gestor: 'Gestor de frota', motorista: 'Motorista' };
const STATUS = { ativo: 'Ativo', manutencao: 'Em manutenção', inativo: 'Inativo' };
const mesmoId = (a, b) => String(a) === String(b);
const isMaster = () => state.user?.perfil === 'master';
// Ícone da marca (caminhão), no lugar do emoji
const LOGO = '<svg class="logo" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5.5h11v10h-11z"/><path d="M13.5 9h4l3.5 3.5v3h-7.5"/><circle cx="6.5" cy="17.5" r="2" fill="currentColor"/><circle cx="17" cy="17.5" r="2" fill="currentColor"/></svg>';

// Filtro de empresa do master (vazio = todas)
const filtroEmpresa = () => (isMaster() ? sessionStorage.getItem('empresa') || '' : '');
const nomeEmpresaFiltro = () => state.empresas.find((e) => mesmoId(e.id, filtroEmpresa()))?.nome;
const comFiltroEmpresa = (consulta) => (filtroEmpresa() ? consulta.eq('empresa_id', filtroEmpresa()) : consulta);

function fmtData(s, comHora = false) {
  if (!s) return '—';
  const d = new Date(String(s).length <= 10 ? s + 'T00:00:00' : s);
  if (isNaN(d)) return esc(s);
  return comHora ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : d.toLocaleDateString('pt-BR');
}
const fmtKm = (n) => (Number(n) || 0).toLocaleString('pt-BR') + ' km';
const fmtCnpj = (c) => (c && c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : c || '—');
const placa = (p) => `<span class="placa">${esc(/^[A-Z]{3}[0-9]{4}$/.test(p || '') ? p.slice(0, 3) + '-' + p.slice(3) : p)}</span>`;
const statusBadge = (s) => `<span class="badge b-${esc(s)}">${esc(STATUS[s] || s)}</span>`;
function cnhBadge(validade) {
  if (!validade) return '';
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  // a CNH vale até o fim do dia da validade; Math.round absorve a diferença de horário de verão
  const dias = Math.round((new Date(validade + 'T00:00:00') - hoje) / 86400000);
  if (dias < 0) return ' <span class="badge b-danger">CNH vencida</span>';
  if (dias === 0) return ' <span class="badge b-manutencao">CNH vence hoje</span>';
  if (dias <= 30) return ` <span class="badge b-manutencao">CNH vence em ${dias}d</span>`;
  return '';
}

// ------------------------------------------------------------------ tema claro / escuro
// O tema inicial é aplicado no index.html (antes do CSS) para não piscar.
const ICONE_LUA = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
const ICONE_SOL = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const temaEscuro = () => document.documentElement.dataset.tema === 'escuro';
function botaoTema(classe = '') {
  const escuro = temaEscuro();
  return `<button type="button" class="btn btn-ghost btn-sm btn-tema ${classe}" data-tema-toggle aria-pressed="${escuro}"
    title="${escuro ? 'Usar modo claro' : 'Usar modo escuro'}" aria-label="${escuro ? 'Usar modo claro' : 'Usar modo escuro'}">${escuro ? ICONE_SOL + '<span>Modo claro</span>' : ICONE_LUA + '<span>Modo escuro</span>'}</button>`;
}
function alternarTema() {
  const novo = temaEscuro() ? 'claro' : 'escuro';
  document.documentElement.dataset.tema = novo;
  try { localStorage.setItem('tema', novo); } catch { /* navegação privada */ }
  document.querySelectorAll('[data-tema-toggle]').forEach((b) => (b.outerHTML = botaoTema(b.classList.contains('tema-flutuante') ? 'tema-flutuante' : '')));
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-tema-toggle]')) alternarTema(); });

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
        <header><h2>${esc(title)}</h2><button type="button" class="x" data-close aria-label="Fechar">&times;</button></header>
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

// Empresas ativas (para os formulários do master)
const empresasAtivas = () => state.empresas.filter((e) => e.ativo);
// Campo "Empresa" dos formulários do master; o padrão é a empresa do filtro
// Empresa ativa do filtro do master, senão a primeira ativa
const empresaPadrao = () => (empresasAtivas().find((e) => mesmoId(e.id, filtroEmpresa())) || empresasAtivas()[0])?.id || '';
function campoEmpresa(valor, attrs = '') {
  const opcoes = empresasAtivas().map((e) => [e.id, e.nome]);
  // Na edição, a empresa atual precisa estar na lista mesmo suspensa; senão o formulário
  // mostraria (e salvaria) outra empresa, transferindo o cadastro sem querer.
  const atual = valor && state.empresas.find((e) => mesmoId(e.id, valor));
  if (atual && !atual.ativo) opcoes.unshift([atual.id, atual.nome + ' (suspensa)']);
  return field('Empresa', select('empresa_id', opcoes, valor || empresaPadrao(), attrs), { req: true });
}
function exigirEmpresas() {
  if (isMaster() && !empresasAtivas().length) {
    toast('Cadastre uma empresa primeiro (menu Empresas).', true);
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ configuração pendente
function renderSetup() {
  $('#app').innerHTML = `
    <div class="login-wrap">${botaoTema('tema-flutuante')}
      <div class="login-card setup">
        <h1>${LOGO}Gestão da Escala</h1>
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
    <div class="login-wrap">${botaoTema('tema-flutuante')}
      <form class="login-card" id="login">
        <h1>${LOGO}Gestão da Escala</h1>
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
        : /banned/i.test(error.message) ? 'Usuário desativado. Fale com o gestor da sua empresa.'
        : /not confirmed/i.test(error.message) ? 'E-mail ainda não confirmado no Supabase.'
        : mensagemErro(error);
      err.hidden = false;
      return;
    }
    state.user = null;
    sessionStorage.removeItem('empresa');
    location.hash = '';
    render();
  };
}

async function logout(aviso = '') {
  state.user = null; state.empresa = null; state.empresas = [];
  sessionStorage.removeItem('empresa');
  await sb.auth.signOut().catch(() => {});
  location.hash = '';
  renderLogin(aviso);
}

// Carrega o cadastro (perfil) do usuário logado e a empresa dele
async function carregarUsuario() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const u = await q(sb.from('usuarios').select('*').eq('id', session.user.id).maybeSingle());
  if (!u) {
    await logout('Seu login existe, mas não tem cadastro na plataforma. Se você é o master, rode o arquivo criar_master.sql no Supabase.');
    return undefined;
  }
  if (!u.ativo) {
    await logout('Usuário desativado. Fale com o gestor da sua empresa.');
    return undefined;
  }
  if (u.perfil !== 'master') {
    const e = await q(sb.from('empresas').select('id,nome,ativo').eq('id', u.empresa_id).maybeSingle());
    if (!e || !e.ativo) {
      await logout(`O acesso da empresa ${e?.nome || ''} está suspenso. Fale com o responsável pela plataforma.`);
      return undefined;
    }
    state.empresa = e;
  }
  return u;
}

// ------------------------------------------------------------------ rotas
const ROUTES = {
  painel:        { label: 'Painel',       perfis: ['master', 'gestor'],              view: viewPainel },
  empresas:      { label: 'Empresas',     perfis: ['master'],                        view: viewEmpresas },
  veiculos:      { label: 'Veículos',     perfis: ['master', 'gestor'],              view: viewVeiculos },
  escala:        { label: 'Escala do dia', perfis: ['master', 'gestor'],             view: viewEscala },
  gestores:      { label: 'Gestores',     perfis: ['master'],                        view: viewGestores },
  motoristas:    { label: 'Motoristas',   perfis: ['master', 'gestor'],              view: viewMotoristas },
  removidos:     { label: 'Removidos',    perfis: ['master', 'gestor'],              view: viewRemovidos },
  auditoria:     { label: 'Auditoria',    perfis: ['master'],                        view: viewAuditoria },
  'meu-veiculo': { label: 'Carro do dia', perfis: ['motorista'],                     view: viewMeuVeiculo },
  conta:         { label: 'Minha conta',  perfis: ['master', 'gestor', 'motorista'], view: viewConta },
};

// Se pedirem para redesenhar enquanto já está redesenhando, redesenha de novo no fim
let renderizando = false;
let renderPendente = false;
async function render() {
  if (!sb) return renderSetup();
  if (renderizando) { renderPendente = true; return; }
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
    if (isMaster()) {
      state.empresas = await q(sb.from('vw_empresas').select('*').order('nome'));
      if (filtroEmpresa() && !state.empresas.some((e) => mesmoId(e.id, filtroEmpresa()))) sessionStorage.removeItem('empresa');
    }
    const allowed = Object.entries(ROUTES).filter(([, r]) => r.perfis.includes(u.perfil));
    let key = location.hash.replace(/^#\//, '');
    if (!allowed.some(([k]) => k === key)) key = allowed[0][0];

    if (!$('.layout')) {
      $('#app').innerHTML = `
        <div class="layout">
          <aside class="sidebar">
            <div class="brand">${LOGO}<span>Gestão da Escala</span></div>
            <div class="empresa-box"></div>
            <nav class="nav"></nav>
            <div class="me"><div><strong></strong><span class="perfil"></span></div><div class="me-acoes">${botaoTema()}<button class="btn btn-ghost btn-sm" id="sair">Sair</button></div></div>
          </aside>
          <main class="main" id="main"></main>
        </div>`;
      $('#sair').onclick = () => logout();
    }
    // Master escolhe a empresa que quer ver; os demais veem o nome da própria
    const box = $('.empresa-box');
    if (isMaster()) {
      box.innerHTML = `<label>Empresa</label>${select('filtro-empresa',
        [['', 'Todas as empresas'], ...state.empresas.map((e) => [e.id, e.nome + (e.ativo ? '' : ' (suspensa)')])],
        filtroEmpresa(), 'id="filtro-empresa"')}`;
      $('#filtro-empresa').onchange = (e) => { sessionStorage.setItem('empresa', e.target.value); render(); };
    } else {
      box.innerHTML = `<label>Empresa</label><div class="empresa-nome">${esc(state.empresa?.nome)}</div>`;
    }
    $('.nav').innerHTML = allowed.map(([k, r]) => `<a href="#/${k}" class="${k === key ? 'active' : ''}">${r.label}</a>`).join('');
    $('.me strong').textContent = u.nome;
    $('.me .perfil').textContent = PERFIL[u.perfil];
    const main = $('#main');
    main.setAttribute('aria-busy', 'true');
    try { await ROUTES[key].view(main); }
    catch (e) {
      if (/acesso à plataforma|suspens|Sessão expirada/.test(e.message)) return logout(e.message);
      main.innerHTML = `<div class="error">${esc(e.message)}</div>`;
    } finally { main.removeAttribute('aria-busy'); }
  } catch (e) {
    toast(e.message, true);
  } finally {
    renderizando = false;
    if (renderPendente) { renderPendente = false; render(); }
  }
}
window.addEventListener('hashchange', () => { $('#modal-root').innerHTML = ''; render(); });

// Campo de busca (#busca) que filtra as linhas da tabela; avisa quando nada corresponde
function ligarBusca(main) {
  const tbody = $('tbody', main);
  $('#busca', main).oninput = (e) => {
    const t = e.target.value.trim().toLowerCase();
    const linhas = [...tbody.querySelectorAll('tr[data-busca]')];
    linhas.forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(t)));
    $('.sem-resultado', tbody)?.remove();
    if (linhas.length && linhas.every((tr) => tr.hidden)) {
      const cols = $('thead tr', main).children.length;
      tbody.insertAdjacentHTML('beforeend', `<tr class="sem-resultado"><td colspan="${cols}" class="empty">Nenhum resultado para “${esc(e.target.value.trim())}”.</td></tr>`);
    }
  };
}

// Subtítulo das páginas do master conforme o filtro
const escopo = (tudo, empresa) => (isMaster() ? (nomeEmpresaFiltro() ? empresa.replace('%', nomeEmpresaFiltro()) : tudo) : empresa.replace('%', state.empresa?.nome || 'sua empresa'));

// ------------------------------------------------------------------ painel
async function viewPainel(main) {
  const p = await rpc('painel', { p_empresa: filtroEmpresa() || null });
  const master = isMaster();
  main.innerHTML = `
    <div class="page-head"><div><h1>Painel</h1><p>${escopo('Visão geral de todas as empresas', 'Frota de %')}</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar veículo</button></div>
    <div class="stats">
      ${master && !filtroEmpresa() ? `<div class="stat"><div class="label">Empresas ativas</div><div class="value">${p.empresas}</div></div>` : ''}
      <div class="stat"><div class="label">Veículos na frota</div><div class="value">${p.veiculos}</div></div>
      <div class="stat"><div class="label">Veículos sem motorista</div><div class="value">${p.sem_motorista}</div></div>
      <div class="stat ${p.em_manutencao ? 'warn' : ''}"><div class="label">Em manutenção</div><div class="value">${p.em_manutencao}</div></div>
      <div class="stat"><div class="label">Motoristas ativos</div><div class="value">${p.motoristas}</div></div>
      <div class="stat"><div class="label">Motoristas sem veículo</div><div class="value">${p.motoristas_livres}</div></div>
      <div class="stat"><div class="label">Gestores</div><div class="value">${p.gestores}</div></div>
    </div>
    <div class="grid-2">
      <div class="card"><h2>CNH vencida ou vencendo (30 dias)</h2>
        ${p.cnh_alerta.length ? `<ul class="list-plain">${p.cnh_alerta.map((m) => `<li>${esc(m.nome)} — ${fmtData(m.cnh_validade)}${cnhBadge(m.cnh_validade)}</li>`).join('')}</ul>` : '<div class="muted">Nenhum alerta.</div>'}
      </div>
      ${master ? `<div class="card"><h2>Últimas ações</h2>
        ${p.ultimas_acoes.length ? `<ul class="list-plain">${p.ultimas_acoes.map((a) => `<li><strong>${esc(a.usuario_nome || '—')}</strong> ${esc(a.acao)}
            <div class="muted small">${fmtData(a.criado_em, true)}${a.empresa_nome ? ' · ' + esc(a.empresa_nome) : ''}</div></li>`).join('')}</ul>`
          : '<div class="muted">Nada ainda. Comece cadastrando uma empresa em <a href="#/empresas">Empresas</a>.</div>'}
        <div style="margin-top:10px"><a href="#/auditoria">Ver auditoria completa →</a></div></div>` : ''}
    </div>`;
  $('#novo').onclick = () => formVeiculo();
}

// ------------------------------------------------------------------ empresas (master)
async function viewEmpresas(main) {
  const lista = state.empresas;
  main.innerHTML = `
    <div class="page-head"><div><h1>Empresas</h1><p>Clientes que usam a plataforma. Cada empresa só enxerga os próprios dados.</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar empresa</button></div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Empresa</th><th>CNPJ</th><th>Contato</th><th class="num">Gestores</th><th class="num">Motoristas</th><th class="num">Veículos</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((e) => `<tr>
        <td><strong>${esc(e.nome)}</strong> ${e.ativo ? '' : '<span class="badge b-danger">Suspensa</span>'}</td>
        <td>${esc(fmtCnpj(e.cnpj))}</td>
        <td>${esc(e.email || '')}<div class="muted small">${esc(e.telefone || '')}</div></td>
        <td class="num">${e.total_gestores}</td><td class="num">${e.total_motoristas}</td><td class="num">${e.total_veiculos}</td>
        <td class="actions">
          <button class="btn btn-sm" data-eact="ver" data-id="${e.id}">Ver frota</button>
          <button class="btn btn-sm" data-eact="edit" data-id="${e.id}">Editar</button>
          ${e.ativo ? `<button class="btn btn-sm btn-danger" data-eact="off" data-id="${e.id}">Suspender</button>`
                    : `<button class="btn btn-sm" data-eact="on" data-id="${e.id}">Reativar</button>`}
        </td></tr>`).join('') : '<tr><td colspan="7" class="empty">Nenhuma empresa cadastrada. Clique em “Cadastrar empresa”.</td></tr>'}
      </tbody></table></div></div>`;
  $('#novo').onclick = () => formEmpresa();
  main.querySelectorAll('[data-eact]').forEach((b) => (b.onclick = async () => {
    const e = lista.find((x) => mesmoId(x.id, b.dataset.id));
    if (b.dataset.eact === 'ver') { sessionStorage.setItem('empresa', e.id); location.hash = '#/veiculos'; return; }
    if (b.dataset.eact === 'edit') return formEmpresa(e);
    if (b.dataset.eact === 'off') {
      return modal({
        title: `Suspender ${e.nome}`, danger: true, submitLabel: 'Suspender',
        body: `<p>Todos os usuários da <strong>${esc(e.nome)}</strong> (gestores e motoristas) perdem o acesso na hora. Os dados ficam guardados e você pode reativar depois.</p>`,
        onSubmit: async () => { await rpc('definir_status_empresa', { p_id: e.id, p_ativo: false }); return 'Empresa suspensa'; },
      });
    }
    b.disabled = true;
    try { await rpc('definir_status_empresa', { p_id: e.id, p_ativo: true }); toast('Empresa reativada'); render(); }
    catch (ex) { toast(ex.message, true); b.disabled = false; }
  }));
}

function formEmpresa(e = null) {
  modal({
    title: e ? `Editar ${e.nome}` : 'Cadastrar empresa',
    body: `
      ${field('Nome da empresa', input('nome', e?.nome, 'required'), { req: true })}
      ${field('CNPJ', input('cnpj', e?.cnpj ? fmtCnpj(e.cnpj) : '', 'placeholder="00.000.000/0000-00"'))}
      <div class="row">
        ${field('E-mail de contato', input('email', e?.email, 'type="email"'))}
        ${field('Telefone', input('telefone', e?.telefone))}
      </div>
      ${!e ? '<div class="notice">Depois de cadastrar, crie o gestor da empresa em <b>Gestores</b>. Ele vai cadastrar os carros e motoristas.</div>' : ''}`,
    onSubmit: async (d) => {
      await rpc('salvar_empresa', { p_id: e ? e.id : null, p: d });
      return e ? 'Empresa atualizada' : 'Empresa cadastrada';
    },
  });
}

// ------------------------------------------------------------------ veículos
async function viewVeiculos(main) {
  const master = isMaster();
  const veiculos = await q(comFiltroEmpresa(sb.from('vw_veiculos').select('*').is('removido_em', null)).order('placa'));
  const colEmpresa = master && !filtroEmpresa();
  main.innerHTML = `
    <div class="page-head"><div><h1>Veículos</h1><p>${veiculos.length} veículo(s) · ${escopo('todas as empresas', '%')}</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar veículo</button></div>
    <div class="card">
      <div class="toolbar"><input id="busca" placeholder="Buscar por placa, modelo ou motorista…"></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Placa</th><th>Veículo</th><th>Status</th><th>Motorista do dia</th>${colEmpresa ? '<th>Empresa</th>' : ''}<th class="num">KM</th><th></th></tr></thead>
        <tbody>${veiculos.length ? veiculos.map((v) => `
          <tr data-busca="${esc((v.placa + ' ' + v.marca + ' ' + v.modelo + ' ' + (v.motorista_nome || 'sem motorista') + ' ' + (v.empresa_nome || '')).toLowerCase())}">
            <td>${placa(v.placa)}</td>
            <td><strong>${esc(v.marca)} ${esc(v.modelo)}</strong><div class="muted small">${esc(v.ano || '')} ${esc(v.cor || '')}</div></td>
            <td>${statusBadge(v.status)}</td>
            <td>${v.motorista_nome ? `${esc(v.motorista_nome)}${cnhBadge(v.motorista_cnh_validade)}<div class="muted small">desde ${fmtData(v.responsavel_desde)}</div>` : '<span class="badge b-off">Sem motorista</span>'}</td>
            ${colEmpresa ? `<td>${esc(v.empresa_nome)}</td>` : ''}
            <td class="num">${fmtKm(v.km)}</td>
            <td class="actions">
              <button class="btn btn-sm" data-act="motorista" data-id="${v.id}">${v.motorista_id ? 'Trocar motorista' : 'Designar motorista'}</button>
              <button class="btn btn-sm" data-act="hist" data-id="${v.id}">Histórico</button>
              <button class="btn btn-sm" data-act="rel" data-id="${v.id}">Relatório</button>
              <button class="btn btn-sm" data-act="edit" data-id="${v.id}">Editar</button>
              <button class="btn btn-sm btn-danger" data-act="del" data-id="${v.id}">Remover</button>
            </td>
          </tr>`).join('') : `<tr><td colspan="7" class="empty">Nenhum veículo cadastrado.</td></tr>`}
        </tbody></table></div>
    </div>`;
  $('#novo').onclick = () => formVeiculo();
  ligarBusca(main);
  main.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => {
    const v = veiculos.find((x) => mesmoId(x.id, b.dataset.id));
    ({ motorista: formTrocarMotorista, hist: verHistorico, rel: formRelatorio, edit: formVeiculo, del: removerVeiculo })[b.dataset.act](v);
  }));
}

// Motoristas ativos de uma empresa que não têm veículo (inclui o atual do veículo, se houver)
async function opcoesMotorista(empresaId, veiculo) {
  const lista = await q(sb.from('vw_usuarios').select('*')
    .eq('perfil', 'motorista').eq('empresa_id', empresaId).eq('ativo', true).order('nome'));
  return lista.filter((m) => !m.veiculo_id || (veiculo && mesmoId(m.veiculo_id, veiculo.id)));
}
const motoristaOptions = (lista, vazio = 'Selecione o motorista…', semNinguem = 'Nenhum motorista livre nesta empresa') =>
  [['', lista.length ? vazio : semNinguem],
    ...lista.map((m) => [m.id, m.nome + (m.cnh_categoria ? ` (CNH ${m.cnh_categoria})` : '')])];

async function formVeiculo(v = null) {
  try {
    if (!v && !exigirEmpresas()) return;
    const master = isMaster();
    const empresaInicial = v ? v.empresa_id : (master ? empresaPadrao() : state.user.empresa_id);
    const motoristas = await opcoesMotorista(empresaInicial, v);
    const anoMax = new Date().getFullYear() + 1;
    const form = modal({
      title: v ? `Editar veículo ${v.placa}` : 'Cadastrar veículo',
      body: `
        ${!v ? '<div class="notice">O motorista é opcional: cadastre o veículo agora e escale o motorista depois, em <b>Escala do dia</b>.</div>' : ''}
        ${master ? campoEmpresa(empresaInicial, 'id="sel-empresa"') : ''}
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
        <div id="campo-motorista" ${v ? 'hidden' : ''}>
          ${field('Motorista do dia', select('motorista_id', motoristaOptions(motoristas, 'Sem motorista por enquanto', 'Sem motorista (nenhum livre agora)'), '', 'id="sel-motorista"'),
            { hint: v ? 'O veículo vai mudar de empresa: escolha um motorista da nova empresa ou deixe sem motorista.' : 'Opcional. Só aparecem motoristas da empresa que estão sem veículo.' })}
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
    const selE = $('#sel-empresa', form);
    if (selE) selE.onchange = async () => {
      const lista = await opcoesMotorista(selE.value, v);
      $('#sel-motorista', form).innerHTML = motoristaOptions(lista, 'Sem motorista por enquanto', 'Sem motorista (nenhum livre agora)').map(([val, l]) => `<option value="${esc(val)}">${esc(l)}</option>`).join('');
      // Na edição, o campo só aparece se o veículo muda de empresa
      if (v) $('#campo-motorista', form).hidden = mesmoId(selE.value, v.empresa_id);
    };
  } catch (e) { toast(e.message, true); }
}

async function formTrocarMotorista(v) {
  try {
    const lista = (await opcoesMotorista(v.empresa_id, null)).filter((m) => !mesmoId(m.id, v.motorista_id));
    if (!lista.length && !v.motorista_id) return toast('Não há motorista livre nesta empresa. Cadastre um motorista ou use a Escala do dia.', true);
    const opcoes = [['', lista.length ? 'Selecione o motorista…' : 'Nenhum outro motorista livre'],
      ...lista.map((m) => [m.id, m.nome + (m.cnh_categoria ? ` (CNH ${m.cnh_categoria})` : '')])];
    if (v.motorista_id) opcoes.push(['__retirar__', 'Deixar o veículo sem motorista']);
    modal({
      title: `Motorista do dia — ${v.placa}`,
      body: `
        <p>Motorista atual: <strong>${esc(v.motorista_nome || 'nenhum')}</strong></p>
        ${field(v.motorista_id ? 'Novo motorista' : 'Motorista', select('motorista_id', opcoes), { req: true,
          hint: 'Só aparecem motoristas sem veículo. Para trocar motoristas entre veículos, use a Escala do dia.' })}
        ${field('Observação', '<textarea name="observacao" rows="2" maxlength="300" placeholder="Motivo (opcional)"></textarea>')}`,
      submitLabel: 'Salvar',
      onSubmit: async (d) => {
        if (!d.motorista_id) throw new Error('Selecione o motorista');
        if (d.motorista_id === '__retirar__') {
          await rpc('retirar_motorista', { p_veiculo_id: v.id, p_observacao: d.observacao || null });
          return 'Motorista retirado do veículo';
        }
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
  const lista = await q(comFiltroEmpresa(sb.from('vw_veiculos').select('*').not('removido_em', 'is', null)).order('removido_em', { ascending: false }));
  const colEmpresa = isMaster() && !filtroEmpresa();
  main.innerHTML = `
    <div class="page-head"><div><h1>Veículos removidos</h1><p>Veículos que já saíram da frota · ${escopo('todas as empresas', '%')}</p></div></div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Placa</th><th>Veículo</th>${colEmpresa ? '<th>Empresa</th>' : ''}<th>Removido em</th><th>Por</th><th>Motivo</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((v) => `<tr><td>${placa(v.placa)}</td><td>${esc(v.marca)} ${esc(v.modelo)}</td>
        ${colEmpresa ? `<td>${esc(v.empresa_nome)}</td>` : ''}<td>${fmtData(v.removido_em, true)}</td><td>${esc(v.removido_por_nome || '—')}</td>
        <td class="muted">${esc(v.motivo_remocao || '')}</td><td class="actions"><button class="btn btn-sm" data-id="${v.id}">Histórico</button> <button class="btn btn-sm" data-act="rel" data-id="${v.id}">Relatório</button></td></tr>`).join('')
        : '<tr><td colspan="7" class="empty">Nenhum veículo removido.</td></tr>'}</tbody></table></div></div>`;
  main.querySelectorAll('[data-id]').forEach((b) => (b.onclick = () => (b.dataset.act === 'rel' ? formRelatorio : verHistorico)(lista.find((v) => mesmoId(v.id, b.dataset.id)))));
}

// ------------------------------------------------------------------ escala do dia
// Uma linha por veículo da empresa, com o motorista de cada um. Salva tudo de uma vez (montar_escala).
const hojePorExtenso = () => {
  const t = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
  return t.charAt(0).toUpperCase() + t.slice(1);
};

async function viewEscala(main) {
  const empresaId = isMaster() ? filtroEmpresa() : state.user.empresa_id;
  const nomeEmpresa = isMaster() ? nomeEmpresaFiltro() : state.empresa?.nome;
  const cabecalho = `<div class="page-head"><div><h1>Escala do dia</h1><p>${esc(hojePorExtenso())}${nomeEmpresa ? ' · ' + esc(nomeEmpresa) : ''}</p></div></div>`;
  if (!empresaId) {
    main.innerHTML = cabecalho + '<div class="card empty">Escolha uma empresa no seletor <b>Empresa</b>, na barra lateral, para montar a escala dela.</div>';
    return;
  }
  const [veiculos, motoristas] = await Promise.all([
    q(sb.from('vw_veiculos').select('*').eq('empresa_id', empresaId).is('removido_em', null).order('placa')),
    q(sb.from('vw_usuarios').select('*').eq('perfil', 'motorista').eq('empresa_id', empresaId).eq('ativo', true).order('nome')),
  ]);
  if (!veiculos.length) {
    main.innerHTML = cabecalho + '<div class="card empty">Nenhum veículo na frota desta empresa. Cadastre os veículos em <a href="#/veiculos">Veículos</a>.</div>';
    return;
  }
  const opcoes = [['', '— Sem motorista —'], ...motoristas.map((m) => [m.id, m.nome + (m.cnh_categoria ? ` (CNH ${m.cnh_categoria})` : '')])];
  main.innerHTML = cabecalho + `
    ${motoristas.length ? '' : '<div class="notice">Esta empresa ainda não tem motoristas ativos. Cadastre-os em <a href="#/motoristas">Motoristas</a>.</div>'}
    <form class="card" id="f-escala">
      <div class="toolbar">
        <span class="muted" id="escala-resumo"></span>
        <span class="toolbar-fim">
          <button type="button" class="btn" id="escala-desfazer" disabled>Desfazer</button>
          <button class="btn btn-primary" id="escala-salvar" disabled>Salvar escala</button>
        </span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Placa</th><th>Veículo</th><th>Status</th><th>Motorista do dia</th><th>Com o veículo desde</th></tr></thead>
        <tbody>${veiculos.map((v) => `<tr data-veiculo="${v.id}">
          <td>${placa(v.placa)}</td>
          <td><strong>${esc(v.marca)} ${esc(v.modelo)}</strong></td>
          <td>${statusBadge(v.status)}</td>
          <td>${select('m' + v.id, opcoes, v.motorista_id || '', `class="escala-sel" data-original="${esc(v.motorista_id || '')}" aria-label="Motorista do veículo ${esc(v.placa)}"`)}
            <div class="small escala-aviso" hidden></div></td>
          <td class="muted">${v.motorista_id ? fmtData(v.responsavel_desde, true) : '—'}</td></tr>`).join('')}
        </tbody></table></div>
    </form>`;

  const form = $('#f-escala');
  const selects = [...form.querySelectorAll('.escala-sel')];
  const nomeDe = (id) => motoristas.find((m) => mesmoId(m.id, id))?.nome || '';
  const atualizar = () => {
    const uso = {};
    selects.forEach((s) => { if (s.value) uso[s.value] = (uso[s.value] || 0) + 1; });
    let mudancas = 0, repetidos = 0;
    selects.forEach((s) => {
      const tr = s.closest('tr'), aviso = $('.escala-aviso', tr);
      const mudou = s.value !== s.dataset.original;
      const dup = s.value && uso[s.value] > 1;
      if (mudou) mudancas++;
      if (dup) repetidos++;
      tr.classList.toggle('mudou', mudou);
      s.classList.toggle('sel-erro', !!dup);
      aviso.hidden = !dup;
      aviso.textContent = dup ? `${nomeDe(s.value)} está em mais de um veículo` : '';
    });
    const comMotorista = selects.filter((s) => s.value).length;
    const livres = motoristas.length - Object.keys(uso).length;
    $('#escala-resumo').textContent = `${comMotorista} de ${selects.length} veículo(s) com motorista · ${livres} motorista(s) sem veículo`
      + (mudancas ? ` · ${mudancas} alteração(ões) não salva(s)` : '');
    $('#escala-salvar').disabled = !mudancas || repetidos > 0;
    $('#escala-desfazer').disabled = !mudancas;
  };
  selects.forEach((s) => (s.onchange = atualizar));
  $('#escala-desfazer').onclick = () => { selects.forEach((s) => (s.value = s.dataset.original)); atualizar(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#escala-salvar'); btn.disabled = true;
    try {
      const n = await rpc('montar_escala', { p: selects.map((s) => ({ veiculo_id: Number(s.closest('tr').dataset.veiculo), motorista_id: s.value || null })) });
      toast(n ? `Escala salva: ${n} veículo(s) alterado(s)` : 'Nada mudou na escala');
      render();
    } catch (ex) { toast(ex.message, true); atualizar(); }
  };
  atualizar();
}

// ------------------------------------------------------------------ relatório mensal (PDF)
// Mostra, dia a dia, quem era o motorista responsável pelo veículo no mês.
// Usa a janela de impressão do navegador ("Salvar como PDF"), sem biblioteca extra.
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const DIAS_SEMANA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const hhmm = (d) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

function formRelatorio(v) {
  const hoje = new Date();
  const anoAtual = hoje.getFullYear();
  const anoCadastro = v.criado_em ? Math.min(new Date(v.criado_em).getFullYear(), anoAtual) : anoAtual - 4;
  const anos = [];
  for (let a = anoAtual; a >= anoCadastro; a--) anos.push([a, a]);
  modal({
    title: `Relatório mensal — ${v.placa}`,
    body: `
      <p>Lista, dia a dia, qual motorista era o responsável pelo veículo no mês escolhido.</p>
      <div class="row">
        ${field('Mês', select('mes', MESES.map((m, i) => [i + 1, m]), hoje.getMonth() + 1))}
        ${field('Ano', select('ano', anos, anoAtual))}
      </div>
      <div class="notice">Na janela de impressão que vai abrir, escolha <b>Salvar como PDF</b> como destino.</div>`,
    submitLabel: 'Gerar PDF',
    onSubmit: async (d) => {
      const ano = Number(d.ano), mes = Number(d.mes);
      if (new Date(ano, mes - 1, 1) > hoje) throw new Error('Esse mês ainda não começou');
      const lista = await q(sb.from('vw_atribuicoes').select('*').eq('veiculo_id', v.id).order('id'));
      montarRelatorio(v, ano, mes, lista);
      setTimeout(imprimirRelatorio, 150);
      return 'Relatório gerado. Na janela de impressão, escolha “Salvar como PDF”.';
    },
  });
}

function montarRelatorio(v, ano, mes, lista) {
  const agora = new Date();
  const iniMes = new Date(ano, mes - 1, 1);
  const fimMes = new Date(ano, mes, 1);
  const cadastro = v.criado_em ? new Date(v.criado_em) : null;
  const remocao = v.removido_em ? new Date(v.removido_em) : null;
  const periodos = lista
    .map((a) => ({ ...a, de: new Date(a.inicio), ate: a.fim ? new Date(a.fim) : null }))
    .filter((a) => a.de < fimMes && (!a.ate || a.ate > iniMes))
    .sort((x, y) => x.de - y.de);

  const resumo = new Map(); // motorista_id -> { nome, dias, primeiro, ultimo }
  const linhas = [];
  for (let dia = 1; dia <= new Date(ano, mes, 0).getDate(); dia++) {
    const dIni = new Date(ano, mes - 1, dia);
    const dFim = new Date(ano, mes - 1, dia + 1);
    const semana = DIAS_SEMANA[dIni.getDay()];
    const fds = dIni.getDay() === 0 || dIni.getDay() === 6;
    let conteudo;
    if (dIni > agora) {
      conteudo = '<span class="rel-vazio">—</span>';
    } else {
      const limite = dFim < agora ? dFim : agora;
      const doDia = periodos.filter((a) => a.de < limite && (!a.ate || a.ate > dIni));
      doDia.forEach((a) => {
        const r = resumo.get(a.motorista_id) || { nome: a.motorista_nome || '—', dias: 0, primeiro: dia, ultimo: dia };
        r.dias++; r.ultimo = dia; resumo.set(a.motorista_id, r);
      });
      if (doDia.length) {
        conteudo = doDia.map((a) => {
          const de = a.de > dIni ? a.de : null;
          const ate = a.ate && a.ate < dFim ? a.ate : null;
          const quando = de && ate ? ` <span class="rel-hora">das ${hhmm(de)} às ${hhmm(ate)}</span>`
            : de ? ` <span class="rel-hora">a partir das ${hhmm(de)}</span>`
            : ate ? ` <span class="rel-hora">até as ${hhmm(ate)}</span>` : '';
          return `<div>${esc(a.motorista_nome || '—')}${quando}</div>`;
        }).join('');
      } else if (cadastro && dFim <= cadastro) {
        conteudo = '<span class="rel-vazio">Veículo ainda não cadastrado</span>';
      } else if (remocao && dIni >= remocao) {
        conteudo = '<span class="rel-vazio">Veículo fora da frota</span>';
      } else {
        conteudo = '<span class="rel-vazio">Sem motorista</span>';
      }
    }
    linhas.push(`<tr class="${fds ? 'rel-fds' : ''}"><td class="rel-data">${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}</td><td>${semana}</td><td>${conteudo}</td></tr>`);
  }

  const nomeMes = `${MESES[mes - 1]} de ${ano}`;
  const empresa = v.empresa_nome || state.empresa?.nome || '';
  const resumoLinhas = [...resumo.values()].sort((a, b) => b.dias - a.dias || a.nome.localeCompare(b.nome)).map((r) =>
    `<tr><td>${esc(r.nome)}</td><td class="num">${r.dias}</td><td>${String(r.primeiro).padStart(2, '0')}/${String(mes).padStart(2, '0')} a ${String(r.ultimo).padStart(2, '0')}/${String(mes).padStart(2, '0')}</td></tr>`).join('');
  const designacoes = periodos.map((a) => `<tr><td>${esc(a.motorista_nome || '—')}</td><td>${fmtData(a.inicio, true)}</td>
    <td>${a.fim ? fmtData(a.fim, true) : 'atual'}</td><td>${esc(a.atribuido_por_nome || (a.atribuido_por ? 'Administração da plataforma' : '—'))}</td><td>${esc(a.observacao || '')}</td></tr>`).join('');

  $('#print-root').innerHTML = `
    <article class="relatorio">
      <header class="rel-topo">
        <div class="rel-marca">${LOGO}<div><strong>Gestão da Escala</strong>${empresa ? `<div>${esc(empresa)}</div>` : ''}</div></div>
        <div class="rel-emissao">Emitido em ${fmtData(agora.toISOString(), true)}<br>por ${esc(state.user?.nome || '')}</div>
      </header>
      <h1>Relatório mensal de motorista responsável</h1>
      <p class="rel-periodo">${nomeMes}</p>
      <dl class="rel-veiculo">
        <div><dt>Placa</dt><dd>${placa(v.placa)}</dd></div>
        <div><dt>Veículo</dt><dd>${esc(v.marca)} ${esc(v.modelo)}</dd></div>
        <div><dt>Ano / cor</dt><dd>${esc(v.ano || '—')} / ${esc(v.cor || '—')}</dd></div>
        <div><dt>RENAVAM</dt><dd>${esc(v.renavam || '—')}</dd></div>
        <div><dt>Situação</dt><dd>${remocao ? 'Removido da frota em ' + fmtData(v.removido_em) : esc(STATUS[v.status] || v.status || '')}</dd></div>
      </dl>
      <h2>Resumo por motorista</h2>
      ${resumoLinhas ? `<table><thead><tr><th>Motorista</th><th class="num">Dias como responsável</th><th>Período</th></tr></thead><tbody>${resumoLinhas}</tbody></table>`
        : '<p class="rel-vazio">Nenhum motorista foi responsável por este veículo no mês.</p>'}
      <h2>Responsável por dia</h2>
      <table class="rel-dias"><thead><tr><th>Data</th><th>Dia</th><th>Motorista responsável</th></tr></thead><tbody>${linhas.join('')}</tbody></table>
      ${designacoes ? `<h2>Designações que valeram no mês</h2>
      <table><thead><tr><th>Motorista</th><th>Início</th><th>Fim</th><th>Designado por</th><th>Observação</th></tr></thead><tbody>${designacoes}</tbody></table>` : ''}
      <p class="rel-nota">Baseado no histórico de motorista responsável registrado na plataforma: indica quem respondia pelo veículo em cada dia,
        não o uso efetivo. Num dia com troca, os dois motoristas aparecem e o dia conta para ambos no resumo.</p>
    </article>`;
  $('#print-root').dataset.titulo = `Relatorio_${v.placa}_${ano}-${String(mes).padStart(2, '0')}`;
}

function imprimirRelatorio() {
  const root = $('#print-root');
  const tituloOriginal = document.title;
  document.title = root.dataset.titulo || tituloOriginal; // vira o nome sugerido do arquivo PDF
  document.body.classList.add('imprimindo');
  const fim = () => { document.body.classList.remove('imprimindo'); document.title = tituloOriginal; window.removeEventListener('afterprint', fim); };
  window.addEventListener('afterprint', fim);
  window.print();
}

// ------------------------------------------------------------------ usuários
async function listarUsuarios(perfil, inativos) {
  let c = comFiltroEmpresa(sb.from('vw_usuarios').select('*').eq('perfil', perfil));
  if (!inativos) c = c.eq('ativo', true);
  return q(c.order('ativo', { ascending: false }).order('nome'));
}

async function viewGestores(main) {
  const mostrarInativos = sessionStorage.getItem('inativosG') === '1';
  const lista = await listarUsuarios('gestor', mostrarInativos);
  const colEmpresa = !filtroEmpresa();
  main.innerHTML = `
    <div class="page-head"><div><h1>Gestores de frota</h1><p>Quem cadastra veículos e motoristas de cada empresa · ${escopo('todas as empresas', '%')}</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar gestor</button></div>
    <div class="card">
      <div class="toolbar"><label><input type="checkbox" id="inat" style="width:auto" ${mostrarInativos ? 'checked' : ''}> Mostrar desativados</label></div>
      <div class="table-wrap"><table>
      <thead><tr><th>Nome</th>${colEmpresa ? '<th>Empresa</th>' : ''}<th>E-mail (login)</th><th>Telefone</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((g) => `<tr>
        <td><strong>${esc(g.nome)}</strong> ${g.ativo ? '' : '<span class="badge b-off">Desativado</span>'}</td>
        ${colEmpresa ? `<td>${esc(g.empresa_nome)}</td>` : ''}
        <td>${esc(g.email)}</td><td>${esc(g.telefone || '—')}</td>
        <td class="actions">${acoesUsuario(g)}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">Nenhum gestor cadastrado. Clique em “Cadastrar gestor”.</td></tr>'}
      </tbody></table></div></div>`;
  $('#novo').onclick = () => formUsuario('gestor');
  $('#inat').onchange = (e) => { sessionStorage.setItem('inativosG', e.target.checked ? '1' : ''); render(); };
  ligarAcoesUsuario(main, lista);
}

async function viewMotoristas(main) {
  const colEmpresa = isMaster() && !filtroEmpresa();
  const mostrarInativos = sessionStorage.getItem('inativosM') === '1';
  const lista = await listarUsuarios('motorista', mostrarInativos);
  main.innerHTML = `
    <div class="page-head"><div><h1>Motoristas</h1><p>${lista.filter((m) => m.ativo).length} motorista(s) ativo(s) · ${escopo('todas as empresas', '%')}</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar motorista</button></div>
    <div class="card">
      <div class="toolbar">
        <input id="busca" placeholder="Buscar por nome, e-mail ou placa…">
        <label><input type="checkbox" id="inat" style="width:auto" ${mostrarInativos ? 'checked' : ''}> Mostrar desativados</label>
      </div>
      <div class="table-wrap"><table>
      <thead><tr><th>Nome</th><th>Contato</th><th>CNH</th>${colEmpresa ? '<th>Empresa</th>' : ''}<th>Veículo sob responsabilidade</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((m) => `<tr data-busca="${esc((m.nome + ' ' + m.email + ' ' + (m.veiculo_placa || '') + ' ' + (m.empresa_nome || '')).toLowerCase())}">
        <td><strong>${esc(m.nome)}</strong> ${m.ativo ? '' : '<span class="badge b-off">Desativado</span>'}</td>
        <td>${esc(m.email)}<div class="muted small">${esc(m.telefone || '')}</div></td>
        <td>${esc(m.cnh || '—')} ${m.cnh_categoria ? `<span class="muted">(${esc(m.cnh_categoria)})</span>` : ''}
          <div class="muted small">validade ${fmtData(m.cnh_validade)}${cnhBadge(m.cnh_validade)}</div></td>
        ${colEmpresa ? `<td>${esc(m.empresa_nome || '—')}</td>` : ''}
        <td>${m.veiculo_id ? `${placa(m.veiculo_placa)} <span class="muted">${esc(m.veiculo_modelo)}</span>` : '<span class="muted">Sem veículo</span>'}</td>
        <td class="actions">${acoesUsuario(m)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">Nenhum motorista cadastrado.</td></tr>'}
      </tbody></table></div></div>`;
  $('#novo').onclick = () => formUsuario('motorista');
  $('#inat').onchange = (e) => { sessionStorage.setItem('inativosM', e.target.checked ? '1' : ''); render(); };
  ligarBusca(main);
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

function formUsuario(perfil, u = null) {
  if (!u && !exigirEmpresas()) return;
  const master = isMaster();
  const mot = perfil === 'motorista';
  modal({
    title: `${u ? 'Editar' : 'Cadastrar'} ${mot ? 'motorista' : 'gestor de frota'}`,
    body: `
      ${!u ? `<div class="notice">Será criado um login com este e-mail e senha. Passe os dados para a pessoa; ela pode trocar a senha em “Minha conta”.</div>` : ''}
      ${master ? campoEmpresa(u?.empresa_id) : ''}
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
      ${field(u ? 'Nova senha' : 'Senha inicial', input('senha', '', `type="password" minlength="6" autocomplete="new-password" ${u ? '' : 'required'}`),
        { req: !u, hint: u ? 'Deixe em branco para manter a senha atual.' : 'Mínimo de 6 caracteres.' })}`,
    onSubmit: async (d) => {
      d.perfil = perfil;
      if (u) { await funcaoUsuarios('editar', { id: u.id, dados: d }); return 'Cadastro atualizado'; }
      await funcaoUsuarios('criar', { dados: d });
      return `${mot ? 'Motorista' : 'Gestor'} cadastrado. Login: ${d.email}`;
    },
  });
}

// ------------------------------------------------------------------ auditoria
async function viewAuditoria(main) {
  const lista = await q(comFiltroEmpresa(sb.from('vw_auditoria').select('*')).order('id', { ascending: false }).limit(500));
  const colEmpresa = !filtroEmpresa();
  main.innerHTML = `
    <div class="page-head"><div><h1>Auditoria</h1><p>O que foi feito, por quem e quando (últimas 500 ações) · ${escopo('todas as empresas', '%')}</p></div></div>
    <div class="card">
      <div class="toolbar"><input id="busca" placeholder="Filtrar…"></div>
      <div class="table-wrap"><table>
      <thead><tr><th>Quando</th>${colEmpresa ? '<th>Empresa</th>' : ''}<th>Usuário</th><th>Perfil</th><th>Ação</th></tr></thead>
      <tbody>${lista.length ? lista.map((a) => `<tr data-busca="${esc(((a.usuario_nome || '') + ' ' + a.acao + ' ' + (a.empresa_nome || '')).toLowerCase())}">
        <td class="muted" style="white-space:nowrap">${fmtData(a.criado_em, true)}</td>
        ${colEmpresa ? `<td>${esc(a.empresa_nome || '—')}</td>` : ''}
        <td>${esc(a.usuario_nome || '—')}</td>
        <td class="muted">${esc(PERFIL[a.usuario_perfil] || '')}</td><td>${esc(a.acao)}</td></tr>`).join('')
        : '<tr><td colspan="5" class="empty">Nenhuma ação registrada ainda.</td></tr>'}</tbody></table></div></div>`;
  ligarBusca(main);
}

// ------------------------------------------------------------------ motorista
async function viewMeuVeiculo(main) {
  const { veiculo: v } = await rpc('painel', {});
  main.innerHTML = `
    <div class="page-head"><div><h1>Carro do dia</h1><p>${esc(hojePorExtenso())}</p></div></div>
    ${v ? `<div class="card"><h2>${placa(v.placa)} &nbsp;${esc(v.marca)} ${esc(v.modelo)}</h2>
      <dl class="kv">
        ${v.desde ? `<dt>Com você desde</dt><dd>${fmtData(v.desde, true)}</dd>` : ''}
        <dt>Status</dt><dd>${statusBadge(v.status)}</dd>
        <dt>Ano</dt><dd>${esc(v.ano || '—')}</dd>
        <dt>Cor</dt><dd>${esc(v.cor || '—')}</dd>
        <dt>RENAVAM</dt><dd>${esc(v.renavam || '—')}</dd>
        <dt>Quilometragem</dt><dd>${fmtKm(v.km)}</dd>
      </dl>
      <p class="small muted" style="margin:16px 0 0">O carro pode mudar de um dia para o outro, conforme a escala montada pelo gestor da frota.</p></div>`
      : '<div class="card empty">Nenhum carro foi escalado para você no momento. Fale com o gestor da frota.</div>'}`;
}

// ------------------------------------------------------------------ conta
async function viewConta(main) {
  const u = state.user;
  main.innerHTML = `
    <div class="page-head"><div><h1>Minha conta</h1><p>${esc(PERFIL[u.perfil])}${state.empresa ? ' · ' + esc(state.empresa.nome) : ''} · ${esc(u.email)}</p></div></div>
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
