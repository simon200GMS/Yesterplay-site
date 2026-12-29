/* Shared by every page: navigation, Shopify cart and product buy controls.
   Load it after the page markup. */
/* nav */
addEventListener('scroll', () => document.getElementById('nav').classList.toggle('scrolled', scrollY > 10));
function toggleMenu(force) {
  const open = document.getElementById('navLinks').classList.toggle('open', force);
  const btn = document.getElementById('menuBtn');
  btn.classList.toggle('open', open); btn.setAttribute('aria-expanded', open);
}
document.querySelectorAll('.nav-links a').forEach(a => a.addEventListener('click', () => toggleMenu(false)));
document.addEventListener('click', e => { if (!e.target.closest('nav')) toggleMenu(false); });

/* ── SHOP: cart lives in Shopify (Storefront API); only checkout leaves this page ── */
const SHOP_API = 'https://playroute.myshopify.com/api/2025-01/graphql.json';
const SHOP_TOKEN = 'de6676c34387672cadd77f2cbcc1fd07'; // public storefront token, safe in the browser
const CART_KEY = 'yp_cart_id';
const PRODUCTS = {
  'tixxo':         { variant: 'gid://shopify/ProductVariant/53364273971499', name: 'Tixxo', img: 'assets/tixxo.webp' },
  'cubit':         { variant: 'gid://shopify/ProductVariant/44313302794539', name: 'Cubit', img: 'assets/cubit.webp' },
  'intellect-pad': { variant: 'gid://shopify/ProductVariant/53364273512747', name: 'Intellect Pad', img: 'assets/intellect-pad.webp' },
  'abcube':        { variant: 'gid://shopify/ProductVariant/68941043171627', name: 'ABCube', img: 'assets/abcube.webp' }
};
const CART_FIELDS = `id checkoutUrl totalQuantity
  cost { subtotalAmount { amount currencyCode } }
  lines(first: 50) { nodes { id quantity cost { totalAmount { amount } } merchandise { ... on ProductVariant { id availableForSale } } } }`;
const MSG = {
  network: 'We couldn’t reach the shop. Please check your connection and try again.',
  failed: 'Sorry, we couldn’t update your cart. Please try again.',
  expired: 'Your last cart is no longer active. Please add your games again.',
  stock: 'We don’t have that many in stock, so we adjusted the quantity.',
  soldOut: 'Sorry, we don’t have any more of that game in stock right now.',
  changed: 'Your cart was updated. Please check the quantities.'
};
const $ = id => document.getElementById(id);

let cartId = null;       // id saved in localStorage
let cart = null;         // last cart object returned by Shopify
let pending = 0;         // cart requests queued or running
let leaving = false;     // on the way to checkout
let queue = Promise.resolve();
try { cartId = localStorage.getItem(CART_KEY); } catch (e) {}

class ShopError extends Error {} // message is safe to show to shoppers

function money(amount, currency = 'USD') {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(amount));
}

async function shopify(query, variables) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(SHOP_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Storefront-Access-Token': SHOP_TOKEN },
      body: JSON.stringify({ query, variables }),
      signal: ctl.signal
    });
    if (!res.ok) throw new Error('Shopify HTTP ' + res.status);
    const json = await res.json();
    if (json.errors || !json.data) throw new Error('Shopify: ' + JSON.stringify(json.errors));
    return json.data;
  } finally { clearTimeout(timer); }
}

/* Runs cart jobs strictly one after another. Resolves to { ok, note } and never rejects. */
function enqueue(job) {
  pending++; renderCart();
  const run = queue.then(job).then(
    note => ({ ok: true, note: note || '' }),
    err => {
      if (!(err instanceof ShopError)) console.warn(err);
      return { ok: false, note: err instanceof ShopError ? err.message : MSG.network };
    }
  ).then(result => { pending--; renderCart(); return result; });
  queue = run;
  return run;
}

function setCart(next) {
  cart = next;
  cartId = next ? next.id : null;
  try { next ? localStorage.setItem(CART_KEY, next.id) : localStorage.removeItem(CART_KEY); } catch (e) {}
  renderCart();
}

/* Re-reads the saved cart. Shopify returns null once it has expired or been checked out. */
async function syncCart() {
  if (!cartId) return;
  const id = cartId;
  const data = await shopify(`query($id: ID!) { cart(id: $id) { ${CART_FIELDS} } }`, { id });
  if (id === cartId) setCart(data.cart);
}

const CART_MUTATIONS = {
  cartCreate:      ['$lines: [CartLineInput!]', 'input: { lines: $lines }'],
  cartLinesAdd:    ['$cartId: ID!, $lines: [CartLineInput!]!', 'cartId: $cartId, lines: $lines'],
  cartLinesUpdate: ['$cartId: ID!, $lines: [CartLineUpdateInput!]!', 'cartId: $cartId, lines: $lines'],
  cartLinesRemove: ['$cartId: ID!, $lineIds: [ID!]!', 'cartId: $cartId, lineIds: $lineIds']
};
async function mutateCart(name, variables) {
  const [params, args] = CART_MUTATIONS[name];
  const data = await shopify(`mutation(${params}) { ${name}(${args}) {
    cart { ${CART_FIELDS} } userErrors { code message } warnings { code message } } }`, variables);
  const result = data[name];
  const errors = result.userErrors || [], warnings = result.warnings || [];
  if (result.cart) setCart(result.cart);
  if (errors.length || !result.cart) {
    console.warn('Shopify cart', name, errors);
    if (!result.cart && cartId) {
      await syncCart();
      if (!cartId) throw new ShopError(MSG.expired);
    }
    throw new ShopError(MSG.failed);
  }
  if (!warnings.length) return '';
  const codes = warnings.map(w => String(w.code));
  if (codes.some(c => c.includes('NOT_ENOUGH_STOCK'))) return MSG.stock;
  if (codes.some(c => c.includes('OUT_OF_STOCK'))) return MSG.soldOut;
  return MSG.changed;
}

const cartLines = () => cart ? cart.lines.nodes : [];
const inCart = variant => cartLines().reduce((n, l) => n + (l.merchandise.id === variant ? l.quantity : 0), 0);

function addLine(variant, quantity) {
  return enqueue(async () => {
    await syncCart(); // drops an expired cart, so we start a new one below
    const before = inCart(variant);
    const lines = [{ merchandiseId: variant, quantity }];
    const note = cartId ? await mutateCart('cartLinesAdd', { cartId, lines }) : await mutateCart('cartCreate', { lines });
    const added = inCart(variant) - before;
    if (added <= 0) throw new ShopError(MSG.soldOut);
    return note || (added < quantity ? MSG.stock : '');
  });
}

/* delta: +1 / -1, or null to remove the line */
async function changeLine(lineId, delta) {
  $('cartMsg').textContent = '';
  const result = await enqueue(async () => {
    const line = cartLines().find(l => l.id === lineId); // looked up now, after earlier clicks have landed
    if (!line) return;
    const quantity = delta === null ? 0 : line.quantity + delta;
    if (quantity <= 0) return mutateCart('cartLinesRemove', { cartId, lineIds: [lineId] });
    const variant = line.merchandise.id, expected = inCart(variant) + delta;
    const note = await mutateCart('cartLinesUpdate', { cartId, lines: [{ id: lineId, quantity }] });
    return note || (inCart(variant) < expected ? MSG.stock : '');
  });
  if (result.note) $('cartMsg').textContent = result.note;
}

async function refreshCart() {
  const result = await enqueue(syncCart);
  if (!result.ok && drawerOpen()) $('cartMsg').textContent = result.note;
}

async function checkout() {
  if (pending || leaving || !cart || !cart.totalQuantity) return;
  leaving = true;
  $('cartMsg').textContent = '';
  const result = await enqueue(async () => {
    await syncCart(); // fresh checkoutUrl
    if (!cart) throw new ShopError(MSG.expired);
    if (!cart.totalQuantity || !cart.checkoutUrl) throw new ShopError(MSG.changed);
    window.location.href = cart.checkoutUrl;
  });
  if (!result.ok) {
    leaving = false; renderCart();
    $('cartMsg').textContent = result.note;
    return;
  }
  setTimeout(() => { leaving = false; renderCart(); }, 10000); // in case the shopper cancels the navigation
}

/* drawer */
let drawerShape = null, cartOpener = null;
const drawerOpen = () => $('cartDrawer').classList.contains('open');

function openCart(sync = true) {
  if (drawerOpen()) return;
  cartOpener = document.activeElement;
  toggleMenu(false);
  $('cartMsg').textContent = '';
  const scrollbar = innerWidth - document.documentElement.clientWidth;
  document.body.style.paddingRight = scrollbar > 0 ? scrollbar + 'px' : '';
  document.body.classList.add('cart-open');
  $('overlay').classList.add('open');
  $('cartDrawer').classList.add('open');
  $('cartX').focus();
  if (sync && cartId) refreshCart();
}
function closeCart() {
  if (!drawerOpen()) return;
  document.body.style.paddingRight = '';
  document.body.classList.remove('cart-open');
  $('overlay').classList.remove('open');
  $('cartDrawer').classList.remove('open');
  if (cartOpener && cartOpener.isConnected) cartOpener.focus({ preventScroll: true });
}
document.addEventListener('keydown', e => {
  if (!drawerOpen()) return;
  if (e.key === 'Escape') return closeCart();
  if (e.key !== 'Tab') return;
  const items = [...$('cartDrawer').querySelectorAll('button:not(:disabled)')];
  const first = items[0], last = items[items.length - 1];
  if (!$('cartDrawer').contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

$('cartBd').addEventListener('click', e => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const line = cartLines()[btn.closest('.ci').dataset.i];
  if (line) changeLine(line.id, { less: -1, more: 1, remove: null }[btn.dataset.act]);
});

function renderCart() {
  const lines = cartLines();
  const n = cart ? cart.totalQuantity : 0;
  const currency = cart ? cart.cost.subtotalAmount.currencyCode : 'USD';
  const total = money(cart ? cart.cost.subtotalAmount.amount : 0, currency);
  $('badge').textContent = n; $('badge').classList.toggle('show', n > 0);
  $('mCartBar').classList.toggle('show', n > 0);
  document.body.classList.toggle('has-cart', n > 0);
  $('mCartTxt').textContent = `${n} item${n === 1 ? '' : 's'} · ${total}`;
  $('cartTot').textContent = total;
  $('checkoutBtn').disabled = !n || pending > 0 || leaving;
  $('checkoutBtn').textContent = leaving ? 'Opening checkout…' : 'Checkout →';

  const bd = $('cartBd');
  bd.setAttribute('aria-busy', pending > 0);
  /* Rebuild only when the set of lines changes; otherwise update in place so
     rapid clicks and keyboard focus stay on the same buttons. */
  const shape = lines.length
    ? lines.map(l => l.id + l.merchandise.availableForSale).join('|')
    : cartId && !cart ? (pending ? 'loading' : 'unloaded') : 'empty';
  if (shape !== drawerShape) {
    const hadFocus = bd.contains(document.activeElement);
    drawerShape = shape;
    if (shape === 'loading') bd.innerHTML = '<div class="cart-empty"><p>Loading your cart…</p></div>';
    else if (shape === 'unloaded') bd.innerHTML = '<div class="cart-empty"><p>We couldn’t load your cart.</p><button class="ci-rm" type="button" onclick="refreshCart()">Try again</button></div>';
    else if (shape === 'empty') bd.innerHTML = '<div class="cart-empty"><div class="ring"></div><p style="font-weight:700;font-size:1.2rem">Your cart is empty</p><p>Pick a game. Press it. Beat it. Do it again.</p></div>';
    else bd.innerHTML = lines.map((l, i) => {
      const p = Object.values(PRODUCTS).find(p => p.variant === l.merchandise.id) || { name: 'Yesterplay game', img: 'assets/favicon.png' };
      return `
      <div class="ci" data-i="${i}">
        <img src="${p.img}" alt="">
        <div>
          <div class="ci-name">${p.name}</div>
          <div class="ci-price"></div>
          ${l.merchandise.availableForSale ? '' : '<div class="shop-msg">Sold out. Please remove to check out.</div>'}
          <div class="ci-qty">
            <button class="qb" type="button" data-act="less" aria-label="Remove one ${p.name}">−</button>
            <span class="ci-n"></span>
            <button class="qb" type="button" data-act="more" aria-label="Add one ${p.name}"${l.merchandise.availableForSale ? '' : ' disabled'}>+</button>
            <button class="ci-rm" type="button" data-act="remove" aria-label="Remove ${p.name}">Remove</button>
          </div>
        </div>
      </div>`;
    }).join('');
    if (hadFocus && drawerOpen()) $('cartX').focus();
  }
  bd.querySelectorAll('.ci').forEach((row, i) => {
    row.querySelector('.ci-price').textContent = money(lines[i].cost.totalAmount.amount, currency);
    row.querySelector('.ci-n').textContent = lines[i].quantity;
  });
}

/* product rows */
document.querySelectorAll('[data-product]').forEach(row => {
  const product = PRODUCTS[row.dataset.product];
  const out = row.querySelector('output'), msg = row.querySelector('.shop-msg');
  const less = row.querySelector('[data-step="-1"]'), more = row.querySelector('[data-step="1"]');
  const add = row.querySelector('[data-add]');
  let qty = 1, busy = false, resetTimer;
  const label = text => { add.textContent = text; add.setAttribute('aria-label', `${text}: ${product.name}`); };
  const setQty = n => { qty = Math.max(1, n); out.textContent = qty; less.disabled = qty === 1; };
  const setSoldOut = off => { label(off ? 'Sold out' : 'Add to cart'); add.disabled = more.disabled = off; less.disabled = off || qty === 1; };
  let soldOut = row.hasAttribute('data-sold-out'); // starts sold out until Shopify says otherwise
  setSoldOut(soldOut);
  less.addEventListener('click', () => setQty(qty - 1));
  more.addEventListener('click', () => setQty(qty + 1));

  add.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    clearTimeout(resetTimer);
    add.classList.remove('added');
    msg.textContent = '';
    label('Adding…');
    const result = await addLine(product.variant, qty);
    busy = false;
    if (!result.ok) { label('Add to cart'); msg.textContent = result.note; return; }
    label('✓ Added'); add.classList.add('added');
    resetTimer = setTimeout(() => { label('Add to cart'); add.classList.remove('added'); }, 1400);
    setQty(1);
    confetti(add);
    openCart(false);
    $('cartMsg').textContent = result.note;
  });

  product.showVariant = v => {
    const box = row.querySelector('.price');
    if (!v) { box.hidden = !box.hasAttribute('data-fallback'); return; } // keep a price written in the page
    box.querySelectorAll('s').forEach(s => s.remove());
    box.querySelector('b').textContent = money(v.price.amount, v.price.currencyCode);
    if (v.compareAtPrice && Number(v.compareAtPrice.amount) > Number(v.price.amount)) {
      const was = document.createElement('s');
      was.textContent = money(v.compareAtPrice.amount, v.compareAtPrice.currencyCode);
      box.append(was);
    }
    if (soldOut === v.availableForSale) { soldOut = !v.availableForSale; setSoldOut(soldOut); }
  };
});

async function loadPrices() {
  let nodes = [];
  try {
    const data = await shopify(`query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant {
      id availableForSale price { amount currencyCode } compareAtPrice { amount currencyCode } } } }`,
      { ids: Object.values(PRODUCTS).map(p => p.variant) });
    nodes = data.nodes;
  } catch (err) { console.warn(err); }
  // showVariant exists only for products shown on this page (none on the policies page)
  Object.values(PRODUCTS).forEach(p => p.showVariant?.(nodes.find(v => v && v.id === p.variant)));
}

function confetti(el) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#F94730', '#4C4BE3', '#49BFBF', '#AFD9D0', '#EAEA6C'];
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top;
  for (let i = 0; i < 16; i++) {
    const d = document.createElement('div');
    const angle = (i / 16) * 2 * Math.PI;
    const dist = 55 + Math.random() * 35;
    d.style.cssText = `position:fixed;width:9px;height:9px;border-radius:${i % 3 ? '50%' : '2px'};background:${colors[i % 5]};left:${cx}px;top:${cy}px;pointer-events:none;z-index:9999;transition:all .8s cubic-bezier(.17,.67,.48,1.31);opacity:1`;
    document.body.appendChild(d);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      d.style.transform = `translate(${Math.cos(angle) * dist}px,${Math.sin(angle) * dist - 30}px)`;
      d.style.opacity = '0';
    }));
    setTimeout(() => d.remove(), 900);
  }
}

/* Back button can restore this page from memory: pick up a cart changed on another page, then refresh it */
addEventListener('pageshow', e => {
  if (!e.persisted) return;
  leaving = false;
  let saved = cartId;
  try { saved = localStorage.getItem(CART_KEY); } catch (err) {}
  if (saved !== cartId) { cartId = saved; cart = null; }
  renderCart();
  if (cartId) refreshCart();
});
/* Cart started or finished in another tab */
addEventListener('storage', e => {
  if (e.key !== CART_KEY || e.newValue === cartId) return;
  cartId = e.newValue; cart = null; renderCart();
  if (cartId) refreshCart();
});

renderCart();
loadPrices();
if (cartId) refreshCart();
