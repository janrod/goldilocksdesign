// Charts drawn in HTML and CSS from the data in an essay's figures file, so
// they take the page's typeface and colours (light and dark) instead of
// arriving as pictures. Two kinds:
//
//   bars     one measure for a few categories, as horizontal bars on a
//            0–max scale ({ title, max, ticks, rows: [{ label, value, emphasis }] })
//   columns  a few series in groups, as columns up and down from a zero
//            baseline ({ title, series: [{ name, emphasis }], ticks,
//            groups: [{ label, sub, values, notes }] })
//
// The bar or series the sentence is about (`emphasis`) is drawn in ink, the
// rest in grey. Every mark is labelled with its value, and the whole chart
// is described for screen readers by the figure's alt text.

const minus = (n) => String(n).replace('-', '−');
const pct = (n, signed) => `${signed && n > 0 ? '+' : ''}${minus(n)}%`;

function bars({ title, max = 100, ticks = [], rows }) {
  // No line at 0: the bars' square ends are the baseline.
  const grid = ticks.filter(Boolean).map((t) => `<span class="chart-grid" style="left:${(t / max) * 100}%"></span>`).join('');
  const axis = ticks.map((t) => `<span style="left:${(t / max) * 100}%">${t}%</span>`).join('');
  const body = rows.map((r) =>
    `<div class="chart-bar-row"><span class="chart-bar-label">${r.label}</span>` +
    `<span class="chart-bar-track"><span class="chart-bar${r.emphasis ? ' is-ink' : ''}" style="--v:${(r.value / max) * 100}%"></span>` +
    `<span class="chart-value" style="--v:${(r.value / max) * 100}%">${pct(r.value)}</span></span></div>`
  ).join('');
  return `<p class="chart-title">${title}</p>` +
    `<div class="chart-bars-plot">${grid}${body}</div><div class="chart-axis">${axis}</div>`;
}

function columns({ title, series, groups, ticks = [] }) {
  const values = groups.flatMap((g) => g.values);
  // A little headroom above the tallest column for its label, and room
  // below the baseline for the deepest one.
  const top = Math.max(...values, ...ticks) * 1.12;
  const bottom = Math.min(0, ...values) * 1.6;
  const y = (v) => ((top - v) / (top - bottom)) * 100; // % from the top
  const legend = series.map((s) =>
    `<span class="chart-key"><span class="chart-swatch${s.emphasis ? ' is-ink' : ''}"></span>${s.name}</span>`
  ).join('');
  const grid = ticks.map((t) =>
    `<span class="chart-hline${t === 0 ? ' is-base' : ''}" style="top:${y(t)}%"><span>${t ? pct(t, true) : '0'}</span></span>`
  ).join('');
  const cols = groups.map((g) =>
    `<div class="chart-col-group">` + g.values.map((v, i) => {
      const s = series[i];
      const note = g.notes?.[i];
      const mark = v === 0
        ? `<span class="chart-col is-zero${s.emphasis ? ' is-ink' : ''}" style="top:${y(0)}%"></span>`
        : `<span class="chart-col${s.emphasis ? ' is-ink' : ''}${v < 0 ? ' is-neg' : ''}" style="top:${y(Math.max(v, 0))}%;height:${(Math.abs(v) / (top - bottom)) * 100}%"></span>`;
      const label = `<span class="chart-value${v < 0 ? ' is-below' : ''}" style="top:${y(v)}%">${note ?? pct(v, true)}</span>`;
      return `<span class="chart-col-slot">${mark}${label}</span>`;
    }).join('') + `</div>`
  ).join('');
  const names = groups.map((g) => `<span>${g.label}${g.sub ? `<br><span class="chart-sub">${g.sub}</span>` : ''}</span>`).join('');
  return `<p class="chart-title">${title}</p><div class="chart-legend">${legend}</div>` +
    `<div class="chart-cols-plot">${grid}<div class="chart-col-groups">${cols}</div></div><div class="chart-col-names">${names}</div>`;
}

const kinds = { bars, columns };

export function chartHtml(spec, alt) {
  if (!kinds[spec.type]) throw new Error(`Unknown chart type: ${spec.type}`);
  return `<div class="chart chart-${spec.type}" role="img" aria-label="${alt.replace(/"/g, '&quot;')}">` +
    kinds[spec.type](spec) + '</div>';
}
