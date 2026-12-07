'use strict';
(function () {
 const banks = ['HDFC', 'Axis'];
 const backupKey = 'd4-statement-reconciliation-backup';
 const dateOf = entry => String(entry.date || entry.created || entry.when || entry.timestamp || '').slice(0, 10);
 const cents = value => Math.round(Number(value) * 100);
 const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(value + 'T12:00:00Z').toJSON()?.slice(0, 10) === value;
 const validCents = value => Number.isSafeInteger(value) && Math.abs(value) <= 1e14;
 const isMovement = row => ['Income', 'Expense', 'Transfer'].includes(row.type);
 const signature = row => JSON.stringify([row.bank, row.date, row.type, row.cents, row.category]);
 const matchKey = row => JSON.stringify([row.bank, row.date, row.type, row.cents, row.to]);
 const rowId = row => 'statement-' + row.bank.toLowerCase() + '-' + row.date + '-' + row.ref;

 function readStatement(bytes) {
  const text = new TextDecoder().decode(bytes);
  let doc;
  if (text.startsWith('%PDF-')) {
   const marker = text.match(/\n%D4-RECONCILE-1 ([A-Za-z0-9+/=]+)\r?\n/);
   if (!marker) throw Error('The PDF is missing its import data. Choose the D4 correction JSON file.');
   doc = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Uint8Array.from(atob(marker[1]), c => c.charCodeAt(0))));
  } else {
   const file = JSON.parse(text);
   if (file?.format === 'd4-bank-statement-patch') return {...file.statement, bankPatch:true};
   if (file?.format === 'd4-statement-correction-review') return readReview(file.statement);
   if (file?.format !== 'd4-statement-correction') throw Error('Choose a D4 statement correction file.');
   doc = file.statement;
  }
  if (doc?.version !== 1 || ![doc.from,doc.to,doc.asOf].every(validDate) || doc.from > doc.to || doc.to > doc.asOf ||
      !banks.every(bank => validCents(doc.closing?.[bank]) && validCents(doc.opening?.[bank])) ||
      !Array.isArray(doc.rows) || !doc.rows.length || doc.rows.length > 2000 ||
      !Array.isArray(doc.aliases) || doc.aliases.length > 2000) throw Error('Invalid reconciliation data.');
  const validRow = row => row && banks.includes(row.bank) && validDate(row.date) && validCents(row.cents) && row.cents > 0 && isMovement(row);
  const invalid = doc.rows.some(row => !validRow(row) || row.date < doc.from || row.date > doc.to ||
   typeof row.note !== 'string' || row.note.length > 200 || !/^[a-z0-9-]{1,30}$/i.test(row.ref) ||
   !validCents(row.before) || !validCents(row.after) ||
   row.after - row.before !== (row.type === 'Income' ? row.cents : -row.cents) ||
   (row.type === 'Transfer' ? !banks.includes(row.to) || row.to === row.bank ||
     !validCents(row.toBefore) || !validCents(row.toAfter) || row.toAfter - row.toBefore !== row.cents : row.to !== undefined));
  if (invalid || new Set(doc.rows.map(rowId)).size !== doc.rows.length || doc.aliases.some(row =>
   !validRow(row) || row.date <= doc.to || row.date > doc.asOf || row.type === 'Transfer' ||
   typeof row.category !== 'string' || row.category.length > 80)) throw Error('Invalid transaction details in this file.');
  return {...doc, reviewImport:false};
 }

 function readReview(doc) {
  const accounts = ['HDFC', 'Kotak Mahindra Bank'];
  if (doc?.version !== 1 || !validDate(doc.fromDate) || !validDate(doc.toDate) ||
      doc.fromDate > doc.toDate || doc.unit !== 'paise' ||
      !validCents(doc.closing?.[accounts[1]]) || doc.closingAsOf !== doc.toDate ||
      !Array.isArray(doc.rows) || !doc.rows.length || doc.rows.length > 2000 ||
      !Array.isArray(doc.existingEntryMatches) || doc.existingEntryMatches.length > 2000) {
   throw Error('Invalid Kotak correction data.');
  }
  const validMovement = row => row && accounts.includes(row.bank) && validDate(row.date) &&
   validCents(row.cents) && row.cents > 0 && isMovement(row);
  const validBalance = (before, after, delta) => validCents(before) && validCents(after) && after - before === delta;
  const refs = new Set(doc.rows.map(row => row?.ref));
  const invalid = doc.rows.some(row => !validMovement(row) || row.date < doc.fromDate || row.date > doc.toDate ||
   typeof row.ref !== 'string' || !/^[a-z0-9-]{1,30}$/i.test(row.ref) ||
   typeof row.note !== 'string' || row.note.length > 200 ||
   (row.type === 'Transfer'
    ? row.bank !== accounts[0] || row.to !== accounts[1] || !validBalance(row.toBefore, row.toAfter, row.cents)
    : row.to !== undefined || (row.bank === accounts[1] &&
      !validBalance(row.before, row.after, row.type === 'Income' ? row.cents : -row.cents))));
  if (invalid || refs.size !== doc.rows.length || doc.existingEntryMatches.some(row =>
   !validMovement(row) || row.type === 'Transfer' || row.date < doc.fromDate ||
   typeof row.category !== 'string' || row.category.length > 80 || typeof row.reviewRequired !== 'boolean' ||
   !Array.isArray(row.candidateRefs) || row.candidateRefs.some(ref => !refs.has(ref)) ||
   (!row.reviewRequired && row.candidateRefs.length !== 1))) {
   throw Error('Invalid Kotak transaction details.');
  }
  return {...doc, from:doc.fromDate, to:doc.toDate, reviewImport:true};
 }

 function reconcileReview(original, doc) {
  const next = JSON.parse(original);
  const kotak = 'Kotak Mahindra Bank';
  const accountPatterns = new Map([['HDFC', /^hdfc(?: bank)?$/i], [kotak, /^kotak(?: mahindra)?(?: bank)?$/i]]);
  const accounts = new Map([...accountPatterns].map(([name, pattern]) => {
   const matches = next.banks.filter(account => pattern.test(String(account.name).trim()));
   if (matches.length !== 1) throw Error('This correction needs one ' + name + ' account in DIG UP.');
   return [name, matches[0]];
  }));
  const nameOf = (id, name) => [...accounts].find(([key, account]) => id
   ? String(account.id) === String(id) : accountPatterns.get(key).test(String(name).trim()))?.[0];
  const existing = next.entries.map(entry => ({
   entry, bank:nameOf(entry.bankId, entry.bank || entry.fromBank),
   to:entry.type === 'Transfer' ? nameOf(entry.toBankId, entry.toBank) : undefined,
   date:dateOf(entry), cents:cents(entry.amount), type:entry.type,
   category:String(entry.category || '').split(/\s+[-·+]\s+/)[0]
  }));
  const aliases = new Map();
  const held = new Set();
  let linked = 0;
  for (const alias of doc.existingEntryMatches) {
   const matches = existing.filter(item => signature(item) === signature(alias));
   if (!matches.length) continue;
   linked++;
   if (alias.reviewRequired || matches.length !== 1) {
    const related = alias.candidateRefs.length ? alias.candidateRefs :
     doc.rows.filter(row => row.bank === alias.bank && row.type === alias.type && row.cents === alias.cents).map(row => row.ref);
    related.forEach(ref => held.add(ref));
   } else {
    const [ref] = alias.candidateRefs;
    aliases.set(ref, [...(aliases.get(ref) || []), matches[0]]);
   }
  }
  const candidates = doc.rows.map(row => {
   const match = existing.filter(item => item.entry.id === rowId(row) || matchKey(item) === matchKey(row));
   return [...new Set([...match, ...(aliases.get(row.ref) || [])])];
  });
  const uses = new Map();
  for (const matches of candidates) for (const item of matches) uses.set(item, (uses.get(item) || 0) + 1);
  let updated = 0, added = 0, skipped = 0;
  const replacements = new Map();
  const inserts = [];
  if (!linked && !candidates.some(matches => matches.length)) {
   throw Error('No matching statement entries. Open the DIG UP profile for this statement before applying it.');
  }
  doc.rows.forEach((row, index) => {
   const matches = candidates[index];
   if (held.has(row.ref) || matches.length > 1 || (matches.length === 1 && uses.get(matches[0]) > 1)) {
    skipped++;
    return;
   }
   const old = matches[0]?.entry;
   const account = accounts.get(row.bank);
   const target = accounts.get(row.to);
   const entry = {
    ...old, id:old?.id || rowId(row), bankId:account.id, bank:account.name,
    amount:row.cents / 100, type:row.type, date:row.date,
    created:old && dateOf(old) === row.date ? old.created || row.date + 'T12:00:00' : row.date + 'T12:00:00',
    note:old?.note || row.note, category:old?.category || (target ? 'Transfer' : 'Other')
   };
   if (row.before !== undefined) {
    entry.balanceBefore = row.before / 100;
    entry.balanceAfter = row.after / 100;
   }
   if (target) Object.assign(entry, {
    fromBank:account.name, toBankId:target.id, toBank:target.name,
    toBalanceBefore:row.toBefore / 100, toBalanceAfter:row.toAfter / 100
   });
   if (old) { replacements.set(old, entry); updated++; }
   else { inserts.push(entry); added++; }
  });
  next.entries = [...next.entries.map(entry => replacements.get(entry) || entry), ...inserts]
   .sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  return {next, updated, added, skipped, statementClosing:doc.closing[kotak] / 100};
 }

 function reconcileBankPatch(original, doc) {
  if (doc.version !== 1 || !validDate(doc.from) || !validDate(doc.to) || doc.from > doc.to ||
      !Array.isArray(doc.changes) || !doc.changes.length || doc.changes.length > 2000 ||
      !banks.every(bank => validCents(doc.closing?.[bank]))) throw Error('Invalid bank correction data.');
  const next = JSON.parse(original);
  const accounts = new Map(banks.map(bank => {
   const matches = next.banks.filter(account => new RegExp('^' + bank + '(?: Bank)?$', 'i').test(String(account.name).trim()));
   if (matches.length !== 1) throw Error('This correction needs one ' + bank + ' account in DIG UP.');
   return [String(matches[0].id), {bank, account:matches[0]}];
  }));
  const scoped = entry => entry && accounts.has(String(entry.bankId)) && isMovement(entry) &&
   validDate(dateOf(entry)) && dateOf(entry) >= doc.from && dateOf(entry) <= doc.to &&
   validCents(cents(entry.amount)) && cents(entry.amount) > 0 &&
   (entry.type !== 'Transfer' || accounts.has(String(entry.toBankId)));
  const fields = entry => JSON.stringify([dateOf(entry), entry.type, String(entry.bankId), String(entry.toBankId || ''),
   cents(entry.amount), entry.category, entry.note, entry.balanceBefore, entry.balanceAfter,
   entry.toBalanceBefore, entry.toBalanceAfter]);
  const ids = new Set();
  let updated = 0, added = 0;
  for (const change of doc.changes) {
   const {before, after} = change || {};
   if (!scoped(after) || typeof after.id !== 'string' || !after.id || ids.has(after.id) ||
       (before !== null && (!scoped(before) || before.id !== after.id))) throw Error('Invalid correction entry.');
   ids.add(after.id);
   const matches = next.entries.filter(entry => entry.id === after.id);
   if (matches.length > 1) throw Error('More than one matching entry. No correction was applied.');
   const current = matches[0];
   if (current && fields(current) === fields(after)) continue;
   if (before === null && !current) {
    if (next.entries.some(entry => scoped(entry) && matchKey({...entry, date:dateOf(entry), cents:cents(entry.amount),
      bank:String(entry.bankId), to:String(entry.toBankId || '')}) ===
      matchKey({...after, date:dateOf(after), cents:cents(after.amount), bank:String(after.bankId), to:String(after.toBankId || '')}))) {
     throw Error('A similar entry was added after the backup. No correction was applied.');
    }
    next.entries.push(after);
    added++;
   } else if (current && before && fields(current) === fields(before)) {
    Object.assign(current, after);
    updated++;
   } else throw Error('An entry changed after the backup. No correction was applied.');
  }
  const balances = {...doc.closing};
  for (const entry of next.entries) {
   if (dateOf(entry) <= doc.to || !isMovement(entry)) continue;
   const from = accounts.get(String(entry.bankId));
   const to = entry.type === 'Transfer' ? accounts.get(String(entry.toBankId)) : undefined;
   if (!from && !to) continue;
   const amount = cents(entry.amount);
   if (!validCents(amount) || amount < 0) throw Error('A later entry has an invalid amount.');
   if (from) balances[from.bank] += entry.type === 'Income' ? amount : -amount;
   if (to) balances[to.bank] += amount;
  }
  next.entries.sort((a,b) => dateOf(a).localeCompare(dateOf(b)));
  const totals = {};
  for (const {bank,account} of accounts.values()) {
   if (!validCents(balances[bank])) throw Error('Reconciled balance exceeds supported limits.');
   totals[bank] = account.balance = balances[bank] / 100;
  }
  return {next, totals, updated, added};
 }

 function reconcile(original, doc) {
  if (doc.bankPatch) return reconcileBankPatch(original, doc);
  if (doc.reviewImport) return reconcileReview(original, doc);
  const next = JSON.parse(original);
  const accounts = new Map();
  for (const bank of banks) {
   const matches = next.banks.filter(account => new RegExp('^' + bank + '(?: Bank)?$', 'i').test(String(account.name).trim()));
   if (matches.length !== 1) throw Error('This correction needs one ' + bank + ' account in DIG UP.');
   accounts.set(bank, matches[0]);
  }
  const names = new Map([...accounts].map(([bank, account]) => [String(account.id), bank]));
  const bankOf = (id, name) => names.get(String(id)) ||
   (!id ? banks.find(bank => new RegExp('^' + bank + '(?: Bank)?$', 'i').test(String(name).trim())) : undefined);
  const goaPlans = next.plans.map((plan, index) => ({plan,index}))
   .filter(({plan}) => plan.kind !== 'savingGoal' && /goa/i.test(plan.name || ''));
  if (goaPlans.length > 1) throw Error('More than one Goa plan exists. Keep one Goa plan before applying this correction.');
  const goa = goaPlans[0] || {
   index:next.plans.length,
   plan:{name:'Goa Trip',target:0,actualSpent:0,planEntries:[],tripPlanId:'goa-' + doc.from,dueDate:doc.to}
  };
  if (!goaPlans.length) next.plans.push(goa.plan);
  const tripPlanId = String(goa.plan.tripPlanId || 'plan-index-' + goa.index);
  const aliases = new Map();
  for (const row of doc.aliases) aliases.set(signature(row), (aliases.get(signature(row)) || 0) + 1);
  const pending = new Map();
  const keep = [];
  const later = new Map(banks.map(bank => [bank, 0]));
  const bankRows = new Set(doc.rows.map(rowId));
  let replaced = 0;
  let outside = 0;

  for (const entry of next.entries) {
   const bank = bankOf(entry.bankId, entry.bank || entry.fromBank);
   const to = entry.type === 'Transfer' ? bankOf(entry.toBankId, entry.toBank) : undefined;
   const date = dateOf(entry);
   const amount = cents(entry.amount);
   const category = String(entry.category || '').split(/\s+[-·+]\s+/)[0];
   const candidate = {bank,to,date,type:entry.type,cents:amount,category};
   const key = signature(candidate);
   const scoped = bank && isMovement(entry) && (entry.type !== 'Transfer' || to) && date >= doc.from && date <= doc.to;
   const misplaced = (aliases.get(key) || 0) > 0;
   if (misplaced) { aliases.set(key, aliases.get(key) - 1); outside++; }
   if (scoped || misplaced || bankRows.has(String(entry.id))) {
    const match = matchKey(candidate);
    if (!pending.has(match)) pending.set(match, []);
    pending.get(match).push(entry);
    replaced++;
    continue;
   }
   if (date > doc.asOf && isMovement(entry)) {
    if ((bank || to) && !validCents(amount)) throw Error('A later transaction has an invalid amount.');
    if (bank) later.set(bank, later.get(bank) + (entry.type === 'Income' ? amount : -amount));
    if (to) later.set(to, later.get(to) + amount);
   }
   keep.push(entry);
  }

  let updated = 0;
  for (const row of doc.rows) {
   const old = pending.get(matchKey(row))?.shift() || {};
   if (old.id) updated++;
   const account = accounts.get(row.bank);
   const target = accounts.get(row.to);
   keep.push({
    ...old,
    id:old.id || rowId(row), bankId:account.id, bank:account.name, type:row.type,
    ...(target ? {fromBank:account.name,toBankId:target.id,toBank:target.name,
     toBalanceBefore:row.toBefore/100,toBalanceAfter:row.toAfter/100} : {}),
    balanceBefore:row.before/100,balanceAfter:row.after/100,
    amount:row.cents/100,date:row.date,created:row.date+'T12:00:00',
    note:old.note ? (/\bGoa\b/i.test(old.note) ? old.note : 'Goa · ' + old.note) : row.note,
    category:'Travel',tripCategory:'Travel',tripPlanId,tripLinked:row.type === 'Expense',statementGoa:true
   });
  }
  next.entries = keep.sort((a,b) => dateOf(a).localeCompare(dateOf(b)));
  const totals = {};
  for (const [bank,account] of accounts) {
   const balance = doc.closing[bank] + later.get(bank);
   if (!validCents(balance)) throw Error('Reconciled balance exceeds supported limits.');
   account.balance = balance/100;
   totals[bank] = account.balance;
  }
  return {next,totals,replaced,updated,outside};
 }

 if (typeof module !== 'undefined' && module.exports) {
  module.exports = {readStatement,reconcile};
  return;
 }
 window.openStatementReconciliation = function () {
  showSheet('Statement Auto-Correction',
   '<form id="statement-reconcile-form"><p>Choose a D4 correction file and tap Submit. The app saves a backup before applying the correction.</p>' +
   '<input type="file" id="statement-reconcile-file" accept=".json,.pdf,application/json,application/pdf" style="max-width:100%" required>' +
   '<div style="margin-top:12px"><button type="submit" class="button" id="statement-reconcile-submit" disabled>Submit</button></div></form>' +
   '<p role="status" id="statement-reconcile-status"></p><div id="statement-reconcile-preview"></div>' +
   '<button type="button" class="button ghost" id="statement-reconcile-backup"' +
   (localStorage.getItem(backupKey) ? '' : ' hidden') + '>Download pre-correction backup</button>');
  const input = document.getElementById('statement-reconcile-file');
  const output = document.getElementById('statement-reconcile-preview');
  const status = document.getElementById('statement-reconcile-status');
  const backup = document.getElementById('statement-reconcile-backup');
  backup.addEventListener('click', () => {
   const url = URL.createObjectURL(new Blob([localStorage.getItem(backupKey)], {type:'application/json'}));
   const link = document.createElement('a');
   link.href = url;
   link.download = 'D4-Before-Statement-Correction.json';
   link.click();
   setTimeout(() => URL.revokeObjectURL(url), 3000);
  });
  const form = document.getElementById('statement-reconcile-form');
  const submit = document.getElementById('statement-reconcile-submit');
  form.addEventListener('change', () => {
   submit.disabled = !input.files?.length;
   output.replaceChildren();
   status.textContent = '';
  });
  form.addEventListener('submit', async (event) => {
   event.preventDefault();
   if (submit.disabled) return;
   output.replaceChildren();
   status.textContent = '';
   const file = input.files?.[0];
   if (!file) return;
   submit.disabled = true;
   input.disabled = true;
   status.textContent = 'Applying correction…';
   try {
    if (file.size > 10e6) throw Error('The file must be smaller than 10 MB.');
    const doc = readStatement(new Uint8Array(await file.arrayBuffer()));
    if (input.files?.[0] !== file || !input.isConnected) return;
    const original = JSON.stringify(data);
    const {next,totals,replaced,updated,outside,added,skipped,statementClosing} = reconcile(original,doc);
    const updatedData = JSON.stringify(next);
    if (updatedData === original) {
     status.textContent = 'This correction is already applied.';
     return;
    }
    localStorage.setItem(backupKey, JSON.stringify({...JSON.parse(original),format:'d4webv15',version:3}));
    localStorage.setItem(KEY, updatedData);
    data = next;
    render();
    backup.hidden = false;
    status.textContent = 'Statement correction applied.';
    if (doc.bankPatch) {
     output.textContent = updated + ' updated, ' + added + ' added. HDFC ' + fmt(totals.HDFC) +
      ' · Axis ' + fmt(totals.Axis);
     return;
    }
    if (doc.reviewImport) {
     output.textContent = updated + ' matched, ' + added + ' added, ' + skipped +
      ' held for review. Kotak statement closing on ' + tidy(doc.to) + ': ' + fmt(statementClosing) +
      '. Account balances were preserved.';
     return;
    }
    output.innerHTML = '<p><b>' + tidy(doc.from) + ' to ' + tidy(doc.to) + '</b></p><p>' +
     updated + ' matched, ' + (doc.rows.length-updated) + ' added, ' + (replaced-updated) +
     ' removed or replaced. ' + outside + ' misplaced rows found after the trip.</p>' +
     '<p>HDFC ' + fmt(totals.HDFC) + ' · Axis ' + fmt(totals.Axis) + '<br><b>Total ' +
     fmt(totals.HDFC+totals.Axis) + '</b></p>';
   } catch (error) { status.textContent = error.message; }
   finally {
    if (input.files?.[0] === file) input.value = '';
    input.disabled = false;
    submit.disabled = !input.files?.length;
   }
  });
 };
})();
