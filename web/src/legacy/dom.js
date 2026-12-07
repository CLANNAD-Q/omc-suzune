export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
export function table(headers, rows) {
  if (!rows.length) return el("p", "暂无数据", "muted");
  const wrapper = el("div", null, "table-wrap");
  const out = el("table");
  const head = out.createTHead().insertRow();
  for (const v of headers) { const th = el("th", v); th.scope = "col"; head.append(th); }
  const body = out.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const cell of row) {
      const td = tr.insertCell();
      if (cell instanceof Node) td.append(cell); else td.textContent = cell;
    }
  }
  wrapper.append(out);
  return wrapper;
}

