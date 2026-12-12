export function styleFor(node, base, renderer) {
  return { ...base, ...base[renderer], ...node.theme, ...node.theme?.[renderer] };
}

export function measure(node, styles) {
  const style = styles(node);
  const horizontal = node.direction === 'horizontal';
  const container = node.type === 'stack' || node.type === 'panel';
  const children = container ? node.children.filter(child => child.visible).map(child => measure(child, styles)) : [];
  const padding = container ? node.padding ?? style.padding : 0;
  const gap = node.gap ?? style.gap;
  const title = node.type === 'panel' && node.label ? style.controlHeight : 0;
  const row = style.controlHeight;
  const fontSize = node.fontSize ?? style.fontSize;
  const widths = children.map(child => child.width);
  const heights = children.map(child => child.height);
  const gaps = Math.max(0, children.length - 1) * gap;
  const sum = values => values.reduce((total, value) => total + value, 0) + gaps;
  let width = style.controlWidth;
  let height = row;
  if (container) {
    const titleWidth = title ? node.label.length * fontSize * 0.58 : 0;
    width = Math.max(titleWidth, horizontal ? sum(widths) : Math.max(0, ...widths)) + 2 * padding;
    height = (horizontal ? Math.max(0, ...heights) : sum(heights)) + 2 * padding + title;
  }
  if (node.type === 'label') {
    const lines = node.label.split('\n');
    width = Math.max(...lines.map(line => line.length)) * fontSize * 0.63 + 4;
    height = fontSize * 1.35 * lines.length;
  }
  if (node.type === 'slider') height = row * 1.25;
  if (node.type === 'radio') height = horizontal
    ? row * (node.label ? 2 : 1)
    : row * (node.options.length + Number(Boolean(node.label)));
  if (node.type === 'spacer') width = height = node.size ?? 0;
  if (node.type === 'separator') {
    if (node.direction !== 'vertical') height = 2;
    else { width = 2; height = style.controlHeight; }
  }
  return { node, children, horizontal, padding, gap, title, width: node.width ?? width, height: node.height ?? height };
}

const offset = (free, align) => Math.max(0, free) * ({ center: 0.5, end: 1 }[align] ?? 0);

export function arrange(box, visit, x = 0, y = 0, width = box.width, height = box.height) {
  visit(box.node, { x, y, width, height, title: box.title });
  const { node, horizontal, padding, gap, children, title } = box;
  if (!children.length) return;
  const innerWidth = width - 2 * padding;
  const innerHeight = height - 2 * padding - title;
  const primary = horizontal ? 'width' : 'height';
  const cross = horizontal ? 'height' : 'width';
  const mainAlign = horizontal ? node.alignX : node.alignY;
  const crossAlign = horizontal ? node.alignY : node.alignX;
  const mainSize = horizontal ? innerWidth : innerHeight;
  const crossSize = horizontal ? innerHeight : innerWidth;
  const free = mainSize - children.reduce((total, child) => total + child[primary], 0) - gap * (children.length - 1);
  const expands = child => child.node.expand || child.node.flexible;
  const flexible = children.filter(expands).length;
  let cursor = flexible ? 0 : offset(free, mainAlign);
  for (const child of children) {
    const main = child[primary] + (expands(child) ? Math.max(0, free) / flexible : 0);
    const stretch = crossAlign === 'stretch' && child.node[cross] == null;
    const across = stretch ? Math.max(0, crossSize) : child[cross];
    const shift = offset(crossSize - across, crossAlign);
    arrange(child, visit, x + padding + (horizontal ? cursor : shift),
      y + padding + title + (horizontal ? shift : cursor),
      horizontal ? main : across, horizontal ? across : main);
    cursor += main + gap;
  }
}
