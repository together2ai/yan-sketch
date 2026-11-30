/** Inline icons: 24×24 line drawings that take the current text colour. */
function icon(body: string): string {
  return (
    `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  );
}

export const ICONS = {
  // Tools
  hand: icon(
    '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-6.5v-2a1.5 1.5 0 0 1 3 0V12m0-6.5a1.5 1.5 0 0 1 3 0V12m0-3.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-2c-2 0-3.3-.8-4.4-2.2L3.7 14.9a1.6 1.6 0 0 1 2.4-2L8 15"/>',
  ),
  selection: icon('<path d="M5 4l5.5 15 2.3-6.2L19 10.5z"/>'),
  rectangle: icon('<rect x="4" y="5.5" width="16" height="13" rx="2.5"/>'),
  diamond: icon('<path d="M12 3.5l8.5 8.5-8.5 8.5L3.5 12z"/>'),
  ellipse: icon('<ellipse cx="12" cy="12" rx="8.5" ry="7.5"/>'),
  arrow: icon('<path d="M4 12h15M13.5 6.5L19 12l-5.5 5.5"/>'),
  line: icon('<path d="M5 19L19 5"/>'),
  freedraw: icon('<path d="M4 20l1.2-4.6L16.6 4a2 2 0 0 1 2.8 0l.6.6a2 2 0 0 1 0 2.8L8.6 18.8zM14.5 6l3.5 3.5"/>'),
  text: icon('<path d="M5 7V5h14v2M12 5v14M9 19h6"/>'),
  formula: icon('<path d="M17.5 7V5H6.5l6 7-6 7H17.5v-2"/>'),
  markdown: icon('<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M6.5 15V9.5l2.5 3 2.5-3V15M16 9.5V15m-2.2-2.2L16 15l2.2-2.2"/>'),
  // Putting a picture on the drawing. A glyph of its own: `image`, below, already stands for exporting one.
  picture: icon(
    '<rect x="3.5" y="6.5" width="14" height="13" rx="2"/><circle cx="8" cy="11" r="1.4"/><path d="M4 17l4-3.5 3 2.5 2.5-2 4 3.5M19 2.5v5M16.5 5h5"/>',
  ),
  eraser: icon(
    '<path d="M8.5 19.5l-4.6-4.6a1.8 1.8 0 0 1 0-2.5l8.3-8.3a1.8 1.8 0 0 1 2.5 0l5.2 5.2a1.8 1.8 0 0 1 0 2.5L12.2 19.5zM7.5 9.5l7 7M8.5 19.5H20"/>',
  ),
  lock: icon('<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'),
  unlock: icon('<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 7.6-1.8"/>'),

  // Chrome
  menu: icon('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  sidebar: icon('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15"/>'),
  more: icon('<path stroke-width="2.6" d="M6 12h.01M12 12h.01M18 12h.01"/>'),
  undo: icon('<path d="M8 6L4 10l4 4"/><path d="M4 10h10a5 5 0 0 1 0 10h-3"/>'),
  redo: icon('<path d="M16 6l4 4-4 4"/><path d="M20 10H10a5 5 0 0 0 0 10h3"/>'),
  plus: icon('<path d="M12 5v14M5 12h14"/>'),
  minus: icon('<path d="M5 12h14"/>'),
  help: icon('<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8M12 16.7v.1"/>'),
  check: icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  fileNew: icon(
    '<path d="M13.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5z"/><path d="M13.5 3.5v5h5M12 12v5M9.5 14.5h5"/>',
  ),
  open: icon(
    '<path d="M3.5 18V6.5A1.5 1.5 0 0 1 5 5h4l2 2.5h7.5A1.5 1.5 0 0 1 20 9v9a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z"/>',
  ),
  save: icon(
    '<path d="M5 4h11l4 4v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  ),
  image: icon(
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 3.5 3 3-2.5 5 4"/>',
  ),
  grid: icon('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M4 14.5h16M9.5 4v16M14.5 4v16"/>'),
  sun: icon(
    '<circle cx="12" cy="12" r="3.8"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>',
  ),
  moon: icon('<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>'),
  fit: icon(
    '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>',
  ),

  // Element actions
  trash: icon(
    '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 11.2a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8L17.5 7M10 11v5.5M14 11v5.5"/>',
  ),
  duplicate: icon(
    '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M5.5 15.5H5A1.5 1.5 0 0 1 3.5 14V6a2 2 0 0 1 2-2h8A1.5 1.5 0 0 1 15 5.5V6"/>',
  ),
  group: icon(
    '<rect x="3.5" y="3.5" width="17" height="17" rx="2" stroke-dasharray="3 3"/><rect x="7" y="7" width="5" height="5" rx="1"/><rect x="12" y="12" width="5" height="5" rx="1"/>',
  ),
  ungroup: icon(
    '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/><path d="M15 5h3a1 1 0 0 1 1 1v3M9 19H6a1 1 0 0 1-1-1v-3" stroke-dasharray="2 2.5"/>',
  ),
  toFront: icon('<path d="M12 20V9M7 13.5l5-5 5 5M5 4.5h14"/>'),
  forward: icon('<path d="M12 19V6M6.5 11.5L12 6l5.5 5.5"/>'),
  backward: icon('<path d="M12 5v13M6.5 12.5L12 18l5.5-5.5"/>'),
  toBack: icon('<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/>'),

  // Style options
  fillHachure: icon(
    '<rect x="4.5" y="4.5" width="15" height="15" rx="2.5"/><path d="M5.5 12.5l7-7M6.5 17.5l11-11M11.5 18.5l7-7" stroke-width="1.2"/>',
  ),
  fillCross: icon(
    '<rect x="4.5" y="4.5" width="15" height="15" rx="2.5"/><path d="M5.5 12.5l7-7M6.5 17.5l11-11M11.5 18.5l7-7M11.5 5.5l7 7M6.5 6.5l11 11M5.5 11.5l7 7" stroke-width="1.2"/>',
  ),
  fillSolid: icon('<rect x="4.5" y="4.5" width="15" height="15" rx="2.5" fill="currentColor"/>'),
  widthThin: icon('<path d="M5 12h14" stroke-width="1.5"/>'),
  widthBold: icon('<path d="M5 12h14" stroke-width="3.2"/>'),
  widthExtra: icon('<path d="M5 12h14" stroke-width="5.5"/>'),
  strokeSolid: icon('<path d="M4 12h16"/>'),
  strokeDashed: icon('<path d="M4 12h16" stroke-dasharray="4.5 3.6"/>'),
  strokeDotted: icon('<path d="M4.5 12h16" stroke-dasharray="0.1 3.8" stroke-width="2.2"/>'),
  roughNone: icon('<path d="M4 16c4-9 12-9 16 0"/>'),
  roughSome: icon('<path d="M4 15.5c2.5-5.5 5-7 7.5-4s4.5 3 8.5-3.5"/>'),
  roughMore: icon('<path d="M4 14.5c1.5-6 4-6 5 0s3.5 4 5-2 3.5-4 6 2"/>'),
  edgeSharp: icon('<path d="M5 19V5h14"/>'),
  edgeRound: icon('<path d="M5 19v-7a7 7 0 0 1 7-7h7"/>'),
  headNone: icon('<path d="M5 12h14"/>'),
  headArrow: icon('<path d="M5 12h14M13.5 7l5.5 5-5.5 5"/>'),
  headTriangle: icon('<path d="M5 12h8"/><path d="M13 7.5l6.5 4.5-6.5 4.5z" fill="currentColor"/>'),
  headDot: icon('<path d="M5 12h9"/><circle cx="16.5" cy="12" r="2.8" fill="currentColor"/>'),
  headBar: icon('<path d="M5 12h13.5M18.5 7v10"/>'),
  alignLeft: icon('<path d="M5 7h14M5 12h8M5 17h11"/>'),
  alignCenter: icon('<path d="M5 7h14M8 12h8M6.5 17h11"/>'),
  alignRight: icon('<path d="M5 7h14M11 12h8M8 17h11"/>'),
};
