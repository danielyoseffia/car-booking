// ===== שיריון הרכב: השרת (Google Apps Script) =====
// הדף עצמו מאוחסן ב-GitHub Pages ונטען מהר; הקובץ הזה שומר את הנתונים ושולח התראות.
// (הוא גם מגיש עותק של הדף, כך שהקישור הישן של Google ממשיך לעבוד.)
//
// התקנה ראשונה:
// 1. מוחקים את כל מה שיש בעורך ומדביקים את הקובץ הזה במקומו. שומרים (Ctrl+S).
// 2. למעלה, ליד הכפתור Run (הפעלה), בוחרים setup ולוחצים Run, ומאשרים את ההרשאות.
// 3. Deploy → New deployment → ⚙ → Web app
//    Execute as: Me   |   Who has access: Anyone   →   Deploy
// עדכון קוד בעתיד: מדביקים, שומרים, מריצים setup,
// ואז Deploy → Manage deployments → ✏ → Version: New version → Deploy (הקישור נשאר אותו קישור).

const TZ = 'Asia/Jerusalem';          // אזור הזמן של השיריונים
const REMIND_MIN = 60;                // כמה דקות לפני השיריון נשלחת תזכורת

// מפעיל את התזכורות (בודק כל 15 דקות) ומאשר שליחת מיילים, וואטסאפ וטלגרם. מריצים מהעורך.
function setup() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'remind')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('remind').timeBased().everyMinutes(15).create();
  UrlFetchApp.getRequest('https://api.telegram.org/');
  console.log('ההתראות הופעלו. אפשר לשלוח עוד ' + MailApp.getRemainingDailyQuota() + ' מיילים היום.');
}

const store = () => PropertiesService.getScriptProperties();
const KINDS = ['b', 'n'];
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const WEEK = 7 * 864e5;

function doGet(e) {
  if (e && e.parameter && e.parameter.api) return json_({ ok: getAll() });
  // הנתונים נשלחים יחד עם הדף, כדי שלא תהיה פנייה נוספת לשרת בפתיחה
  let data = null;
  try { data = getAll(); } catch (e) { console.error(e); }
  const init = data ? '<script>window.__INIT=' + JSON.stringify(data).replace(/</g, '\\u003c') + ';</script>' : '';
  return HtmlService.createHtmlOutput(PAGE.replace('<!--INIT-->', init))
    .setTitle('שיריון הרכב')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ---------- גישה מהדף שמאוחסן ב-GitHub ----------
// הדף שולח {fn, args}; רק הפעולות ברשימה הזו מותרות.
const API = { getAll, hello, put, del, setPeople, setNotify, tgSetToken, tgCheck };

function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents);
    const fn = API[req.fn];
    if (!fn) throw new Error('unknown action');
    out = { ok: fn.apply(null, Array.isArray(req.args) ? req.args : []) };
  } catch (err) {
    out = { error: String((err && err.message) || err) };
  }
  return json_(out);
}

const json_ = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

// הדף מודיע מאיפה הוא נפתח, כדי שהקישור בהתראות יוביל אליו
function hello(site) {
  site = String(site || '');
  if (/^https:\/\/[\w-]+\.github\.io\/[^\s<>"']{0,300}$/.test(site) && store().getProperty('site') !== site)
    store().setProperty('site', site);
  return getAll();
}

// ---------- נתונים ----------
function read_(key, def) {
  try { const v = store().getProperty(key); return v ? JSON.parse(v) : def; } catch (e) { return def; }
}

function appUrl_() {
  const site = store().getProperty('site');
  if (site) return site;
  const c = CacheService.getScriptCache();
  let u = c.get('url');
  if (u === null) {
    try { u = ScriptApp.getService().getUrl() || ''; } catch (e) { u = ''; }
    c.put('url', u, 21600);
  }
  return u;
}

function getAll() {
  const all = store().getProperties(), d = { b: [], n: [], p: [], notify: {}, url: appUrl_(), tg: { bot: '', codes: {} } };
  for (const k in all) {
    if (k === 'people') d.p = JSON.parse(all[k]);
    else if (k === 'notify') {
      const nt = JSON.parse(all[k]);
      for (const n in nt) d.notify[n] = {
        email: mask_(nt[n].email),
        wa: nt[n].phone && nt[n].key ? '•••' + nt[n].phone.slice(-4) : '',
        tg: !!nt[n].tg, all: !!nt[n].all, remind: !!nt[n].remind
      };
    }
    else if (KINDS.includes(k[0]) && k[1] === ':') d[k[0]].push(JSON.parse(all[k]));
  }
  d.url = all.site || d.url;
  const t = tg_();
  if (t.token) { d.tg.bot = t.bot; d.p.forEach(n => { d.tg.codes[n] = tgCode_(t.token, n); }); }
  return d;
}

function put(kind, item, actor) {
  if (!KINDS.includes(kind) || !/^[a-z0-9]{1,40}$/.test(String(item.id))) throw new Error('bad item');
  const json = JSON.stringify(item);
  if (json.length > 2000) throw new Error('too long');
  const key = kind + ':' + item.id, before = read_(key, null);
  store().setProperty(key, json);
  tell_(kind, before, item, actor);
  return getAll();
}

function del(kind, id, actor) {
  if (!KINDS.includes(kind)) throw new Error('bad kind');
  const key = kind + ':' + id, before = read_(key, null);
  store().deleteProperty(key);
  if (before) tell_(kind, before, null, actor);
  return getAll();
}

function setPeople(names, renames) {
  const nt = read_('notify', {});
  store().setProperty('people', JSON.stringify(names.slice(0, 10)));
  const d = getAll();
  for (const [from, to] of renames || []) {
    for (const b of d.b) if (b.driver === from) { b.driver = to; store().setProperty('b:' + b.id, JSON.stringify(b)); }
    if (nt[from]) { nt[to] = nt[from]; delete nt[from]; }
  }
  store().setProperty('notify', JSON.stringify(nt));
  return getAll();
}

function setNotify(list) {
  const nt = read_('notify', {}), people = read_('people', []);
  for (const x of list || []) {
    const name = String(x.name);
    if (!people.includes(name)) continue;
    const cur = nt[name] || {};
    if (typeof x.email === 'string') {
      const e = x.email.trim();
      if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('bad email');
      cur.email = e;
    }
    let newWa = false;
    if (typeof x.phone === 'string' && typeof x.key === 'string') {
      const phone = phone_(x.phone), key = x.key.trim();
      if (x.phone.trim() && (!phone || !/^[A-Za-z0-9]{3,40}$/.test(key))) throw new Error('bad whatsapp');
      newWa = !!phone && (phone !== cur.phone || key !== cur.key);
      cur.phone = phone; cur.key = phone ? key : '';
    }
    if (x.tg === '') cur.tg = '';
    cur.all = !!x.all;
    cur.remind = !!x.remind;
    if (cur.email || cur.key || cur.tg) nt[name] = cur; else delete nt[name];
    if (newWa) wa_(cur, 'שיריון הרכב: ההתראות בוואטסאפ פועלות אצלך.', []);
  }
  store().setProperty('notify', JSON.stringify(nt));
  return getAll();
}

// ---------- התראות ----------
function tell_(kind, before, after, actor) {
  try {
    const nt = read_('notify', {}), all = getAll().b;
    for (const name in nt) {
      const r = nt[name];
      if (!(r.email || r.key || r.tg) || name === actor) continue;
      let subject, lines = [];
      if (kind === 'n') {
        if (!after || !r.all) continue;
        subject = 'פתק חדש על הרכב';
        lines = [after.text, after.who ? 'מאת ' + after.who : ''];
      } else {
        const b = after || before;
        const mine = b.driver === name || (before && before.driver === name);
        const clash = after && overlaps_(after, name, all);
        if (!r.all && !mine && !clash) continue;
        if (!before) subject = 'שיריון חדש: ' + b.driver + ', ' + desc_(b);
        else if (!after) subject = 'שיריון בוטל: ' + b.driver + ', ' + desc_(b);
        else {
          subject = 'שיריון עודכן: ' + b.driver + ', ' + desc_(b);
          lines.push('לפני השינוי: ' + before.driver + ', ' + desc_(before));
        }
        if (clash) subject = 'חפיפה עם השיריון שלך! ' + subject;
        if (after && after.note) lines.push(after.note);
        if (actor && actor !== b.driver) lines.push('השינוי נעשה על ידי ' + actor);
      }
      notify_(r, subject, lines);
    }
  } catch (e) { console.error(e); }
}

// רץ אוטומטית כל 15 דקות (אחרי setup) ושולח תזכורת לפני כל שיריון.
function remind() {
  try { tgPoll_(); } catch (e) { console.error(e); }
  const now = Date.now(), nt = read_('notify', {}), cache = CacheService.getScriptCache();
  for (const b of getAll().b) {
    const r = nt[b.driver];
    if (!r || !(r.email || r.key || r.tg) || !r.remind) continue;
    for (const [s] of occ_(b, now, now + (REMIND_MIN + 5) * 60000)) {
      if (s < now) continue;
      const key = 'r' + b.id + s;
      if (cache.get(key)) continue;
      cache.put(key, '1', 21600);
      const hm = Utilities.formatDate(new Date(s), TZ, 'HH:mm');
      notify_(r, 'תזכורת: הרכב שלך היום ב-' + hm, [desc_(b), b.note || '']);
    }
  }
}

// שולח לאדם אחד: מייל, טלגרם ו/או וואטסאפ, לפי מה שהגדיר
function notify_(r, subject, lines) {
  if (r.email) try { mail_(r.email, subject, lines); } catch (e) { console.error(e); }
  if (r.tg) tgSend_(r.tg, subject, lines);
  if (r.phone && r.key) wa_(r, subject, lines);
}

// ---------- טלגרם (בוט פרטי שיוצרים דרך BotFather) ----------
const tg_ = () => read_('tg', {});

// קוד חיבור קבוע לכל אדם, נגזר מהטוקן של הבוט
function tgCode_(token, name) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token + '|' + name, Utilities.Charset.UTF_8)
    .slice(0, 9).map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
}

function tgApi_(token, method, payload) {
  try {
    const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(payload || {}), muteHttpExceptions: true });
    return JSON.parse(res.getContentText());
  } catch (e) { console.error(e); return { ok: false }; }
}

function tgSend_(chat, subject, lines) {
  const t = tg_(), url = appUrl_();
  if (!t.token) return;
  const text = [subject].concat(lines.filter(String), url ? ['ללוח הרכב: ' + url] : []).join('\n');
  tgApi_(t.token, 'sendMessage', { chat_id: chat, text: text, disable_web_page_preview: true });
}

// שמירת הטוקן מ-BotFather (ריק = ניתוק הבוט)
function tgSetToken(token) {
  token = String(token || '').trim();
  if (!token) { store().deleteProperty('tg'); return getAll(); }
  if (!/^\d+:[\w-]{20,}$/.test(token)) throw new Error('bad token');
  const me = tgApi_(token, 'getMe');
  if (!me.ok) throw new Error('bad token');
  store().setProperty('tg', JSON.stringify({ token: token, bot: me.result.username }));
  store().deleteProperty('tgoff');
  return getAll();
}

// בודק מי לחץ Start בבוט, ומחבר אותו לפי קוד החיבור שלו
function tgCheck() { tgPoll_(); return getAll(); }

function tgPoll_() {
  const t = tg_();
  if (!t.token) return;
  const off = Number(store().getProperty('tgoff') || 0);
  const r = tgApi_(t.token, 'getUpdates', { offset: off, timeout: 0, allowed_updates: ['message'] });
  if (!r.ok || !r.result || !r.result.length) return;
  const nt = read_('notify', {}), people = read_('people', []);
  let changed = false;
  for (const u of r.result) {
    const m = u.message;
    if (!m || !m.text) continue;
    const code = (m.text.match(/^\/start\s+(\S+)/) || [])[1];
    const name = code && people.find(n => tgCode_(t.token, n) === code);
    if (name) {
      const cur = nt[name] || { all: true, remind: true };
      cur.tg = String(m.chat.id);
      nt[name] = cur;
      changed = true;
      tgApi_(t.token, 'sendMessage', { chat_id: m.chat.id, text: 'מחובר! ' + name + ', ההתראות משיריון הרכב יגיעו לכאן.' });
    } else {
      tgApi_(t.token, 'sendMessage', { chat_id: m.chat.id, text: 'כדי להתחבר, לוחצים על "חיבור לטלגרם" בתוך אפליקציית שיריון הרכב (בכפתור התראות).' });
    }
  }
  if (changed) store().setProperty('notify', JSON.stringify(nt));
  store().setProperty('tgoff', String(r.result[r.result.length - 1].update_id + 1));
}

function mail_(to, subject, lines) {
  const url = appUrl_();
  const html = '<div dir="rtl" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5">' +
    '<p style="font-size:18px"><b>' + esc_(subject) + '</b></p>' +
    lines.filter(String).map(l => '<p>' + esc_(l) + '</p>').join('') +
    (url ? '<p><a href="' + esc_(url) + '">לפתיחת לוח הרכב</a></p>' : '') + '</div>';
  MailApp.sendEmail({ to: to, subject: subject, htmlBody: html, name: 'שיריון הרכב' });
}

// וואטסאפ דרך CallMeBot (שירות חינמי לשימוש אישי, callmebot.com)
function wa_(r, subject, lines) {
  try {
    const url = appUrl_();
    const text = [subject].concat(lines.filter(String), url ? ['ללוח הרכב: ' + url] : []).join('\n');
    UrlFetchApp.fetch('https://api.callmebot.com/whatsapp.php?phone=' + encodeURIComponent(r.phone) +
      '&text=' + encodeURIComponent(text) + '&apikey=' + encodeURIComponent(r.key), { muteHttpExceptions: true });
  } catch (e) { console.error(e); }
}

// 050-1234567 → +972501234567
function phone_(p) {
  let d = String(p || '').replace(/[^\d+]/g, '');
  if (d.startsWith('00')) d = '+' + d.slice(2);
  else if (d.startsWith('0')) d = '+972' + d.slice(1);
  else if (!d.startsWith('+') && d) d = '+' + d;
  return /^\+\d{9,15}$/.test(d) ? d : '';
}

// ---------- עזרי זמן ----------
const ms_ = s => Utilities.parseDate(s, TZ, "yyyy-MM-dd'T'HH:mm").getTime();
function addDays_(s, n) {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return Utilities.formatDate(new Date(Date.UTC(y, m - 1, d + n)), 'UTC', 'yyyy-MM-dd') + s.slice(10);
}
const dow_ = d => new Date(d.slice(0, 10) + 'T00:00:00Z').getUTCDay();
const dm_ = d => Number(d.slice(8, 10)) + '.' + Number(d.slice(5, 7));

// כל המופעים של שיריון בטווח זמן (גם שיריון שבועי חוזר)
function occ_(b, from, to) {
  const out = [], weekly = b.rep === 'weekly';
  const k0 = weekly ? Math.max(0, Math.floor((from - ms_(b.e)) / WEEK)) : 0;
  for (let k = k0; k < (weekly ? k0 + 60 : 1); k++) {
    const sd = addDays_(b.s, 7 * k);
    if (weekly && b.until && sd.slice(0, 10) > b.until) break;
    const s = ms_(sd), e = ms_(addDays_(b.e, 7 * k));
    if (s >= to) break;
    if (e > from) out.push([s, e]);
  }
  return out;
}

function overlaps_(a, name, all) {
  const from = ms_(a.s), to = a.rep === 'weekly' ? from + 26 * WEEK : ms_(a.e);
  const mine = occ_(a, from, to);
  return all.some(o => o.driver === name && o.id !== a.id &&
    occ_(o, from, to + WEEK).some(([s, e]) => mine.some(([ms, me]) => s < me && e > ms)));
}

function desc_(b) {
  const sd = b.s.slice(0, 10), ed = b.e.slice(0, 10);
  const day = b.rep === 'weekly' ? 'כל יום ' + DAYS[dow_(sd)] + ' (החל מ-' + dm_(sd) + ')' : 'יום ' + DAYS[dow_(sd)] + ' ' + dm_(sd);
  return day + ', ⁦' + b.s.slice(11, 16) + '–' + (ed !== sd ? dm_(ed) + ' ' : '') + b.e.slice(11, 16) + '⁩';
}

const esc_ = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mask_ = e => e ? e.replace(/^(.{1,2})[^@]*(@.*)$/, '$1•••$2') : '';

// ===== הדף עצמו (אין צורך לגעת) =====
const PAGE = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#1450a3">
<meta name="apple-mobile-web-app-title" content="שיריון הרכב">
<link rel="icon" type="image/png" href="icon.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<title>שיריון הרכב</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;700;800&family=Assistant:wght@400;600;700&display=swap" media="print" onload="this.media='all'">
<style>
/* VOICE: practical family tool, calm and quick to read, like a road sign
   IDEA: an Israeli road-sign board crossed with a garage booking sheet
   PICTURE: the week board itself, each driver a coloured lane bar; a small car on the sign
   COLOUR and TYPE: sign blue field, white board, brake-light red for "taken"; Rubik + Assistant
   LAYOUT: blue sign band with live status, week board, then upcoming list and car notes side by side */
:root{color-scheme:light dark;--bg:light-dark(#eef1f5,#0c1420);--card:light-dark(#fff,#142033);--ink:light-dark(#0f1b2d,#e8eef7);--mut:light-dark(#5b6878,#93a3b8);--line:light-dark(#dfe4ea,#24324a);--sign:light-dark(#1450a3,#0f3d80);--red:#e0443a;--soft:light-dark(#f6f8fb,#101b2b)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Assistant,"Segoe UI",Arial,sans-serif;overflow-x:clip}
h1,h2,h3,.big{font-family:Rubik,Assistant,sans-serif;margin:0;line-height:1.1;text-wrap:balance}
button,input{font:inherit;color:inherit}
button{cursor:pointer}
:focus-visible{outline:3px solid #ffb703;outline-offset:2px}
.band{padding:clamp(22px,4vw,48px) max(5vw,16px)}
.wrap{max-width:1240px;margin:0 auto}
header{background:var(--sign);color:#fff}
header .wrap{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:20px 32px;align-items:center}
.k{font:500 15px Rubik,sans-serif;opacity:.85;margin-bottom:6px;display:flex;gap:8px;align-items:center}
.dot{width:12px;height:12px;border-radius:50%;background:#6ee7a8;box-shadow:0 0 0 4px #ffffff30}
.busy .dot{background:var(--red)}
.big{font-size:clamp(30px,5vw,48px);font-weight:800}
.sub{margin-top:8px;font-size:17px;opacity:.92}
.sub b{font-weight:700}
.cta{margin-top:18px;display:flex;gap:10px;flex-wrap:wrap}
.btn{min-height:44px;padding:0 20px;border-radius:10px;border:0;font-weight:700;font-family:Rubik,sans-serif;font-size:16px}
.btn.w{background:#fff;color:#1450a3}
.btn.o{background:transparent;color:#fff;border:1.5px solid #ffffffaa}
.btn.p{background:var(--sign);color:#fff}
.btn.g{background:transparent;border:1.5px solid var(--line)}
.btn.r{background:transparent;color:var(--red);border:1.5px solid currentColor}
.btn.warn{background:var(--red);color:#fff}
.car{width:min(260px,38vw);height:auto;display:block}
.msg{max-width:1240px;margin:0 auto 14px;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;font-size:15px;color:var(--mut)}
.msg:empty{display:none}
.linkf,.share{color:var(--ink)}.linkf p{margin:6px 0}
#sharet{overflow-wrap:anywhere;font-size:14px;margin:6px 0;color:var(--mut)}
.board{background:var(--card);border-radius:16px;padding:18px clamp(12px,2vw,24px) 14px;box-shadow:0 1px 0 var(--line),0 10px 30px #0f1b2d10}
.bh{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.bh h2{font-size:22px;margin-inline-end:auto}
.nav{display:flex;gap:6px}
.ib{min-width:44px;min-height:44px;border-radius:10px;border:1.5px solid var(--line);background:var(--card);font-weight:700}
.grid{display:grid;grid-template-columns:76px minmax(0,1fr);row-gap:6px}
.ruler{position:relative;height:20px;font-size:13px;color:var(--mut)}
.ruler span{position:absolute;transform:translateX(50%);white-space:nowrap}
.dl{display:flex;flex-direction:column;justify-content:center;font-size:13px;color:var(--mut);line-height:1.2}
.dl b{font:600 15px Rubik,sans-serif;color:var(--ink)}
.today .dl b{color:var(--sign)}
.trk{position:relative;height:50px;border-radius:8px;background:var(--soft) repeating-linear-gradient(to left,transparent 0 calc(12.5% - 1px),var(--line) calc(12.5% - 1px) 12.5%);cursor:copy}
.today .trk{box-shadow:inset 0 0 0 2px light-dark(#1450a355,#6ea0ff66)}
.bar{position:absolute;top:5px;bottom:5px;border:0;border-radius:7px;background:var(--c);color:#fff;padding:2px 8px;text-align:start;overflow:hidden;display:flex;flex-direction:column;justify-content:center;line-height:1.15;box-shadow:0 2px 0 #0002;min-width:6px}
.bar b{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar span{font-size:12px;opacity:.9;white-space:nowrap}
.now{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--red);border-radius:2px;pointer-events:none}
.now::before{content:"";position:absolute;top:-3px;inset-inline-start:-4px;width:10px;height:10px;border-radius:50%;background:var(--red)}
.hint{font-size:13px;color:var(--mut);margin-top:10px}
.lg{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;margin:0 0 14px;font-size:15px}
.lg span{display:flex;gap:8px;align-items:center}
.lg i{width:14px;height:14px;border-radius:4px;background:var(--c)}
.lg em{font-style:normal;color:var(--mut);font-size:14px}
.lg .edit{margin-inline-start:auto}
.setup{background:light-dark(#e7effb,#14284a);border-radius:12px;padding:14px 16px;margin-bottom:14px}
.setup p{margin:0 0 8px;font-weight:600}
.pp{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:8px}
.pp input{border-inline-start:6px solid var(--c)!important}
@media(max-width:600px){.pp{grid-template-columns:minmax(0,1fr)}}
.cols{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:24px;max-width:1240px;margin:0 auto}
.panel{background:var(--card);border-radius:16px;padding:18px clamp(14px,2vw,24px)}
.panel h2{font-size:20px;margin-bottom:12px}
ul{list-style:none;margin:0;padding:0}
.up li{display:grid;grid-template-columns:86px minmax(0,1fr) auto;gap:12px;align-items:center;padding:10px 0;border-top:1px solid var(--line)}
.up li:first-child{border-top:0}
.when{font:600 15px Rubik,sans-serif;line-height:1.2}
.when small{display:block;font:400 13px Assistant,sans-serif;color:var(--mut)}
.who{display:flex;gap:8px;align-items:center;font-weight:700}
.who i{width:12px;height:12px;border-radius:4px;background:var(--c);flex:none}
.det{font-size:14px;color:var(--mut)}
.tag{font-size:12px;border:1px solid var(--line);border-radius:6px;padding:0 6px;margin-inline-start:6px;font-weight:600;color:var(--mut)}
.edit{min-height:40px;padding:0 12px;border-radius:8px;border:1.5px solid var(--line);background:none;font-size:14px}
.empty{color:var(--mut);padding:8px 0}
.nf{display:flex;gap:8px;margin-bottom:12px}
input[type=text],input[type=email],input[type=tel],input[type=url],input[type=date],input[type=time]{width:100%;min-height:44px;font-size:16px;border:1.5px solid var(--line);border-radius:10px;padding:6px 12px;background:var(--soft)}
.notes li{position:relative;background:light-dark(#fff8d6,#2a2612);border-radius:10px;padding:10px 14px 10px 44px;margin-bottom:8px}
.notes p{margin:0}
.notes small{color:var(--mut);font-size:13px}
.x{position:absolute;inset-inline-end:4px;top:4px;width:36px;height:36px;border:0;background:none;color:var(--mut);font-size:20px;border-radius:8px}
dialog{border:0;border-radius:16px;padding:0;width:min(520px,94vw);background:var(--card);color:var(--ink);box-shadow:0 30px 80px #0006}
dialog::backdrop{background:#0b1422aa}
form{padding:22px}
form h3{font-size:24px;margin-bottom:14px}
label{display:block;font-weight:600;font-size:15px;margin:12px 0 4px}
.two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.chip{min-height:36px;border-radius:18px;border:1.5px solid var(--c);background:none;padding:0 12px;font-weight:600;font-size:14px}
.chip.on{background:var(--c);color:#fff}
.chk{display:flex;gap:10px;align-items:center;margin-top:14px;font-weight:600}
.chk input{width:22px;height:22px}
.err{color:var(--red);font-weight:600;font-size:15px;margin-top:12px}
.err:empty{display:none}
.conf{margin-top:12px;background:light-dark(#fdecea,#3a1714);border-radius:10px;padding:10px 12px;font-size:15px}
.conf:empty{display:none}
.nr{border:1.5px solid var(--line);border-inline-start:6px solid var(--c);border-radius:10px;padding:6px 12px 10px;margin:14px 0 0}
.nr legend{font:600 16px Rubik,sans-serif;padding:0 6px}
.nr .chk{margin-top:8px;font-weight:400}
.lnk{background:none;border:0;color:var(--sign);text-decoration:underline;min-height:36px;padding:0;font-size:14px}
.det.pad{margin:0 0 4px}
.acts{display:flex;gap:8px;margin-top:18px;flex-wrap:wrap}
.acts .sp{margin-inline-end:auto}
.toast{position:fixed;inset-inline:0;bottom:18px;margin:auto;width:max-content;max-width:92vw;background:#0f1b2d;color:#fff;border-radius:12px;padding:10px 14px;display:flex;flex-wrap:wrap;justify-content:center;gap:6px 14px;align-items:center;box-shadow:0 10px 30px #0005;transition:transform .25s,opacity .25s}
.toast[hidden]{display:flex;opacity:0;transform:translateY(30px);pointer-events:none}
.toast button{background:none;border:0;color:#9cc2ff;font-weight:700;min-height:36px}
.toast a{color:#7ee2a8;font-weight:700;text-decoration:none;min-height:36px;display:flex;align-items:center}
.toast a[hidden]{display:none}
.help{margin:10px 0 0;background:var(--soft);border-radius:10px;padding:6px 12px;font-size:15px}
.help summary{cursor:pointer;font-weight:600;min-height:36px;display:flex;align-items:center}
.help ol{padding-inline-start:20px;margin:6px 0}
.help p{margin:6px 0;color:var(--mut);font-size:14px}
label.sm{font-size:14px;margin:10px 0 4px}
[dir=ltr]{unicode-bidi:isolate}
.tgbox{background:light-dark(#e8f4fd,#10283d);border-radius:12px;padding:10px 14px;margin:12px 0 4px}
.tgbox p{margin:4px 0}
.tgbox .help{background:var(--card)}
.tgl{display:inline-flex;align-items:center;text-decoration:none;margin-top:4px;font-size:15px}
.tgs{font-weight:600;color:#0f8a6a;margin:8px 0 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.nr details{margin-top:8px}.nr summary{cursor:pointer;color:var(--mut);font-size:14px;min-height:36px;display:flex;align-items:center}
@media(prefers-reduced-motion:reduce){.toast{transition:none}}
@media(max-width:860px){.cols{grid-template-columns:minmax(0,1fr)}}
@media(max-width:600px){header .wrap{grid-template-columns:minmax(0,1fr)}.car{display:none}.grid{grid-template-columns:52px minmax(0,1fr)}.bar span{display:none}.up li{grid-template-columns:70px minmax(0,1fr) auto}}
</style>
</head>
<body>
<header class="band" id="hd">
  <div class="wrap">
    <div>
      <div class="k"><span class="dot"></span><span id="kl">שיריון הרכב</span></div>
      <div class="big" id="st">טוען…</div>
      <div class="sub" id="ss">&nbsp;</div>
      <div class="cta"><button class="btn w" id="add">לשריין את הרכב</button><button class="btn o" id="nbtn">התראות</button></div>
    </div>
    <svg class="car" viewBox="0 0 260 120" aria-hidden="true">
      <defs><linearGradient id="bd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#cfdcef"/></linearGradient></defs>
      <rect x="0" y="104" width="260" height="6" rx="3" fill="#ffffff30"/>
      <g fill="#fff"><rect x="20" y="105" width="34" height="4" rx="2"/><rect x="110" y="105" width="34" height="4" rx="2"/><rect x="200" y="105" width="34" height="4" rx="2"/></g>
      <ellipse cx="130" cy="100" rx="112" ry="7" fill="#0003"/>
      <path d="M22 80 Q20 62 40 58 L78 52 Q96 26 124 22 L178 22 Q204 24 222 50 L236 56 Q246 60 244 78 L242 88 Q240 92 234 92 L28 92 Q22 92 22 86Z" fill="url(#bd)"/>
      <path d="M88 52 Q102 32 124 30 L148 30 L148 52Z" fill="#1d3c66"/>
      <path d="M156 30 L178 30 Q198 32 212 52 L156 52Z" fill="#1d3c66"/>
      <rect x="24" y="64" width="16" height="7" rx="3" fill="#ffd166"/>
      <rect x="232" y="64" width="10" height="9" rx="3" fill="#e0443a"/>
      <line x1="152" y1="56" x2="152" y2="88" stroke="#9fb3cf" stroke-width="2"/>
      <g><circle cx="68" cy="92" r="17" fill="#13243b"/><circle cx="68" cy="92" r="7" fill="#c9d4e3"/><circle cx="196" cy="92" r="17" fill="#13243b"/><circle cx="196" cy="92" r="7" fill="#c9d4e3"/></g>
    </svg>
  </div>
</header>

<main class="band">
  <div class="msg" id="msg"></div>
  <form class="msg linkf" id="linkf" hidden>
    <b>חיבור לשרת (פעם אחת)</b>
    <p>פותחים את הקישור הישן של האפליקציה, זה שמתחיל ב-script.google.com, מעתיקים אותו מלא ומדביקים כאן:</p>
    <div class="nf"><input type="url" id="linku" dir="ltr" autocomplete="off" placeholder="https://script.google.com/macros/s/…/exec" aria-label="הקישור של Google"><button class="btn p">חיבור</button></div>
    <div class="err" id="linke"></div>
  </form>
  <div class="msg share" id="sharel" hidden><b>מחובר!</b> זה הקישור החדש לשלוח למשפחה:
    <div id="sharet" dir="ltr"></div>
    <div class="acts"><button class="btn p" id="sharec" type="button">העתקת הקישור</button><button class="btn g" id="sharex" type="button">סגירה</button></div>
  </div>
  <section class="board wrap" aria-labelledby="bt">
    <div class="bh">
      <h2 id="bt">השבוע של הרכב</h2>
      <span id="wkl" class="det"></span>
      <div class="nav">
        <button class="ib" id="prev" aria-label="שבוע קודם">›</button>
        <button class="btn g" id="tdy">היום</button>
        <button class="ib" id="next" aria-label="שבוע הבא">‹</button>
      </div>
    </div>
    <div id="setup"></div><div class="lg" id="lg"></div><div class="grid" id="grid"></div>
    <div class="hint">לחיצה על שעה פנויה בלוח פותחת שיריון חדש. לחיצה על פס פותחת אותו לעריכה.</div>
  </section>

  <div class="cols" style="margin-top:24px">
    <section class="panel"><h2>השיריונים הקרובים</h2><ul class="up" id="up"></ul></section>
    <section class="panel">
      <h2>פתקים על הרכב</h2>
      <form class="nf" id="nf" style="padding:0"><input type="text" id="nt" placeholder="למשל: חונה בחניון, קומה ‎-2" maxlength="200" aria-label="פתק חדש"><button class="btn p">הוספה</button></form>
      <ul class="notes" id="notes"></ul>
    </section>
  </div>
</main>

<dialog id="dlg">
  <form id="fm" novalidate>
    <h3 id="ft">שיריון חדש</h3>
    <label for="fdr">מי לוקח את הרכב?</label>
    <input type="text" id="fdr" maxlength="40" autocomplete="off" placeholder="שם">
    <div class="chips" id="chips"></div>
    <div class="two"><div><label for="fsd">מתאריך</label><input type="date" id="fsd"></div><div><label for="fst">משעה</label><input type="time" id="fst" step="900"></div></div>
    <div class="two"><div><label for="fed">עד תאריך</label><input type="date" id="fed"></div><div><label for="fet">עד שעה</label><input type="time" id="fet" step="900"></div></div>
    <label for="fno">לאן / למה (לא חובה)</label>
    <input type="text" id="fno" maxlength="120" placeholder="למשל: חוג, קניות, נסיעה לסבתא">
    <label class="chk"><input type="checkbox" id="frep"> חוזר כל שבוע</label>
    <div id="unw" hidden><label for="fun">עד תאריך (ריק = בלי סוף)</label><input type="date" id="fun"></div>
    <div class="err" id="ferr"></div>
    <div class="conf" id="fconf"></div>
    <div class="acts">
      <button type="button" class="btn r" id="fdel" hidden>מחיקה</button>
      <span class="sp"></span>
      <button type="button" class="btn g" id="fcan">ביטול</button>
      <button type="submit" class="btn p" id="fsv">שמירה</button>
    </div>
  </form>
</dialog>

<dialog id="ndlg">
  <form id="nfm" novalidate>
    <h3>התראות</h3>
    <p class="det pad">הודעה כשמישהו משריין, משנה או מבטל, ותזכורת כשעה לפני שיריון שלך. אפשר במייל, בטלגרם או בשניהם. הכתובות לא מוצגות לאחרים בלוח.</p>
    <div class="tgbox" id="tgbox"></div>
    <label>מי משתמש במכשיר הזה?</label>
    <div class="chips" id="whoc"></div>
    <div id="nrows"></div>
    <details class="help"><summary>איך מקבלים קוד לוואטסאפ (CallMeBot)?</summary>
      <ol>
        <li>נכנסים לאתר <a href="https://www.callmebot.com/blog/free-api-whatsapp-messages/" target="_blank" rel="noopener">CallMeBot</a> ומעתיקים משם את מספר הטלפון של הבוט.</li>
        <li>שומרים את המספר באנשי הקשר בטלפון.</li>
        <li>שולחים אליו בוואטסאפ את ההודעה: <b dir="ltr">I allow callmebot to send me messages</b></li>
        <li>מגיעה תשובה עם קוד (apikey). כותבים כאן את מספר הטלפון ואת הקוד.</li>
      </ol>
      <p>כל אחד צריך קוד משלו, מהטלפון שלו. CallMeBot הוא שירות חינמי לשימוש אישי, ואינו שייך לוואטסאפ.</p>
    </details>
    <div class="err" id="nerr"></div>
    <div class="acts"><span class="sp"></span><button type="button" class="btn g" id="ncan">ביטול</button><button type="submit" class="btn p">שמירה</button></div>
  </form>
</dialog>

<div class="toast" id="toast" hidden role="status"><span id="tt"></span><a id="tw" hidden target="_blank" rel="noopener">שליחה בוואטסאפ</a><button id="tu" hidden>ביטול</button></div>

<!--INIT-->
<script>
{
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const dk=d=>\`\${d.getFullYear()}-\${pad(d.getMonth()+1)}-\${pad(d.getDate())}\`;
const tm=d=>\`\${pad(d.getHours())}:\${pad(d.getMinutes())}\`;
const P=s=>{const[a,b='00:00']=String(s).split('T');const[y,m,d]=a.split('-').map(Number);const[h,i]=b.split(':').map(Number);return new Date(y,m-1,d,h||0,i||0)};
const addD=(d,n)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x};
const sod=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate());
const sow=d=>addD(sod(d),-d.getDay());
const DAY=['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'];
const MAIN=['#1450a3','#e0443a','#0f8a6a'],PAL=['#b4600b','#7b3fb0','#c2185b','#2b7a99','#5d6b10'];
const colr=n=>{const i=PEOPLE.indexOf(n);if(i>=0&&i<MAIN.length)return MAIN[i];let h=7;for(const c of String(n))h=(h*31+c.charCodeAt(0))>>>0;return PAL[h%PAL.length]};
const dm=d=>\`\${d.getDate()}.\${d.getMonth()+1}\`;
const when=d=>{const t=sod(new Date()),x=sod(d),diff=Math.round((x-t)/864e5);const day=diff===0?'היום':diff===1?'מחר':\`יום \${DAY[d.getDay()]} \${dm(d)}\`;return \`\${day} ב-\${tm(d)}\`};
const rng=(a,b)=>\`\\u2066\${a}–\${b}\\u2069\`;
const SHORT=['א׳','ב׳','ג׳','ד׳','ה׳','ו׳','ש׳'];
const rid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
let me='',WHO='';try{me=localStorage.getItem('car-me')||'';WHO=localStorage.getItem('car-who')||''}catch{}
const actor=()=>WHO||me||'';

let PEOPLE=[],NT={},B=[],N=[],wk=sow(new Date()),store=null,mode='loading',editing=null;

function occ(b,from,to){
  const s0=P(b.s),e0=P(b.e),out=[];
  if(isNaN(s0)||isNaN(e0)||e0<=s0)return out;
  if(b.rep!=='weekly'){if(s0<to&&e0>from)out.push({b,s:s0,e:e0});return out}
  const until=b.until?addD(P(b.until),1):null;
  for(let k=Math.max(0,Math.floor((from-e0)/6048e5));k<800;k++){
    const s=addD(s0,7*k),e=addD(e0,7*k);
    if(s>=to||(until&&s>=until))break;
    if(e>from)out.push({b,s,e});
  }
  return out;
}
const all=(f,t)=>B.flatMap(b=>occ(b,f,t)).sort((a,b)=>a.s-b.s);

function status(){
  const now=new Date(),l=all(addD(now,-30),addD(now,90));
  const cur=l.find(o=>o.s<=now&&o.e>now),nx=l.find(o=>o.s>now);
  $('#hd').classList.toggle('busy',!!cur);
  if(mode==='nolink'){$('#st').textContent='אין חיבור לשרת';$('#ss').textContent='';return}
  if(mode==='loading'||mode==='slow'){$('#st').textContent='טוען…';return}
  $('#kl').textContent=cur?'הרכב תפוס':'הרכב פנוי';
  $('#st').textContent=cur?\`הרכב אצל \${cur.b.driver}\`:'הרכב פנוי עכשיו';
  const ss=$('#ss');ss.textContent='';
  const add=(t,b)=>{const e=document.createElement(b?'b':'span');e.textContent=t;ss.append(e)};
  if(cur){add('עד ');add(when(cur.e),1);if(cur.b.note)add(\` · \${cur.b.note}\`)}
  if(nx){if(cur)add(' · ');add('השיריון הבא: ');add(nx.b.driver,1);add(\`, \${when(nx.s)}\`)}
  else if(!cur)add('אין שיריונים בחודשים הקרובים');
}

function board(){
  const now=new Date(),l=all(wk,addD(wk,7)),narrow=innerWidth<520,e6=addD(wk,6);
  $('#wkl').textContent=\`\${dm(wk)} – \${dm(e6)}\`;
  const hrs=narrow?[0,6,12,18]:[0,3,6,9,12,15,18,21];
  let h=\`<div></div><div class="ruler">\${hrs.map(x=>\`<span style="inset-inline-start:\${x/24*100}%">\${pad(x)}:00</span>\`).join('')}</div>\`;
  for(let i=0;i<7;i++){
    const d=addD(wk,i),dn=addD(d,1),len=dn-d,isT=dk(d)===dk(now);
    const bars=l.filter(o=>o.s<dn&&o.e>d).map(o=>{
      const a=Math.max(o.s,d),z=Math.min(o.e,dn),L=(a-d)/len*100,W=(z-a)/len*100;
      return \`<button class="bar" data-id="\${esc(o.b.id)}" style="inset-inline-start:\${L}%;width:\${W}%;--c:\${colr(o.b.driver)}" title="\${esc(o.b.driver)} \${rng(tm(o.s),tm(o.e))}\${o.b.note?' · '+esc(o.b.note):''}"><b>\${esc(o.b.driver)}</b><span>\${rng(tm(o.s),tm(o.e))}</span></button>\`}).join('');
    const nl=isT?\`<i class="now" style="inset-inline-start:\${(now-d)/len*100}%"></i>\`:'';
    h+=\`<div class="dl\${isT?' today':''}"><b>\${narrow?SHORT[d.getDay()]:DAY[d.getDay()]}</b>\${dm(d)}</div><div class="trk\${isT?' today':''}" data-d="\${dk(d)}">\${bars}\${nl}</div>\`;
  }
  $('#grid').innerHTML=h;
  legend(l);
}

function legend(l){
  const loaded=mode==='shared'||mode==='local';
  const su=$('#setup');
  if(loaded&&(!PEOPLE.length||peopleEdit)){
    const v=[0,1,2].map(i=>PEOPLE[i]||'');
    su.innerHTML=\`<form class="setup" id="pf"><p>מי משתמש ברכב? כל אחד יקבל צבע קבוע בלוח.</p><div class="pp">\${v.map((n,i)=>\`<input type="text" maxlength="30" style="--c:\${MAIN[i]}" value="\${esc(n)}" placeholder="שם \${i+1}" aria-label="שם \${i+1}">\`).join('')}<button class="btn p">שמירה</button></div></form>\`;
  }else su.innerHTML='';
  const hrs={};
  for(const o of l){const a=Math.max(o.s,wk),z=Math.min(o.e,addD(wk,7));hrs[o.b.driver]=(hrs[o.b.driver]||0)+(z-a)/36e5}
  const names=[...new Set([...PEOPLE,...Object.keys(hrs)])];
  const f=h=>{const r=Math.round(h*2)/2;return r===0?'אין שיריונים השבוע':r===1?'שעה אחת השבוע':\`\${r} שעות השבוע\`};
  $('#lg').innerHTML=names.length?names.map(n=>\`<span style="--c:\${colr(n)}"><i></i><b>\${esc(n)}</b><em>\${f(hrs[n]||0)}</em></span>\`).join('')+(PEOPLE.length&&!peopleEdit?'<button class="edit" id="pe">שינוי שמות</button>':''):'';
}
let peopleEdit=false;
function savePeople(arr){
  const old=PEOPLE.slice(),nw=arr.map(x=>x.trim()).filter(Boolean).filter((x,i,a)=>a.indexOf(x)===i);
  if(!store){toast('עדיין טוען, נסו שוב בעוד רגע.');return}
  const ren=[];arr.forEach((n,i)=>{n=n.trim();const o=old[i];if(o&&n&&o!==n)ren.push([o,n])});
  peopleEdit=false;store.people(nw,ren);toast('השמות נשמרו');
}
function upcoming(){
  const now=new Date(),seen=new Set(),l=all(now,addD(now,60)).filter(o=>!o.b.rep||!seen.has(o.b.id)&&seen.add(o.b.id)).slice(0,12);
  $('#up').innerHTML=l.length?l.map(o=>{
    const same=dk(o.s)===dk(o.e);
    return \`<li><div class="when">\${dk(o.s)===dk(now)?'היום':DAY[o.s.getDay()]}<small>\${dm(o.s)}</small></div>
    <div><div class="who" style="--c:\${colr(o.b.driver)}"><i></i>\${esc(o.b.driver)}\${o.b.rep?'<span class="tag">כל שבוע</span>':''}</div>
    <div class="det">\${rng(tm(o.s),(same?'':dm(o.e)+' ')+tm(o.e))}\${o.b.note?' · '+esc(o.b.note):''}</div></div>
    <button class="edit" data-id="\${esc(o.b.id)}">עריכה</button></li>\`}).join(''):\`<li class="empty">\${mode==='loading'||mode==='slow'?'טוען…':'אין שיריונים קרובים. הרכב פנוי.'}</li>\`;
}

function notes(){
  const l=[...N].sort((a,b)=>(b.at||0)-(a.at||0));
  $('#notes').innerHTML=l.length?l.map(n=>{const d=new Date(n.at||0);
    return \`<li><p>\${esc(n.text)}</p><small>\${n.who?esc(n.who)+' · ':''}\${when(d)}</small><button class="x" data-n="\${esc(n.id)}" aria-label="מחיקת הפתק">×</button></li>\`}).join(''):'<li class="empty" style="background:none;padding:8px 0">אין פתקים. כאן כותבים איפה הרכב חונה, אם צריך לתדלק או אם משהו לא תקין.</li>';
}

function render(){
  const m={local:'מצב בדיקה: הקובץ נפתח מחוץ ל-Google Apps Script, ולכן הנתונים נשמרים רק בדפדפן הזה.',slow:'הטעינה לוקחת יותר זמן מהרגיל…',nolink:'',error:'לא הצלחנו לטעון את השיריונים. כדאי לרענן את העמוד.'};
  $('#msg').textContent=m[mode]||'';
  $('#linkf').hidden=mode!=='nolink';
  status();board();upcoming();notes();
}

let tT=null,undo=null;
function toast(t,u,wa){$('#tt').textContent=t;undo=u||null;$('#tu').hidden=!u;$('#tw').hidden=!wa;if(wa)$('#tw').href='https://wa.me/?text='+encodeURIComponent(wa);$('#toast').hidden=false;clearTimeout(tT);tT=setTimeout(()=>$('#toast').hidden=true,wa?12000:u?7000:4000)}
let APPURL='',TG={bot:'',codes:{}};
function bdesc(b){const s=P(b.s),e=P(b.e),same=dk(s)===dk(e);
  return \`\${b.rep?\`כל יום \${DAY[s.getDay()]} (החל מ-\${dm(s)})\`:\`יום \${DAY[s.getDay()]} \${dm(s)}\`}, \${rng(tm(s),(same?'':dm(e)+' ')+tm(e))}\`}
const waText=(k,b)=>\`\${{n:'שיריון חדש',u:'שיריון עודכן',d:'שיריון בוטל'}[k]}: \${b.driver}, \${bdesc(b)}\${b.note?' · '+b.note:''}\${APPURL?'\\nללוח הרכב: '+APPURL:''}\`;
const fail=()=>{toast('השמירה נכשלה. בדקו את החיבור ונסו שוב.');load()};

function local(){
  const K='car-booking-v1';let d={};
  try{d=JSON.parse(localStorage.getItem(K))||{}}catch{}
  B=d.b||[];N=d.n||[];PEOPLE=d.p||[];NT=d.t||{};mode='local';
  const w=()=>{try{localStorage.setItem(K,JSON.stringify({b:B,n:N,p:PEOPLE,t:NT}))}catch{}};
  store={notify(l){l.forEach(x=>{const c=NT[x.name]||{};if(typeof x.email==='string')c.email=x.email;if(typeof x.phone==='string')c.wa=x.phone?'•••'+x.phone.slice(-4):'';c.all=x.all;c.remind=x.remind;if(c.email||c.wa)NT[x.name]=c;else delete NT[x.name]});w();render()},
         people(a,ren){PEOPLE=a;(ren||[]).forEach(([o,n])=>B.forEach(b=>{if(b.driver===o)b.driver=n}));w();render()},put(c,x){const a=c==='b'?B:N,i=a.findIndex(o=>o.id===x.id);i<0?a.push(x):a[i]=x;w();render()},
         del(c,id){if(c==='b')B=B.filter(o=>o.id!==id);else N=N.filter(o=>o.id!==id);w();render()}};
  render();
}
/* Backend: Google Apps Script. Either this page is served by it (google.script.run),
   or it is hosted elsewhere (GitHub Pages) and calls it over HTTPS; the server id comes in the link: #<id> */
const GS=typeof google!=='undefined'&&google.script&&google.script.run;
const AID=(()=>{if(GS)return '';const h=decodeURIComponent(location.hash.slice(1));
  if(/^[\\w-]{30,}$/.test(h)){try{localStorage.setItem('car-api',h)}catch{}return h}
  try{return localStorage.getItem('car-api')||''}catch{return ''}})();
const REMOTE=!!(GS||AID);
const gs=(fn,...a)=>GS?new Promise((res,rej)=>google.script.run.withSuccessHandler(res).withFailureHandler(rej)[fn](...a))
  :fetch(\`https://script.google.com/macros/s/\${AID}/exec\`,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({fn,args:a})})
    .then(r=>r.json()).then(j=>{if(j.error)throw new Error(j.error);return j.ok});
let pending=0;
function apply(d){if(!d)return;NT=d.notify||{};APPURL=d.url||'';TG=d.tg||{bot:'',codes:{}};B=d.b||[];N=(d.n||[]).map(n=>({...n,at:Number(n.at)||0}));PEOPLE=d.p||[];mode='shared';
  if(AID)try{localStorage.setItem('car-cache',JSON.stringify(d))}catch{}
  render()}
let hello=!!AID;
async function load(){
  if(!REMOTE||pending)return;
  try{const d=await(hello?gs('hello',location.href):gs('getAll'));hello=false;if(!pending)apply(d)}
  catch(e){if(mode==='loading'||mode==='slow'){mode='error';render()}}
}
function send(fn,...a){pending++;return gs(fn,...a).then(d=>{pending--;if(!pending)apply(d)},()=>{pending--;fail()})}
function boot(){
  if(!REMOTE){if(/github\\.io$/.test(location.hostname)){mode='nolink';render();return}local();return}
  const t=setTimeout(()=>{if(mode==='loading'){mode='slow';render()}},10000);
  store={
    put(c,x){const a=c==='b'?B:N,i=a.findIndex(o=>o.id===x.id);i<0?a.push(x):a[i]=x;render();send('put',c,x,actor())},
    del(c,id){if(c==='b')B=B.filter(o=>o.id!==id);else N=N.filter(o=>o.id!==id);render();send('del',c,id,actor())},
    people(a,ren){PEOPLE=a;(ren||[]).forEach(([o,n])=>B.forEach(b=>{if(b.driver===o)b.driver=n}));render();send('setPeople',a,ren||[])},
    notify(l){send('setNotify',l)}
  };
  if(window.__INIT){apply(window.__INIT);clearTimeout(t)}
  else{let c=null;if(AID)try{c=JSON.parse(localStorage.getItem('car-cache'))}catch{}
    if(c){apply(c);clearTimeout(t)}
    load().then(()=>clearTimeout(t))}
  setInterval(()=>{if(!document.hidden&&!dlg.open)load()},20000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});
}

/* ---------- dialog ---------- */
const dlg=$('#dlg');
function chips(){
  const names=[...new Set([...PEOPLE,me,...B.map(b=>b.driver)].filter(Boolean))].slice(0,10),cur=$('#fdr').value.trim();
  $('#chips').innerHTML=names.map(n=>\`<button type="button" class="chip\${n===cur?' on':''}" style="--c:\${colr(n)}" data-v="\${esc(n)}">\${esc(n)}</button>\`).join('');
}
function openForm(b,sd,sh){
  editing=b||null;
  $('#ft').textContent=b?'עריכת שיריון':'שיריון חדש';
  $('#fdel').hidden=!b;
  if(b){const s=P(b.s),e=P(b.e);$('#fdr').value=b.driver;$('#fsd').value=dk(s);$('#fst').value=tm(s);$('#fed').value=dk(e);$('#fet').value=tm(e);$('#fno').value=b.note||'';$('#frep').checked=b.rep==='weekly';$('#fun').value=b.until||''}
  else{let s;if(sd){s=P(sd);s.setHours(sh)}else{s=new Date();s.setMinutes(0,0,0);s.setHours(s.getHours()+1)}
    const e=new Date(s);e.setHours(e.getHours()+2);
    $('#fdr').value=WHO||me||PEOPLE[0]||'';$('#fsd').value=dk(s);$('#fst').value=tm(s);$('#fed').value=dk(e);$('#fet').value=tm(e);$('#fno').value='';$('#frep').checked=false;$('#fun').value=''}
  $('#unw').hidden=!$('#frep').checked;
  chips();check();
  try{dlg.showModal()}catch{dlg.setAttribute('open','')}
  if(!b)$('#fdr').focus();
}
function cand(){const r=$('#frep').checked;return{id:editing?.id||rid(),driver:$('#fdr').value.trim(),s:\`\${$('#fsd').value}T\${$('#fst').value}\`,e:\`\${$('#fed').value}T\${$('#fet').value}\`,note:$('#fno').value.trim(),rep:r?'weekly':'',until:r?$('#fun').value:''}}
function check(){
  const c=cand(),s=P(c.s),e=P(c.e);let err='';
  if(!c.driver)err='צריך לכתוב מי לוקח את הרכב.';
  else if(!$('#fsd').value||!$('#fst').value||!$('#fed').value||!$('#fet').value||isNaN(s)||isNaN(e))err='צריך למלא תאריכים ושעות.';
  else if(e<=s)err='שעת הסיום צריכה להיות אחרי שעת ההתחלה.';
  else if(c.rep&&e-s>6048e5)err='שיריון שבועי חוזר לא יכול להיות ארוך משבוע.';
  $('#ferr').textContent=err;
  let hits=[];
  if(!err){
    const to=c.rep?(c.until?addD(P(c.until),1):addD(s,7*26)):e;
    const mine=occ(c,s,to),others=B.filter(b=>b.id!==c.id).flatMap(b=>occ(b,s,addD(to,1)));
    for(const m of mine)for(const o of others)if(o.s<m.e&&o.e>m.s)hits.push(o);
    hits=hits.filter((o,i,a)=>a.findIndex(x=>x.b.id===o.b.id&&+x.s===+o.s)===i).sort((a,b)=>a.s-b.s);
  }
  const fc=$('#fconf');fc.textContent='';
  if(hits.length){
    const h=document.createElement('b');h.textContent='חפיפה עם שיריון קיים:';fc.append(h);
    hits.slice(0,3).forEach(o=>{const d=document.createElement('div');d.textContent=\`\${o.b.driver} · \${when(o.s)} עד \\u2066\${tm(o.e)}\\u2069\`;fc.append(d)});
    if(hits.length>3){const d=document.createElement('div');d.textContent=\`ועוד \${hits.length-3}\`;fc.append(d)}
  }
  const sv=$('#fsv');sv.textContent=hits.length?'לשמור בכל זאת':'שמירה';sv.classList.toggle('warn',!!hits.length);sv.classList.toggle('p',!hits.length);
  return !err;
}
$('#fm').addEventListener('input',e=>{
  if(e.target.id==='fsd'){const s=P($('#fsd').value),ed=P($('#fed').value);if(!isNaN(s)&&(isNaN(ed)||ed<s))$('#fed').value=$('#fsd').value}
  if(e.target.id==='frep')$('#unw').hidden=!$('#frep').checked;
  if(e.target.id==='fdr')chips();
  check();
});
$('#chips').addEventListener('click',e=>{const c=e.target.closest('.chip');if(!c)return;$('#fdr').value=c.dataset.v;chips();check()});
$('#fm').addEventListener('submit',e=>{
  e.preventDefault();if(!check())return;
  if(!store){toast('עדיין טוען, נסו שוב בעוד רגע.');return}
  const c=cand();me=c.driver;try{localStorage.setItem('car-me',me)}catch{}
  store.put('b',c);dlg.close();toast(editing?'השיריון עודכן':'הרכב שוריין',null,waText(editing?'u':'n',c));
  const s=P(c.s);if(s<wk||s>=addD(wk,7)){wk=sow(s);render()}
});
$('#fcan').addEventListener('click',()=>dlg.close());
$('#fdel').addEventListener('click',()=>{
  if(!editing||!store)return;const b=editing;store.del('b',b.id);dlg.close();
  toast(b.rep?'השיריון הקבוע נמחק':'השיריון נמחק',()=>store.put('b',b),waText('d',b));
});
$('#tu').addEventListener('click',()=>{if(undo)undo();undo=null;$('#toast').hidden=true});

/* ---------- notifications ---------- */
const ndlg=$('#ndlg');let whoSel='',rmSet=new Set(),rmWa=new Set(),rmTg=new Set();
const phoneOk=p=>{let d=String(p).replace(/[^\\d+]/g,'');if(d.startsWith('00'))d='+'+d.slice(2);else if(d.startsWith('0'))d='+972'+d.slice(1);else if(d&&!d.startsWith('+'))d='+'+d;return /^\\+\\d{9,15}$/.test(d)};
function whoChips(){$('#whoc').innerHTML=PEOPLE.map(n=>\`<button type="button" class="chip\${n===whoSel?' on':''}" style="--c:\${colr(n)}" data-v="\${esc(n)}">\${esc(n)}</button>\`).join('')}
function tgRow(n,i){
  if(!TG.bot)return '';
  const t=NT[n]||{};
  if(t.tg&&!rmTg.has(i))return \`<p class="tgs" data-tgs="\${i}">טלגרם: מחובר ✓ <button type="button" class="lnk" data-tgx="\${i}">ניתוק</button></p>\`;
  return \`<label class="sm">טלגרם</label><a class="btn g tgl" data-tgl="\${i}" href="https://t.me/\${encodeURIComponent(TG.bot)}?start=\${encodeURIComponent(TG.codes[n]||'')}" target="_blank" rel="noopener">חיבור לטלגרם</a><p class="det" data-tgw="\${i}"></p>\`;
}
function tgBox(){
  const b=$('#tgbox');
  if(TG.bot){b.innerHTML=\`<p><b>טלגרם:</b> הבוט <span dir="ltr">@\${esc(TG.bot)}</span> מחובר. מי שרוצה התראות בטלגרם לוחץ למטה על "חיבור לטלגרם" ליד השם שלו, ואז Start בטלגרם.</p>\`;return}
  b.innerHTML=\`<p><b>טלגרם:</b> כדי לקבל התראות בטלגרם, צריך פעם אחת ליצור בוט.</p>
  <details class="help"><summary>איך יוצרים בוט? (2 דקות)</summary><ol>
    <li>בטלגרם מחפשים <b dir="ltr">@BotFather</b> (עם וי כחול), נכנסים ולוחצים Start.</li>
    <li>שולחים לו את ההודעה <b dir="ltr">/newbot</b></li>
    <li>הוא מבקש שם לבוט: כותבים <b>שיריון הרכב</b>.</li>
    <li>הוא מבקש שם משתמש באנגלית שנגמר ב-bot, למשל <b dir="ltr">family_car_2026_bot</b>. אם תפוס, מנסים שם אחר.</li>
    <li>מגיעה הודעה עם קוד ארוך שנראה כך: <span dir="ltr">123456789:AAH…</span>. לוחצים עליו כדי להעתיק, ומדביקים כאן.</li>
  </ol></details>
  <div class="nf" style="margin-top:8px"><input type="text" id="tgtok" dir="auto" autocomplete="off" placeholder="הדבקת הקוד מ-BotFather" aria-label="הקוד מ-BotFather"><button type="button" class="btn p" id="tgsave">חיבור</button></div>\`;
}
let tgIv=null;
function tgWatch(){
  if(!REMOTE||tgIv)return;let n=0;
  tgIv=setInterval(async()=>{
    n++;
    try{apply(await gs('tgCheck'))}catch{}
    PEOPLE.forEach((p,i)=>{const w=document.querySelector(\`[data-tgw="\${i}"]\`);if(!w)return;
      if((NT[p]||{}).tg){const a=document.querySelector(\`[data-tgl="\${i}"]\`);if(a)a.remove();w.className='tgs';w.textContent='טלגרם: מחובר ✓'}});
    if(n>=30||!ndlg.open){clearInterval(tgIv);tgIv=null}
  },4000);
}
function openNotify(){
  if(!PEOPLE.length){toast('קודם צריך להזין את שמות המשתמשים ברכב.');return}
  whoSel=WHO;rmSet=new Set();rmWa=new Set();rmTg=new Set();whoChips();$('#nerr').textContent='';tgBox();
  $('#nrows').innerHTML=PEOPLE.map((n,i)=>{const t=NT[n]||{},has=!!(t.email||t.wa||t.tg);
    return \`<fieldset class="nr" style="--c:\${colr(n)}"><legend>\${esc(n)}</legend>
    <label class="sm" for="ne\${i}">מייל</label>
    <input type="email" id="ne\${i}" data-i="\${i}" autocomplete="off" placeholder="\${t.email?esc(t.email):'כתובת מייל'}">
    \${t.email?\`<button type="button" class="lnk" data-rm="\${i}">הסרת המייל</button>\`:''}
    \${tgRow(n,i)}
    <details\${t.wa?' open':''}><summary>וואטסאפ דרך CallMeBot</summary>
    <label class="sm" for="np\${i}">מספר טלפון וקוד CallMeBot</label>
    <div class="two"><input type="tel" id="np\${i}" data-p="\${i}" autocomplete="off" placeholder="\${t.wa?esc(t.wa):'050-1234567'}"><input type="text" data-k="\${i}" autocomplete="off" placeholder="\${t.wa?'קוד שמור':'קוד'}" aria-label="קוד CallMeBot של \${esc(n)}"></div>
    \${t.wa?\`<button type="button" class="lnk" data-rw="\${i}">הסרת הוואטסאפ</button>\`:''}</details>
    <label class="chk"><input type="checkbox" data-a="\${i}"\${!has||t.all?' checked':''}> כל שינוי בלוח</label>
    <label class="chk"><input type="checkbox" data-r="\${i}"\${!has||t.remind?' checked':''}> תזכורת כשעה לפני השיריון שלי</label></fieldset>\`}).join('');
  try{ndlg.showModal()}catch{ndlg.setAttribute('open','')}
}
$('#nbtn').addEventListener('click',openNotify);
$('#nfm').addEventListener('input',()=>$('#nerr').textContent='');
$('#ncan').addEventListener('click',()=>ndlg.close());
$('#tgbox').addEventListener('click',async e=>{
  if(e.target.id!=='tgsave')return;
  const v=$('#tgtok').value.trim();
  if(!/^\\d+:[\\w-]{20,}$/.test(v)){$('#nerr').textContent='הקוד לא נראה תקין. צריך להעתיק את כל הקוד מ-BotFather, כולל המספרים והנקודתיים בהתחלה.';return}
  if(!REMOTE){toast('טלגרם עובד רק בגרסה המחוברת לשרת.');return}
  e.target.disabled=true;e.target.textContent='בודק…';
  try{apply(await gs('tgSetToken',v));openNotify();toast('הבוט חובר')}
  catch{$('#nerr').textContent='טלגרם לא זיהה את הקוד. נסו להעתיק אותו שוב מ-BotFather.';e.target.disabled=false;e.target.textContent='חיבור'}
});
$('#whoc').addEventListener('click',e=>{const c=e.target.closest('.chip');if(!c)return;whoSel=whoSel===c.dataset.v?'':c.dataset.v;whoChips()});
$('#nrows').addEventListener('click',e=>{
  const m=e.target.closest('[data-rm]'),w=e.target.closest('[data-rw]');
  if(m){const i=+m.dataset.rm;rmSet.add(i);const inp=document.querySelector(\`[data-i="\${i}"]\`);inp.value='';inp.placeholder='המייל יוסר בשמירה';m.remove()}
  const tl=e.target.closest('[data-tgl]'),tx=e.target.closest('[data-tgx]');
  if(tl){const w2=document.querySelector(\`[data-tgw="\${tl.dataset.tgl}"]\`);if(w2)w2.textContent='אחרי Start בטלגרם, החיבור יופיע כאן תוך כמה שניות.';tgWatch()}
  if(tx){const i=+tx.dataset.tgx;rmTg.add(i);tx.parentElement.textContent='טלגרם: יתנתק בשמירה'}
  if(w){const i=+w.dataset.rw;rmWa.add(i);for(const a of['p','k']){const inp=document.querySelector(\`[data-\${a}="\${i}"]\`);inp.value='';inp.placeholder='יוסר בשמירה'}w.remove()}
});
$('#nfm').addEventListener('submit',e=>{
  e.preventDefault();
  const bad=[],list=PEOPLE.map((n,i)=>{const q=a=>document.querySelector(\`[data-\${a}="\${i}"]\`);
    const v=q('i').value.trim(),ph=q('p').value.trim(),k=q('k').value.trim();
    if(v&&!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(v))bad.push(\`\${n}: כתובת המייל לא תקינה\`);
    if((ph||k)&&!(phoneOk(ph)&&/^[A-Za-z0-9]{3,40}$/.test(k)))bad.push(\`\${n}: לוואטסאפ צריך גם מספר טלפון וגם קוד\`);
    const x={name:n,all:q('a').checked,remind:q('r').checked};
    if(v)x.email=v;else if(rmSet.has(i))x.email='';
    if(ph&&k){x.phone=ph;x.key=k}else if(rmWa.has(i)){x.phone='';x.key=''}
    if(rmTg.has(i))x.tg='';
    return x});
  if(bad.length){$('#nerr').textContent=bad.join(' · ');return}
  if(!store){toast('עדיין טוען, נסו שוב בעוד רגע.');return}
  WHO=whoSel;try{localStorage.setItem('car-who',WHO)}catch{}
  store.notify(list);ndlg.close();toast('הגדרות ההתראות נשמרו');
});

/* ---------- board & lists ---------- */
$('#add').addEventListener('click',()=>openForm());
$('#prev').addEventListener('click',()=>{wk=addD(wk,-7);board()});
$('#next').addEventListener('click',()=>{wk=addD(wk,7);board()});
$('#tdy').addEventListener('click',()=>{wk=sow(new Date());board()});
$('#grid').addEventListener('click',e=>{
  const bar=e.target.closest('.bar');
  if(bar){const b=B.find(x=>x.id===bar.dataset.id);if(b)openForm(b);return}
  const t=e.target.closest('.trk');if(!t)return;
  const r=t.getBoundingClientRect(),pct=(r.right-e.clientX)/r.width;
  openForm(null,t.dataset.d,Math.min(22,Math.max(0,Math.floor(pct*24))));
});
$('#up').addEventListener('click',e=>{const b=e.target.closest('.edit');if(!b)return;const x=B.find(o=>o.id===b.dataset.id);if(x)openForm(x)});
$('#nf').addEventListener('submit',e=>{
  e.preventDefault();const t=$('#nt').value.trim();if(!t)return;
  if(!store){toast('עדיין טוען, נסו שוב בעוד רגע.');return}
  store.put('n',{id:rid(),text:t,who:me,at:Date.now()});$('#nt').value='';
});
$('#notes').addEventListener('click',e=>{const x=e.target.closest('.x');if(!x||!store)return;const n=N.find(o=>o.id===x.dataset.n);if(!n)return;store.del('n',n.id);toast('הפתק נמחק',()=>store.put('n',n))});

$('#setup').addEventListener('submit',e=>{e.preventDefault();savePeople([...e.target.querySelectorAll('input')].map(i=>i.value))});
$('#lg').addEventListener('click',e=>{if(e.target.id==='pe'){peopleEdit=true;board()}});
$('#linkf').addEventListener('submit',e=>{
  e.preventDefault();
  const m=$('#linku').value.match(/macros\\/(?:u\\/\\d+\\/)?s\\/([\\w-]{30,})/);
  if(!m){$('#linke').textContent='זה לא נראה כמו הקישור של Google. הוא צריך להתחיל ב-https://script.google.com/macros/s/';return}
  try{localStorage.setItem('car-show-link','1')}catch{}
  location.hash=m[1];location.reload();
});
try{if(AID&&localStorage.getItem('car-show-link')){$('#sharel').hidden=false;$('#sharet').textContent=location.href}}catch{}
$('#sharec').addEventListener('click',()=>{navigator.clipboard.writeText(location.href).then(()=>toast('הקישור הועתק. אפשר להדביק אותו בוואטסאפ למשפחה.'),()=>toast('לא הצלחתי להעתיק. אפשר להעתיק מהשורה למעלה.'))});
$('#sharex').addEventListener('click',()=>{$('#sharel').hidden=true;try{localStorage.removeItem('car-show-link')}catch{}});
let rT;addEventListener('resize',()=>{clearTimeout(rT);rT=setTimeout(board,150)});
setInterval(()=>{status();board()},60000);
render();boot();
}
</script>
</body>
</html>
`;
