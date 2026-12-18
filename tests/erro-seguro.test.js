// O erro técnico não chega à tela; a mensagem feita para a pessoa continua igual. Roda sem banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { erroSeguro } = require('../src/erro-seguro.js');

async function pedir(status, corpo) {
  const app = express();
  app.use(erroSeguro);
  app.get('/x', (_req, res) => res.status(status).json(corpo));
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  const log = console.error; const linhas = []; console.error = (...a) => linhas.push(a.join(' '));
  try { return { corpo: await (await fetch(`http://127.0.0.1:${s.address().port}/x?cpf=123`)).json(), linhas }; } finally { console.error = log; s.close(); }
}

test('erro de banco, de conexão e de código vira frase clara com código, e o original vai para o log', async () => {
  for (const m of ['relation "fcr_fatura" does not exist', 'column c.vl_x does not exist', 'connect ECONNREFUSED 10.0.0.9:5432',
    'remaining connection slots are reserved for non-replication superuser connections', "Cannot read properties of undefined (reading 'id')",
    'timeout exceeded when trying to connect', 'Connection terminated due to connection timeout']) {
    const r = await pedir(500, { erro: m, ok: false });
    assert.match(r.corpo.erro, /avise a TI com o código [A-Z0-9]+/, m);
    assert.equal(r.corpo.ok, false, 'os outros campos ficam');
    assert.ok(r.linhas.some((l) => l.includes(m)), 'o original está no log');
    assert.ok(!r.linhas.some((l) => l.includes('cpf=')), 'o log não guarda os parâmetros do endereço');
  }
});

test('mensagem de negócio e resposta sem erro passam iguais', async () => {
  for (const m of ['Erro ao consultar a Receita Federal — tente novamente.', 'Boleto já pago em 10/12/2026.', 'Data fora do período aberto.', 'Timeout ao consultar a SEFAZ. Tente de novo.']) {
    assert.deepEqual((await pedir(500, { erro: m })).corpo, { erro: m });
  }
  assert.deepEqual((await pedir(200, { message: 'syntax error' })).corpo, { message: 'syntax error' });
  assert.deepEqual((await pedir(400, { error: 'Informe a data.' })).corpo, { error: 'Informe a data.' });
});
