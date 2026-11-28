// Mescla de traducoes por NOME do texto (nao por linha): nunca gera conflito.
//
// Arquivos de traducao do FS25 sao listas de textos com nome:
//   <text name="chave" text="valor"/>     (formato comum)
//   <e k="chave" v="valor"/>              (formato antigo)
// e o modDesc.xml pode ter traducao embutida: <title><en>..</en><br>..</br></title>.
//
// Regras da mescla de um arquivo BR:
//   - texto que voce traduziu                -> fica o seu
//   - texto novo do autor, com BR do autor   -> fica o do autor
//   - texto novo do autor, sem BR            -> entra em ingles e fica PENDENTE
//   - texto que o autor removeu              -> sai
//   - texto que so existe no seu arquivo     -> fica (voce criou)
// Um texto seu igual ao ingles conta como "ainda nao traduzido" (pendente).

const BOM = '﻿';
const RE_COMENTARIO = /<!--[\s\S]*?-->/g;
const RE_ENTRADA = /<(text|e)\b((?:"[^"]*"|'[^']*'|[^<>"'])*?)\/?>/g;
const RE_ATRIB = /([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

const decodificar = b => { const t = Buffer.isBuffer(b) ? b.toString('utf8') : String(b); return t.startsWith(BOM) ? t.slice(1) : t; };
const temBom = b => Buffer.isBuffer(b) ? b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf : String(b).startsWith(BOM);
const fimDeLinha = t => t.includes('\r\n') ? '\r\n' : '\n';
// compara textos ignorando entidades e espacos nas pontas (o mesmo texto pode estar escrito de jeitos diferentes)
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const limpo = v => String(v).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#'
  ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e] ?? m)).trim();

function trechosComentados(t) {
  const r = []; for (const m of t.matchAll(RE_COMENTARIO)) r.push([m.index, m.index + m[0].length]); return r;
}

// Le as entradas de um arquivo de traducao: [{ chave, valor (cru, como esta no arquivo), inicio, fim, tag, attrValor }]
function lerEntradas(texto) {
  const t = decodificar(texto), coment = trechosComentados(t), entradas = [];
  for (const m of t.matchAll(RE_ENTRADA)) {
    if (coment.some(([a, b]) => m.index >= a && m.index < b)) continue;
    const attrs = {};
    for (const a of m[2].matchAll(RE_ATRIB)) attrs[a[1]] = a[3] ?? a[4];
    const [ac, av] = m[1] === 'text' ? ['name', 'text'] : ['k', 'v'];
    if (attrs[ac] === undefined || attrs[av] === undefined) continue;
    entradas.push({ chave: attrs[ac], valor: attrs[av], inicio: m.index, fim: m.index + m[0].length, tag: m[0], attrValor: av });
  }
  return entradas;
}
const mapa = texto => { const m = new Map(); if (texto != null) for (const e of lerEntradas(texto)) if (!m.has(e.chave)) m.set(e.chave, e.valor); return m; };

// troca so o valor de uma entrada, mantendo o resto da tag como o autor escreveu
function trocarValor(tag, attr, valor) {
  const aspas = valor.includes('"') ? "'" : '"';
  return tag.replace(new RegExp(`(\\b${attr}\\s*=\\s*)("[^"]*"|'[^']*')`), (_, a) => a + aspas + valor + aspas);
}

/**
 * Mescla um arquivo de traducao BR.
 * @param seu       o seu arquivo BR (Buffer/texto)
 * @param enAntigo  o ingles da versao que voce tem (pode faltar)
 * @param enNovo    o ingles da versao nova (pode faltar)
 * @param brAutor   o BR que o autor publicou na versao nova (pode faltar)
 * @param brBase    o BR da versao oficial que voce tem (pode faltar): texto seu igual a ele nao foi traduzido por voce
 * @returns { conteudo: Buffer, pendentes:[{chave,ingles}], mantidos, doAutor, removidos:[chave], seus:[chave], inglesMudou:[{chave,antes,agora}] }
 */
function mesclarArquivo({ seu, enAntigo, enNovo, brAutor, brBase }) {
  const modelo = brAutor ?? enNovo;
  const resultado = { pendentes: [], mantidos: 0, doAutor: 0, removidos: [], seus: [], inglesMudou: [] };
  if (modelo == null) return { ...resultado, conteudo: Buffer.isBuffer(seu) ? seu : Buffer.from(seu), semModelo: true };

  const meu = mapa(seu), enA = mapa(enAntigo), enN = mapa(enNovo), brA = brAutor != null ? mapa(brAutor) : new Map(), brB = mapa(brBase);
  const ehIngles = (chave, valor) => [enA.get(chave), enN.get(chave)].some(en => en !== undefined && limpo(en) === limpo(valor));
  // texto igual ao BR oficial que voce tinha, e que o autor ainda publica: nao e seu, fica o BR novo do autor
  const doAutorAntigo = chave => brB.has(chave) && brA.has(chave) && limpo(brB.get(chave)) === limpo(meu.get(chave));
  const traduzidoPorVoce = chave => meu.has(chave) && limpo(meu.get(chave)) !== '' && !ehIngles(chave, meu.get(chave)) && !doAutorAntigo(chave);

  let t = decodificar(modelo);
  const eol = fimDeLinha(t), entradas = lerEntradas(t), noModelo = new Set();
  let saida = '', pos = 0;
  for (const e of entradas) {
    noModelo.add(e.chave);
    let valor;
    if (traduzidoPorVoce(e.chave)) {
      valor = meu.get(e.chave); resultado.mantidos++;
      const a = enA.get(e.chave), n = enN.get(e.chave);
      if (a !== undefined && n !== undefined && limpo(a) !== limpo(n)) resultado.inglesMudou.push({ chave: e.chave, antes: limpo(a), agora: limpo(n) });
    } else if (brA.has(e.chave) && !ehIngles(e.chave, brA.get(e.chave))) {
      valor = brA.get(e.chave); resultado.doAutor++;
    } else {
      valor = enN.get(e.chave) ?? e.valor;
      resultado.pendentes.push({ chave: e.chave, ingles: limpo(valor) });
    }
    saida += t.slice(pos, e.inicio) + (valor === e.valor ? e.tag : trocarValor(e.tag, e.attrValor, valor));
    pos = e.fim;
  }
  saida += t.slice(pos);

  // textos que so existem no seu arquivo: se o autor tinha e tirou, saem; se voce criou, ficam
  const extras = [];
  for (const e of lerEntradas(seu)) {
    if (noModelo.has(e.chave) || extras.some(x => x.chave === e.chave)) continue;
    if (enA.has(e.chave) || enN.has(e.chave) || brA.has(e.chave)) resultado.removidos.push(e.chave);
    else extras.push(e);
  }
  if (extras.length) {
    const ult = lerEntradas(saida).pop();
    if (ult) {
      const ini = saida.lastIndexOf('\n', ult.inicio) + 1, recuo = (/^[ \t]*/.exec(saida.slice(ini)) || [''])[0];
      const bloco = extras.map(e => eol + recuo + e.tag).join('');
      saida = saida.slice(0, ult.fim) + bloco + saida.slice(ult.fim);
      resultado.seus = extras.map(e => e.chave);
    } else resultado.removidos.push(...extras.map(e => e.chave));
  }
  return { ...resultado, conteudo: Buffer.from((temBom(modelo) ? BOM : '') + saida, 'utf8') };
}

// ---------- traducao embutida no modDesc.xml (<br> dentro de title, description, l10n/text) ----------
// Caminha pelo XML (ignorando comentarios e CDATA) e devolve os blocos <br>...</br> com o "endereco" de cada um.
function blocosBR(texto, tag = 'br') {
  const t = decodificar(texto), r = [], pilha = [];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w.:-]*)((?:"[^"]*"|'[^']*'|[^<>"'])*?)(\/?)>/g;
  let m, br = null;
  while ((m = re.exec(t))) {
    if (!m[2]) continue;
    const [, fecha, nome, attrs, auto] = m;
    if (fecha) {
      if (br && nome === tag && pilha.length === br.nivel) { r.push({ caminho: br.caminho, inicio: br.inicio, fimAbre: br.fimAbre, inicioFecha: m.index, fim: m.index + m[0].length }); br = null; }
      pilha.pop(); continue;
    }
    if (auto) continue;
    const nm = (/\bname\s*=\s*"([^"]*)"/.exec(attrs) || [])[1];
    pilha.push(nome + (nm ? `[${nm}]` : ''));
    if (nome === tag && !br) br = { caminho: pilha.slice(0, -1).join('/'), inicio: m.index, fimAbre: m.index + m[0].length, nivel: pilha.length };
  }
  return { texto: t, blocos: r };
}
// conteudo dos <br> por endereco
function brPorCaminho(texto) {
  const { texto: t, blocos } = blocosBR(texto), m = new Map();
  for (const b of blocos) if (!m.has(b.caminho)) m.set(b.caminho, t.slice(b.fimAbre, b.inicioFecha));
  return m;
}
// o modDesc sem os blocos <br> e sem diferenca de fim de linha/espacos: serve para saber se voce so mexeu na traducao
function semBR(texto) {
  const { texto: t, blocos } = blocosBR(texto);
  let s = '', p = 0;
  for (const b of blocos) { s += t.slice(p, b.inicio); p = b.fim; }
  return (s + t.slice(p)).replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean).join('\n');
}
const soMudouTraducao = (base, seu) => semBR(base) === semBR(seu);

// Leva os seus <br> do modDesc antigo para o modDesc novo do autor.
// Onde o autor tem <br>, ele e trocado pelo seu; onde nao tem, o seu entra logo depois do <en>.
function mesclarModDesc(seu, novo) {
  const meus = brPorCaminho(seu);
  const r = { conteudo: Buffer.isBuffer(novo) ? novo : Buffer.from(novo), aplicados: [], semLugar: [] };
  if (!meus.size) return r;
  let { texto: t, blocos } = blocosBR(novo);
  const comBR = new Set(blocos.map(b => b.caminho));
  for (const b of [...blocos].reverse()) {
    if (!meus.has(b.caminho)) continue;
    t = t.slice(0, b.fimAbre) + meus.get(b.caminho) + t.slice(b.inicioFecha);
    r.aplicados.push(b.caminho);
  }
  // seus <br> onde o autor nao tem: entram depois do <en> do mesmo endereco
  for (const [caminho, valor] of meus) {
    if (comBR.has(caminho)) continue;
    const alvo = blocosEn(t).find(b => b.caminho === caminho);
    if (!alvo) { r.semLugar.push(caminho); continue; }
    const ini = t.lastIndexOf('\n', alvo.inicio) + 1, recuo = (/^[ \t]*/.exec(t.slice(ini)) || [''])[0];
    t = t.slice(0, alvo.fim) + fimDeLinha(t) + recuo + '<br>' + valor + '</br>' + t.slice(alvo.fim);
    r.aplicados.push(caminho);
  }
  r.conteudo = Buffer.from((temBom(novo) ? BOM : '') + t, 'utf8');
  return r;
}
// blocos <en> (mesma logica dos <br>), para saber onde inserir
const blocosEn = t => blocosBR(t, 'en').blocos;

module.exports = { lerEntradas, mesclarArquivo, mesclarModDesc, soMudouTraducao, brPorCaminho, limpo };
