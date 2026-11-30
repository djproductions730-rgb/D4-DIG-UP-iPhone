'use strict';
(function(){
 const previous=plans;
 const colors=document.createElement('style');
 colors.textContent=`
  .goa-journal .goa-j-income b,.goa-journal .goa-j-income strong,#goa-income-share{color:#68f0a5}
  .goa-journal .goa-j-expense b,.goa-journal .goa-j-expense strong{color:#ff929d}
  .goa-journal .goa-j-actions button.goa-j-income{background:#123e2e!important;border-color:#68f0a5!important;color:#dbffea!important}
  .goa-journal .goa-j-actions button.goa-j-expense{background:#561e2e!important;border-color:#ff929d!important;color:#ffe8eb!important;box-shadow:0 0 12px #ed425644!important}
  #goa-income-form button[type=submit]{background:#17613e!important;color:#f0fff6!important}
  #trip-linked-form button[type=submit]{background:#9a3042!important;color:#fff2f4!important}
 `;
 document.head.append(colors);
 const cash=n=>fmt(Math.round((Number(n)||0)*100)/100);
 const safe=s=>tidy(String(s??''));
 const isGoa=p=>p&&p.kind!=='savingGoal'&&/goa/i.test(p.name||'');
 const rows=(p,i)=>data.entries.filter(e=>e.tripLinked===true&&e.type==='Expense'&&String(e.tripPlanId)===String(p.tripPlanId||'plan-index-'+i));
 const icon=c=>/train|ticket/i.test(c)?'🚆':/snack/i.test(c)?'🍿':/food/i.test(c)?'🍴':/accessor|shop/i.test(c)?'🛍️':/travel|transport/i.test(c)?'🚐':/hotel|stay/i.test(c)?'🛏️':/activit/i.test(c)?'🌴':'🧳';
 const incomeRows=(p,i)=>data.entries.filter(e=>e.type==='Income'&&(e.goaIncomeSplit||e.statementGoa)&&String(e.tripPlanId)===String(p.tripPlanId||'plan-index-'+i));
 function splitIncome(amount,count){
  const cents=Math.round(Number(amount)*100),members=Number(count);
  if(!Number.isSafeInteger(cents)||cents<1||cents>1e13||Math.abs(Number(amount)*100-cents)>.002)throw Error('Enter a valid income amount.');
  if(!Number.isInteger(members)||members<1||members>1000)throw Error('Enter a split count from 1 to 1,000.');
  if(cents<members)throw Error('Allow at least one paisa per person.');
  return {cents,members,share:Math.floor(cents/members),extra:cents%members};
 }
 function shareText({members,share,extra}){
  return extra?extra+' × '+cash((share+1)/100)+' + '+(members-extra)+' × '+cash(share/100):members+' × '+cash(share/100);
 }
 window.openGoaIncomeSplit=function(index){
  const plan=data.plans[index];
  if(!isGoa(plan))return;
  if(!data.banks.length){alert('Add a receiving bank account first.');return}
  const original=JSON.stringify(data),stored=localStorage.getItem(KEY),now=new Date();
  const date=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(now.getDate()).padStart(2,'0');
  const banks=data.banks.map((bank,i)=>'<option value="'+i+'">'+safe(bank.name+(bank.nick?' · '+bank.nick:''))+'</option>').join('');
  showSheet('💰 Goa Income Split','<form id="goa-income-form" class="trip-edit-form">'+
   '<label class="field">Total received (₹)<input name="amount" type="number" min="0.01" max="100000000000" step="0.01" inputmode="decimal" required></label>'+
   '<label class="field">Split between how many people?<input name="count" type="number" min="1" max="1000" step="1" inputmode="numeric" required></label>'+
   '<p id="goa-income-share" aria-live="polite"></p>'+
   '<label class="field">Received in<select name="bank" required>'+banks+'</select></label>'+
   '<label class="field">Date<input name="date" type="date" value="'+date+'" required></label>'+
   '<label class="field">Note (optional)<input name="note" maxlength="200"></label>'+
   '<div class="error" role="alert"></div><button class="button block" type="submit">Save Income Split</button></form>');
  const form=document.getElementById('goa-income-form'),preview=form.querySelector('#goa-income-share');
  form.addEventListener('input',()=>{
   const fields=new FormData(form);
   try{preview.textContent=shareText(splitIncome(fields.get('amount'),fields.get('count')))}
   catch{preview.textContent=''}
  });
  form.addEventListener('submit',event=>{
   event.preventDefault();
   try{
    if(JSON.stringify(data)!==original||localStorage.getItem(KEY)!==stored)throw Error('Records changed. Reopen Income Split and try again.');
    const fields=Object.fromEntries(new FormData(form)),split=splitIncome(fields.amount,fields.count);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(fields.date)||new Date(fields.date+'T12:00:00Z').toISOString().slice(0,10)!==fields.date)throw Error('Choose a valid date.');
    const next=JSON.parse(original),bank=next.banks[Number(fields.bank)];
    if(!bank||!Number.isFinite(Number(bank.balance)))throw Error('Receiving account unavailable.');
    const balanceBefore=Number(bank.balance),amount=split.cents/100;
    bank.balance=Math.round((balanceBefore+amount)*100)/100;
    if(!Number.isFinite(bank.balance)||Math.abs(bank.balance)>1e12)throw Error('Balance is outside the supported range.');
    next.entries.push({id:'goa-income-'+crypto.randomUUID(),type:'Income',category:'Trip Income',
     goaIncomeSplit:split.members,tripPlanId:String(plan.tripPlanId||'plan-index-'+index),
     bankId:bank.id,bank:bank.name,balanceBefore,balanceAfter:bank.balance,amount,date:fields.date,
     created:fields.date+'T12:00:00',note:fields.note.trim()||'Goa Income Split'});
    localStorage.setItem(KEY,JSON.stringify(next));data=next;closeSheet();render();
   }catch(error){form.querySelector('[role=alert]').textContent=error.message}
  });
 };
 function journal(p,i){
  const incomes=incomeRows(p,i);
  const past=Array.isArray(p.planEntries)?p.planEntries.filter(x=>x.kind==='expense'):[];
  const linked=rows(p,i),spent=Number(p.actualSpent||0)+linked.reduce((s,e)=>s+Number(e.amount||0),0),target=Number(p.target||0),remaining=target-spent;
  const opening=Math.max(0,Math.round((Number(p.actualSpent||0)-past.reduce((s,e)=>s+Number(e.amount||0),0))*100)/100);
  const groups=new Map();if(opening)groups.set('Previously recorded',opening);
  for(const x of past)groups.set(x.category||'Other',(groups.get(x.category||'Other')||0)+Number(x.amount||0));
  for(const x of linked)groups.set(x.tripCategory||'Other',(groups.get(x.tripCategory||'Other')||0)+Number(x.amount||0));
  const percent=target?Math.round(spent/target*100):0;
  const recent=[...past.map(x=>({date:x.date,category:x.category,note:x.note,amount:x.amount})),...linked.map(x=>({date:x.date||String(x.created||'').slice(0,10),category:x.tripCategory,note:x.note,amount:x.amount}))].reverse().slice(0,5);
  return '<article class="goa-journal"><div class="goa-cover"><div class="goa-cover-top">D4 <strong>DIG UP</strong><span>TRAVEL JOURNAL</span></div><div class="goa-cover-title">Goa <em>Travel Journal</em></div><div class="goa-cover-sub">'+safe(p.note||'Travel and advance')+'</div></div>'+
   '<div class="goa-j-stats"><div class="goa-j-ring" style="--pct:'+Math.min(100,Math.max(0,percent))+'%"><b>'+percent+'%</b></div><div><small>Target</small><b>'+cash(target)+'</b></div><div class="goa-j-expense"><small>Spent</small><b>'+cash(spent)+'</b></div><div><small>Remaining</small><b class="'+(remaining>=0?'positive':'negative')+'">'+cash(remaining)+'</b></div></div>'+
   '<div class="goa-j-date">📅 '+safe(String(p.dueDate||p.targetDate||'').slice(0,10))+'</div>'+
   '<div class="goa-j-actions"><button class="goa-j-expense" onclick="openLinkedTripExpense(undefined,'+i+')"><span>🧾</span>Add Trip Expense</button><button class="goa-j-income" onclick="openGoaIncomeSplit('+i+')"><span>💰</span>Income Split</button><button onclick="openPlanEntry('+i+',\'saving\')"><span>🐷</span>Add Savings</button><button onclick="go(\'transactions\')"><span>☷</span>Transactions</button><button onclick="openPlanEditor('+i+')"><span>✎</span>Edit Plan</button></div>'+
   (incomes.length?'<div class="goa-j-heading goa-j-income">💰 Trip Income <b>'+cash(incomes.reduce((sum,e)=>sum+Number(e.amount),0))+'</b></div><div class="goa-j-recent goa-j-income">'+incomes.slice().reverse().map(e=>{let splitText='Bank statement';if(e.goaIncomeSplit)try{splitText=shareText(splitIncome(e.amount,e.goaIncomeSplit))}catch{splitText=e.goaIncomeSplit+' people'}return '<div><span>💰</span><section><b>'+safe(e.note||'Trip Income')+'</b><small>'+safe(splitText)+'</small></section><strong>'+cash(e.amount)+'</strong></div>'}).join('')+'</div>':'')+
   '<div class="goa-j-heading goa-j-expense">📊 Category Breakdown <b>'+cash(spent)+'</b></div><div class="goa-j-cats goa-j-expense">'+[...groups].map(([c,n])=>'<div class="goa-j-cat"><span>'+icon(c)+'</span><small>'+safe(c)+'</small><b>'+cash(n)+'</b></div>').join('')+'</div>'+
   '<div class="goa-j-heading">🧳 Recent Trip Expenses <b>'+recent.length+' entries</b></div><div class="goa-j-recent goa-j-expense">'+recent.map(x=>'<div><span>'+icon(x.category)+'</span><section><b>'+safe(x.note||x.category||'Expense')+'</b><small>'+safe(x.date||'Previously recorded')+' · '+safe(x.category||'Other')+'</small></section><strong>'+cash(x.amount)+'</strong></div>').join('')+'</div>'+
   '<details class="goa-j-linked"><summary>🔗 Bank-linked Trip Expenses · '+cash(linked.reduce((s,e)=>s+Number(e.amount||0),0))+'</summary>'+linked.map(e=>'<div>'+safe(e.note||e.tripCategory)+' · '+cash(e.amount)+' <button onclick="openLinkedTripExpense(\''+safe(e.id)+'\')">Edit</button> <button onclick="deleteLinkedTripExpense(\''+safe(e.id)+'\')">Delete</button></div>').join('')+'</details>'+
   '<div class="goa-j-foot">New Trip Expenses update Transactions and the selected Bank balance. Previous records stay unchanged.</div></article>';
 }
 plans=function(){
  let html=previous(),i=0;
  return html.replace(/<article class="fp">[\s\S]*?<\/article>/g,m=>{
   while(i<data.plans.length&&data.plans[i].kind==='savingGoal')i++;
   const index=i++,p=data.plans[index];
   return isGoa(p)?journal(p,index):m;
  });
 };
})();
