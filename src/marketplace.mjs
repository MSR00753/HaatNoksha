import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { all, get, initializeLocal, isRemoteDatabase, run, transaction } from './database/client.mjs';

initializeLocal(`
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL, approved INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user INTEGER REFERENCES users, csrf TEXT NOT NULL, cart TEXT NOT NULL DEFAULT '{}', expiry INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY, seller INTEGER NOT NULL REFERENCES users, name TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL, price INTEGER NOT NULL, stock INTEGER NOT NULL CHECK(stock >= 0), approved INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, buyer INTEGER NOT NULL REFERENCES users, seller INTEGER NOT NULL REFERENCES users, address TEXT NOT NULL, phone TEXT NOT NULL, total INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'Placed', created TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE IF NOT EXISTS items(order_id INTEGER NOT NULL REFERENCES orders, product INTEGER NOT NULL REFERENCES products, name TEXT NOT NULL, quantity INTEGER NOT NULL, price INTEGER NOT NULL);
`);
await run(`CREATE TABLE IF NOT EXISTS product_images (
  product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK(media_type IN ('image/jpeg', 'image/png')),
  content BLOB NOT NULL
)`);
const maxPhotoBytes = 1024 * 1024;
const secret = () => randomBytes(32).toString('hex');
const digest = (token) => createHash('sha256').update(token).digest('hex');
function passwordHash(password, salt = secret()) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}
function matches(password, stored) {
  return timingSafeEqual(Buffer.from(stored), Buffer.from(passwordHash(password, stored.split(':')[0])));
}
async function createUser(name, email, password, role) {
  return (await run('INSERT INTO users(name,email,password,role,approved) VALUES (?,?,?,?,?)', name, email, passwordHash(password), role, Number(role !== 'seller'))).lastInsertRowid;
}
if (isRemoteDatabase && (process.env.VERCEL === '1' || process.env.HOSTED_ADMIN_PASSWORD)) {
  const password = process.env.HOSTED_ADMIN_PASSWORD;
  if (!password || password.length < 16 || password.length > 128) {
    throw new Error('Set HOSTED_ADMIN_PASSWORD to a unique password between 16 and 128 characters.');
  }
  const email = (process.env.HOSTED_ADMIN_EMAIL || 'admin@haatnoksha.local').trim().toLowerCase();
  const admin = await get("SELECT id,password FROM users WHERE email=? AND role='admin'", email);
  if (!admin) throw new Error('The configured hosted admin account was not found.');
  if (!matches(password, admin.password)) {
    await transaction(async () => {
      const updated = await run("UPDATE users SET password=? WHERE id=? AND password=? AND role='admin'", passwordHash(password), admin.id, admin.password);
      if (updated.changes) await run('DELETE FROM sessions WHERE user=?', admin.id);
    });
  }
}
if (!isRemoteDatabase && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
  const existing = await get('SELECT role FROM users WHERE email=?', email);
  if (!existing) await createUser('HaatNoksha Admin', email, process.env.ADMIN_PASSWORD, 'admin');
  else if (existing.role !== 'admin') throw new Error('Admin email is already registered');
}

const categories = ['Textiles', 'Home & living', 'Jewelry'];
if (!isRemoteDatabase && process.env.DEMO_CATALOG === '1') {
  await transaction(async () => {
    const email = 'catalog@example.invalid';
    if (!await get('SELECT id FROM users WHERE email=?', email)) {
      const seller = await createUser('The Artisan Studio', email, secret(), 'seller');
      await run('UPDATE users SET approved=1 WHERE id=?', seller);
      for (const [name, category, description, price, stock] of [
        ['Jamdani Everyday Scarf', 'Textiles', 'An airy handwoven scarf with delicate geometric motifs.', 1450, 8],
        ['Woven Jute Basket', 'Home & living', 'A natural jute basket for storing everyday essentials.', 980, 6],
        ['Terracotta Drop Earrings', 'Jewelry', 'Lightweight handmade drops in warm clay tones.', 650, 1],
      ]) await run('INSERT INTO products(seller,name,category,description,price,stock,approved) VALUES(?,?,?,?,?,?,1)', seller, name, category, description, price, stock);
    }
  });
}

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[char]);
const money = (value) => 'BDT ' + Number(value).toLocaleString('en-BD');
const stages = ['Placed', 'Confirmed', 'Shipped', 'Delivered'];
const hasUpload = 'EXISTS (SELECT 1 FROM product_images WHERE product_id=p.id) AS has_upload';
const publicProduct = `SELECT p.*, ${hasUpload}, u.name AS maker, u.email='catalog@example.invalid' AS demo FROM products p JOIN users u ON u.id=p.seller WHERE p.approved=1 AND u.approved=1`;
const csrf = (session) => `<input type="hidden" name="csrf" value="${session.csrf}">`;
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
const button = (label) => `<button>${label}</button>`;
const post = (session, action, contents, multipart = false) => `<form method="post" action="${action}"${multipart ? ' enctype="multipart/form-data"' : ''}>${csrf(session)}${contents}</form>`;
const field = (label, name, options = '', value = '') => `<label>${label}<input name="${name}" value="${escape(value)}" ${options}></label>`;
const assets = new Map([
  ['/cart.js', 'text/javascript; charset=utf-8'], ['/logo.png', 'image/png'], ['/hero.png', 'image/png'], ['/products.png', 'image/png'], ['/style.css', 'text/css; charset=utf-8'],
]);
class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const fail = (message, status) => { throw new UserError(message, status); };
function requireRole(user, ...roles) {
  if (!user) fail('Sign in to continue.', 401);
  if (!roles.includes(user.role)) fail('This account cannot perform that action.', 403);
}
function page(title, body, user, session) {
  const count = Object.values(JSON.parse(session.cart)).reduce((sum, quantity) => sum + quantity, 0);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)} | HaatNoksha</title><link rel="stylesheet" href="/style.css?v=8"></head><body>
    <a class="skip-link" href="#main">Skip to content</a><header class="topbar"><div class="wrap nav"><a href="/" aria-label="HaatNoksha home"><img class="logo" src="/logo.png" alt="HaatNoksha" width="184" height="60"></a><nav aria-label="Main navigation"><a class="shop-link" href="/#shop">Shop</a>
    ${user?.role === 'buyer' ? '<a href="/orders">My orders</a>' : ''}
    ${user?.role === 'seller' ? '<a href="/seller">Seller studio</a>' : ''}
    ${user?.role === 'admin' ? '<a href="/admin">Moderation</a>' : ''}
    <a class="cart-link" href="/cart">Cart <span>${count}</span></a>
    ${user ? post(session, '/logout', button('Sign out')) : '<a href="/login">Sign in</a>'}</nav></div></header>
    <main id="main" class="wrap" tabindex="-1">${body}</main><footer class="site-footer"><div class="wrap"><p class="footer-brand"><strong>HaatNoksha</strong><span>Handmade in Bangladesh</span></p><a href="/#shop">Browse products</a></div></footer></body></html>`;
}
const colors = {Textiles:'textiles', 'Home & living':'home-life', Jewelry:'jewelry'};
function productArt(product) {
  const src = product.has_upload ? '/product-image?id=' + product.id : product.photo;
  if (src) return `<img src="${escape(src)}" referrerpolicy="no-referrer" loading="lazy" alt="${escape(product.name)}">`;
  return '<span aria-hidden="true"></span>';
}
function productMeta(product) {
  return `<p class="meta product-meta"><span>${escape(product.category)}</span><a href="/?seller=${product.seller}#shop">${escape(product.maker)}</a></p>`;
}
function productArtClasses(product) {
  return `product-art ${colors[product.category]} ${product.demo && !product.photo && !product.has_upload ? 'demo-art' : ''}`;
}
function card(product, session) {
  return `<article class="card"><a class="${productArtClasses(product)}" href="/product?id=${product.id}" aria-label="View ${escape(product.name)}">${productArt(product)}</a><div class="card-body">${productMeta(product)}<h3><a href="/product?id=${product.id}">${escape(product.name)}</a></h3><div class="card-bottom"><strong>${money(product.price)}</strong>${product.stock ? post(session, '/cart/add', hidden('id', product.id) + button('Add to cart')) : '<span class="sold-out">Sold out</span>'}</div></div></article>`;
}
async function storefront(url, session) {
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const category = url.searchParams.get('category') ?? '';
  const seller = url.searchParams.get('seller') ?? '';
  const stockOnly = url.searchParams.get('stock') === '1';
  const sort = url.searchParams.get('sort') ?? '';
  const sortOptions = [
    ['newest', 'Newest', 'p.id DESC'],
    ['seller', 'Shop name (A–Z)', 'u.name COLLATE NOCASE, p.name COLLATE NOCASE, p.id'],
    ['price-asc', 'Price: low to high', 'p.price, p.id DESC'],
    ['price-desc', 'Price: high to low', 'p.price DESC, p.id DESC'],
    ['name', 'Product name (A–Z)', 'p.name COLLATE NOCASE, p.id'],
  ];
  const orderBy = sortOptions.find(([key]) => key === sort)?.[2] ?? sortOptions[0][2];
  const sellers = await all('SELECT DISTINCT u.id, u.name FROM products p JOIN users u ON u.id=p.seller WHERE p.approved=1 AND u.approved=1 ORDER BY u.name COLLATE NOCASE, u.id');
  const search = '%' + query + '%';
  const products = await all(publicProduct + ` AND (? = '' OR p.category=?) AND (? = '' OR p.seller=?) AND (? = 0 OR p.stock > 0) AND (p.name LIKE ? OR p.description LIKE ? OR u.name LIKE ?) ORDER BY ${orderBy}`, category, category, seller, seller, Number(stockOnly), search, search, search);
  return `<section class="hero"><div class="hero-copy"><p class="eyebrow">THE HANDMADE MARKETPLACE</p><h1><span>Made by hand.</span> <em>Made to keep.</em></h1><p>Discover textiles, homeware and jewelry from independent makers in Bangladesh.</p><a class="button" href="#shop">Explore the shop</a></div><div class="hero-art" role="img" aria-label="Colorful handmade textiles, woven jute and ceramics"></div></section>
    <section id="shop" class="shop"><div class="section-head"><h2>Shop handmade</h2><a href="/register?role=seller">Open a seller account</a></div>
    <form class="filters" action="/#shop">${field('Search products', 'q', 'type="search" maxlength="100" placeholder="Try Jamdani or jute"', query)}
    <label>Category<select name="category"><option value="">All categories</option>${categories.map((name) => `<option ${name === category ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
    <label>Shop<select name="seller"><option value="">All shops</option>${sellers.map((shop) => `<option value="${shop.id}" ${seller === String(shop.id) ? 'selected' : ''}>${escape(shop.name)}</option>`).join('')}</select></label>
    <label>Sort by<select name="sort">${sortOptions.map(([key, label]) => `<option value="${key}" ${sort === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    <div class="filter-actions"><label class="check"><input type="checkbox" name="stock" value="1" ${stockOnly ? 'checked' : ''}> In stock only</label>${button('Apply filters')}</div></form>
    <div class="results"><span>${products.length} ${products.length === 1 ? 'product' : 'products'}</span>${query || category || seller || stockOnly || (sort && sort !== 'newest') ? '<a href="/#shop">Clear filters</a>' : ''}</div>
    <div class="grid">${products.map((product) => card(product, session)).join('') || '<p>No products found. <a href="/#shop">Clear search</a></p>'}</div></section>`;
}
async function productDetail(id, session) {
  const product = await get(publicProduct + ' AND p.id=?', id);
  if (!product) fail('Product not found.', 404);
  return `<section class="detail"><div class="${productArtClasses(product)}">${productArt(product)}</div><div class="panel">${productMeta(product)}<h1>${escape(product.name)}</h1><p>${escape(product.description)}</p><strong>${money(product.price)}</strong><p>${product.stock} in stock</p>${product.stock ? post(session, '/cart/add', hidden('id', product.id) + button('Add to cart')) : ''}</div></section>`;
}
async function cartItems(cart) {
  return Promise.all(Object.entries(cart).map(async ([id, quantity]) => ({id, quantity, product: await get(publicProduct + ' AND p.id=?', Number(id))})));
}
async function cartPage(user, session) {
  const items = await cartItems(JSON.parse(session.cart));
  if (!items.length) return '<section class="panel"><h1>Your cart</h1><p>Your cart is empty.</p><a class="button" href="/#shop">Browse products</a></section>';
  const total = items.reduce((sum, {product, quantity}) => sum + (product?.price ?? 0) * quantity, 0);
  const ready = items.every(({product, quantity}) => product && product.stock >= quantity);
  return `<script src="/cart.js?v=2" defer></script><div class="detail" data-cart><section class="panel"><h1>Your cart</h1>${items.map(({id, product, quantity}) => {
    const max = Math.min(product?.stock ?? 0, 99);
    const editor = max ? post(session, '/cart/update', hidden('id', id) + field('Quantity', 'quantity', `type="number" min="1" max="${max}" required`, quantity) + '<noscript><button>Save quantity</button></noscript>') : '';
    return `<div class="row" data-cart-row data-price="${product?.price ?? 0}" data-quantity="${quantity}"><div><strong>${escape(product?.name ?? 'Unavailable product')}</strong><p>${product ? escape(product.maker) + ' · ' : ''}<span data-cart-quantity>${quantity}</span> × ${product ? money(product.price) : 'Unavailable'}${product && product.stock < quantity ? ' · Only ' + product.stock + ' available' : ''}</p></div>
    ${editor}${post(session, '/cart/update', hidden('id', id) + hidden('quantity', 0) + button('Remove'))}</div>`;
  }).join('')}<p aria-live="polite"><strong>Total <span data-cart-total>${money(total)}</span></strong></p><p role="status" data-cart-status></p></section>
    <section class="panel"><h2>Checkout</h2><p>Pay cash on delivery.</p>${new Set(items.flatMap(({product}) => product ? [product.seller] : [])).size > 1 ? '<p>Each seller will fulfill their part of your order separately.</p>' : ''}${!ready ? '<p>Adjust or remove unavailable items before checking out.</p>' : user?.role === 'buyer' ? post(session, '/checkout', field('Delivery address', 'address', 'required maxlength="300" autocomplete="street-address"') + field('Phone number', 'phone', 'required type="tel" maxlength="24" autocomplete="tel"') + button('Place order')) : user ? '<p>Checkout requires a buyer account.</p>' : '<a class="button" href="/login?next=cart">Sign in to check out</a>'}</section></div>`;
}

async function ordersPage(user, session, seller = false) {
  const orders = await all('SELECT o.*, u.name AS shop FROM orders o JOIN users u ON u.id=o.seller WHERE o.' + (seller ? 'seller' : 'buyer') + '=? ORDER BY o.id DESC', user.id);
  return (await Promise.all(orders.map(async (order) => {
    const items = await all('SELECT * FROM items WHERE order_id=?', order.id);
    const next = stages[stages.indexOf(order.status) + 1];
    return `<article class="panel order"><div class="section-head"><h3>Order #${order.id}</h3><span class="status">${escape(order.status)}</span></div>${seller ? '' : `<p>Seller: ${escape(order.shop)}</p>`}<ul>${items.map((item) => `<li>${escape(item.name)} × ${item.quantity} · ${money(item.price * item.quantity)}</li>`).join('')}</ul><p>${money(order.total)} · Cash on delivery</p><p>${escape(order.address)} · ${escape(order.phone)}</p>${seller && next ? post(session, '/seller/order', hidden('id', order.id) + hidden('status', next) + button('Mark ' + next.toLowerCase())) : ''}</article>`;
  }))).join('') || '<p>No orders yet.</p>';
}
function listingForm(session, product = {}) {
  return post(session, '/seller/listing', hidden('id', product.id ?? '') +
    field('Product name', 'name', 'required maxlength="100"', product.name) +
    field('Photo URL (optional)', 'photo', 'type="url" maxlength="1000" placeholder="https://..."', product.photo) +
    '<label>Upload photo (optional)<input type="file" name="photo_file" accept="image/jpeg,image/png,.jpg,.jpeg,.png"><span class="meta">JPG or PNG, up to 1 MB. An uploaded photo takes priority over the URL.</span></label>' +
    (product.has_upload ? `<a href="/product-image?id=${product.id}" target="_blank" rel="noopener">View uploaded photo</a><label class="check"><input type="checkbox" name="remove_photo" value="1"> Remove uploaded photo</label>` : '') +
    `<label>Category<select name="category">${categories.map((name) => `<option ${name === product.category ? 'selected' : ''}>${name}</option>`).join('')}</select></label><label>Description<textarea name="description" maxlength="1000" required>${escape(product.description)}</textarea></label>` +
    field('Price in BDT', 'price', 'required type="number" min="1" max="1000000"', product.price) +
    field('Stock', 'stock', 'required type="number" min="0" max="100000"', product.stock) + button(product.id ? 'Save product' : 'Submit listing'), true);
}
async function sellerPage(user, session) {
  requireRole(user, 'seller');
  if (!user.approved) return '<section class="panel"><h1>Seller studio</h1><p>Your application is waiting for approval.</p></section>';
  const products = await all(`SELECT p.*, ${hasUpload} FROM products p WHERE seller=? ORDER BY id DESC`, user.id);
  return `<h1>Seller studio</h1><div class="detail"><section class="panel"><h2>New listing</h2>${listingForm(session)}</section><section><h2>Your listings</h2>${products.map((product) => `<details class="panel"><summary>${escape(product.name)} · ${product.approved ? 'Published' : 'In review'} · ${product.stock} in stock</summary>${listingForm(session, product)}</details>`).join('') || '<p>Your listings will appear here.</p>'}</section></div><section><h2>Orders</h2>${await ordersPage(user, session, true)}</section>`;
}
async function adminPage(user, session, url) {
  requireRole(user, 'admin');
  const sellerQuery = (url.searchParams.get('seller_q') ?? '').trim().slice(0, 150);
  const sellers = await all("SELECT id,name,email FROM users WHERE role='seller' AND approved=0 ORDER BY id");
  const activeSellers = await all(`SELECT u.id,u.name,u.email,COUNT(p.id) AS listings FROM users u
    LEFT JOIN products p ON p.seller=u.id WHERE u.role='seller' AND u.approved=1
      AND (instr(lower(u.name),lower(?))>0 OR instr(lower(u.email),lower(?))>0)
    GROUP BY u.id ORDER BY u.name COLLATE NOCASE, u.id`, sellerQuery, sellerQuery);
  const products = await all(`SELECT p.*, ${hasUpload}, u.name AS maker FROM products p JOIN users u ON u.id=p.seller WHERE p.approved=0 AND u.approved=1 ORDER BY p.id`);
  return `<div class="section-head"><h1>Moderation</h1><a class="button" href="/admin/sales">Sales report</a></div><div class="detail"><section class="panel"><h2>Seller applications</h2>${sellers.map((seller) => `<div class="row"><div><strong>${escape(seller.name)}</strong><p>${escape(seller.email)}</p></div>${post(session, '/admin/seller', hidden('id', seller.id) + button('Approve'))}</div>`).join('') || '<p>No pending applications.</p>'}</section>
    <section class="panel"><h2>Listings in review</h2>${products.map((product) => `<div class="row"><div><strong>${escape(product.name)}</strong><p>${escape(product.maker)} · ${escape(product.category)} · ${money(product.price)}</p><p>${escape(product.description)}</p>${product.has_upload || product.photo ? `<div class="${productArtClasses(product)}">${productArt(product)}</div>` : ''}</div>${post(session, '/admin/listing', hidden('id', product.id) + button('Publish'))}</div>`).join('') || '<p>No pending listings.</p>'}</section></div>
    <section class="panel" id="active-sellers"><h2>Active sellers</h2>
      <form action="/admin#active-sellers" role="search" aria-label="Active sellers">
        ${field('Search sellers', 'seller_q', 'type="search" maxlength="150" placeholder="Seller name or email"', sellerQuery)}
        <div class="filter-actions">${button('Search')}${sellerQuery ? '<a href="/admin#active-sellers">Clear search</a>' : ''}</div>
      </form>
      ${activeSellers.map((seller) => `<div class="row"><div><strong>${escape(seller.name)}</strong><p>${escape(seller.email)} · ${seller.listings} listings</p></div><details><summary>Remove seller</summary><p>This closes the seller account and removes all its listings from the shop. Existing orders stay in order history.</p>${post(session, '/admin/seller/remove', hidden('id', seller.id) + button('Confirm removal'))}</details></div>`).join('') || `<p>${sellerQuery ? 'No active sellers match your search.' : 'No active sellers.'}</p>`}</section>`;
}

async function adminSalesPage(user, url) {
  requireRole(user, 'admin');
  const from = url.searchParams.get('from') ?? '';
  const to = url.searchParams.get('to') ?? '';
  const sellerId = url.searchParams.get('seller') ?? '';
  const validDate = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date).toJSON()?.slice(0, 10) === date;
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
    fail('Choose a valid sales date range.');
  }
  if (sellerId && (!/^\d+$/.test(sellerId) || !Number.isSafeInteger(Number(sellerId)) || Number(sellerId) < 1)) {
    fail('Choose a valid seller.');
  }

  const sellers = await all("SELECT id,name,approved FROM users WHERE role='seller' AND (approved=1 OR EXISTS (SELECT 1 FROM orders WHERE seller=users.id)) ORDER BY name COLLATE NOCASE,id");
  const saleDate = "date(o.created, '+6 hours')";
  const conditions = [];
  const values = [];
  if (from) { conditions.push(saleDate + '>=?'); values.push(from); }
  if (to) { conditions.push(saleDate + '<=?'); values.push(to); }
  if (sellerId) { conditions.push('o.seller=?'); values.push(Number(sellerId)); }
  const rows = await all(`SELECT ${saleDate} AS day, u.name AS seller, u.id AS seller_id,
    i.name AS product, o.status, SUM(i.quantity) AS units, SUM(i.quantity*i.price) AS revenue
    FROM orders o JOIN items i ON i.order_id=o.id JOIN users u ON u.id=o.seller
    ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
    GROUP BY day,u.id,i.product,i.name,o.status
    ORDER BY day DESC,u.name COLLATE NOCASE,i.name COLLATE NOCASE,o.status`, ...values);
  const delivered = rows.filter(row => row.status === 'Delivered').reduce((total, row) => ({
    units: total.units + Number(row.units), revenue: total.revenue + Number(row.revenue),
  }), {units:0, revenue:0});

  return `<div class="section-head"><h1>Sales report</h1><a href="/admin">Back to moderation</a></div>
    <section class="panel"><p>Orders grouped by placement date in Bangladesh time. Delivered sales totals appear separately.</p>
      <form action="/admin/sales" method="get" aria-label="Filter sales">
        ${field('From', 'from', 'type="date"', from)}
        ${field('To', 'to', 'type="date"', to)}
        <label>Seller<select name="seller"><option value="">All sellers</option>${sellers.map(seller => `<option value="${seller.id}"${Number(sellerId) === seller.id ? ' selected' : ''}>${escape(seller.name)} (#${seller.id})${seller.approved < 0 ? ' · Removed' : ''}</option>`).join('')}</select></label>
        <div class="filter-actions">${button('Filter sales')}<a href="/admin/sales">Clear filters</a></div>
      </form>
      <p><strong>Units ordered: ${rows.reduce((sum, row) => sum + Number(row.units), 0)} · Delivered units: ${delivered.units} · Delivered sales value: ${money(delivered.revenue)}</strong></p>
      ${rows.length ? `<div class="sales-table" tabindex="0" role="region" aria-label="Sales results"><table><thead><tr><th scope="col">Order date</th><th scope="col">Seller</th><th scope="col">Product</th><th scope="col">Units</th><th scope="col">Order value</th><th scope="col">Status</th></tr></thead><tbody>
        ${rows.map(row => `<tr><td>${escape(row.day ?? 'Unknown')}</td><td>${escape(row.seller)} (#${row.seller_id})</td><td>${escape(row.product)}</td><td>${row.units}</td><td>${money(row.revenue)}</td><td>${escape(row.status)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p>No orders match these filters.</p>'}
    </section>`;
}

async function issueSession(res, userId = null, cart = '{}') {
  const token = secret();
  const secure = process.env.COOKIE_SECURE === '1' || process.env.VERCEL === '1' ? '; Secure' : '';
  const expiry = Date.now() + 604800000;
  const session = {token: digest(token), user: userId, csrf: secret(), cart};
  await run('DELETE FROM sessions WHERE expiry < ?', Date.now());
  await run('INSERT INTO sessions(token,user,csrf,cart,expiry) VALUES(?,?,?,?,?)', session.token, session.user, session.csrf, session.cart, expiry);
  res.setHeader('Set-Cookie', `hn=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`);
  return session;
}
function redirect(res, path) { res.writeHead(303, {Location: path}); res.end(); }
function number(form, key, min, max) {
  const raw = form.get(key);
  const value = Number(raw);
  if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) fail('Enter a valid ' + key + '.');
  return value;
}
function value(form, key, min, max) {
  const raw = form.get(key) ?? '';
  if (typeof raw !== 'string') fail('Enter a valid ' + key + '.');
  const result = raw.trim();
  if (result.length < min || result.length > max) fail('Enter a valid ' + key + '.');
  return result;
}
async function readListingImage(form) {
  const file = form.get('photo_file');
  if (file === null || (file instanceof File && !file.name && !file.size)) return null;
  if (!(file instanceof File) || !file.size) fail('Choose a JPG or PNG photo.');
  if (file.size > maxPhotoBytes) fail('Choose a photo up to 1 MB.', 413);
  const content = Buffer.from(await file.arrayBuffer());
  const png = content.length >= 45 && content.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
    content.subarray(-12).toString('hex') === '0000000049454e44ae426082';
  const jpeg = content.length >= 16 && content.subarray(0, 3).toString('hex') === 'ffd8ff' &&
    content.subarray(-2).toString('hex') === 'ffd9';
  if (!png && !jpeg) fail('Choose a valid JPG or PNG photo.', 415);
  return {content, type: png ? 'image/png' : 'image/jpeg'};
}
async function checkout(form, user, session) {
  requireRole(user, 'buyer');
  const address = value(form, 'address', 8, 300);
  const phone = value(form, 'phone', 7, 24);
  if (!/^\+?[0-9 ()-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7) fail('Enter a valid phone number.');
  await transaction(async () => {
    const current = await get('SELECT cart FROM sessions WHERE token=?', session.token);
    if (!current) fail('Sign in again.', 401);
    const items = await cartItems(JSON.parse(current.cart));
    if (!items.length) fail('Your cart is empty.');
    if (items.some(({product, quantity}) => !product || product.stock < quantity)) fail('An item is out of stock. Review your cart.', 409);
    const sellerItems = Map.groupBy(items, ({product}) => product.seller);
    for (const [seller, listings] of sellerItems) {
      const total = listings.reduce((sum, {product, quantity}) => sum + product.price * quantity, 0);
      const order = (await run('INSERT INTO orders(buyer,seller,address,phone,total) VALUES(?,?,?,?,?)', user.id, seller, address, phone, total)).lastInsertRowid;
      for (const {product, quantity} of listings) {
        await run('UPDATE products SET stock=stock-? WHERE id=?', quantity, product.id);
        await run('INSERT INTO items VALUES(?,?,?,?,?)', order, product.id, product.name, quantity, product.price);
      }
    }
    await run("UPDATE sessions SET cart='{}' WHERE token=?", session.token);
  });
}

async function handlePost(path, form, user, session, res) {
  if (form.get('csrf') !== session.csrf) fail('Your form expired. Reload and try again.', 403);
  switch (path) {
    case '/register':
    case '/login': {
      if (user) fail('Sign out before switching accounts.', 403);
      const email = value(form, 'email', 3, 254).toLowerCase();
      const password = form.get('password') ?? '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || password.length > 128) fail('Enter a valid email and a password between 8 and 128 characters.');
      const existing = await get('SELECT * FROM users WHERE email=?', email);
      if (path === '/register') {
        if (existing) fail('An account already uses that email.', 409);
        await createUser(value(form, 'name', 2, 100), email, password, form.get('role') === 'seller' ? 'seller' : 'buyer');
        return form.get('next') === 'cart' ? '/login?registered=1&next=cart' : '/login?registered=1';
      }
      if (!existing || !matches(password, existing.password)) fail('Email or password is incorrect.', 401);
      if (existing.role === 'seller' && existing.approved === -1) fail('This seller account has been removed.', 403);
      await issueSession(res, existing.id, session.cart);
      await run('DELETE FROM sessions WHERE token=?', session.token);
      return form.get('next') === 'cart' ? '/cart' : existing.role === 'seller' ? '/seller' : '/';
    }
    case '/logout':
      await issueSession(res);
      await run('DELETE FROM sessions WHERE token=?', session.token);
      return '/';
    case '/cart/add':
    case '/cart/update': {
      const id = number(form, 'id', 1, Number.MAX_SAFE_INTEGER);
      await transaction(async () => {
        const current = await get('SELECT cart FROM sessions WHERE token=?', session.token);
        if (!current) fail('Reload the page and try again.', 403);
        const cart = JSON.parse(current.cart);
        const quantity = path === '/cart/add' ? (cart[id] ?? 0) + 1 : number(form, 'quantity', 0, 99);
        if (quantity) {
          const product = await get(publicProduct + ' AND p.id=?', id);
          if (!product || quantity > product.stock || quantity > 99) fail('That quantity is unavailable.', 409);
          cart[id] = quantity;
        } else delete cart[id];
        await run('UPDATE sessions SET cart=? WHERE token=?', JSON.stringify(cart), session.token);
      });
      return '/cart';
    }
    case '/checkout':
      await checkout(form, user, session);
      return '/orders';
    case '/seller/listing': {
      requireRole(user, 'seller');
      if (user.approved !== 1) fail('Your seller account is awaiting approval.', 403);
      const name = value(form, 'name', 2, 100);
      const category = value(form, 'category', 1, 30);
      if (!categories.includes(category)) fail('Choose a valid category.');
      const description = value(form, 'description', 2, 1000);
      const photo = value(form, 'photo', 0, 1000);
      if (photo) {
        const address = URL.parse(photo);
        if (!address || address.protocol !== 'https:' || address.username || address.password) fail('Enter a valid HTTPS photo URL.');
      }
      const price = number(form, 'price', 1, 1000000);
      const stock = number(form, 'stock', 0, 100000);
      const image = await readListingImage(form);
      const remove = form.get('remove_photo') === '1';
      await transaction(async () => {
        const active = await get("SELECT id FROM users WHERE id=? AND role='seller' AND approved=1", user.id);
        if (!active) fail('This seller account cannot edit listings.', 403);
        let id;
        if (form.get('id')) {
          id = number(form, 'id', 1, Number.MAX_SAFE_INTEGER);
          const result = await run('UPDATE products SET approved=CASE WHEN ?=0 AND name=? AND category=? AND description=? AND price=? AND photo=? THEN approved ELSE 0 END,name=?,category=?,description=?,price=?,photo=?,stock=? WHERE id=? AND seller=?', Number(Boolean(image) || remove), name, category, description, price, photo, name, category, description, price, photo, stock, id, user.id);
          if (!result.changes) fail('Listing not found.', 404);
        } else {
          const result = await run('INSERT INTO products(seller,name,category,description,price,photo,stock,approved) VALUES(?,?,?,?,?,?,?,0)', user.id, name, category, description, price, photo, stock);
          id = result.lastInsertRowid;
        }
        if (image) {
          await run('INSERT INTO product_images(product_id,media_type,content) VALUES (?,?,?) ON CONFLICT(product_id) DO UPDATE SET media_type=excluded.media_type,content=excluded.content', id, image.type, image.content);
        } else if (remove) {
          await run('DELETE FROM product_images WHERE product_id=?', id);
        }
      });
      return '/seller';
    }
    case '/seller/order': {
      requireRole(user, 'seller');
      const id = number(form, 'id', 1, Number.MAX_SAFE_INTEGER);
      const order = await get('SELECT status FROM orders WHERE id=? AND seller=?', id, user.id);
      if (!order) fail('Order not found.', 404);
      const next = stages[stages.indexOf(order.status) + 1];
      if (!next || form.get('status') !== next) fail('That order update is no longer available.', 409);
      const result = await run('UPDATE orders SET status=? WHERE id=? AND seller=? AND status=? AND seller IN (SELECT id FROM users WHERE approved=1)', next, id, user.id, order.status);
      if (!result.changes) fail('The order changed. Try again.', 409);
      return '/seller';
    }
    case '/admin/seller':
    case '/admin/listing': {
      requireRole(user, 'admin');
      const id = number(form, 'id', 1, Number.MAX_SAFE_INTEGER);
      const result = path === '/admin/seller' ? await run("UPDATE users SET approved=1 WHERE id=? AND role='seller' AND approved=0", id) : await run('UPDATE products SET approved=1 WHERE id=? AND seller IN (SELECT id FROM users WHERE approved=1)', id);
      if (!result.changes) fail('Record not found.', 404);
      return '/admin';
    }
    case '/admin/seller/remove': {
      requireRole(user, 'admin');
      const id = number(form, 'id', 1, Number.MAX_SAFE_INTEGER);
      await transaction(async () => {
        const result = await run("UPDATE users SET approved=-1 WHERE id=? AND role='seller' AND approved=1", id);
        if (!result.changes) fail('Active seller not found.', 404);
        await run('DELETE FROM sessions WHERE user=?', id);
      });
      return '/admin';
    }
    default: fail('Page not found.', 404);
  }
}
function authPage(path, url, session) {
  const register = path === '/register';
  const title = register ? 'Create account' : 'Sign in';
  const fromCart = url.searchParams.get('next') === 'cart';
  const nextQuery = fromCart ? '?next=cart' : '';
  const registered = !register && url.searchParams.get('registered') === '1';
  const form = `<h1>${title}</h1>${registered ? '<p class="auth-notice" role="status">Account created. Sign in with your email and password.</p>' : ''}${post(session, path, hidden('next', fromCart ? 'cart' : '') +
    (register ? field('Name', 'name', 'required maxlength="100" autocomplete="name"') : '') +
    field('Email', 'email', 'type="email" required maxlength="254" autocomplete="email"') +
    field('Password', 'password', `type="password" required minlength="8" maxlength="128" autocomplete="${register ? 'new-password' : 'current-password'}"`) +
    (register ? `<label>Account type<select name="role"><option value="buyer">Buyer</option><option value="seller" ${url.searchParams.get('role') === 'seller' ? 'selected' : ''}>Seller</option></select></label>` : '') + button(title))}
    <p>${register ? `<a href="/login${nextQuery}">Already have an account? Sign in</a>` : `<a href="/register${nextQuery}">Create an account</a>`}</p>`;
  return register
    ? `<div class="auth-layout"><div class="auth-art" aria-hidden="true"></div><section class="auth">${form}</section></div>`
    : `<section class="panel sign-in">${form}</section>`;
}
async function readForm(req, path) {
  const type = req.headers['content-type'] ?? '';
  const multipart = path === '/seller/listing' && type.toLowerCase().startsWith('multipart/form-data;');
  if (!multipart && !type.startsWith('application/x-www-form-urlencoded')) fail('Unsupported form format.', 415);
  const limit = multipart ? maxPhotoBytes + 16000 : 16000;
  if (Number(req.headers['content-length']) > limit) fail('This form is too large.', 413);
  const buffers = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail('This form is too large.', 413);
    buffers.push(chunk);
  }
  const body = Buffer.concat(buffers);
  if (!multipart) return new URLSearchParams(body.toString('utf8'));
  try {
    return await new Response(body, {headers: {'Content-Type': type}}).formData();
  } catch {
    fail('The uploaded form could not be read.');
  }
}

export default async function handleRequest(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  let user, session;
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (path === '/health') { res.end('ok'); return; }
    if (req.method === 'GET' && assets.has(path)) {
      const body = readFileSync(new URL('../public' + path, import.meta.url));
      res.writeHead(200, {'Content-Type': assets.get(path), 'Cache-Control': 'public, max-age=3600'});
      res.end(body);
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    const token = req.headers.cookie?.match(/(?:^|; )hn=([a-f0-9]{64})(?:;|$)/)?.[1];
    session = token ? await get('SELECT * FROM sessions WHERE token=? AND expiry>?', digest(token), Date.now()) : null;
    if (req.method === 'GET' && path === '/product-image') {
      user = session?.user ? await get('SELECT id,role FROM users WHERE id=? AND approved>=0', session.user) : null;
      const id = Number(url.searchParams.get('id'));
      if (!Number.isSafeInteger(id) || id < 1) fail('Photo not found.', 404);
      const image = await get(`SELECT i.media_type, i.content FROM product_images i
        JOIN products p ON p.id=i.product_id JOIN users u ON u.id=p.seller
        WHERE p.id=? AND ((p.approved=1 AND u.approved=1) OR p.seller=? OR ?='admin')`, id, user?.id ?? 0, user?.role ?? '');
      if (!image) fail('Photo not found.', 404);
      res.setHeader('Content-Type', image.media_type);
      res.end(Buffer.from(image.content));
      return;
    }
    if (req.method === 'POST') {
      if (!session) fail('Reload the page and try again.', 403);
      const form = await readForm(req, path);
      session = await get('SELECT * FROM sessions WHERE token=? AND expiry>?', session.token, Date.now());
      if (!session) fail('Reload the page and try again.', 403);
      user = session.user ? await get('SELECT * FROM users WHERE id=? AND approved>=0', session.user) : null;
      const destination = await handlePost(path, form, user, session, res);
      if (path === '/cart/update' && req.headers.accept === 'application/json') {
        res.writeHead(204);
        res.end();
        return;
      }
      redirect(res, destination);
      return;
    }
    if (req.method !== 'GET') fail('Method not allowed.', 405);
    session ??= await issueSession(res);
    user = session.user ? await get('SELECT * FROM users WHERE id=? AND approved>=0', session.user) : null;
    const routes = {
      '/': ['Handmade from Bangladesh', () => storefront(url, session)],
      '/product': ['Product', () => productDetail(Number(url.searchParams.get('id')) || 0, session)],
      '/cart': ['Cart', () => cartPage(user, session)],
      '/login': ['Sign in', () => authPage(path, url, session)],
      '/register': ['Create account', () => authPage(path, url, session)],
      '/orders': ['My orders', async () => { requireRole(user, 'buyer'); return '<h1>My orders</h1>' + await ordersPage(user, session); }],
      '/seller': ['Seller studio', () => sellerPage(user, session)],
      '/admin': ['Moderation', () => adminPage(user, session, url)],
      '/admin/sales': ['Sales report', () => adminSalesPage(user, url)],
    };
    if (!Object.hasOwn(routes, path)) fail('Page not found.', 404);
    const [title, render] = routes[path];
    res.end(page(title, await render(), user, session));
  } catch (error) {
    if (!(error instanceof UserError)) console.error(error);
    res.statusCode = error instanceof UserError ? error.status : 500;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const message = error instanceof UserError ? error.message : 'Something went wrong. Please try again.';
    const body = `<section class="panel"><h1>${escape(message)}</h1><p><a href="/cart">View cart</a> · <a href="/login">Sign in</a> · <a href="/">Back to shop</a></p></section>`;
    res.end(page('HaatNoksha', body, user, session ?? {cart:'{}'}));
  }
}
