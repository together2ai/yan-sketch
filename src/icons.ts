/** YanSketch's line icons, drawn on a 20×20 grid. */
function icon(body: string): string {
  return (
    `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  );
}

export const ICONS = {
  // Drawing tools
  hand: icon(
    '<path d="M6.5 10.5V5.25a1.25 1.25 0 1 1 2.5 0V9V3.75a1.25 1.25 0 1 1 2.5 0V9V5a1.25 1.25 0 1 1 2.5 0v4.75V7a1.25 1.25 0 1 1 2.5 0v4.5a5.5 5.5 0 0 1-5.5 5.5h-.5a5.5 5.5 0 0 1-4.5-2.35L3.7 11.4a1.25 1.25 0 0 1 2-1.5l.8.85"/>',
  ),
  selection: icon('<path d="M4 2.75 6 16l3.3-3.7 3.15 4.9 2-1.35-3.1-4.9 5-.7Z"/>'),
  rectangle: icon('<path d="M3.5 5.5h13v9h-13z"/>'),
  diamond: icon('<path d="m10 3 7 7-7 7-7-7z"/>'),
  ellipse: icon('<ellipse cx="10" cy="10" rx="6.75" ry="5.5"/>'),
  arrow: icon('<path d="m4 15.5 12-11m-6 .5 6-.5-.65 6"/>'),
  line: icon('<path d="m4.5 14.75 11-9.5"/>'),
  freedraw: icon('<path d="M3.5 16.5c2.5.5 4.75-.25 6-2m-.5-2 5-8a1.5 1.5 0 0 1 2.5 1.65l-5 8-3.5 1zM13.1 5.85l2.5 1.65"/>'),
  text: icon('<path d="M4.5 6V4h11v2M10 4v12m-3 0h6"/>'),
  formula: icon('<path d="m3.5 10.5 2.75 4 3.2-8H17m-5 3.5 3.5 3.5m0-3.5L12 13.5"/>'),
  eraser: icon('<path d="m9.3 4.6 6.1 5.25a1.25 1.25 0 0 1 .15 1.75l-4 4.65H7l-3.2-2.8a1.25 1.25 0 0 1-.1-1.75Zm-3.7 4.5 7.3 6.25m-1.35.9h5.25"/>'),
  lock: icon('<path d="M6.75 8V6a3.25 3.25 0 0 1 6.5 0v2M10 11.5v2"/><rect x="4.75" y="8" width="10.5" height="8.25" rx="1.25"/>'),
  unlock: icon('<path d="M6.75 8V6a3.25 3.25 0 0 1 6.25-1.2M10 11.5v2"/><rect x="4.75" y="8" width="10.5" height="8.25" rx="1.25"/>'),

  // Workspace and view
  menu: icon('<path d="M4 5.5h12m-12 4.5h9.5M4 14.5h12"/>'),
  sidebar: icon('<rect x="2.75" y="4" width="14.5" height="12" rx="1.5"/><path d="M8 4v12M4.8 7h1.1m-1.1 3h1.1"/>'),
  more: icon('<g fill="currentColor" stroke="none"><circle cx="5" cy="10" r="1"/><circle cx="10" cy="10" r="1"/><circle cx="15" cy="10" r="1"/></g>'),
  undo: icon('<path d="M3 8h9a4 4 0 0 1 0 8H9M6.5 4.5 3 8l3.5 3.5"/>'),
  redo: icon('<path d="M17 8H8a4 4 0 1 0 0 8h3m2.5-11.5L17 8l-3.5 3.5"/>'),
  plus: icon('<path d="M10 4.5v11m-5.5-5.5h11"/>'),
  minus: icon('<path d="M4.5 10h11"/>'),
  help: icon('<circle cx="10" cy="10" r="7.25"/><path d="M8 7.75a2.1 2.1 0 1 1 3.45 1.6c-.9.55-1.45 1-1.45 1.9"/><circle cx="10" cy="14" r=".75" fill="currentColor" stroke="none"/>'),
  check: icon('<path d="m4.5 10 3.75 3.75 7.25-7.5"/>'),
  fileNew: icon('<path d="M12.25 3.5H5.5v13h9v-10zM12.25 3.5V7h2.25M10 9.5v4m-2-2h4"/>'),
  open: icon('<path d="M3.5 15.75V5.25H8l1.25 1.5h6.25v1.5m-12 7.5 2.1-6.25H17l-1.75 6.25Z"/>'),
  save: icon('<path d="M3.75 12v4h12.5v-4M10 3.75v8m-3-3 3 3 3-3"/>'),
  image: icon('<rect x="3" y="4.5" width="14" height="11" rx="1.5"/><circle cx="7.25" cy="8" r="1"/><path d="m4 14 3.5-3.5 2 2 3.5-4 3 3.5"/>'),
  grid: icon('<path d="M3.75 3.75h12.5v12.5H3.75zM8 3.75v12.5M12 3.75v12.5M3.75 8h12.5m-12.5 4h12.5"/>'),
  sun: icon('<circle cx="10" cy="10" r="3.25"/><path d="M10 3v1.5m0 11V17M3 10h1.5m11 0H17M5 5l1 1m8 8 1 1M5 15l1-1m8-8 1-1"/>'),
  moon: icon('<path d="M15.75 12.4A6.75 6.75 0 0 1 7.6 4.25a6.6 6.6 0 1 0 8.15 8.15Z"/>'),
  fit: icon('<path d="M7.5 3.5h-4v4m9-4h4v4m0 5v4h-4m-5 0h-4v-4"/><rect x="7.25" y="7.25" width="5.5" height="5.5" rx="1"/>'),

  // Element actions
  trash: icon('<path d="M3.75 6.25h12.5m-9-2h5.5v2m-7.5 0 1 10h7.5l1-10m-6 2.5v5m2.5-5v5"/>'),
  duplicate: icon('<path d="M12.25 5V3.75h-8.5v8.5H5"/><rect x="7" y="7" width="9.25" height="9.25" rx="1.25"/>'),
  group: icon('<rect x="3" y="3" width="14" height="14" rx="2" stroke-dasharray="1.8 2"/><path d="M6.5 6.5h4v4h-4zm5 5h2v2h-2z"/>'),
  ungroup: icon('<path d="M3.25 3.25h5v5h-5zm8.5 8.5h5v5h-5zm2-7.25H16v2.25M6.25 15.5H4v-2.25"/>'),
  toFront: icon('<path d="M4 4.5h12m-6 12V8m-3 3 3-3 3 3"/>'),
  forward: icon('<path d="M10 16V4.75m-4 4 4-4 4 4"/>'),
  backward: icon('<path d="M10 4v11.25m-4-4 4 4 4-4"/>'),
  toBack: icon('<path d="M4 15.5h12m-6-12V12m-3-3 3 3 3-3"/>'),

  // Style options
  fillHachure: icon('<rect x="4" y="4" width="12" height="12" rx="1.25"/><path d="m4.5 9.5 5-5m-4.75 11 10.5-10.5m-5.15 10.5 5.4-5.4" stroke-width="1"/>'),
  fillCross: icon('<rect x="4" y="4" width="12" height="12" rx="1.25"/><path d="m4.5 9.5 5-5m-4.75 11 10.5-10.5m-5.15 10.5 5.4-5.4m-11 0 5.4 5.4M4.75 5l10.5 10.5m-5.15-11 5.4 5.4" stroke-width="1"/>'),
  fillSolid: icon('<rect x="4.25" y="4.25" width="11.5" height="11.5" rx="1.25" fill="currentColor"/>'),
  widthThin: icon('<path d="M4.25 10h11.5" stroke-width="1.2"/>'),
  widthBold: icon('<path d="M4.25 10h11.5" stroke-width="2.6"/>'),
  widthExtra: icon('<path d="M4.25 10h11.5" stroke-width="4.25"/>'),
  strokeSolid: icon('<path d="M3.75 10h12.5"/>'),
  strokeDashed: icon('<path d="M3.75 10h3m1.75 0h3m1.75 0h3"/>'),
  strokeDotted: icon('<g fill="currentColor" stroke="none"><circle cx="4" cy="10" r=".9"/><circle cx="8" cy="10" r=".9"/><circle cx="12" cy="10" r=".9"/><circle cx="16" cy="10" r=".9"/></g>'),
  roughNone: icon('<path d="M3.5 14c3-7 10-7 13 0"/>'),
  roughSome: icon('<path d="M3.5 14c2.4-5.8 5.1-3.5 6.5-4.5s4.25.6 6.5 4.5"/>'),
  roughMore: icon('<path d="M3.5 14c2-2.3 1.05-5.2 3.8-4.45 2.7.75 2.45-1.85 4.65-.5 1.2.8.45 2.85 2.05 2.35 1.2-.35 2.45 1 2.5 2.6"/>'),
  edgeSharp: icon('<path d="M5 15V5h10"/>'),
  edgeRound: icon('<path d="M5 15v-4.5A5.5 5.5 0 0 1 10.5 5H15"/>'),
  headNone: icon('<path d="M3.5 10h13"/>'),
  headArrow: icon('<path d="M3.5 10h13m-3.75-3.5L16.5 10l-3.75 3.5"/>'),
  headTriangle: icon('<path d="M3.5 10h8.25"/><path d="m11.75 7 4.75 3-4.75 3z" fill="currentColor"/>'),
  headDot: icon('<path d="M3.5 10h9"/><circle cx="14.5" cy="10" r="2" fill="currentColor"/>'),
  headBar: icon('<path d="M3.5 10h12m0-3.75v7.5"/>'),
  alignLeft: icon('<path d="M4 5.5h12m-12 4.5h7.5M4 14.5h10"/>'),
  alignCenter: icon('<path d="M4 5.5h12m-9.75 4.5h7.5M5 14.5h10"/>'),
  alignRight: icon('<path d="M4 5.5h12m-7.5 4.5H16M6 14.5h10"/>'),
};
