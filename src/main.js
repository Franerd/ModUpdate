const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const mods = require('./core/mods');
const ops = require('./core/operacoes');
const github = require('./core/github');
const producao = require('./producao');
const json = require('./core/json');

// Em desenvolvimento usa outra pasta de dados para nao misturar com o app instalado
if (!app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'ModUpdate-dev'));
if (process.env.MODUPDATE_DADOS) app.setPath('userData', process.env.MODUPDATE_DADOS);

// ---------- configuracao ----------
// config.json ao lado do .exe = padrao de fabrica; %APPDATA%\ModUpdate guarda o que e seu
// (pastas, catalogo, token). Nada disso vai para o GitHub.
const PASTA_APP = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..');
const dados = nome => path.join(app.getPath('userData'), nome);
const lerJSON = (f, padrao = {}) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch (_) { return padrao; } };
// arquivos que guardam o que e seu (catalogo e configuracao): se estiverem ilegiveis, uma copia fica guardada
const lerMeu = (nome, padrao) => json.ler(dados(nome), padrao, copia => log(`${nome} estava ilegível. O original foi guardado em ${copia}`, 'erro'));
const gravarJSON = json.gravar;
const padrao = () => lerJSON(path.join(PASTA_APP, 'config.json'));
const config = () => ({ ...padrao(), ...lerMeu('config.json', {}) });
const REPO = () => padrao().repo || 'Franerd/ModUpdate';

const attr = (tag, nome) => (new RegExp(`\\b${nome}="([^"]*)"`).exec(tag) || [])[1];
function pastaMods() {
  const cfg = config();
  if (cfg.pastaMods) return { pasta: cfg.pastaMods, origem: 'escolhida por você' };
  const base = path.join(app.getPath('documents'), 'My Games', 'FarmingSimulator2025');
  try {
    const tag = (/<modsDirectoryOverride\b[^>]*>/.exec(fs.readFileSync(path.join(base, 'gameSettings.xml'), 'utf8')) || [''])[0];
    if (attr(tag, 'active') === 'true' && attr(tag, 'directory')) return { pasta: attr(tag, 'directory'), origem: 'gameSettings.xml' };
  } catch (_) { /* sem gameSettings: usa o padrao do jogo */ }
  return { pasta: path.join(base, 'mods'), origem: 'padrão do jogo' };
}
const pastaTrabalho = () => config().pastaTrabalho || path.join(app.getPath('documents'), 'ModUpdate');
const contexto = () => ({ pastaMods: pastaMods().pasta, pastaTrabalho: pastaTrabalho(), catalogo: lerCatalogo() });

const lerCatalogo = () => lerMeu('catalogo.json', []);
function somarCatalogo(novos) {   // nunca troca o repositorio de um mod que ja esta no catalogo
  const cat = lerCatalogo(), tem = new Set(cat.map(c => c.mod.toLowerCase()));
  let n = 0;
  for (const c of novos) if (!tem.has(c.mod.toLowerCase())) { cat.push({ mod: c.mod, repo: c.repo, evidencia: c.evidencia || '' }); tem.add(c.mod.toLowerCase()); n++; }
  cat.sort((a, b) => a.mod.toLowerCase().localeCompare(b.mod.toLowerCase()));
  gravarJSON(dados('catalogo.json'), cat);
  return n;
}

// segredos deste PC, criptografados pelo Windows
const segredo = nome => ({
  ler: () => { try { return safeStorage.decryptString(fs.readFileSync(dados(nome))); } catch (_) { return null; } },
  gravar: v => { fs.mkdirSync(app.getPath('userData'), { recursive: true }); fs.writeFileSync(dados(nome), safeStorage.encryptString(v)); },
  apagar: () => { try { fs.unlinkSync(dados(nome)); } catch (_) {} },
});
const tokenGithub = segredo('github.bin'), chaveAdmin = segredo('admin-chave.bin');

// O jogo aberto trava o ZIP do mod: nao instala nem volta versao enquanto ele estiver rodando.
const { execFile } = require('child_process');
const JOGO = ['farmingsimulator2025game.exe', 'farmingsimulator2025.exe', 'dedicatedserver.exe'];
const jogoAberto = () => new Promise(ok => {
  if (process.platform !== 'win32') return ok(false);
  execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true }, (e, saida) => ok(!e && JOGO.some(n => saida.toLowerCase().includes('"' + n + '"'))));
});
const exigirChave = () => { const c = chaveAdmin.ler(); if (!c) throw new Error('Modo administrador não está ativo'); return c; };

let janela;
function criarJanela() {
  janela = new BrowserWindow({
    width: 1120, height: 720, minWidth: 940, minHeight: 600,
    frame: false, backgroundColor: '#0f0e0c', show: false, title: 'ModUpdate',
    icon: path.join(__dirname, 'ui', 'icone.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  janela.loadFile(path.join(__dirname, 'ui', 'index.html'));
  janela.once('ready-to-show', () => janela.show());
  janela.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (process.env.CAPTURA && !app.isPackaged) {   // modo de teste: roda um script na tela e salva um print
    if (process.env.CAPTURA_JS) setTimeout(() => janela.webContents.executeJavaScript(process.env.CAPTURA_JS).catch(() => {}), 2500);
    setTimeout(async () => { fs.writeFileSync(process.env.CAPTURA, (await janela.webContents.capturePage()).toPNG()); app.quit(); }, +(process.env.CAPTURA_SEG || 6) * 1000);
  }
}
const enviar = (canal, d) => { if (janela && !janela.isDestroyed()) janela.webContents.send(canal, d); };
const log = (texto, tipo = 'info') => enviar('log', { texto, tipo, hora: new Date().toLocaleTimeString('pt-BR') });
const comLog = (canal, f) => ipcMain.handle(canal, async (_, ...a) => { try { return await f(...a); } catch (e) { log(e.message, 'erro'); throw e; } });

// ultima auditoria com o alvo de cada mod conforme a sua escolha atual (estavel ou beta), sem consultar a rede
async function auditoriaNoCanal(pt) {
  const a = await ops.ultimaAuditoria(pt); if (!a) return null;
  const beta = new Map(lerCatalogo().map(c => [c.mod.toLowerCase(), !!c.beta]));
  a.linhas.forEach(l => ops.aplicarCanal(l, !!beta.get(l.mod.toLowerCase())));
  return a;
}
async function estado() {
  const pm = pastaMods(), pt = pastaTrabalho();
  let zips = []; try { zips = (await fsp.readdir(pm.pasta)).filter(n => /\.zip$/i.test(n)); } catch (_) {}
  return {
    versao: app.getVersion(), cfg: config(), pastaMods: pm, pastaTrabalho: pt, zips,
    catalogo: lerCatalogo(), sugestoes: lerJSON(dados('sugestoes.json'), []),
    auditoria: await auditoriaNoCanal(pt), simulacoes: await ops.listarSimulacoes(pt),
    historico: await ops.lerHistorico(pt),
    limite: github.limite(), temToken: github.temToken(), admin: !!chaveAdmin.ler(),
  };
}

ipcMain.handle('janela', (_, acao) => {
  if (acao === 'min') janela.minimize();
  if (acao === 'max') janela.isMaximized() ? janela.unmaximize() : janela.maximize();
  if (acao === 'fechar') janela.close();
});
ipcMain.handle('app:iniciar', async () => {
  const e = await estado();
  log(`Pasta de mods: ${e.pastaMods.pasta} · backups e atualizações preparadas em: ${e.pastaTrabalho}`);
  return e;
});
ipcMain.handle('config:ler', estado);
comLog('config:salvar', async parcial => {
  const pm = parcial.pastaMods || pastaMods().pasta, pt = parcial.pastaTrabalho || path.join(app.getPath('documents'), 'ModUpdate');
  mods.conferirTrava(pm, pt);
  gravarJSON(dados('config.json'), { ...lerMeu('config.json', {}), pastaMods: parcial.pastaMods || '', pastaTrabalho: parcial.pastaTrabalho || '' });
  log('Configurações salvas', 'ok');
  return estado();
});
comLog('github:token', async t => {
  if (!t) { tokenGithub.apagar(); github.configurar({ tokenGithub: null }); log('Token do GitHub removido deste PC'); return false; }
  github.configurar({ tokenGithub: t });
  try { await github.repositorio(REPO()); } catch (e) { if (e.tipo === 'token') { github.configurar({ tokenGithub: tokenGithub.ler() }); throw e; } }
  tokenGithub.gravar(t); log('Token do GitHub salvo neste PC (criptografado)', 'ok');
  return true;
});
ipcMain.handle('dialogo:pasta', async () => {
  const r = await dialog.showOpenDialog(janela, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('abrir:pasta', async (_, p) => { const alvo = p || pastaTrabalho(); await fsp.mkdir(alvo, { recursive: true }); return shell.openPath(alvo); });
ipcMain.handle('abrir:link', (_, url) => { if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+/i.test(url)) return shell.openExternal(url); });

// ---------- catalogo ----------
comLog('catalogo:procurar', async () => {
  const pm = pastaMods().pasta;
  log(`Procurando links do GitHub nos mods de ${pm}`);
  let ultimo = 0;
  const r = await mods.procurarLinks(pm, p => { if (Date.now() - ultimo > 80 || p.atual === p.total) { ultimo = Date.now(); enviar('progresso', { titulo: 'Lendo os mods', ...p }); } });
  const novos = somarCatalogo(r.achados.filter(a => a.confiavel));
  gravarJSON(dados('sugestoes.json'), r.achados.filter(a => !a.confiavel));
  r.erros.forEach(e => log(`${e.mod}: não deu para ler (${e.erro})`, 'aviso'));
  log(`${r.zips} mods lidos · ${novos} novo(s) no catálogo`, 'ok');
  return { ...(await estado()), novos, zips: r.zips };
});
comLog('catalogo:importar', async () => {
  const r = await dialog.showOpenDialog(janela, { filters: [{ name: 'Catálogo CSV', extensions: ['csv'] }], properties: ['openFile'] });
  if (r.canceled) return null;
  const novos = somarCatalogo(mods.importarCSV(await fsp.readFile(r.filePaths[0], 'utf8')));
  log(`${novos} mod(s) importado(s) de ${path.basename(r.filePaths[0])}`, 'ok');
  return { ...(await estado()), novos };
});
comLog('catalogo:adicionar', async item => { somarCatalogo([item]); return estado(); });
comLog('catalogo:beta', async ({ mod, beta }) => {
  gravarJSON(dados('catalogo.json'), lerCatalogo().map(c => c.mod === mod ? { ...c, beta: !!beta } : c));
  log(`${mod}: ${beta ? 'seguindo pré-lançamentos (beta)' : 'voltou a seguir só lançamentos estáveis'}`);
  return estado();
});
comLog('catalogo:auto', async ({ mod, auto }) => {
  gravarJSON(dados('catalogo.json'), lerCatalogo().map(c => c.mod === mod ? { ...c, auto: !!auto } : c));
  log(`${mod}: ${auto ? 'instala sozinho mesmo com edições de código (sem conflito)' : 'pede confirmação quando você mudou código'}`);
  return estado();
});
comLog('catalogo:remover', async mod => { gravarJSON(dados('catalogo.json'), lerCatalogo().filter(c => c.mod.toLowerCase() !== String(mod).toLowerCase())); return estado(); });

// ---------- operacoes ----------
comLog('auditar', async () => {
  const c = contexto();
  log(`Verificando ${c.catalogo.length} mod(s) no GitHub${github.temToken() ? '' : ' (sem token: 60 consultas por hora)'}`);
  const r = await ops.auditar(c, p => enviar('progresso', { titulo: 'Consultando o GitHub', ...p }));
  const n = s => r.linhas.filter(l => l.status === s).length;
  log(`${n('atualizacao')} com atualização · ${n('em_dia')} em dia · ${n('indisponivel')} sem resposta · relatório em ${r.relatorio}`, n('indisponivel') ? 'aviso' : 'ok');
  const semResposta = r.linhas.find(l => l.status === 'indisponivel');
  if (semResposta) log(`Sem resposta não quer dizer desatualizado: ${semResposta.erro}`, 'aviso');
  return estado();
});
comLog('backup', async () => {
  const r = await ops.backupBR(contexto(), p => enviar('progresso', { titulo: 'Copiando traduções', ...p }));
  log(`Backup das traduções PT-BR: ${r.arquivos} arquivo(s) de ${r.mods} mod(s) em ${r.pasta}`, r.falhas.length ? 'aviso' : 'ok');
  r.falhas.forEach(f => log(`${f.mod}: FICOU FORA do backup (${f.erro})`, 'erro'));
  return r;
});
// Prepara a versao nova de um mod (baixa, mescla, gera o ZIP) e instala quando nao precisa de voce.
async function atualizarMod(mod, { instalar: deveInstalar = true } = {}) {
  const c = contexto(), item = c.catalogo.find(x => x.mod === mod);
  if (!item) throw new Error('Mod fora do catálogo: ' + mod);
  const rel = await ops.preparar({ ...c, mod, repo: item.repo, beta: !!item.beta, instalarSozinho: !!item.auto },
    etapa => enviar('progresso', { etapa, nome: mod.replace(/\.zip$/i, '') }));
  const v = `${rel.version_local} → ${rel.version_remota_moddesc}`;
  if (!deveInstalar || !rel.automatico) {
    if (deveInstalar) log(`${mod} (${v}): aguardando você. ${rel.motivoEspera}`, 'aviso');
    return { relatorio: rel, instalado: null };
  }
  enviar('progresso', { etapa: 'Instalando (backup do ZIP atual primeiro)', nome: mod.replace(/\.zip$/i, '') });
  const reg = await ops.instalar({ pastaMods: c.pastaMods, pastaTrabalho: c.pastaTrabalho, pasta: rel.pasta, jogoAberto });
  log(`${mod} atualizado (${v})${rel.traducoes_pendentes_total ? ` · ${rel.traducoes_pendentes_total} texto(s) novo(s) em inglês para traduzir` : ''}`, 'ok');
  return { relatorio: { ...rel, instalado: { em: reg.em, backup: reg.backup } }, instalado: reg };
}
const depois = async r => ({ ...r, ...(await estado()) });

comLog('simular', async mod => depois(await atualizarMod(mod, { instalar: false })));
comLog('atualizar', async mod => depois(await atualizarMod(mod)));
comLog('atualizar:tudo', async () => {
  if (await jogoAberto()) throw new Error('Feche o Farming Simulator antes de atualizar');
  const a = await auditoriaNoCanal(pastaTrabalho());
  const lista = a ? a.linhas.filter(l => l.status === 'atualizacao').map(l => l.mod) : [];
  if (!lista.length) { log('Nenhum mod com atualização. Clique em Verificar no GitHub antes.'); return depois({ resumo: { instalados: [], aguardando: [], conflitos: [], falhas: [] } }); }
  const resumo = { instalados: [], aguardando: [], conflitos: [], falhas: [] };
  for (let i = 0; i < lista.length; i++) {
    const mod = lista[i];
    enviar('progresso', { titulo: 'Atualizando', atual: i + 1, total: lista.length, nome: mod });
    try {
      const r = await atualizarMod(mod);
      if (r.instalado) resumo.instalados.push(mod);
      else (r.relatorio.categoria === 'conflito' ? resumo.conflitos : resumo.aguardando).push(mod);
    } catch (e) { resumo.falhas.push({ mod, erro: e.message }); log(`${mod}: ${e.message}`, 'erro'); }
  }
  log(`${resumo.instalados.length} atualizado(s) · ${resumo.aguardando.length} aguardando você · ${resumo.conflitos.length} com conflito · ${resumo.falhas.length} com falha`,
    resumo.falhas.length || resumo.conflitos.length ? 'aviso' : 'ok');
  return depois({ resumo });
});
// instalar uma atualizacao que estava aguardando voce (nunca uma com conflito)
comLog('instalar', async ({ pasta, lembrar }) => {
  const c = contexto(), rel = (await ops.listarSimulacoes(c.pastaTrabalho)).find(x => x.pasta === pasta);
  if (!rel) throw new Error('Atualização preparada não encontrada');
  if (lembrar) gravarJSON(dados('catalogo.json'), lerCatalogo().map(x => x.mod === rel.mod ? { ...x, auto: true } : x));
  const reg = await ops.instalar({ pastaMods: c.pastaMods, pastaTrabalho: c.pastaTrabalho, pasta, jogoAberto, confirmado: true });
  log(`${rel.mod} atualizado (${reg.de} → ${reg.para}) com a sua confirmação`, 'ok');
  return depois({ instalado: reg });
});
comLog('voltar', async mod => {
  const c = contexto();
  const reg = await ops.voltar({ pastaMods: c.pastaMods, pastaTrabalho: c.pastaTrabalho, mod, jogoAberto });
  log(`${mod} voltou para a versão ${reg.de}`, 'ok');
  return estado();
});
// textos que continuam em ingles no mod instalado pela ultima atualizacao
comLog('pendentes', async mod => {
  const c = contexto(), hist = await ops.lerHistorico(c.pastaTrabalho);
  const reg = [...hist].reverse().find(h => h.mod === mod && !h.volta && !h.desfeitoEm);
  if (!reg) return { lista: [], total: 0 };
  const r = await ops.pendentesAtuais({ pastaMods: c.pastaMods, mod, pasta: reg.pasta });
  return { ...r, pasta: reg.pasta, arquivoTxt: path.join(reg.pasta, 'traducoes_pendentes.txt') };
});
comLog('abrir:arquivo', async arq => {
  const pt = pastaTrabalho();
  if (!mods.dentro(pt, arq) || !fs.existsSync(arq)) throw new Error('Arquivo fora da pasta de trabalho');
  return shell.openPath(arq);
});

// ---------- modo administrador (versoes do app) ----------
comLog('admin:entrar', async chave => {
  chave = String(chave || '').trim();
  await producao.admin.eu(chave);
  chaveAdmin.gravar(chave);
  log('Modo administrador ativado. Este app passa a receber as versões de teste (vale ao reabrir).', 'ok');
  return true;
});
ipcMain.handle('admin:sair', () => { chaveAdmin.apagar(); log('Modo administrador desativado'); return true; });
comLog('admin:versoes', () => producao.admin.versoes(exigirChave()));
comLog('admin:promover', async tag => { const r = await producao.admin.promover(exigirChave(), tag); log(`Versão ${r.atual} promovida a oficial`, 'ok'); return r; });
comLog('admin:voltar', async () => { const r = await producao.admin.voltar(exigirChave()); log(`Versão oficial voltou para a ${r.atual}`, 'ok'); return r; });

// ---------- atualizacao automatica do proprio app ----------
// Versao oficial: a que voce promoveu no FraNerdServer. Canal teste (app com chave de admin):
// pre-lancamentos direto do GitHub. Se o servidor nao responder, usa as versoes estaveis do GitHub.
let atualizador = null;
function iniciarAtualizador() {
  if (!app.isPackaged) return;
  try { ({ autoUpdater: atualizador } = require('electron-updater')); } catch (_) { return; }
  const [owner, repo] = REPO().split('/'), noGithub = { provider: 'github', owner, repo };
  const teste = !!chaveAdmin.ler();
  let reserva = teste || !producao.ativo();
  atualizador.autoDownload = true;
  atualizador.allowPrerelease = teste;
  atualizador.setFeedURL(reserva ? noGithub : { provider: 'generic', url: producao.url() + '/v1/app' });
  atualizador.on('update-available', i => log(`Nova versão ${i.version}${teste ? ' (teste)' : ''} encontrada, baixando…`, 'aviso'));
  atualizador.on('download-progress', p => enviar('atualizacao', { fase: 'baixando', pct: Math.floor(p.percent) }));
  atualizador.on('update-downloaded', i => { log(`Versão ${i.version} pronta para instalar`, 'ok'); enviar('atualizacao', { fase: 'pronta', versao: i.version, teste }); });
  atualizador.on('error', e => {
    if (reserva) return log('Verificação de atualização falhou: ' + (e && e.message || e).split('\n')[0], 'aviso');
    reserva = true; atualizador.setFeedURL(noGithub); atualizador.checkForUpdates().catch(() => {});
  });
  atualizador.checkForUpdates().catch(() => {});
}
ipcMain.handle('app:reiniciar', () => { if (atualizador) atualizador.quitAndInstall(false, true); });

if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => { if (janela) { if (janela.isMinimized()) janela.restore(); janela.focus(); } });

app.whenReady().then(() => {
  producao.configurar(padrao().urlProducao, app.getVersion());
  github.configurar({ versao: app.getVersion(), tokenGithub: tokenGithub.ler() });
  criarJanela();
  setTimeout(iniciarAtualizador, 4000);
});
app.on('window-all-closed', () => app.quit());
