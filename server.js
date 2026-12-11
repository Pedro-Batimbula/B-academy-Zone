const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const SEGREDO = process.env.SEGREDO || 'muda-este-segredo';
const ADMIN_SENHA = process.env.ADMIN_SENHA || 'admin123';
const WHATSAPP_ADMIN = '244937506463';
const PUBLIC = path.join(__dirname, 'public');
const AGENDA = path.join(__dirname, 'Agenda');
const DIAS = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];

if (!process.env.DATABASE_URL) {
  console.error('Falta a variável DATABASE_URL (string de ligação da Neon).');
  process.exit(1);
}
if (!process.env.ADMIN_SENHA) console.warn('AVISO: ADMIN_SENHA não definida, a usar "admin123". Muda isto.');
if (!process.env.SEGREDO) console.warn('AVISO: SEGREDO não definido. Define um valor longo e aleatório.');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DB_SSL === 'false' ? false : { rejectUnauthorized: false }
});

/* ---------- BASE DE DADOS ---------- */
async function iniciarDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS alunos (
      id SERIAL PRIMARY KEY,
      nome TEXT NOT NULL,
      numero TEXT UNIQUE NOT NULL,
      senha TEXT NOT NULL,
      instituicao TEXT NOT NULL,
      ano TEXT NOT NULL,
      criado_em TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS professores (
      id SERIAL PRIMARY KEY,
      nome TEXT NOT NULL,
      numero TEXT UNIQUE NOT NULL,
      senha TEXT NOT NULL,
      foto TEXT DEFAULT '',
      escola TEXT DEFAULT '',
      descricao TEXT DEFAULT '',
      criado_em TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS cursos (
      id SERIAL PRIMARY KEY,
      professor_id INT NOT NULL REFERENCES professores(id) ON DELETE CASCADE,
      titulo TEXT NOT NULL,
      descricao TEXT DEFAULT '',
      grupo BOOLEAN DEFAULT true,
      particular BOOLEAN DEFAULT true,
      criado_em TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS horarios (
      id SERIAL PRIMARY KEY,
      curso_id INT NOT NULL REFERENCES cursos(id) ON DELETE CASCADE,
      tipo TEXT NOT NULL CHECK (tipo IN ('grupo','particular')),
      dia TEXT NOT NULL,
      hora TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS inscricoes (
      id SERIAL PRIMARY KEY,
      aluno_id INT NOT NULL REFERENCES alunos(id) ON DELETE CASCADE,
      curso_id INT NOT NULL REFERENCES cursos(id) ON DELETE CASCADE,
      horario_id INT REFERENCES horarios(id) ON DELETE SET NULL,
      tipo TEXT NOT NULL CHECK (tipo IN ('grupo','particular')),
      valor INT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','activa','rejeitada')),
      criado_em TIMESTAMPTZ DEFAULT now(),
      UNIQUE (aluno_id, curso_id, tipo)
    );
    CREATE TABLE IF NOT EXISTS config (
      chave TEXT PRIMARY KEY,
      valor TEXT NOT NULL
    );
  `);
  await pool.query('ALTER TABLE cursos ADD COLUMN IF NOT EXISTS preco_grupo INT, ADD COLUMN IF NOT EXISTS preco_particular INT');
  await pool.query('ALTER TABLE horarios ADD COLUMN IF NOT EXISTS vagas INT NOT NULL DEFAULT 20');
  await pool.query('ALTER TABLE horarios ADD COLUMN IF NOT EXISTS privado BOOLEAN NOT NULL DEFAULT false');
  await pool.query(`CREATE TABLE IF NOT EXISTS pedidos_particulares (
    id SERIAL PRIMARY KEY,
    aluno_id INT NOT NULL REFERENCES alunos(id) ON DELETE CASCADE,
    curso_id INT NOT NULL REFERENCES cursos(id) ON DELETE CASCADE,
    disponibilidade TEXT NOT NULL,
    nota TEXT NOT NULL DEFAULT '',
    estado TEXT NOT NULL DEFAULT 'pedido' CHECK (estado IN ('pedido','proposta','aceite','recusada','cancelada')),
    prop_dia TEXT,
    prop_hora TEXT,
    prop_nota TEXT DEFAULT '',
    criado_em TIMESTAMPTZ DEFAULT now()
  )`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS pedido_aberto ON pedidos_particulares (aluno_id, curso_id) WHERE estado IN ('pedido','proposta')`);
  await pool.query(`ALTER TABLE alunos ADD COLUMN IF NOT EXISTS foto TEXT DEFAULT ''`);
  await pool.query(`CREATE TABLE IF NOT EXISTS testemunhos (
    id SERIAL PRIMARY KEY,
    aluno_id INT UNIQUE NOT NULL REFERENCES alunos(id) ON DELETE CASCADE,
    texto TEXT NOT NULL,
    estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','aprovado','rejeitado')),
    criado_em TIMESTAMPTZ DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS publicacoes (
    id SERIAL PRIMARY KEY,
    tipo TEXT NOT NULL CHECK (tipo IN ('aluno','professor','admin')),
    autor_id INT NOT NULL,
    texto TEXT NOT NULL,
    criado_em TIMESTAMPTZ DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS livros (
    id SERIAL PRIMARY KEY,
    titulo TEXT NOT NULL,
    autores TEXT NOT NULL,
    categoria TEXT NOT NULL,
    tema TEXT NOT NULL,
    data_pub DATE NOT NULL,
    link TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('professor','admin')),
    autor_id INT NOT NULL,
    criado_em TIMESTAMPTZ DEFAULT now()
  )`);
  await pool.query('ALTER TABLE livros ALTER COLUMN data_pub DROP NOT NULL');
  await pool.query(`CREATE TABLE IF NOT EXISTS codigos_professor (
    id SERIAL PRIMARY KEY,
    codigo TEXT UNIQUE NOT NULL,
    nota TEXT NOT NULL DEFAULT '',
    usado BOOLEAN NOT NULL DEFAULT false,
    criado_em TIMESTAMPTZ DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS codigos_app (
    id SERIAL PRIMARY KEY,
    codigo TEXT UNIQUE NOT NULL,
    app TEXT NOT NULL DEFAULT 'agenda',
    nota TEXT NOT NULL DEFAULT '',
    usos INT NOT NULL DEFAULT 0,
    usos_max INT NOT NULL DEFAULT 2,
    criado_em TIMESTAMPTZ DEFAULT now()
  )`);
  const codigo = process.env.CODIGO_PROFESSOR || 'PROF2026';
  await pool.query(`INSERT INTO config (chave, valor) VALUES ('codigo_professor', $1) ON CONFLICT DO NOTHING`, [codigo]);
  await pool.query(`INSERT INTO config (chave, valor) VALUES ('whatsapp_admin', $1) ON CONFLICT DO NOTHING`, [WHATSAPP_ADMIN]);
  await pool.query(`INSERT INTO config (chave, valor) VALUES ('preco_grupo', '2000') ON CONFLICT DO NOTHING`);
  await pool.query(`INSERT INTO config (chave, valor) VALUES ('preco_particular', '3000') ON CONFLICT DO NOTHING`);
  await pool.query(`INSERT INTO config (chave, valor) VALUES ('disciplinas', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(['Matemática', 'Física', 'Química', 'Programação', 'Ciência'])]);
}

/* ---------- SEGURANÇA ---------- */
function hashSenha(senha) {
  const sal = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(senha, sal, 64).toString('hex');
  return sal + ':' + h;
}
function verificarSenha(senha, guardado) {
  const [sal, h] = guardado.split(':');
  const novo = crypto.scryptSync(senha, sal, 64);
  const orig = Buffer.from(h, 'hex');
  return orig.length === novo.length && crypto.timingSafeEqual(orig, novo);
}
function criarToken(tipo, id) {
  const corpo = Buffer.from(JSON.stringify({ t: tipo, id, exp: Date.now() + 30 * 24 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
  return corpo + '.' + sig;
}
function lerToken(req) {
  const h = req.headers['authorization'] || '';
  if (!h.startsWith('Bearer ')) return null;
  const [corpo, sig] = h.slice(7).split('.');
  if (!corpo || !sig) return null;
  const esperado = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(esperado);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const d = JSON.parse(Buffer.from(corpo, 'base64url').toString());
    return d.exp > Date.now() ? d : null;
  } catch { return null; }
}
function exigir(req, res, tipo) {
  const t = lerToken(req);
  if (!t || t.t !== tipo) { json(res, 401, { erro: 'Sessão inválida.' }); return null; }
  return t;
}
function normalizarNumero(n) {
  let d = String(n || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('244')) d = d.slice(3);
  return /^9\d{8}$/.test(d) ? d : null;
}

/* ---------- UTILITÁRIOS HTTP ---------- */
function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let dados = '';
    req.on('data', c => {
      dados += c;
      if (dados.length > 2e6) { reject(new Error('Corpo demasiado grande')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(dados ? JSON.parse(dados) : {}); } catch { reject(new Error('JSON inválido')); }
    });
  });
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json'
};

/* ---------- APP PAGA (Agenda de Prioridades) ---------- */
function cookieApp(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)ba_app=([^;]+)/);
  if (!m) return null;
  const [corpo, sig] = m[1].split('.');
  if (!corpo || !sig) return null;
  const esperado = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(esperado);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { const d = JSON.parse(Buffer.from(corpo, 'base64url').toString()); return d.t === 'app' && d.exp > Date.now() ? d : null; }
  catch { return null; }
}
function criarCookieApp(req, id) {
  const corpo = Buffer.from(JSON.stringify({ t: 'app', id, exp: Date.now() + 365 * 24 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
  const seguro = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return 'ba_app=' + corpo + '.' + sig + '; Path=/agenda; Max-Age=31536000; HttpOnly; SameSite=Lax' + seguro;
}
const AGENDA_PUBLICOS = new Set(['manifest.json', 'sw.js', 'icon.svg', 'icon-192.png', 'icon-512.png', 'maskable-512.png']);
async function servirAgenda(req, res, caminho) {
  const enviar = (ficheiro, tipo) => fs.readFile(ficheiro, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': tipo || MIME[path.extname(ficheiro)] || 'application/octet-stream', 'Cache-Control': 'private, no-store' });
    res.end(data);
  });
  if (caminho === '/agenda' || caminho === '/agenda.html') { res.writeHead(302, { Location: '/agenda/' }); return res.end(); }
  const nome = decodeURIComponent(caminho.slice('/agenda/'.length));
  const e_pagina = nome === '' || nome === 'agenda.html';
  if (!e_pagina) {
    if (!AGENDA_PUBLICOS.has(nome)) { res.writeHead(404); return res.end('Não encontrado'); }
    return enviar(path.join(AGENDA, nome), nome.endsWith('.json') ? 'application/manifest+json' : null);
  }
  const c = cookieApp(req);
  let valido = false;
  if (c) { const r = await pool.query('SELECT 1 FROM codigos_app WHERE id=$1', [c.id]); valido = r.rowCount > 0; }
  if (!valido) return enviar(path.join(PUBLIC, 'agenda-activar.html'));
  enviar(path.join(AGENDA, 'agenda.html'), 'text/html; charset=utf-8');
}

/* ---------- PRÉ-VISUALIZAÇÃO AO PARTILHAR (WhatsApp, Facebook...) ---------- */
const NOME_SITE = process.env.NOME_SITE || 'B Academy Zone';
let Resvg = null;
try { ({ Resvg } = require('@resvg/resvg-js')); } catch { console.warn('AVISO: @resvg/resvg-js não instalado; sem imagens de pré-visualização.'); }
const cacheImg = new Map();
const xml = t => String(t == null ? '' : t).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
function quebrar(texto, max, linhas) {
  const palavras = String(texto || '').split(/\s+/).filter(Boolean), out = [];
  let l = '';
  for (const w of palavras) {
    if ((l + ' ' + w).trim().length > max && l) { out.push(l); l = w; } else l = (l + ' ' + w).trim();
  }
  if (l) out.push(l);
  if (out.length > linhas) { out.length = linhas; out[linhas - 1] = out[linhas - 1].slice(0, max - 1).replace(/\s+\S*$/, '') + '…'; }
  return out;
}
function cartaoSvg(d) {
  const titulo = quebrar(d.titulo, 22, 2), tam = titulo.length > 1 ? 54 : 62;
  const fotoOk = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(d.foto || '');
  const ini = (d.nome || '?').split(/\s+/).slice(0, 2).map(x => x[0]).join('').toUpperCase();
  const chips = (d.chips || []).slice(0, 3);
  let cx = 500;
  const chipsSvg = chips.map(c => {
    const w = Math.min(300, 34 + c.length * 13);
    const r = `<rect x="${cx}" y="446" width="${w}" height="44" rx="22" fill="rgba(250,204,21,.12)" stroke="#facc15" stroke-opacity=".6"/><text x="${cx + w / 2}" y="475" text-anchor="middle" font-size="22" fill="#fde68a" font-family="Inter">${xml(c)}</text>`;
    cx += w + 12; return r;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="Inter">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b1020"/><stop offset="1" stop-color="#1f2937"/></linearGradient>
<pattern id="gr" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M48 0H0V48" fill="none" stroke="#facc15" stroke-opacity=".06"/></pattern>
<clipPath id="c"><circle cx="250" cy="315" r="140"/></clipPath></defs>
<rect width="1200" height="630" fill="url(#g)"/><rect width="1200" height="630" fill="url(#gr)"/>
<g stroke="#facc15" stroke-opacity=".25" stroke-width="2" fill="none"><path d="M0 560h120l30-30h120"/><path d="M1200 140h-90l-30 30"/></g>
<g fill="none" stroke-linecap="round">
<circle cx="250" cy="315" r="205" stroke="#facc15" stroke-opacity=".45" stroke-width="2" stroke-dasharray="4 12"/>
<circle cx="250" cy="315" r="182" stroke="#facc15" stroke-opacity=".85" stroke-width="10" stroke-dasharray="2 8"/>
<path d="M250 148a167 167 0 0 1 145 84" stroke="#facc15" stroke-width="10"/><path d="M250 482a167 167 0 0 1-145-84" stroke="#facc15" stroke-width="10"/>
<path d="M417 315a167 167 0 0 1-84 145" stroke="#fff6bf" stroke-width="5" stroke-opacity=".8"/><path d="M83 315a167 167 0 0 1 84-145" stroke="#fff6bf" stroke-width="5" stroke-opacity=".8"/>
<circle cx="250" cy="315" r="146" stroke="#facc15" stroke-width="4"/></g>
${fotoOk ? `<image href="${d.foto}" x="110" y="175" width="280" height="280" preserveAspectRatio="xMidYMid slice" clip-path="url(#c)"/>`
  : `<circle cx="250" cy="315" r="140" fill="#1e293b"/><text x="250" y="342" text-anchor="middle" font-size="88" font-weight="700" fill="#facc15">${xml(ini)}</text>`}
<circle cx="64" cy="58" r="8" fill="#facc15"/><text x="84" y="68" font-size="30" font-weight="700" fill="#facc15">${xml(NOME_SITE)}</text>
<rect x="${1140 - 40 - d.etiqueta.length * 15}" y="34" width="${40 + d.etiqueta.length * 15}" height="44" rx="22" fill="rgba(250,204,21,.1)" stroke="#facc15" stroke-opacity=".6"/>
<text x="${1140 - 20 - d.etiqueta.length * 7.5}" y="63" text-anchor="middle" font-size="20" font-weight="700" fill="#fde68a" letter-spacing="3">${xml(d.etiqueta)}</text>
${titulo.map((l, i) => `<text x="500" y="${200 + i * (tam + 8)}" font-size="${tam}" font-weight="700" fill="${i === 0 ? '#ffffff' : '#facc15'}">${xml(l)}</text>`).join('')}
<text x="500" y="${titulo.length > 1 ? 330 : 280}" font-size="32" font-weight="700" fill="#facc15">${xml(d.linha2)}</text>
<text x="500" y="${titulo.length > 1 ? 372 : 322}" font-size="24" fill="#94a3b8">${xml(d.linha3)}</text>
${chipsSvg}
<text x="500" y="535" font-size="24" fill="#cbd5e1">${xml(d.rodape)}</text>
<rect x="0" y="566" width="1200" height="64" fill="#facc15"/>
<text x="600" y="608" text-anchor="middle" font-size="30" font-weight="700" fill="#111827">${xml(d.cta)}</text>
</svg>`;
}
function renderizar(chave, dados) {
  const c = cacheImg.get(chave);
  if (c && c.fim > Date.now()) return c.png;
  const png = new Resvg(cartaoSvg(dados), {
    fitTo: { mode: 'width', value: 1200 },
    font: { fontFiles: [path.join(__dirname, 'fonts', 'Inter-Regular.otf'), path.join(__dirname, 'fonts', 'Inter-Bold.otf')], loadSystemFonts: false, defaultFontFamily: 'Inter' }
  }).render().asPng();
  if (cacheImg.size > 200) cacheImg.clear();
  cacheImg.set(chave, { png, fim: Date.now() + 10 * 60 * 1000 });
  return png;
}
const baseUrl = req => (req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host;
async function dadosCurso(id) {
  const r = await pool.query(`SELECT c.id, c.titulo, c.descricao, c.grupo, c.particular, c.preco_grupo, c.preco_particular, p.nome, p.escola, p.foto
    FROM cursos c JOIN professores p ON p.id = c.professor_id WHERE c.id=$1`, [id]);
  if (!r.rowCount) return null;
  const c = r.rows[0];
  const cfg = {}; (await pool.query(`SELECT chave, valor FROM config WHERE chave IN ('preco_grupo','preco_particular')`)).rows.forEach(x => cfg[x.chave] = x.valor);
  const pg = c.preco_grupo ?? cfg.preco_grupo, pp = c.preco_particular ?? cfg.preco_particular;
  const partes = []; if (c.grupo && pg) partes.push('Grupo: ' + pg + ' Kz'); if (c.particular && pp) partes.push('Particular: ' + pp + ' Kz');
  return { id: c.id, etiqueta: 'CURSO', titulo: c.titulo, nome: c.nome, foto: c.foto, linha2: 'com ' + c.nome, linha3: c.escola || '',
    chips: [c.grupo && 'Aulas de grupo', c.particular && 'Aulas particulares'].filter(Boolean), rodape: partes.join('   ·   '), descricao: c.descricao || '' };
}
async function dadosProf(id) {
  const r = await pool.query('SELECT id, nome, escola, descricao, foto FROM professores WHERE id=$1', [id]);
  if (!r.rowCount) return null;
  const p = r.rows[0];
  const cs = await pool.query('SELECT titulo FROM cursos WHERE professor_id=$1 ORDER BY id LIMIT 3', [id]);
  return { id: p.id, etiqueta: 'PROFESSOR', titulo: p.nome, nome: p.nome, foto: p.foto, linha2: cs.rowCount ? 'Cursos disponíveis' : 'Professor', linha3: p.escola || '',
    chips: cs.rows.map(x => x.titulo.length > 20 ? x.titulo.slice(0, 19) + '…' : x.titulo), rodape: '', descricao: p.descricao || '' };
}
function paginaPartilha(req, res, d, tipo, destino) {
  const base = baseUrl(req), host = req.headers.host;
  const titulo = tipo === 'curso' ? d.titulo + ' com ' + d.nome : d.nome + ' · ' + NOME_SITE;
  const desc = (d.descricao || (tipo === 'curso' ? 'Inscreve-te neste curso em ' + NOME_SITE + '.' : 'Conhece os cursos deste professor em ' + NOME_SITE + '.')).replace(/\s+/g, ' ').slice(0, 180);
  const img = base + '/og/' + tipo + '/' + d.id + '.png';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
  res.end(`<!DOCTYPE html><html lang="pt"><head><meta charset="UTF-8"><title>${xml(titulo)}</title>
<meta property="og:type" content="website"><meta property="og:site_name" content="${xml(NOME_SITE)}">
<meta property="og:title" content="${xml(titulo)}"><meta property="og:description" content="${xml(desc)}">
<meta property="og:image" content="${img}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:url" content="${base}${req.url.split('?')[0]}"><meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0;url=${destino}"></head><body><script>location.replace(${JSON.stringify(destino)})</script>
<a href="${destino}">Abrir ${xml(host)}</a></body></html>`);
}
function servirEstatico(req, res) {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const ficheiro = path.normalize(path.join(PUBLIC, p));
  if (!ficheiro.startsWith(PUBLIC)) { res.writeHead(403); return res.end('Proibido'); }
  fs.readFile(ficheiro, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(ficheiro)] || 'application/octet-stream' });
    res.end(data);
  });
}

/* ---------- ROTAS FIXAS ---------- */
const rotas = {
  'GET /api/config/publica': async (req, res) => {
    const r = await pool.query(`SELECT chave, valor FROM config WHERE chave IN ('whatsapp_admin','preco_grupo','preco_particular','disciplinas')`);
    const o = {};
    r.rows.forEach(x => o[x.chave] = x.valor);
    json(res, 200, o);
  },

  /* ----- PÚBLICO: lista de cursos (com horários e foto do professor) ----- */
  'GET /api/cursos': async (req, res) => {
    const r = await pool.query(`
      SELECT c.id, c.titulo, c.descricao, c.grupo, c.particular, c.preco_grupo, c.preco_particular, p.id AS professor_id, p.nome AS professor, p.escola, p.foto,
        COALESCE(json_agg(json_build_object('tipo', h.tipo, 'dia', h.dia, 'hora', h.hora) ORDER BY h.id)
          FILTER (WHERE h.id IS NOT NULL AND NOT h.privado), '[]') AS horarios
      FROM cursos c
      JOIN professores p ON p.id = c.professor_id
      LEFT JOIN horarios h ON h.curso_id = c.id
      GROUP BY c.id, p.id
      ORDER BY c.id DESC`);
    json(res, 200, r.rows);
  },

  'POST /api/aluno/registo': async (req, res) => {
    const b = await lerCorpo(req);
    const nome = String(b.nome || '').trim();
    const numero = normalizarNumero(b.numero);
    const senha = String(b.senha || '');
    const instituicao = String(b.instituicao || '').trim();
    const ano = String(b.ano || '').trim();
    if (!nome || !instituicao || !ano) return json(res, 400, { erro: 'Preenche todos os campos.' });
    if (!numero) return json(res, 400, { erro: 'Número inválido (9 dígitos, começa por 9).' });
    if (senha.length < 4) return json(res, 400, { erro: 'A palavra-passe deve ter pelo menos 4 caracteres.' });
    const existe = await pool.query('SELECT 1 FROM alunos WHERE numero=$1', [numero]);
    if (existe.rowCount) return json(res, 409, { erro: 'Este número já tem conta.' });
    const r = await pool.query(
      'INSERT INTO alunos (nome, numero, senha, instituicao, ano) VALUES ($1,$2,$3,$4,$5) RETURNING id, nome, numero, instituicao, ano',
      [nome, numero, hashSenha(senha), instituicao, ano]
    );
    json(res, 201, { token: criarToken('aluno', r.rows[0].id), aluno: r.rows[0] });
  },

  'POST /api/aluno/login': async (req, res) => {
    const b = await lerCorpo(req);
    const numero = normalizarNumero(b.numero);
    const r = numero ? await pool.query('SELECT * FROM alunos WHERE numero=$1', [numero]) : { rowCount: 0 };
    if (!r.rowCount || !verificarSenha(String(b.senha || ''), r.rows[0].senha))
      return json(res, 401, { erro: 'Número ou palavra-passe incorrectos.' });
    const a = r.rows[0];
    json(res, 200, {
      token: criarToken('aluno', a.id),
      aluno: { id: a.id, nome: a.nome, numero: a.numero, instituicao: a.instituicao, ano: a.ano, foto: a.foto }
    });
  },

  /* ----- BIBLIOTECA (só com conta) ----- */
  'GET /api/livros': async (req, res) => {
    const t = lerToken(req);
    if (!t) return json(res, 401, { erro: 'Entra na tua conta para aceder à biblioteca.' });
    const r = await pool.query(`
      SELECT l.id, l.titulo, l.autores, l.categoria, l.tema, to_char(l.criado_em AT TIME ZONE 'Africa/Luanda', 'DD/MM/YYYY') AS data_pub, l.link,
             CASE WHEN l.tipo = 'admin' THEN NULL ELSE p.nome END AS enviado_por,
             COALESCE(l.tipo = $1 AND l.autor_id = $2, false) AS meu
      FROM livros l LEFT JOIN professores p ON l.tipo = 'professor' AND p.id = l.autor_id
      ORDER BY l.tema, l.titulo`, [t.t, t.id]);
    json(res, 200, r.rows);
  },

  'POST /api/livros': async (req, res) => {
    const t = lerToken(req);
    if (!t || !['professor', 'admin'].includes(t.t)) return json(res, 403, { erro: 'Só professores e administração enviam livros.' });
    const b = await lerCorpo(req);
    const [titulo, autores, categoria, tema, link] =
      ['titulo', 'autores', 'categoria', 'tema', 'link'].map(k => String(b[k] || '').trim());
    if (!titulo || !autores || !categoria || !tema) return json(res, 400, { erro: 'Preenche todos os campos.' });
    if (!/^https:\/\/\S+$/i.test(link)) return json(res, 400, { erro: 'O link deve começar por https://' });
    /* reaproveita a grafia de um tema ou categoria que já exista */
    const igual = async (col, v) => {
      const r = await pool.query(`SELECT ${col} AS v FROM livros WHERE lower(${col}) = lower($1) LIMIT 1`, [v]);
      return r.rowCount ? r.rows[0].v : v.charAt(0).toUpperCase() + v.slice(1);
    };
    await pool.query(
      'INSERT INTO livros (titulo, autores, categoria, tema, link, tipo, autor_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [titulo, autores, await igual('categoria', categoria), await igual('tema', tema), link, t.t, t.id]
    );
    json(res, 201, { ok: true });
  },

  /* ----- PUBLICAÇÕES ----- */
  'GET /api/publicacoes': async (req, res) => {
    const t = lerToken(req);
    const r = await pool.query(`
      SELECT x.id, x.tipo, x.texto, x.criado_em,
             COALESCE(a.nome, p.nome) AS nome, COALESCE(a.foto, p.foto) AS foto, p.id AS professor_id,
             COALESCE(x.tipo = $1 AND x.autor_id = $2, false) AS meu
      FROM publicacoes x
      LEFT JOIN alunos a ON x.tipo = 'aluno' AND a.id = x.autor_id
      LEFT JOIN professores p ON x.tipo = 'professor' AND p.id = x.autor_id
      WHERE x.tipo = 'admin' OR a.id IS NOT NULL OR p.id IS NOT NULL
      ORDER BY x.id DESC LIMIT 50`, [t ? t.t : null, t ? t.id : null]);
    json(res, 200, r.rows);
  },

  'POST /api/publicacoes': async (req, res) => {
    const t = lerToken(req);
    if (!t) return json(res, 401, { erro: 'Entra na tua conta para publicar.' });
    const b = await lerCorpo(req);
    const texto = String(b.texto || '').trim();
    if (texto.length < 2 || texto.length > 1000) return json(res, 400, { erro: 'A publicação deve ter entre 2 e 1000 caracteres.' });
    if (t.t !== 'admin') {
      const u = await pool.query(`SELECT 1 FROM publicacoes WHERE tipo=$1 AND autor_id=$2 AND criado_em > now() - interval '30 seconds'`, [t.t, t.id]);
      if (u.rowCount) return json(res, 429, { erro: 'Espera 30 segundos antes de publicar de novo.' });
    }
    await pool.query('INSERT INTO publicacoes (tipo, autor_id, texto) VALUES ($1,$2,$3)', [t.t, t.id, texto]);
    json(res, 201, { ok: true });
  },

  /* ----- TESTEMUNHOS ----- */
  'GET /api/testemunhos': async (req, res) => {
    const r = await pool.query(`
      SELECT t.id, t.texto, a.nome, a.instituicao, a.foto
      FROM testemunhos t JOIN alunos a ON a.id = t.aluno_id
      WHERE t.estado = 'aprovado' ORDER BY t.criado_em DESC LIMIT 12`);
    json(res, 200, r.rows);
  },

  'GET /api/aluno/testemunho': async (req, res) => {
    const t = exigir(req, res, 'aluno'); if (!t) return;
    const r = await pool.query('SELECT texto, estado FROM testemunhos WHERE aluno_id=$1', [t.id]);
    const i = await pool.query(`SELECT 1 FROM inscricoes WHERE aluno_id=$1 AND estado='activa' LIMIT 1`, [t.id]);
    json(res, 200, { pode: i.rowCount > 0, testemunho: r.rows[0] || null });
  },

  'POST /api/aluno/testemunho': async (req, res) => {
    const t = exigir(req, res, 'aluno'); if (!t) return;
    const b = await lerCorpo(req);
    const texto = String(b.texto || '').trim();
    if (texto.length < 10 || texto.length > 500) return json(res, 400, { erro: 'O testemunho deve ter entre 10 e 500 caracteres.' });
    const i = await pool.query(`SELECT 1 FROM inscricoes WHERE aluno_id=$1 AND estado='activa' LIMIT 1`, [t.id]);
    if (!i.rowCount) return json(res, 403, { erro: 'Só alunos com inscrição activa podem escrever um testemunho.' });
    await pool.query(
      `INSERT INTO testemunhos (aluno_id, texto) VALUES ($1,$2)
       ON CONFLICT (aluno_id) DO UPDATE SET texto = EXCLUDED.texto, estado = 'pendente', criado_em = now()`,
      [t.id, texto]
    );
    json(res, 201, { ok: true });
  },

  'GET /api/admin/testemunhos': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const r = await pool.query(`
      SELECT t.id, t.texto, t.estado, t.criado_em, a.nome, a.numero, a.instituicao
      FROM testemunhos t JOIN alunos a ON a.id = t.aluno_id
      ORDER BY (t.estado = 'pendente') DESC, t.criado_em DESC`);
    json(res, 200, r.rows);
  },

  /* ----- ALUNO: foto ----- */
  'PUT /api/aluno/foto': async (req, res) => {
    const t = exigir(req, res, 'aluno'); if (!t) return;
    const b = await lerCorpo(req);
    const foto = String(b.foto || '');
    if (foto && !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(foto)) return json(res, 400, { erro: 'Imagem inválida.' });
    if (foto.length > 400000) return json(res, 400, { erro: 'Foto demasiado grande.' });
    await pool.query('UPDATE alunos SET foto=$1 WHERE id=$2', [foto, t.id]);
    json(res, 200, { foto });
  },

  /* ----- ALUNO: inscrições ----- */
  'POST /api/aluno/inscricoes': async (req, res) => {
    const t = exigir(req, res, 'aluno'); if (!t) return;
    const b = await lerCorpo(req);
    const cursoId = parseInt(b.curso_id, 10);
    const horarioId = parseInt(b.horario_id, 10);
    const tipo = String(b.tipo || '');
    if (!cursoId || !horarioId || !['grupo', 'particular'].includes(tipo))
      return json(res, 400, { erro: 'Dados da inscrição inválidos.' });

    const c = await pool.query(
      `SELECT c.id, c.titulo, c.grupo, c.particular, p.nome AS professor
       FROM cursos c JOIN professores p ON p.id = c.professor_id WHERE c.id=$1`, [cursoId]);
    if (!c.rowCount) return json(res, 404, { erro: 'Curso não encontrado.' });
    if (!c.rows[0][tipo]) return json(res, 400, { erro: 'Este curso não oferece esse tipo de aula.' });

    const h = await pool.query('SELECT id, dia, hora FROM horarios WHERE id=$1 AND curso_id=$2 AND tipo=$3', [horarioId, cursoId, tipo]);
    if (!h.rowCount) return json(res, 400, { erro: 'Horário inválido.' });

    if (tipo === 'particular') {
      const oc = await pool.query(`SELECT 1 FROM inscricoes WHERE horario_id=$1 AND estado='activa'`, [horarioId]);
      if (oc.rowCount) return json(res, 409, { erro: 'Esse horário já está ocupado.' });
    }

    if (tipo === 'grupo') {
      const n = await pool.query(
        `SELECT (SELECT vagas FROM horarios WHERE id=$1) AS vagas, COUNT(*)::int AS n
         FROM inscricoes WHERE horario_id=$1 AND estado IN ('pendente','activa')`, [horarioId]);
      if (n.rows[0].n >= n.rows[0].vagas) return json(res, 409, { erro: 'Este horário já não tem vagas.' });
    }
    const pr = await pool.query(
      `SELECT COALESCE(preco_${tipo}, (SELECT valor::int FROM config WHERE chave=$2)) AS valor FROM cursos WHERE id=$1`,
      [cursoId, 'preco_' + tipo]
    );
    const valor = pr.rows[0].valor;

    try {
      const ex = await pool.query('SELECT id, estado FROM inscricoes WHERE aluno_id=$1 AND curso_id=$2 AND tipo=$3', [t.id, cursoId, tipo]);
      let id;
      if (ex.rowCount) {
        if (ex.rows[0].estado !== 'rejeitada')
          return json(res, 409, { erro: 'Já tens uma inscrição neste curso e tipo de aula.' });
        const u = await pool.query(
          `UPDATE inscricoes SET horario_id=$1, valor=$2, estado='pendente', criado_em=now() WHERE id=$3 RETURNING id`,
          [horarioId, valor, ex.rows[0].id]
        );
        id = u.rows[0].id;
      } else {
        const i = await pool.query(
          'INSERT INTO inscricoes (aluno_id, curso_id, horario_id, tipo, valor) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [t.id, cursoId, horarioId, tipo, valor]
        );
        id = i.rows[0].id;
      }
      json(res, 201, {
        inscricao: {
          id, tipo, valor, estado: 'pendente',
          curso_titulo: c.rows[0].titulo, professor: c.rows[0].professor,
          dia: h.rows[0].dia, hora: h.rows[0].hora
        }
      });
    } catch (e) {
      if (e.code === '23505') return json(res, 409, { erro: 'Já tens uma inscrição neste curso e tipo de aula.' });
      throw e;
    }
  },

  'GET /api/aluno/inscricoes': async (req, res) => {
    const t = exigir(req, res, 'aluno'); if (!t) return;
    const r = await pool.query(`
      SELECT i.id, i.tipo, i.valor, i.estado, i.criado_em,
             c.id AS curso_id, c.titulo AS curso_titulo,
             p.nome AS professor, p.escola, h.dia, h.hora,
             CASE WHEN i.estado = 'activa' THEN p.numero END AS professor_numero
      FROM inscricoes i
      JOIN cursos c ON c.id = i.curso_id
      JOIN professores p ON p.id = c.professor_id
      LEFT JOIN horarios h ON h.id = i.horario_id
      WHERE i.aluno_id = $1
      ORDER BY i.criado_em DESC`, [t.id]);
    json(res, 200, r.rows);
  },

  'POST /api/professor/registo': async (req, res) => {
    const b = await lerCorpo(req);
    const nome = String(b.nome || '').trim();
    const numero = normalizarNumero(b.numero);
    const senha = String(b.senha || '');
    const escola = String(b.escola || '').trim();
    const descricao = String(b.descricao || '').trim();
    const codigo = String(b.codigo || '').trim().toUpperCase();
    const cod = await pool.query('SELECT 1 FROM codigos_professor WHERE codigo=$1 AND usado=false', [codigo]);
    if (!cod.rowCount) return json(res, 403, { erro: 'Código inválido ou já usado. Pede um código novo à administração.' });
    if (!nome || !escola) return json(res, 400, { erro: 'Preenche nome e escola.' });
    if (!numero) return json(res, 400, { erro: 'Número inválido (9 dígitos, começa por 9).' });
    if (senha.length < 4) return json(res, 400, { erro: 'A palavra-passe deve ter pelo menos 4 caracteres.' });
    const existe = await pool.query('SELECT 1 FROM professores WHERE numero=$1', [numero]);
    if (existe.rowCount) return json(res, 409, { erro: 'Este número já tem conta.' });
    const gasto = await pool.query('UPDATE codigos_professor SET usado=true WHERE codigo=$1 AND usado=false', [codigo]);
    if (!gasto.rowCount) return json(res, 403, { erro: 'Código inválido ou já usado. Pede um código novo à administração.' });
    let r;
    try {
      r = await pool.query(
        'INSERT INTO professores (nome, numero, senha, escola, descricao) VALUES ($1,$2,$3,$4,$5) RETURNING id, nome, numero, escola, descricao, foto',
        [nome, numero, hashSenha(senha), escola, descricao]
      );
    } catch (e) {
      await pool.query('UPDATE codigos_professor SET usado=false WHERE codigo=$1', [codigo]);
      throw e;
    }
    json(res, 201, { token: criarToken('professor', r.rows[0].id), professor: r.rows[0] });
  },

  'POST /api/professor/login': async (req, res) => {
    const b = await lerCorpo(req);
    const numero = normalizarNumero(b.numero);
    const r = numero ? await pool.query('SELECT * FROM professores WHERE numero=$1', [numero]) : { rowCount: 0 };
    if (!r.rowCount || !verificarSenha(String(b.senha || ''), r.rows[0].senha))
      return json(res, 401, { erro: 'Número ou palavra-passe incorrectos.' });
    const p = r.rows[0];
    json(res, 200, {
      token: criarToken('professor', p.id),
      professor: { id: p.id, nome: p.nome, numero: p.numero, escola: p.escola, descricao: p.descricao, foto: p.foto }
    });
  },

  'POST /api/admin/login': async (req, res) => {
    const b = await lerCorpo(req);
    const a = Buffer.from(String(b.senha || '')), c = Buffer.from(ADMIN_SENHA);
    if (a.length !== c.length || !crypto.timingSafeEqual(a, c))
      return json(res, 401, { erro: 'Palavra-passe de admin incorrecta.' });
    json(res, 200, { token: criarToken('admin', 0) });
  },

  /* ----- ADMIN: definições ----- */
  'GET /api/admin/config': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const r = await pool.query('SELECT chave, valor FROM config');
    const o = {};
    r.rows.forEach(x => o[x.chave] = x.valor);
    json(res, 200, o);
  },

  'PUT /api/admin/config': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const b = await lerCorpo(req);
    const grupo = Number(b.preco_grupo), particular = Number(b.preco_particular);
    const numero = normalizarNumero(b.whatsapp_admin);
    if (![grupo, particular].every(v => Number.isInteger(v) && v > 0 && v <= 10000000))
      return json(res, 400, { erro: 'Preços inválidos.' });
    if (!numero) return json(res, 400, { erro: 'Número de WhatsApp inválido (9 dígitos, começa por 9).' });
    const novos = { preco_grupo: String(grupo), preco_particular: String(particular), whatsapp_admin: '244' + numero };
    if (b.disciplinas !== undefined) {
      const lista = [...new Set(String(b.disciplinas).split(/[,\n]/).map(x => x.trim().slice(0, 30)).filter(Boolean))].slice(0, 12);
      if (!lista.length) return json(res, 400, { erro: 'Indica pelo menos uma disciplina.' });
      novos.disciplinas = JSON.stringify(lista);
    }
    for (const [chave, valor] of Object.entries(novos)) {
      await pool.query('INSERT INTO config (chave, valor) VALUES ($1,$2) ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor', [chave, valor]);
    }
    json(res, 200, novos);
  },

  /* ----- ADMIN: códigos pessoais de professor ----- */
  'GET /api/admin/codigos': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const r = await pool.query('SELECT id, codigo, nota, usado, criado_em FROM codigos_professor ORDER BY id DESC LIMIT 100');
    json(res, 200, r.rows);
  },

  'POST /api/admin/codigos': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const b = await lerCorpo(req);
    const nota = String(b.nota || '').trim().slice(0, 100);
    const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bloco = () => Array.from(crypto.randomBytes(4), x => letras[x % letras.length]).join('');
    const codigo = 'PROF-' + bloco() + '-' + bloco();
    await pool.query('INSERT INTO codigos_professor (codigo, nota) VALUES ($1,$2)', [codigo, nota]);
    json(res, 201, { codigo, nota });
  },

  /* ----- APP PAGA: activar com código de compra ----- */
  'POST /api/app/activar': async (req, res) => {
    const b = await lerCorpo(req);
    const codigo = String(b.codigo || '').trim().toUpperCase().slice(0, 40);
    if (!codigo) return json(res, 400, { erro: 'Escreve o código de compra.' });
    const r = await pool.query('UPDATE codigos_app SET usos = usos + 1 WHERE codigo=$1 AND usos < usos_max RETURNING id', [codigo]);
    if (!r.rowCount) {
      const e = await pool.query('SELECT 1 FROM codigos_app WHERE codigo=$1', [codigo]);
      return json(res, e.rowCount ? 403 : 404, { erro: e.rowCount ? 'Este código já foi usado no máximo de dispositivos. Fala connosco no WhatsApp.' : 'Código inválido.' });
    }
    res.setHeader('Set-Cookie', criarCookieApp(req, r.rows[0].id));
    json(res, 200, { ok: true });
  },

  /* ----- ADMIN: códigos de compra da app ----- */
  'GET /api/admin/app-codigos': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const r = await pool.query('SELECT id, codigo, app, nota, usos, usos_max, criado_em FROM codigos_app ORDER BY id DESC LIMIT 100');
    json(res, 200, r.rows);
  },

  'POST /api/admin/app-codigos': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const b = await lerCorpo(req);
    const nota = String(b.nota || '').trim().slice(0, 100);
    const usosMax = Math.min(5, Math.max(1, parseInt(b.usos_max, 10) || 2));
    const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bloco = () => Array.from(crypto.randomBytes(4), x => letras[x % letras.length]).join('');
    const codigo = 'AGENDA-' + bloco() + '-' + bloco();
    await pool.query('INSERT INTO codigos_app (codigo, nota, usos_max) VALUES ($1,$2,$3)', [codigo, nota, usosMax]);
    json(res, 201, { codigo, nota, usos_max: usosMax });
  },

  /* ----- ADMIN: cursos e preços ----- */
  'GET /api/admin/cursos': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const r = await pool.query(`
      SELECT c.id, c.titulo, c.grupo, c.particular, c.preco_grupo, c.preco_particular, p.nome AS professor
      FROM cursos c JOIN professores p ON p.id = c.professor_id ORDER BY c.titulo`);
    json(res, 200, r.rows);
  },

  /* ----- ADMIN: contas ----- */
  'GET /api/admin/contas': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const p = await pool.query(`
      SELECT p.id, p.nome, p.numero, p.escola, p.criado_em,
        (SELECT COUNT(*)::int FROM cursos c WHERE c.professor_id = p.id) AS cursos,
        (SELECT COUNT(*)::int FROM inscricoes i JOIN cursos c ON c.id = i.curso_id
          WHERE c.professor_id = p.id AND i.estado = 'activa') AS activas
      FROM professores p ORDER BY p.criado_em DESC`);
    const a = await pool.query(`
      SELECT a.id, a.nome, a.numero, a.instituicao, a.ano, a.criado_em,
        (SELECT COUNT(*)::int FROM inscricoes i WHERE i.aluno_id = a.id) AS inscricoes,
        (SELECT COUNT(*)::int FROM inscricoes i WHERE i.aluno_id = a.id AND i.estado = 'activa') AS activas
      FROM alunos a ORDER BY a.criado_em DESC`);
    json(res, 200, { professores: p.rows, alunos: a.rows });
  },

  /* ----- ADMIN: inscrições ----- */
  'GET /api/admin/inscricoes': async (req, res) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const r = await pool.query(`
      SELECT i.id, i.tipo, i.valor, i.estado, i.criado_em,
             a.nome AS aluno, a.numero AS aluno_numero, a.instituicao, a.ano,
             c.titulo AS curso_titulo, p.nome AS professor, h.dia, h.hora
      FROM inscricoes i
      JOIN alunos a ON a.id = i.aluno_id
      JOIN cursos c ON c.id = i.curso_id
      JOIN professores p ON p.id = c.professor_id
      LEFT JOIN horarios h ON h.id = i.horario_id
      ORDER BY (i.estado = 'pendente') DESC, i.criado_em DESC`);
    json(res, 200, r.rows);
  },

  /* ----- PARTICULAR: pedidos de horário ----- */
  'POST /api/aluno/pedidos': async (req, res) => {
    const t = exigir(req, res, 'aluno'); if (!t) return;
    const b = await lerCorpo(req);
    const cursoId = parseInt(b.curso_id, 10);
    const disp = String(b.disponibilidade || '').trim().slice(0, 500);
    const nota = String(b.nota || '').trim().slice(0, 500);
    if (!cursoId || disp.length < 5) return json(res, 400, { erro: 'Indica os dias e as horas em que estás livre.' });
    const c = await pool.query('SELECT particular FROM cursos WHERE id=$1', [cursoId]);
    if (!c.rowCount || !c.rows[0].particular) return json(res, 400, { erro: 'Este curso não tem aulas particulares.' });
    const ins = await pool.query(`SELECT 1 FROM inscricoes WHERE aluno_id=$1 AND curso_id=$2 AND tipo='particular' AND estado<>'rejeitada'`, [t.id, cursoId]);
    if (ins.rowCount) return json(res, 409, { erro: 'Já tens uma inscrição particular neste curso.' });
    try {
      const r = await pool.query('INSERT INTO pedidos_particulares (aluno_id, curso_id, disponibilidade, nota) VALUES ($1,$2,$3,$4) RETURNING id', [t.id, cursoId, disp, nota]);
      json(res, 201, { id: r.rows[0].id });
    } catch (e) {
      if (e.code === '23505') return json(res, 409, { erro: 'Já tens um pedido em aberto neste curso.' });
      throw e;
    }
  },

  'GET /api/aluno/pedidos': async (req, res) => {
    const t = exigir(req, res, 'aluno'); if (!t) return;
    const r = await pool.query(`
      SELECT q.id, q.curso_id, q.disponibilidade, q.nota, q.estado, q.prop_dia, q.prop_hora, q.prop_nota, q.criado_em,
             c.titulo AS curso_titulo, p.nome AS professor
      FROM pedidos_particulares q
      JOIN cursos c ON c.id = q.curso_id
      JOIN professores p ON p.id = c.professor_id
      WHERE q.aluno_id = $1 ORDER BY q.id DESC`, [t.id]);
    json(res, 200, r.rows);
  },

  'GET /api/professor/pedidos': async (req, res) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const r = await pool.query(`
      SELECT q.id, q.disponibilidade, q.nota, q.estado, q.prop_dia, q.prop_hora, q.prop_nota, q.criado_em,
             c.titulo AS curso_titulo, a.nome, a.numero, a.instituicao, a.ano
      FROM pedidos_particulares q
      JOIN cursos c ON c.id = q.curso_id
      JOIN alunos a ON a.id = q.aluno_id
      WHERE c.professor_id = $1
      ORDER BY (q.estado = 'pedido') DESC, q.id DESC`, [t.id]);
    json(res, 200, r.rows);
  },

  'GET /api/eu': async (req, res) => {
    const t = lerToken(req);
    if (!t) return json(res, 401, { erro: 'Sessão inválida.' });
    if (t.t === 'admin') return json(res, 200, { tipo: 'admin' });
    const tabela = t.t === 'aluno' ? 'alunos' : 'professores';
    const campos = t.t === 'aluno' ? 'id, nome, numero, instituicao, ano, foto' :
 'id, nome, numero, escola, descricao, foto';
    const r = await pool.query(`SELECT ${campos} FROM ${tabela} WHERE id=$1`, [t.id]);
    if (!r.rowCount) return json(res, 401, { erro: 'Conta não encontrada.' });
    json(res, 200, { tipo: t.t, dados: r.rows[0] });
  },

  /* ----- PROFESSOR: alunos (só inscrições activas) ----- */
  'GET /api/professor/alunos': async (req, res) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const r = await pool.query(`
      SELECT i.id, i.tipo, a.nome, a.numero, a.instituicao, a.ano, a.foto,
             c.titulo AS curso_titulo, h.dia, h.hora
      FROM inscricoes i
      JOIN alunos a ON a.id = i.aluno_id
      JOIN cursos c ON c.id = i.curso_id
      LEFT JOIN horarios h ON h.id = i.horario_id
      WHERE c.professor_id = $1 AND i.estado = 'activa'
      ORDER BY c.titulo, a.nome`, [t.id]);
    json(res, 200, r.rows);
  },

  /* ----- PROFESSOR: perfil ----- */
  'GET /api/professor/perfil': async (req, res) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const r = await pool.query('SELECT id, nome, numero, escola, descricao, foto FROM professores WHERE id=$1', [t.id]);
    if (!r.rowCount) return json(res, 404, { erro: 'Conta não encontrada.' });
    json(res, 200, r.rows[0]);
  },

  'PUT /api/professor/perfil': async (req, res) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const b = await lerCorpo(req);
    const nome = String(b.nome || '').trim();
    const escola = String(b.escola || '').trim();
    const descricao = String(b.descricao || '').trim();
    const foto = String(b.foto || '');
    if (!nome || !escola) return json(res, 400, { erro: 'Nome e escola são obrigatórios.' });
    if (foto.length > 400000) return json(res, 400, { erro: 'Foto demasiado grande.' });
    const r = await pool.query(
      'UPDATE professores SET nome=$1, escola=$2, descricao=$3, foto=$4 WHERE id=$5 RETURNING id, nome, numero, escola, descricao, foto',
      [nome, escola, descricao, foto, t.id]
    );
    json(res, 200, r.rows[0]);
  },

  /* ----- PROFESSOR: cursos ----- */
  'GET /api/professor/cursos': async (req, res) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const r = await pool.query(`
      SELECT c.id, c.titulo, c.descricao, c.grupo, c.particular,
        COALESCE(json_agg(json_build_object('id', h.id, 'tipo', h.tipo, 'dia', h.dia, 'hora', h.hora, 'vagas', h.vagas, 'inscritos', (SELECT COUNT(*)::int FROM inscricoes i WHERE i.horario_id = h.id AND i.estado IN ('pendente','activa')))) ORDER BY h.id)
          FILTER (WHERE h.id IS NOT NULL), '[]') AS horarios
      FROM cursos c LEFT JOIN horarios h ON h.curso_id = c.id
      WHERE c.professor_id = $1
      GROUP BY c.id ORDER BY c.id DESC`, [t.id]);
    json(res, 200, r.rows);
  },

  'POST /api/professor/cursos': async (req, res) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const b = await lerCorpo(req);
    const titulo = String(b.titulo || '').trim();
    const descricao = String(b.descricao || '').trim();
    const grupo = !!b.grupo, particular = !!b.particular;
    if (!titulo) return json(res, 400, { erro: 'Indica o título do curso.' });
    if (!grupo && !particular) return json(res, 400, { erro: 'Escolhe grupo, particular ou ambos.' });
    const r = await pool.query(
      'INSERT INTO cursos (professor_id, titulo, descricao, grupo, particular) VALUES ($1,$2,$3,$4,$5) RETURNING id, titulo, descricao, grupo, particular',
      [t.id, titulo, descricao, grupo, particular]
    );
    json(res, 201, { ...r.rows[0], horarios: [] });
  }
};

/* ---------- ROTAS COM PARÂMETROS ---------- */
const rotasDin = [
  ['GET', /^\/c\/(\d+)$/, async (req, res, m) => {
    const d = await dadosCurso(m[1]);
    if (!d) { res.writeHead(302, { Location: '/' }); return res.end(); }
    paginaPartilha(req, res, d, 'curso', '/?curso=' + d.id);
  }],
  ['GET', /^\/p\/(\d+)$/, async (req, res, m) => {
    const d = await dadosProf(m[1]);
    if (!d) { res.writeHead(302, { Location: '/' }); return res.end(); }
    paginaPartilha(req, res, d, 'prof', '/professor-publico.html?id=' + d.id);
  }],
  ['GET', /^\/og\/(curso|prof)\/(\d+)\.png$/, async (req, res, m) => {
    if (!Resvg) { res.writeHead(404); return res.end(); }
    const d = m[1] === 'curso' ? await dadosCurso(m[2]) : await dadosProf(m[2]);
    if (!d) { res.writeHead(404); return res.end(); }
    d.cta = 'Inscreve-te em ' + req.headers.host;
    const png = renderizar(m[1] + m[2] + '|' + d.titulo + d.rodape + (d.foto || '').length, d);
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=600' });
    res.end(png);
  }],
  ['DELETE', /^\/api\/admin\/app-codigos\/(\d+)$/, async (req, res, m) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const r = await pool.query('DELETE FROM codigos_app WHERE id=$1', [m[1]]);
    if (!r.rowCount) return json(res, 404, { erro: 'Código não encontrado.' });
    json(res, 200, { ok: true });
  }],
  /* ----- BIBLIOTECA: apagar (quem enviou ou admin) ----- */
  ['DELETE', /^\/api\/livros\/(\d+)$/, async (req, res, m) => {
    const t = lerToken(req);
    if (!t) return json(res, 401, { erro: 'Sessão inválida.' });
    const r = t.t === 'admin'
      ? await pool.query('DELETE FROM livros WHERE id=$1', [m[1]])
      : await pool.query('DELETE FROM livros WHERE id=$1 AND tipo=$2 AND autor_id=$3', [m[1], t.t, t.id]);
    if (!r.rowCount) return json(res, 404, { erro: 'Livro não encontrado.' });
    json(res, 200, { ok: true });
  }],

  /* ----- PUBLICAÇÕES: apagar (autor ou admin) ----- */
  ['DELETE', /^\/api\/publicacoes\/(\d+)$/, async (req, res, m) => {
    const t = lerToken(req);
    if (!t) return json(res, 401, { erro: 'Sessão inválida.' });
    const r = t.t === 'admin'
      ? await pool.query('DELETE FROM publicacoes WHERE id=$1', [m[1]])
      : await pool.query('DELETE FROM publicacoes WHERE id=$1 AND tipo=$2 AND autor_id=$3', [m[1], t.t, t.id]);
    if (!r.rowCount) return json(res, 404, { erro: 'Publicação não encontrada.' });
    json(res, 200, { ok: true });
  }],

  /* ----- ADMIN: aprovar ou rejeitar testemunho ----- */
  ['PUT', /^\/api\/admin\/testemunhos\/(\d+)$/, async (req, res, m) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const b = await lerCorpo(req);
    const estado = String(b.estado || '');
    if (!['aprovado', 'rejeitado'].includes(estado)) return json(res, 400, { erro: 'Estado inválido.' });
    const r = await pool.query('UPDATE testemunhos SET estado=$1 WHERE id=$2', [estado, m[1]]);
    if (!r.rowCount) return json(res, 404, { erro: 'Testemunho não encontrado.' });
    json(res, 200, { ok: true });
  }],

  /* ----- PÚBLICO: página do professor (sem contacto) ----- */
  ['GET', /^\/api\/professores\/(\d+)$/, async (req, res, m) => {
    const p = await pool.query('SELECT id, nome, escola, descricao, foto FROM professores WHERE id=$1', [m[1]]);
    if (!p.rowCount) return json(res, 404, { erro: 'Professor não encontrado.' });
    const c = await pool.query(`
      SELECT c.id, c.titulo, c.descricao, c.grupo, c.particular, c.preco_grupo, c.preco_particular,
        COALESCE(json_agg(json_build_object('tipo', h.tipo, 'dia', h.dia, 'hora', h.hora) ORDER BY h.id)
          FILTER (WHERE h.id IS NOT NULL), '[]') AS horarios
      FROM cursos c LEFT JOIN horarios h ON h.curso_id = c.id
      WHERE c.professor_id = $1 GROUP BY c.id ORDER BY c.id DESC`, [m[1]]);
    json(res, 200, { ...p.rows[0], cursos: c.rows });
  }],
  /* ----- ADMIN: confirmar ou rejeitar inscrição ----- */
  ['PUT', /^\/api\/admin\/inscricoes\/(\d+)$/, async (req, res, m) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const b = await lerCorpo(req);
    const estado = String(b.estado || '');
    if (!['activa', 'rejeitada'].includes(estado)) return json(res, 400, { erro: 'Estado inválido.' });
    const i = await pool.query('SELECT tipo, horario_id FROM inscricoes WHERE id=$1', [m[1]]);
    if (!i.rowCount) return json(res, 404, { erro: 'Inscrição não encontrada.' });
    const { tipo, horario_id } = i.rows[0];
    if (estado === 'activa' && tipo === 'particular' && horario_id) {
      const oc = await pool.query(
        `SELECT 1 FROM inscricoes WHERE horario_id=$1 AND estado='activa' AND id<>$2`,
        [horario_id, m[1]]
      );
      if (oc.rowCount) return json(res, 409, { erro: 'Esse horário particular já está ocupado por outro aluno.' });
    }
    const r = await pool.query('UPDATE inscricoes SET estado=$1 WHERE id=$2 RETURNING id, estado', [estado, m[1]]);
    json(res, 200, r.rows[0]);
  }],

  /* ----- ADMIN: preços de um curso ----- */
  ['PUT', /^\/api\/admin\/cursos\/(\d+)\/precos$/, async (req, res, m) => {
    const t = exigir(req, res, 'admin'); if (!t) return;
    const b = await lerCorpo(req);
    const valores = [b.preco_grupo, b.preco_particular].map(v => String(v || '').trim() === '' ? null : Number(v));
    if (valores.some(v => v !== null && !(Number.isInteger(v) && v > 0 && v <= 10000000)))
      return json(res, 400, { erro: 'Preço inválido.' });
    const r = await pool.query('UPDATE cursos SET preco_grupo=$1, preco_particular=$2 WHERE id=$3', [...valores, m[1]]);
    if (!r.rowCount) return json(res, 404, { erro: 'Curso não encontrado.' });
    json(res, 200, { ok: true });
  }],

  /* ----- PÚBLICO: detalhe do curso (sem contacto do professor) ----- */
  ['GET', /^\/api\/cursos\/(\d+)$/, async (req, res, m) => {
    const c = await pool.query(`
      SELECT c.id, c.titulo, c.descricao, c.grupo, c.particular,
             c.preco_grupo, c.preco_particular, p.id AS professor_id, p.nome AS professor, p.escola, p.descricao AS professor_descricao, p.foto
      FROM cursos c JOIN professores p ON p.id = c.professor_id
      WHERE c.id = $1`, [m[1]]);
    if (!c.rowCount) return json(res, 404, { erro: 'Curso não encontrado.' });
    const h = await pool.query(`
      SELECT h.id, h.tipo, h.dia, h.hora,
        (h.tipo = 'particular' AND EXISTS (
          SELECT 1 FROM inscricoes i WHERE i.horario_id = h.id AND i.estado = 'activa'
        )) OR (h.tipo = 'grupo' AND (SELECT COUNT(*) FROM inscricoes i2 WHERE i2.horario_id = h.id AND i2.estado IN ('pendente','activa')) >= h.vagas) AS ocupado,
        h.vagas,
        (SELECT COUNT(*)::int FROM inscricoes i3 WHERE i3.horario_id = h.id AND i3.estado IN ('pendente','activa')) AS inscritos
      FROM horarios h WHERE h.curso_id = $1 AND NOT h.privado ORDER BY h.id`, [m[1]]);
    let minhas = [];
    const t = lerToken(req);
    if (t && t.t === 'aluno') {
      const mi = await pool.query('SELECT tipo, estado, horario_id FROM inscricoes WHERE aluno_id=$1 AND curso_id=$2', [t.id, m[1]]);
      minhas = mi.rows;
    }
    json(res, 200, { ...c.rows[0], horarios: h.rows, minhas });
  }],

  ['PUT', /^\/api\/professor\/cursos\/(\d+)$/, async (req, res, m) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const b = await lerCorpo(req);
    const titulo = String(b.titulo || '').trim();
    const descricao = String(b.descricao || '').trim();
    const grupo = !!b.grupo, particular = !!b.particular;
    if (!titulo) return json(res, 400, { erro: 'Indica o título do curso.' });
    if (!grupo && !particular) return json(res, 400, { erro: 'Escolhe grupo, particular ou ambos.' });
    const r = await pool.query(
      'UPDATE cursos SET titulo=$1, descricao=$2, grupo=$3, particular=$4 WHERE id=$5 AND professor_id=$6 RETURNING id, titulo, descricao, grupo, particular',
      [titulo, descricao, grupo, particular, m[1], t.id]
    );
    if (!r.rowCount) return json(res, 404, { erro: 'Curso não encontrado.' });
    if (!grupo) await pool.query(`DELETE FROM horarios WHERE curso_id=$1 AND tipo='grupo'`, [m[1]]);
    if (!particular) await pool.query(`DELETE FROM horarios WHERE curso_id=$1 AND tipo='particular'`, [m[1]]);
    json(res, 200, r.rows[0]);
  }],

  ['DELETE', /^\/api\/professor\/cursos\/(\d+)$/, async (req, res, m) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const r = await pool.query('DELETE FROM cursos WHERE id=$1 AND professor_id=$2', [m[1], t.id]);
    if (!r.rowCount) return json(res, 404, { erro: 'Curso não encontrado.' });
    json(res, 200, { ok: true });
  }],

  ['POST', /^\/api\/professor\/cursos\/(\d+)\/horarios$/, async (req, res, m) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const b = await lerCorpo(req);
    const tipo = String(b.tipo || '');
    const hora = String(b.hora || '');
    const vagas = Math.min(500, Math.max(1, parseInt(b.vagas, 10) || 20));
    const recebidos = Array.isArray(b.dias) ? b.dias.map(String) : (b.dia ? [String(b.dia)] : []);
    if (!['grupo', 'particular'].includes(tipo)) return json(res, 400, { erro: 'Tipo inválido.' });
    if (!recebidos.length) return json(res, 400, { erro: 'Escolhe pelo menos um dia.' });
    if (recebidos.some(d => !DIAS.includes(d))) return json(res, 400, { erro: 'Dia inválido.' });
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) return json(res, 400, { erro: 'Hora inválida (formato HH:MM).' });
    const dia = DIAS.filter(d => recebidos.includes(d)).join(', ');
    const c = await pool.query('SELECT grupo, particular FROM cursos WHERE id=$1 AND professor_id=$2', [m[1], t.id]);
    if (!c.rowCount) return json(res, 404, { erro: 'Curso não encontrado.' });
    if (!c.rows[0][tipo]) return json(res, 400, { erro: 'Este curso não oferece aulas do tipo ' + tipo + '.' });
    const dup = await pool.query('SELECT 1 FROM horarios WHERE curso_id=$1 AND tipo=$2 AND dia=$3 AND hora=$4', [m[1], tipo, dia, hora]);
    if (dup.rowCount) return json(res, 409, { erro: 'Esse horário já existe.' });
    const r = await pool.query(
      'INSERT INTO horarios (curso_id, tipo, dia, hora, vagas) VALUES ($1,$2,$3,$4,' + vagas + ') RETURNING id, tipo, dia, hora, vagas',
      [m[1], tipo, dia, hora]
    );
    json(res, 201, r.rows[0]);
  }],

  /* ----- PARTICULAR: o professor propõe dia e hora ----- */
  ['PUT', /^\/api\/professor\/pedidos\/(\d+)\/proposta$/, async (req, res, m) => {
    const t = exigir(req, res, 'professor'); if (!t) return;
    const b = await lerCorpo(req);
    const hora = String(b.hora || '');
    const nota = String(b.nota || '').trim().slice(0, 500);
    const recebidos = Array.isArray(b.dias) ? b.dias.map(String) : [];
    if (!recebidos.length) return json(res, 400, { erro: 'Escolhe pelo menos um dia.' });
    if (recebidos.some(d => !DIAS.includes(d))) return json(res, 400, { erro: 'Dia inválido.' });
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) return json(res, 400, { erro: 'Hora inválida (formato HH:MM).' });
    const dia = DIAS.filter(d => recebidos.includes(d)).join(', ');
    const r = await pool.query(
      `UPDATE pedidos_particulares q SET estado='proposta', prop_dia=$1, prop_hora=$2, prop_nota=$3
       FROM cursos c WHERE q.id=$4 AND c.id = q.curso_id AND c.professor_id=$5 AND q.estado IN ('pedido','proposta')
       RETURNING q.id, q.estado`, [dia, hora, nota, m[1], t.id]);
    if (!r.rowCount) return json(res, 404, { erro: 'Pedido não encontrado ou já fechado.' });
    json(res, 200, r.rows[0]);
  }],

  /* ----- PARTICULAR: o aluno aceita, recusa ou cancela ----- */
  ['PUT', /^\/api\/aluno\/pedidos\/(\d+)$/, async (req, res, m) => {
    const t = exigir(req, res, 'aluno'); if (!t) return;
    const b = await lerCorpo(req);
    const acao = String(b.acao || '');
    if (!['aceitar', 'recusar', 'cancelar'].includes(acao)) return json(res, 400, { erro: 'Acção inválida.' });
    const q = await pool.query(
      `SELECT q.*, c.titulo AS curso_titulo, c.professor_id, p.nome AS professor
       FROM pedidos_particulares q JOIN cursos c ON c.id = q.curso_id JOIN professores p ON p.id = c.professor_id
       WHERE q.id=$1 AND q.aluno_id=$2`, [m[1], t.id]);
    if (!q.rowCount) return json(res, 404, { erro: 'Pedido não encontrado.' });
    const p = q.rows[0];

    if (acao === 'cancelar') {
      if (!['pedido', 'proposta'].includes(p.estado)) return json(res, 409, { erro: 'Este pedido já está fechado.' });
      await pool.query(`UPDATE pedidos_particulares SET estado='cancelada' WHERE id=$1`, [p.id]);
      return json(res, 200, { estado: 'cancelada' });
    }
    if (p.estado !== 'proposta') return json(res, 409, { erro: 'Ainda não há proposta do professor.' });
    if (acao === 'recusar') {
      await pool.query(`UPDATE pedidos_particulares SET estado='recusada' WHERE id=$1`, [p.id]);
      return json(res, 200, { estado: 'recusada' });
    }

    /* aceitar: cria horário privado + inscrição pendente */
    const conf = await pool.query(
      `SELECT 1 FROM horarios h JOIN inscricoes i ON i.horario_id = h.id JOIN cursos c ON c.id = h.curso_id
       WHERE c.professor_id=$1 AND h.tipo='particular' AND h.dia=$2 AND h.hora=$3 AND i.estado IN ('pendente','activa')`,
      [p.professor_id, p.prop_dia, p.prop_hora]);
    if (conf.rowCount) return json(res, 409, { erro: 'Esse horário já foi ocupado por outro aluno. Pede ao professor nova proposta.' });
    const pr = await pool.query(
      `SELECT COALESCE(preco_particular, (SELECT valor::int FROM config WHERE chave='preco_particular')) AS valor FROM cursos WHERE id=$1`, [p.curso_id]);
    const valor = pr.rows[0].valor;
    const h = await pool.query(
      `INSERT INTO horarios (curso_id, tipo, dia, hora, vagas, privado) VALUES ($1,'particular',$2,$3,1,true) RETURNING id`,
      [p.curso_id, p.prop_dia, p.prop_hora]);
    try {
      const ex = await pool.query(`SELECT id, estado FROM inscricoes WHERE aluno_id=$1 AND curso_id=$2 AND tipo='particular'`, [t.id, p.curso_id]);
      let id;
      if (ex.rowCount) {
        if (ex.rows[0].estado !== 'rejeitada') throw Object.assign(new Error('dup'), { code: '23505' });
        const u = await pool.query(
          `UPDATE inscricoes SET horario_id=$1, valor=$2, estado='pendente', criado_em=now() WHERE id=$3 RETURNING id`,
          [h.rows[0].id, valor, ex.rows[0].id]);
        id = u.rows[0].id;
      } else {
        const i = await pool.query(
          `INSERT INTO inscricoes (aluno_id, curso_id, horario_id, tipo, valor) VALUES ($1,$2,$3,'particular',$4) RETURNING id`,
          [t.id, p.curso_id, h.rows[0].id, valor]);
        id = i.rows[0].id;
      }
      await pool.query(`UPDATE pedidos_particulares SET estado='aceite' WHERE id=$1`, [p.id]);
      json(res, 200, {
        estado: 'aceite',
        inscricao: { id, tipo: 'particular', valor, estado: 'pendente', curso_titulo: p.curso_titulo, professor: p.professor, dia: p.prop_dia, hora: p.prop_hora }
      });
    } catch (e) {
      await pool.query('DELETE FROM horarios WHERE id=$1', [h.rows[0].id]);
      if (e.code === '23505') return json(res, 409, { erro: 'Já tens uma inscrição particular neste curso.' });
      throw e;
    }
  }],

  ['DELETE', /^\/api\/professor\/horarios\/(\d+)$/, async (req, res, m) => {<button class="tab" data-t="alunos" onclick="irTab('alunos')">Meus estudantes</button>
    const t = exigir(req, res, 'professor'); if (!t) return;
    const r = await pool.query(
      'DELETE FROM horarios WHERE id=$1 AND curso_id IN (SELECT id FROM cursos WHERE professor_id=$2)',
      [m[1], t.id]
    );
    if (!r.rowCount) return json(res, 404, { erro: 'Horário não encontrado.' });
    json(res, 200, { ok: true });
  }]
];

/* ---------- LIMITE DE TENTATIVAS (login e registo) ---------- */
const tentativas = new Map();
function limiteOk(req, caminho) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const chave = ip + ' ' + caminho;
  const agora = Date.now();
  const t = tentativas.get(chave);
  if (!t || agora > t.fim) { tentativas.set(chave, { n: 1, fim: agora + 15 * 60 * 1000 }); return true; }
  t.n++;
  return t.n <= 10;
}
setInterval(() => { const a = Date.now(); for (const [k, v] of tentativas) if (a > v.fim) tentativas.delete(k); }, 60 * 1000).unref();

/* ---------- SERVIDOR ---------- */
const servidor = http.createServer(async (req, res) => {
  try {
    const caminho = req.url.split('?')[0];
    const chave = req.method + ' ' + caminho;
    if (req.method === 'POST' && /\/(login|registo|activar)$/.test(caminho) && !limiteOk(req, caminho))
      return json(res, 429, { erro: 'Demasiadas tentativas. Espera 15 minutos e tenta de novo.' });
    if (rotas[chave]) return await rotas[chave](req, res);
    for (const [metodo, regex, fn] of rotasDin) {
      const m = caminho.match(regex);
      if (metodo === req.method && m) return await fn(req, res, m);
    }
    if (caminho.startsWith('/api/')) return json(res, 404, { erro: 'Rota não existe.' });
    if (req.method === 'GET' && (caminho === '/agenda' || caminho === '/agenda.html' || caminho.startsWith('/agenda/'))) return servirAgenda(req, res, caminho);
    if (req.method === 'GET') return servirEstatico(req, res);
    res.writeHead(405); res.end();
  } catch (e) {
    console.error(e);
    json(res, 500, { erro: 'Erro no servidor.' });
  }
});

async function arrancar(tentativa = 1) {
  try {
    await iniciarDb();
    servidor.listen(PORT, () => console.log('Servidor em http://localhost:' + PORT));
  } catch (e) {
    console.error('Erro ao iniciar a base de dados (tentativa ' + tentativa + '):', e.message);
    if (tentativa >= 5) process.exit(1);
    setTimeout(() => arrancar(tentativa + 1), 4000);
  }
}
arrancar();