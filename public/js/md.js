// A small Markdown subset, both ways: headings, bullet and numbered lists, bold, italic, code and
// simple tables. Notes are stored as Markdown so they drop straight into BRIEF.md.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>');
}

/** Markdown text to HTML. Everything is escaped first, so the result is safe to put in the page. */
export function mdToHtml(md) {
  const lines = String(md || '').replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  while (i < lines.length) {
    const l = lines[i];
    let m;
    if (!l.trim()) { i++; continue; }
    if (/^```/.test(l)) {
      const code = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(`<pre>${esc(code.join('\n'))}</pre>`);
    } else if ((m = /^(#{1,3})\s+(.*)$/.exec(l))) {
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
      i++;
    } else if (/^\s*[-*•]\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l)) {
      const ol = /^\s*\d+[.)]\s+/.test(l), re = ol ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*•]\s+(.*)$/;
      const items = [];
      for (; i < lines.length && (m = re.exec(lines[i])); i++) items.push(`<li>${inline(m[1])}</li>`);
      out.push(`<${ol ? 'ol' : 'ul'}>${items.join('')}</${ol ? 'ol' : 'ul'}>`);
    } else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const head = cells(l), rows = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|\s*[-*•]\s+|\s*\d+[.)]\s+)/.test(lines[i]); i++) para.push(inline(lines[i]));
      out.push(`<p>${para.join('<br>')}</p>`);
    }
  }
  return out.join('');
}

/** The editor's content back to Markdown. */
export function htmlToMd(root) {
  const text = (n) => {
    let s = '';
    for (const c of n.childNodes) {
      if (c.nodeType === 3) s += c.nodeValue.replace(/\u00a0/g, ' ');
      else if (c.nodeType !== 1) continue;
      else if (c.tagName === 'BR') s += '\n';
      else {
        const t = text(c), tag = c.tagName, bold = tag === 'B' || tag === 'STRONG' || /^(bold|[6-9]00)$/.test(c.style?.fontWeight || ''), it = tag === 'I' || tag === 'EM' || c.style?.fontStyle === 'italic';
        const wrap = (mark) => t.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a, b, z) => (b ? `${a}${mark}${b}${mark}${z}` : a + z));
        s += tag === 'CODE' ? `\`${t}\`` : bold && t.trim() ? wrap('**') : it && t.trim() ? wrap('*') : t;
      }
    }
    return s;
  };
  const blocks = [];
  const walk = (n) => {
    let loose = '';
    const end = () => { if (loose.trim()) blocks.push(loose.trim()); loose = ''; };
    for (const c of n.childNodes) {
      const tag = c.nodeType === 1 ? c.tagName : '';
      if (/^H[1-3]$/.test(tag)) { end(); const t = text(c).replace(/\*\*/g, '').replace(/\s*\n\s*/g, ' ').trim(); if (t) blocks.push(`${'#'.repeat(Number(tag[1]))} ${t}`); }
      else if (tag === 'UL' || tag === 'OL') {
        end();
        const items = [...c.querySelectorAll('li')].map((li) => text(li).replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
        if (items.length) blocks.push(items.map((t, k) => `${tag === 'OL' ? `${k + 1}.` : '-'} ${t}`).join('\n'));
      } else if (tag === 'PRE') { end(); blocks.push(`\`\`\`\n${c.textContent}\n\`\`\``); }
      else if (tag === 'TABLE') {
        end();
        const rows = [...c.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => text(td).replace(/\s*\n\s*/g, ' ').trim()));
        if (rows.length) blocks.push([rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map((r) => `| ${r.join(' | ')} |`).join('\n'));
      } else if (tag === 'P' || tag === 'DIV' || tag === 'BLOCKQUOTE') {
        end();
        if (c.querySelector('p,div,ul,ol,h1,h2,h3,pre,table')) walk(c);
        else { const t = text(c).trim(); if (t) blocks.push(t); }
      } else loose += c.nodeType === 3 ? c.nodeValue.replace(/\u00a0/g, ' ') : tag === 'BR' ? '\n' : text({ childNodes: [c] });
    }
    end();
  };
  walk(root);
  return blocks.join('\n\n');
}
