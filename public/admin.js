'use strict';
const $ = id => document.getElementById(id);
const escapeHTML = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => Number(n).toLocaleString('en-EG',{maximumFractionDigits:2}) + ' EGP';
const labels={pending_review:'Awaiting review',confirmed:'Confirmed',rejected:'Rejected'};
let orders = [], menu = null, expanded = null, screen = 'orders';
let clearSnapshot = null;
async function api(url,options={},includeHeaders=false) {
  const response=await fetch(url,{credentials:'same-origin',cache:'no-store',...options});
  let data;try{data=await response.json();}catch{throw new Error('Server response is invalid');}
  if (!response.ok) throw new Error(data.error||'Request failed');
  return includeHeaders ? { data, headers:response.headers } : data;
}
async function showDashboard() {
  $('admin-login').hidden=true; $('admin-dashboard').hidden=false;
  await loadOrders();
}
async function initial() {
  try { await api('/api/admin/me'); await showDashboard(); }
  catch { $('admin-login').hidden=false; $('admin-dashboard').hidden=true; }
}
$('login-form').addEventListener('submit', async event=>{
  event.preventDefault(); $('login-error').textContent='';$('login-button').disabled=true;
  try { await api('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:$('login-username').value,password:$('login-password').value})});$('login-password').value='';await showDashboard(); }
  catch(err){$('login-error').textContent=err.message;}
  finally{$('login-button').disabled=false;}
});
$('logout-button').addEventListener('click',async()=>{await api('/api/admin/logout',{method:'POST'});orders=[];menu=null;expanded=null;showScreen('orders');$('admin-dashboard').hidden=true;$('admin-login').hidden=false;});
function showScreen(next) {
  screen=next; $('admin-orders-view').hidden=next!=='orders';$('admin-menu-view').hidden=next!=='menu';
  $('nav-orders').classList.toggle('selected',next==='orders'); $('nav-menu').classList.toggle('selected',next==='menu');
  $('admin-breadcrumb').textContent=next==='orders'?'Orders':'Manage menu';
}
$('nav-orders').addEventListener('click',async()=>{showScreen('orders');await loadOrders();});
$('nav-menu').addEventListener('click',async()=>{showScreen('menu');await loadMenu();});
$('refresh-orders').addEventListener('click',loadOrders);
function closeClearOrders() {
  $('clear-orders-overlay').hidden = true;
  $('clear-orders-confirm').value = '';
  $('clear-orders-error').textContent = '';
  $('confirm-clear-orders').disabled = true;
  clearSnapshot = null;
}
$('clear-orders').addEventListener('click',()=>{
  if(!orders.length)return;
  clearSnapshot = { expectedCount: orders.length, expectedNewestId: orders[0]?.id ?? null, expectedOrderIds: orders.map(order => order.id) };
  $('clear-orders-count').textContent = orders.length;
  $('clear-orders-confirm').value = '';
  $('clear-orders-error').textContent = '';
  $('confirm-clear-orders').disabled = true;
  $('clear-orders-overlay').hidden = false;
  $('cancel-clear-orders').focus({preventScroll:true});
});
$('cancel-clear-orders').addEventListener('click',closeClearOrders);
$('clear-orders-confirm').addEventListener('input',()=>{
  $('confirm-clear-orders').disabled = $('clear-orders-confirm').value !== 'CLEAR';
  $('clear-orders-error').textContent = '';
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && !$('clear-orders-overlay').hidden && !$('confirm-clear-orders').dataset.busy)closeClearOrders();
});
$('confirm-clear-orders').addEventListener('click',async()=>{
  if(!clearSnapshot || $('clear-orders-confirm').value !== 'CLEAR')return;
  const button = $('confirm-clear-orders');
  button.disabled = true;
  button.dataset.busy = 'true';
  $('cancel-clear-orders').disabled = true;
  try {
    const result = await api('/api/admin/orders',{
      method:'DELETE',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({confirmation:'CLEAR ALL ORDERS',...clearSnapshot})
    });
    closeClearOrders();
    expanded = null;
    $('order-filter').value = 'all';
    $('order-search').value = '';
    await loadOrders();
    $('orders-action-feedback').textContent = `${result.deletedOrders} orders cleared; ${result.deletedProofs} payment screenshot(s) deleted.${result.failedProofs ? ` Warning: ${result.failedProofs} screenshot(s) could not be removed.` : ''}`;
  } catch(err) {
    $('clear-orders-error').textContent = err.message;
    button.disabled = $('clear-orders-confirm').value !== 'CLEAR';
  } finally {
    delete button.dataset.busy;
    $('cancel-clear-orders').disabled = false;
  }
});
$('order-filter').addEventListener('change',renderOrders);
$('order-search').addEventListener('input',renderOrders);
async function loadOrders() {
  try {
    const fetched = new Map();
    let cursor;
    do {
      const url = cursor ? '/api/admin/orders?cursor=' + encodeURIComponent(cursor) : '/api/admin/orders';
      const { data, headers } = await api(url, {}, true);
      for (const order of data) fetched.set(order.id, order);
      cursor = headers.get('X-Next-Cursor');
    } while (cursor);
    orders = [...fetched.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    renderOrders();
  }
  catch(err){$('clear-orders').disabled = true;$('orders-body').innerHTML=`<tr><td colspan="7" class="empty-table">${escapeHTML(err.message)}</td></tr>`;}
}
function dateShort(iso) { return new Date(iso).toLocaleString('en-EG',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}); }
function renderOrders() {
  const pending=orders.filter(o=>o.status==='pending_review').length,confirmed=orders.filter(o=>o.status==='confirmed').length;
  $('clear-orders').disabled = orders.length===0;
  $('stat-total').textContent=orders.length;$('stat-pending').textContent=pending;$('stat-confirmed').textContent=confirmed;$('stat-value').textContent=Number(orders.reduce((n,o)=>n+o.total,0)).toLocaleString('en-EG',{maximumFractionDigits:2});$('sidebar-pending').textContent=pending;
  const filter=$('order-filter').value, q=$('order-search').value.trim().toLowerCase();
  const list=orders.filter(o=>(filter==='all'||o.status===filter)&&(!q||o.customerName.toLowerCase().includes(q)||o.id.toLowerCase().includes(q)));
  $('order-list-count').textContent=list.length;
  $('orders-body').innerHTML=list.length ? list.map(o=>{
    const open=expanded===o.id;
    const cash=o.paymentMethod==='cash';
    const statusLabel=o.status==='pending_review'?(cash?'Cash due':'Review proof'):(labels[o.status]||escapeHTML(o.status));
    return `<tr class="order-row ${open?'expanded':''}" data-expand="${escapeHTML(o.id)}" tabindex="0" aria-expanded="${open}"><td><div class="order-name"><strong>${escapeHTML(o.customerName)}</strong><small>${escapeHTML(o.id)}</small></div></td><td>${o.items.reduce((n,it)=>n+it.quantity,0)} item(s)</td><td><span class="order-date">${escapeHTML(dateShort(o.createdAt))}</span></td><td><span class="order-amount">${money(o.total)}</span></td><td><span class="payment-label ${cash?'cash':'online'}">${cash?'Cash':'Online'}</span></td><td><span class="status-chip ${o.status}">${statusLabel}</span></td><td><span class="row-chevron">${open?'⌃':'⌄'}</span></td></tr>${open?detailHTML(o):''}`;
  }).join('') : '<tr><td colspan="7" class="empty-table">No orders match this view yet.</td></tr>';
}
function detailHTML(order) {
  const details=order.items.map(it=>`<div class="detail-item"><b>${it.quantity} × ${escapeHTML(it.name)}</b><span>${money(it.lineTotal)}</span></div>`).join('');
  const cash=order.paymentMethod==='cash';
  const payment= cash ? `<div class="cash-payment-info"><strong>Cash payment</strong><p>No screenshot required. Collect the cash before marking this order confirmed.</p></div>` : `<img class="proof-image" src="/api/admin/orders/${encodeURIComponent(order.id)}/proof" alt="Payment proof for ${escapeHTML(order.customerName)}">`;
  return `<tr class="order-detail-row"><td colspan="7"><div class="order-detail"><div><div class="detail-title">ORDER BREAKDOWN</div><div class="detail-items">${details}</div>${order.note?`<p class="detail-note"><b>Note:</b> ${escapeHTML(order.note)}</p>`:''}<div class="detail-total"><span>Order total</span><strong>${money(order.total)}</strong></div></div><div><div class="detail-title">${cash?'PAYMENT METHOD':'PAYMENT SCREENSHOT · PRIVATE'}</div>${payment}<div class="proof-actions"><button class="confirm-button" data-status="confirmed" data-id="${escapeHTML(order.id)}">${cash?'Cash received · confirm':'Confirm payment'}</button><button class="reject-button" data-status="rejected" data-id="${escapeHTML(order.id)}">Reject</button>${order.status!=='pending_review'?`<button class="reset-button" data-status="pending_review" data-id="${escapeHTML(order.id)}">Reset review</button>`:''}</div></div></div></td></tr>`;
}
$('orders-body').addEventListener('click', async e=>{
  const action=e.target.closest('[data-status]');
  if (action) { e.stopPropagation();action.disabled=true;try{await api(`/api/admin/orders/${encodeURIComponent(action.dataset.id)}/status`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:action.dataset.status})});await loadOrders();}catch(err){alert(err.message);}finally{action.disabled=false;}return;}
  const row=e.target.closest('[data-expand]');if(row){expanded=expanded===row.dataset.expand?null:row.dataset.expand;renderOrders();}
});
$('orders-body').addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-expand]')){e.preventDefault();e.target.click();}});
async function loadMenu() {
  try {menu=await api('/api/admin/menu');renderMenuEditor();}catch(err){$('editor-feedback').textContent=err.message;}
}
let editorVisible=55;
function renderMenuEditor() {
  if(!menu)return;
  $('edit-restaurant').value=menu.restaurantName||'';$('edit-payment').value=menu.paymentInstructions||'';
  $('editor-feedback').textContent='Changes are published when you save.';
  editorVisible=55;
  $('editor-search').value='';
  renderEditorRows();
}
function renderEditorRows(){
  if(!menu)return;
  const q=$('editor-search').value.trim().toLowerCase();
  const categoryNames=new Map(menu.categories.map(c=>[c.id,c.name.toLowerCase()]));
  const matches=menu.items.map((it,index)=>({it,index})).filter(({it})=>!q || `${it.name} ${it.description||''} ${categoryNames.get(it.categoryId)||''}`.toLowerCase().includes(q));
  $('editor-count').textContent=`${matches.length}/${menu.items.length}`;
  $('editor-items').innerHTML=matches.slice(0,editorVisible).map(({it,index})=>`<tr data-index="${index}"><td><input aria-label="Item name" data-field="name" value="${escapeHTML(it.name)}" maxlength="180"></td><td><select aria-label="Category" data-field="categoryId">${menu.categories.map(c=>`<option value="${escapeHTML(c.id)}" ${c.id===it.categoryId?'selected':''}>${escapeHTML(c.name)}</option>`).join('')}</select></td><td><input data-field="price" aria-label="Price in EGP" type="number" min="0" max="100000" step="0.01" value="${it.price}"></td><td><input data-field="available" aria-label="Available" type="checkbox" ${it.available?'checked':''}></td><td><button class="delete-item" data-delete="${index}" title="Remove item">✕</button></td></tr>`).join('')||'<tr><td colspan="5">No matching items.</td></tr>';
  $('editor-paging').hidden=matches.length<=editorVisible;
  $('editor-paging-count').textContent=`Showing ${Math.min(editorVisible,matches.length)} of ${matches.length}`;
}
$('editor-search').addEventListener('input',()=>{editorVisible=55;renderEditorRows();});
$('editor-show-more').addEventListener('click',()=>{editorVisible+=55;renderEditorRows();});
$('editor-items').addEventListener('change',e=>{
  const tr=e.target.closest('tr[data-index]');if(!tr||!e.target.dataset.field)return;
  const it=menu.items[Number(tr.dataset.index)],field=e.target.dataset.field;
  it[field]=field==='available'?e.target.checked:field==='price'?Number(e.target.value):e.target.value;
  $('editor-feedback').textContent='Unsaved changes';
});
$('editor-items').addEventListener('click',e=>{
  const deleteBtn=e.target.closest('[data-delete]');if(!deleteBtn)return;
  const n=Number(deleteBtn.dataset.delete),item=menu.items[n];
  if(confirm(`Remove ${item.name} from this menu?`)){menu.items.splice(n,1);renderEditorRows();$('editor-feedback').textContent='Unsaved changes';}
});
$('add-item').addEventListener('click',()=>{
  if(!menu)return;if(!menu.categories.length){alert('Add a category first.');return;}
  menu.items.unshift({id:'new-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,7),name:'New menu item',categoryId:menu.categories[0].id,price:0,description:'',available:true});$('editor-search').value='';editorVisible=55;renderEditorRows();$('editor-feedback').textContent='New item added — edit and save.';
});
$('add-category').addEventListener('click',()=>{if(!menu)return;const name=prompt('New category name:');if(!name?.trim())return;menu.categories.push({id:'cat-'+Date.now().toString(36),name:name.trim().slice(0,100)});renderEditorRows();$('editor-feedback').textContent='New category added — add dishes and save.';});
function collectEditor() {
  if(!menu)throw new Error('Menu is not loaded');
  document.querySelectorAll('#editor-items tr[data-index]').forEach(tr=>{
    const it=menu.items[Number(tr.dataset.index)];
    for(const field of ['name','categoryId','price','available']){
      const el=tr.querySelector(`[data-field="${field}"]`);it[field]=field==='available'?el.checked:field==='price'?Number(el.value):el.value;
    }
  });
  menu.restaurantName=$('edit-restaurant').value;menu.paymentInstructions=$('edit-payment').value;
  return menu;
}
$('save-menu').addEventListener('click',async()=>{
  $('save-menu').disabled=true;try {const result=await api('/api/admin/menu',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(collectEditor())});$('editor-feedback').textContent=`Saved! ${result.itemCount} items now live.`;}
  catch(err){$('editor-feedback').textContent='Error: '+err.message;}finally{$('save-menu').disabled=false;}
});
$('download-menu').addEventListener('click',()=>{
  if(!menu)return;const blob=new Blob([JSON.stringify(collectEditor(),null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='rt-food-menu.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});
$('import-menu-file').addEventListener('change',async e=>{
  const file=e.target.files[0];if(!file)return;
  try {const parsed=JSON.parse(await file.text());if(!Array.isArray(parsed.categories)||!Array.isArray(parsed.items))throw new Error('Missing categories or items arrays');menu=parsed;renderMenuEditor();$('editor-feedback').textContent='Imported locally — click Save to publish.';}
  catch(err){alert('Could not import JSON: '+err.message);}e.target.value='';
});
initial();
