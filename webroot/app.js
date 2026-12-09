'use strict';

const CTL = '/data/adb/modules/clonemgr/clonectl.sh';
const SAFE_ARG = /^[A-Za-z0-9_.+/=-]+$/;
const TYPES = {
  profile: { name: 'هم‌زمان', tag: 'پیشنهادی',
    text: 'کنار برنامه اصلی اجرا می‌شود و می‌تواند آیکون شماره‌دار روی صفحه اصلی داشته باشد.' },
  clone: { name: 'کلون سیستمی', tag: 'فقط یکی',
    text: 'در کشوی برنامه‌ها کنار اصلی می‌نشیند. فایل‌های رسانه با گوشی مشترک است و با حذف برنامه اصلی، این هم حذف می‌شود.' },
  user: { name: 'کاربر جدا', tag: 'جداسازی کامل',
    text: 'برای استفاده باید کاربر گوشی را عوض کنید. آیکون روی صفحه اصلی ندارد.' },
  other: { name: 'نوع ناشناخته', tag: '', text: '' },
};
const ERRORS = {
  limit: 'ظرفیت این نوع کلون پر است. نوع دیگری انتخاب کنید یا در تنظیمات ظرفیت را بیشتر کنید.',
  overlay: 'تغییر ظرفیت پروفایل‌ها انجام نشد.',
  space: 'فضای خالی گوشی کافی نیست.',
  create: 'اندروید اجازه ساخت کلون را نداد.',
  install: 'برنامه داخل کلون نصب نشد.',
  missing: 'این برنامه پیدا نشد.',
  notclone: 'این کلون دیگر وجود ندارد.',
  noactivity: 'این برنامه صفحه‌ای برای باز شدن ندارد.',
  paused: 'این کلون متوقف است. از بخش «کاری» در لانچر فعالش کنید.',
  helper: 'برنامه آیکون‌ساز نصب یا اجرا نشد.',
  pinuser: 'کلون «کاربر جدا» آیکون صفحه اصلی ندارد.',
  busy: 'یک عملیات دیگر در حال اجراست. کمی صبر کنید.',
  launch: 'باز کردن برنامه ناموفق بود.',
  softlimit: 'به سقفی که خودتان تعیین کرده‌اید رسیده‌اید. از تنظیمات سقف را بیشتر کنید.',
  nodata: 'این برنامه هنوز داده‌ای ندارد. یک بار بازش کنید و دوباره امتحان کنید.',
  backup: 'ساخت پشتیبان ناموفق بود.',
  restore: 'بازیابی ناموفق بود. اگر داده‌ها خراب شد، نسخه «پیش از بازیابی» را برگردانید.',
  nobackup: 'این پشتیبان پیدا نشد.',
};

const S = {
  tab: 'clones', info: {}, clones: [], apps: [], labels: new Map(),
  system: false, query: '', selected: new Set(), type: 'profile', typeTouched: false, foreign: [], loaded: false,
  ram: { by: {}, total: 0, avail: 0, swap: 0 }, backups: [],
};

const $ = id => document.getElementById(id);
const fa = n => Number(n).toLocaleString('fa-IR', { useGrouping: false });
const lines = s => s.split('\n').map(l => l.trim()).filter(Boolean);
const fa1 = n => Number(n).toLocaleString('fa-IR', { maximumFractionDigits: 1, useGrouping: false });
const mb = kb => (kb < 1024 ? 'کمتر از ۱ مگابایت' : fa(Math.round(kb / 1024)) + ' مگابایت');
const gb = kb => fa1(kb / 1048576) + ' گیگابایت';
function stampText(stamp) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(-pre)?$/.exec(stamp);
  if (!m) return stamp;
  const when = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
    .toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' });
  return m[7] ? when + ' · پیش از بازیابی' : when;
}

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) e[k] = v;
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  return e;
}
const btn = (text, onclick, cls, extra) => h('button', { type: 'button', class: cls, onclick, ...extra }, text);

/* ---------- shell bridge ---------- */
class Fail extends Error {
  constructor(code, detail) { super(detail); this.code = code; this.detail = detail; }
}
function parseError(text) {
  const m = /E:([a-z]+):(.*)/s.exec(text || '');
  return m ? new Fail(m[1], m[2].trim()) : new Fail('action', (text || '').trim());
}
let seq = 0;
function run(args) {
  if (!args.every(a => SAFE_ARG.test(a))) return Promise.reject(new Fail('action', 'unsafe argument'));
  return new Promise((ok, bad) => {
    const name = 'cm' + Date.now() + '_' + (++seq);
    const done = (code, out, err) => {
      delete window[name];
      if (code === 0) ok(out.trim()); else bad(parseError(err || out));
    };
    if (typeof ksu.spawn === 'function') {
      // asynchronous: the page stays responsive while the command runs
      const out = [], err = [];
      let message = '';
      window[name] = {
        stdout: { emit: (_, d) => out.push(d) },
        stderr: { emit: (_, d) => err.push(d) },
        emit(event, value) {
          if (event === 'error') message = (value && value.message) || '';
          if (event === 'exit') setTimeout(() => done(value, out.join('\n'), message || err.join('\n')), 200);
        },
      };
      ksu.spawn('sh', JSON.stringify([CTL, ...args]), '{}', name);
    } else {
      window[name] = done;
      setTimeout(() => ksu.exec(['sh', CTL, ...args].join(' '), '{}', name), 60);
    }
  });
}

/* ---------- data ---------- */
function parseState(text) {
  const clones = [];
  for (const line of lines(text)) {
    const f = line.split(' ');
    if (f[0] === 'U') {
      clones.push({ id: f[1], n: Number(f[2]), type: TYPES[f[3]] ? f[3] : 'other',
        running: f[4] === '1', paused: f[5] === '1', note: decodeNote(f[6]), keep: false, tidied: false, hidden: 0, apps: [] });
    } else if (f[0] === 'H') {
      const c = clones.find(x => x.id === f[1]);
      if (c) Object.assign(c, { tidied: true, hidden: Number(f[2]) || 0 });
    } else if (f[0] === 'K') {
      const c = clones.find(x => x.id === f[1]);
      if (c) c.keep = true;
    } else if (f[0] === 'P') {
      const c = clones.find(x => x.id === f[1]);
      if (c) c.apps.push({ pkg: f[2], frozen: f[3] === '1' });
    }
  }
  return clones.sort((a, b) => a.n - b.n);
}
function parseRam(text) {
  const ram = { by: {}, total: 0, avail: 0, swap: 0 };
  for (const l of lines(text)) {
    const f = l.split(' ');
    if (f[0] === 'R') ram.by[f[1]] = { kb: Number(f[2]), procs: Number(f[3]) };
    else if (f[0] === 'M') Object.assign(ram, { total: Number(f[1]), avail: Number(f[2]), swap: Number(f[3]) });
  }
  return ram;
}
function parseBackups(text) {
  return lines(text).map(l => l.split(' ')).filter(f => f[0] === 'B' && f.length >= 5)
    .map(f => ({ n: Number(f[1]), pkg: f[2], stamp: f[3], kb: Number(f[4]) }))
    .sort((a, b) => (a.stamp < b.stamp ? 1 : -1));
}
function encodeNote(text) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}
function decodeNote(b64) {
  if (!b64 || b64 === '-') return '';
  try { return new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))); } catch (e) { return ''; }
}
function loadLabels(pkgs) {
  const need = [...new Set(pkgs)].filter(p => !S.labels.has(p));
  if (typeof ksu.getPackagesInfo !== 'function') return;
  try {
    for (let i = 0; i < need.length; i += 50) {
      for (const a of JSON.parse(ksu.getPackagesInfo(JSON.stringify(need.slice(i, i + 50))))) {
        if (a.appLabel) S.labels.set(a.packageName, a.appLabel);
      }
    }
  } catch (e) { /* older managers: package names are shown instead */ }
}
const label = p => S.labels.get(p) || p.split('.').pop();

async function load() {
  const [infoText, stateText, appsText, ramText, backupText] = await Promise.all(
    [run(['info']), run(['state']), run(S.system ? ['apps', 'all'] : ['apps']),
      run(['ram']).catch(() => ''), run(['backups']).catch(() => '')]);
  const info = {}, foreign = [];
  for (const l of lines(infoText)) {
    const i = l.indexOf('=');
    const key = l.slice(0, i), value = l.slice(i + 1);
    if (key !== 'foreign') { info[key] = value; continue; }
    const m = value.match(/^(\d+) (\w+) ?(.*)$/);
    if (m) foreign.push({ id: m[1], type: m[2], name: m[3].trim() || '؟' });
  }
  const clones = parseState(stateText);
  const apps = lines(appsText);
  loadLabels([...apps, ...clones.flatMap(c => c.apps.map(a => a.pkg))]);
  apps.sort((a, b) => label(a).localeCompare(label(b)));
  Object.assign(S, { info, clones, apps, foreign, loaded: true, ram: parseRam(ramText), backups: parseBackups(backupText) });
  if (!S.typeTouched && fullReason(S.type)) {
    S.type = ['profile', 'clone', 'user'].find(t => !fullReason(t)) || S.type;
  }
  S.selected = new Set([...S.selected].filter(p => apps.includes(p)));
}
const TARGET = 6; // what the overlay raises the work-profile quota to
const activeLimit = () => Number(S.info.managed_limit) || 1;
const softLimit = () => Number(S.info.softlimit) || 6;
function fullReason(type) {
  if (S.clones.length >= softLimit()) return 'به سقف شما رسیده‌اید';
  if (type === 'profile' && Number(S.info.managed_total) >= activeLimit()) return 'جا ندارد';
  if (type === 'clone' && Number(S.info.clone_total) >= (Number(S.info.clone_limit) || 1)) {
    return S.clones.some(c => c.type === 'clone') ? 'قبلاً ساخته شده است' : 'جا ندارد';
  }
  return '';
}

/* ---------- overlays ---------- */
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}
function busy(text) {
  $('busy').querySelector('p').textContent = text || '';
  $('busy').hidden = !text;
}
function openSheet(...content) {
  $('toast').hidden = true;
  const panel = $('sheet').querySelector('.panel');
  panel.replaceChildren(...content.flat().filter(Boolean));
  panel.scrollTop = 0;
  if (!(history.state && history.state.sheet)) history.pushState({ sheet: true }, '');
  $('sheet').hidden = false;
}
function closeSheet() {
  if ($('sheet').hidden) return;
  $('sheet').hidden = true;
  if (history.state && history.state.sheet) history.back();
}
window.addEventListener('popstate', () => {
  if (!(history.state && history.state.sheet)) $('sheet').hidden = true;
});
function confirmSheet(title, text, yes, action, danger) {
  openSheet(h('h3', {}, title), h('p', { class: 'dim' }, text),
    btn(yes, action, 'wide ' + (danger ? 'danger' : 'primary'), { id: 'yes' }),
    btn('انصراف', closeSheet, 'wide'));
}
function errorSheet(e) {
  openSheet(h('h3', {}, ERRORS[e.code] || 'عملیات ناموفق بود.'),
    e.detail ? h('pre', {}, e.detail) : null,
    btn('ذخیره گزارش خطا', saveLog, 'wide primary'),
    btn('بستن', closeSheet, 'wide'));
}

/** Runs a command with a spinner, reloads, then reports. */
async function act(message, args, after) {
  closeSheet();
  busy(message);
  let out, failure;
  try { out = await run(args); } catch (e) { failure = e; }
  try { await load(); } catch (e) { failure = failure || e; }
  busy('');
  render();
  if (failure) errorSheet(failure);
  else if (after) after(out);
  else toast('انجام شد');
}
function saveLog() {
  act('در حال جمع‌آوری گزارش…', ['log'], path => openSheet(h('h3', {}, 'گزارش ذخیره شد'),
    h('pre', {}, path), btn('بستن', closeSheet, 'wide primary')));
}
async function refresh(message) {
  busy(message || 'در حال خواندن اطلاعات…');
  try { await load(); busy(''); render(); }
  catch (e) {
    busy('');
    if (S.loaded) { errorSheet(e); return; }
    $('subtitle').textContent = 'خطا';
    $('view').replaceChildren(h('div', { class: 'card' },
      h('h3', {}, 'ارتباط با ماژول برقرار نشد'),
      h('p', { class: 'dim' }, 'اگر ماژول را تازه نصب کرده‌اید، گوشی را ریستارت کنید.'),
      h('pre', {}, e.detail || String(e)),
      btn('تلاش دوباره', () => refresh(), 'wide primary')));
  }
}

/* ---------- shared pieces ---------- */
function icon(pkg, badge) {
  const letter = h('span', { class: 'letter' }, label(pkg).charAt(0).toUpperCase());
  const img = h('img', { alt: '', loading: 'lazy' });
  img.onload = () => letter.remove();
  img.onerror = () => img.remove();
  img.src = 'ksu://icon/' + pkg;
  return h('span', { class: 'ico' }, letter, img, badge ? h('b', { class: 'badge' }, fa(badge)) : null);
}
function appRow(pkg, selected, onclick) {
  return h('button', { type: 'button', class: 'row' + (selected ? ' sel' : ''), 'data-pkg': pkg, onclick },
    icon(pkg), h('span', { class: 'text' }, h('b', {}, label(pkg)), h('small', {}, pkg)), h('span', { class: 'check' }));
}
/** Searchable multi-select list. */
function picker(pkgs, selected, onchange) {
  const list = h('div', { class: 'list' });
  const search = h('input', { type: 'search', placeholder: 'جستجوی برنامه' });
  search.value = S.query;
  const draw = () => {
    const q = S.query.trim().toLowerCase();
    const shown = pkgs.filter(p => (label(p) + ' ' + p).toLowerCase().includes(q));
    list.replaceChildren(...(shown.length ? shown.map(p => appRow(p, selected.has(p), event => {
      if (selected.has(p)) selected.delete(p); else selected.add(p);
      event.currentTarget.classList.toggle('sel', selected.has(p));
      onchange();
    })) : [h('p', { class: 'dim' }, 'برنامه‌ای پیدا نشد')]));
  };
  search.oninput = () => { S.query = search.value; draw(); };
  draw();
  return [search, list];
}
const cloneTitle = c => c.note || 'کلون ' + fa(c.n);
const canPin = c => c.type === 'profile' || c.type === 'clone';

function pinButton(clone, pkg) {
  const b = btn('آیکون روی صفحه اصلی', async () => {
    b.disabled = true;
    b.textContent = 'در حال ارسال…';
    try {
      await run(['pin', clone.id, pkg]);
      b.textContent = 'ارسال شد ✓';
      S.info.helper = S.info.helper || '1';
      toast('در پنجره لانچر «افزودن» را بزنید');
      setTimeout(() => { b.disabled = false; b.textContent = 'ارسال دوباره آیکون'; }, 4000);
    } catch (e) { errorSheet(e); }
  }, 'wide primary', { 'data-pin': pkg });
  return b;
}

/* ---------- sheets ---------- */
function appSheet(c, app) {
  const p = app.pkg;
  openSheet(
    h('div', { class: 'head' }, icon(p, c.n),
      h('div', { class: 'title' }, h('h3', {}, label(p)), h('small', {}, cloneTitle(c) + (app.frozen ? ' · غیرفعال' : '')))),
    app.frozen ? null : btn(c.type === 'user' ? 'ورود به کاربر و باز کردن' : 'باز کردن',
      () => act('در حال باز کردن…', ['launch', c.id, p], () => {}), 'wide primary', { id: 'open' }),
    canPin(c) && !app.frozen ? pinButton(c, p) : null,
    btn('پشتیبان‌گیری از داده‌ها', () => act('در حال پشتیبان‌گیری… برنامه چند لحظه بسته می‌شود', ['backup', c.id, p],
      () => toast('پشتیبان ساخته شد')), 'wide', { id: 'backup' }),
    btn('بازیابی از پشتیبان…', () => restoreSheet(c, app), 'wide', { id: 'restore' }),
    btn('کپی داده از نسخه دیگر…', () => copySheet(c, app), 'wide', { id: 'copy' }),
    btn('توقف اجباری', () => act('در حال توقف…', ['forcestop', c.id, p]), 'wide', { id: 'forcestop' }),
    btn(app.frozen ? 'فعال کردن دوباره' : 'غیرفعال کردن (فریز)',
      () => act('کمی صبر کنید…', [app.frozen ? 'unfreeze' : 'freeze', c.id, p]), 'wide', { id: 'freeze' }),
    btn('پاک کردن داده‌ها', () => confirmSheet('داده‌ها پاک شود؟',
      `حساب و اطلاعات ${label(p)} فقط در ${cloneTitle(c)} برای همیشه پاک می‌شود.`, 'پاک کن',
      () => act('در حال پاک کردن…', ['clear', c.id, p]), true), 'wide danger', { id: 'clear' }),
    btn('حذف از این کلون', () => confirmSheet('برنامه از کلون حذف شود؟',
      `${label(p)} و داده‌هایش از ${cloneTitle(c)} حذف می‌شود. برنامه اصلی دست نمی‌خورد.`, 'حذف کن',
      () => act('در حال حذف…', ['uninstall', c.id, p]), true), 'wide danger', { id: 'remove' }),
  );
}
function cloneSheet(c) {
  openSheet(
    h('h3', {}, cloneTitle(c)), h('small', {}, `${TYPES[c.type].name} · شناسه کاربر ${fa(c.id)}`),
    btn('نام‌گذاری', () => renameSheet(c), 'wide', { id: 'rename' }),
    c.running
      ? btn('خاموش کردن (تا ریستارت بعدی)', () => act('در حال خاموش کردن…', ['stop', c.id]), 'wide', { id: 'power' })
      : btn('روشن کردن', () => act('در حال روشن کردن…', ['start', c.id]), 'wide', { id: 'power' }),
    c.type === 'user' ? null : btn(c.keep ? 'اجازه خاموشی خودکار' : 'همیشه روشن بماند',
      () => act('در حال ذخیره…', ['keep', c.id, c.keep ? 'off' : 'on']), 'wide', { id: 'keep' }),
    c.type === 'user' ? null : c.hidden > 0
      ? btn('برگرداندن آیکون برنامه‌های سیستمی', () => act('در حال برگرداندن…', ['untidy', c.id],
        out => toast(`${fa(countsOf(out)[0])} آیکون برگشت`)), 'wide', { id: 'untidy' })
      : btn('پنهان کردن آیکون برنامه‌های سیستمی', () => tidySheet(c), 'wide', { id: 'tidy' }),
    btn('پشتیبان‌گیری از همه برنامه‌ها', () => act('در حال پشتیبان‌گیری… ممکن است چند دقیقه طول بکشد',
      ['backup-all', c.id], batchResult), 'wide', { id: 'backup-all' }),
    S.backups.some(b => b.n === c.n) ? btn('بازیابی همه از آخرین پشتیبان‌ها', () => confirmSheet(
      'همه برنامه‌ها بازیابی شوند؟',
      `داده‌های همه برنامه‌های ${cloneTitle(c)} که پشتیبان دارند با آخرین پشتیبانشان جایگزین می‌شود. قبل از هر کدام، یک نسخه «پیش از بازیابی» ساخته می‌شود.`,
      'بازیابی کن', () => act('در حال بازیابی… ممکن است چند دقیقه طول بکشد', ['restore-all', c.id], batchResult), true),
      'wide danger', { id: 'restore-all' }) : null,
    c.type === 'user' ? btn('ورود به این کاربر', () => confirmSheet('ورود به کاربر جدا',
      'برای برگشت، از پنل بالای صفحه کاربر اصلی را انتخاب کنید. اگر دکمه‌اش نبود، گوشی را ریستارت کنید.', 'ورود',
      () => act('در حال تعویض کاربر…', ['switch', c.id])), 'wide', { id: 'switch' }) : null,
    btn('حذف کلون و همه داده‌هایش', () => confirmSheet(`${cloneTitle(c)} حذف شود؟`,
      'همه برنامه‌ها، حساب‌ها و فایل‌های داخل این کلون برای همیشه پاک می‌شود.', 'برای همیشه حذف کن',
      () => act('در حال حذف کلون…', ['delete', c.id]), true), 'wide danger', { id: 'delete' }),
  );
}
function renameSheet(c) {
  const input = h('input', { type: 'text', maxlength: '30', placeholder: 'مثلاً: کار' });
  input.value = c.note;
  openSheet(h('h3', {}, 'نام کلون'), h('p', { class: 'dim' }, 'خالی بگذارید تا همان شماره نمایش داده شود.'), input,
    btn('ذخیره', () => {
      const text = input.value.trim();
      act('در حال ذخیره…', ['note', c.id, text ? encodeNote(text) : '-']);
    }, 'wide primary', { id: 'save' }));
}
function addSheet(c) {
  const chosen = new Set();
  const have = new Set(c.apps.map(a => a.pkg));
  const add = btn('افزودن', () => act('در حال افزودن…', ['add', c.id, ...chosen], out => {
    const failed = lines(out).filter(l => l.startsWith('FAIL ')).map(l => label(l.slice(5)));
    toast(failed.length ? 'اضافه نشد: ' + failed.join('، ') : 'اضافه شد');
  }), 'wide primary', { id: 'doadd', disabled: true });
  S.query = '';
  openSheet(h('h3', {}, 'افزودن برنامه به ' + cloneTitle(c)),
    picker(S.apps.filter(p => !have.has(p)), chosen, () => {
      add.disabled = !chosen.size;
      add.textContent = chosen.size ? `افزودن (${fa(chosen.size)})` : 'افزودن';
    }), add);
}
/** The two numbers at the end of "OK <n> <m>" / "C <clone> <n> <m>". */
const countsOf = out => {
  const f = (lines(out).filter(l => /^(OK|C) /.test(l)).pop() || '').split(' ');
  return [Number(f[f.length - 2]) || 0, Number(f[f.length - 1]) || 0];
};
function tidyToast(out) {
  const [ok, bad] = countsOf(out);
  toast(`${fa(ok)} آیکون پنهان شد` + (bad ? ` · ${fa(bad)} ناموفق` : ''));
}
function tidyAllSheet() {
  confirmSheet('آیکون برنامه‌های سیستمی پنهان شود؟',
    'در همه کلون‌ها، آیکون برنامه‌های سیستمی (مرورگر، دوربین، ماشین‌حساب…) از لانچر پنهان می‌شود. چیزی حذف نمی‌شود، برنامه‌های خودتان دست نمی‌خورند و هر وقت خواستید برمی‌گردانید. کاربر اصلی و پروفایل‌های برنامه‌های دیگر (مثل Island) دست نمی‌خورند.',
    'پنهان کن', () => act('در حال پنهان کردن…', ['tidy-all'], out => {
      const total = lines(out).filter(l => l.startsWith('C ')).reduce((t, l) => t + (Number(l.split(' ')[2]) || 0), 0);
      toast(`${fa(total)} آیکون پنهان شد`);
    }));
}
async function tidySheet(c) {
  closeSheet(); busy('در حال بررسی…');
  let list;
  try { list = lines(await run(['tidy-list', c.id])).filter(l => l.startsWith('T ')).map(l => l.slice(2)); }
  catch (e) { busy(''); errorSheet(e); return; }
  busy('');
  if (!list.length) { toast('آیکون سیستمی دیگری در این کلون نمانده'); return; }
  confirmSheet('آیکون برنامه‌های سیستمی پنهان شود؟',
    `آیکون ${fa(list.length)} برنامه سیستمی (مثل ${list.slice(0, 4).map(label).join('، ')}) از لانچرِ ${cloneTitle(c)} پنهان می‌شود. چیزی حذف نمی‌شود، برنامه‌های خودتان دست نمی‌خورند و هر وقت خواستید برمی‌گردانید.`,
    'پنهان کن', () => act('در حال پنهان کردن…', ['tidy', c.id], tidyToast));
}
function tidyHint() {
  if (!S.clones.some(c => c.type !== 'user' && !c.tidied)) return null;
  return h('div', { class: 'card', id: 'tidy-hint' },
    h('p', {}, 'آیکون برنامه‌های سیستمی (مرورگر، دوربین، ماشین‌حساب…) هنوز در تب «کاری» لانچر دیده می‌شوند.'),
    btn('پنهانشان کن', tidyAllSheet, 'wide primary', { id: 'tidy-hint-go' }));
}
function tidyCard() {
  const auto = S.info.tidy !== '0';
  return h('div', { class: 'card', id: 'tidy' },
    h('h3', {}, 'آیکون‌های سیستمی در کلون‌ها'),
    h('p', { class: 'dim' }, 'اندروید همه برنامه‌های سیستمی رام را در هر کلون هم می‌گذارد و در تب «کاری» لانچر دیده می‌شوند. این‌جا فقط آیکونشان پنهان می‌شود؛ چیزی حذف نمی‌شود.'),
    h('div', { class: 'kv rtl' }, h('span', {}, 'پنهان کردن خودکار در کلون جدید'),
      btn(auto ? 'روشن' : 'خاموش', () => setSetting('tidy', auto ? 0 : 1), 'chip' + (auto ? ' on' : ''), { id: 'tidy-auto' })),
    btn('پنهان کردن در همه کلون‌ها', tidyAllSheet, 'wide', { id: 'tidy-all' }));
}
/** Reports the result of backup-all / restore-all. */
function batchResult(out) {
  const rows = lines(out);
  const done = (rows.filter(l => l.startsWith('DONE ')).pop() || 'DONE 0 0 0').split(' ');
  const ok = Number(done[1]) || 0, bad = Number(done[2]) || 0, skipped = Number(done[3]) || 0;
  const failed = rows.filter(l => l.startsWith('FAIL ')).map(l => l.split(' '));
  if (!failed.length) {
    toast(`${fa(ok)} برنامه انجام شد` + (skipped ? ` · ${fa(skipped)} بدون داده` : ''));
    return;
  }
  openSheet(h('h3', {}, `${fa(ok)} انجام شد، ${fa(bad)} ناموفق`),
    failed.map(([, pkg, code]) => h('p', { class: 'dim' }, `${label(pkg)}: ${ERRORS[code] || code}`)),
    btn('بستن', closeSheet, 'wide primary'));
}
function restoreSheet(c, app) {
  const p = app.pkg;
  const mine = S.backups.filter(b => b.n === c.n && b.pkg === p);
  openSheet(h('h3', {}, `بازیابی ${label(p)} در ${cloneTitle(c)}`),
    mine.length ? h('p', { class: 'dim' }, 'یکی از پشتیبان‌ها را انتخاب کنید:')
      : h('p', { class: 'dim' }, 'برای این برنامه هنوز پشتیبانی نگرفته‌اید.'),
    mine.map(b => h('button', { type: 'button', class: 'row', 'data-stamp': b.stamp, onclick: () => confirmSheet(
      'داده‌ها جایگزین شود؟',
      `داده‌های فعلی ${label(p)} در ${cloneTitle(c)} با پشتیبان «${stampText(b.stamp)}» جایگزین می‌شود. قبلش از داده‌های فعلی یک نسخه «پیش از بازیابی» ساخته می‌شود تا بتوانید برگردید. برنامه‌هایی که ورودشان به قفل سخت‌افزاری گوشی وابسته است، شاید بخواهند دوباره وارد شوند.`,
      'بازیابی کن', () => act('در حال بازیابی…', ['restore', c.id, p, b.stamp], () => toast('بازیابی شد')), true) },
      h('span', { class: 'text' }, h('b', {}, stampText(b.stamp)), h('small', { class: 'fa' }, mb(b.kb))))),
    btn('بستن', closeSheet, 'wide'));
}
function copySheet(c, app) {
  const p = app.pkg;
  const sources = [{ id: '0', name: 'برنامه اصلی گوشی', small: 'فقط خوانده می‌شود' },
    ...S.clones.filter(o => o.id !== c.id && o.apps.some(a => a.pkg === p))
      .map(o => ({ id: o.id, name: cloneTitle(o), small: 'فقط خوانده می‌شود' }))];
  openSheet(h('h3', {}, `کپی داده ${label(p)} به ${cloneTitle(c)}`),
    h('p', { class: 'dim' }, 'داده‌ها را از کجا کپی کنیم؟ مبدأ تغییر نمی‌کند.'),
    sources.map(src => h('button', { type: 'button', class: 'row', 'data-src': src.id, onclick: () => confirmSheet(
      'داده‌ها کپی شود؟',
      `داده‌های ${label(p)} در ${cloneTitle(c)} با داده‌های «${src.name}» جایگزین می‌شود. برنامه مبدأ چند لحظه بسته می‌شود ولی داده‌اش دست نمی‌خورد. از داده‌های فعلی کلون یک نسخه «پیش از بازیابی» ساخته می‌شود. بعضی برنامه‌ها (مثل پیام‌رسان‌ها) اگر یک حساب را هم‌زمان در دو جا ببینند، ممکن است از هر دو خارجتان کنند.`,
      'کپی کن', () => act('در حال کپی…', ['copydata', src.id, c.id, p], () => toast('کپی شد')), true) },
      h('span', { class: 'text' }, h('b', {}, src.name), h('small', { class: 'fa' }, src.small)))),
    btn('بستن', closeSheet, 'wide'));
}
function backupsSheet() {
  const clone = n => { const c = S.clones.find(x => x.n === n); return c ? cloneTitle(c) : 'کلون ' + fa(n); };
  openSheet(h('h3', {}, 'پشتیبان‌ها'),
    S.backups.length ? null : h('p', { class: 'dim' }, 'هنوز پشتیبانی ساخته نشده است.'),
    S.backups.map(b => h('div', { class: 'item', 'data-stamp': b.stamp },
      h('div', { class: 'text' }, h('b', {}, `${label(b.pkg)} · ${clone(b.n)}`),
        h('small', {}, `${stampText(b.stamp)} · ${mb(b.kb)}`)),
      btn('حذف', () => confirmSheet('پشتیبان حذف شود؟', `پشتیبان «${stampText(b.stamp)}» ${label(b.pkg)} برای همیشه پاک می‌شود.`, 'حذف کن',
        () => act('در حال حذف…', ['backup-delete', String(b.n), b.pkg, b.stamp]), true), 'chip danger', { 'data-del': b.stamp }))),
    btn('بستن', closeSheet, 'wide'));
}
function createdSheet(out) {
  const rows = lines(out);
  const [, id, n] = (rows.find(l => l.startsWith('OK ')) || 'OK 0 0').split(' ');
  const clone = S.clones.find(c => c.id === id);
  const failed = rows.filter(l => l.startsWith('FAIL ')).map(l => label(l.slice(5)));
  openSheet(
    h('h3', {}, `کلون ${fa(n)} ساخته شد`),
    failed.length ? h('p', { class: 'dim' }, 'نصب نشد: ' + failed.join('، ')) : null,
    rows.includes('WARN start') ? h('p', { class: 'dim' }, 'کلون هنوز روشن نشده است. یک بار گوشی را ریستارت کنید.') : null,
    clone && canPin(clone) ? clone.apps.map(a => h('div', {}, appRow(a.pkg, false, () => appSheet(clone, a)), pinButton(clone, a.pkg))) : null,
    clone && clone.type === 'user' ? h('p', { class: 'dim' }, 'برای استفاده، روی برنامه بزنید و «ورود به کاربر و باز کردن» را انتخاب کنید.') : null,
    btn('تمام', closeSheet, 'wide', { id: 'done' }),
  );
}

/* ---------- views ---------- */
function clonesView() {
  if (!S.clones.length) {
    const art = document.querySelector('nav [data-tab=clones] svg').cloneNode(true);
    return [h('div', { class: 'empty' }, art, h('h3', {}, 'هنوز کلونی نساخته‌اید'),
      h('p', { class: 'dim' }, 'یک نسخه دوم، سوم و بیشتر از برنامه‌هایتان بسازید.'),
      btn('ساخت اولین کلون', () => go('new'), 'primary wide', { id: 'first' }))];
  }
  return [tidyHint(), ramCard(), ...S.clones.map(c => {
    const state = c.paused ? ['paused', 'متوقف'] : c.running ? ['on', 'روشن'] : ['', 'خاموش'];
    const use = S.ram.by[c.id];
    const memory = c.running && use && use.procs ? ' · ' + mb(use.kb) : '';
    return h('article', { class: 'card', 'data-id': c.id },
      h('div', { class: 'head' }, h('div', { class: 'num' }, fa(c.n)),
        h('div', { class: 'title' }, h('h3', {}, cloneTitle(c)),
          h('small', {}, h('i', { class: 'dot ' + state[0] }),
            `${state[1]} · ${TYPES[c.type].name}${memory}${c.keep ? ' · همیشه روشن' : ''}`)),
        btn('⋮', () => cloneSheet(c), 'round more', { 'aria-label': 'گزینه‌ها' })),
      h('div', { class: 'grid' },
        c.apps.map(a => h('button', { type: 'button', class: 'tile' + (a.frozen ? ' frozen' : ''), 'data-pkg': a.pkg, onclick: () => appSheet(c, a) },
          icon(a.pkg, c.n), h('span', { class: 'name' }, label(a.pkg)))),
        h('button', { type: 'button', class: 'tile add', onclick: () => addSheet(c) },
          h('span', { class: 'ico' }, '+'), h('span', { class: 'name' }, 'افزودن'))));
  })];
}
function ramCard() {
  const r = S.ram;
  if (!r.total) return null;
  const mine = S.clones.reduce((t, c) => t + ((r.by[c.id] || {}).kb || 0), 0);
  const used = Math.max(0, r.total - r.avail);
  const width = kb => Math.min(100, Math.round(kb * 100 / r.total));
  return h('div', { class: 'card', id: 'ram' },
    h('div', { class: 'kv rtl' }, h('span', {}, 'رم آزاد گوشی'), h('span', {}, `${gb(r.avail)} از ${gb(r.total)}`)),
    h('div', { class: 'bar', 'aria-hidden': 'true' },
      h('i', { class: 'c', style: `width:${width(mine)}%` }), h('i', { class: 'o', style: `width:${width(Math.max(0, used - mine))}%` })),
    h('div', { class: 'kv rtl' }, h('span', {}, 'مصرف همه کلون‌ها'), h('span', {}, mb(mine))),
    r.avail < r.total * 0.15
      ? h('p', { class: 'warn' }, 'رم کم است. کلون‌های بدون استفاده را خاموش کنید یا «خاموشی خودکار» را در تنظیمات روشن کنید.') : null);
}
function drawBar() {
  const bar = $('bar');
  bar.hidden = S.tab !== 'new';
  if (bar.hidden) return;
  const reason = fullReason(S.type);
  const count = S.selected.size;
  bar.replaceChildren(btn(reason || (count ? `ساخت کلون با ${fa(count)} برنامه` : 'برنامه‌ها را انتخاب کنید'),
    () => act('در حال ساخت کلون… ممکن است تا یک دقیقه طول بکشد', ['create', S.type, ...S.selected], out => {
      S.selected.clear();
      S.query = '';
      go('clones');
      createdSheet(out);
    }), 'primary', { id: 'create', disabled: Boolean(reason) || !count }));
}
function whyFull() {
  const reason = fullReason(S.type);
  if (!reason) return null;
  if (S.clones.length >= softLimit()) {
    return h('div', { class: 'card', id: 'whyfull' },
      h('p', {}, `به سقفی که تعیین کرده‌اید رسیده‌اید: ${fa(S.clones.length)} از ${fa(softLimit())}.`),
      btn('تغییر سقف', () => go('settings'), 'wide', { id: 'tosettings' }));
  }
  const others = S.foreign.filter(f => f.type === (S.type === 'profile' ? 'managed' : 'clone'))
    .map(f => `${f.name} (شماره ${fa(f.id)})`);
  const parts = [];
  if (S.type === 'profile') {
    parts.push(h('p', {}, `ظرفیت «هم‌زمان» پر است: ${fa(S.info.managed_total || 0)} از ${fa(activeLimit())}.`));
    if (others.length) parts.push(h('p', { class: 'dim' }, 'این پروفایل‌ها جا را گرفته‌اند و ماژول به آن‌ها دست نمی‌زند: ' + others.join('، ')));
    if (S.info.overlay_file === '1') {
      parts.push(h('p', { class: 'dim' }, 'افزایش ظرفیت روشن است، ولی هنوز اعمال نشده. گوشی را ریستارت کنید.'));
    } else {
      parts.push(h('p', { class: 'dim' }, 'می‌توانید ظرفیت را از تنظیمات بیشتر کنید، یا نوع دیگری بسازید.'),
        btn('رفتن به تنظیمات', () => go('settings'), 'wide', { id: 'tosettings' }));
    }
  } else {
    parts.push(h('p', {}, '«کلون سیستمی» فقط یکی ممکن است.'));
    if (others.length) parts.push(h('p', { class: 'dim' }, 'پروفایل دیگری آن را گرفته است: ' + others.join('، ')));
  }
  return h('div', { class: 'card', id: 'whyfull' }, ...parts);
}
function newView() {
  return [
    h('h2', {}, '۱. نوع کلون'),
    ['profile', 'clone', 'user'].map(t => {
      const reason = fullReason(t);
      const quota = t === 'profile' ? ` (${fa(S.info.managed_total || 0)} از ${fa(activeLimit())})` : '';
      return h('button', { type: 'button', class: 'type' + (S.type === t ? ' sel' : ''), 'data-type': t, onclick: () => { S.type = t; S.typeTouched = true; render(); } },
        h('b', {}, TYPES[t].name + quota, h('span', { class: 'tag' }, reason || TYPES[t].tag)), h('small', {}, TYPES[t].text));
    }),
    whyFull(),
    h('h2', {}, '۲. برنامه‌ها'),
    h('div', { class: 'chips' },
      btn('نمایش برنامه‌های سیستمی', () => { S.system = !S.system; refresh(); }, 'chip' + (S.system ? ' on' : ''), { id: 'system' }),
      btn('پاک کردن انتخاب', () => { S.selected.clear(); render(); }, 'chip', { id: 'none' })),
    h('div', { class: 'card' }, picker(S.apps, S.selected, drawBar)),
  ];
}
function quotaCard() {
  const i = S.info;
  const on = i.overlay_file === '1', limit = activeLimit(), applied = limit >= TARGET;
  const row = (k, v) => h('div', { class: 'kv' }, h('span', {}, k), h('span', {}, v));
  const parts = [h('h3', {}, 'سقف خود اندروید'),
    h('p', { class: 'dim' }, 'اندروید به‌صورت پیش‌فرض تعداد کمی کلون هم‌زمان اجازه می‌دهد. این بخش آن را بالا می‌برد.'),
    row('سقف فعلی', fa(limit)), row('پروفایل‌های موجود', fa(i.managed_total || 0)),
    row('فایل افزایش ظرفیت', on ? 'گذاشته شده' : 'خاموش'),
    row('وضعیت در اندروید', { 1: 'فعال', 0: 'غیرفعال' }[i.overlay_active] || 'دیده نشد')];
  if (i.overlay_auto_off === '1') {
    parts.push(h('p', { class: 'warn' }, 'بعد از یک بوت ناموفق، افزایش ظرفیت خودکار خاموش شد.'));
  }
  if (!on) {
    parts.push(h('p', { class: 'dim' }, `سقف را از ${fa(limit)} به ${fa(TARGET)} می‌رسانیم. برای اعمال، یک ریستارت لازم است.`),
      btn(`افزایش سقف به ${fa(TARGET)}`, quotaOnSheet, 'primary wide', { id: 'quota-on' }));
  } else if (!applied) {
    parts.push(h('p', { class: 'dim' }, 'هنوز اعمال نشده. گوشی را ریستارت کنید. اگر بعد از ریستارت هم تغییری نکرد، گزارش را ذخیره کنید و برای من بفرستید.'),
      btn('ریستارت', rebootSheet, 'primary wide', { id: 'quota-reboot' }),
      btn('خاموش کردن', () => act('در حال خاموش کردن…', ['overlay', 'off'], () => toast('خاموش شد. با ریستارت اعمال می‌شود.')), 'wide', { id: 'quota-off' }));
  } else {
    parts.push(h('p', { class: 'dim' }, 'روشن است و اعمال شده.'),
      btn('خاموش کردن', () => act('در حال خاموش کردن…', ['overlay', 'off'], () => toast('خاموش شد. با ریستارت اعمال می‌شود.')), 'wide', { id: 'quota-off' }));
  }
  parts.push(h('p', { class: 'dim' }, 'هر کلون روشن رم و باتری مصرف می‌کند. تعداد واقعی را با «سقف تعداد کلون‌ها» خودتان تعیین می‌کنید.'));
  return h('div', { class: 'card', id: 'quota' }, ...parts);
}
function quotaOnSheet() {
  confirmSheet('ظرفیت پروفایل‌ها بیشتر شود؟',
    `یک فایل تنظیمات کوچک به سیستم اضافه می‌شود و بعد از ریستارت، سقف از ${fa(activeLimit())} به ${fa(TARGET)} می‌رسد. اگر گوشی بعد از آن بالا نیامد، ماژول در بوت بعدی خودش آن را خاموش می‌کند. اگر باز هم نشد، ماژول را از حالت امن KernelSU غیرفعال کنید.`,
    'روشن کن', () => act('در حال اعمال…', ['overlay', 'on'], () => toast('انجام شد. برای اعمال، گوشی را ریستارت کنید.')));
}
async function setSetting(key, value) {
  const before = S.info[key];
  S.info[key] = String(value);      // shown at once; a failure puts the old value back
  render();
  try { await run(['set', key, String(value)]); }
  catch (e) { S.info[key] = before; render(); errorSheet(e); }
}
function limitCard() {
  const soft = softLimit(), max = Number(S.info.maxclones) || TARGET, android = activeLimit();
  const bump = d => setSetting('softlimit', Math.min(max, Math.max(1, softLimit() + d)));
  return h('div', { class: 'card', id: 'limit' },
    h('h3', {}, 'سقف تعداد کلون‌ها'),
    h('p', { class: 'dim' }, `خودتان تعیین می‌کنید حداکثر چند کلون ساخته شود (تا ${fa(max)}).`),
    h('div', { class: 'stepper' },
      btn('−', () => bump(-1), 'round', { id: 'limit-down', 'aria-label': 'کمتر', disabled: soft <= 1 }),
      h('b', { id: 'limit-value' }, fa(soft)),
      btn('+', () => bump(1), 'round', { id: 'limit-up', 'aria-label': 'بیشتر', disabled: soft >= max })),
    h('div', { class: 'kv rtl' }, h('span', {}, 'کلون‌های موجود'), h('span', {}, fa(S.clones.length))),
    soft > android
      ? h('p', { class: 'dim', id: 'limit-note' }, `اندروید فعلاً فقط ${fa(android)} پروفایل هم‌زمان اجازه می‌دهد. برای بیشتر، پایین‌تر «افزایش سقف اندروید» را روشن کنید.`) : null,
    S.clones.length > soft
      ? h('p', { class: 'dim' }, 'کلون‌های موجود بیشتر از سقف است. چیزی حذف نمی‌شود، فقط کلون جدید ساخته نمی‌شود.') : null);
}
function powerCard() {
  const i = S.info, mins = Number(i.autostop) || 0, start = i.autostart !== '0';
  const chip = (m, text) => btn(text, () => setSetting('autostop', m), 'chip' + (mins === m ? ' on' : ''), { 'data-stop': m });
  return h('div', { class: 'card', id: 'power' },
    h('h3', {}, 'رم و باتری'),
    h('div', { class: 'kv rtl' }, h('span', {}, 'روشن شدن کلون‌ها بعد از ریستارت'),
      btn(start ? 'روشن' : 'خاموش', () => setSetting('autostart', start ? 0 : 1), 'chip' + (start ? ' on' : ''), { id: 'autostart' })),
    h('p', { class: 'dim' }, 'اگر خاموش باشد، کلون‌ها تا وقتی خودتان روشنشان نکنید رم مصرف نمی‌کنند، ولی پیام‌هایشان هم نمی‌آید.'),
    h('p', {}, 'خاموش شدن خودکار کلونِ بی‌استفاده'),
    h('div', { class: 'chips wrap' }, chip(0, 'هیچ‌وقت'), chip(5, '۵ دقیقه'), chip(15, '۱۵ دقیقه'),
      chip(30, '۳۰ دقیقه'), chip(60, '۱ ساعت'), chip(180, '۳ ساعت')),
    h('p', { class: 'dim' }, 'فقط کلونی خاموش می‌شود که برنامه‌اش باز نیست، آهنگ یا تماس ندارد و «همیشه روشن» هم نشده باشد. کلون خاموش پیام جدید نمی‌گیرد و برای باز کردن از آیکون صفحه اصلی، اول باید روشن شود.'));
}
function backupCard() {
  const row = (k, v) => h('div', { class: 'kv' }, h('span', {}, k), h('span', {}, v));
  const total = S.backups.reduce((t, b) => t + b.kb, 0);
  return h('div', { class: 'card', id: 'backups' },
    h('h3', {}, 'پشتیبان داده‌ها'),
    row('تعداد پشتیبان‌ها', fa(S.backups.length)), row('حجم', S.backups.length ? mb(total) : '—'),
    row('پوشه', S.info.backup_dir || '?'),
    h('p', { class: 'dim' }, 'پشتیبان‌ها داده خصوصی برنامه‌ها (مثل پیام‌ها) را دارند. جای دیگری نفرستیدشان. پشتیبان‌گیری از خود برنامه در منوی هر برنامه داخل کلون است.'),
    btn('مدیریت پشتیبان‌ها', backupsSheet, 'wide', { id: 'manage-backups' }));
}
function settingsView() {
  const i = S.info;
  const row = (k, v) => h('div', { class: 'kv' }, h('span', {}, k), h('span', {}, v));
  const others = S.foreign.map(f => f.name).join('، ');
  return [
    limitCard(),
    tidyCard(),
    powerCard(),
    quotaCard(),
    backupCard(),
    h('div', { class: 'card' }, h('h3', {}, 'دستگاه'),
      row('اندروید', i.android || '?'), row('مدل', i.device || '?'),
      others ? row('پروفایل‌های دیگر', others) : null,
      row('برنامه آیکون‌ساز', i.helper ? 'نصب شده' : 'با اولین آیکون نصب می‌شود'),
      i.helper_error ? h('p', { class: 'warn', id: 'helper-error' }, 'آخرین خطای برنامه آیکون‌ساز: ' + i.helper_error) : null,
      row('نسخه ماژول', i.version || '?')),
    h('div', { class: 'card' }, h('h3', {}, 'ابزارها'),
      btn('ذخیره گزارش خطا', saveLog, 'wide', { id: 'log' }),
      btn('ریستارت گوشی', rebootSheet, 'wide danger', { id: 'reboot' })),
    h('div', { class: 'card' }, h('h3', {}, 'خوب است بدانید'),
      h('ul', {},
        h('li', {}, 'کلون‌های هم‌زمان در بخش «کاری» کشوی برنامه‌ها هم دیده می‌شوند.'),
        h('li', {}, 'پروفایل‌هایی که برنامه‌های دیگر ساخته‌اند (مثل Island) در این فهرست نمی‌آیند و ماژول به آن‌ها دست نمی‌زند.'),
        h('li', {}, 'VPN گوشی معمولاً روی کلون‌ها اعمال نمی‌شود. برنامه VPN را هم به کلون اضافه و داخل آن وصل کنید.'),
        h('li', {}, 'برنامه‌ای که به سرویس گوگل نیاز دارد، شاید لازم باشد microG داخل کلون هم تنظیم شود.'),
        h('li', {}, 'حذف ماژول، کلون‌ها را پاک نمی‌کند. اول از همین‌جا حذفشان کنید.'),
        h('li', {}, 'برنامه‌های بانکی ممکن است داخل کلون یا روی گوشی روت اجرا نشوند.'))),
  ];
}
function rebootSheet() {
  confirmSheet('گوشی ریستارت شود؟', 'کارهای ذخیره‌نشده را قبلش ذخیره کنید.', 'ریستارت', () => {
    closeSheet();
    run(['reboot']).catch(errorSheet);
  }, true);
}
function banners() {
  const i = S.info;
  const out = [];
  const on = i.overlay_file === '1', applied = activeLimit() >= TARGET;
  if (on !== applied && (on || i.overlay_active === '1')) {
    out.push(h('div', { class: 'banner', id: 'needreboot' },
      on ? 'برای اعمال ظرفیت جدید، ریستارت لازم است.' : 'برای برگشتن ظرفیت به حالت قبل، ریستارت لازم است.',
      btn('ریستارت', rebootSheet)));
  }
  return out;
}
function render() {
  const total = S.clones.reduce((sum, c) => sum + c.apps.length, 0);
  $('subtitle').textContent = `${fa(S.clones.length)} کلون · ${fa(total)} برنامه`;
  $('banners').replaceChildren(...banners());
  const view = { clones: clonesView, new: newView, settings: settingsView }[S.tab]();
  $('view').replaceChildren(...view.flat().filter(Boolean));
  for (const b of document.querySelectorAll('nav button')) b.classList.toggle('on', b.dataset.tab === S.tab);
  drawBar();
}
function go(tab) {
  if (S.tab !== tab) { S.tab = tab; S.query = ''; window.scrollTo(0, 0); }
  render();
}

/** Uses the system accent colour when the manager does not provide its own theme. */
async function accent() {
  if (getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()) return;
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  try {
    const m = /#(?:ff)?([0-9a-f]{6})\b/i.exec(await run(['accent', dark ? 'dark' : 'light']));
    if (m) document.documentElement.style.setProperty('--accent', '#' + m[1]);
  } catch (e) { /* keep the built-in colour */ }
}

$('refresh').onclick = () => refresh();
$('sheet').querySelector('.scrim').onclick = closeSheet;
for (const b of document.querySelectorAll('nav button')) b.onclick = () => { if (S.loaded) go(b.dataset.tab); };

if (!window.ksu) {
  $('subtitle').textContent = '';
  $('view').replaceChildren(h('div', { class: 'card' }, 'این صفحه را از داخل برنامه KernelSU باز کنید.'));
} else {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', accent);
  refresh().then(accent);
}
