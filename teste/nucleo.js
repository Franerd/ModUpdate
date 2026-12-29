// Teste do nucleo sem rede: mods ficticios (versao oficial, instalado com edicoes, versao nova).
// Uso: npm run teste
const fs = require('fs'), path = require('path'), assert = require('assert');
const zip = require('../src/core/zip'), mods = require('../src/core/mods'), ops = require('../src/core/operacoes');
const github = require('../src/core/github'), traducao = require('../src/core/traducao');

const tmp = path.join(__dirname, 'tmp'); fs.rmSync(tmp, { recursive: true, force: true });
const pastaMods = path.join(tmp, 'mods'), trabalho = path.join(tmp, 'trabalho'), pacotes = path.join(tmp, 'pacotes');
[pastaMods, trabalho, pacotes].forEach(p => fs.mkdirSync(p, { recursive: true }));
const B = t => Buffer.from(t, 'utf8');
const lua = (l2, l8) => ['-- mod', l2, 'c', 'd', 'e', 'f', 'g', l8, 'i', ''].join('\n');
const desc = (v, extra = '') => `<modDesc>\n  <title>\n    <en>Mod</en>${extra}\n  </title>\n  <version>${v}</version>\n  <!-- https://github.com/Fulano/FS25_Ficticio -->\n</modDesc>\n`;
const en = extra => `<l10n><texts><text name="a" text="A"/>${extra}</texts></l10n>`;
const pac = (nome, mapa) => zip.gravar(path.join(pacotes, nome), new Map(mapa));
const sim = o => ops.preparar({ pastaMods, pastaTrabalho: trabalho, repo: 'Fulano/FS25_Ficticio', ...o, pacoteLocal: o.pacoteLocal && path.join(pacotes, o.pacoteLocal), baseLocal: o.baseLocal && path.join(pacotes, o.baseLocal) });
const hash = f => ops.sha256Arquivo(f);

(async () => {
  // ---------- traducao: formatos e regras ----------
  const m = traducao.mesclarArquivo({ seu: '<l10n><elements>\n\t<e k="x" v="X br &amp; cia"/>\n\t<e k="y" v="Y en"/>\n</elements></l10n>',
    enAntigo: '<e k="x" v="X en"/><e k="y" v="Y en"/>', enNovo: '<l10n><elements>\n\t<e k="x" v="X en"/>\n\t<e k="y" v="Y en"/>\n\t<e k="z" v="Z en"/>\n</elements></l10n>' });
  assert.strictEqual(m.conteudo.toString(), '<l10n><elements>\n\t<e k="x" v="X br &amp; cia"/>\n\t<e k="y" v="Y en"/>\n\t<e k="z" v="Z en"/>\n</elements></l10n>');
  assert.deepStrictEqual(m.pendentes.map(p => p.chave), ['y', 'z']);

  // ---------- A: codigo + conflito (nunca instala) ----------
  const base = new Map([['modDesc.xml', B(desc('1.0.0.0'))], ['main.lua', B(lua('b', 'h'))], ['outro.xml', B('<x>\n1\n</x>\n')], ['l10n/l10n_en.xml', B(en(''))], ['apagado.txt', B('x')], ['icon.dds', B('\0bin')]]);
  const seu = new Map(base); seu.set('main.lua', B(lua('b -- minha correcao', 'h'))); seu.set('outro.xml', B('<x>\nMEU\n</x>\n'));
  seu.set('l10n/l10n_br.xml', B('<l10n><texts><text name="a" text="Á"/></texts></l10n>')); seu.delete('apagado.txt'); seu.set('meu.lua', B('-- so meu'));
  const novo = new Map(base); novo.set('modDesc.xml', B(desc('1.1.0.0'))); novo.set('main.lua', B(lua('b', 'h -- autor')));
  novo.set('outro.xml', B('<x>\nAUTOR\n</x>\n')); novo.set('l10n/l10n_en.xml', B(en('<text name="nova" text="N"/>'))); novo.set('novo.lua', B('n'));
  await zip.gravar(path.join(pastaMods, 'FS25_Ficticio.zip'), seu);
  await pac('base.zip', base);
  await pac('novo.zip', [...novo].map(([n, d]) => ['FS25_Ficticio-1.1/' + n, d]));   // dentro de uma pasta, como ZIP de codigo-fonte
  const antes = await hash(path.join(pastaMods, 'FS25_Ficticio.zip'));

  const { achados } = await mods.procurarLinks(pastaMods);
  assert.deepStrictEqual(achados.map(a => [a.mod, a.repo, a.evidencia, a.confiavel]), [['FS25_Ficticio.zip', 'https://github.com/Fulano/FS25_Ficticio', 'modDesc.xml', true]]);
  assert.strictEqual(mods.importarCSV('﻿Mod;Repositorio_GitHub;Evidencia;Observacao\nA.zip;https://github.com/x/y;modDesc.xml;"Link; obs"\n').length, 1);

  const r = await sim({ mod: 'FS25_Ficticio.zip', pacoteLocal: 'novo.zip', baseLocal: 'base.zip' });
  assert.deepStrictEqual([r.version_local, r.version_remota_moddesc, r.prefixo_removido_do_pacote], ['1.0.0.0', '1.1.0.0', 'FS25_Ficticio-1.1/']);
  assert.deepStrictEqual(r.suas_edicoes, { alterados: ['main.lua', 'outro.xml'], adicionados: ['l10n/l10n_br.xml', 'meu.lua'], removidos: ['apagado.txt'] });
  assert.deepStrictEqual([r.categoria, r.automatico, r.podeConfirmar, r.status], ['conflito', false, true, 'CONFLITO']);
  assert.deepStrictEqual(r.edicoes_mescladas, ['main.lua']); assert.deepStrictEqual(r.edicoes_mantidas, ['meu.lua']);
  assert.deepStrictEqual(r.conflitos_de_edicao[0].blocos, [{ linhaOriginal: 2, linhaSua: 2, linhaAutor: 2, original: ['1'], seu: ['MEU'], autor: ['AUTOR'] }]);
  assert.deepStrictEqual(r.traducoes.map(t => [t.destino, t.mantidos, t.pendentes.map(p => p.chave)]), [['l10n/l10n_br.xml', 1, ['nova']]]);
  assert.ok(fs.readFileSync(path.join(r.pasta, 'traducoes_pendentes.txt'), 'utf8').includes('nova = N'));
  const previa = await zip.lerTudo(r.preview);
  assert.strictEqual(previa.get('main.lua').toString(), lua('b -- minha correcao', 'h -- autor'));
  assert.ok(!previa.has('apagado.txt') && previa.has('novo.lua'));
  assert.strictEqual(fs.readFileSync(path.join(r.pasta, 'suas_versoes', 'outro.xml'), 'utf8'), '<x>\nMEU\n</x>\n');
  await assert.rejects(ops.instalar({ pastaMods, pastaTrabalho: trabalho, pasta: r.pasta }), /mesmo lugar/);

  // ---------- B: sem a versao oficial: espera, a nao ser que o mod esteja marcado ----------
  const s = await sim({ mod: 'FS25_Ficticio.zip', pacoteLocal: 'novo.zip' });
  assert.deepStrictEqual([s.categoria, s.automatico, s.podeConfirmar, s.base_oficial], ['sem_base', false, true, null]);
  assert.strictEqual((await sim({ mod: 'FS25_Ficticio.zip', pacoteLocal: 'novo.zip', instalarSozinho: true })).automatico, true);

  // substituir mesmo assim: no arquivo em conflito fica o do autor; o resto (traducao, edicoes sem conflito) continua
  const cs = await sim({ mod: 'FS25_Ficticio.zip', pacoteLocal: 'novo.zip', baseLocal: 'base.zip' });
  const regC = await ops.instalar({ pastaMods, pastaTrabalho: trabalho, pasta: cs.pasta, confirmado: true });
  const instC = await zip.lerTudo(path.join(pastaMods, 'FS25_Ficticio.zip'));
  assert.deepStrictEqual([instC.get('outro.xml').toString(), instC.get('main.lua').toString(), instC.has('meu.lua'), regC.conflitosSubstituidos], ['<x>\nAUTOR\n</x>\n', lua('b -- minha correcao', 'h -- autor'), true, ['outro.xml']]);
  assert.ok(instC.get('l10n/l10n_br.xml').toString().includes('text="Á"'));
  await ops.voltar({ pastaMods, pastaTrabalho: trabalho, mod: 'FS25_Ficticio.zip' });
  assert.strictEqual(await hash(path.join(pastaMods, 'FS25_Ficticio.zip')), antes);

  // ---------- C: so traducao (instala sozinho), com o arquivo mudando de lugar e BR no modDesc ----------
  const enV = (a, b, extra = '') => `<l10n>\n<texts>\n  <text name="a" text="${a}"/>\n  <text name="b" text="${b}"/>${extra}\n</texts>\n</l10n>\n`;
  const tBase = [['modDesc.xml', B(desc('1.0.0.0'))], ['l10n/l10n_en.xml', B(enV('Apple', 'Bread', '\n  <text name="c" text="Cherry"/>'))], ['main.lua', B(lua('b', 'h'))]];
  const tSeu = [['modDesc.xml', B(desc('1.0.0.0', '\n    <br>Meu mod</br>'))], tBase[1], tBase[2],
    ['l10n/l10n_br.xml', B(enV('Maçã', 'Pão', '\n  <text name="c" text="Cherry"/>'))]];
  const tNovo = [['modDesc.xml', B(desc('1.1.0.0').replace('<version>', '<l10n filenamePrefix="translations/translation"/>\n  <version>'))],
    ['translations/translation_en.xml', B(enV('Apple', 'Bread loaf', '\n  <text name="d" text="Date"/>\n  <text name="e" text="Egg"/>'))],
    ['translations/translation_br.xml', B(enV('Apple', 'Bread loaf', '\n  <text name="d" text="Tâmara"/>\n  <text name="e" text="Egg"/>'))], ['main.lua', B(lua('b', 'h -- autor'))]];
  await zip.gravar(path.join(pastaMods, 'FS25_Trad.zip'), new Map(tSeu));
  await pac('tbase.zip', tBase); await pac('tnovo.zip', tNovo);
  const tAntes = await hash(path.join(pastaMods, 'FS25_Trad.zip'));
  const t = await sim({ mod: 'FS25_Trad.zip', pacoteLocal: 'tnovo.zip', baseLocal: 'tbase.zip' });
  assert.deepStrictEqual([t.categoria, t.automatico, t.status], ['traducao', true, 'PRONTO_PARA_INSTALAR']);
  const tr = t.traducoes[0];
  assert.deepStrictEqual([tr.destino, tr.mantidos, tr.doAutor, tr.removidos, tr.pendentes.map(p => p.chave), tr.inglesMudou.map(x => x.chave)],
    ['translations/translation_br.xml', 2, 1, ['c'], ['e'], ['b']]);
  const tp = await zip.lerTudo(t.preview);
  assert.strictEqual(tp.get('translations/translation_br.xml').toString(), enV('Maçã', 'Pão', '\n  <text name="d" text="Tâmara"/>\n  <text name="e" text="Egg"/>'));
  assert.ok(tp.get('modDesc.xml').toString().includes('<en>Mod</en>\n    <br>Meu mod</br>') && tp.get('modDesc.xml').toString().includes('<version>1.1.0.0</version>'));
  assert.strictEqual(tp.get('main.lua').toString(), lua('b', 'h -- autor'));
  assert.ok(!tp.has('l10n/l10n_br.xml'));

  // instalar: jogo aberto recusa; depois troca com backup; voltar desfaz
  const catT = [{ mod: 'FS25_Trad.zip', repo: 'a/b' }];
  await ops.auditar({ pastaMods, pastaTrabalho: trabalho, catalogo: catT, online: false });
  await assert.rejects(ops.instalar({ pastaMods, pastaTrabalho: trabalho, pasta: t.pasta, jogoAberto: async () => true }), /Feche o Farming/);
  assert.strictEqual(await hash(path.join(pastaMods, 'FS25_Trad.zip')), tAntes);
  const reg = await ops.instalar({ pastaMods, pastaTrabalho: trabalho, pasta: t.pasta });
  assert.strictEqual(await hash(path.join(pastaMods, 'FS25_Trad.zip')), t.preview_sha256);
  assert.strictEqual(await hash(reg.backup), tAntes);
  assert.deepStrictEqual(fs.readdirSync(pastaMods).sort(), ['FS25_Ficticio.zip', 'FS25_Trad.zip']);
  assert.strictEqual((await ops.ultimaAuditoria(trabalho)).linhas[0].versaoLocal, '1.1.0.0');
  assert.deepStrictEqual((await ops.pendentesAtuais({ pastaMods, mod: 'FS25_Trad.zip', pasta: t.pasta })).lista.map(p => p.chave), ['e']);
  await assert.rejects(ops.instalar({ pastaMods, pastaTrabalho: trabalho, pasta: t.pasta }), /já foi instalada/);
  await ops.voltar({ pastaMods, pastaTrabalho: trabalho, mod: 'FS25_Trad.zip' });
  assert.strictEqual(await hash(path.join(pastaMods, 'FS25_Trad.zip')), tAntes);
  assert.strictEqual((await ops.ultimaAuditoria(trabalho)).linhas[0].versaoLocal, '1.0.0.0');
  assert.strictEqual(fs.readdirSync(path.join(trabalho, 'Backups_Mods', 'FS25_Trad')).length, 2);
  await assert.rejects(ops.voltar({ pastaMods, pastaTrabalho: trabalho, mod: 'FS25_Trad.zip' }), /Não há instalação/);
  await assert.rejects(ops.voltar({ pastaMods, pastaTrabalho: trabalho, mod: '../x.zip' }), /inválido/);

  // versao do lancamento nao e mais nova: nao instala sozinho
  const v = await sim({ mod: 'FS25_Trad.zip', pacoteLocal: 'tbase.zip', baseLocal: 'tbase.zip' });
  assert.deepStrictEqual([v.automatico, /não é mais nova/.test(v.motivoEspera)], [false, true]);

  // ---------- D: BR do autor que voce nao mexeu: fica o BR novo do autor ----------
  const br = (a, z) => B(['<l10n>', `<text name="a" text="${a}"/>`, '<text name="b" text="B"/>', `<text name="z" text="${z}"/>`, '</l10n>', ''].join('\n'));
  await pac('b2.zip', [['modDesc.xml', B(desc('1.0.0.0'))], ['l10n/l10n_br.xml', br('A', 'Z')]]);
  await zip.gravar(path.join(pastaMods, 'FS25_Dois.zip'), new Map([['modDesc.xml', B(desc('1.0.0.0'))], ['l10n/l10n_br.xml', br('MINHA', 'Z')]]));
  await pac('n2.zip', [['modDesc.xml', B(desc('1.0.1.0'))], ['l10n/l10n_br.xml', br('A', 'AUTOR')]]);
  const d = await sim({ mod: 'FS25_Dois.zip', pacoteLocal: 'n2.zip', baseLocal: 'b2.zip' });
  assert.deepStrictEqual([d.categoria, d.automatico], ['traducao', true]);
  assert.ok((await zip.lerTudo(d.preview)).get('l10n/l10n_br.xml').equals(br('MINHA', 'AUTOR')));

  // ---------- E: codigo sem conflito (fim de linha CRLF x LF nao conta) ----------
  const crlf = x => B(x.replace(/\n/g, '\r\n'));
  const m3 = [['modDesc.xml', B(desc('1.0.0.0'))], ['a.lua', B(lua('b', 'h'))], ['b.lua', B(lua('b', 'h'))]];
  await pac('b3.zip', m3);
  await zip.gravar(path.join(pastaMods, 'FS25_Tres.zip'), new Map([m3[0], ['a.lua', crlf(lua('b', 'h'))], ['b.lua', crlf(lua('MEU', 'h'))]]));
  await pac('n3.zip', [['modDesc.xml', B(desc('1.0.1.0'))], ['a.lua', B(lua('b', 'AUTOR'))], ['b.lua', B(lua('b', 'AUTOR'))]]);
  const u = await sim({ mod: 'FS25_Tres.zip', pacoteLocal: 'n3.zip', baseLocal: 'b3.zip' });
  assert.deepStrictEqual([u.categoria, u.automatico, u.podeConfirmar, u.suas_edicoes.alterados, u.edicoes_mescladas], ['codigo', false, true, ['b.lua'], ['b.lua']]);
  assert.strictEqual((await zip.lerTudo(u.preview)).get('b.lua').toString(), lua('MEU', 'AUTOR'));
  await assert.rejects(ops.instalar({ pastaMods, pastaTrabalho: trabalho, pasta: u.pasta }), /confirmação/);
  await ops.instalar({ pastaMods, pastaTrabalho: trabalho, pasta: u.pasta, confirmado: true });

  // ---------- travas e demais ----------
  await assert.rejects(sim({ mod: 'FS25_Ficticio.zip', pacoteLocal: 'novo.zip', pastaTrabalho: path.join(pastaMods, 'dentro') }), /dentro da pasta de mods/);
  assert.throws(() => mods.destino(trabalho, '..', 'mods', 'x.zip'), /fora da pasta de trabalho/);
  assert.strictEqual(await hash(path.join(pastaMods, 'FS25_Ficticio.zip')), antes);
  const cat = [{ mod: 'FS25_Ficticio.zip', repo: 'https://github.com/Fulano/FS25_Ficticio' }, { mod: 'Sumiu.zip', repo: 'https://github.com/a/b' }];
  assert.strictEqual((await ops.backupBR({ pastaMods, pastaTrabalho: trabalho, catalogo: cat })).arquivos, 1);
  const au = await ops.auditar({ pastaMods, pastaTrabalho: trabalho, catalogo: cat, online: false });
  assert.deepStrictEqual(au.linhas.map(l => l.status), ['nao_verificado', 'ausente']);
  assert.strictEqual(github.comparar('1.3.0.7', 'v1.3.0.8'), -1); assert.strictEqual(github.comparar('1.2.0.0', 'FS25_1.2.0.0'), 0);
  assert.strictEqual(github.comparar('2.0.0.0', 'release-1.9'), 1); assert.strictEqual(github.comparar('1.0', 'latest'), null);
  assert.strictEqual(github.escolherAsset({ assets: [{ name: 'FS25_Ficticio.zip' }, { name: 'docs.zip' }] }, 'FS25_Ficticio.zip').motivo, 'nome_exato');
  assert.strictEqual(github.escolherAsset({ assets: [{ name: 'a.zip' }, { name: 'b.zip' }] }, 'FS25_Ficticio.zip').asset, null);
  const rel = (tag, data, pre) => ({ tag_name: tag, published_at: data, prerelease: pre, assets: [{ name: 'FS25_X.zip' }] });
  const sep = github.separar([rel('v0.9', '2026-01-01', true), rel('v0.12.0.0', '2026-06-01', true), rel('v0.10.0.8', '2026-03-01', false)]);
  assert.deepStrictEqual([sep.estavel.tag_name, sep.pre.tag_name], ['v0.10.0.8', 'v0.12.0.0']);
  const lin = () => ({ versaoLocal: '0.10.0.8', estavel: { tag: 'v0.10.0.8', asset: 'a.zip' }, pre: { tag: 'v0.12.0.0', asset: 'a.zip' } });
  assert.deepStrictEqual([ops.aplicarCanal(lin(), false).status, ops.aplicarCanal(lin(), true).status], ['em_dia', 'atualizacao']);
  // ---------- dados do usuario: nada se perde em silencio ----------
  fs.writeFileSync(path.join(pastaMods, 'FS25_Quebrado.zip'), 'isto nao e um zip');
  const bk = await ops.backupBR({ pastaMods, pastaTrabalho: trabalho, catalogo: [...cat, { mod: 'FS25_Quebrado.zip' }] });
  assert.deepStrictEqual([bk.arquivos, bk.falhas.map(f => f.mod)], [1, ['FS25_Quebrado.zip']]);

  const json = require('../src/core/json'), arqJ = path.join(tmp, 'catalogo.json'), avisos = [];
  json.gravar(arqJ, [1]); assert.deepStrictEqual(json.ler(arqJ, []), [1]);
  fs.writeFileSync(arqJ, '[{"mod":"FS25_A.zi');   // gravacao interrompida
  assert.deepStrictEqual([json.ler(arqJ, [], c => avisos.push(c)), json.ler(arqJ, [], c => avisos.push(c)), avisos.length], [[], [], 1]);
  json.gravar(arqJ, []);
  assert.strictEqual(fs.readFileSync(avisos[0], 'utf8'), '[{"mod":"FS25_A.zi');

  const pv = path.join(tmp, 'versoes'); fs.mkdirSync(path.join(pv, '0.2.0'), { recursive: true });
  const servidor = require('../servidor/versoes')({ pasta: pv, repo: 'a/b', token: () => null, log: () => {} });
  fs.writeFileSync(path.join(pv, 'producao.json'), '{"atual":');
  await assert.rejects(servidor.promover('v0.3.0'), /ilegível/); await assert.rejects(servidor.voltar(), /ilegível/);
  assert.ok(fs.existsSync(path.join(pv, '0.2.0')));
  fs.writeFileSync(path.join(pv, 'producao.json'), JSON.stringify({ atual: '0.3.0', anteriores: ['0.2.0'] }));
  assert.deepStrictEqual((await servidor.voltar()).atual, '0.2.0'); assert.strictEqual(servidor.producao().atual, '0.2.0');
  console.log('nucleo: tudo certo');
})().catch(e => { console.error('FALHOU:', e); process.exit(1); });
