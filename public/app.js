'use strict';
let menu = null;
let multipartUpload = false;
let activeCategory = 'all';
let query = '';
let cart = {};
const PAGE_SIZE = 42;
let visibleLimit = PAGE_SIZE;
const $ = id => document.getElementById(id);
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const money = num => `${Number(num).toLocaleString('en-EG', { maximumFractionDigits:2 })} EGP`;
try { cart = JSON.parse(localStorage.getItem('rt-food-cart') || '{}'); if (!cart || typeof cart !== 'object' || Array.isArray(cart)) cart = {}; } catch { cart = {}; }

async function init() {
  try {
    const response = await fetch('/api/menu', { cache: 'no-store' });
    if (!response.ok) throw new Error('Menu is unavailable');
    multipartUpload = response.headers.get('X-Payment-Upload') === 'multipart';
    menu = await response.json();
    document.title = `${menu.restaurantName} — RT Food Portal`;
    $('restaurant-heading').textContent = menu.restaurantName;
    $('menu-subtitle').textContent = `${menu.restaurantName} · ${menu.items.filter(i => i.available).length} items`;
    $('payment-instructions').textContent = menu.paymentInstructions || 'Pay the organizer, then upload the screenshot.';
    const sourceName = menu.sourceUrl.includes('nawrt.com') ? 'Nawrt' : menu.sourceUrl.includes('talabat.com') ? 'Talabat and public price listings' : 'the public restaurant listing';
    $('menu-disclaimer').textContent = `Menu prices checked against ${sourceName}${menu.importedAt ? ' on ' + menu.importedAt : ''}. Offers, location-based discounts and size prices may change; confirm before paying. Unverified size options are not orderable. This independent group-order portal is not affiliated with the restaurant or delivery platforms.`;
    const ids = new Set(menu.items.filter(i=>i.available).map(i=>i.id));
    cart = Object.fromEntries(Object.entries(cart).filter(([id,n])=>ids.has(id) && Number.isInteger(n) && n>0 && n<=50));
    renderCategories(); renderMenu(); updateCart();
  } catch(e) { $('menu-results').innerHTML = `<div class="empty-state"><strong>We couldn't load the menu</strong>${escapeHTML(e.message)}. Please refresh to try again.</div>`; }
}

function renderCategories() {
  $('categories').innerHTML = [{ id:'all', name:'All food', index:0 }, ...menu.categories.map((c,i)=>({...c,index:i+1}))]
    .map(c => `<button type="button" class="category-pill ${activeCategory===c.id?'active':''}" data-category="${escapeHTML(c.id)}">${escapeHTML(c.name)}</button>`).join('');
}
function renderMenu() {
  if (!menu) return;
  const filtered = menu.items.filter(it => it.available && (activeCategory==='all' || it.categoryId===activeCategory) && (!query || (it.name+' '+it.description).toLowerCase().includes(query)));
  const html = filtered.slice(0,visibleLimit).map(it => {
    const category = menu.categories.find(c=>c.id===it.categoryId);
    const qty = cart[it.id] || 0;
    return `<article class="food-card"><div class="food-card-top"><span class="food-tag" dir="auto">${escapeHTML(category?.name || 'Food')}</span></div><h3 dir="auto">${escapeHTML(it.name)}</h3>${it.description ? `<p class="food-desc" dir="auto">${escapeHTML(it.description)}</p>` : ''}<div class="food-card-bottom"><span class="price">${Number(it.price).toLocaleString('en-EG',{maximumFractionDigits:2})} <small>EGP</small></span>${qty ? `<div class="quantity-control"><button data-item="${escapeHTML(it.id)}" data-step="-1" aria-label="Remove one ${escapeHTML(it.name)}">−</button><strong>${qty}</strong><button data-item="${escapeHTML(it.id)}" data-step="1" aria-label="Add one ${escapeHTML(it.name)}">+</button></div>` : `<button class="add-food" data-item="${escapeHTML(it.id)}" data-step="1">Add</button>`}</div></article>`;
  });
  $('menu-results').innerHTML = html.length ? `<div class="menu-grid">${html.join('')}</div>${filtered.length>visibleLimit?`<div class="more-items"><span>Showing ${visibleLimit} of ${filtered.length} items</span><button type="button" class="show-more-button" id="show-more-menu">Show more dishes</button></div>`:''}` : `<div class="empty-state"><strong>No dishes found</strong>Try another search or category.</div>`;
}
function cartItems() { return menu ? menu.items.filter(it => cart[it.id] > 0).map(it => ({...it,quantity:cart[it.id]})) : []; }
function updateCart() {
  if (!menu) return;
  localStorage.setItem('rt-food-cart', JSON.stringify(cart));
  const lines = cartItems();
  const count = lines.reduce((n,it)=>n+it.quantity,0);
  const total = lines.reduce((n,it)=>n+it.price*it.quantity,0);
  $('cart-fab').hidden = !count;
  $('cart-fab-count').textContent = `${count} item${count===1?'':'s'}`;
  $('cart-fab-total').textContent = money(total);
  $('cart-total').textContent = money(total);
  $('place-order').disabled = !count;
  $('cart-contents').innerHTML = lines.length ? lines.map(it=>`<div class="cart-line"><div><h4>${escapeHTML(it.name)}</h4><small>${money(it.price)} each · ${money(it.price*it.quantity)}</small></div><div class="quantity-control"><button data-item="${escapeHTML(it.id)}" data-step="-1" aria-label="Remove one">−</button><strong>${it.quantity}</strong><button data-item="${escapeHTML(it.id)}" data-step="1" aria-label="Add one">+</button></div></div>`).join('') : '<div class="empty-state">Your cart is empty.</div>';
}
function changeQuantity(id,step) {
  if (!menu?.items.some(it=>it.id===id && it.available)) return;
  const next = Math.max(0,Math.min(50,(cart[id]||0)+step));
  if (next) cart[id]=next; else delete cart[id];
  renderMenu(); updateCart();
}
function resizeCartToViewport() {
  // iOS's visible viewport shrinks when the keyboard opens; keep the drawer
  // within the remaining space, instead of letting the keyboard cover checkout.
  const viewport = window.visualViewport;
  const height = viewport ? viewport.height : window.innerHeight;
  const offsetTop = viewport ? viewport.offsetTop : 0;
  $('cart-drawer').style.setProperty('--drawer-height',`${Math.round(height)}px`);
  $('cart-drawer').style.setProperty('--drawer-top',`${Math.round(offsetTop)}px`);
}
function openCart() {
  if (!Object.keys(cart).length) return;
  resizeCartToViewport();
  document.body.classList.add('drawer-open');
  $('drawer-overlay').hidden=false;
  $('cart-drawer').classList.add('open');
  $('cart-drawer').setAttribute('aria-hidden','false');
  // Focus a non-text control to keep the keyboard closed on mobile.
  requestAnimationFrame(()=>$('close-cart').focus({preventScroll:true}));
}
function closeCart() {
  $('drawer-overlay').hidden=true;
  $('cart-drawer').classList.remove('open');
  $('cart-drawer').setAttribute('aria-hidden','true');
  document.body.classList.remove('drawer-open');
  if ($('cart-fab').hidden) document.activeElement?.blur();
  else $('cart-fab').focus({preventScroll:true});
}
async function submitOrder(event) {
  event.preventDefault();
  if (!menu || !cartItems().length) return;
  const paymentMethod = document.querySelector('input[name="paymentMethod"]:checked').value;
  const file = paymentMethod === 'online' ? $('payment-proof').files[0] : null;
  const message = $('submit-message');
  if (paymentMethod === 'online' && !file) { message.textContent = 'Upload a payment screenshot for online payment.'; return; }
  if (file && (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 8*1024*1024)) { message.textContent='Please choose a PNG, JPG or WebP under 8 MB.'; return; }
  const button = $('place-order'); button.disabled=true; button.innerHTML='Submitting your order…'; message.textContent='';
  try {
    const order = {customerName:$('customer-name').value,note:$('order-note').value,items:cartItems().map(it=>({id:it.id,quantity:it.quantity})),paymentMethod};
    const request = { method:'POST' };
    if (file && multipartUpload) {
      const form = new FormData();
      form.set('order', JSON.stringify(order));
      form.set('paymentProof', file);
      request.body = form;
    } else {
      if (file) {
        order.paymentProof = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
      }
      request.headers = { 'Content-Type':'application/json' };
      request.body = JSON.stringify(order);
    }
    const response = await fetch('/api/orders', request);
    const result=await response.json();
    if (!response.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
    $('success-id').textContent=result.id;
    $('success-message').textContent=paymentMethod==='cash'?'Your cash order is saved. Pay the organizer in cash; no screenshot is needed.':'Your online payment proof is saved. The organizer will review it.';
    cart={}; updateCart(); renderMenu(); $('checkout-form').reset(); $('proof-preview').hidden=true; $('upload-label').textContent='Choose a screenshot'; updatePaymentMethod(); closeCart(); $('success-overlay').hidden=false;
  } catch (error) { message.textContent=error.message; }
  finally { button.disabled=!cartItems().length;button.textContent='Place order'; }
}
function updatePaymentMethod() {
  const online = document.querySelector('input[name="paymentMethod"]:checked').value === 'online';
  document.querySelectorAll('.payment-choice').forEach(choice=>choice.classList.toggle('is-selected',choice.querySelector('input').checked));
  $('online-payment-fields').hidden = !online;
  // The file input is visually hidden; validate it in submitOrder to avoid
  // browsers refusing submission because the invalid control cannot receive focus.
  $('payment-proof').required = false;
  if (!online) { $('payment-proof').value=''; $('proof-preview').hidden=true; $('proof-preview').removeAttribute('src'); $('upload-label').textContent='Choose a screenshot'; }
  $('submit-message').textContent='';
}

document.addEventListener('click', event=>{
  const itemButton=event.target.closest('button[data-item]');
  if (itemButton) changeQuantity(itemButton.dataset.item,Number(itemButton.dataset.step));
  const categoryButton=event.target.closest('button[data-category]');
  if (categoryButton) { activeCategory=categoryButton.dataset.category;visibleLimit=PAGE_SIZE;renderCategories();renderMenu(); }
  if(event.target.closest('#show-more-menu')) { visibleLimit+=PAGE_SIZE;renderMenu(); }
});
$('menu-search').addEventListener('input',e=>{query=e.target.value.trim().toLowerCase();visibleLimit=PAGE_SIZE;renderMenu();});
$('cart-fab').addEventListener('click',openCart);
$('close-cart').addEventListener('click',closeCart);
$('drawer-overlay').addEventListener('click',closeCart);
$('checkout-form').addEventListener('submit',submitOrder);
$('checkout-form').addEventListener('change',e=>{if(e.target.name==='paymentMethod')updatePaymentMethod();});
window.addEventListener('resize',()=>{if($('cart-drawer').classList.contains('open'))resizeCartToViewport();});
window.visualViewport?.addEventListener('resize',()=>{if($('cart-drawer').classList.contains('open'))resizeCartToViewport();});
window.visualViewport?.addEventListener('scroll',()=>{if($('cart-drawer').classList.contains('open'))resizeCartToViewport();});
$('success-close').addEventListener('click',()=>{$('success-overlay').hidden=true;});
$('payment-proof').addEventListener('change',event=>{const file=event.target.files[0];if (!file) return;$('upload-label').textContent=file.name;if (file.type.startsWith('image/')) {const reader=new FileReader();reader.onload=()=>{$('proof-preview').src=reader.result;$('proof-preview').hidden=false;};reader.readAsDataURL(file);}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeCart();$('success-overlay').hidden=true;}});
init();
updatePaymentMethod();
