// Small DOM helpers. Text always goes in as text nodes, never as HTML.
export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== false) node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

export function svg(tag, props = {}, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(props)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

export const keyItem = (cls, text) =>
  el("li", {}, el("span", { class: `swatch ${cls}` }), text);

// A path as ASN boxes, receiving network first, origin last.
export const chain = (asns, seed) =>
  el("span", { class: `chain s${seed}` }, ...asns.flatMap((a, i) => (i ? ["→", el("b", {}, String(a))] : [el("b", {}, String(a))])));

export const calm = matchMedia("(prefers-reduced-motion: reduce)");
