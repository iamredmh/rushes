const L = require('./lib.cjs');
const fs = require('fs');
const PROPS = ['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color',
  'background-color', 'background-image', 'backdrop-filter', 'border-top-width', 'border-top-style', 'border-top-color', 'border-bottom-width', 'border-bottom-color', 'border-left-width', 'border-left-color', 'border-right-width', 'border-right-color',
  'border-radius', 'box-shadow', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'gap', 'opacity', 'fill', 'stroke', 'text-transform'];

async function snap(p, sel, hover) {
  if (!sel) return null;
  if (hover) {
    const ok = await p.evaluate(s => { const e = document.querySelector(s); if (!e) return false; e.scrollIntoView({ block: 'nearest' }); return true; }, sel);
    if (!ok) return null;
    try { await p.hover(sel, { timeout: 1500, force: true }); } catch (e) { return null; }
    await p.waitForTimeout(450);
  }
  const r = await p.evaluate(([sel, PROPS]) => {
    const el = document.querySelector(sel); if (!el) return null;
    const s = getComputedStyle(el); const b = el.getBoundingClientRect();
    const o = { rect: [b.x, b.y, b.width, b.height].map(v => Math.round(v * 10) / 10), display: s.display, visibility: s.visibility };
    for (const k of PROPS) o[k] = s.getPropertyValue(k);
    const svg = el.matches('svg') ? el : el.querySelector('svg');
    if (svg) { const ss = getComputedStyle(svg); const sb = svg.getBoundingClientRect(); o.svg = { w: Math.round(sb.width * 10) / 10, h: Math.round(sb.height * 10) / 10, sw: ss.strokeWidth, stroke: ss.stroke, color: ss.color }; }
    // first direct text run's own font (for chips that mix text + children)
    return o;
  }, [sel, PROPS]);
  if (hover) { await p.mouse.move(720, 450); await p.mouse.move(5, 895); await p.waitForTimeout(300); }
  return r;
}

const out = [];
async function pair(view, comp, mkP, mkSel, bdP, bdSel, opt = {}) {
  const mk = await snap(mkP, mkSel, opt.hover);
  const bd = await snap(bdP, bdSel, opt.hover);
  out.push({ view, comp, mkSel, bdSel, hover: !!opt.hover, mk, bd });
  if (opt.crop) {
    const pad = opt.pad ?? 8;
    for (const [p, r, tag] of [[mkP, mk, 'mk'], [bdP, bd, 'bd']]) {
      if (!r || !r.rect[2] || !r.rect[3]) continue;
      if (opt.hover) { try { await p.hover(tag === 'mk' ? mkSel : bdSel, { force: true, timeout: 1500 }); await p.waitForTimeout(400); } catch (e) { } }
      const [x, y, w, h] = opt.cropRect?.[tag] || r.rect;
      const clip = { x: Math.max(0, x - pad), y: Math.max(0, y - pad) }; clip.width = Math.min(1440 - clip.x, w + 2 * pad); clip.height = Math.min(900 - clip.y, h + 2 * pad);
      await p.screenshot({ path: `${L.OUT}/pairs/${opt.crop}-${view}-${tag}.png`, clip });
      if (opt.hover) { await p.mouse.move(5, 895); await p.waitForTimeout(250); }
    }
  }
}

(async () => {
  const { b, ctx } = await L.browser();
  const mk = await L.openMock(ctx, 'tabs');
  const bd = await L.openBuild(ctx);
  const views = { th: ['Shift+Digit1', '1'], cr: ['Shift+Digit2', '2'], tm: ['Shift+Digit3', '3'] };
  async function go(v) {
    await mk.keyboard.press(views[v][0]); await bd.keyboard.press(views[v][1]);
    await mk.waitForTimeout(400); await bd.waitForTimeout(300);
    // toast just after the switch
    await pair(v, 'toast', mk, '#toast', bd, '.toast', { crop: 'toast' });
    await mk.mouse.move(5, 895); await bd.mouse.move(5, 895);
    await mk.waitForTimeout(2600); await bd.waitForTimeout(2600);
    await mk.screenshot({ path: `${L.OUT}/full-${{ th: 'theatre', cr: 'cutting', tm: 'tracks' }[v]}-mk.png` });
    await bd.screenshot({ path: `${L.OUT}/full-${{ th: 'theatre', cr: 'cutting', tm: 'tracks' }[v]}-bd.png` });
  }
  const common = async (v) => {
    await pair(v, 'shell', mk, '#desk', bd, '.shell');
    // top bar
    await pair(v, 'topbar', mk, '#top', bd, '.top', { crop: 'topbar', pad: 0, cropRect: { mk: [0, 0, 1440, v === 'th' ? 76 : 56], bd: [0, 0, 1440, v === 'th' ? 76 : 56] } });
    await pair(v, 'top.crumbs-group', mk, '#top > .chip:nth-of-type(1)', bd, '.top > .tleft', { crop: 'top-crumbs' });
    await pair(v, 'top.crumbs-text', mk, '#top > .chip:nth-of-type(1)', bd, '.proj .pname');
    await pair(v, 'top.logo', mk, '#top .logo', bd, '.top .logo');
    await pair(v, 'top.cut-chip', mk, '#top > .chip:nth-of-type(2)', bd, '.top .vbtn', { crop: 'top-cutchip' });
    await pair(v, 'top.cut-chip-small', mk, '#top > .chip:nth-of-type(2) small', bd, '.top .vbtn small');
    await pair(v, 'top.ws-group', mk, '#top .wseg', bd, '.ws', { crop: 'top-workspace' });
    await pair(v, 'top.ws-on', mk, '.wseg button.on', bd, '.ws .tab[aria-selected="true"]');
    await pair(v, 'top.ws-off', mk, '.wseg > button[data-ws=plan]', bd, '.ws .tab:not([aria-selected="true"])');
    await pair(v, 'top.ws-off:hover', mk, '.wseg > button[data-ws=plan]', bd, '.ws .tab:not([aria-selected="true"])', { hover: 1 });
    await pair(v, 'top.toggles-group', mk, '#top .tg', bd, '.vswitch', { crop: 'top-toggles-views' , cropRect: null});
    await pair(v, 'top.toggle-on', mk, '.tg button.on', bd, '.vsx[aria-pressed="true"]');
    await pair(v, 'top.toggle-off', mk, '.tg [data-tg=hide]', bd, '.vsx:not([aria-pressed="true"])');
    await pair(v, 'top.toggle-off:hover', mk, '.tg [data-tg=hide]', bd, '.vsx:not([aria-pressed="true"])', { hover: 1 });
    await pair(v, 'top.views-group', mk, '#top .views', bd, '.vseg');
    await pair(v, 'top.views-on', mk, '.views button.on', bd, '.vseg button.on');
    await pair(v, 'top.views-off', mk, '.views button:not(.on)', bd, '.vseg button:not(.on)');
    await pair(v, 'top.views-off:hover', mk, '.views button:not(.on)', bd, '.vseg button:not(.on)', { hover: 1 });
    await pair(v, 'top.share/more', mk, '#top > .chip:last-child', bd, '.top .ibtn');
    // tool strip
    await pair(v, 'tools.strip', mk, '#tools', bd, '.monitor .tools', { crop: 'tools' });
    await pair(v, 'tools.button', mk, '#tools button:not(.on)', bd, '.tool:not([aria-pressed="true"])');
    await pair(v, 'tools.button:hover', mk, '#tools button:not(.on)', bd, '.tool:not([aria-pressed="true"])', { hover: 1 });
    await pair(v, 'tools.button-on', mk, '#tools button.on', bd, '.tool[aria-pressed="true"]');
    // notes
    await pair(v, 'notes.panel', mk, '#notes', bd, '.npanel', { crop: 'notes-panel' });
    await pair(v, 'notes.tabs-row', mk, '.nh', bd, '.ntabs', { crop: 'notes-tabs' });
    await pair(v, 'notes.tab-on', mk, '.nh .t.on', bd, '.ntab[aria-selected="true"]');
    await pair(v, 'notes.tab-off', mk, '.nh .t:not(.on)', bd, '.ntab:not([aria-selected="true"])');
    await pair(v, 'notes.tab-count', mk, '.nh .t.on b', bd, '.ntab .n');
    await pair(v, 'notes.icon-button', mk, '.nh button', bd, '.ntabs .ibtn');
    await pair(v, 'notes.group-heading', mk, '.nl .sec', bd, '.ngrp', { crop: 'notes-group-heading', pad: 4 });
    await pair(v, 'notes.card', mk, '.nl .nc', bd, '.npanel .note', { crop: 'note-card' });
    await pair(v, 'notes.card:hover', mk, '.nl .nc', bd, '.npanel .note', { hover: 1 });
    await pair(v, 'notes.card-avatar', mk, '.nc .av', bd, '.note .nav');
    await pair(v, 'notes.card-name', mk, '.nc .who', bd, '.note .nby');
    await pair(v, 'notes.card-time', mk, '.nc .tc', bd, '.note .nhead .t');
    await pair(v, 'notes.card-mark-chip', mk, '.nc .tagN', bd, '.note .chip');
    await pair(v, 'notes.card-done-chip', mk, '.nc .tagF', bd, '.note .ndone, .note .kept');
    await pair(v, 'notes.card-body', mk, '.nc p', bd, '.note .nx');
    await pair(v, 'notes.card-subline', mk, null, bd, '.note .non');
    await pair(v, 'notes.card-done-dot', mk, null, bd, '.note .chk');
    await pair(v, 'notes.to-check-card', mk, '.nc.chk', bd, '.note.fixed, .note.check');
    await pair(v, 'notes.send-bar', mk, '.sendbar', bd, '.nfoot', { crop: 'notes-sendbar' });
    await pair(v, 'notes.send-button', mk, '.sendbar .send', bd, '.nfoot .sendbtn');
    await pair(v, 'notes.agent', mk, '.sendbar .agent', bd, '.nfoot .aname');
    // transport
    await pair(v, 'transport.row', mk, '.tp', bd, '.transport', { crop: 'transport' });
    await pair(v, 'transport.play', mk, '.ctl .pl', bd, '.transport .tplay');
    await pair(v, 'transport.prev', mk, '.ctl button:first-child', bd, '.transport .tmid .btn:first-child');
    await pair(v, 'transport.timecode', mk, '#tcode', bd, '.transport .tc');
    await pair(v, 'transport.timecode-dur', mk, '#tcode span', bd, '.transport .tc small');
    await pair(v, 'transport.volume', mk, '.tp > button[aria-label=Volume]', bd, '.transport .tright > .btn.ib');
    // timeline
    await pair(v, 'timeline.ruler', mk, '.tl .r-rul', bd, '.ruler', { crop: 'ruler' });
    await pair(v, 'timeline.tick-label', mk, '.tl .tick', bd, '.rlbl');
    await pair(v, 'timeline.tick-line', mk, '.tl .tick', bd, '.rtick');
    await pair(v, 'timeline.marker', mk, '.tl .r-rul .mk:not(.rng)', bd, '.ruler .mk');
    await pair(v, 'timeline.playhead', mk, '.tl .ph', bd, '.tl .playhead');
    await pair(v, 'timeline.picture-row', mk, '.tl .r-pic', bd, '.ptrack', { crop: 'picture-row' });
    await pair(v, 'timeline.shot', mk, '.tl .clip.pic', bd, '.pblock');
    await pair(v, 'timeline.shot-label', mk, '.tl .clip.pic .lbl', bd, '.pblock .plbl');
    await pair(v, 'timeline.voice-row', mk, '.tl .r-voice', bd, '.strack', { crop: 'voice-track' });
    await pair(v, 'timeline.music-row', mk, '.tl .r-music', bd, '.strack:nth-child(3), .tracks > .strack ~ .strack');
    await pair(v, 'timeline.fx-row', mk, '.tl .r-fx', bd, '.strack ~ .strack ~ .strack');
    await pair(v, 'timeline.voice-clip', mk, '.tl .clip.voice', bd, '.strack .sblock');
    await pair(v, 'timeline.music-clip', mk, '.tl .clip.music', bd, '.strack ~ .strack .sblock');
    await pair(v, 'timeline.clip-label', mk, '.tl .clip.voice .lbl', bd, '.strack .sblock .slbl');
    await pair(v, 'timeline.waveform', mk, '.tl .clip.voice .wf', bd, '.strack .wave');
    await pair(v, 'timeline.track-head', mk, '.tl .r-voice .tl-head', bd, '.strack .shead', { crop: 'track-head' });
    await pair(v, 'timeline.track-name', mk, '.tl .r-voice .tl-head > span:nth-child(2)', bd, '.shead .snm');
    await pair(v, 'timeline.track-swatch', mk, '.tl .r-voice .dotc', bd, '.shead .sw');
    await pair(v, 'timeline.track-level', mk, '.tl .r-voice .tl-head small', bd, '.shead .db');
    await pair(v, 'timeline.mute-solo', mk, '.tl .tl-head .ms span', bd, '.shead .ms');
    await pair(v, 'timeline.picture-head', mk, '.tl .r-pic .tl-head', bd, '.ptrack .thead');
    await pair(v, 'dock.panel', mk, '#dock', bd, '.tl > .dock > .tlpanel, .tl > .dock');
    await pair(v, 'dock.legend', mk, '.legend', bd, '.dlegend', { crop: 'legend' });
  };

  // ---------- Theatre
  await go('th');
  await common('th');
  await pair('th', 'dock.glass', mk, '#dock', bd, '.shell.dv-theatre .tl > .dock', { crop: 'theatre-dock' });
  await pair('th', 'notefield.dock', mk, '.tp .nfield', bd, '.dcomp .dfield', { crop: 'notefield' });
  await pair('th', 'notefield.dock-text', mk, '#nat', bd, '.dcomp .dfield > .input');
  await pair('th', 'notefield.dock-icon', mk, '.tp .nfield .mi', bd, '.dcomp .dtool');
  await pair('th', 'top.review-flyout', mk, '.fly', bd, '.rvfly');
  // hover Review to open the flyout
  await mk.hover('#rv > button'); await bd.hover('.ws .rv, .ws .tab[aria-selected="true"]'); await mk.waitForTimeout(500); await bd.waitForTimeout(600);
  for (const [p, sel, tag] of [[mk, '.fly', 'mk'], [bd, '.rvfly', 'bd']]) {
    const r = await p.evaluate(s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }, sel);
    if (r) await p.screenshot({ path: `${L.OUT}/pairs/review-flyout-th-${tag}.png`, clip: { x: r[0] - 120, y: 0, width: r[2] + 240, height: r[1] + r[3] + 12 } });
  }
  out.push({ view: 'th', comp: 'top.review-flyout(open)', mk: await snap(mk, '.fly'), bd: await snap(bd, '.rvfly') });
  out.push({ view: 'th', comp: 'top.review-flyout-on', mk: await snap(mk, '.fly button.on'), bd: await snap(bd, '.rvfly .tab[aria-checked="true"]') });
  out.push({ view: 'th', comp: 'top.review-flyout-off', mk: await snap(mk, '.fly button:not(.on)'), bd: await snap(bd, '.rvfly .tab:not([aria-checked="true"])') });
  await mk.mouse.move(5, 895); await bd.mouse.move(5, 895); await mk.waitForTimeout(500);
  // tooltip (build only has a styled tooltip; the mockup uses native title)
  await bd.hover('.vseg button:not(.on)'); await bd.waitForTimeout(900);
  out.push({ view: 'th', comp: 'tooltip', mk: null, bd: await snap(bd, '.tiplayer') });
  const tr = await bd.evaluate(() => { const e = document.querySelector('.tiplayer'); if (!e) return null; const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; });
  if (tr) await bd.screenshot({ path: `${L.OUT}/pairs/tooltip-th-bd.png`, clip: { x: tr[0] - 40, y: Math.max(0, tr[1] - 50), width: tr[2] + 80, height: tr[3] + 70 } });
  await bd.mouse.move(5, 895);

  // ---------- Cutting room
  await go('cr');
  await common('cr');
  await pair('cr', 'tabs.row', mk, '#tabs', bd, '.rtabrow', { crop: 'review-tabs', pad: 0 });
  await pair('cr', 'tabs.tab-on', mk, '#tabs button.on', bd, '.rtabs .tab[aria-selected="true"]');
  await pair('cr', 'tabs.tab-off', mk, '#tabs button:not(.on)', bd, '.rtabs .tab:not([aria-selected="true"])');
  await pair('cr', 'tabs.tab-off:hover', mk, '#tabs button:not(.on)', bd, '.rtabs .tab:not([aria-selected="true"])', { hover: 1 });
  await pair('cr', 'tabs.dot', mk, '#tabs .tdot', bd, '.rtabs .tab .dot');
  await pair('cr', 'monitor.box', mk, '#mon', bd, '.monitor .framebox', { crop: 'monitor' });
  await pair('cr', 'monitor.titlebar', mk, '#mon .monbar', bd, '.monbar', { crop: 'monitor-titlebar' });
  await pair('cr', 'monitor.title-bold', mk, '#mon .monbar b', bd, '.monbar .mbname b');
  await pair('cr', 'monitor.picture', mk, '#pic', bd, '.monitor .frame');
  await pair('cr', 'bin.panel', mk, '#bin', bd, '.cbin', { crop: 'cuts-bin' });
  await pair('cr', 'bin.heading', mk, '#bin .ph2', bd, '.cbh');
  await pair('cr', 'bin.row-on', mk, '.cutrow.on', bd, '.cbrow.on');
  await pair('cr', 'bin.row', mk, '.cutrow:not(.on)', bd, '.cbrow:not(.on)');
  await pair('cr', 'bin.row:hover', mk, '.cutrow:not(.on)', bd, '.cbrow:not(.on)', { hover: 1 });
  await pair('cr', 'bin.row-name', mk, '.cutrow b', bd, '.cbname b');
  await pair('cr', 'bin.row-meta', mk, '.cutrow small', bd, '.cbrow small');
  await pair('cr', 'bin.thumb', mk, '.cutrow img', bd, '.cbthumb');
  await pair('cr', 'bin.made-from', mk, '.made', bd, '.cbmade, .cbin .made');
  await pair('cr', 'bin.sound-bar', mk, '#bin .cutrow span[style*="width:6px"]', bd, '.cbbar');
  await pair('cr', 'notefield.panel-foot', mk, '#ncomp', bd, '.npanel .comp', { crop: 'notefield' });
  await pair('cr', 'notefield.box', mk, '#ncomp .nfield', bd, '.npanel .comp .cbox');
  await pair('cr', 'notefield.input', mk, '#ncomp #nat', bd, '.npanel .comp .input');
  await pair('cr', 'notefield.icon', mk, '#ncomp .nfield .mi', bd, '.npanel .comp .send');
  await pair('cr', 'transport.meter', mk, '#meter', bd, '.tloud', { crop: 'meter' });
  await pair('cr', 'transport.meter-value', mk, '#meter b', bd, '.tloud b');
  await pair('cr', 'transport.balance', mk, '#balbtn', bd, '.tloud .tbal');
  await pair('cr', 'status.bar', mk, null, bd, '.status', { crop: 'status-bar', pad: 0 });

  // ---------- Voice tab (Cutting room): takes
  await mk.click('#tabs button[data-tab=voice]'); await bd.click('.rtabs .tab:nth-child(2)');
  await mk.waitForTimeout(900); await bd.waitForTimeout(1500);
  await mk.screenshot({ path: `${L.OUT}/full-voice-cutting-mk.png` }); await bd.screenshot({ path: `${L.OUT}/full-voice-cutting-bd.png` });
  await pair('cr', 'takes.row', mk, '.tk.take', bd, '.take', { crop: 'take-row' });
  await pair('cr', 'takes.head', mk, '.tk.take .tk-head', bd, '.take .khead');
  await pair('cr', 'takes.group-heading', mk, '.grp', bd, '.khd');
  await pair('cr', 'takes.radio', mk, '.radio', bd, '.kpick');
  await pair('cr', 'takes.radio-on', mk, '.radio.on', bd, '.kpick[aria-checked="true"]');
  await pair('cr', 'takes.use', mk, '.use', bd, '.kuse');
  await pair('cr', 'takes.in-use', mk, '.inuse', bd, '.kinuse');
  await pair('cr', 'takes.clip', mk, '#takes .clip', bd, '.take .sblock');
  await pair('cr', 'takes.clip-dim', mk, '#takes .clip.dim', bd, '.takes .tlane.dim .sblock');
  await pair('cr', 'takes.name', mk, '.tk.take .tk-head', bd, '.take .knm');
  // Theatre on the Voice tab
  await mk.keyboard.press('Shift+Digit1'); await bd.keyboard.press('1'); await mk.waitForTimeout(2600); await bd.waitForTimeout(2600);
  await mk.screenshot({ path: `${L.OUT}/full-voice-theatre-mk.png` }); await bd.screenshot({ path: `${L.OUT}/full-voice-theatre-bd.png` });
  await pair('th', 'takes.row', mk, '.tk.take', bd, '.take', { crop: 'take-row' });
  await pair('th', 'takes.clip', mk, '#takes .clip', bd, '.take .sblock');
  await pair('th', 'takes.use', mk, '.use', bd, '.kuse');
  await pair('th', 'takes.in-use', mk, '.inuse', bd, '.kinuse');
  await pair('th', 'dock.glass(voice)', mk, '#dock', bd, '.shell.dv-theatre .dock', { crop: 'theatre-dock-voice' });
  // back to Timeline tab
  await mk.hover('#rv > button'); await mk.waitForTimeout(400); await mk.click('.fly button[data-tab=cut]');
  await bd.keyboard.press('2'); await bd.waitForTimeout(800); await bd.click('.rtabs .tab:nth-child(1)'); await bd.waitForTimeout(600);

  // ---------- Tracks
  await go('tm');
  await common('tm');
  await pair('tm', 'inspector', mk, '#insp', bd, '.insp, .inspector', { crop: 'inspector' });

  fs.writeFileSync(`${L.OUT}/raw.json`, JSON.stringify(out, null, 1));
  console.log('items', out.length, 'mk-null', out.filter(o => !o.mk).length, 'bd-null', out.filter(o => !o.bd).length);
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
