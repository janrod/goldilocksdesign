// Builds _site/ from the essays listed in site/essays.json and the files in
// site/ and public/. Each essay has one or more editions (languages), each
// served at its own path. The first edition listed is the source of truth:
// translations share its images, reference list and section ids. Interface
// text for each language comes from site/strings.json.
import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { marked } from 'marked';
import sharp from 'sharp';
import { loadDefaultJapaneseParser } from 'budoux';
import { chartHtml } from './site/charts.mjs';

const OUT_DIR = '_site';
const SITE_URL = 'https://goldilocksdesign.com/';
const essays = JSON.parse(await readFile('site/essays.json', 'utf8'));
const strings = JSON.parse(await readFile('site/strings.json', 'utf8'));
const [template, style, script] = await Promise.all(
  ['site/template.html', 'site/style.css', 'site/script.js'].map((f) => readFile(f, 'utf8'))
);

function stripTags(s) { return s.replace(/<[^>]+>/g, ''); }
const slug = (s) => stripTags(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

// Google Docs embeds images as base64 reference definitions. Pull them out
// into compressed image files so the page stays light.
const images = {};
async function readSource(file) {
  return (await readFile(file, 'utf8'))
    .replace(/^\[(image\d+)\]: <data:image\/\w+;base64,([^>]+)>$/gm, (_, name, data) => {
      if (images[name]) throw new Error(`${file}: an image named ${name} already exists`);
      images[name] = sharp(Buffer.from(data, 'base64')).webp({ quality: 82 });
      return `[${name}]: images/${name}.webp`;
    });
}
const imageSize = async (name) => images[name].clone().metadata();

// Japanese headings and display lines break only between phrases, not
// inside words.
// BudouX finds the phrase boundaries; a few splits it makes inside set
// phrases (として, 紛れもない, 主張する者, 人のふり, 摩擦のなか) are
// glued back together.
const budoux = loadDefaultJapaneseParser();
const GLUE = [[/と$/, /^して/], [/も$/, /^な[いく]/], [/[るた]$/, /^者/], [/の$/, /^(ふり|なか)/]];
const phrases = (text, sep = '<wbr>') => budoux.parse(text)
  .reduce((out, chunk) => {
    const prev = out.at(-1);
    if (GLUE.some(([a, b]) => prev && a.test(prev) && b.test(chunk))) {
      out[out.length - 1] += chunk;
    } else {
      out.push(chunk);
    }
    return out;
  }, [])
  .join(sep);

const linkCites = (s) => s.replace(/\[(\d+(?:,\s*\d+)*)\]/g, (_, nums) =>
  '<span class="cite">[' +
  nums.split(/,\s*/).map((n) => `<a href="#ref-${n}" data-ref="${n}">${n}</a>`).join(', ') +
  ']</span>'
);
function figureHtml(src, { width, height }, { alt = '', caption = '', credit = '', class: cls, chart }) {
  const parts = [caption && linkCites(caption), credit && `<span class="credit">${linkCites(credit)}</span>`].filter(Boolean);
  // Small or tall pictures sit centred on a matte that spans the column,
  // at most their own width, and no taller than the CSS allows (--r is the
  // aspect ratio it uses for that).
  const matte = cls?.split(' ').includes('matte');
  const size = matte ? ` style="--w:${width}px;--r:${(width / height).toFixed(4)}"` : '';
  const body = chart
    ? chartHtml(chart, alt)
    : `<img src="${src}" alt="${escapeAttr(alt)}" width="${width}" height="${height}"${size} loading="lazy" decoding="async">`;
  const media = matte ? `<div class="figure-matte">${body}</div>` : body;
  return `<figure${cls ? ` class="${cls}"` : ''}>${media}` +
    (parts.length ? `<figcaption>${parts.join(' ')}</figcaption>` : '') + '</figure>';
}

function shortRef(body) {
  const text = stripTags(body);
  const m = text.match(/^(.*?)\.\s+(\d{4})\.\s+/);
  if (!m) return text;
  const [, authors, year] = m;
  // Court cases lead with the italicised case name and have no separate title.
  if (body.startsWith('<em>')) return `<i>${body.match(/^<em>(.*?)<\/em>/)[1]}</i> ${year}`;

  const etAl = /,?\s*et al$/.test(authors);
  const names = authors.replace(/,?\s*et al$/, '').split(/,\s*(?:and\s+)?|\s+and\s+/);
  const surname = (name) => {
    const w = name.trim().split(/\s+/);
    const particle = w.findIndex((x, i) => i > 0 && /^(de|di|da|du|del|della|van|von|le|la)$/i.test(x));
    return w.slice(particle > 0 ? particle : -1).join(' ');
  };
  // Organisations (“McKinsey & Company”, “Society of Authors”) are named in full.
  const who = /&|\bof\b/.test(authors) ? authors
    : etAl || names.length > 2 ? `${surname(names[0])} et al.`
    : names.map(surname).join(' and ');

  const rest = body.slice(body.indexOf(`${year}.`) + year.length + 1).trim();
  const titleHtml = rest.startsWith('<em>')
    ? `<i>${rest.match(/^<em>(.*?)<\/em>/)[1]}</i>`
    : stripTags(rest).match(/^(.*?(?:[?!]|(?=\.)))\.?(\s|$)/)?.[1] ?? '';
  return `${who} ${year}, ${titleHtml}`;
}

// How far a page's directory is from the site root, as a relative path.
const relativeRoot = (dir) => '../'.repeat(dir.split('/').filter(Boolean).length);

// The home page is the newest essay, in the reader's language where there
// is one.
const latestPath = (lang) => {
  const essay = [...essays].reverse().find((x) => x.editions[lang]);
  return essay ? essay.editions[lang].path : essays.at(-1).editions.en.path;
};

const dateLabel = (published, lang) => {
  const date = new Date(`${published}T12:00:00Z`);
  return lang === 'ja'
    ? `${date.getUTCFullYear()}年${date.getUTCMonth() + 1}月${date.getUTCDate()}日`
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};

// Section ids: “1. The puzzle – value that fails to compound” → the-puzzle.
const sectionId = (text) => slug(stripTags(text).replace(/^\d+\.\s+(.*?)\s+[–—-]\s.*$/, '$1'));

// Builds one edition up to the point where it needs the other essays (the
// essay menu); returns what the menu needs to know about it, and a function
// that finishes the page.
async function buildEdition(essay, index, lang, shared) {
  const e = essay.editions[lang];
  const t = strings[lang];
  const ja = lang === 'ja';
  const dir = e.path;
  const root = relativeRoot(dir);
  const url = SITE_URL + dir;
  const label = `${essay.id}/${lang}`;

  let md = await readSource(e.source);

  // Google Docs exports backslash-escape characters inside URLs. Unescape
  // them so they autolink cleanly.
  md = md.replace(/https?\\?:\/\/\S+/g, (u) => u.replace(/\\/g, ''));

  let html = marked.parse(md);

  // Curly double quotes in text (not inside tags).
  html = html.replace(/>([^<]+)</g, (_, text) =>
    '>' + text.replace(/(^|[\s(\[—–-])&quot;/g, '$1“').replace(/&quot;/g, '”') + '<'
  );

  // Headings are bolded in the source; let CSS handle their weight.
  html = html.replace(/<(h[1-6])>\s*<strong>(.*?)<\/strong>\s*<\/\1>/g, '<$1>$2</$1>');

  // Figures. Captions, credits and alt text live in the essay's figures
  // file. Entries named like the export's images (image1, image2) describe
  // those; entries with a `src` are extra images from public/images, placed
  // next to the paragraph containing `near`. Citations like [14] in captions
  // link to the references.
  const figures = JSON.parse(await readFile(e.figures, 'utf8'));
  const exported = [];
  html = html.replace(
    /<p><img src="images\/(image\d+)\.webp" alt="">(?:<br>)?\s*(?:<em>([\s\S]*?)<\/em>)?<\/p>/g,
    (_, name, source) => {
      const i = exported.push({ name, source }) - 1;
      return `<!--figure:${i}-->`;
    }
  );
  for (const [i, { name, source }] of exported.entries()) {
    const src = source && stripTags(source).trim();
    const credit = figures[name]?.credit ??
      (src ? `Source: <a href="${src}">${new URL(src).hostname.replace(/^(www|en)\./, '')}</a>` : '');
    html = html.replace(`<!--figure:${i}-->`,
      figureHtml(`images/${name}.webp`, await imageSize(name), { ...figures[name], credit }));
  }

  // A paragraph that is only bold text (the AI use statement) is a closing note.
  html = html.replace(
    /<p><strong>([^<]+)<\/strong><\/p>\s*<p>([\s\S]*?)<\/p>/g,
    '<section class="endnote"><h3>$1</h3><p>$2</p></section>'
  );

  // Pull out the title and give the h2s anchor ids. Translations reuse the
  // source edition's ids, so a link to a section works in every edition.
  const title = stripTags(html.match(/<h1>(.*?)<\/h1>/)[1]);
  const subtitle = stripTags(html.match(/<\/h1>\s*<p>(.*?)<\/p>/)[1]);
  const sections = [];
  html = html.replace(/<h2>(.*?)<\/h2>/g, (_, text) => {
    const id = shared.sections ? shared.sections[sections.length]?.id : sectionId(text);
    if (!id) throw new Error(`${label}: more sections than the source edition`);
    sections.push({ id, text });
    return `<h2 id="${id}">${ja ? phrases(text) : text}</h2>`;
  });
  if (shared.sections && sections.length !== shared.sections.length) {
    throw new Error(`${label}: ${sections.length} sections, the source edition has ${shared.sections.length}`);
  }

  let [body, references = ''] = html.split(/(?=<h2 id="references">)/);

  const bodyText = stripTags(body.replace(/<figcaption>[\s\S]*?<\/figcaption>/g, ''));
  const words = bodyText.split(/\s+/).filter(Boolean).length;
  // About 230 words a minute in English, 500 characters a minute in Japanese.
  const minutes = ja
    ? Math.round(bodyText.replace(/\s/g, '').length / 500)
    : Math.round(words / 230);

  if (!shared.sections) {
    // Give each reference an id to land on, and build a short form of it
    // ("Heider and Simmel 1944, An Experimental Study…") for the margin notes.
    const refs = {};
    let refCount = 0;
    references = references.replace(/<li>([\s\S]*?)<\/li>/g, (_, item) => {
      const n = ++refCount;
      refs[n] = shortRef(item.trim());
      return `<li id="ref-${n}">${item.trim()}</li>`;
    });
    Object.assign(shared, { sections, refs, refCount, lang, list: references.match(/<ol>[\s\S]*<\/ol>/)[0] });
  } else {
    // Translations list the references in their original language.
    references = references.replace(/<\/h2>[\s\S]*$/, '</h2>\n') +
      shared.list.replace('<ol>', `<ol lang="${shared.lang}">`) + '\n';
  }
  const { refs } = shared;
  const refLang = shared.lang !== lang ? ` lang="${shared.lang}"` : '';

  // Place a block before or after the first paragraph (or list) containing
  // `near`.
  function placeNear({ near, place }, block, what) {
    let found = false;
    body = body.replace(/<(p|ul)>[\s\S]*?<\/\1>\n?/g, (p) => {
      if (found || !p.includes(near)) return p;
      found = true;
      return place === 'after' ? p + block : block + p;
    });
    if (!found) throw new Error(`${label}: ${what} anchor not found: "${near}"`);
  }

  // Extra figures: images from public/images, and charts (site/charts.mjs).
  for (const [name, fig] of Object.entries(figures)) {
    if (!fig.src && !fig.chart) continue;
    const size = fig.chart ? {} : await sharp(`public/${fig.src}`).metadata();
    placeNear(fig, figureHtml(fig.src, size, fig) + '\n', `Figure ${name}`);
  }

  // Pull quotes: display copies of lines from the essay, placed before or
  // after the paragraph containing `near`. The essay text itself is
  // untouched. Japanese quotes carry zero-width spaces between phrases, the
  // only places they may wrap.
  const pullquotes = JSON.parse(await readFile(e.pullquotes, 'utf8'));
  for (const q of pullquotes) {
    const text = ja ? phrases(q.text, '​') : q.text;
    placeNear(q, `<aside class="pullquote" aria-hidden="true"><p>${text}</p></aside>\n`, 'Pull quote');
  }

  // Link in-text citations like [14] or [25, 30] to the reference list, and
  // float a margin note next to each one (shown on wide screens). A reference
  // gets one note per paragraph or list item, even if cited there more than once.
  body = body.replace(/<(p|li)>([\s\S]*?)<\/\1>/g, (_, tag, para) => {
    const noted = new Set();
    para = para.replace(/\[(\d+(?:,\s*\d+)*)\]/g, (_, nums) => {
      const ns = nums.split(/,\s*/);
      const cite = '<span class="cite">[' +
        ns.map((n) => `<a href="#ref-${n}" data-ref="${n}">${n}</a>`).join(', ') +
        ']</span>';
      const notes = ns.filter((n) => !noted.has(n) && refs[n]).map((n) => {
        noted.add(n);
        return `<span class="sn" data-ref="${n}"><a href="#ref-${n}" tabindex="-1">${n}</a> ${refs[n]}</span>`;
      });
      return notes.length
        ? cite + `<span class="sidenote" aria-hidden="true"${refLang}>${notes.join('')}</span>`
        : cite;
    });
    return `<${tag}>${para}</${tag}>`;
  });

  html = body + references;

  // The first paragraph after the title is the subtitle; the next is the byline.
  // The authors are shuffled on each page load, inline so the order is set
  // before first paint.
  const shuffleAuthors = `<script>(() => {
  const s = document.currentScript.previousElementSibling.querySelector('.authors');
  const a = [...s.querySelectorAll('a')];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  s.replaceChildren(...a.flatMap((el, i) => (i ? [${JSON.stringify(t.authorSeparator)}, el] : [el])));
})();</script>`;
  const date = dateLabel(essay.published, lang);
  const readLabel = t.script.minRead.replace('{n}', minutes);
  html = html.replace(
    /<h1>(.*?)<\/h1>\s*<p>(.*?)<\/p>\s*<p>(.*?)<\/p>\s*<p>/s,
    (_, h1, sub, authors) =>
      `<header><p class="kicker">${e.kicker}</p><h1>${ja ? phrases(h1) : h1}</h1>` +
      `<p class="subtitle">${ja ? phrases(sub) : sub}</p>` +
      `<p class="byline"><span class="authors">${authors}</span> · <time datetime="${essay.published}">${date}</time> · ${readLabel}</p>${shuffleAuthors}</header>\n` +
      // The opening paragraph gets a drop cap, which Japanese doesn't use.
      (ja ? '<p>' : '<p class="lede">')
  );

  // Links within the site are written from the root ("/"); pages in a
  // subdirectory reach the shared files through relative paths.
  html = html
    .replace(/(<img src=")(images\/)/g, `$1${root}$2`)
    .replace(/href="\/([^"]*)"/g, (_, p) => `href="${root + p || './'}"`);

  const toc = sections
    .map((s) => `<li><a href="#${s.id}">${ja ? phrases(s.text) : s.text}</a></li>`)
    .join('\n');

  // The language menu (each edition named in its own language), and the
  // other editions for search engines. Only for essays in more than one
  // language.
  const editions = Object.entries(essay.editions);
  const multilingual = editions.length > 1;
  const globe = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9M12 3c-2.5 2.6-3.8 5.6-3.8 9s1.3 6.4 3.8 9"/></svg>';
  const langItems = editions
    .map(([l, ed]) => `<li><a href="${root + ed.path || './'}" hreflang="${l}" lang="${l}"${l === lang ? ' aria-current="page"' : ''}>${strings[l].name}</a></li>`)
    .join('');
  const langSwitch = multilingual ? `<div class="lang-menu">
      <button type="button" class="lang-toggle" aria-expanded="false" aria-controls="lang-list" aria-label="${t.languageLabel}" title="${t.languageLabel}">${globe}</button>
      <ul class="lang-list" id="lang-list">${langItems}</ul>
    </div>` : '';
  const sourceLang = editions[0][0];
  const alternates = multilingual ? [
    ...editions.map(([l, ed]) => `<link rel="alternate" hreflang="${l}" href="${SITE_URL + ed.path}">`),
    `<link rel="alternate" hreflang="x-default" href="${SITE_URL + essay.editions[sourceLang].path}">`,
    ...editions.filter(([l]) => l !== lang)
      .map(([l]) => `<meta property="og:locale:alternate" content="${strings[l].locale}">`),
  ].join('\n  ') : '';

  // Readers of the source edition whose browser prefers another of the
  // essay's languages are sent on to it (see the script in the template).
  const detect = multilingual && lang === sourceLang
    ? JSON.stringify(Object.fromEntries(editions.filter(([l]) => l !== lang).map(([l, ed]) => [l, root + ed.path])))
    : 'null';

  // Typefaces: Source Serif 4 everywhere; the Japanese edition adds Noto
  // Serif JP (Source Han Serif, Source Serif's CJK companion), subset to the
  // characters it uses. Other pages need only the language menu's “日本語”.
  const uiJapanese = !ja && editions.some(([l]) => l === 'ja');
  const fonts = [
    ['400 1em "Source Serif 4"'], ['italic 400 1em "Source Serif 4"'], ['600 1em "Source Serif 4"'],
    ...(ja ? [['400 1em "Noto Serif JP GD"', '本'], ['600 1em "Noto Serif JP GD"', '本']] : []),
    ...(uiJapanese ? [['400 1em "Noto Serif JP UI"', strings.ja.name]] : []),
  ];
  const preloads = ['source-serif-4-roman', 'source-serif-4-italic',
    ...(ja ? ['noto-serif-jp'] : []), ...(uiJapanese ? ['noto-serif-jp-ui'] : [])]
    .map((f) => `<link rel="preload" href="${root}fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`)
    .join('\n  ');

  // Analytics events: the first essay's English edition unprefixed, as before.
  const track = (index ? `${essay.id}/` : '') + (lang === 'en' ? '' : `${lang}-`);
  const fill = (s) => s.replace('{title}', title).replace('{subtitle}', subtitle);
  const vars = {
    lang, url, title, subtitle, minutes, root, toc, langSwitch, alternates, preloads, detect,
    ogImage: SITE_URL + e.og,
    content: html,
    style: style.replace(/url\("fonts\//g, `url("${root}fonts/`),
    script,
    fonts: JSON.stringify(fonts),
    strings: JSON.stringify({ ...t.script, track }),
    description: e.description,
    ogAlt: fill(e.ogAlt),
    locale: t.locale,
    preamble: t.preamble,
    tocLabel: t.tocLabel,
    print: t.print,
    readLabel,
    toDark: t.script.toDark,
    openEssays: t.openEssays,
    home: root + latestPath(lang) || './',
    published: essay.published,
    year: essay.published.slice(0, 4),
  };

  const size = ja ? `${bodyText.replace(/\s/g, '').length} characters` : `${words} words`;
  return {
    meta: {
      id: essay.id, index, lang, path: dir, title, subtitle, minutes,
      sections: sections.map((s) => s.id), formerPaths: e.formerPaths ?? [],
    },
    async finish(menu, forward = '') {
      vars.menu = menu(lang, root, essay.id);
      vars.forward = forward;
      const page = template.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
      const missing = page.match(/\{\{\w+\}\}/);
      if (missing) throw new Error(`${label}: no value for ${missing[0]} in the template`);
      if (ja) await checkGlyphs(page);
      await mkdir(`${OUT_DIR}/${dir}`, { recursive: true });
      await writeFile(`${OUT_DIR}/${dir}index.html`, page);
      console.log(`Built ${OUT_DIR}/${dir}index.html (${size}, ~${minutes} min read, ${shared.refCount} references)`);
    },
  };
}

// The essay menu: every essay, newest first, in the reader's language where
// there is an edition in it, otherwise in its source language.
function menuFor(built) {
  return (lang, root, currentId) => {
    const t = strings[lang];
    const items = [...essays].reverse().map((essay) => {
      const editions = built.filter((b) => b.meta.id === essay.id).map((b) => b.meta);
      const m = editions.find((x) => x.lang === lang) ?? editions[0];
      const other = m.lang !== lang ? ` lang="${m.lang}"` : '';
      // The essay being read takes focus when the menu opens.
      const current = essay.id === currentId ? ' aria-current="page" autofocus' : '';
      return `<li><a href="${root + m.path || './'}"${current}>` +
        `<span class="essay-num">${String(m.index + 1).padStart(2, '0')}</span>` +
        `<span class="essay-title"${other}>${lang === 'ja' && !other ? phrases(m.title) : m.title}</span>` +
        `<span class="essay-sub"${other}>${m.subtitle}</span>` +
        `<span class="essay-meta">${dateLabel(essay.published, lang)} · ${t.script.minRead.replace('{n}', m.minutes)}` +
        `${other ? ` · ${t.inEnglish}` : ''}</span></a></li>`;
    });
    return `<dialog class="drawer" id="essays" aria-labelledby="drawer-title">
    <div class="drawer-panel">
      <div class="drawer-head">
        <p class="site-name" lang="en"><a href="${root + latestPath(lang) || './'}">Goldilocks Design</a></p>
        <button type="button" class="drawer-close" aria-label="${t.close}" title="${t.close}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg></button>
      </div>
      <h2 class="drawer-label" id="drawer-title">${t.essays} <span class="drawer-count">${essays.length}</span></h2>
      <ol class="essay-list">${items.join('')}</ol>
    </div>
  </dialog>`;
  };
}

// An edition that moved keeps its old links working. The page that now
// lives at the old path sends on links to the moved edition's sections, and
// links to a passage quoted from it (text fragments, which the browser
// strips from location.hash). An old path with no page of its own gets a
// redirect.
const navigationHash = "(performance.getEntriesByType?.('navigation')[0]?.name.match(/#.*$/)?.[0] ?? location.hash)";

function forwardScript(path, moved) {
  if (!moved) return '';
  const to = relativeRoot(path) + moved.to || './';
  return `  <script>(() => {
    // Links meant for the essay that used to live here go on to /${moved.to}.
    const frag = ${navigationHash};
    const id = location.hash.includes(':~:') ? '' : decodeURIComponent(location.hash.slice(1));
    const text = frag.match(/:~:text=([^&,]*)/)?.[1];
    const norm = (s) => s.replace(/\s+/g, ' ');
    const away = id
      ? ${JSON.stringify(moved.ids)}.includes(id) && !document.getElementById(id)
      : text && !norm(document.body.textContent).includes(norm(decodeURIComponent(text)));
    if (away) location.replace(${JSON.stringify(to)} + location.search + frag);
  })();</script>`;
}

async function writeRedirect(from, to) {
  const rel = relativeRoot(from) + to || './';
  await mkdir(`${OUT_DIR}/${from}`, { recursive: true });
  await writeFile(`${OUT_DIR}/${from}index.html`, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Moved · Goldilocks Design</title>
<link rel="canonical" href="${SITE_URL + to}">
<meta name="robots" content="noindex">
<script>location.replace(${JSON.stringify(rel)} + location.search + ${navigationHash});</script>
<meta http-equiv="refresh" content="0; url=${rel}">
</head>
<body><p>This essay is now at <a href="${rel}">${SITE_URL + to}</a>.</p></body>
</html>
`);
  console.log(`Redirect ${OUT_DIR}/${from}index.html → /${to}`);
}

// The Japanese font is subset to the characters the edition uses (npm run
// fonts). Fail if the text has gained characters the subset doesn't cover,
// rather than let them fall back to another typeface.
async function checkGlyphs(page) {
  const covered = new Set(await readFile('public/fonts/noto-serif-jp.txt', 'utf8'));
  const { japaneseChars } = await import('./fonts.mjs');
  const text = page.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '');
  const missing = [...japaneseChars(text)].filter((c) => !covered.has(c));
  if (missing.length) {
    throw new Error(`The Japanese font subset is missing ${missing.join('')}. Run \`npm run fonts\` and commit public/fonts.`);
  }
}

await rm(OUT_DIR, { recursive: true, force: true });
await mkdir(OUT_DIR, { recursive: true });
await cp('public', OUT_DIR, { recursive: true });

const built = [];
for (const [index, essay] of essays.entries()) {
  const shared = {}; // filled by the source edition, reused by translations
  for (const lang of Object.keys(essay.editions)) built.push(await buildEdition(essay, index, lang, shared));
}
await mkdir(`${OUT_DIR}/images`, { recursive: true });
await Promise.all(Object.entries(images).map(([name, img]) => img.toFile(`${OUT_DIR}/images/${name}.webp`)));
const menu = menuFor(built);
const forwards = {};
for (const { meta } of built) {
  for (const from of meta.formerPaths) {
    if (built.some((b) => b.meta.path === from)) forwards[from] = { to: meta.path, ids: meta.sections };
    else await writeRedirect(from, meta.path);
  }
}
for (const b of built) await b.finish(menu, forwardScript(b.meta.path, forwards[b.meta.path]));
// The subset's character list is only for the build.
await rm(`${OUT_DIR}/fonts/noto-serif-jp.txt`, { force: true });
