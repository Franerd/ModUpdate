// As tres operacoes do ModUpdate: auditoria, backup das traducoes PT-BR e simulacao de atualizacao.
// Nenhuma delas grava na pasta de mods: toda escrita passa por mods.destino().
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zip = require('./zip');
const github = require('./github');
const mods = require('./mods');
const { diff3Merge } = require('node-diff3');
const traducao = require('./traducao');
const json = require('./json');

const sha256 = dados => crypto.createHash('sha256').update(dados).digest('hex');
const sha256Arquivo = arq => new Promise((ok, erro) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(arq).on('data', c => h.update(c)).on('error', erro).on('end', () => ok(h.digest('hex')));
});
const gravarJSON = async (arq, d) => json.gravar(arq, d);

// Define o alvo de um mod ja consultado: o lancamento estavel ou, se voce marcou o mod para seguir
// pre-lancamentos (beta), o pre-lancamento mais novo. Nao consulta a rede.
function aplicarCanal(l, beta) {
  if (!('estavel' in l)) return l;
  const alvo = beta && l.pre ? l.pre : l.estavel;
  Object.assign(l, { beta, usandoBeta: beta && !!l.pre, tagBeta: !beta && l.pre ? l.pre.tag : '', tag: '', urlRelease: '', dataRelease: '', asset: '', assetMotivo: '' });
  if (!alvo) { l.status = 'sem_release'; return l; }
  Object.assign(l, { tag: alvo.tag, urlRelease: alvo.url, dataRelease: alvo.data, asset: alvo.asset, assetMotivo: alvo.assetMotivo });
  const cmp = github.comparar(l.versaoLocal, alvo.tag);
  l.status = cmp === null ? 'conferir' : cmp < 0 ? 'atualizacao' : 'em_dia';
  if (!alvo.asset && l.status !== 'em_dia') l.status = 'sem_zip';
  return l;
}

// ---------- auditoria ----------
// status: ausente | indisponivel | repo_nao_encontrado | sem_release | sem_zip | em_dia | atualizacao | conferir | nao_verificado
async function auditar({ pastaMods, pastaTrabalho, catalogo, online = true }, progresso = () => {}) {
  mods.conferirTrava(pastaMods, pastaTrabalho);
  const cache = new Map(), linhas = [];
  let limiteAtingido = null;
  for (let i = 0; i < catalogo.length; i++) {
    const c = catalogo[i], slug = github.slugDe(c.repo);
    progresso({ atual: i + 1, total: catalogo.length, nome: c.mod });
    const local = await mods.infoLocal(pastaMods, c.mod);
    const l = { mod: c.mod, repo: c.repo, slug, evidencia: c.evidencia || '', versaoLocal: local.versao, br: local.br, status: 'nao_verificado', erro: local.erro || '' };
    if (!local.existe) l.status = 'ausente';
    else if (online) {
      if (!cache.has(slug)) {
        let r;
        if (limiteAtingido) r = { erro: limiteAtingido, tipo: 'limite' };
        else try { r = github.separar(await github.releases(slug)); }   // uma consulta por repositorio
        catch (e) { r = { erro: e.message, tipo: e.tipo }; if (e.tipo === 'limite') limiteAtingido = e.message; }
        cache.set(slug, r);
      }
      const r = cache.get(slug);
      if (r.erro) { l.status = r.tipo === 'nao_encontrado' ? 'repo_nao_encontrado' : 'indisponivel'; l.erro = r.erro; }
      else {
        const resumo = rel => { if (!rel) return null; const { asset, motivo } = github.escolherAsset(rel, c.mod); return { tag: rel.tag_name, url: rel.html_url, data: rel.published_at, asset: asset ? asset.name : '', assetMotivo: motivo }; };
        l.estavel = resumo(r.estavel); l.pre = resumo(r.pre);
        aplicarCanal(l, !!c.beta);
      }
    }
    linhas.push(l);
  }
  const resultado = { feitaEm: new Date().toISOString(), online, limite: github.limite(), linhas };
  await fsp.mkdir(pastaTrabalho, { recursive: true });
  await gravarJSON(mods.destino(pastaTrabalho, 'Auditoria_ultima.json'), resultado);
  const col = ['mod', 'repo', 'status', 'versaoLocal', 'tag', 'dataRelease', 'asset', 'assetMotivo', 'tagBeta', 'erro'];
  const csv = [col.join(';'), ...linhas.map(l => col.map(k => `"${String(l[k] ?? '').replace(/"/g, '""')}"`).join(';')), ''].join('\r\n');
  const relatorio = mods.destino(pastaTrabalho, `Auditoria_${mods.carimbo()}.csv`);
  await fsp.writeFile(relatorio, '﻿' + csv, 'utf8');
  return { ...resultado, relatorio };
}

async function ultimaAuditoria(pastaTrabalho) {
  try { const j = JSON.parse(await fsp.readFile(path.join(pastaTrabalho, 'Auditoria_ultima.json'), 'utf8')); return Array.isArray(j.linhas) ? j : null; }
  catch (_) { return null; }
}

// ---------- backup das traducoes PT-BR ----------
async function backupBR({ pastaMods, pastaTrabalho, catalogo }, progresso = () => {}) {
  mods.conferirTrava(pastaMods, pastaTrabalho);
  const pasta = mods.destino(pastaTrabalho, 'Backups_PTBR', mods.carimbo());
  await fsp.mkdir(pasta, { recursive: true });
  const manifesto = [], falhas = [];
  for (let i = 0; i < catalogo.length; i++) {
    const mod = catalogo[i].mod, arq = path.join(pastaMods, mod);
    progresso({ atual: i + 1, total: catalogo.length, nome: mod });
    if (!fs.existsSync(arq)) continue;
    let z;
    try {
      z = await zip.abrir(arq);
      for (const e of z.entradas) {
        const n = e.nome.replace(/\\/g, '/');
        if (!mods.RE_BR.test(n)) continue;
        zip.nomeSeguro(n);
        const dados = await z.ler(e.nome), alvo = mods.destino(pasta, mod, ...n.split('/'));
        await fsp.mkdir(path.dirname(alvo), { recursive: true });
        await fsp.writeFile(alvo, dados);
        manifesto.push({ mod, arquivo: n, sha256: sha256(dados) });
      }
    } catch (e) { falhas.push({ mod, erro: e.message }); }   // fica fora do backup: quem chama precisa avisar
    finally { if (z) z.fechar(); }
  }
  await gravarJSON(path.join(pasta, 'manifest.json'), manifesto);
  return { pasta, arquivos: manifesto.length, mods: new Set(manifesto.map(m => m.mod)).size, falhas };
}

// ---------- simulacao de atualizacao ----------
function diferencas(antigo, novo) {
  const alterados = [], novos = [], removidos = [];
  for (const [n, d] of novo) { if (!antigo.has(n)) novos.push(n); else if (!antigo.get(n).equals(d)) alterados.push(n); }
  for (const n of antigo.keys()) if (!novo.has(n)) removidos.push(n);
  return { alterados: alterados.sort(), novos: novos.sort(), removidos: removidos.sort() };
}
const pegarModDesc = itens => { for (const [n, d] of itens) if (n.toLowerCase() === 'moddesc.xml') return mods.versaoDoModDesc(mods.texto(d)); return ''; };
const EXT_MESCLAVEL = new Set(['.xml', '.lua', '.i3d', '.txt', '.md', '.json', '.cfg', '.ini', '.yml', '.yaml', '.gui']);
const ehTexto = (n, ...bufs) => EXT_MESCLAVEL.has(path.extname(n).toLowerCase()) && bufs.every(b => !b.includes(0));
// Fim de linha (CRLF do Windows x LF) nao conta como edicao: editores trocam isso sozinhos e o arquivo
// inteiro pareceria alterado. A comparacao e a mescla ignoram o fim de linha; o resultado usa o do autor.
const norm = b => b.toString('utf8').replace(/\r\n/g, '\n');
const linhas = b => norm(b).split('\n');
const fimDeLinha = b => b.includes('\r\n') ? '\r\n' : '\n';
const igual = (n, x, y) => x.equals(y) || (ehTexto(n, x, y) && norm(x) === norm(y));

// Junta a sua edicao com a mudanca do autor, linha a linha.
// Devolve { junto } quando da para juntar, ou { blocos } com cada trecho em que os dois mexeram:
// como era no original, como voce deixou e como o autor deixou.
function mesclar(seu, base, novo) {
  const regioes = diff3Merge(linhas(seu), linhas(base), linhas(novo), { excludeFalseConflicts: true });
  const conf = regioes.filter(b => b.conflict).map(b => b.conflict);
  if (!conf.length) return { junto: Buffer.from(regioes.flatMap(b => b.ok).join(fimDeLinha(novo)), 'utf8') };
  const corta = l => l.slice(0, 80).map(x => x.slice(0, 400)).concat(l.length > 80 ? [`… (+${l.length - 80} linhas)`] : []);
  return {
    totalBlocos: conf.length,
    blocos: conf.slice(0, 30).map(c => ({ linhaOriginal: c.oIndex + 1, linhaSua: c.aIndex + 1, linhaAutor: c.bIndex + 1, original: corta(c.o), seu: corta(c.a), autor: corta(c.b) })),
  };
}
// versao em texto dos blocos em conflito, para ler fora do app
function textoDosConflitos(lista) {
  const sec = (t, l) => [`  ${t}`, ...(l.length ? l.map(x => '    ' + x) : ['    (nada: trecho removido ou inexistente)'])];
  return lista.filter(c => c.blocos).flatMap(c => [`=== ${c.arquivo} ===`, c.motivo, '',
    ...c.blocos.flatMap((b, i) => [`--- Bloco ${i + 1} de ${c.totalBlocos} ---`, ...sec(`ORIGINAL (linha ${b.linhaOriginal})`, b.original), ...sec(`VOCÊ (linha ${b.linhaSua} do seu arquivo)`, b.seu), ...sec(`AUTOR (linha ${b.linhaAutor} da versão nova)`, b.autor), '']), '']).join('\r\n');
}

// Procura no GitHub o lancamento oficial da MESMA versao instalada: e a base para saber o que voce editou.
async function buscarBase(lista, mod, versaoLocal, pasta, banco, etapa) {
  for (const r of lista.filter(x => github.comparar(versaoLocal, x.tag_name) === 0)) {
    const { asset } = github.escolherAsset(r, mod);
    if (!asset) continue;
    const arq = path.join(pasta, 'base_oficial.baixando.zip');
    try {
      await github.baixar(asset.browser_download_url, arq, pct => etapa(`Baixando a versão oficial ${r.tag_name}${pct >= 0 ? ` (${pct}%)` : ''}`));
      const { itens } = zip.normalizarRaiz(await zip.lerTudo(arq, 'versão oficial instalada', banco));
      if (github.comparar(versaoLocal, pegarModDesc(itens)) === 0) return { itens, origem: `${r.tag_name} · ${asset.name}` };
    } finally { await fsp.rm(arq, { force: true }); }
  }
  return null;
}

// Baixa (ou recebe) o pacote novo e monta um ZIP de previa em <pastaTrabalho>\Simulacoes preservando o que voce editou.
// Com a base oficial da versao instalada: mescla de tres vias, arquivo por arquivo.
// Sem a base: preserva so as traducoes PT-BR e lista o que mudou para revisao.
// O mod instalado e so lido; o hash dele e conferido antes e depois.
async function simular({ pastaMods, pastaTrabalho, mod, repo, beta = false, pacoteLocal, baseLocal, instalarSozinho = false }, etapa = () => {}) {
  mods.conferirTrava(pastaMods, pastaTrabalho);
  const original = path.join(pastaMods, mod);
  if (!fs.existsSync(original)) throw new Error('Mod instalado não encontrado: ' + mod);
  const slug = github.slugDe(repo);

  etapa('Lendo o mod instalado');
  const hashAntes = await sha256Arquivo(original);
  const { itens: seu } = zip.normalizarRaiz(await zip.lerTudo(original, 'mod instalado'));
  const versaoLocal = pegarModDesc(seu), banco = zip.bancoDe(seu);

  let release = { tag_name: 'PACOTE_LOCAL', html_url: '' }, asset, motivo, lista = [];
  if (pacoteLocal) { asset = { name: path.basename(pacoteLocal), browser_download_url: pacoteLocal }; motivo = 'pacote_local'; }
  else {
    etapa('Consultando o lançamento no GitHub');
    lista = await github.releases(slug);
    const { estavel, pre } = github.separar(lista);
    release = beta && pre ? pre : estavel;
    if (!release) throw new Error(pre ? `O repositório só tem pré-lançamento (${pre.tag_name}). Marque o mod para seguir o beta e simule de novo.` : 'O repositório não tem lançamento (release) publicado');
    ({ asset, motivo } = github.escolherAsset(release, mod));
    if (!asset) throw new Error(motivo === 'sem_asset_zip' ? 'O lançamento não tem ZIP do mod (só código-fonte)' : 'O lançamento tem vários ZIPs e não dá para saber qual é o mod');
  }

  await fsp.mkdir(mods.destino(pastaTrabalho, 'Simulacoes'), { recursive: true });
  let pasta;   // uma pasta nova por simulacao: nunca reaproveita uma existente
  for (let t = Date.now(); ; t += 1000) {
    pasta = mods.destino(pastaTrabalho, 'Simulacoes', `${mod.replace(/\.zip$/i, '')}_${mods.carimbo(new Date(t))}`);
    try { await fsp.mkdir(pasta); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  try { return await montar(); }
  catch (e) { if (!fs.existsSync(path.join(pasta, 'relatorio.json'))) await fsp.rm(pasta, { recursive: true, force: true }); throw e; }   // simulacao que nao terminou nao deixa pasta pela metade

  async function montar() {
  const pacote = path.join(pasta, 'release_original.zip');
  if (pacoteLocal) await fsp.copyFile(pacoteLocal, pacote);
  else await github.baixar(asset.browser_download_url, pacote, pct => etapa(`Baixando ${asset.name}${pct >= 0 ? ` (${pct}%)` : ''}`));

  etapa('Conferindo o pacote novo');
  const { itens: novo, prefixo } = zip.normalizarRaiz(await zip.lerTudo(pacote, 'pacote novo', banco));
  const versaoNova = pegarModDesc(novo);
  if (!versaoNova) throw new Error('O pacote novo não tem versão válida no modDesc.xml');

  // base = versao oficial que voce tem instalada (para separar as suas edicoes das do autor)
  let base = null, baseErro = '';
  etapa('Procurando a versão oficial que você tem instalada');
  try {
    if (baseLocal) base = { itens: zip.normalizarRaiz(await zip.lerTudo(baseLocal, 'base local', banco)).itens, origem: 'arquivo local · ' + path.basename(baseLocal) };
    else if (!pacoteLocal) base = await buscarBase(lista, mod, versaoLocal, pasta, zip.bancoDe(seu, novo), etapa);
  } catch (e) { baseErro = e.message; }

  etapa('Aplicando as suas edições sobre a versão nova');
  const preparado = new Map(novo);
  const r = { suas: { alterados: [], adicionados: [], removidos: [] }, mantidas: [], mescladas: [], conflitos: [], codigo: [], traducoes: [], modDesc: null };
  const guardarSua = async (n, d) => {   // copia da sua versao, para resolver o conflito a mao
    const alvo = mods.destino(pasta, 'suas_versoes', ...n.split('/'));
    await fsp.mkdir(path.dirname(alvo), { recursive: true }); await fsp.writeFile(alvo, d);
  };
  const daBase = n => base ? base.itens.get(n) : undefined;
  const voceMexeu = (n, d) => { const b = daBase(n); return !b || !igual(n, b, d); };

  // 1) traducoes BR: mescla por nome do texto (nunca gera conflito). Vale com ou sem a versao oficial.
  for (const [n, d] of seu) {
    if (!mods.RE_BR.test(n)) continue;
    if (base && !voceMexeu(n, d)) continue;                    // voce nao mexeu: fica o BR novo do autor (se houver)
    if (base) r.suas[daBase(n) ? 'alterados' : 'adicionados'].push(n);
    const pAnt = n.slice(0, -'br.xml'.length), pNovo = prefixoNovo(novo, pAnt);
    if (pNovo === null) {
      const destino = acharChave(preparado, n) || n;
      preparado.set(destino, d);
      r.traducoes.push({ arquivo: n, destino, aviso: 'A versão nova não tem o arquivo em inglês correspondente. Ficou o seu arquivo como estava.', pendentes: [], mantidos: 0, doAutor: 0, removidos: [], seus: [], inglesMudou: [] });
      continue;
    }
    const kBr = acharChave(novo, pNovo + 'br.xml'), kEn = acharChave(novo, pNovo + 'en.xml'), kEnAnt = acharChave(seu, pAnt + 'en.xml');
    const destino = kBr || (pNovo === pAnt ? n : pNovo + 'br.xml');
    const m = traducao.mesclarArquivo({ seu: d, enAntigo: kEnAnt && seu.get(kEnAnt), enNovo: kEn && novo.get(kEn), brAutor: kBr && novo.get(kBr), brBase: daBase(n) });
    preparado.set(destino, m.conteudo);
    r.traducoes.push({ arquivo: n, destino, pendentes: m.pendentes, mantidos: m.mantidos, doAutor: m.doAutor, removidos: m.removidos, seus: m.seus, inglesMudou: m.inglesMudou,
      aviso: m.semModelo ? 'A versão nova não tem este idioma nem o inglês. Ficou o seu arquivo como estava.' : '' });
  }

  // 2) modDesc.xml: se voce so mudou os <br> (traducao embutida), eles vao para o modDesc novo do autor
  const kMd = acharChave(seu, 'modDesc.xml'), kMdNovo = acharChave(novo, 'modDesc.xml');
  let modDescEhCodigo = false;
  if (kMd && kMdNovo) {
    const md = seu.get(kMd), mdBase = daBase(kMd);
    if (!base || !voceMexeu(kMd, md) || traducao.soMudouTraducao(mdBase, md)) {
      if (base && voceMexeu(kMd, md)) r.suas.alterados.push(kMd);
      const m = traducao.mesclarModDesc(md, preparado.get(kMdNovo));
      preparado.set(kMdNovo, m.conteudo);
      r.modDesc = { aplicados: m.aplicados, semLugar: m.semLugar };
    } else modDescEhCodigo = true;
  }

  // 3) os demais arquivos (codigo, modelos, texturas): so da para separar o que e seu com a versao oficial
  if (base) {
    for (const [n, d] of seu) {
      if (mods.RE_BR.test(n) || (n === kMd && !modDescEhCodigo) || !voceMexeu(n, d)) continue;
      const b = daBase(n);
      r.suas[b ? 'alterados' : 'adicionados'].push(n); r.codigo.push(n);
      const nv = novo.get(n);
      if (nv && igual(n, nv, d)) continue;                      // o autor chegou no mesmo resultado
      if (!b) {                                                 // arquivo que voce adicionou
        if (!nv) { preparado.set(n, d); r.mantidas.push(n); }
        else { r.conflitos.push({ arquivo: n, motivo: 'você adicionou este arquivo e a versão nova também traz um com o mesmo nome' }); await guardarSua(n, d); }
      } else if (!nv) { r.conflitos.push({ arquivo: n, motivo: 'você editou, mas o autor removeu este arquivo na versão nova' }); await guardarSua(n, d); }
      else if (igual(n, nv, b)) { preparado.set(n, d); r.mantidas.push(n); }    // so voce mexeu
      else {                                                    // os dois mexeram
        const m = ehTexto(n, d, b, nv) ? mesclar(d, b, nv) : null;
        if (m && m.junto) { preparado.set(n, m.junto); r.mescladas.push(n); }
        else { r.conflitos.push(m ? { arquivo: n, motivo: 'você e o autor mexeram no mesmo trecho', ...m } : { arquivo: n, motivo: 'você e o autor mexeram neste arquivo (não é texto, não dá para juntar)' }); await guardarSua(n, d); }
      }
    }
    for (const [n, b] of base.itens) if (!seu.has(n)) {         // arquivos que voce apagou
      r.suas.removidos.push(n); r.codigo.push(n);
      const nv = novo.get(n);
      if (nv && nv.equals(b)) preparado.delete(n);
      else if (nv) r.conflitos.push({ arquivo: n, motivo: 'você apagou este arquivo, mas o autor o alterou na versão nova (ficou o do autor)' });
    }
  }

  // 4) tipo de edicao e decisao de instalar sozinho
  const nadaEditado = base && !r.suas.alterados.length && !r.suas.adicionados.length && !r.suas.removidos.length;
  const categoria = r.conflitos.length ? 'conflito' : !base ? 'sem_base' : r.codigo.length ? 'codigo' : nadaEditado ? 'nenhuma' : 'traducao';
  const cmpVersao = github.comparar(versaoLocal, versaoNova);
  let motivoEspera = '';
  if (categoria === 'conflito') motivoEspera = `Você e o autor mexeram no mesmo lugar em ${r.conflitos.length} arquivo(s). O mod fica na versão atual, a não ser que você substitua mesmo assim.`;
  else if (cmpVersao !== null && cmpVersao >= 0) motivoEspera = `A versão do lançamento (${versaoNova}) não é mais nova que a sua (${versaoLocal}).`;
  else if (motivo === 'unico_zip_validar_nome') motivoEspera = `O lançamento tem um ZIP com outro nome (${asset.name}). Confira se é este mod.`;
  else if (categoria === 'codigo' && !instalarSozinho) motivoEspera = 'Você mudou código ou modelos neste mod. A mescla não teve conflito, mas precisa da sua confirmação.';
  else if (categoria === 'sem_base' && !instalarSozinho) motivoEspera = 'Não achei no GitHub a versão oficial que você tem, então não dá para saber se você mudou código. Só as traduções serão mantidas.';
  const automatico = !motivoEspera;
  // qualquer atualizacao preparada pode ser instalada com a sua confirmacao; no conflito fica a versao do autor nos arquivos em conflito
  const podeConfirmar = true;

  const comparacaoRelease = diferencas(seu, novo), comparacaoPrevia = diferencas(seu, preparado);
  const pendentes = r.traducoes.flatMap(t => t.pendentes.map(p => ({ arquivo: t.destino, ...p })));

  etapa('Gerando o ZIP da versão nova');
  const previa = path.join(pasta, `${mod.replace(/\.zip$/i, '')}_PREPARADO.zip`);
  await zip.gravar(previa, preparado);
  if (!await zip.conferir(previa, preparado)) throw new Error('Falha na conferência de integridade do ZIP preparado');

  const hashDepois = await sha256Arquivo(original);
  const relatorio = {
    modo: 'PREPARACAO', categoria, automatico, podeConfirmar, motivoEspera, instalarSozinho: !!instalarSozinho,
    status: categoria === 'conflito' ? 'CONFLITO' : automatico ? 'PRONTO_PARA_INSTALAR' : 'AGUARDANDO_VOCE',
    mod, github: slug, feitaEm: new Date().toISOString(),
    original, original_sha256_antes: hashAntes, original_sha256_depois: hashDepois, original_intacto: hashAntes === hashDepois,
    version_local: versaoLocal, release_tag: release.tag_name, release_url: release.html_url || '', pre_lancamento: !!release.prerelease, version_remota_moddesc: versaoNova,
    asset: asset.name, asset_url: asset.browser_download_url, asset_selecao: motivo, prefixo_removido_do_pacote: prefixo,
    base_oficial: base ? base.origem : null, base_erro: baseErro,
    suas_edicoes: base ? r.suas : null, edicoes_de_codigo: r.codigo,
    edicoes_mantidas: r.mantidas.sort(), edicoes_mescladas: r.mescladas.sort(), conflitos_de_edicao: r.conflitos,
    traducoes: r.traducoes.map(t => ({ ...t, totalPendentes: t.pendentes.length, pendentes: t.pendentes.slice(0, 500) })),
    traducoes_brasileiras_preservadas: r.traducoes.map(t => t.destino),
    traducoes_pendentes_total: pendentes.length,
    traducao_moddesc: r.modDesc,
    conflitos_de_traducao: [], traducoes_com_conflito_de_conteudo: [],
    traducoes_faltando: r.traducoes.filter(t => t.pendentes.length).map(t => ({ arquivo: t.destino, total: t.pendentes.length, chaves: t.pendentes.slice(0, 200).map(p => p.chave) })),
    preview: previa, preview_sha256: await sha256Arquivo(previa),
    comparacao_release: comparacaoRelease, comparacao_previa: comparacaoPrevia,
    arquivos_sensiveis_para_revisao: r.conflitos.map(c => c.arquivo),
  };
  await gravarJSON(path.join(pasta, 'relatorio.json'), relatorio);
  await fsp.writeFile(path.join(pasta, 'LEIA_ANTES.txt'), [
    `${mod}: ${versaoLocal} -> ${versaoNova}`, '',
    automatico ? 'Pronto para instalar: o ModUpdate guarda o ZIP atual em backup antes de trocar.' : 'Aguardando você: ' + motivoEspera,
    'A pasta suas_versoes (quando existe) guarda a sua versão dos arquivos em conflito. Se você substituir mesmo assim, nesses arquivos fica a versão do autor.',
    'traducoes_pendentes.txt lista os textos novos que ficaram em inglês.', ''].join('\r\n'), 'utf8');
  const emTexto = textoDosConflitos(r.conflitos);
  if (emTexto) await fsp.writeFile(path.join(pasta, 'conflitos.txt'), '﻿' + emTexto, 'utf8');
  const txtPend = textoPendentes(r.traducoes);
  if (txtPend) await fsp.writeFile(path.join(pasta, 'traducoes_pendentes.txt'), '﻿' + txtPend, 'utf8');
  if (!relatorio.original_intacto) throw new Error('O mod instalado mudou durante a preparação (outro programa mexeu no arquivo). Prepare de novo.');
  return { ...relatorio, pasta };
  }
}

const acharChave = (m, nome) => { const l = nome.toLowerCase(); for (const k of m.keys()) if (k.toLowerCase() === l) return k; return null; };
// Em que lugar a versao nova guarda o par "<prefixo>en.xml" / "<prefixo>br.xml" que corresponde ao seu arquivo BR.
// Primeiro o mesmo lugar; depois o prefixo do <l10n> do modDesc novo; depois o unico arquivo em ingles do pacote.
function prefixoNovo(novo, prefixoAntigo) {
  if (acharChave(novo, prefixoAntigo + 'en.xml') || acharChave(novo, prefixoAntigo + 'br.xml')) return prefixoAntigo;
  const md = acharChave(novo, 'modDesc.xml');
  const pre = md && (/<l10n\b[^>]*\bfilenamePrefix\s*=\s*"([^"]+)"/.exec(mods.texto(novo.get(md))) || [])[1];
  if (pre) for (const sep of ['_', '-']) if (acharChave(novo, pre + sep + 'en.xml')) return pre + sep;
  const ens = [...novo.keys()].filter(k => /(^|\/)(l10n|translation)[_-]en\.xml$/i.test(k));
  return ens.length === 1 ? ens[0].slice(0, -'en.xml'.length) : null;
}
// lista dos textos pendentes, para traduzir fora do app
function textoPendentes(traducoes) {
  const partes = [];
  for (const t of traducoes) {
    if (t.pendentes.length) partes.push(`=== ${t.destino} — ${t.pendentes.length} texto(s) novo(s) em inglês ===`, ...t.pendentes.map(p => `${p.chave} = ${p.ingles}`), '');
    if (t.inglesMudou.length) partes.push(`=== ${t.destino} — o autor mudou o inglês (ficou a sua tradução; confira) ===`, ...t.inglesMudou.map(p => `${p.chave}: "${p.antes}" -> "${p.agora}"`), '');
  }
  return partes.join('\r\n');
}

// ---------- instalacao (com backup) e voltar versao ----------
const ARQ_HIST = pt => path.join(pt, 'Historico_instalacoes.json');
const lerHistorico = async pt => { const h = json.ler(ARQ_HIST(pt), []); return Array.isArray(h) ? h : []; };
const nomeDoMod = mod => { const n = path.basename(String(mod)); if (n !== mod || !/\.zip$/i.test(n)) throw new Error('Nome de mod inválido: ' + mod); return n; };

// Troca um ZIP na pasta de mods: copia para um temporario ao lado e renomeia por cima (a troca nunca fica pela metade).
async function trocar(alvo, origem, hashEsperado) {
  const tmp = alvo + '.modupdate-tmp';
  await fsp.copyFile(origem, tmp);
  if (await sha256Arquivo(tmp) !== hashEsperado) { await fsp.rm(tmp, { force: true }); throw new Error('A cópia não conferiu. Nada foi trocado.'); }
  await fsp.rename(tmp, alvo);
  if (await sha256Arquivo(alvo) !== hashEsperado) throw new Error('O arquivo trocado não conferiu. Use Voltar versão.');
}
async function guardarBackup(pastaTrabalho, alvo, rotulo) {
  const dir = mods.destino(pastaTrabalho, 'Backups_Mods', path.basename(alvo).replace(/\.zip$/i, ''));
  await fsp.mkdir(dir, { recursive: true });
  const bk = path.join(dir, `${mods.carimbo()}_${String(rotulo).replace(/[^\w.-]/g, '_')}.zip`);
  await fsp.copyFile(alvo, bk);
  const hash = await sha256Arquivo(bk);
  if (hash !== await sha256Arquivo(alvo)) throw new Error('Falha ao conferir o backup. Nada foi trocado.');
  // guarda os 3 backups mais novos de cada mod
  const todos = (await fsp.readdir(dir)).filter(f => f.endsWith('.zip')).sort();
  for (const f of todos.slice(0, Math.max(0, todos.length - 3))) await fsp.rm(path.join(dir, f), { force: true });
  return { arquivo: bk, sha256: hash };
}

async function instalar({ pastaMods, pastaTrabalho, pasta, jogoAberto = async () => false, confirmado = false }) {
  mods.conferirTrava(pastaMods, pastaTrabalho);
  if (!mods.dentro(path.join(pastaTrabalho, 'Simulacoes'), pasta)) throw new Error('Pasta de preparação inválida');
  const arqRel = path.join(pasta, 'relatorio.json'), rel = JSON.parse(await fsp.readFile(arqRel, 'utf8'));
  if (rel.instalado) throw new Error('Esta atualização já foi instalada');
  if (rel.modo !== 'PREPARACAO') throw new Error('Esta prévia foi feita por uma versão antiga do ModUpdate. Prepare de novo.');
  if (!rel.automatico && !confirmado) throw new Error(rel.motivoEspera || 'Esta atualização precisa da sua confirmação');
  const nome = nomeDoMod(rel.mod), alvo = path.join(pastaMods, nome);
  if (path.resolve(rel.original).toLowerCase() !== path.resolve(alvo).toLowerCase()) throw new Error('Esta atualização foi preparada para outra pasta de mods. Prepare de novo.');
  if (await jogoAberto()) throw new Error('Feche o Farming Simulator antes de instalar');
  if (!fs.existsSync(alvo)) throw new Error('O mod não está mais na pasta de mods');
  if (await sha256Arquivo(alvo) !== rel.original_sha256_antes) throw new Error('O mod instalado mudou depois da preparação. Prepare de novo.');
  if (await sha256Arquivo(rel.preview) !== rel.preview_sha256) throw new Error('O ZIP preparado mudou ou está corrompido. Prepare de novo.');

  const bk = await guardarBackup(pastaTrabalho, alvo, 'v' + (rel.version_local || 'desconhecida'));
  await trocar(alvo, rel.preview, rel.preview_sha256);

  const registro = { mod: nome, de: rel.version_local, para: rel.version_remota_moddesc, em: new Date().toISOString(), categoria: rel.categoria,
    backup: bk.arquivo, backupSha256: bk.sha256, instaladoSha256: rel.preview_sha256, pasta, pendentes: rel.traducoes_pendentes_total,
    conflitosSubstituidos: (rel.conflitos_de_edicao || []).map(c => c.arquivo) };
  const hist = await lerHistorico(pastaTrabalho); hist.push(registro);
  await gravarJSON(ARQ_HIST(pastaTrabalho), hist.slice(-300));
  rel.instalado = { em: registro.em, backup: bk.arquivo };
  await gravarJSON(arqRel, rel);
  await marcarVersaoLocal(pastaTrabalho, nome, rel.version_remota_moddesc);
  return registro;
}

// Volta o mod para o ZIP guardado antes da ultima instalacao (a versao trocada tambem vai para o backup).
async function voltar({ pastaMods, pastaTrabalho, mod, jogoAberto = async () => false }) {
  mods.conferirTrava(pastaMods, pastaTrabalho);
  const nome = nomeDoMod(mod), alvo = path.join(pastaMods, nome);
  const hist = await lerHistorico(pastaTrabalho);
  const reg = [...hist].reverse().find(h => h.mod.toLowerCase() === nome.toLowerCase() && !h.desfeitoEm && !h.volta);
  if (!reg) throw new Error('Não há instalação do ModUpdate para desfazer neste mod');
  if (!fs.existsSync(reg.backup) || await sha256Arquivo(reg.backup) !== reg.backupSha256) throw new Error('O backup desta versão não existe mais ou mudou');
  if (await jogoAberto()) throw new Error('Feche o Farming Simulator antes de voltar a versão');
  if (fs.existsSync(alvo)) await guardarBackup(pastaTrabalho, alvo, `v${reg.para}_desfeito`);
  await trocar(alvo, reg.backup, reg.backupSha256);
  reg.desfeitoEm = new Date().toISOString();
  hist.push({ mod: nome, volta: true, de: reg.para, para: reg.de, em: reg.desfeitoEm });
  await gravarJSON(ARQ_HIST(pastaTrabalho), hist.slice(-300));
  try { const arq = path.join(reg.pasta, 'relatorio.json'), rel = JSON.parse(await fsp.readFile(arq, 'utf8')); rel.desfeito = reg.desfeitoEm; await gravarJSON(arq, rel); } catch (_) {}
  await marcarVersaoLocal(pastaTrabalho, nome, reg.de);
  return reg;
}

// depois de trocar um mod, a ultima verificacao passa a mostrar a versao nova (sem consultar o GitHub de novo)
async function marcarVersaoLocal(pastaTrabalho, mod, versao) {
  const a = await ultimaAuditoria(pastaTrabalho); if (!a) return;
  const l = a.linhas.find(x => x.mod.toLowerCase() === mod.toLowerCase()); if (!l) return;
  l.versaoLocal = versao; aplicarCanal(l, !!l.beta);
  await gravarJSON(mods.destino(pastaTrabalho, 'Auditoria_ultima.json'), a);
}

// Textos que continuam em ingles no mod instalado (para o contador de pendentes diminuir quando voce traduz).
async function pendentesAtuais({ pastaMods, mod, pasta }) {
  const rel = JSON.parse(await fsp.readFile(path.join(pasta, 'relatorio.json'), 'utf8'));
  const lista = (rel.traducoes || []).flatMap(t => t.pendentes.map(p => ({ arquivo: t.destino, ...p })));
  if (!lista.length) return { lista: [], total: 0 };
  let z;
  try {
    z = await zip.abrir(path.join(pastaMods, nomeDoMod(mod)));
    const porArquivo = new Map();
    for (const arq of new Set(lista.map(p => p.arquivo))) {
      const ent = z.entradas.find(e => { const n = e.nome.replace(/\\/g, '/').toLowerCase(); return n === arq.toLowerCase() || n.endsWith('/' + arq.toLowerCase()); });
      porArquivo.set(arq, ent ? new Map(traducao.lerEntradas(await z.ler(ent.nome)).map(e => [e.chave, e.valor])) : null);
    }
    const resta = lista.filter(p => { const m = porArquivo.get(p.arquivo); return !m || !m.has(p.chave) || traducao.limpo(m.get(p.chave)) === p.ingles; });
    return { lista: resta, total: resta.length };
  } catch (_) { return { lista, total: lista.length }; }
  finally { if (z) z.fechar(); }
}

async function listarSimulacoes(pastaTrabalho) {
  const raiz = path.join(pastaTrabalho, 'Simulacoes');
  let dirs; try { dirs = await fsp.readdir(raiz, { withFileTypes: true }); } catch (_) { return []; }
  const lista = [];
  for (const d of dirs.filter(x => x.isDirectory())) {
    try {
      const r = JSON.parse(await fsp.readFile(path.join(raiz, d.name, 'relatorio.json'), 'utf8'));
      lista.push({ ...r, pasta: path.join(raiz, d.name), id: d.name });
    } catch (_) { /* pasta sem relatorio: ignora */ }
  }
  return lista.sort((a, b) => b.id.slice(-15).localeCompare(a.id.slice(-15)));
}

module.exports = { aplicarCanal, auditar, ultimaAuditoria, backupBR, simular, preparar: simular, listarSimulacoes, sha256Arquivo, instalar, voltar, lerHistorico, pendentesAtuais };
