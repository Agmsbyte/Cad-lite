type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Tworzy element. Teksty trafiają przez textContent, więc nazwy z plików nie staną się znacznikami. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    // Pole list wskazuje listę podpowiedzi, ale przeglądarka przyjmuje je tylko jako atrybut.
    else if (k in el && !k.startsWith('aria') && k !== 'list') (el as unknown as Props)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.filter((c): c is Node | string => !!c || c === ''));
  return el;
}

export const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

export function icon(paths: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths.split('|')) {
    const dashed = d.startsWith('~');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', dashed ? d.slice(1) : d);
    if (dashed) p.setAttribute('stroke-dasharray', '2 3');
    svg.append(p);
  }
  return svg;
}
