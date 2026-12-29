const $ = id => document.getElementById(id);
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const msgErro = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const semZip = n => n.replace(/\.zip$/i, '');
const dataHora = d => d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

const ROTULO = {
  em_dia: 'Em dia', atualizacao: 'Atualização', conferir: 'Conferir', sem_zip: 'Sem ZIP do mod', sem_release: 'Sem lançamento',
  indisponivel: 'Sem resposta', repo_nao_encontrado: 'Repositório sumiu', ausente: 'Não instalado', nao_verificado: 'Não verificado',
};
const DICA = {
  conferir: 'Não deu para comparar a versão instalada com o nome do lançamento. Clique em Prévia para ver a versão real.',
  sem_zip: 'O lançamento mais novo não traz o ZIP do mod (ou traz vários e não dá para saber qual é).',
  sem_release: 'O autor não publica lançamentos neste repositório.',
  indisponivel: 'O GitHub não respondeu. Isso não quer dizer que o mod está desatualizado.',
  ausente: 'Está no catálogo, mas o ZIP não está na pasta de mods.',
};
let estado = { catalogo: [], sugestoes: [], auditoria: null, simulacoes: [], ocupado: false };

// ---------- janela, abas, log ----------
document.querySelectorAll('[data-jan]').forEach(b => b.onclick = () => api.janela(b.dataset.jan));
document.querySelectorAll('.aba-btn').forEach(b => b.onclick = () => {
  document.querySelectorAll('.aba-btn').forEach(x => x.classList.toggle('ativa', x === b));
  document.querySelectorAll('.aba').forEach(a => a.classList.toggle('oculto', a.id !== b.dataset.aba));
});
$('logCab').onclick = () => $('log').classList.toggle('aberto');
api.aoLog(({ texto, tipo, hora }) => {
  const li = document.createElement('li'); li.className = tipo;
  li.innerHTML = `<time>${esc(hora)}</time>${esc(texto)}`;
  $('logLista').prepend(li); $('logUltimo').textContent = texto;
  while ($('logLista').children.length > 200) $('logLista').lastChild.remove();
});
function progresso(texto, pct, dir = '') {
  $('progTexto').textContent = texto; $('progDir').textContent = dir;
  $('progBarra').classList.toggle('ocupado', pct === null);
  if (pct !== null) $('progBarra').style.width = pct + '%';
}
api.aoProgresso(p => p.etapa ? progresso(p.etapa, null, p.nome || '') : progresso(p.titulo, Math.round(p.atual / p.total * 100), `${p.atual}/${p.total} · ${semZip(p.nome)}`));
function ocupar(sim) {
  estado.ocupado = sim;
  ['btnVerificar', 'btnTudo', 'btnBackup', 'btnProcurar', 'btnImportar', 'btnAdicionar'].forEach(i => $(i).disabled = sim);
  document.querySelectorAll('.mods [data-acao], .mods [data-voltar]').forEach(b => b.disabled = sim);
}
async function tarefa(f) {
  if (estado.ocupado) return;
  ocupar(true);
  try { await f(); } catch (e) { progresso('Falhou: ' + msgErro(e), 0); }
  finally { ocupar(false); desenhar(); }
}

// ---------- estado de cada mod ----------
// ultima instalacao feita pelo ModUpdate (que nao foi desfeita) e ultima preparacao que ficou esperando
function infoMod(mod) {
  const m = mod.toLowerCase();
  const inst = [...(estado.historico || [])].reverse().find(h => h.mod.toLowerCase() === m && !h.volta);
  const ultimaInst = inst && !inst.desfeitoEm ? inst : null;
  const prep = (estado.simulacoes || []).find(r => r.mod.toLowerCase() === m);
  const esperando = prep && !prep.instalado && !prep.desfeito && prep.modo === 'PREPARACAO' && !prep.automatico ? prep : null;
  return { ultimaInst, prep, esperando };
}
const ESPERA = { conflito: ['Conflito', 's-indisponivel'], codigo: ['Aguardando você', 's-atualizacao'], sem_base: ['Aguardando você', 's-atualizacao'] };

// ---------- desenho ----------
function desenhar() {
  const linhas = new Map(((estado.auditoria && estado.auditoria.linhas) || []).map(l => [l.mod.toLowerCase(), l]));
  const itens = estado.catalogo.map(c => ({ ...c, ...(linhas.get(c.mod.toLowerCase()) || { status: 'nao_verificado', br: [] }), repo: c.repo, beta: c.beta, auto: c.auto }));
  const conta = (...s) => itens.filter(i => s.includes(i.status)).length;
  const verificado = !!estado.auditoria && estado.auditoria.online;
  $('cEmDia').textContent = verificado ? conta('em_dia') : '–';
  $('cAtual').textContent = verificado ? conta('atualizacao') : '–';
  $('cConferir').textContent = verificado ? conta('conferir', 'sem_zip', 'sem_release') : '–';
  $('cFalha').textContent = verificado ? conta('indisponivel', 'repo_nao_encontrado') : '–';
  $('btnTudo').disabled = estado.ocupado || !conta('atualizacao');
  $('btnTudo').textContent = conta('atualizacao') ? `Atualizar tudo (${conta('atualizacao')})` : 'Atualizar tudo';
  $('nCatalogo').textContent = estado.catalogo.length;
  $('nBR').textContent = estado.auditoria ? itens.filter(i => (i.br || []).length).length : '–';
  const lim = estado.limite || {};
  $('nLimite').innerHTML = lim.restante == null ? '–' : `${lim.restante}<small>/${lim.total}</small>`;
  $('ultima').textContent = estado.auditoria ? `Última verificação: ${dataHora(estado.auditoria.feitaEm)} · ${estado.pastaTrabalho}` : `Ainda não verificado · ${estado.pastaTrabalho || ''}`;

  const ordem = ['atualizacao', 'conferir', 'sem_zip', 'indisponivel', 'repo_nao_encontrado', 'sem_release', 'nao_verificado', 'em_dia', 'ausente'];
  itens.forEach(i => Object.assign(i, infoMod(i.mod)));
  const peso = i => i.esperando ? -1 : ordem.indexOf(i.status);
  itens.sort((a, b) => peso(a) - peso(b) || a.mod.toLowerCase().localeCompare(b.mod.toLowerCase()));
  $('listaMods').innerHTML = itens.map(i => {
    const [rotulo, cls] = i.esperando ? ESPERA[i.esperando.categoria] || ESPERA.codigo : [ROTULO[i.status] || i.status, 's-' + i.status];
    const pend = i.ultimaInst ? (estado.pendCount && estado.pendCount[i.mod] != null ? estado.pendCount[i.mod] : i.ultimaInst.pendentes) : 0;
    const chips = [
      i.usandoBeta ? `<button class="chip-beta ligado" data-beta="${esc(i.mod)}" data-para="0" title="Este mod segue pré-lançamentos (beta). Clique para voltar a seguir só os estáveis.">BETA</button>`
        : i.tagBeta ? `<button class="chip-beta" data-beta="${esc(i.mod)}" data-para="1" title="Existe um pré-lançamento mais novo que o estável. Clique para este mod seguir o beta.">beta ${esc(i.tagBeta)}</button>` : '',
      pend ? `<button class="chip-pend" data-pend="${esc(i.mod)}" title="Textos novos que ficaram em inglês na última atualização">${pend} pendente${pend > 1 ? 's' : ''}</button>` : '',
      i.ultimaInst ? `<button class="chip-volta" data-voltar="${esc(i.mod)}" title="Atualizado em ${dataHora(i.ultimaInst.em)}. Clique para voltar à ${esc(i.ultimaInst.de)}.">↶ ${esc(i.ultimaInst.de)}</button>` : '',
      i.auto ? `<button class="chip-auto" data-auto="${esc(i.mod)}" title="Instala sozinho mesmo quando você mudou código (sem conflito). Clique para pedir confirmação.">auto</button>` : '',
    ].join('');
    const acao = i.esperando ? `<button class="btn mini" data-acao="ver" data-mod="${esc(i.mod)}">Ver</button>`
      : i.status === 'atualizacao' ? `<button class="btn mini primario" data-acao="atualizar" data-mod="${esc(i.mod)}" title="Baixa, mantém as suas traduções e instala (com backup)">Atualizar</button>`
      : ['conferir', 'sem_zip'].includes(i.status) ? `<button class="btn mini" data-acao="previa" data-mod="${esc(i.mod)}" title="Prepara a versão nova sem instalar, para você conferir">Prévia</button>` : '<span></span>';
    return `<li>
      <span class="nome"><b title="${esc(i.mod)}"><span class="t">${esc(semZip(i.mod))}</span>${(i.br || []).length ? `<span class="br" title="${esc(i.br.join('\n'))}">PT-BR</span>` : ''}</b>
        <button data-link="${esc(i.repo)}" title="Abrir no GitHub">${esc(i.repo.replace(/^https?:\/\/github\.com\//i, ''))}</button></span>
      <span class="ver" title="${esc(i.erro || '')}"><span class="t">${i.versaoLocal ? `<b>${esc(i.versaoLocal)}</b>` : '—'}${i.tag ? ` → ${esc(i.tag)}${i.dataRelease ? ` · ${new Date(i.dataRelease).toLocaleDateString('pt-BR')}` : ''}` : ''}</span>${chips ? `<span class="chips">${chips}</span>` : ''}</span>
      <button class="pilula ${cls}" ${i.esperando ? `data-acao="ver" data-mod="${esc(i.mod)}"` : 'disabled'} title="${esc(i.esperando ? i.esperando.motivoEspera : (i.erro || DICA[i.status] || ''))}">${rotulo}</button>
      ${acao}
    </li>`;
  }).join('') || `<li class="vazio">O catálogo está vazio.<br>Clique em <b>Procurar mods</b> para o app ler a sua pasta de mods e encontrar os que têm repositório,<br>ou importe um catálogo em CSV na aba <b>Catálogo</b>.</li>`;
  const L = $('listaMods');
  L.querySelectorAll('[data-acao]').forEach(b => b.onclick = () => {
    const mod = b.dataset.mod, a = b.dataset.acao;
    if (a === 'ver') detalhe(infoMod(mod).esperando); else if (a === 'previa') atualizar(mod, false); else atualizar(mod, true);
  });
  L.querySelectorAll('[data-link]').forEach(b => b.onclick = () => api.abrirLink(b.dataset.link));
  L.querySelectorAll('[data-beta]').forEach(b => b.onclick = async () => aplicar(await api.catalogo.beta({ mod: b.dataset.beta, beta: b.dataset.para === '1' })));
  L.querySelectorAll('[data-pend]').forEach(b => b.onclick = () => verPendentes(b.dataset.pend));
  L.querySelectorAll('[data-voltar]').forEach(b => b.onclick = () => voltarVersao(b.dataset.voltar));
  L.querySelectorAll('[data-auto]').forEach(b => b.onclick = async () => aplicar(await api.catalogo.auto({ mod: b.dataset.auto, auto: false })));

  // aba catalogo: itens do catalogo (com remover) e sugestoes (com adicionar)
  const noCat = new Set(estado.catalogo.map(c => c.mod.toLowerCase()));
  const sug = estado.sugestoes.filter(s => !noCat.has(s.mod.toLowerCase()));
  $('nSug').textContent = sug.length ? `· ${sug.length} sugest${sug.length > 1 ? 'ões' : 'ão'}` : '';
  $('listaSug').innerHTML = sug.map((s, n) => `<li>
      <span class="nome"><b>${esc(semZip(s.mod))}</b><button data-link="${esc(s.repo)}">${esc(s.repo.replace(/^https?:\/\/github\.com\//i, ''))}</button></span>
      <span class="ver">achado em: ${esc(s.evidencia)}</span>
      <button class="btn mini" data-aceitar="${n}">Adicionar</button></li>`).join('')
    + estado.catalogo.map(c => `<li>
      <span class="nome"><b>${esc(semZip(c.mod))}</b><button data-link="${esc(c.repo)}">${esc(c.repo.replace(/^https?:\/\/github\.com\//i, ''))}</button></span>
      <span class="ver">no catálogo · ${esc(c.evidencia || '')}${c.auto ? ' · instala sozinho' : ''}</span>
      <button class="tirar" data-tirar="${esc(c.mod)}" title="Tirar do catálogo (não mexe no mod)">✕</button></li>`).join('');
  $('listaSug').querySelectorAll('[data-link]').forEach(b => b.onclick = () => api.abrirLink(b.dataset.link));
  $('listaSug').querySelectorAll('[data-aceitar]').forEach(b => b.onclick = async () => { const s = sug[+b.dataset.aceitar]; aplicar(await api.catalogo.adicionar({ mod: s.mod, repo: s.repo, evidencia: s.evidencia })); });
  $('listaSug').querySelectorAll('[data-tirar]').forEach(b => b.onclick = async () => aplicar(await api.catalogo.remover(b.dataset.tirar)));

  const situacao = s => s.desfeito ? ['desfeito', 'var(--cinza)'] : s.instalado ? ['instalado', 'var(--verde)'] : s.categoria === 'conflito' ? ['conflito', 'var(--vermelho)']
    : s.modo === 'PREPARACAO' && s.automatico ? ['pronto', 'var(--verde)'] : ['aguardando', 'var(--trigo)'];
  $('listaSim').innerHTML = estado.simulacoes.slice(0, 30).map((s, n) => { const [txt, cor] = situacao(s); return `<li data-sim="${n}">
      <b><i class="ponto" style="--c:${cor}"></i>${esc(semZip(s.mod))}</b>
      <small>${esc(s.version_local)} → ${esc(s.version_remota_moddesc)} · ${txt} · ${dataHora(s.feitaEm)}</small></li>`; }).join('') || '<li class="vazio">Nenhuma atualização ainda</li>';
  $('listaSim').querySelectorAll('[data-sim]').forEach(li => li.onclick = () => detalhe(estado.simulacoes[+li.dataset.sim]));
}
function aplicar(d) {
  Object.assign(estado, d);
  if (d.pastaMods) {
    $('nomePasta').textContent = d.pastaMods.pasta.split(/[\\/]/).filter(Boolean).pop() || d.pastaMods.pasta;
    $('caminhoMods').textContent = `${d.pastaMods.pasta} · ${d.pastaMods.origem}`; $('caminhoMods').title = d.pastaMods.pasta;
  }
  if ('admin' in d) { $('seloAdm').classList.toggle('oculto', !d.admin); $('btnAdmin').classList.toggle('oculto', !d.admin); }
  desenhar();
}

// ---------- acoes ----------
$('btnVerificar').onclick = () => tarefa(async () => {
  if (!estado.catalogo.length) return progresso('O catálogo está vazio: clique em Procurar mods primeiro', 0);
  progresso('Consultando o GitHub…', null);
  aplicar(await api.auditar());
  const l = estado.auditoria.linhas, n = s => l.filter(x => x.status === s).length;
  progresso(`Verificado: ${n('atualizacao')} com atualização · ${n('em_dia')} em dia · ${n('indisponivel')} sem resposta`, 100);
});
$('btnTudo').onclick = () => tarefa(async () => {
  progresso('Atualizando…', null);
  const r = await api.atualizarTudo(); aplicar(r);
  const z = r.resumo, partes = [`${z.instalados.length} atualizado(s)`];
  if (z.aguardando.length) partes.push(`${z.aguardando.length} aguardando você`);
  if (z.conflitos.length) partes.push(`${z.conflitos.length} com conflito`);
  if (z.falhas.length) partes.push(`${z.falhas.length} com falha (veja o registro)`);
  progresso(partes.join(' · '), 100);
});
$('btnBackup').onclick = () => tarefa(async () => {
  progresso('Copiando as traduções PT-BR…', null);
  const r = await api.backup();
  const fora = r.falhas.length ? ` · ATENÇÃO: ${r.falhas.length} mod(s) ficaram fora (veja o registro)` : '';
  progresso(`Backup feito: ${r.arquivos} arquivo(s) de ${r.mods} mod(s)${fora}`, 100, r.pasta);
});
$('btnProcurar').onclick = () => tarefa(async () => {
  progresso('Lendo os mods da pasta…', null);
  const r = await api.catalogo.procurar();
  aplicar(r);
  progresso(`${r.zips} mods lidos: ${r.novos} entraram no catálogo, ${r.sugestoes.length} sugest${r.sugestoes.length === 1 ? 'ão' : 'ões'} para conferir`, 100);
});
$('btnImportar').onclick = () => tarefa(async () => { const r = await api.catalogo.importar(); if (r) { aplicar(r); progresso(`${r.novos} mod(s) importado(s) para o catálogo`, 100); } });
$('btnAdicionar').onclick = async () => {
  const mod = $('novoMod').value.trim(), repo = $('novoRepo').value.trim();
  if (!/\.zip$/i.test(mod) || !/^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(repo)) return progresso('Informe o nome do ZIP do mod e o endereço do repositório (https://github.com/autor/repositorio)', 0);
  aplicar(await api.catalogo.adicionar({ mod, repo, evidencia: 'manual' })); $('novoMod').value = $('novoRepo').value = '';
};
$('btnTrabalho').onclick = $('ultima').onclick = () => api.abrirPasta();

// instalar = true: prepara e instala se nao precisar de voce; false: so prepara (previa)
async function atualizar(mod, instalar) {
  await tarefa(async () => {
    progresso(instalar ? 'Preparando a atualização…' : 'Preparando a prévia…', null, semZip(mod));
    const r = instalar ? await api.atualizar(mod) : await api.simular(mod);
    aplicar(r);
    const rel = r.relatorio;
    if (r.instalado) progresso(`${semZip(mod)} atualizado: ${rel.version_local} → ${rel.version_remota_moddesc}${rel.traducoes_pendentes_total ? ` · ${rel.traducoes_pendentes_total} texto(s) pendente(s)` : ''}`, 100);
    else { progresso(instalar ? `${semZip(mod)}: aguardando você` : `Prévia pronta: ${semZip(mod)}`, 100); detalhe(rel); }
  });
}
async function voltarVersao(mod) {
  const reg = infoMod(mod).ultimaInst;
  if (!reg || !confirm(`Voltar ${semZip(mod)} para a versão ${reg.de}?\n\nA versão ${reg.para} também fica guardada em backup.`)) return;
  await tarefa(async () => { aplicar(await api.voltar(mod)); progresso(`${semZip(mod)} voltou para a versão ${reg.de}`, 100); });
}

// ---------- detalhe da atualizacao ----------
const CATEGORIA = {
  nenhuma: 'Você não mudou nada neste mod. Fica a versão do autor.',
  traducao: 'Você só mudou a tradução. As suas traduções foram mantidas; os textos novos ficaram em inglês, pendentes.',
  codigo: 'Você mudou código, modelos ou texturas. A mescla não teve conflito, mas precisa da sua confirmação.',
  sem_base: 'Não achei no GitHub a versão oficial que você tem. Por isso não dá para saber se você mudou código: só as traduções foram mantidas.',
  conflito: 'Você e o autor mexeram no mesmo lugar. O mod fica na versão atual, a não ser que você clique em Substituir mesmo assim: nos arquivos em conflito fica a versão do autor, e as suas traduções e as outras edições continuam.',
};
function detalhe(s) {
  if (!s) return;
  const e = s.suas_edicoes, nEd = e ? e.alterados.length + e.adicionados.length + e.removidos.length : null;
  const conf = s.conflitos_de_edicao || [], pend = s.traducoes_pendentes_total ?? (s.traducoes_faltando || []).reduce((t, f) => t + f.total, 0);
  const trad = s.traducoes || [], mantidosTrad = trad.reduce((t, x) => t + (x.mantidos || 0), 0);
  $('detMod').textContent = semZip(s.mod);
  $('detVer').innerHTML = `${esc(s.version_local || '?')} → <b>${esc(s.version_remota_moddesc)}</b> · ${s.pre_lancamento ? 'pré-lançamento (beta)' : 'lançamento'} ${esc(s.release_tag)} · ${dataHora(s.feitaEm)}`;
  const st = s.desfeito ? ['Desfeito', 's-sem_release'] : s.instalado ? ['Instalado', 's-em_dia'] : s.categoria === 'conflito' ? ['Conflito', 's-indisponivel']
    : s.automatico ? ['Pronto', 's-em_dia'] : ['Aguardando você', 's-atualizacao'];
  $('detStatus').className = 'pilula ' + st[1]; $('detStatus').textContent = st[0];
  const antigo = s.modo !== 'PREPARACAO';
  const base = s.base_oficial ? ` Comparado com a versão oficial <b>${esc(s.base_oficial)}</b>.` : '';
  $('detNota').className = 'det-nota' + (s.categoria === 'conflito' || s.categoria === 'sem_base' ? ' ruim' : '');
  $('detNota').innerHTML = antigo ? 'Simulação feita por uma versão antiga do ModUpdate. Clique em Atualizar no mod para preparar de novo.'
    : esc(CATEGORIA[s.categoria] || '') + base + (s.instalado ? ` Instalado em ${dataHora(s.instalado.em)}; o ZIP anterior está em backup.` : s.motivoEspera && !s.automatico && s.categoria !== 'conflito' ? ' ' + esc(s.motivoEspera) : '');
  const cel = (n, t, c = '') => `<div><dd style="${c ? `--c:var(--${c})` : ''}">${n}</dd><dt>${t}</dt></div>`;
  $('detGrade').innerHTML = cel(nEd === null ? '?' : nEd, 'Edições suas')
    + cel(mantidosTrad, 'Textos seus mantidos', 'verde')
    + cel(conf.length, 'Conflitos', conf.length ? 'vermelho' : '')
    + cel(pend, 'Textos pendentes', pend ? 'trigo' : '');
  const sec = (titulo, lista, aberto = false) => lista && lista.length ? `<details class="det-sec" ${aberto ? 'open' : ''}><summary>${titulo} <b>${lista.length}</b></summary><ul>${lista.map(i => `<li>${i}</li>`).join('')}</ul></details>` : '';
  const lado = (rotulo, cls, l) => `<div class="lado ${cls}"><span>${rotulo}</span><pre>${l.length ? l.map(esc).join('\n') : '<i>(nada: trecho removido ou inexistente)</i>'}</pre></div>`;
  const blocos = c => !c.blocos ? '' : c.blocos.map((b, i) => `<div class="bloco"><small>Bloco ${i + 1} de ${c.totalBlocos}</small>
      ${lado(`Original · linha ${b.linhaOriginal}`, 'orig', b.original)}${lado(`Você · linha ${b.linhaSua} do seu arquivo`, 'seu', b.seu)}${lado(`Autor · linha ${b.linhaAutor} da versão nova`, 'autor', b.autor)}</div>`).join('')
    + (c.totalBlocos > c.blocos.length ? `<small>Mostrando ${c.blocos.length} de ${c.totalBlocos} blocos; o resto está no conflitos.txt da pasta.</small>` : '');
  const secConf = (titulo, lista) => lista.length ? `<details class="det-sec" open><summary>${titulo} <b>${lista.length}</b></summary>${lista.map(c =>
    `<details class="conf" ${lista.length === 1 ? 'open' : ''}><summary><code>${esc(c.arquivo)}</code> <small>— ${esc(c.motivo)}${c.totalBlocos ? ` · ${c.totalBlocos} bloco(s)` : ''}</small></summary>${blocos(c)}</details>`).join('')}</details>` : '';
  const pendLista = trad.flatMap(t => (t.pendentes || []).map(p => `${esc(p.chave)} <small>— “${esc(p.ingles)}” · ${esc(t.destino)}</small>`));
  $('detSecoes').innerHTML = [
    secConf(s.instalado ? 'Conflitos: ficou a versão do autor; a sua está na pasta suas_versoes' : 'Conflitos: se você substituir, fica a versão do autor; a sua está na pasta suas_versoes', conf),
    sec('Textos novos que ficaram em inglês (pendentes)', pendLista, !conf.length),
    sec('O autor mudou o texto em inglês: ficou a sua tradução, confira', trad.flatMap(t => (t.inglesMudou || []).map(x => `${esc(x.chave)} <small>— “${esc(x.antes)}” → “${esc(x.agora)}”</small>`))),
    sec('Arquivos de tradução', trad.map(t => `${esc(t.destino)} <small>— ${t.mantidos} seus · ${t.doAutor} do autor · ${(t.totalPendentes ?? t.pendentes.length)} pendentes${t.removidos.length ? ` · ${t.removidos.length} removidos pelo autor` : ''}${t.aviso ? ' · ' + esc(t.aviso) : ''}</small>`)),
    sec('Tradução do modDesc.xml (título, descrição)', ((s.traducao_moddesc || {}).aplicados || []).map(esc)),
    sec('Edições de código juntadas automaticamente: teste no jogo', (s.edicoes_mescladas || []).map(esc), true),
    sec('Edições suas mantidas como estavam', (s.edicoes_mantidas || []).map(esc)),
    sec('Arquivos novos na versão do autor', ((s.comparacao_release || {}).novos || []).map(esc)),
    sec('Arquivos alterados pelo autor', ((s.comparacao_release || {}).alterados || []).map(esc)),
    sec('Arquivos removidos na versão do autor', ((s.comparacao_release || {}).removidos || []).map(esc)),
  ].join('');
  // acoes do detalhe
  const podeInstalar = !antigo && !s.instalado && !s.desfeito;
  const lembrar = podeInstalar && !s.automatico && ['codigo', 'sem_base'].includes(s.categoria);
  $('detLembrarLinha').classList.toggle('oculto', !lembrar); $('detLembrar').checked = false;
  $('detInstalar').classList.toggle('oculto', !podeInstalar);
  const ehConflito = s.categoria === 'conflito';
  $('detInstalar').textContent = s.automatico ? 'Instalar' : ehConflito ? 'Substituir mesmo assim' : 'Instalar mesmo assim';
  $('detInstalar').classList.toggle('perigo-cheio', ehConflito);
  $('detInstalar').onclick = async () => {
    if (ehConflito && !confirm(`Substituir ${semZip(s.mod)} pela versão ${s.version_remota_moddesc} mesmo com conflito?\n\nNestes ${conf.length} arquivo(s) fica a versão do autor:\n${conf.slice(0, 8).map(c => '  · ' + c.arquivo).join('\n')}${conf.length > 8 ? '\n  · …' : ''}\n\nAs suas traduções e as edições sem conflito continuam. A sua versão desses arquivos fica no backup e na pasta suas_versoes. Voltar versão desfaz tudo.`)) return;
    $('dlgSim').close();
    await tarefa(async () => {
      progresso('Instalando (backup do ZIP atual primeiro)…', null, semZip(s.mod));
      const r = await api.instalar({ pasta: s.pasta, lembrar: $('detLembrar').checked }); aplicar(r);
      progresso(`${semZip(s.mod)} atualizado: ${r.instalado.de} → ${r.instalado.para}`, 100);
    });
  };
  const inst = infoMod(s.mod).ultimaInst, ehEsta = s.instalado && inst && inst.pasta === s.pasta;
  $('detVoltar').classList.toggle('oculto', !ehEsta);
  $('detVoltar').onclick = () => { $('dlgSim').close(); voltarVersao(s.mod); };
  $('detPasta').onclick = () => api.abrirPasta(s.pasta);
  if (!$('dlgSim').open) $('dlgSim').showModal();
}
$('detFechar').onclick = () => $('dlgSim').close();

// ---------- textos pendentes ----------
async function verPendentes(mod) {
  $('pendTitulo').textContent = `Textos pendentes · ${semZip(mod)}`;
  $('pendLista').innerHTML = '<li><small>Conferindo o mod instalado…</small></li>';
  if (!$('dlgPend').open) $('dlgPend').showModal();
  try {
    const r = await api.pendentes(mod);
    estado.pendCount = { ...(estado.pendCount || {}), [mod]: r.total }; desenhar();
    $('pendInfo').textContent = r.total ? `${r.total} texto(s) continuam em inglês no mod instalado. Traduza no arquivo indicado; a contagem diminui quando você abrir esta lista de novo.` : 'Nenhum texto pendente: tudo traduzido.';
    $('pendLista').innerHTML = r.lista.slice(0, 400).map(p => `<li><code>${esc(p.chave)}</code> <small>— “${esc(p.ingles)}” · ${esc(p.arquivo)}</small></li>`).join('')
      + (r.total > 400 ? `<li><small>… e mais ${r.total - 400}. A lista completa está no arquivo.</small></li>` : '');
    $('pendArquivo').onclick = () => api.abrirArquivo(r.arquivoTxt);
    $('pendArquivo').disabled = !r.arquivoTxt;
  } catch (e) { $('pendInfo').textContent = msgErro(e); $('pendLista').innerHTML = ''; }
}
$('pendFechar').onclick = () => $('dlgPend').close();

// ---------- configuracoes ----------
$('btnConfig').onclick = async () => {
  const d = await api.lerConfig();
  $('cfgMods').value = d.cfg.pastaMods || ''; $('cfgTrab').value = d.cfg.pastaTrabalho || '';
  $('cfgModsInfo').textContent = `Em uso: ${d.pastaMods.pasta} (${d.pastaMods.origem})`;
  $('cfgToken').value = ''; $('cfgToken').placeholder = d.temToken ? 'Token salvo (cole outro para trocar)' : 'github_pat_…';
  $('cfgTokenTirar').classList.toggle('oculto', !d.temToken);
  $('admDesligado').classList.toggle('oculto', d.admin); $('admLigado').classList.toggle('oculto', !d.admin);
  $('cfgErro').textContent = $('admErro').textContent = '';
  $('dlgConfig').showModal();
};
$('cfgModsBtn').onclick = async () => { const p = await api.escolherPasta(); if (p) $('cfgMods').value = p; };
$('cfgTrabBtn').onclick = async () => { const p = await api.escolherPasta(); if (p) $('cfgTrab').value = p; };
$('cfgTokenTirar').onclick = async () => { await api.tokenGithub(''); $('cfgTokenTirar').classList.add('oculto'); $('cfgToken').placeholder = 'github_pat_…'; };
$('cfgSalvar').onclick = async () => {
  try {
    if ($('cfgToken').value.trim()) await api.tokenGithub($('cfgToken').value.trim());
    aplicar(await api.salvarConfig({ pastaMods: $('cfgMods').value.trim(), pastaTrabalho: $('cfgTrab').value.trim() }));
    $('dlgConfig').close();
  } catch (e) { $('cfgErro').textContent = msgErro(e); }
};
$('admAtivar').onclick = async () => {
  try { await api.admin.entrar($('admChave').value); $('admChave').value = ''; aplicar({ admin: true }); $('admDesligado').classList.add('oculto'); $('admLigado').classList.remove('oculto'); $('admErro').textContent = ''; }
  catch (e) { $('admErro').textContent = msgErro(e); }
};
$('admDesativar').onclick = async () => { await api.admin.sair(); aplicar({ admin: false }); $('admDesligado').classList.remove('oculto'); $('admLigado').classList.add('oculto'); };

// ---------- painel adm: versoes do app ----------
const stVer = (t, c = '') => { $('verProducao').className = 's-info ' + c; $('verProducao').textContent = t; };
async function carregarVersoes() {
  stVer('Carregando…'); $('verLista').innerHTML = '';
  try {
    const { producao: p, lancamentos } = await api.admin.versoes();
    stVer(p.atual ? `Versão oficial: v${p.atual}${p.anteriores.length ? ` · anterior: v${p.anteriores[0]}` : ''}` : 'Nenhuma versão promovida ainda', p.atual ? 'ok' : '');
    $('verVoltar').disabled = !p.anteriores.length;
    $('verLista').innerHTML = lancamentos.slice(0, 8).map(l => `<li><span><b>v${esc(l.versao)}</b> <small>${l.teste ? 'teste' : 'estável'} · ${l.data ? new Date(l.data).toLocaleDateString('pt-BR') : ''}</small></span>
      ${l.versao === p.atual ? '<small class="ok-txt">oficial</small>' : l.pronta ? `<button type="button" class="btn mini" data-promover="${esc(l.tag)}">Promover</button>` : '<small>sem instalador</small>'}</li>`).join('') || '<li><small>Nenhum lançamento no GitHub</small></li>';
    $('verLista').querySelectorAll('[data-promover]').forEach(b => b.onclick = async () => {
      if (!confirm(`Promover ${b.dataset.promover} para versão oficial?\n\nO servidor baixa o instalador do GitHub, confere o hash e passa a entregar essa versão.`)) return;
      b.disabled = true; b.textContent = 'Baixando…';
      try { await api.admin.promover(b.dataset.promover); await carregarVersoes(); } catch (e) { stVer('Falha ao promover: ' + msgErro(e), 'erro'); b.disabled = false; b.textContent = 'Promover'; }
    });
  } catch (e) { stVer('Não foi possível listar: ' + msgErro(e), 'erro'); }
}
$('btnAdmin').onclick = () => { $('dlgAdmin').showModal(); carregarVersoes(); };
$('admFechar').onclick = () => $('dlgAdmin').close();
$('verVoltar').onclick = async () => {
  if (!confirm('Voltar a versão oficial para a anterior?')) return;
  try { await api.admin.voltar(); await carregarVersoes(); } catch (e) { stVer('Falha: ' + msgErro(e), 'erro'); }
};

// ---------- atualizacao do proprio app ----------
api.aoAtualizacao(d => {
  $('aviso').classList.remove('oculto');
  if (d.fase === 'baixando') { $('avisoTexto').textContent = `Baixando nova versão do ModUpdate… ${d.pct}%`; $('avisoBtn').classList.add('oculto'); }
  else { $('avisoTexto').textContent = `Nova versão ${d.versao}${d.teste ? ' (teste)' : ''} pronta`; $('avisoBtn').classList.remove('oculto'); }
});
$('avisoBtn').onclick = () => api.reiniciar();

(async () => {
  const d = await api.iniciar();
  $('versao').textContent = `v${d.versao}${d.admin ? ' · canal teste' : ''}`;
  $('listaZips').innerHTML = (d.zips || []).map(z => `<option value="${esc(z)}">`).join('');
  aplicar(d);
})();
