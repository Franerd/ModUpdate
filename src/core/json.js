// Leitura e gravacao dos arquivos JSON do app sem perder dados:
//  - grava num temporario e renomeia, para uma queda no meio nao deixar o arquivo pela metade;
//  - se um arquivo existente estiver ilegivel, guarda uma copia antes que ele seja regravado do zero.
const fs = require('fs');
const path = require('path');

const jaCopiados = new Set();
function ler(arq, padrao, aoCorromper = () => {}) {
  let t;
  try { t = fs.readFileSync(arq, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return padrao; throw e; }
  try { return JSON.parse(t.replace(/^\uFEFF/, '')); }
  catch (_) {
    if (!jaCopiados.has(arq)) {
      const copia = `${arq}.corrompido-${Date.now()}`;
      fs.copyFileSync(arq, copia);
      jaCopiados.add(arq);
      aoCorromper(copia);
    }
    return padrao;
  }
}
function gravar(arq, d) {
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  const tmp = `${arq}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2), 'utf8');
  fs.renameSync(tmp, arq);
  jaCopiados.delete(arq);
}

module.exports = { ler, gravar };
