// Erro técnico (SQL, tabela, conexão, caminho de arquivo) não chega a quem usa: vai para o log com um código, e a pessoa vê
// uma frase clara com o mesmo código para a TI achar. Mensagem escrita para a pessoa passa como está.
const CAMPOS = ['erro', 'error', 'message', 'mensagem', 'detail', 'details', 'detalhe', 'detalhes'];
const TECNICO = new RegExp([
  '(relation|column|function|operator|schema|type|table|constraint|index) .{0,200}(does not exist|is ambiguous|already exists)',
  'syntax error', 'violates .{0,40}constraint', 'duplicate key', 'permission denied', 'invalid input syntax', 'out of range',
  'deadlock', 'canceling statement', 'connection terminated', 'server closed the connection', 'timeout exceeded', 'query read timeout',
  'remaining connection slots', 'too many clients', 'password authentication', 'no pg_hba', 'self.signed certificate',
  '\\bE(CONNREFUSED|CONNRESET|TIMEDOUT|NOTFOUND|PIPE|NOENT|ACCES|AI_AGAIN)\\b', 'getaddrinfo', 'socket hang up',
  'cannot (read|set) propert', 'is not (a function|defined|iterable)', 'unexpected (token|end of)', '\\bORA-\\d{5}',
  '\\bselect\\b[\\s\\S]{1,400}\\bfrom\\b', '[A-Za-z]:\\\\', '/(opt|app|usr|home|var)/[\\w.-]+/',
].join('|'), 'i');

function limpar(corpo, codigo) {
  let tecnico = false;
  const saida = { ...corpo };
  for (const campo of CAMPOS) {
    const texto = typeof saida[campo] === 'string' ? saida[campo] : saida[campo] instanceof Error ? saida[campo].message : null;
    if (texto === null || !TECNICO.test(texto)) continue;
    tecnico = true;
    saida[campo] = `Não foi possível concluir agora. Tente de novo em instantes. Se continuar, avise a TI com o código ${codigo}.`;
  }
  return { tecnico, saida };
}

function erroSeguro(req, res, next) {
  const json = res.json.bind(res);
  res.json = (corpo) => {
    if (res.statusCode < 500 || !corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return json(corpo);
    const codigo = Math.random().toString(36).slice(2, 8).toUpperCase();
    const { tecnico, saida } = limpar(corpo, codigo);
    if (!tecnico) return json(corpo);
    const original = CAMPOS.map((c) => corpo[c]).filter(Boolean).map(String).join(' | ');
    console.error(`[erro ${codigo}] ${req.method} ${String(req.originalUrl || req.url).split('?')[0]}: ${original}`);
    return json(saida);
  };
  next();
}

module.exports = { erroSeguro, limpar };
