import React from 'react';

// Small SVG charts for the dashboard view. Data shapes come from src/lib/charts.js computeGadget:
//   pie/donut/bar/hbar: rows [{ label, value }]
//   stacked:            rows [{ x, series, y }]
//   timeline:           rows [{ x, series: 'Created' | 'Resolved', y }]

// Colors are CSS classes (c0…c7 / l0…l7) so they follow the Atlassian design tokens (light + dark).
const N = 8;
const fillCls = (i) => `c${i % N}`;
const lineCls = (i) => `l${i % N}`;
const fmt = (n) => n.toLocaleString();
const short = (s, n = 14) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function Legend({ items }) {
  return (
    <ul className="legend">
      {items.map((it, i) => (
        <li key={it.label}>
          <span className="swatch" data-c={i % N} />
          <span className="legend-label" title={it.label}>
            {it.label}
          </span>
          {it.value !== undefined && <span className="legend-value">{it.value}</span>}
        </li>
      ))}
    </ul>
  );
}

function arc(cx, cy, r, a0, a1) {
  const p = (a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  return `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1} ${y1} Z`;
}

export function PieChart({ rows, donut }) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  if (!total) return <p className="empty">No data.</p>;
  let a = 0;
  return (
    <div className="pie-wrap">
      <svg viewBox="0 0 200 200" className="pie" role="img" aria-label="Pie chart">
        {rows.length === 1 ? (
          <circle cx="100" cy="100" r="95" className={fillCls(0)}>
            <title>{`${rows[0].label}: ${fmt(rows[0].value)}`}</title>
          </circle>
        ) : (
          rows.map((r, i) => {
            const a0 = a;
            a += (r.value / total) * Math.PI * 2;
            return (
              <path key={r.label} d={arc(100, 100, 95, a0, a)} className={`${fillCls(i)} slice`}>
                <title>{`${r.label}: ${fmt(r.value)} (${Math.round((r.value / total) * 100)}%)`}</title>
              </path>
            );
          })
        )}
        {donut && <circle cx="100" cy="100" r="55" className="hole" />}
        {donut && (
          <text x="100" y="106" textAnchor="middle" className="donut-total">
            {fmt(total)}
          </text>
        )}
      </svg>
      <Legend items={rows.map((r) => ({ label: r.label, value: `${fmt(r.value)} · ${Math.round((r.value / total) * 100)}%` }))} />
    </div>
  );
}

export function BarChart({ rows, horizontal }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="empty">No data.</p>;
  if (horizontal) {
    const h = rows.length * 26 + 10;
    return (
      <svg viewBox={`0 0 400 ${h}`} className="chart" role="img" aria-label="Bar chart">
        {rows.map((r, i) => {
          const w = (r.value / max) * 230;
          return (
            <g key={r.label} transform={`translate(0 ${i * 26 + 5})`}>
              <text x="118" y="15" textAnchor="end" className="axis">
                {short(r.label, 18)}
              </text>
              <rect x="124" y="2" width={Math.max(w, 1)} height="18" rx="2" className={fillCls(0)}>
                <title>{`${r.label}: ${fmt(r.value)}`}</title>
              </rect>
              <text x={128 + w} y="15" className="value">
                {fmt(r.value)}
              </text>
            </g>
          );
        })}
      </svg>
    );
  }
  const bw = 360 / rows.length;
  return (
    <svg viewBox="0 0 400 240" className="chart" role="img" aria-label="Bar chart">
      <line x1="30" y1="200" x2="395" y2="200" className="grid" />
      {rows.map((r, i) => {
        const h = (r.value / max) * 175;
        const x = 34 + i * bw;
        return (
          <g key={r.label}>
            <rect x={x + bw * 0.15} y={200 - h} width={bw * 0.7} height={Math.max(h, 1)} rx="2" className={fillCls(0)}>
              <title>{`${r.label}: ${fmt(r.value)}`}</title>
            </rect>
            <text x={x + bw / 2} y={195 - h} textAnchor="middle" className="value">
              {fmt(r.value)}
            </text>
            <text x={x + bw / 2} y="215" textAnchor="middle" className="axis">
              {short(r.label, Math.max(4, Math.floor(bw / 6)))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function StackedChart({ rows }) {
  if (!rows.length) return <p className="empty">No data.</p>;
  const xs = [...new Set(rows.map((r) => r.x))];
  const series = [...new Set(rows.map((r) => r.series))];
  const totals = xs.map((x) => rows.filter((r) => r.x === x).reduce((s, r) => s + r.y, 0));
  const max = Math.max(1, ...totals);
  const bw = 360 / xs.length;
  return (
    <div>
      <svg viewBox="0 0 400 240" className="chart" role="img" aria-label="Stacked bar chart">
        <line x1="30" y1="200" x2="395" y2="200" className="grid" />
        {xs.map((x, i) => {
          let y = 200;
          const left = 34 + i * bw;
          return (
            <g key={x}>
              {series.map((s, si) => {
                const v = rows.find((r) => r.x === x && r.series === s)?.y ?? 0;
                if (!v) return null;
                const h = (v / max) * 175;
                y -= h;
                return (
                  <rect key={s} x={left + bw * 0.15} y={y} width={bw * 0.7} height={h} className={fillCls(si)}>
                    <title>{`${x} · ${s}: ${fmt(v)}`}</title>
                  </rect>
                );
              })}
              <text x={left + bw / 2} y={195 - (totals[i] / max) * 175} textAnchor="middle" className="value">
                {fmt(totals[i])}
              </text>
              <text x={left + bw / 2} y="215" textAnchor="middle" className="axis">
                {short(x, Math.max(4, Math.floor(bw / 6)))}
              </text>
            </g>
          );
        })}
      </svg>
      <Legend items={series.map((s) => ({ label: s }))} />
    </div>
  );
}

export function TimelineChart({ rows }) {
  if (!rows.length) return <p className="empty">No data.</p>;
  const xs = [...new Set(rows.map((r) => r.x))];
  const series = ['Created', 'Resolved'];
  const max = Math.max(1, ...rows.map((r) => r.y));
  const px = (i) => 34 + (xs.length === 1 ? 180 : (i / (xs.length - 1)) * 356);
  const py = (v) => 200 - (v / max) * 175;
  const every = Math.ceil(xs.length / 6);
  return (
    <div>
      <svg viewBox="0 0 400 240" className="chart" role="img" aria-label="Created vs resolved">
        <line x1="30" y1="200" x2="395" y2="200" className="grid" />
        <text x="26" y={py(max) + 4} textAnchor="end" className="axis">
          {fmt(max)}
        </text>
        {series.map((s, si) => {
          const pts = xs.map((x, i) => `${px(i)},${py(rows.find((r) => r.x === x && r.series === s)?.y ?? 0)}`);
          return <polyline key={s} points={pts.join(' ')} fill="none" className={lineCls(si === 0 ? 4 : 3)} strokeWidth="2" />;
        })}
        {xs.map((x, i) => (
          <g key={x}>
            {series.map((s, si) => {
              const v = rows.find((r) => r.x === x && r.series === s)?.y ?? 0;
              return (
                <circle key={s} cx={px(i)} cy={py(v)} r="3" className={fillCls(si === 0 ? 4 : 3)}>
                  <title>{`${x} · ${s}: ${fmt(v)}`}</title>
                </circle>
              );
            })}
            {i % every === 0 && (
              <text x={px(i)} y="215" textAnchor="middle" className="axis">
                {x}
              </text>
            )}
          </g>
        ))}
      </svg>
      <ul className="legend">
        <li>
          <span className="swatch" data-c="4" />
          Created
        </li>
        <li>
          <span className="swatch" data-c="3" />
          Resolved
        </li>
      </ul>
    </div>
  );
}

export function Chart({ data }) {
  switch (data.type) {
    case 'pie':
      return <PieChart rows={data.rows} />;
    case 'donut':
      return <PieChart rows={data.rows} donut />;
    case 'bar':
      return <BarChart rows={data.rows} />;
    case 'hbar':
      return <BarChart rows={data.rows} horizontal />;
    case 'stacked':
      return <StackedChart rows={data.rows} />;
    case 'timeline':
      return <TimelineChart rows={data.rows} />;
    default:
      return null;
  }
}
