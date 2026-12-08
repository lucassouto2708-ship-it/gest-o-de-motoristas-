'use strict';
// ------------------------------------------------------------------ estado e utilidades
const state = { token: localStorage.getItem('token'), user: null };
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PERFIL = { master: 'Master', gestor: 'Gestor de frota', motorista: 'Motorista' };
const STATUS = { ativo: 'Ativo', manutencao: 'Em manutenção', inativo: 'Inativo' };

function fmtData(s, comHora = false) {
  if (!s) return '—';
  const d = new Date(s.length <= 10 ? s + 'T00:00:00' : s.replace(' ', 'T') + 'Z');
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

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.token) { logout(); throw new Error(data.erro || 'Sessão expirada'); }
  if (!res.ok) throw new Error(data.erro || 'Erro ' + res.status);
  return data;
}

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4000);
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
  `<select name="${name}" ${attrs}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

// ------------------------------------------------------------------ auth
function renderLogin() {
  $('#app').innerHTML = `
    <div class="login-wrap">
      <form class="login-card" id="login">
        <h1>🚚 Gestão de Frotas</h1>
        <p>Entre com sua conta para continuar</p>
        <div class="error" hidden></div>
        ${field('E-mail', input('email', '', 'type="email" autocomplete="username" required'))}
        ${field('Senha', input('senha', '', 'type="password" autocomplete="current-password" required'))}
        <button class="btn btn-primary" style="width:100%;padding:10px">Entrar</button>
      </form>
    </div>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target; const err = $('.error', f);
    try {
      const { token, usuario } = await api('/auth/login', { method: 'POST', body: Object.fromEntries(new FormData(f)) });
      state.token = token; state.user = usuario; localStorage.setItem('token', token);
      location.hash = usuario.perfil === 'motorista' ? '#/meu-veiculo' : '#/painel';
      render();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
}
function logout() {
  state.token = null; state.user = null; localStorage.removeItem('token');
  $('#modal-root').innerHTML = ''; location.hash = ''; renderLogin();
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

async function render() {
  if (!state.token) return renderLogin();
  if (!state.user) {
    try { state.user = await api('/me'); } catch { return logout(); }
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
    $('#sair').onclick = logout;
  }
  $('.nav').innerHTML = allowed.map(([k, r]) => `<a href="#/${k}" class="${k === key ? 'active' : ''}">${r.label}</a>`).join('');
  $('.me strong').textContent = u.nome;
  $('.me .perfil').textContent = PERFIL[u.perfil];
  const main = $('#main');
  try { await ROUTES[key].view(main); }
  catch (e) { main.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', render);

// ------------------------------------------------------------------ painel
async function viewPainel(main) {
  const p = await api('/painel');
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
        ${p.ultimas_acoes.length ? `<ul class="list-plain">${p.ultimas_acoes.map((a) => `<li><strong>${esc(a.usuario_nome || '—')}</strong> ${esc(a.acao)}<div class="muted small">${fmtData(a.criado_em, true)}</div></li>`).join('')}</ul>` : '<div class="muted">Nada ainda.</div>'}
        <div style="margin-top:10px"><a href="#/auditoria">Ver auditoria completa →</a></div></div>` : ''}
    </div>`;
  $('#novo').onclick = () => formVeiculo();
}

// ------------------------------------------------------------------ veículos
async function viewVeiculos(main) {
  const isMaster = state.user.perfil === 'master';
  const filtroGestor = sessionStorage.getItem('filtroGestor') || '';
  const [veiculos, gestores] = await Promise.all([
    api('/veiculos' + (isMaster && filtroGestor ? '?gestor_id=' + filtroGestor : '')),
    isMaster ? api('/usuarios?perfil=gestor') : Promise.resolve([]),
  ]);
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
    const q = e.target.value.toLowerCase();
    main.querySelectorAll('tbody tr[data-busca]').forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(q)));
  };
  if ($('#fg')) $('#fg').onchange = (e) => { sessionStorage.setItem('filtroGestor', e.target.value); render(); };
  main.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => {
    const v = veiculos.find((x) => x.id === Number(b.dataset.id));
    ({ motorista: formTrocarMotorista, hist: verHistorico, edit: formVeiculo, del: removerVeiculo })[b.dataset.act](v);
  }));
}

// Motoristas disponíveis (sem veículo) de um gestor; inclui o atual do veículo, se houver.
async function opcoesMotorista(gestorId, veiculo) {
  const q = state.user.perfil === 'master' ? `?perfil=motorista&gestor_id=${gestorId}` : '';
  const lista = await api('/usuarios' + q);
  return lista.filter((m) => !m.veiculo || (veiculo && m.veiculo.id === veiculo.id));
}
const motoristaOptions = (lista, atual) =>
  [['', lista.length ? 'Selecione o motorista…' : 'Nenhum motorista disponível'], ...lista.map((m) => [m.id, m.nome + (m.cnh ? ` (CNH ${m.cnh_categoria || ''})` : '')])];

async function formVeiculo(v = null) {
  const isMaster = state.user.perfil === 'master';
  const gestores = isMaster ? await api('/usuarios?perfil=gestor') : [];
  if (isMaster && !gestores.length) return toast('Cadastre um gestor de frota primeiro.', true);
  const gestorInicial = v ? v.gestor_id : (isMaster ? gestores[0].id : state.user.id);
  const motoristas = await opcoesMotorista(gestorInicial, v);
  if (!v && !motoristas.length) {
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
        ${field('Motorista responsável', select('motorista_id', motoristaOptions(motoristas), '', 'id="sel-motorista"'), { req: true, hint: 'Somente motoristas da equipe do gestor que ainda não têm veículo.' })}
      </div>`,
    onSubmit: async (d) => {
      if (v) {
        if (!(isMaster && Number(d.gestor_id) !== v.gestor_id)) delete d.motorista_id;
        await api('/veiculos/' + v.id, { method: 'PUT', body: d });
        return 'Veículo atualizado';
      }
      await api('/veiculos', { method: 'POST', body: d });
      return 'Veículo cadastrado';
    },
  });
  const selG = $('#sel-gestor', form);
  if (selG) selG.onchange = async () => {
    const lista = await opcoesMotorista(selG.value, v);
    $('#sel-motorista', form).innerHTML = motoristaOptions(lista).map(([val, l]) => `<option value="${esc(val)}">${esc(l)}</option>`).join('');
    // Na edição, o campo só aparece quando o veículo muda de gestor (precisa de novo responsável)
    if (v) $('#campo-motorista', form).hidden = Number(selG.value) === v.gestor_id;
  };
}

async function formTrocarMotorista(v) {
  const lista = (await opcoesMotorista(v.gestor_id, null)).filter((m) => m.id !== v.motorista_id);
  if (!lista.length) return toast('Não há outro motorista disponível nesta equipe. Cadastre um novo motorista primeiro.', true);
  modal({
    title: `Motorista responsável — ${v.placa}`,
    body: `
      <p>Responsável atual: <strong>${esc(v.motorista_nome || 'nenhum')}</strong></p>
      ${field('Novo motorista responsável', select('motorista_id', motoristaOptions(lista)), { req: true })}
      ${field('Observação', '<textarea name="observacao" rows="2" maxlength="300" placeholder="Motivo da troca (opcional)"></textarea>')}`,
    submitLabel: 'Designar',
    onSubmit: async (d) => { await api(`/veiculos/${v.id}/motorista`, { method: 'PUT', body: d }); return 'Motorista designado'; },
  });
}

async function verHistorico(v) {
  const h = await api(`/veiculos/${v.id}/historico`);
  modal({
    title: `Histórico de responsáveis — ${v.placa}`, wide: true,
    body: h.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Motorista</th><th>Início</th><th>Fim</th><th>Designado por</th><th>Obs.</th></tr></thead>
      <tbody>${h.map((a) => `<tr><td>${esc(a.motorista_nome)}</td><td>${fmtData(a.inicio, true)}</td>
        <td>${a.fim ? fmtData(a.fim, true) : '<span class="badge b-ativo">Atual</span>'}</td>
        <td>${esc(a.atribuido_por_nome)}</td><td class="muted">${esc(a.observacao || '')}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty">Sem histórico.</div>',
  });
}

function removerVeiculo(v) {
  modal({
    title: `Remover ${v.placa} da frota`,
    body: `<p>O veículo <strong>${esc(v.marca)} ${esc(v.modelo)}</strong> sairá da frota e ${esc(v.motorista_nome || 'o motorista')} deixará de ser responsável por ele. O histórico continua guardado.</p>
      ${field('Motivo', '<textarea name="motivo" rows="2" maxlength="300" placeholder="Venda, sinistro, fim de contrato…"></textarea>')}`,
    submitLabel: 'Remover', danger: true,
    onSubmit: async (d) => { await api('/veiculos/' + v.id, { method: 'DELETE', body: d }); return 'Veículo removido da frota'; },
  });
}

async function viewRemovidos(main) {
  const lista = await api('/veiculos/removidos');
  const isMaster = state.user.perfil === 'master';
  main.innerHTML = `
    <div class="page-head"><div><h1>Veículos removidos</h1><p>Veículos que já saíram da frota</p></div></div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Placa</th><th>Veículo</th>${isMaster ? '<th>Gestor</th>' : ''}<th>Removido em</th><th>Por</th><th>Motivo</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((v) => `<tr><td>${placa(v.placa)}</td><td>${esc(v.marca)} ${esc(v.modelo)}</td>
        ${isMaster ? `<td>${esc(v.gestor_nome)}</td>` : ''}<td>${fmtData(v.removido_em, true)}</td><td>${esc(v.removido_por_nome)}</td>
        <td class="muted">${esc(v.motivo_remocao || '')}</td><td class="actions"><button class="btn btn-sm" data-id="${v.id}">Histórico</button></td></tr>`).join('')
        : '<tr><td colspan="7" class="empty">Nenhum veículo removido.</td></tr>'}</tbody></table></div></div>`;
  main.querySelectorAll('[data-id]').forEach((b) => (b.onclick = () => verHistorico(lista.find((v) => v.id === Number(b.dataset.id)))));
}

// ------------------------------------------------------------------ usuários
async function viewGestores(main) {
  const mostrarInativos = sessionStorage.getItem('inativosG') === '1';
  const lista = await api('/usuarios?perfil=gestor' + (mostrarInativos ? '&inativos=1' : ''));
  main.innerHTML = `
    <div class="page-head"><div><h1>Gestores de frota</h1><p>Quem cadastra veículos e designa motoristas</p></div>
      <button class="btn btn-primary" id="novo">+ Cadastrar gestor</button></div>
    <div class="card">
      <div class="toolbar"><label><input type="checkbox" id="inat" style="width:auto" ${mostrarInativos ? 'checked' : ''}> Mostrar desativados</label></div>
      <div class="table-wrap"><table>
      <thead><tr><th>Nome</th><th>E-mail</th><th>Telefone</th><th>Veículos</th><th>Motoristas</th><th></th></tr></thead>
      <tbody>${lista.length ? lista.map((g) => `<tr>
        <td><strong>${esc(g.nome)}</strong> ${g.ativo ? '' : '<span class="badge b-off">Desativado</span>'}</td>
        <td>${esc(g.email)}</td><td>${esc(g.telefone || '—')}</td><td>${g.total_veiculos}</td><td>${g.total_motoristas}</td>
        <td class="actions">${acoesUsuario(g)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">Nenhum gestor cadastrado.</td></tr>'}
      </tbody></table></div></div>`;
  $('#novo').onclick = () => formUsuario('gestor');
  $('#inat').onchange = (e) => { sessionStorage.setItem('inativosG', e.target.checked ? '1' : ''); render(); };
  ligarAcoesUsuario(main, lista);
}

async function viewMotoristas(main) {
  const isMaster = state.user.perfil === 'master';
  const mostrarInativos = sessionStorage.getItem('inativosM') === '1';
  const lista = await api('/usuarios?perfil=motorista' + (mostrarInativos ? '&inativos=1' : ''));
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
      <tbody>${lista.length ? lista.map((m) => `<tr data-busca="${esc((m.nome + ' ' + m.email + ' ' + (m.veiculo?.placa || '')).toLowerCase())}">
        <td><strong>${esc(m.nome)}</strong> ${m.ativo ? '' : '<span class="badge b-off">Desativado</span>'}</td>
        <td>${esc(m.email)}<div class="muted small">${esc(m.telefone || '')}</div></td>
        <td>${esc(m.cnh || '—')} ${m.cnh_categoria ? `<span class="muted">(${esc(m.cnh_categoria)})</span>` : ''}
          <div class="muted small">validade ${fmtData(m.cnh_validade)}${cnhBadge(m.cnh_validade)}</div></td>
        ${isMaster ? `<td>${esc(m.gestor_nome || '—')}</td>` : ''}
        <td>${m.veiculo ? `${placa(m.veiculo.placa)} <span class="muted">${esc(m.veiculo.modelo)}</span>` : '<span class="muted">Sem veículo</span>'}</td>
        <td class="actions">${acoesUsuario(m)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">Nenhum motorista cadastrado.</td></tr>'}
      </tbody></table></div></div>`;
  $('#novo').onclick = () => formUsuario('motorista');
  $('#inat').onchange = (e) => { sessionStorage.setItem('inativosM', e.target.checked ? '1' : ''); render(); };
  $('#busca').oninput = (e) => {
    const q = e.target.value.toLowerCase();
    main.querySelectorAll('tbody tr[data-busca]').forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(q)));
  };
  ligarAcoesUsuario(main, lista);
}

const acoesUsuario = (u) => u.ativo
  ? `<button class="btn btn-sm" data-uact="edit" data-id="${u.id}">Editar</button>
     <button class="btn btn-sm btn-danger" data-uact="off" data-id="${u.id}">Desativar</button>`
  : `<button class="btn btn-sm" data-uact="on" data-id="${u.id}">Reativar</button>`;

function ligarAcoesUsuario(main, lista) {
  main.querySelectorAll('[data-uact]').forEach((b) => (b.onclick = async () => {
    const u = lista.find((x) => x.id === Number(b.dataset.id));
    if (b.dataset.uact === 'edit') return formUsuario(u.perfil, u);
    if (b.dataset.uact === 'off') {
      return modal({
        title: `Desativar ${u.nome}`, danger: true, submitLabel: 'Desativar',
        body: `<p>${esc(u.nome)} não conseguirá mais entrar na plataforma. Você pode reativar depois.</p>`,
        onSubmit: async () => { await api('/usuarios/' + u.id, { method: 'DELETE' }); return 'Usuário desativado'; },
      });
    }
    try { await api(`/usuarios/${u.id}/reativar`, { method: 'POST' }); toast('Usuário reativado'); render(); }
    catch (e) { toast(e.message, true); }
  }));
}

async function formUsuario(perfil, u = null) {
  const isMaster = state.user.perfil === 'master';
  const gestores = isMaster && perfil === 'motorista' ? await api('/usuarios?perfil=gestor') : [];
  if (isMaster && perfil === 'motorista' && !gestores.length) return toast('Cadastre um gestor de frota primeiro.', true);
  const mot = perfil === 'motorista';
  modal({
    title: `${u ? 'Editar' : 'Cadastrar'} ${mot ? 'motorista' : 'gestor de frota'}`,
    body: `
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
        { req: !u, hint: u ? 'Deixe em branco para manter a senha atual.' : 'Mínimo de 6 caracteres. O usuário pode trocar depois em "Minha conta".' })}`,
    onSubmit: async (d) => {
      d.perfil = perfil;
      if (u) { await api('/usuarios/' + u.id, { method: 'PUT', body: d }); return 'Cadastro atualizado'; }
      await api('/usuarios', { method: 'POST', body: d });
      return `${mot ? 'Motorista' : 'Gestor'} cadastrado`;
    },
  });
}

// ------------------------------------------------------------------ auditoria
async function viewAuditoria(main) {
  const lista = await api('/auditoria');
  main.innerHTML = `
    <div class="page-head"><div><h1>Auditoria</h1><p>Tudo o que foi feito na plataforma, por quem e quando</p></div></div>
    <div class="card">
      <div class="toolbar"><input id="busca" placeholder="Filtrar…"><label><input type="checkbox" id="logins" style="width:auto"> Mostrar logins</label></div>
      <div class="table-wrap"><table>
      <thead><tr><th>Quando</th><th>Usuário</th><th>Perfil</th><th>Ação</th></tr></thead>
      <tbody>${lista.map((a) => `<tr data-login="${a.acao === 'login' ? 1 : 0}" data-busca="${esc(((a.usuario_nome || '') + ' ' + a.acao).toLowerCase())}" ${a.acao === 'login' ? 'hidden' : ''}>
        <td class="muted" style="white-space:nowrap">${fmtData(a.criado_em, true)}</td><td>${esc(a.usuario_nome || '—')}</td>
        <td class="muted">${esc(PERFIL[a.usuario_perfil] || '')}</td><td>${esc(a.acao)}</td></tr>`).join('')}</tbody></table></div></div>`;
  const filtrar = () => {
    const q = $('#busca').value.toLowerCase(); const logins = $('#logins').checked;
    main.querySelectorAll('tbody tr').forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(q) || (!logins && tr.dataset.login === '1')));
  };
  $('#busca').oninput = filtrar; $('#logins').onchange = filtrar;
}

// ------------------------------------------------------------------ motorista
async function viewMeuVeiculo(main) {
  const { veiculo: v } = await api('/painel');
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
    try { state.user = await api('/me', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) }); toast('Dados salvos'); render(); }
    catch (ex) { toast(ex.message, true); }
  };
  $('#f-senha').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/me/senha', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) }); e.target.reset(); toast('Senha alterada'); }
    catch (ex) { toast(ex.message, true); }
  };
}

render();
