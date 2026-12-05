const { chromium } = require('playwright');
const OUT = process.env.OUT || require('os').tmpdir() + '/rushes-style-audit';
require('fs').mkdirSync(OUT + '/pairs', { recursive: true });
// The mockups live in the rushes-site repo; MOCKUPS points at its docs/research folder (default: a sibling checkout).
const MOCKUPS = process.env.MOCKUPS || require('path').resolve(__dirname, '../../../../rushes-site/docs/research');
const MK = {
  views: 'file://' + MOCKUPS + '/desk-views/index.html',
  tabs: 'file://' + MOCKUPS + '/desk-views-tabs/index.html',
  looks: 'file://' + MOCKUPS + '/desk-looks/index.html',
};
const BUILD = process.env.BUILD || 'http://127.0.0.1:4599/p/2ae785yx/';

async function browser() {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  return { b, ctx };
}

// Mockup: put the 1440x900 desk at the top-left of the viewport at scale 1, in the full-size overlay (keys live there).
async function openMock(ctx, which = 'views') {
  const p = await ctx.newPage();
  await p.goto(MK[which], { waitUntil: 'networkidle' });
  await p.evaluate(() => document.fonts.ready);
  await p.click('#fullbtn');
  await p.addStyleTag({ content: `.ov{padding:0!important;background:#000!important;overflow:hidden!important}.ov .holder{width:1440px!important;height:900px!important;margin:0!important;border-radius:0!important}.ov>button,.ov .ovk{display:none!important}#desk{transform:none!important}` });
  await p.evaluate(() => { document.getElementById('desk').style.transform = 'none'; });
  await p.waitForTimeout(400);
  return p;
}
async function mockKey(p, key) { await p.keyboard.press(key); await p.waitForTimeout(900); }

async function openBuild(ctx) {
  const p = await ctx.newPage();
  await p.goto(BUILD, { waitUntil: 'load' }); await p.waitForTimeout(2500); // the desk keeps a live connection open, so networkidle never comes
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(1200);
  return p;
}

// computed style snapshot for the first element matching sel (or an element handle)
async function cs(p, sel, props, pseudo) {
  return p.evaluate(([sel, props, pseudo]) => {
    const el = typeof sel === 'string' ? document.querySelector(sel) : null;
    if (!el) return null;
    const s = getComputedStyle(el, pseudo || null); const r = el.getBoundingClientRect();
    const o = { _rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] };
    for (const k of props) o[k] = s.getPropertyValue(k);
    return o;
  }, [sel, props, pseudo]);
}
const P = {
  type: ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color'],
  box: ['background-color', 'background-image', 'backdrop-filter', 'border-top-width', 'border-top-color', 'border-radius', 'box-shadow', 'padding', 'gap'],
};
P.all = [...P.type, ...P.box];

async function crop(p, file, rect, pad = 0) {
  const [x, y, w, h] = rect;
  const clip = { x: Math.max(0, x - pad), y: Math.max(0, y - pad), width: Math.min(1440, w + 2 * pad), height: Math.min(900, h + 2 * pad) };
  await p.screenshot({ path: `${OUT}/pairs/${file}`, clip });
}
module.exports = { browser, openMock, mockKey, openBuild, cs, P, crop, OUT, MK, BUILD };
