/* Partilha de links: usado no site, na área do professor e na página pública */
function partilhar(texto, caminho) {
  const url = location.origin + caminho;
  const u = encodeURIComponent(url), t = encodeURIComponent(texto);
  const antigo = document.getElementById('ovPartilha');
  if (antigo) antigo.remove();
  const ov = document.createElement('div');
  ov.id = 'ovPartilha';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px;z-index:80';
  const item = 'display:block;width:100%;text-align:center;padding:11px;margin-top:8px;border-radius:8px;border:1px solid var(--bd);background:var(--card2);color:var(--txt);text-decoration:none;font:inherit;font-weight:600;cursor:pointer';
  const link = (nome, href) => '<a style="' + item + '" href="' + href + '" target="_blank" rel="noopener">' + nome + '</a>';
  ov.innerHTML = '<div style="background:var(--card);color:var(--txt);border:1px solid var(--bd);border-radius:14px;padding:20px;width:100%;max-width:360px">' +
    '<strong>Partilhar</strong>' +
    link('WhatsApp', 'https://wa.me/?text=' + encodeURIComponent(texto + ' ' + url)) +
    link('Facebook', 'https://www.facebook.com/sharer/sharer.php?u=' + u) +
    link('Telegram', 'https://t.me/share/url?url=' + u + '&text=' + t) +
    (navigator.share ? '<button style="' + item + '" data-a="mais">Outras aplicações</button>' : '') +
    '<button style="' + item + '" data-a="copiar">Copiar link</button>' +
    '<button style="' + item + ';background:transparent" data-a="fechar">Fechar</button></div>';
  ov.addEventListener('click', async e => {
    const a = e.target.dataset.a;
    if (e.target === ov || a === 'fechar') return ov.remove();
    if (a === 'mais') navigator.share({ text: texto, url }).catch(() => {});
    if (a === 'copiar') {
      try { await navigator.clipboard.writeText(url); e.target.textContent = 'Link copiado'; }
      catch { prompt('Copia o link:', url); }
    }
  });
  document.body.appendChild(ov);
}
