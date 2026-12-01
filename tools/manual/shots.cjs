/*
 * The user manual's pictures, in the order the manual uses them. Each starts
 * from a freshly loaded app (projects page) with the example data made by
 * setup-data.mjs. `run` is code run in the page with `m` (page-helpers.js) and
 * the helpers below; `marks` are drawn after it; `crop` cuts the picture to an
 * element (often one tagged with tag(el, "crop")). `mode` is the example
 * project's mode for the picture ("advanced" unless it says "basic"), and
 * `after` is code run in the page once the picture is saved.
 */

const H = `
const tag = (el, name) => { document.querySelectorAll('[data-shot="' + name + '"]').forEach(e => e.removeAttribute('data-shot')); el.setAttribute('data-shot', name); return el; };
const openProject = async () => {
  const card = await m.waitFor(() => [...document.querySelectorAll('button, a, [role=button], [role=link], div')]
    .filter(e => (e.innerText || '').trim().startsWith('Example project') && (e.innerText || '').includes('North Sea study')).pop());
  card.click();
  await m.waitFor('tour:sidebar');
  await m.sleep(900);
};
const row = (name) => m.waitFor(() => [...document.querySelectorAll('[role=treeitem]')]
  .find(e => (e.innerText || '').split('\\n')[0].trim().startsWith(name)));
const openRow = async (name, wait = 1800) => { (await row(name)).click(); await m.sleep(wait); };
const tab = async (name) => {
  const t = await m.waitFor(() => [...document.querySelectorAll('[role=tab]')].find(e => e.textContent.trim().replace(/[0-9]+$/, '') === name));
  t.click(); await m.sleep(1300);
};
const scrollTo = async (spec, block = 'start', offset = 0) => {
  const el = await m.waitFor(spec);
  let box = el.parentElement;
  while (box && !(box.scrollHeight > box.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  box = box || document.querySelector('main');
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  const delta = block === 'center' ? r.top - b.top - (b.height - r.height) / 2 : r.top - b.top;
  box.scrollTop += delta + offset;
  window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0;
  await m.sleep(800); return el;
};
const cardOf = (title) => {
  const t = m.find('text:' + title);
  if (!t) throw new Error('No card ' + title);
  return t.closest('.ui-card, section, article') || t.parentElement;
};
const newRun = async () => { await m.press('tour:new-run'); await m.sleep(900); };
const builder = async (input, analysis, second) => {
  await newRun();
  await m.pick('css:#run-input, [data-tour=run-input] button[role=combobox]', input);
  await m.pick('css:[data-tour=run-analysis] button[role=combobox]', analysis);
  if (second) await m.pick('css:#run-secondary', second);
  await m.sleep(800);
};
const toTabs = async () => { await scrollTo('tour:run-tabs', 'start', -12); };
const slider = async (f) => {
  const s = await m.waitFor('label:Position along the route');
  const v = Math.round(Number(s.min || 0) + (Number(s.max) - Number(s.min || 0)) * f);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(s, String(v));
  s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true }));
  await m.sleep(1500);
};
const exactRow = (name) => m.waitFor(() => [...document.querySelectorAll('[role=treeitem]')]
  .find(e => (e.innerText || '').split('\\n')[0].trim() === name));
const openExact = async (name, wait = 2400) => { (await exactRow(name)).click(); await m.sleep(wait); };
const startBatch = async () => {
  await row('DC bipole');
  [...document.querySelectorAll('[aria-label^="Create a batch from"]')].find(e => e.getAttribute('aria-label') === 'Create a batch from "DC bipole"').click();
  await m.sleep(1500);
};
const sweepsStep = async () => {
  await startBatch();
  await m.type('css:main input', 'Bipole design study'); await m.press('css:main >> text:Next', 900);
  await m.press('css:main >> text:Next', 1200);
  await m.press('label:Batch design >> starts:One at a time', 800);
  const boxes = [...document.querySelectorAll('main [role=checkbox]')];
  const want = ['Current', 'Burial', 'Cable radius'];
  for (const w of want) { const b = boxes.find(x => (x.innerText || '').trim().startsWith(w)); if (b) { b.click(); await m.sleep(300); } }
  await m.sleep(700);
};
const fieldOf = (label) => {
  const l = [...document.querySelectorAll('main label, main .ui-label')].find(e => e.textContent.trim() === label);
  if (!l) throw new Error('No field ' + label);
  return l.closest('.ui-field');
};
const inputOf = (label) => fieldOf(label).querySelector('input');
const cardTitled = (title) => {
  const h = [...document.querySelectorAll('main h3, main h4, main [title]')].find(e => e.textContent.trim() === title);
  if (!h) throw new Error('No card ' + title);
  let c = h; while (c && !(c.querySelector('canvas, svg') && c.getBoundingClientRect().height > 250)) c = c.parentElement;
  return c;
};
const boxAround = (rects, name = 'shot-box', pad = 0) => {
  const x0 = Math.min(...rects.map(r => r.left)) - pad, y0 = Math.min(...rects.map(r => r.top)) - pad;
  const x1 = Math.max(...rects.map(r => r.right)) + pad, y1 = Math.max(...rects.map(r => r.bottom)) + pad;
  document.getElementById(name)?.remove();
  const b = document.createElement('div'); b.id = name;
  b.style.cssText = 'position:fixed;pointer-events:none;left:' + x0 + 'px;top:' + y0 + 'px;width:' + (x1 - x0) + 'px;height:' + (y1 - y0) + 'px';
  document.body.appendChild(b); return b;
};
const hideHover = () => document.querySelectorAll('[role=tooltip]').forEach(e => e.remove());
`;

const shot = (name, run, extra = {}) => ({ name, run: H + run, ...extra });

module.exports = [
  /* ── Getting started ── */
  shot("projects-list", `await m.waitFor('has:Example project'); await m.sleep(500);`, {
    cropBox: { x: 0, y: 0, width: 1440, height: 330 },
    marks: [
      { t: "has:A North Sea study", n: 1, pad: 2, at: "bl" },
      { t: "text:New project", n: 2, at: "bl" },
      { t: "starts:Import", n: 3, at: "bl" },
      { t: "css:main >> text:Example project", n: 4, at: "bl" },
      { t: "text:Grid", n: 5, at: "bl" },
    ],
  }),
  shot("workspace", `await openProject(); hideHover();`, {
    marks: [
      { t: "tour:sidebar", n: 1, pad: -2, at: "tr" },
      { t: "tour:filter", n: 2, at: "l" },
      { t: "tour:add-cable", n: 3, at: "r" },
      { t: "tour:runs", n: 4, at: "r" },
      { t: "tour:help", n: 5, at: "bl", pad: 1 },
      { t: "tour:preferences", n: 6, at: "br", pad: 1 },
      { t: "tour:mode", n: 7, at: "bl", pad: 1 },
      { t: "tour:new-run", n: 8, at: "bl", pad: 1 },
      { t: "tour:summary", n: 9, at: "bl", pad: 1 },
      { t: "tour:project-menu", n: 10, at: "br", pad: 1 },
      { t: "label:Map key", n: 11, at: "br", pad: 1 },
    ],
  }),
  shot("mode-switch", `await openProject(); hideHover();`, {
    mode: "basic",
    marks: [
      { t: "tour:mode", n: 1, at: "bl", pad: 1 },
      { t: "tour:new-run", n: 2, at: "br", pad: 1 },
    ],
  }),
  shot("welcome", `await openProject(); await m.waitFor('text:Take the tour');`, {
    welcomed: false,
    marks: [{ t: "text:Take the tour", n: 1, at: "l" }, { t: "text:I want to…", n: 2, at: "bl" }],
  }),
  shot("help-menu", `await openProject(); await m.click('tour:help'); await m.waitFor('css:[role=menuitem]');`, {
    cropBox: { x: 640, y: 0, width: 800, height: 260 },
    marks: [
      { t: "tour:help", n: 1, at: "l" },
      { t: "css:[role=menuitem] >> text:I want to…", n: 2, at: "r", pad: 2 },
      { t: "css:[role=menuitem] >> text:Take the tour", n: 3, at: "r", pad: 2 },
      { t: "css:[role=menuitem] >> text:User manual", n: 4, at: "r", pad: 2 },
      { t: "css:[role=menuitem] >> text:Glossary", n: 5, at: "r", pad: 2 },
    ],
  }),
  shot("tour", `await openProject(); await m.click('tour:help'); await m.press('css:[role=menuitem] >> text:Take the tour', 900);
    for (let i = 0; i < 2; i++) { m.key('ArrowRight', window); await m.sleep(500); } await m.sleep(500);`),
  shot("i-want-to", `await openProject(); await m.click('tour:help'); await m.press('css:[role=menuitem] >> text:I want to…', 900);
    await m.press('css:[role=navigation][aria-label=Jobs] >> starts:Study a DC cable along a route', 900);
    await m.waitFor('css:[role=dialog] >> text:Switch to Advanced'); hideHover();`, {
    mode: "basic",
    marks: [
      { t: "css:#i-want-to-search", n: 1, pad: 2, at: "tr" },
      { t: "css:[role=navigation][aria-label=Jobs]", n: 2, pad: 2, at: "tr" },
      { t: "css:[role=dialog] >> text:Switch to Advanced", n: 3, at: "l" },
      { t: "text:Show me", n: 4, at: "l" },
      { t: "text:Read more in the manual", n: 5, at: "tl" },
    ],
  }),
  shot("hover-tip", `await openProject(); await m.hover('tour:new-run', 1000);
    const tip = await m.waitFor(() => [...document.querySelectorAll('body > div')].find(d => d.style.zIndex === '100' || d.className.includes('z-[100]')), 3000).catch(() => null);
    const box = document.createElement('div'); box.id = 'shot-box';
    box.style.cssText = 'position:fixed;left:820px;top:0;width:620px;height:200px;pointer-events:none';
    document.body.appendChild(box);`, {
    crop: "css:#shot-box",
    cropPad: 0,
  }),
  shot("preferences", `await openProject(); await m.press('tour:preferences', 900);`, {
    crop: "css:[role=dialog]",
  }),
  shot("glossary", `await openProject(); await m.click('tour:help'); await m.press('css:[role=menuitem] >> text:Glossary', 900); await m.waitFor('css:[role=dialog]');`, {
    crop: "css:[role=dialog]",
  }),

  /* ── Models ── */
  shot("add-cable", `await openProject(); await m.click('tour:add-cable'); await m.waitFor('css:[role=menuitem]');`, {
    cropBox: { x: 0, y: 0, width: 720, height: 360 },
    marks: [{ t: "text:HVAC cable", n: 1, at: "l" }, { t: "text:DC cable", n: 2, at: "l" }],
  }),
  shot("hvac-form", `await openProject(); await openRow('HVAC export cable', 2200);`, {
    marks: [
      { t: "text:Edit", n: 1, at: "l" },
      { t: "css:main >> text:Start from", n: 2, at: "l" },
      { t: "label:About Conductor lay length", n: 3, at: "r" },
      { t: "css:main label[data-tip*=\"agnetic steel-wire armour\"]", n: 4, at: "l" },
      { t: "css:main >> text:Buried", n: 5, at: "l" },
    ],
  }),
  shot("cable-diagram", `await openProject(); await openRow('HVAC armoured array cable', 2200); await m.press('css:main >> text:Edit', 1000);
    const inst = m.find('css:main >> text:Installation').closest('section');
    const sw = inst.querySelector('[role=switch]'); if (sw.getAttribute('aria-checked') !== 'true') { sw.click(); await m.sleep(500); }
    await m.type(inputOf('Burial depth'), '1.5'); await m.type(inputOf('Water depth'), '30'); await m.sleep(800);
    await scrollTo('css:main >> text:Installation', 'start', -16); hideHover();
    const diagram = m.find('css:main >> text:Cross-section').closest('section');
    boxAround([inst.getBoundingClientRect(), diagram.getBoundingClientRect()]);`, {
    crop: "css:#shot-box",
    cropPad: 8,
    after: `location.reload();`,
  }),
  shot("unit-picker", `await openProject(); await openRow('HVAC export cable', 2200); await m.press('css:main >> text:Edit', 1000);
    const f = fieldOf('Cable radius'); const sec = f.closest('section');
    await scrollTo(sec, 'start', -16);
    await m.click(f.querySelector('[aria-label^="Unit:"]'), 600); await m.waitFor('css:[role=menuitemradio]');
    hideHover(); tag(f.querySelector('[aria-label^="Unit:"]'), 'unit');
    boxAround([sec.getBoundingClientRect(), m.find('css:[role=menu]').getBoundingClientRect()]);`, {
    crop: "css:#shot-box",
    cropPad: 8,
    marks: [
      { t: "css:[data-shot=unit]", n: 1, at: "tl", pad: 2 },
      { t: "css:[role=menu]", n: 2, at: "r", pad: 2 },
    ],
  }),
  shot("hvac-form-edit", `await openProject(); await openRow('HVAC export cable', 2000); await m.press('text:Edit', 900);`, {
    marks: [{ t: "text:Save", n: 1, at: "tr" }, { t: "text:Discard", n: 2, at: "tl" }],
  }),
  shot("dc-form", `await openProject(); await openExact('DC bipole', 2200);`, {
    marks: [{ t: "css:main >> text:Cable configuration", n: 1, at: "l" }],
  }),
  shot("dc-form-lower", `await openProject(); await openExact('DC bipole', 2200); await m.press('css:main >> text:Edit', 1200);
    await scrollTo('css:main >> text:Background geomagnetic field', 'start', -20);`, {
    marks: [
      { t: "css:main >> text:Include", n: 1, at: "l" },
      { t: "css:main >> text:Latitude", n: 2, at: "l" },
      { t: "css:main >> text:Look up", n: 3, at: "l" },
      { t: "css:main >> text:Map figure…", n: 4, at: "l" },
    ],
  }),
  shot("wmm-grid-form", `await openProject(); await openExact('North Sea', 2600);`, {}),
  shot("wmm-line-form", `await openProject(); await openExact('North Sea route', 2600);`, {}),
  shot("bathymetry-form", `await openProject(); await openRow('North Sea seabed', 2600);`, {}),

  shot("map-figure", `await openProject(); await openExact('North Sea route', 2600);
    await m.press('css:main >> text:Map figure…', 1500);
    await m.waitFor('css:[role=dialog] >> text:Open in the figure editor');
    await m.waitFor(() => !m.find('css:[role=dialog] >> starts:Loading the seabed') && m.find('css:[role=dialog] canvas'), 40000);
    await m.sleep(2500); hideHover();`, {
    timeout: 120000,
    marks: [
      { t: "css:[role=dialog] h3[title='Source']", n: 1, at: "l" },
      { t: "css:[role=dialog] h3[title='Extent']", n: 2, at: "l" },
      { t: "css:[role=dialog] h3[title='Map']", n: 3, at: "l" },
      { t: "css:[role=dialog] h3[title='What to draw']", n: 4, at: "l" },
      { t: "css:[role=dialog] >> text:Open in the figure editor", n: 5, at: "tl" },
    ],
  }),
  shot("map-figure-editor", `await openProject(); await openExact('North Sea route', 2600);
    await m.press('css:main >> text:Map figure…', 1500);
    await m.waitFor(() => !m.find('css:[role=dialog] >> starts:Loading the seabed') && m.find('css:[role=dialog] canvas'), 40000);
    await m.sleep(1500); await m.press('css:[role=dialog] >> text:Open in the figure editor', 4000); hideHover();`, {
    timeout: 120000,
  }),

  /* ── Running ── */
  shot("run-builder-hvac", `await openProject(); await builder('HVAC export cable', 'Cross-section');`, {
    marks: [
      { t: "tour:run-input", n: 1, pad: 5 },
      { t: "tour:run-analysis", n: 2, pad: 5 },
      { t: "tour:run-options", n: 3, pad: 5 },
      { t: "css:main >> text:Run name", n: 4, at: "l" },
      { t: "tour:run-button", n: 5, at: "l" },
    ],
  }),

  shot("basic-run", `await openProject(); await builder('HVAC export cable', 'Cross-section');`, {
    mode: "basic",
    marks: [
      { t: "tour:run-input", n: 1, pad: 5 },
      { t: "tour:run-analysis", n: 2, pad: 5 },
      { t: "tour:run-options", n: 3, pad: 5 },
      { t: "tour:run-button", n: 4, at: "l" },
    ],
  }),

  /* ── HVAC run ── */
  shot("run-header", `await openProject(); await openRow('HVAC export cable: Cross', 3500);`, {
    marks: [
      { t: "css:main input", n: 1, at: "l" },
      { t: "css:main textarea", n: 2, at: "tl" },
      { t: "text:Compare runs", n: 3, at: "bl" },
      { t: "text:Edit as new", n: 4, at: "bl" },
      { t: "text:Re-run", n: 5, at: "br" },
      { t: "starts:Finished in", n: 6, at: "l" },
    ],
  }),
  shot("hvac-plots", `await openProject(); await openRow('HVAC export cable: Cross', 3500); await toTabs();`, {
    marks: [
      { t: "tour:run-tabs", n: 1, at: "l" },
      { t: "tour:report", n: 2, at: "l" },
      { t: "tour:plot-actions", n: 3, at: "tr" },
      { t: "tour:plot-toolbar", n: 4, at: "l" },
    ],
  }),
  shot("basic-plots", `await openProject(); await openRow('HVAC export cable: Cross', 3500); await toTabs();`, {
    mode: "basic",
    marks: [
      { t: "tour:run-tabs", n: 1, at: "l" },
      { t: "tour:plot-actions", n: 2, at: "tr" },
      { t: "tour:plot-toolbar", n: 3, at: "l" },
    ],
  }),
  shot("plot-toolbar", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    tag(m.find('tour:plot-toolbar'), 'crop');`, {
    crop: "css:[data-shot=crop]",
    cropPad: 4,
  }),
  shot("hvac-map-hover", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    await toTabs(); const pa = m.find('tour:plot-actions'); let card = pa; while (card && !(card.getBoundingClientRect().height > 400)) card = card.parentElement; tag(card, 'crop');
    const cv = [...card.querySelectorAll('canvas')].pop(); await m.hoverAt(cv, 0.62, 0.42, 900);`, {
    crop: "css:[data-shot=crop]",
  }),
  shot("contours", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    await toTabs(); await m.press('label:Colours', 700);
    await m.press('css:[aria-label="Contour levels"] >> text:Custom', 500);
    const lv = await m.waitFor('css:[aria-label="Colour scale"] input[placeholder="1, 10, 100"]');
    await m.type(lv, '10, 50, 100, 500, 1000');
    lv.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await m.sleep(500);
    const sw = m.find('css:[aria-label="Colour scale"] [role=switch]'); if (sw.getAttribute('aria-checked') !== 'true') sw.click();
    await m.sleep(900); hideHover();
    const pa = m.find('tour:plot-actions'); let card = pa; while (card && !(card.getBoundingClientRect().height > 400)) card = card.parentElement;
    boxAround([card.getBoundingClientRect(), m.find('css:[aria-label="Colour scale"]').getBoundingClientRect()]);`, {
    crop: "css:#shot-box",
    marks: [
      { t: "label:Colours", n: 1, at: "tl", pad: 2 },
      { t: "css:[aria-label='Contour levels']", n: 2, at: "l", pad: 2 },
      { t: "css:[aria-label='Colour scale'] input[placeholder='1, 10, 100']", n: 3, at: "l", pad: 2 },
      { t: "css:[aria-label='Colour scale'] >> text:Label the levels", n: 4, at: "l", pad: 3 },
    ],
  }),
  shot("hvac-results", `await openProject(); await openRow('HVAC export cable: Cross', 3500); await tab('Results');`, {}),
  shot("hvac-results-exposure", `await openProject(); await openRow('HVAC export cable: Cross', 3500); await tab('Results');
    await scrollTo('has:Distance to each level', 'start', -40);`, {}),
  shot("profile-envelope", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    await scrollTo('text:|B| against distance from the cable', 'start', -60); hideHover();
    const a = cardTitled('|B| against distance from the cable'), b = cardTitled('|E| against distance from the cable');
    boxAround([a.getBoundingClientRect(), b.getBoundingClientRect()], 'shot-box', 4);
    tag(a.querySelector('[data-legend-item][data-label="Largest over one lay length"]'), 'env');
    a.querySelector('[data-legend-item][data-label^="One plane"]').setAttribute('data-shot2', 'plane');`, {
    crop: "css:#shot-box",
    cropPad: 0,
    marks: [
      { t: "css:[data-shot=env]", n: 1, at: "tl", pad: 2 },
      { t: "css:[data-shot2=plane]", n: 2, at: "tr", pad: 2 },
    ],
  }),
  shot("file-info", `await openProject(); await openRow('HVAC export cable: Cross', 3500); await tab('File info');`, {}),
  shot("log", `await openProject(); await openRow('HVAC export cable: Cross', 3500); await tab('Log');`, {}),

  /* ── DC run ── */
  shot("dc-plots", `await openProject(); await openRow('DC bipole: Cross', 3500); await toTabs();`, {}),
  shot("dc-plots-more", `await openProject(); await openRow('DC bipole: Cross', 3500); await scrollTo('text:Scalar anomaly ΔF', 'start', -60);`, {}),
  shot("dc-heading-rose", `await openProject(); await openRow('DC bipole: Cross', 3500); await scrollTo('text:Effect against cable heading', 'start', -60);`, {}),

  /* ── Analyse and export ── */
  shot("analyse-menu", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    await toTabs(); await m.click('css:[data-tour=plot-actions] button'); await m.waitFor('css:[role=menuitem]');`, {
    marks: [
      { t: "css:[data-tour=plot-actions] button", n: 1, at: "tl" },
      { t: "css:[role=menuitem] >> starts:Slice", n: 2, at: "r", pad: 2 },
      { t: "css:[role=menuitem] >> starts:Threshold", n: 3, at: "r", pad: 2 },
      { t: "css:[role=menuitem] >> starts:Compare", n: 4, at: "r", pad: 2 },
      { t: "css:[role=menuitem] >> starts:Values at points", n: 5, at: "r", pad: 2 },
    ],
  }),
  shot("analyse-slice", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    await toTabs(); await m.click('css:[data-tour=plot-actions] button'); await m.press('css:[role=menuitem] >> starts:Slice', 2500); await m.waitFor('css:[role=dialog]');`, {}),
  shot("analyse-threshold", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    await toTabs(); await m.click('css:[data-tour=plot-actions] button'); await m.press('css:[role=menuitem] >> starts:Threshold', 2500); await m.waitFor('css:[role=dialog]');`, {}),
  shot("export-menu", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    await toTabs(); const ex = [...document.querySelectorAll('[data-tour=plot-actions] button')][1]; await m.click(ex); await m.waitFor('css:[role=menuitem]');`, {
    marks: [
      { t: "css:[role=menuitem] >> starts:Image", n: 1, at: "r", pad: 2 },
      { t: "css:[role=menuitem] >> starts:Data", n: 2, at: "r", pad: 2 },
      { t: "css:[role=menuitem] >> starts:Figure", n: 3, at: "r", pad: 2 },
    ],
  }),
  shot("figure-editor", `await openProject(); await openRow('HVAC export cable: Cross', 3500);
    await m.click('css:[data-tour=plot-actions] >> starts:Export'); await m.press('css:[role=menuitem] >> starts:Figure for a report', 3000);`, {
    marks: [
      { t: "css:[role=dialog] >> text:Size", n: 1, at: "l" },
      { t: "css:[role=dialog] >> text:Look", n: 2, at: "l" },
      { t: "css:[role=dialog] >> text:Copy image", n: 3, at: "l" },
      { t: "css:[role=dialog] >> text:Save PNG", n: 4, at: "tr" },
    ],
  }),
  shot("values-at-points", `await openProject(); await openRow('DC bipole: Cross', 3500);
    const menus = [...document.querySelectorAll('[data-tour=plot-actions] button')].filter(b => b.textContent.trim().startsWith('Analyse'));
    await m.click(menus[0]); await m.press('css:[role=menuitem] >> starts:Values at points', 900);
    await m.type('css:[role=dialog] textarea', '0, 1\\n2, 0.5\\n-3, 4\\n0, 10');
    await m.press('css:[role=dialog] >> text:Evaluate', 2500);`, { crop: "css:[role=dialog]" }),
  shot("report", `await openProject(); await openRow('HVAC export cable: Cross', 3500); await m.press('tour:report', 4000);`, {
    crop: "css:[role=dialog]",
  }),

  /* ── Route profile ── */
  shot("run-builder-route", `await openProject(); await builder('DC bipole', 'Route profile', 'North Sea route');
    await scrollTo('tour:run-options', 'start', -20);`, {
    marks: [
      { t: "css:main >> text:Installation along the route", n: 1, at: "l" },
      { t: "css:main >> text:Sensor level", n: 2, at: "l" },
    ],
  }),
  shot("route-explorer", `await openProject(); await openRow('DC bipole: Route profile', 6000); await slider(0.4);
    await scrollTo("css:section[aria-label='Route explorer']", 'start', -58);`, {
    marks: [
      { t: "label:Level", n: 1, at: "bl" },
      { t: "label:Quantity", n: 2, at: "bl" },
      { t: "label:Play along the route", n: 3, at: "tl" },
      { t: "label:Position along the route", n: 4, at: "tl", pad: 3 },
      { t: "text:Pin as A", n: 5, at: "tr" },
      { t: "label:The chosen point", n: 6, at: "bl", pad: 3 },
    ],
  }),
  shot("route-explorer-panel", `await openProject(); await openRow('DC bipole: Route profile', 6000); await slider(0.4);
    await scrollTo('label:Route view', 'start', -110);`, {
    marks: [
      { t: "starts:Cross-section at", n: 1, at: "l" },
      { t: "text:Open as a cross-section run", n: 2, at: "tr" },
      { t: "label:Route view", n: 3, at: "tr" },
    ],
  }),
  shot("route-3d", `await openProject(); await openRow('DC bipole: Route profile', 6000); await slider(0.4);
    await scrollTo('label:Route view', 'start', -110); await m.press('label:Route view >> text:3D', 9000);`, {}),
  shot("route-closeup", `await openProject(); await openRow('DC bipole: Route profile', 6000); await slider(0.4);
    await scrollTo('label:Route view', 'start', -110); await m.press('label:Route view >> text:Close-up', 9000);`, {}),
  shot("route-headings", `await openProject(); await openRow('DC bipole: Route profile', 6000); await slider(0.4);
    await scrollTo('label:Route view', 'start', -110); await m.press('label:Route view >> text:Headings', 2500);`, {}),
  shot("route-strips", `await openProject(); await openRow('DC bipole: Route profile', 6000); await slider(0.4);
    await scrollTo('text:Seabed along the route', 'start', -60);`, {}),
  shot("route-summary", `await openProject(); await openRow('DC bipole: Route profile', 6000);
    await scrollTo("css:section[aria-label='Summary by distance']", 'start', -12);`, {}),
  shot("route-compare", `await openProject(); await openRow('DC bipole: Route profile', 6000); await slider(0.25);
    await m.press('text:Pin as A', 600); await slider(0.6);
    await m.press('starts:Compare A and B', 8000);`, {}),

  /* ── Other analyses ── */
  shot("area-map", `await openProject(); await openRow('DC bipole: Area map', 4500); await toTabs();`, {}),
  shot("wmm-grid-map", `await openProject(); await openRow('North Sea: Geomagnetic', 4000); await toTabs();`, {}),
  shot("wmm-line-profile", `await openProject(); await openRow('North Sea route: Geomagnetic', 4000); await toTabs();`, {}),
  shot("bathymetry-map", `await openProject(); await openRow('North Sea seabed: Bathymetry', 4000); await toTabs();`, {}),

  /* ── Batches ── */
  shot("batch-wizard-name", `await openProject(); await startBatch();
    await m.type('css:main input', 'Bipole design study');`, {
    marks: [
      { t: "label:Batch wizard steps", n: 1, at: "l" },
      { t: "css:main input", n: 2, at: "l" },
      { t: "css:main >> text:Next", n: 3, at: "l" },
    ],
  }),
  shot("batch-wizard-type", `await openProject(); await startBatch();
    await m.type('css:main input', 'Bipole design study'); await m.press('css:main >> text:Next', 900);`, {
    marks: [{ t: "label:Batch type", n: 1, at: "l" }],
  }),
  shot("batch-wizard-sweeps", `await openProject(); await sweepsStep();`, {
    marks: [
      { t: "label:Batch design", n: 1, at: "l" },
      { t: "css:main [role=checkbox]", n: 2, at: "l" },
    ],
  }),
  shot("batch-explorer", `await openProject(); await openExact('DC bipole', 1500);
    await openRow('Bipole sensitivity', 3500);`, {
    marks: [
      { t: "text:Filters", n: 1, at: "l" },
      { t: "css:main tbody [role=checkbox], main tbody input[type=checkbox]", n: 2, at: "l" },
      { t: "text:Grid", n: 3, at: "bl" },
      { t: "starts:Run selected", n: 4, at: "l" },
      { t: "text:Batch configuration", n: 5, at: "l" },
    ],
  }),
  shot("batch-results", `await openProject(); await openRow('Bipole sensitivity: Batch', 4000); await toTabs();`, {
    marks: [
      { t: "text:Metric", n: 1, at: "l" },
      { t: "starts:Sensitivity of", n: 2, at: "l" },
      { t: "text:Elasticity", n: 3, at: "tr" },
    ],
  }),

  /* ── Project tools ── */
  shot("summary", `await openProject(); await m.press('tour:summary', 2500);`, {}),
  shot("project-menu", `await openProject(); await m.click('tour:project-menu'); await m.waitFor('css:[role=menuitem]');`, { cropBox: { x: 640, y: 0, width: 800, height: 200 } }),
  shot("filter", `await openProject(); await m.type('css:[data-tour=filter] input', 'route'); await m.sleep(600);`, {}),
];
