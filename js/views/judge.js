// 判別（座ってから）。前任者情報（G数・BIG・REG）と自分の情報（総G・契機別のボーナス・小役）から
// 設定の確からしさを「自分だけ」と「前任者込み」に分けて出す。計算は juggler.js。
// 入れるたびに端末へ保存する（途中で閉じても続きから）
import * as catalog from '../catalog.js';
import * as J from '../juggler.js';
import { kvGet, kvSet, kvDel, recGet, recPut, recAll } from '../db.js';
import { esc, fmtInt, fmtDen, fmtPct, fmtDate, fmtTime, dayKey, toast, openSheet, confirmDialog, copyText, rememberFolds, imgGridHtml } from '../ui.js';
import { showThumbs, bindViewer } from '../images.js';
import { openNumpad, editChain } from '../numpad.js';
import { matches } from '../search.js';
import { navigate } from '../nav.js';
import { makeShare, readShare } from '../share.js';
import * as SC from '../scenario.js';
import * as MD from '../mode.js';

/** 前任者・自分の欄の名前。BIG・REG の場所に数えるものと G数の呼び名は機種ファイルの [names]
 *  （AT機は「ST」「CZ」「通常G」など。2026-10-13）。key は記録の項目名（startG・prevBig・prevReg・totalG のまま）。
 *  [names] の all がある機種（AT機の総G。2026-10-14）は、総G の打ち始め・現在（startAllG・totalAllG）も入れる */
export function fieldLabels(m) {
  const N = J.names(m);
  return {
    startG: N.games ? `${N.games}（打ち始め）` : 'G数（打ち始めG）',
    prevBig: N.big, prevReg: N.reg,
    totalG: N.games ? `現在の${N.games}` : '現在の総G',
    myG: N.games ? `自分の${N.games}` : '自分の消化G',
    ...(N.all ? { startAllG: `${N.all}（打ち始め）`, totalAllG: `現在の${N.all}`, myAllG: `自分の${N.all}` } : {}),
  };
}

/** 「次へ」で送る順。前任者の3つを入れてから総Gへ。総G もある機種は、メニューで並んで見える通常G と総G を続けて。
 *  AT機は前任者の ST・CZ などを入れず、G数だけ（2026-10-17。J.usesPrev） */
const fieldsOf = m => {
  const L = fieldLabels(m);
  const all = !!L.startAllG;
  const prev = J.usesPrev(m);
  return [
    { key: 'startG', title: `前任者の${L.startG}` },
    ...(all ? [{ key: 'startAllG', title: `前任者の${L.startAllG}` }] : []),
    ...(prev ? [{ key: 'prevBig', title: `前任者の${L.prevBig}` }, { key: 'prevReg', title: `前任者の${L.prevReg}` }] : []),
    { key: 'totalG', title: L.totalG },
    ...(all ? [{ key: 'totalAllG', title: L.totalAllG }] : []),
  ];
};

/** 現在の欄と、その打ち始めの欄（現在は打ち始めより小さくしない） */
const START_OF = { totalG: 'startG', totalAllG: 'startAllG' };

// ---------------------------------------------------------------- 要素ごと・設定差の表（判別の画面と記録の詳細で使う）

const fold = (key, head, body) => `<details class="fold" data-fold="${esc(key)}">${head}${body}</details>`;
// 要素ごと・設定差の表のカード。中が組に分かれていれば（A タイプ）組ごとに、1つの表なら（ジャグラー。
// 並びは元の HTML のまま）カードの見出しでまるごとたたむ。tail はたたむ中身の外（カードの下）に出すもの
const card = (key, title, body, grouped, tail = '') => `<section class="card" data-card="${esc(key)}">${grouped
  ? `<div class="card-title">${title}</div>${body}`
  : fold(key, `<summary class="card-title">${title}</summary>`, body)}${tail}</section>`;

/** 要素ごと（近い設定）のカード。行に組（sec）があれば組ごとの表にする。前任者込みの列は、その列のある組だけ。値は fillTables で入れる */
export function elementCardHtml(m) {
  const elTable = (rows, both) => `<table class="tbl"><thead><tr><th>要素</th><th>自分</th>${both ? '<th>前任者込み</th>' : ''}</tr></thead><tbody>
        ${rows.map(r => `<tr><td>${esc(r.label)}</td><td data-el="mine:${r.c}"${r.pct ? ' data-pct-el' : ''}></td>${both ? `<td ${r.both ? `data-el="all:${r.c}"` : ''}>${r.both ? '' : '—'}</td>` : ''}</tr>`).join('')}
      </tbody></table>`;
  const groups = [];
  for (const r of J.elementRows(m)) {
    let g = groups.find(x => x.title === (r.sec || ''));
    if (!g) groups.push(g = { title: r.sec || '', rows: [] });
    g.rows.push(r);
  }
  const body = groups.map(g => (g.title
    ? fold(`el:${g.title}`, `<summary class="fold-title">${esc(g.title)}</summary>`, elTable(g.rows, g.rows.some(r => r.both)))
    : elTable(g.rows, true))).join('');
  return card('el:all', '要素ごと（近い設定）', body, groups.some(g => g.title));
}

/** 設定差の表のカード。塗りは fillTables で。tail はカードの下に出すもの（判別の画面は移るボタン） */
export function specCardHtml(m, tail = '') {
  const L = fieldLabels(m);
  const at = J.myItems(m).some(it => it.of) ? '。AT中も数える列は、AT中のG数と回数も足す' : '';
  // 設定差の表で前任者と合わせた値で塗る列の名前（[names] があればその名前。AT機は合算・BR比率が無く、
  // 名前を付け替えた A タイプは BR比率が無い）。AT機は前任者の回数を入れないので、全部の列を自分の値で塗る
  const withPrevText = [m.names?.big || 'BB', m.names?.reg || 'RB', ...(J.hasCombo(m) ? [m.names?.combo || '合算'] : []),
    ...(J.hasBr(m) ? ['BR比率'] : [])].join('・');
  const markNote = J.usesPrev(m)
    ? `${esc(withPrevText)}は前任者と自分を合わせた値、ほかの列は自分の値（${esc(L.myG)}と自分の回数${at}）で`
    : `自分の値（${esc(L.myG)}と自分の回数${at}）で`;
  const grouped = J.specGroups(m).some(g => g.title);
  // 計算に入れない参考設定差（機種ファイルの [[breakdown]]）は、組に分かれた機種（Aタイプ・AT機）の設定差の表にも折りたたんで並べる
  const refTables = grouped ? J.breakdownHtml(m, { fold: true }) : '';
  return card('spec:all', '設定差の表', `${J.specTableHtml(m)}${refTables}${J.ratioNote(m)}
      <p class="note"><span class="mk mk-near">塗り</span>近い設定。${markNote}</p>`,
    grouped, tail);
}

/** 要素ごとの表の値と、設定差の表の塗りを入れる。meas は J.measures、ws はシナリオ判別の重み（設定の確からしさ・自分） */
export function fillTables(root, m, s, meas, ws) {
  root.querySelectorAll('[data-el]').forEach(td => {
    const [kind, c] = td.dataset.el.split(':');
    if (c === SC.EL) {
      const e = SC.elementText(m, s, ws);
      td.innerHTML = e ? `${esc(e.v)}<small>設定${esc(e.near)}</small>` : '—';
      return;
    }
    const v = meas[kind][c];
    const near = J.nearest(m, c, v);
    // 割合（%）で書いた項目は % で（v は 1/N の N）
    td.innerHTML = v ? `${td.hasAttribute('data-pct-el') ? fmtPct(1 / v) : fmtDen(v)}${near ? `<small>設定${esc(near.text)}</small>` : ''}` : '—';
  });
  root.querySelectorAll('.spec td.mk-near').forEach(td => td.classList.remove('mk-near'));
  for (const [c, idx] of Object.entries(J.specMarks(m, meas))) {
    idx.forEach(i => root.querySelector(`[data-spec="${c}:${i}"]`)?.classList.add('mk-near'));
  }
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export const placeText = r => `${r.store || '店舗なし'} · ${r.num ? r.num + '番' : '台番号なし'}`;

/** 途中の判別（無ければ null） */
export async function currentSession() {
  const id = await kvGet('current');
  if (!id) return null;
  const s = await recGet(id);
  return s && s.status === 'playing' ? s : null;
}

/** 判別を終えて記録にする。その時点の結果を残す（あとで表を直しても当時の数字が分かるように） */
export async function finishSession(s) {
  const m = catalog.machine(s.machineId);
  if (m && J.isJudgeable(m)) s.result = J.snapshot(m, s);
  s.status = 'done';
  s.endedAt = Date.now();
  s.updatedAt = s.endedAt;
  await recPut(s);
  if ((await kvGet('current')) === s.id) await kvDel('current');
}

async function pushRecent(id) {
  const list = ((await kvGet('recent')) || []).filter(x => x !== id);
  list.unshift(id);
  await kvSet('recent', list.slice(0, 12));
}

// ---------------------------------------------------------------- 店舗と台番号

// 店舗は、データの選択肢（短い名前だけ。2026-10-16）を押して入れるのが先で、ほかは自由に入れる。
// 場所の分かる店舗名は公開するデータに入れない（どこで打っているかが分かるため）。
// 自由入力の候補はこの端末の記録に残っている店舗だけから出す（選択肢にあるものは除く）
async function recentStores() {
  const fixed = catalog.storeChoices();
  const names = (await recAll()).map(r => (r.store || '').trim()).filter(x => x && !fixed.includes(x));
  return [...new Set(names)].slice(0, 8);
}

function placeHtml(recent) {
  const fixed = catalog.storeChoices();
  const pick = cls => x => `<button type="button" class="${cls}" data-pick-store="${esc(x)}">${esc(x || 'なし')}</button>`;
  return `<div class="sheet-label">店舗</div>
    ${fixed.length ? `<div class="store-pick">${[...fixed, ''].map(pick('')).join('')}</div>` : ''}
    <input class="search" type="text" maxlength="40" placeholder="${fixed.length ? 'ほかの店舗（自由入力）' : '店舗名（入れなくてもよい）'}" autocomplete="off" enterkeyhint="done" data-store>
    ${recent.length ? `<div class="chips">${(fixed.length ? recent : [...recent, '']).map(pick('chip')).join('')}</div>` : ''}
    <div class="sheet-label">台番号</div>
    <button type="button" class="field" data-num><b data-numv></b></button>`;
}

function wirePlace(el, st, onChange) {
  const fixed = catalog.storeChoices();
  const input = el.querySelector('[data-store]');
  // 選択肢で入れた店舗は自由入力の欄に出さない（押したボタンが光るので分かる）
  const typed = name => (name && !fixed.includes(name) ? name : '');
  input.value = typed(st.store);
  const paint = () => {
    el.querySelectorAll('[data-pick-store]').forEach(b => b.classList.toggle('on', b.dataset.pickStore === (st.store || '')));
    el.querySelector('[data-numv]').textContent = st.num ? `${st.num}番` : '未入力';
    onChange?.();
  };
  input.addEventListener('input', () => { st.store = input.value.trim() || null; paint(); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });   // 「完了」でキーボードを閉じる
  el.addEventListener('click', async e => {
    const sb = e.target.closest('[data-pick-store]');
    if (sb) { st.store = sb.dataset.pickStore || null; input.value = typed(st.store); paint(); return; }
    if (e.target.closest('[data-num]')) {
      const r = await openNumpad({ title: '台番号', value: Number(st.num) || 0, max: 5 });
      if (r) { st.num = r.empty || !r.value ? '' : String(r.value); paint(); }
    }
  });
  paint();
}

/** 機種のデータの注意（そろっていない・合っていないところ）。無ければ空 */
export function cautionCard(m) {
  const list = J.cautions(m);
  return list.length ? `<div class="card warn-card caution"><div class="card-title">この機種のデータの注意</div>
    <ul>${list.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';
}

/** 店舗（自由入力）と台番号（テンキー）を聞く。どちらも無くても決定を押せる。やめたら null。
 *  before は店舗の上に出すもの（データの注意） */
export async function askPlace({ title, store, num = '', okLabel = '始める', before = '' }) {
  const st = { store: store === undefined ? ((await kvGet('lastStore')) ?? null) : store, num };
  const recent = await recentStores();
  return new Promise(resolve => {
    const sheet = openSheet(`<div class="sheet-title">${esc(title)}</div>${before}${placeHtml(recent)}
      <div class="dlg-btns"><button type="button" class="btn btn-accent btn-block" data-ok>${esc(okLabel)}</button></div>`,
      { onClose: resolve });
    wirePlace(sheet.el, st);
    sheet.el.querySelector('[data-ok]').addEventListener('click', async () => {
      if (st.store) await kvSet('lastStore', st.store);
      sheet.close({ store: st.store, num: st.num });
    });
  });
}

// 始める枠を出しているあいだ。機種の行を二度押しすると枠が2つ開き、残った枠で押すと、
// 今始めた判別が 0回のまま終了して記録に入ってしまうため、2つ目は開かない
let starting = false;

/** 判別を始める。prefill は逆算の画面から引き継ぐ前任者情報（startG・prevBig・prevReg）か、
 *  共有された値（G数の欄・counts・sharedAt と、枠の title・before・店舗と台番号）。始めたら true */
export async function startSession(m, prefill = {}) {
  if (starting) return false;
  starting = true;
  try {
    return await beginSession(m, prefill);
  } finally {
    starting = false;
  }
}

async function beginSession(m, prefill) {
  const place = await askPlace({
    title: prefill.title || `${m.name} で始める`, store: prefill.store || undefined, num: prefill.num || '',
    before: (prefill.before || '') + cautionCard(m),
  });
  if (!place) return false;
  const cur = await currentSession();
  if (cur) await finishSession(cur);   // 別の台へ移った。前のものは終わったものとして記録へ
  const now = Date.now();
  const startG = prefill.startG || 0;
  const all = prefill.startAllG != null || prefill.totalAllG != null;   // AT機の総G（共有された値だけ）
  const prev = J.usesPrev(m);   // AT機は前任者の回数を引き継がない（前の共有の文字列に入っていても）
  const s = {
    id: newId(), status: 'playing', machineId: m.id, machineName: m.name, dataVersion: catalog.data().version,
    store: place.store, num: place.num, startedAt: now, updatedAt: now, exportedAt: null,
    startG, totalG: Math.max(prefill.totalG || 0, startG),
    prevBig: prev ? prefill.prevBig || 0 : 0, prevReg: prev ? prefill.prevReg || 0 : 0,
    ...(all ? { startAllG: prefill.startAllG || 0, totalAllG: Math.max(prefill.totalAllG || 0, prefill.startAllG || 0) } : {}),
    counts: { ...prefill.counts }, memo: '',
    ...(prefill.sharedAt ? { sharedAt: prefill.sharedAt } : {}),
  };
  await recPut(s);
  await kvSet('current', s.id);
  await pushRecent(m.id);
  navigate('#/judge');
  return true;
}

export function editMemo(rec, after) {
  const sheet = openSheet(`<div class="sheet-title">メモ</div>
    <textarea class="memo" rows="6" placeholder="挙動・気づいたこと">${esc(rec.memo || '')}</textarea>
    <div class="dlg-btns"><button type="button" class="btn btn-accent btn-block" data-save>保存</button></div>`);
  sheet.el.querySelector('[data-save]').addEventListener('click', async () => {
    rec.memo = sheet.el.querySelector('textarea').value;
    rec.updatedAt = Date.now();
    await recPut(rec);
    sheet.close(true);
    after?.();
  });
}

// ---------------------------------------------------------------- やめた台に戻る（間に別の人が打った）

/** 間に打った人の分（「820G・BIG 2・REG 1」。AT機は G数だけで、総G もある機種は両方） */
function gapText(m, x) {
  const N = J.names(m);
  const g = (name, v) => (name ? `${name} ${fmtInt(v)}` : `${fmtInt(v)}G`);
  return [g(N.games, x.g), ...(x.allG != null ? [g(N.all, x.allG)] : []),
    ...(x.big != null ? [`${N.big} ${fmtInt(x.big)}`, `${N.reg} ${fmtInt(x.reg)}`] : [])].join('・');
}

/** 戻ったことの行（「14:30 に戻った（間に 820G・BIG 2・REG 1）」）。判別の画面の前任者の欄と記録の詳細に出す */
export const rejoinLines = (m, r) => (r.rejoins || []).map(x =>
  `${dayKey(x.at) !== dayKey(r.startedAt) ? fmtDate(x.at) + ' ' : ''}${fmtTime(x.at)} に戻った（間に ${gapText(m, x)}）`);

/** 一度やめた台に戻って続ける（2026-10-23 ユーザーの指示「途中から座って一度やめた台に再度戻っていった場合（間にまた別の人が
 *  打っていた場合）の条件でデータを継続できるようにする」）。やめたときの G数と、データ機の今の G数・回数から間に打った人の分を
 *  出して前任者に足す（前任者＝自分以外が打った分の合計になる）。打ち始めG にも間の G を足すので、自分の消化G（現在 − 打ち始め）・
 *  自分の回数・前任者込みの計算は式を変えずに合う。新しい記録は作らず、終えた記録は判別中に戻す（自分の回数が2件に分かれて
 *  二重に数えないように）。ほかの途中の判別は、ほかの台で始めるときと同じく終了して記録へ。シナリオ・モード判別は触らない。戻ったら true */
export async function rejoinSession(m, s) {
  const N = J.names(m);
  const prev = J.usesPrev(m);
  const all = !!N.all;
  const gName = N.games || '総G';
  const own = J.stats(m, s).own;
  const cur = await currentSession();
  const other = cur && cur.id !== s.id ? cur : null;
  // やめたときは記録の現在の値を入れて出し（直せる）、データ機の今の数字は入れるまで「未入力」
  const v = { leftG: s.totalG || 0, leftAllG: s.totalAllG || 0, nowG: null, nowAllG: null, nowBig: null, nowReg: null };
  const F = [
    { key: 'leftG', title: `やめたときの${gName}` },
    ...(all ? [{ key: 'leftAllG', title: `やめたときの${N.all}` }] : []),
    { key: 'nowG', title: `今の${gName}` },
    ...(all ? [{ key: 'nowAllG', title: `今の${N.all}` }] : []),
    ...(prev ? [{ key: 'nowBig', title: `今の${N.big}` }, { key: 'nowReg', title: `今の${N.reg}` }] : []),
  ];
  // 間に打った人の分。マイナスになるもの（打ち間違い・日をまたいで戻ったデータ機）は入れさせず、わけを出す
  const calc = () => {
    const miss = F.filter(f => v[f.key] == null);
    if (miss.length) return { wait: `${miss.map(f => f.title).join('・')}を入れてください` };
    const x = {
      g: v.nowG - v.leftG, ...(all ? { allG: v.nowAllG - v.leftAllG } : {}),
      ...(prev ? { big: v.nowBig - (s.prevBig || 0) - own.big, reg: v.nowReg - (s.prevReg || 0) - own.reg } : {}),
    };
    const errs = [];
    if (v.leftG < (s.startG || 0)) errs.push(`やめたときの${gName}が、打ち始め（${fmtInt(s.startG)}）より小さくなります`);
    if (x.g < 0) errs.push(`今の${gName}が、やめたとき（${fmtInt(v.leftG)}）より小さくなります`);
    if (all && v.leftAllG < (s.startAllG || 0)) errs.push(`やめたときの${N.all}が、打ち始め（${fmtInt(s.startAllG)}）より小さくなります`);
    if (all && x.allG < 0) errs.push(`今の${N.all}が、やめたとき（${fmtInt(v.leftAllG)}）より小さくなります`);
    for (const [k, name] of [['big', N.big], ['reg', N.reg]]) {
      if (prev && x[k] < 0) errs.push(`今の${name}が、前任者と自分の合計（${fmtInt((s[k === 'big' ? 'prevBig' : 'prevReg'] || 0) + own[k])}）より少なくなります`);
    }
    return errs.length ? { err: `${errs.join('。')}。打ち間違いか、日をまたいでデータ機の数字が戻っていないかを確かめてください` } : { x };
  };
  const marks = [m.scenario?.label, m.mode?.label].filter(Boolean);
  return new Promise(resolve => {
    const sheet = openSheet(`<div class="sheet-title">この台に戻って続ける</div>
      <p class="note">やめてから戻るまでに別の人が打った分を、データ機の今の数字から出して前任者に足します。自分の G数・回数はそのままです（間に誰も打っていなければ、やめたときと同じ数字を入れます）</p>
      <div class="fields2" style="margin-top:10px">${F.map(f => `<button type="button" class="field" data-rj="${f.key}"><span class="k">${esc(f.title)}</span><b data-rjv="${f.key}"></b></button>`).join('')}</div>
      <p class="note" data-rj-gap></p>
      <p class="lock-err" data-rj-err hidden></p>
      ${other ? `<p class="note">途中の判別（${esc(other.machineName)} · ${esc(placeText(other))}）は終了して記録に入れます</p>` : ''}
      ${marks.length ? `<p class="note">${marks.map(x => `「${esc(x)}」`).join('・')}の判別に入れたものはそのまま残します（間に打った人の分は、要れば直してください）</p>` : ''}
      <div class="dlg-btns"><button type="button" class="btn btn-accent btn-block" data-ok disabled>戻って続ける</button></div>`,
      { onClose: resolve });
    const el = sheet.el;
    const paint = () => {
      for (const f of F) el.querySelector(`[data-rjv="${f.key}"]`).textContent = v[f.key] == null ? '未入力' : fmtInt(v[f.key]);
      const r = calc();
      el.querySelector('[data-rj-gap]').textContent = r.x ? `間に打った人: ${gapText(m, r.x)}（前任者に足します）` : r.wait || '';
      const err = el.querySelector('[data-rj-err]');
      err.hidden = !r.err;
      err.textContent = r.err || '';
      el.querySelector('[data-ok]').disabled = !r.x;
    };
    el.addEventListener('click', async e => {
      const b = e.target.closest('[data-rj]');
      if (b) {
        await editChain(F.map(f => ({ title: f.title, get: () => v[f.key] ?? 0, set: (n, empty) => { v[f.key] = empty ? null : Math.max(0, n); paint(); } })),
          F.findIndex(f => f.key === b.dataset.rj));
        return;
      }
      if (!e.target.closest('[data-ok]')) return;
      const { x } = calc();
      if (!x) return;
      if (other) await finishSession(other);
      s.startG = (s.startG || 0) + x.g;
      s.totalG = v.nowG;
      if (all) { s.startAllG = (s.startAllG || 0) + x.allG; s.totalAllG = v.nowAllG; }
      if (prev) { s.prevBig = (s.prevBig || 0) + x.big; s.prevReg = (s.prevReg || 0) + x.reg; }
      const now = Date.now();
      s.rejoins = [...(s.rejoins || []), { at: now, leftG: v.leftG, backG: v.nowG, ...(all ? { leftAllG: v.leftAllG, backAllG: v.nowAllG } : {}), ...x }];
      if (s.status !== 'playing') { s.status = 'playing'; delete s.endedAt; }   // 終了時刻はまた終えたときに入れ直す
      s.updatedAt = now;
      await recPut(s);
      await kvSet('current', s.id);
      sheet.close(true);
      toast(`戻りました（間に ${gapText(m, x)} を前任者に足しました）`);
    });
    paint();
  });
}

/** 機種を選ぶ枠（検索つき） */
export function pickMachine(list, onPick, title = '機種を選ぶ') {
  const sheet = openSheet(`<div class="sheet-title">${esc(title)}</div>
    <input class="search" type="search" placeholder="機種名・読み・略称" data-q><div class="list" data-list></div>`);
  const box = sheet.el.querySelector('[data-list]');
  const draw = q => {
    const rows = list.filter(m => matches(m, q));
    box.innerHTML = rows.map(m => `<button type="button" class="row" data-id="${esc(m.id)}"><span class="row-main">${esc(m.name)}</span></button>`).join('') || '<p class="empty">当てはまる機種がありません</p>';
  };
  draw('');
  sheet.el.querySelector('[data-q]').addEventListener('input', e => draw(e.target.value));
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-id]');
    if (b) { sheet.close(); onPick(b.dataset.id); }
  });
}

/** 表の無い機種（AT機など）に、メモだけの記録を残す */
async function memoOnly() {
  const st = { store: (await kvGet('lastStore')) ?? null, num: '' };
  const names = catalog.machines().map(m => m.name);
  const recent = await recentStores();
  const sheet = openSheet(`<div class="sheet-title">メモだけ残す</div>
    <div class="sheet-label">機種</div>
    <input class="search" list="memo-machines" placeholder="機種名" data-name>
    <datalist id="memo-machines">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    ${placeHtml(recent)}
    <div class="sheet-label">メモ</div>
    <textarea class="memo" rows="5" placeholder="挙動・気づいたこと" data-memo></textarea>
    <div class="dlg-btns"><button type="button" class="btn btn-accent btn-block" data-save>保存</button></div>`);
  wirePlace(sheet.el, st);
  sheet.el.querySelector('[data-save]').addEventListener('click', async () => {
    const name = sheet.el.querySelector('[data-name]').value.trim();
    const memo = sheet.el.querySelector('[data-memo]').value;
    if (!name && !memo.trim()) { toast('機種名かメモを入れてください'); return; }
    const m = catalog.machines().find(x => x.name === name);
    const now = Date.now();
    const rec = {
      id: newId(), status: 'memo', machineId: m?.id ?? null, machineName: name, dataVersion: catalog.data().version,
      store: st.store, num: st.num, startedAt: now, updatedAt: now, exportedAt: null, memo,
    };
    await recPut(rec);
    if (st.store) await kvSet('lastStore', st.store);
    sheet.close(true);
    toast('記録に残しました');
  });
}

// ---------------------------------------------------------------- 共有（短い文字列 SM2.…。share.js）

/** 途中の判別の値を共有の文字列にして、コピーする・送る */
function shareSheet(s) {
  const st = { withPlace: false };
  const sheet = openSheet(`<div class="sheet-title">判別の値を共有</div>
    <p class="note">機種と、前任者・自分の G数と回数を短い文字列にします。相手は台メモの判別の「共有された値で始める」で入れます（メモは入れません）</p>
    <div class="chips"><button type="button" class="chip" data-with-place>店舗・台番号も入れる（${esc(placeText(s))}）</button></div>
    <p class="lock-err" data-err hidden></p>
    <div class="dlg-btns">
      <button type="button" class="btn btn-accent btn-block" data-copy>コピーする</button>
      ${navigator.share ? '<button type="button" class="btn btn-block" data-send>送る（LINE など）</button>' : ''}
    </div>`);
  const err = sheet.el.querySelector('[data-err]');
  sheet.el.addEventListener('click', async e => {
    const chip = e.target.closest('[data-with-place]');
    if (chip) { st.withPlace = !st.withPlace; chip.classList.toggle('on', st.withPlace); return; }
    const send = e.target.closest('[data-send]');
    if (!send && !e.target.closest('[data-copy]')) return;
    err.hidden = true;
    let text;
    try {
      text = await makeShare(s, st);
    } catch (x) {
      err.hidden = false;
      err.textContent = x.message || String(x);
      return;
    }
    if (send) {
      try {
        await navigator.share({ text });
      } catch (x) {
        if (x.name !== 'AbortError') { err.hidden = false; err.textContent = '送れませんでした。「コピーする」で貼り付けてください'; }
        return;
      }
      sheet.close(true);
    } else {
      if (!(await copyText(text))) return;
      sheet.close(true);
      toast('コピーしました。相手は「機種」か判別の「共有された値で始める」から入れます');
    }
  });
}

/** 共有の文字列を受け取り、その値で新しく判別を始める（判別の機種を選ぶ画面と、機種の一覧から） */
export function importSheet() {
  const canRead = !!navigator.clipboard?.readText;
  const sheet = openSheet(`<div class="sheet-title">共有された値で始める</div>
    <p class="note">相手が「共有する」で作った文字列（SM2. で始まる）を読み込み、その値で新しく判別を始めます</p>
    ${canRead ? '<button type="button" class="btn btn-block" data-clip>コピーした文字列を読む</button>' : ''}
    <div class="sheet-label">${canRead ? 'または貼り付け' : '貼り付け'}</div>
    <textarea class="io" rows="4" placeholder="SM2. で始まる文字列"></textarea>
    <p class="lock-err" data-err hidden></p>
    <div class="dlg-btns"><button type="button" class="btn btn-accent btn-block" data-go>読み込む</button></div>`);
  const err = sheet.el.querySelector('[data-err]');
  const run = async get => {
    err.hidden = true;
    let shared;
    try {
      shared = await readShare(await get());
    } catch (x) {
      err.hidden = false;
      err.textContent = x.message || String(x);
      return;
    }
    sheet.close(true);
    startShared(shared);
  };
  sheet.el.querySelector('[data-clip]')?.addEventListener('click', () => run(async () => {
    try {
      return await navigator.clipboard.readText();
    } catch {
      throw new Error('コピーした文字列を読めませんでした。下の欄に貼り付けてください');
    }
  }));
  sheet.el.querySelector('[data-go]').addEventListener('click', () => run(() => sheet.el.querySelector('textarea').value));
}

/** 読み込んだ値を見せて、店舗と台番号を聞いてから始める。途中の判別は、ほかの台で始めるときと同じく終了して記録へ */
async function startShared(x) {
  const { m, fields: f } = x;
  const L = fieldLabels(m);
  const cur = await currentSession();
  const row = (k, v) => `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
  const when = x.sharedAt ? `（${fmtDate(x.sharedAt)} ${fmtTime(x.sharedAt)}）` : '';
  const before = `<div class="card">
      <div class="card-title">共有された値${when}</div>
      ${row(`前任者の${L.startG}`, fmtInt(f.startG))}
      ${J.usesPrev(m) ? row(`前任者の${L.prevBig} / ${L.prevReg}`, `${fmtInt(f.prevBig)} / ${fmtInt(f.prevReg)}`) : ''}
      ${row(L.myG, fmtInt(J.myGames(f)))}
      ${L.myAllG ? row(L.myAllG, fmtInt(J.myAllGames(f))) : ''}
      ${row('回数の入った項目', `${Object.keys(x.counts).length}`)}
      ${x.otherVersion ? `<p class="note">共有した側とデータの版が違います（相手は ${esc(catalog.versionLabel(x.otherVersion))}）。今の表にある項目だけを入れます</p>` : ''}
      ${x.dropped ? `<p class="note">今の表に無い項目が${x.dropped}つあったので、入れません</p>` : ''}
    </div>
    ${cur ? `<p class="note">途中の判別（${esc(cur.machineName)}）は終了して記録に入ります</p>` : ''}`;
  startSession(m, { ...f, counts: x.counts, sharedAt: x.sharedAt, store: x.store, num: x.num, title: `${m.name} を共有された値で始める`, before });
}

// ---------------------------------------------------------------- 画面

export async function render(root, args, ctx) {
  const cur = await currentSession();
  if (args[0] === 'pick' || !cur) return renderPicker(root, ctx, cur);
  return renderSession(root, cur, ctx);
}

async function renderPicker(root, ctx, cur) {
  ctx.setBar({ title: '判別する機種', back: cur ? '#/judge' : null });
  const recent = (await kvGet('recent')) || [];
  const rank = id => { const i = recent.indexOf(id); return i < 0 ? 1e9 : i; };
  const list = catalog.machines().filter(J.isJudgeable)
    .sort((a, b) => rank(a.id) - rank(b.id) || a.kana.localeCompare(b.kana, 'ja'));
  root.innerHTML = `
    ${cur ? `<a class="row" href="#/judge" style="margin-bottom:10px"><span class="row-main">途中の判別に戻る</span><span class="row-sub">${esc(cur.machineName)} · ${esc(placeText(cur))}</span></a>` : ''}
    <button type="button" class="row" data-share-in style="margin-bottom:10px"><span class="row-main">共有された値で始める</span><span class="row-sub">もらった文字列を読み込む（機種も入っているので選ばなくてよい）</span></button>
    <input class="search" type="search" placeholder="機種名・読み・略称" data-q>
    <div class="list" data-list></div>
    <button type="button" class="btn btn-ghost btn-block" data-memo>表の無い機種でメモだけ残す</button>`;
  const box = root.querySelector('[data-list]');
  const draw = q => {
    const rows = list.filter(m => matches(m, q));
    // 最近始めた機種を上に並べるだけで、印は付けない（12機種まで付き、目印にならなかった。2026-10-16 ユーザーの指示）
    box.innerHTML = rows.map(m => `<button type="button" class="row" data-id="${esc(m.id)}"><span class="row-main">${esc(m.name)}</span></button>`).join('')
      || `<p class="empty">${list.length ? '当てはまる機種がありません' : '判別できる機種がまだありません'}</p>`;
  };
  draw('');
  root.querySelector('[data-q]').addEventListener('input', e => draw(e.target.value));
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-id]');
    if (b) startSession(catalog.machine(b.dataset.id));
  });
  root.querySelector('[data-memo]').addEventListener('click', memoOnly);
  root.querySelector('[data-share-in]').addEventListener('click', importSheet);
}

function renderSession(root, s, ctx) {
  const m = catalog.machine(s.machineId);
  ctx.setBar({ title: s.machineName, right: { label: '機種を変える', href: '#/judge/pick' } });
  if (!m || !J.isJudgeable(m)) {
    root.innerHTML = `<div class="card warn-card">この機種（${esc(s.machineName)}）の判別の表が、今のデータにありません。</div>
      <button type="button" class="btn btn-block" data-end>終了して記録へ</button>`;
    root.querySelector('[data-end]').addEventListener('click', async () => { await finishSession(s); navigate('#/records/' + encodeURIComponent(s.id)); });
    return;
  }

  const items = J.myItems(m);
  const FIELDS = fieldsOf(m);
  const L = fieldLabels(m);
  const N = J.names(m);
  const hi = J.highIndex(m);
  const order = [...m.settings.keys()].reverse();   // 設定6 を上に（渡されたカウンターと同じ）
  // 前任者の回数を入れ、「前任者込み」を出すか。AT機は前任者の G数だけを引き継ぎ、結果は自分だけ（2026-10-17）
  const prev = J.usesPrev(m);
  const kinds = prev ? ['mine', 'all'] : ['mine'];
  const field = (key, label) => `<button type="button" class="field" data-edit="${key}"><span class="k">${label}</span><b data-v="${key}"></b></button>`;
  // A タイプの G数の欄（ボーナスゲーム中のG数など。その組の小役の分母）は、カウンターでなくテンキーで入れる欄。
  // 後から内訳が分かる組: 合算と見られる種別はカウンター（合算は種別が全部分かると種別の和になり、±を隠す。update）。
  // 単独では見られない種別（hidden）は欄を出さず、まとめた行（rest）は数える欄ではなく 合算 − 分かった種別 を出す行。
  // 1回ごとにどれか1つの組の、足した行・分母の残りの行（derived）も、数える欄ではなく出すだけの行。
  // 小役・合算は、数字が入るまで「—」（数えていない。計算に入れない）。
  // G数の欄でも、ゾーンに届いた回数・レア役の回数のようなもの（counter）は ± で数える（AT機。2026-10-13）。
  // 小さな G数の欄（step）は ±1（step > 1 なら ±step も）で数えつつ、中央タップでテンキー入力もできる（右の項目は 1/N 表示のまま）。
  // 分けて数え合算も出す組（each。2026-11-02）の合算の行（total）も出すだけの行。区切りの頭の欄と合算の行の上に線を引く（c-lead）
  const counter = it => (it.group === 'games' && !it.counter && !it.step
    ? `<button type="button" class="field c-games" data-edit-count="${it.id}"><span class="k">${esc(it.short)}</span><b data-count="${it.id}"></b></button>`
    : it.group === 'games' && it.step > 1
    ? `<div class="c-stepper" data-counter="${it.id}">
      <div class="c-name">${esc(it.short ?? it.label)}</div>
      <div class="c-step-row">
        <button type="button" class="c-btn c-step minus" data-dec="${it.id}" data-step="${it.step}" aria-label="${esc(it.label)}を${it.step}減らす">−${it.step}</button>
        <button type="button" class="c-btn minus" data-dec="${it.id}" aria-label="${esc(it.label)}を1減らす">−</button>
        <button type="button" class="c-val" data-edit-count="${it.id}" data-count="${it.id}"></button>
        <button type="button" class="c-btn plus" data-inc="${it.id}" aria-label="${esc(it.label)}を1増やす">＋</button>
        <button type="button" class="c-btn c-step plus" data-inc="${it.id}" data-step="${it.step}" aria-label="${esc(it.label)}を${it.step}増やす">+${it.step}</button>
      </div>
    </div>`
    : it.hidden ? ''
    : it.group === 'rest' || it.group === 'derived' || it.group === 'total'
    ? `<div class="counter c-sum${it.group === 'total' && !it.per ? ' c-lead' : ''}">
      <span class="c-name">${esc(it.short)}</span><span></span>
      <span class="c-val" data-count="${it.id}"></span><span></span>
      <span class="c-rate" data-rate="${it.id}"></span>
    </div>`
    : `<div class="counter${it.lead ? ' c-lead' : ''}" data-counter="${it.id}">
      <span class="c-name">${esc(it.short ?? it.label)}</span>
      <button type="button" class="c-btn minus" data-dec="${it.id}" aria-label="${esc(it.label)}を1減らす">−</button>
      <button type="button" class="c-val" data-edit-count="${it.id}" data-count="${it.id}"></button>
      <button type="button" class="c-btn plus" data-inc="${it.id}" aria-label="${esc(it.label)}を1増やす">＋</button>
      <span class="c-rate" data-rate="${it.id}"></span>
    </div>`);
  // 組ごとに見出しを付ける。ジャグラーはボーナス（契機）と小役の2つ、A タイプは機種ファイルの組（sec）。
  // A タイプで契機の内訳が無いボーナス（組に BIG・REG が1つだけ）は、まとめて「ボーナス」の組に（AT機は「ST・CZ」のように）。
  // 回数を計算に入れない組（ref）は「（内訳）」（中身は契機でなく種類のことが多いため）。契機の分からないボーナスの欄（unknown）も同じ組に
  const sections = [];
  for (const it of items) {
    const bonus = it.group === 'bonus' || it.group === 'unknown';
    const title = it.sec ? (bonus ? (J.plainBonus(m, it) ? J.mainTitle(m) : `${it.sec}（${it.ref ? '内訳' : '契機'}）`) : it.sec)
      : (it.group === 'bonus' ? '自分のボーナス（契機）' : '自分の小役');
    let sec = sections.find(x => x.title === title);
    if (!sec) sections.push(sec = { title, items: [] });
    sec.items.push(it);
  }
  const hintNote = it => `<p class="note">「${esc(it.short)}」を1回でも数えたら、${it.note ? `${esc(it.note)}として` : ''}`
    + `設定${it.excludes.map(i => esc(m.settings[i])).join('・')}を外して計算します</p>`;
  // その設定では出ない項目（A タイプのボーナスの flags 0。高設定でしか出ない契機。小役などの pct 0 も）
  const settingsText = idx => `設定${idx.map(i => m.settings[i]).join('・')}`;
  const neverNote = it => `<p class="note">「${esc(it.short)}」は${esc(settingsText(J.never(m, it)))}では出ないので、1回でも数えたらその設定を外して計算します</p>`;
  // 契機の分からないボーナス（機種ファイルの unknown。2026-11-04）。組の契機のどれかとして計算に入れ、BIG・REG の回数にも入る
  const unknownNote = it => `<p class="note">「${esc(it.short)}」は、契機（同時に引いた小役など）が分からなかった${esc(it.sec)}を数えます。`
    + `${esc(N[it.kind])}の回数に入り、計算には契機（${items.filter(x => it.parts?.includes(x.id)).map(x => `「${esc(x.short)}」`).join('・')}）のどれかとして入れます</p>`;
  const PER = { big: N.big, reg: N.reg };   // 数えるだけの項目の割合の分母（per）
  // 回数を計算に入れない組（ref。AT機の CZ は ST と重なる）。内訳が2つ以上なら、その割合だけ入れる
  const refNote = sec => {
    const parts = sec.items.filter(it => it.ref);
    if (!parts.length) return '';
    const name = esc(parts[0].sec);
    return `<p class="note">${name}の回数は、ほかの項目と重なるので計算に入れません（${prev ? '前任者の分も。' : ''}近い設定だけ出します）。`
      + `${parts.length > 1 ? `${parts.map(it => `「${esc(it.short)}」`).join('・')}の割合は計算に入れます` : ''}</p>`;
  };
  // ± で数える分母の欄（counter・step）。分母を入れ始めたら、その組の項目も数えているので、「—」の項目を 0回にする（countFrom）
  const rolesOf = id => items.filter(it => it.group === 'role' && it.per === id);
  const counterIds = new Set(items.filter(it => it.group === 'games' && it.counter).map(it => it.id));
  const stepperIds = new Set(items.filter(it => it.group === 'games' && it.step).map(it => it.id));
  const countFrom = id => {
    if ((!counterIds.has(id) && !stepperIds.has(id)) || !(s.counts[id] > 0)) return;
    for (const it of rolesOf(id)) if (!Number.isFinite(s.counts[it.id])) s.counts[it.id] = 0;
  };
  // 示唆・数えるだけの項目しかない組（ボイスなど）は、「—」から数え始める項目が無いので後ろの文を出さない
  const countNote = it => {
    const roles = rolesOf(it.id);
    return `<p class="note">右の％は「${esc(it.short)}」に対する割合です${roles.length ? `。「${esc(it.short)}」を＋で数えると、`
      + `${roles.map(x => `「${esc(x.short)}」`).join('・')}も 0回から数え始めます（「—」でなくなる）` : ''}</p>`;
  };
  // 小さな G数入力（step）の組。分母を増やすとその組の小役も 0回から数え始める（右は 1/N のまま）
  const stepperNote = it => {
    const roles = rolesOf(it.id);
    return roles.length ? `<p class="note">「${esc(it.short)}」を入れると、${roles.map(x => `「${esc(x.short)}」`).join('・')}も 0回から数え始めます（「—」でなくなる）</p>` : '';
  };
  // 自分の BIG・REG × 固定倍率で自動計算する分母の注記（入力欄を省いた組）
  const autoNote = (sec, k) => {
    const it = sec.items.find(x => x.perMul);
    if (!it) return '';
    const lab = it.perLabel ? `（${esc(it.perLabel)}）` : '';
    const unit = esc(it.perUnit || 'G');
    return `<p class="note">分母${lab}は自分の ${esc(PER[it.per])}×${it.perMul}（今 <b data-auto-g="${k}">0</b>${unit}）で自動計算します</p>`;
  };
  // 勝利の見込みの組（機種ファイルの wins。2026-10-26）: CZ・バトル中に引いた役 × その役で勝利が決まる割合（win）を足した
  // 「小役で見込む勝利」と、勝利との差の「小役以外の勝利」を出す行。小役以外の勝利の％は、小役で勝てなかった分
  // （入った回数 − 見込み）のうち、それ以外で勝った割合。設定ごとの値が無いので計算には入れない
  const winRoles = it => items.filter(x => x.sec === it.sec && x.win != null);
  const fmtTimes = v => `${Number.isInteger(v) ? v : v.toFixed(2)}回`;
  const winRow = (key, label) => `<div class="counter c-sum">
      <span class="c-name">${label}</span><span></span>
      <span class="c-val" data-win="${key}"></span><span></span>
      <span class="c-rate" data-win-rate="${key}"></span>
    </div>`;
  const winRows = it => winRow(`${it.id}:role`, '小役で見込む勝利') + winRow(`${it.id}:other`, '小役以外の勝利');
  const winNote = it => {
    const w = esc(items.find(x => x.id === it.wins)?.short ?? '');
    return `<p class="note">右の％は「${esc(it.short)}」に対する割合です。役の欄は勝利が決まる前に引いた回数で、右はその役から見込む勝利`
      + `（回数 × ${winRoles(it).map(x => `${esc(x.short)} ${x.win}%`).join('・')}）。「小役で見込む勝利」はその和、`
      + `「小役以外の勝利」は「${w}」から見込みを引いた回数で、その右の％は、小役で勝てなかった分（入った回数 − 見込み）のうち`
      + 'それ以外で勝った割合です（目安。計算には入れません）</p>';
  };
  // 1回ごとにどれか1つの組（exclusive。2026-10-19）: 項目は分母の1回ごとにどれか1つなので、計算は組でまとめた多項分布。出すだけの行の中身も書く
  const exclNote = it => {
    const roles = rolesOf(it.id).map(x => `「${esc(x.short)}」`);
    const name = id => `「${esc(items.find(x => x.id === id)?.short ?? '')}」`;
    const rows = items.filter(x => x.group === 'derived' && x.per === it.id).map(x => `「${esc(x.short)}」は${x.rest
      ? `「${esc(it.short)}」から${x.parts.map(name).join('・')}を引いた残り` : x.parts.map(name).join('＋')}`);
    return `<p class="note">「${esc(it.short)}」の1回ごとに、${roles.join('・')}のどれか1つを数えます（どれでもないこともある）。`
      + `計算は組でまとめた多項分布です${rows.length ? `。${rows.join('、')}です（数える欄ではありません）` : ''}</p>`;
  };
  // 分母の欄のある組の示唆・数えるだけの項目は、その分母に対する割合を出す（2026-10-15。ボイスの割合などを、
  // 設定ごとの値が無いので計算には入れず、メモの実戦値と見比べる）。分けて数える組（each）の項目は、自分の区切りの分母（per）
  const counterOf = it => (it.per && counterIds.has(it.per) ? items.find(x => x.id === it.per)
    : items.find(x => x.sec === it.sec && x.group === 'games' && x.counter));
  // 分母の無い組（示唆・数えるだけの項目だけで、per も G数の欄も無い組。ボイス・終了画面など）は、組の回数の合計に対する割合
  // （2026-11-06 ユーザーの指示「デフォルトがでた回数なども全体での割合でみる」。デフォルトも数えるので、合計が出た回数の全部になる）
  const shares = J.shareSecs(m);
  const shareSum = t => items.reduce((a, x) => a + (x.sec === t ? s.counts[x.id] || 0 : 0), 0);
  // 分けて数え合算も出す組（each）。右の％は区切りの頭の欄に対する割合、合算の行は分けた行の和。前の記録で分けずに
  // 数えた値（合算の行の id に入っている）は、どの区切りの分か分からないので合算にだけ入る
  const eachNote = sec => {
    const base = sec.items.find(it => it.group === 'total' && !it.per);
    if (!base) return '';
    const leads = sec.items.filter(it => it.lead).map(it => `「${esc(it.short)}」`);
    const roles = sec.items.some(it => it.group === 'role' && it.total);
    const old = sec.items.filter(it => it.group === 'total' && s.counts[it.id] > 0).map(it => `「${esc(it.short)}」に${s.counts[it.id]}回`);
    return `<p class="note">右の％は、区切りの頭の欄（${leads.join('・')}）に対する割合です。「合算」の行は区切りごとに数えた行の和で、`
      + `数える欄ではありません（合算の％は「${esc(base.short)}」に対する割合）`
      + `${roles ? '。区切りの頭の欄を＋で数えると、その区切りの項目も 0回から数え始めます（「—」でなくなる）' : ''}</p>`
      + (old.length ? `<p class="note">前の記録で区切らずに数えた分（${old.join('・')}）は、どの区切りの分か分からないので合算の行にだけ入っています</p>` : '');
  };
  // 通常時と AT中で分けて数える小役（2026-10-14。AT中も見分けられる共通ベルなど）。AT中の分母は 自分の総G − 自分の通常G
  const atNote = it => {
    const base = items.find(x => x.id === it.of);
    const b = esc(base?.short ?? ''), a = esc(it.short);
    return `<p class="note">「${b}」は${esc(L.myG)}、「${a}」は${esc(L.myAllG ?? '')} − ${esc(L.myG)}（今 <b data-v="atG"></b>G。`
      + `${esc(L.totalAllG ?? '')}も入れ直す）で割ります。「${a}」が「—」のあいだは「${b}」だけで判別します。`
      + '要素ごと・設定差の表は、数えているほうを合わせた値です</p>';
  };
  // 後から内訳が分かる組の読み方（ユーザーの指示 2026-10-08。台のデータ表示は合算を最初から、種別は条件を満たすと見せる）
  const splitNote = sum => {
    const vis = items.filter(it => it.split === sum.id && it.group === 'role' && !it.hidden).map(it => `「${esc(it.short)}」`).join('・');
    const rest = items.find(it => it.group === 'rest' && it.split === sum.id);
    return `<p class="note">${esc(sum.short)}はいつも数えます。${vis}は見られるようになったら、打ち始めからの回数を入れます`
      + `（それまでは「—」＝分からない。0回とは別）。${rest
        ? `${vis}が分かると「${esc(rest.short)}」（${esc(sum.short)} − ${vis}）を出します`
        : `全部入れると${esc(sum.short)}はその和になります`}</p>`;
  };
  // 小役の「—」（ユーザーと決めたこと 2026-10-08）
  const dashNote = items.some(J.optional)
    ? '<p class="note">小役は、押していない欄は「—」（数えていない）で、計算に入れません。数え始めたら 0回も「引かなかった」として入れます。'
      + 'テンキーで C を押して決定すると「—」に戻ります。ボーナスは 0回 ＝ 引かなかった です</p>'
    : '';
  // 縦に長いので、見出しを押してたためる（ユーザーの指示 2026-10-08。A タイプで始め、ジャグラーも同じに）。
  // はじめはたたんであり、開いた組を機種ごとに端末に覚える（2026-10-18）。ボーナスの組は、たたんでも回数が分かるように見出しに合計を出す
  // 確からしさ・カウント・設定差の表のあいだを移るボタン（2026-10-18 ユーザーの指示「各小役のところから確率のところまで
  // 移動するボタン」「逆も然り」「表からカウントのところまでも移動できる循環するような」）。どこからでもほかの2つへ移れる。
  // 矢印は画面の上下の向きで、近いほうを先に。カウントへは、最後に触った組（開いていれば）へ戻る
  const PLACES = [['prob', '確からしさ'], ['cnt', 'カウント'], ['spec', '設定差の表']];
  const jumps = from => {
    const at = PLACES.findIndex(([k]) => k === from);
    const to = PLACES.map((p, i) => [...p, i]).filter(([k]) => k !== from).sort((a, b) => Math.abs(a[2] - at) - Math.abs(b[2] - at));
    return `<div class="jumps">${to.map(([k, label, i]) =>
      `<button type="button" class="jump" data-jump="${k}">${i < at ? '▲' : '▼'} ${label}</button>`).join('')}</div>`;
  };
  // 組に添えた画像（終了画面など。機種ファイルの [[count]] の images）。見出しのすぐ下に「画像（N枚）」を出し、
  // 押すと小さく並べる（毎回たたんだ状態から。開いたときに中身を入れる）。並べたものを押すと全画面で見る
  const imagesHtml = sec => {
    const list = [...new Set(sec.items.map(it => it.sec))].flatMap(t => m.groupImages?.[t] || []);
    return list.length ? `<details class="img-fold"><summary>画像（${list.length}枚）</summary>${imgGridHtml(list)}</details>` : '';
  };
  // 組の説明（どういうときに起こるか・いつ数えるか。機種ファイルの [[count]] の note。2026-11-02）。縦に長くならないよう、
  // 画像と同じく見出しのすぐ下に「説明」としてたたんで出す
  const groupNoteHtml = sec => {
    const list = [...new Set(sec.items.map(it => it.sec))].map(t => m.groupNotes?.[t]).filter(Boolean);
    return list.length ? `<details class="img-fold group-note"><summary>説明</summary>${list.map(t => `<p class="note">${esc(t)}</p>`).join('')}</details>` : '';
  };
  // 店長カスタムの切り替え（機種ファイルの [[count]] の custom）。確定のカウント自体は変えず、カスタム有無のメモと注意を出し分ける
  const customOf = sec => [...new Set(sec.items.map(it => it.sec))].map(t => m.groupCustoms?.[t]).find(Boolean) || '';
  const customBoxHtml = txt => (txt ? `<div class="custom-box">
      <div class="seg three"><button type="button" data-custom="">カスタム不明</button><button type="button" data-custom="on">カスタムあり</button><button type="button" data-custom="off">カスタムなし</button></div>
      <p class="note" data-custom-note="${esc(txt)}"></p>
    </div>` : '');
  const sectionHtml = (sec, k) => {
    const per = sec.items.find(it => PER[it.per] && !it.perMul)?.per;
    const unof = sec.items.some(it => it.unofficial);
    const customTxt = customOf(sec);
    const winsOf = sec.items.filter(it => it.group === 'games' && it.wins);
    const body = groupNoteHtml(sec) + customBoxHtml(customTxt) + imagesHtml(sec) + sec.items.map(counter).join('') + winsOf.map(winRows).join('') + jumps('cnt')
      + (unof ? '<p class="note excl" data-unof-off hidden>未公表の値を「入れない」にしているので、この組は計算に入れていません</p>' : '')
      + (per ? `<p class="note">右の％は、自分の ${PER[per]} の回数に対する割合です</p>` : '')
      + autoNote(sec, k)
      + (shares.has(sec.items[0].sec) ? `<p class="note">右の％は、この組で数えた回数の合計（今 <b data-share-sum="${k}"></b>回）に対する割合です</p>` : '')
      + refNote(sec)
      + sec.items.filter(it => it.group === 'games' && it.counter && !it.wins && !it.lead).map(countNote).join('')
      + sec.items.filter(it => it.group === 'games' && it.step).map(stepperNote).join('')
      + eachNote(sec)
      + winsOf.map(winNote).join('')
      + sec.items.filter(it => it.group === 'games' && it.excl).map(exclNote).join('')
      + sec.items.filter(it => it.of).map(atNote).join('')
      + sec.items.filter(it => (it.group === 'bonus' || it.group === 'role') && J.never(m, it).length).map(neverNote).join('')
      + sec.items.filter(it => it.group === 'unknown').map(unknownNote).join('')
      + sec.items.filter(it => it.group === 'hint').map(hintNote).join('')
      + sec.items.filter(it => it.group === 'sum').map(splitNote).join('');
    const sum = sec.items.some(it => it.group === 'bonus') ? `<span class="fold-sum" data-fold-sum="${k}"></span>` : '';
    const cBadge = customTxt ? '<span class="badge" data-custom-badge hidden></span>' : '';
    return fold(`cnt:${sec.title}`, `<summary class="group-title">${esc(sec.title)}${unof ? '<span class="badge">未公表</span>' : ''}${cBadge}${sum}</summary>`, body);
  };
  // 公表されていない値（機種ファイルの組の unofficial）を計算に入れるかの切り替え。入れたときと入れないときを見比べるため、
  // 下にもう一方の場合のいちばん確からしい設定を出す（2026-10-15 ユーザーの指示）。状態は判別の記録（s.unofficialOff）に残す
  const unofSecs = [...new Set(items.filter(it => it.unofficial && it.group !== 'games').map(it => it.sec))];
  const unofHtml = unofSecs.length ? `<div class="unof">
      <div class="seg"><button type="button" data-unof="on">未公表の値を入れる</button><button type="button" data-unof="off">入れない</button></div>
      <p class="note" data-unof-alt></p>
      <p class="note">未公表の値（判別ツールの目安・実戦値など）: ${unofSecs.map(t => `「${esc(t)}」`).join('・')}</p>
    </div>` : '';
  const notes = J.cautions(m);   // 始めるときに出した注意。途中から開いたときのために、たたんで残す
  const KIND_TEXT = { mine: '自分', all: '前任者込み' };

  // 上に固定した欄: 近似の設定（押すと先頭へ）と、シナリオ判別のある機種はそれを呼び出すボタン
  // （2026-10-17 ユーザーの指示「上部に常に出ている設定情報のところにボタンを配置していつでも呼び出せるように」）
  root.innerHTML = `
    <button type="button" class="place" data-place></button>
    <div class="summary">
      <button type="button" class="sum-top${kinds.length > 1 ? ' two' : ''}" data-top aria-label="結果の先頭へ">
        ${kinds.map(k => `<span><span class="k">近似の設定 · ${KIND_TEXT[k]}</span><b data-sum="${k}">—</b><span class="sum-p" data-sum-p="${k}"></span></span>`).join('')}
      </button>
      ${m.scenario ? `<button type="button" class="sum-sc" data-sc-open aria-label="${esc(m.scenario.label)}の判別を開く">
        <span class="k">${esc(m.scenario.label)} ›</span><b data-sc-sum>—</b><span class="sum-p" data-sc-sum-p></span></button>` : ''}
      ${m.mode ? `<button type="button" class="sum-sc" data-md-open aria-label="${esc(m.mode.label)}の判別を開く">
        <span class="k">${esc(m.mode.label)} ›</span><b data-md-sum>—</b><span class="sum-p" data-md-sum-p></span></button>` : ''}
    </div>
    <section class="card" data-card="prob">
      <div class="card-head"><div class="card-title">設定の確からしさ</div>${jumps('prob')}</div>
      <div class="bars${prev ? '' : ' bars-one'}">
      <div class="bars-head"><span></span>${kinds.map(k => `<span>${KIND_TEXT[k]}</span>`).join('')}</div>
      ${order.map(i => `<div class="bars-row ${i >= hi ? 'is-high' : ''}">
        <span class="bars-label">設定${esc(m.settings[i])}</span>
        ${kinds.map(k => `<span class="bar"><i data-bar="${k}:${i}"></i><em data-pct="${k}:${i}"></em></span>`).join('')}
      </div>`).join('')}
      </div>
      <p class="note excl" data-excl hidden></p>
      ${unofHtml}
      <p class="note">どの設定も同じ割合で入っていると置いた計算です（実際より高設定寄りに出ます）。小役は自分の消化Gのぶんだけを使います。</p>
      ${notes.length ? `<details class="caution-fold"><summary>この機種のデータの注意（${notes.length}件）</summary>
        <ul>${notes.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
    </section>
    ${elementCardHtml(m)}
    <section class="card">
      <div class="card-title" data-prev-title></div>
      ${!prev
        ? `<div class="fields2">${field('startG', esc(L.startG))}${L.startAllG ? field('startAllG', esc(L.startAllG)) : ''}</div>
          <p class="note">${esc(N.big)}・${esc(N.reg)}など前任者の回数は入れず、G数だけを引き継ぎます（結果は自分の分だけ）</p>`
        : L.startAllG
        ? `<div class="fields2">${field('startG', esc(L.startG))}${field('startAllG', esc(L.startAllG))}${field('prevBig', esc(L.prevBig))}${field('prevReg', esc(L.prevReg))}</div>`
        : `<div class="fields3">${field('startG', esc(L.startG))}${field('prevBig', esc(L.prevBig))}${field('prevReg', esc(L.prevReg))}</div>`}
      <p class="note" data-rejoins hidden></p>
      <button type="button" class="btn btn-ghost btn-block" data-rejoin style="margin-top:10px">離れて戻った（間に別の人が打った）</button>
    </section>
    <section class="card" data-card="cnt">
      <div class="card-title">自分</div>
      <div class="fields2">${field('totalG', esc(L.totalG))}<div class="field static"><span class="k">${esc(L.myG)}</span><b data-v="myG"></b></div>
        ${L.totalAllG ? `${field('totalAllG', esc(L.totalAllG))}<div class="field static"><span class="k">${esc(L.myAllG)}</span><b data-v="myAllG"></b></div>` : ''}</div>
      ${sections.map(sectionHtml).join('')}
      ${dashNote}
    </section>
    ${specCardHtml(m, jumps('spec'))}
    <div class="actions">
      <button type="button" class="btn btn-block" data-memo></button>
      <button type="button" class="btn btn-accent btn-block" data-end>終了して記録へ</button>
      <button type="button" class="btn btn-ghost btn-block" data-new>新しく始める</button>
      <button type="button" class="btn btn-ghost btn-block" data-share-out>値を共有する</button>
    </div>`;

  rememberFolds(root, `judge:${m.id}`);
  root.addEventListener('toggle', e => { if (e.target.classList?.contains('img-fold') && e.target.open) showThumbs(e.target); }, true);
  bindViewer(root);

  const $ = sel => root.querySelector(sel);
  const setText = (sel, text) => { const el = $(sel); if (el) el.textContent = text; };

  // 移るボタンの行き先。上に固定した欄の下に見出しが来るように送る
  let lastCnt = null;   // 最後に触ったカウンターの組
  const jumpTo = to => {
    const el = to === 'cnt' ? (lastCnt?.open ? lastCnt : $('[data-card="cnt"]')) : $(`[data-card="${to === 'spec' ? 'spec:all' : to}"]`);
    const sum = $('.summary');
    const off = parseFloat(getComputedStyle(sum).top) + sum.offsetHeight + 8;
    window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - off), behavior: 'smooth' });
  };

  function update() {
    const myG = J.myGames(s);
    const mineOn = myG > 0;
    const allOn = prev && (mineOn || (s.startG || 0) > 0);
    const pm = mineOn ? J.posterior(m, s, false) : null;
    const pa = allOn ? J.posterior(m, s, true) : null;
    const shown = prev ? [['mine', pm], ['all', pa]] : [['mine', pm]];
    // 上の要約は、いちばん確からしい設定とその割合（ユーザーの指示 2026-10-10。前は「4以上」の割合）
    for (const [kind, probs] of shown) {
      const top = probs && J.topSetting(m, probs);
      setText(`[data-sum="${kind}"]`, top ? `設定${top.text}` : '—');
      setText(`[data-sum-p="${kind}"]`, top ? `${top.idx.length > 1 ? '各' : ''}${fmtPct(top.p)}` : '');
    }
    for (const [kind, probs] of shown) {
      m.settings.forEach((_, i) => {
        $(`[data-bar="${kind}:${i}"]`).style.width = probs ? `${(probs[i] * 100).toFixed(1)}%` : '0';
        setText(`[data-pct="${kind}:${i}"]`, probs ? fmtPct(probs[i]) : '—');
      });
    }

    // 外した理由: 示唆と、その設定では出ないボーナスを数えたこと
    const ex = J.excluded(m, s);
    const hints = ex.by.filter(it => it.group === 'hint').map(it => it.label);
    const nevers = ex.by.filter(it => it.group !== 'hint').map(it => `${it.label}（${settingsText(J.never(m, it))}では出ない）`);
    $('[data-excl]').hidden = !ex.by.length;
    setText('[data-excl]', ex.by.length
      ? `${[hints.length ? `示唆（${hints.join('・')}）` : '', ...nevers].filter(Boolean).join('・')}で、`
        + `${settingsText([...ex.idx].sort((a, b) => a - b))}を外しています` : '');

    // 未公表の値の切り替えと、もう一方の場合のいちばん確からしい設定
    if (unofSecs.length) {
      const off = !!s.unofficialOff;
      root.querySelectorAll('[data-unof]').forEach(b => {
        const on = (b.dataset.unof === 'off') === off;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      });
      root.querySelectorAll('[data-unof-off]').forEach(p => { p.hidden = !off; });
      const alt = { ...s, unofficialOff: !off };
      const topText = (probs, k) => { const t = J.topSetting(m, probs); return `${k} 設定${t.text} ${t.idx.length > 1 ? '各' : ''}${fmtPct(t.p)}`; };
      const parts = [mineOn && topText(J.posterior(m, alt, false), '自分'), allOn && topText(J.posterior(m, alt, true), '前任者込み')].filter(Boolean);   // allOn は AT機では false
      setText('[data-unof-alt]', parts.length ? `${off ? '入れた' : '入れない'}場合: ${parts.join('・')}` : '');
    }

    // 店長カスタムあり/なしの切り替えと注意文の出し分け
    const tc = s.trophyCustom || '';
    root.querySelectorAll('[data-custom]').forEach(b => {
      const on = b.dataset.custom === tc;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    root.querySelectorAll('[data-custom-badge]').forEach(el => {
      el.hidden = !tc;
      el.textContent = tc === 'on' ? 'カスタムあり' : tc === 'off' ? 'カスタムなし' : '';
    });
    root.querySelectorAll('[data-custom-note]').forEach(p => {
      const base = p.dataset.customNote || '';
      p.textContent = tc === 'on'
        ? `店長カスタム「あり」で記録中。${base}。設定と矛盾する色は出ないため「〜以上」は確定ですが、特定区間で上位色が出やすくなります（出現率は計算に入れません）`
        : tc === 'off'
          ? `店長カスタム「なし」で記録中。通常抽選のみで出現します（確定のカウントとしてのみ使用）`
          : `店長カスタム: ${base}。カスタムの有無に関わらず、設定と矛盾する色は出ないため出た色の「〜以上」はそのまま確定として使えます`;
    });

    // 一度やめて戻った（間に別の人が打った）なら、前任者の欄は自分以外が打った分の合計
    const rj = rejoinLines(m, s);
    setText('[data-prev-title]', rj.length ? '前任者＋間に打った人' : '前任者（打ち始め時）');
    $('[data-rejoins]').hidden = !rj.length;
    $('[data-rejoins]').innerHTML = rj.length ? `${rj.map(esc).join('<br>')}<br>上の数字は、前任者に間に打った人の分を足したものです（自分の分はそのまま）` : '';
    for (const f of FIELDS) setText(`[data-v="${f.key}"]`, fmtInt(s[f.key]));
    setText('[data-v="myG"]', fmtInt(myG));
    setText('[data-v="myAllG"]', fmtInt(J.myAllGames(s)));
    root.querySelectorAll('[data-v="atG"]').forEach(el => { el.textContent = fmtInt(J.myAtGames(s)); });
    const meas = J.measures(m, s);
    // 自分の確率 1/x。分母は自分の消化G（A タイプは項目の G数の欄のこともある）。
    // A タイプの示唆・数えるだけの項目は、per が "big"・"reg" なら自分の BIG・REG に対する割合。合算・まとめた行は measures のもの
    const rateText = (it, k) => {
      if (PER[it.per] && !it.perMul) { const own = meas.st.own[it.per]; return own > 0 ? fmtPct(k / own) : '—'; }
      if (it.group === 'sum' || it.group === 'rest') return fmtDen(meas.mine[it.id]);
      // 1回ごとにどれか1つの組の、出すだけの行は、組の分母の欄に対する %
      if (it.group === 'derived') { const g = s.counts[it.per] || 0; return g > 0 && k != null ? fmtPct(k / g) : '—'; }
      // 分けて数え合算も出す組の合算の行。項目は数えている区切りの分母の和に対する %、分母の合算は出さない
      if (it.group === 'total') { if (!it.per) return ''; const t = J.totalOf(m, it, s.counts); return t.g > 0 && t.k != null ? fmtPct(t.k / t.g) : '—'; }
      // per = "games" の組の ± で数える分母の欄は、自分の G数に対する 1/N（2026-10-17）
      if (it.group === 'games') return it.per === 'games' ? (myG > 0 && k > 0 ? fmtDen(myG / k) : '—') : '';
      // 勝利の見込みの組の役は、その役から見込む勝利（回数 × その役で勝利が決まる割合）
      if (it.win != null) return k != null ? fmtTimes(k * it.win / 100) : '—';
      if (it.group === 'hint' || it.group === 'tally') {
        if (it.perMul) { const g = J.gamesOf(it, s, m); return g > 0 && k > 0 ? fmtDen(g / k) : '—'; }
        if (shares.has(it.sec)) { const all = shareSum(it.sec); return all > 0 ? fmtPct((k || 0) / all) : '—'; }
        const c = counterOf(it);
        if (c) { const g = s.counts[c.id] || 0; return g > 0 && k != null ? fmtPct(k / g) : '—'; }
        // G数の欄のある組はその G数、per = "games" の組は自分の G数に対する 1/N（設定1 の値と見比べる）
        const t = items.find(x => x.sec === it.sec && x.group === 'games');
        const g = t ? s.counts[t.id] || 0 : it.per === 'games' ? myG : 0;
        return (t || it.per === 'games') && g > 0 && k > 0 ? fmtDen(g / k) : '—';
      }
      if (it.group !== 'bonus' && it.group !== 'role' && it.group !== 'unknown') return '—';
      const g = J.gamesOf(it, s, m);   // AT中の欄（of）は 自分の総G − 自分の通常G、perMul は 自分の BIG・REG × 倍率
      // ± で数える分母の欄（到達の回数など）に対する項目は %（0回も 0%）
      if (it.per && counterIds.has(it.per)) return g > 0 && k != null ? fmtPct(k / g) : '—';
      return g > 0 && k > 0 ? fmtDen(g / k) : '—';
    };
    for (const it of items) {
      const k = J.countOf(m, it, s.counts);
      setText(`[data-count="${it.id}"]`, it.group === 'games' ? fmtInt(k) : k == null ? '—' : String(k));
      setText(`[data-rate="${it.id}"]`, rateText(it, k));
    }
    // 勝利の見込みの組: 小役で見込む勝利（入った回数に対する％）と、小役以外の勝利（小役で勝てなかった分に対する％）
    for (const c of items.filter(x => x.group === 'games' && x.wins)) {
      const n = s.counts[c.id] || 0;
      const exp = winRoles(c).reduce((a, x) => a + (s.counts[x.id] || 0) * x.win / 100, 0);
      const k = J.countOf(m, items.find(x => x.id === c.wins), s.counts);
      const other = n > 0 && k != null ? k - exp : null;
      setText(`[data-win="${c.id}:role"]`, n > 0 ? fmtTimes(exp) : '—');
      setText(`[data-win-rate="${c.id}:role"]`, n > 0 ? fmtPct(exp / n) : '—');
      setText(`[data-win="${c.id}:other"]`, other == null ? '—' : fmtTimes(other));
      setText(`[data-win-rate="${c.id}:other"]`, other != null && n - exp > 0 ? fmtPct(Math.max(0, other) / (n - exp)) : '—');
    }
    // 後から内訳が分かる組で、見られる種別が全部分かれば合算は種別の和（±を隠し、押しても直せない）
    for (const sp of J.splits(m)) {
      root.querySelector(`[data-counter="${sp.sum.id}"]`)?.classList.toggle('fixed', !J.splitState(sp, s.counts).open);
    }
    sections.forEach((sec, k) => setText(`[data-fold-sum="${k}"]`,
      `計${sec.items.filter(it => it.group === 'bonus' || it.group === 'unknown').reduce((a, it) => a + (s.counts[it.id] || 0), 0)}回`));
    sections.forEach((sec, k) => { if (shares.has(sec.items[0].sec)) setText(`[data-share-sum="${k}"]`, String(shareSum(sec.items[0].sec))); });
    sections.forEach((sec, k) => {
      const it = sec.items.find(x => x.perMul);
      if (it) setText(`[data-auto-g="${k}"]`, fmtInt(J.gamesOf(it, s, m)));
    });

    // シナリオ判別に入れたものの要素の行・上の欄のボタン・枠は、設定の確からしさ（自分）で重み付けしたシナリオの確からしさを出す
    const ws = m.scenario ? pm ?? J.posterior(m, s, false) : null;
    fillTables(root, m, s, meas, ws);

    // シナリオ判別（機種ファイルの [scenario] がある機種だけ。scenario.js。選ばれやすさが設定ごとに違う機種は、入れたものが
    // 設定の確からしさにも入る）。上の欄のボタンには次の回の成功期待度を出し、中身は押すと下から出す枠
    if (m.scenario) {
      const sc = SC.summary(m, s, ws);
      setText('[data-sc-sum]', sc.v);
      setText('[data-sc-sum-p]', sc.sub);
    }
    // モード判別（[mode] のある機種だけ。mode.js）。ボタンには次に当たりうるG数と、いちばん深いG数
    if (m.mode) {
      const md = MD.summary(m, s);
      setText('[data-md-sum]', md.v);
      setText('[data-md-sum-p]', md.sub);
    }

    $('[data-place]').textContent = `${placeText(s)} · ${fmtTime(s.startedAt)}から`;
    $('[data-memo]').textContent = s.memo ? 'メモ（あり）' : 'メモを書く';
  }

  const save = () => {
    s.updatedAt = Date.now();
    recPut(s).catch(e => toast('保存できませんでした: ' + (e.message || e), { ms: 6000 }));
  };

  async function setField(key, v, empty) {
    if (START_OF[key]) {
      const old = s[key] || 0;
      if (empty || v < old) {
        // 打ち間違いで消化Gが減らないように（渡されたカウンターと同じ確認）。AT機の総G も同じ
        const useNew = await confirmDialog(`入力された値（${fmtInt(v)}）は、現在の値（${fmtInt(old)}）よりも小さいか未入力です。どちらを採用しますか？`, [
          { label: `新しい値（${fmtInt(v)}）を採用する`, value: true, kind: 'danger' },
          { label: `元の値（${fmtInt(old)}）を維持する`, value: false },
        ]);
        if (!useNew) return;
      }
      s[key] = v;
    } else {
      s[key] = v;
      // 総G は打ち始めG から始まる（AT機の総G も、その打ち始めから）
      const now = Object.keys(START_OF).find(k => START_OF[k] === key);
      if (now && (s[now] || 0) < v) s[now] = v;
    }
    save();
    update();
  }

  root.addEventListener('click', async e => {
    const t = e.target;
    let b;
    const g = t.closest('details[data-fold^="cnt:"]');
    if (g) lastCnt = g;
    if ((b = t.closest('[data-jump]'))) {
      jumpTo(b.dataset.jump);
    } else if (m.scenario && t.closest('[data-sc-open]')) {
      SC.openPanel(m, s, () => { save(); update(); }, () => J.posterior(m, s, false));
    } else if (m.mode && t.closest('[data-md-open]')) {
      MD.openPanel(m, s, () => { save(); update(); });
    } else if ((b = t.closest('[data-inc]')) || (b = t.closest('[data-dec]'))) {
      // 「—」から＋で step（数え始め）。「—」は−で変えない
      const id = b.dataset.inc || b.dataset.dec;
      const step = Number(b.dataset.step) || 1;
      const cur = Number.isFinite(s.counts[id]) ? s.counts[id] : null;
      if (b.dataset.dec && cur == null) return;
      s.counts[id] = Math.max(0, (cur ?? 0) + (b.dataset.inc ? step : -step));
      countFrom(id);
      save();
      update();
    } else if ((b = t.closest('[data-edit-count]'))) {
      // 小役・合算はテンキーで 0 も入れられ（数えて0回）、C で消して決定すると「—」（数えていない）に戻る
      if (b.closest('.counter.fixed')) return;   // 種別の和になった合算
      const id = b.dataset.editCount;
      const opt = J.optional(items.find(it => it.id === id) || {});
      const cur = Number.isFinite(s.counts[id]) ? s.counts[id] : null;
      const r = await openNumpad({ title: J.itemLabel(m, id), value: opt ? cur : cur ?? 0, emptyText: opt ? '—' : null });
      if (!r) return;
      if (opt && r.empty) delete s.counts[id];
      else s.counts[id] = Math.max(0, r.value);
      countFrom(id);
      save();
      update();
    } else if ((b = t.closest('[data-edit]'))) {
      const start = FIELDS.findIndex(f => f.key === b.dataset.edit);
      await editChain(FIELDS.map(f => ({ title: f.title, get: () => s[f.key] || 0, set: (v, empty) => setField(f.key, Math.max(0, v), empty) })), start);
    } else if ((b = t.closest('[data-unof]'))) {
      const off = b.dataset.unof === 'off';
      if (!!s.unofficialOff === off) return;
      if (off) s.unofficialOff = true;
      else delete s.unofficialOff;
      save();
      update();
    } else if ((b = t.closest('[data-custom]'))) {
      const v = b.dataset.custom;
      if ((s.trophyCustom || '') === v) return;
      if (v) s.trophyCustom = v;
      else delete s.trophyCustom;
      save();
      update();
    } else if (t.closest('[data-top]')) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (t.closest('[data-place]')) {
      const p = await askPlace({ title: '店舗と台番号', store: s.store, num: s.num, okLabel: '変える' });
      if (p) { s.store = p.store; s.num = p.num; save(); update(); }
    } else if (t.closest('[data-rejoin]')) {
      if (await rejoinSession(m, s)) update();
    } else if (t.closest('[data-memo]')) {
      editMemo(s, update);
    } else if (t.closest('[data-share-out]')) {
      shareSheet(s);
    } else if (t.closest('[data-end]')) {
      await finishSession(s);
      navigate('#/records/' + encodeURIComponent(s.id));
    } else if (t.closest('[data-new]')) {
      const ok = await confirmDialog('今の判別を終了して記録に入れ、新しく始めますか？', [
        { label: '終了して新しく始める', value: true, kind: 'accent' },
        { label: 'やめる', value: false },
      ]);
      if (!ok) return;
      await finishSession(s);
      navigate('#/judge/pick');
    }
  });

  update();
}
