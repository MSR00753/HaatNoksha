import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const {port} = socket.address();
  socket.close();
  await once(socket, 'close');
  return port;
}

function browser(base) {
  let cookie = '';
  let csrf = '';
  async function request(path, values, accept) {
    const headers = {cookie};
    if (accept) headers.accept = accept;
    const options = {headers, redirect:'manual'};
    if (values) {
      options.method = 'POST';
      if (values instanceof FormData) {
        values.set('csrf', csrf);
        options.body = values;
      } else options.body = new URLSearchParams({...values, csrf});
    }
    const response = await fetch(base + path, options);
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    const type = response.headers.get('content-type');
    if (type?.startsWith('image/')) {
      return {status:response.status, type, bytes:Buffer.from(await response.arrayBuffer())};
    }
    const html = await response.text();
    csrf = html.match(/name="csrf" value="([^"]+)"/)?.[1] ?? csrf;
    return {status:response.status, location:response.headers.get('location'), html};
  }
  return request;
}
async function form(client, path, fields, expected = 303) {
  const response = await client(path, fields);
  assert.equal(response.status, expected, response.html);
  return response;
}
async function register(client, role, name) {
  const credentials = {email:name + '@example.test', password:'sample-password'};
  await client('/register');
  const registration = await form(client, '/register', {role, name, ...credentials});
  assert.equal(registration.location, '/login?registered=1');
  assert.equal((await client(role === 'seller' ? '/seller' : '/orders')).status, 401);
  assert.match((await client(registration.location)).html, /Account created\. Sign in/);
  await form(client, '/login', credentials);
  await client(role === 'seller' ? '/seller' : '/');
}

async function marketplaceFlow(t, useLibsql) {
  const directory = await mkdtemp(join(tmpdir(), 'haatnoksha-'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const env = {...process.env, DATA_DIR:directory, PORT:String(port), DEMO_CATALOG:'0', COOKIE_SECURE:'0',
    ADMIN_EMAIL:'admin@example.test', ADMIN_PASSWORD:'sample-admin-password'};
  delete env.TURSO_DATABASE_URL;
  delete env.TURSO_AUTH_TOKEN;
  delete env.VERCEL;
  delete env.HOSTED_ADMIN_PASSWORD;
  delete env.HOSTED_ADMIN_EMAIL;
  let child, closed;
  t.after(async () => {
    if (child) {
      child.kill();
      await closed;
    }
    for (const name of ['market.sqlite', 'market.sqlite-shm', 'market.sqlite-wal']) {
      await rm(join(directory, name), {force:true});
    }
    await rmdir(directory);
  });
  if (useLibsql) {
    const setup = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/marketplace.mjs')"], {env, encoding:'utf8'});
    assert.equal(setup.status, 0, setup.stderr);
    env.TURSO_DATABASE_URL = pathToFileURL(join(directory, 'market.sqlite')).href;
    env.TURSO_AUTH_TOKEN = 'unused-local-test-token';
    env.HOSTED_ADMIN_EMAIL = env.ADMIN_EMAIL;
    env.HOSTED_ADMIN_PASSWORD = 'sample-hosted-admin-password';
  }
  child = spawn(process.execPath, [useLibsql ? 'server.ts' : 'server.mjs'], {env, stdio:['ignore', 'ignore', 'inherit']});
  closed = once(child, 'close');
  let running = false;
  for (let i = 0; i < 100 && !running; i++) {
    running = await fetch(base + '/health').then((res) => res.ok, () => false);
    if (!running) await pause(40);
  }
  assert.ok(running);
  const admin = browser(base);
  const seller = browser(base);
  const otherSeller = browser(base);
  const buyer = browser(base);
  const otherBuyer = browser(base);
  await register(seller, 'seller', 'First');
  const listing = {name:'Handwoven Jamdani Scarf', category:'Textiles', description:'Handwoven in Bangladesh', price:'1200', stock:'1'};
  await form(seller, '/seller/listing', listing, 403);
  await register(otherSeller, 'seller', 'Second');
  await admin('/login');
  if (useLibsql) await form(admin, '/login', {email:env.ADMIN_EMAIL, password:env.ADMIN_PASSWORD}, 401);
  await form(admin, '/login', {email:env.ADMIN_EMAIL, password:env.HOSTED_ADMIN_PASSWORD ?? env.ADMIN_PASSWORD});
  await admin('/admin');
  await form(admin, '/admin/seller', {id:'2'});
  await form(admin, '/admin/seller', {id:'3'});
  const sellerSearch = (await admin('/admin?seller_q=FIRST%40EXAMPLE.TEST')).html;
  assert.match(sellerSearch, /first@example.test/);
  assert.doesNotMatch(sellerSearch, /second@example.test/);
  assert.match((await admin('/admin?seller_q=unknown')).html, /No active sellers match/);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFMkAAAAASUVORK5CYII=', 'base64');
  function withPhoto(fields, bytes) {
    const upload = new FormData();
    for (const [key, val] of Object.entries(fields)) upload.set(key, val);
    upload.set('photo_file', new Blob([bytes], {type:'image/png'}), 'photo.png');
    return upload;
  }
  const listingWithUrl = {...listing, photo:'https://example.test/fallback.png'};
  await form(seller, '/seller/listing', withPhoto(listingWithUrl, 'not an image'), 415);
  await form(seller, '/seller/listing', withPhoto(listingWithUrl, png));
  assert.equal((await buyer('/product?id=1')).status, 404);
  assert.equal((await buyer('/product-image?id=1')).status, 404);
  assert.equal((await otherSeller('/product-image?id=1')).status, 404);
  assert.deepEqual((await seller('/product-image?id=1')).bytes, png);
  assert.deepEqual((await admin('/product-image?id=1')).bytes, png);
  await form(otherSeller, '/seller/listing', withPhoto({...listing, id:'1'}, png), 404);
  await form(admin, '/admin/listing', {id:'1'});
  const publishedImage = await buyer('/product-image?id=1');
  assert.equal(publishedImage.type, 'image/png');
  assert.deepEqual(publishedImage.bytes, png);
  assert.match((await buyer('/product?id=1')).html, /src="\/product-image\?id=1"/);
  await form(seller, '/seller/listing', {...listingWithUrl, id:'1', remove_photo:'1'});
  assert.equal((await buyer('/product-image?id=1')).status, 404);
  await form(admin, '/admin/listing', {id:'1'});
  assert.match((await buyer('/product?id=1')).html, /src="https:\/\/example.test\/fallback.png"/);
  const results = await buyer('/?q=jamdani&category=Textiles');
  assert.match(results.html, /Handwoven Jamdani Scarf/);
  assert.doesNotMatch((await buyer('/?category=Jewelry')).html, /Handwoven Jamdani Scarf/);
  const secondListing = {...listing, name:'Cotton Patchwork Quilt', price:'2000', stock:'3'};
  await form(otherSeller, '/seller/listing', secondListing);
  await form(admin, '/admin/listing', {id:'2'});
  const shopResults = await buyer('/?seller=2&category=Textiles');
  assert.match(shopResults.html, /Handwoven Jamdani Scarf/);
  assert.doesNotMatch(shopResults.html, /Cotton Patchwork Quilt/);
  const sorted = (await buyer('/?sort=price-desc')).html;
  assert.ok(sorted.indexOf('Cotton Patchwork Quilt') < sorted.indexOf('Handwoven Jamdani Scarf'));
  const bySeller = (await buyer('/?sort=seller')).html;
  assert.ok(bySeller.indexOf('Handwoven Jamdani Scarf') < bySeller.indexOf('Cotton Patchwork Quilt'));
  for (const [client, name] of [[buyer, 'BuyerOne'], [otherBuyer, 'BuyerTwo']]) {
    await register(client, 'buyer', name);
    await form(client, '/cart/add', {id:'1'});
    await form(client, '/admin/listing', {id:'1'}, 403);
  }
  const guest = browser(base);
  await guest('/');
  await form(guest, '/cart/add', {id:'2'});
  assert.match((await guest('/cart')).html, /<script src="\/cart\.js\?v=2" defer>/);
  assert.equal((await guest('/cart.js')).status, 200);
  assert.equal((await guest('/cart/update', {id:'2', quantity:'3'}, 'application/json')).status, 204);
  assert.match((await guest('/cart')).html, /data-cart-total>BDT 6,000</);
  assert.equal((await guest('/cart/update', {id:'2', quantity:'4'}, 'application/json')).status, 409);
  assert.match((await guest('/cart')).html, /data-cart-total>BDT 6,000</);
  await form(guest, '/cart/update', {id:'2', quantity:'0'});
  assert.match((await guest('/cart')).html, /Your cart is empty/);
  await form(guest, '/cart/add', {id:'2'});
  const guestCredentials = {email:'guest-buyer@example.test', password:'sample-password'};
  const guestRegistration = await form(guest, '/register', {role:'buyer', name:'Guest Buyer', next:'cart', ...guestCredentials});
  assert.equal(guestRegistration.location, '/login?registered=1&next=cart');
  assert.equal((await guest('/orders')).status, 401);
  await form(guest, '/login', {...guestCredentials, password:'wrong-password', next:'cart'}, 401);
  assert.equal((await form(guest, '/login', {...guestCredentials, next:'cart'})).location, '/cart');
  assert.match((await guest('/cart')).html, /Cotton Patchwork Quilt/);
  const address = {address:'Dhanmondi, Dhaka', phone:'01700000000'};
  const attempts = await Promise.all([buyer('/checkout', address), otherBuyer('/checkout', address)]);
  assert.deepEqual(attempts.map((result) => result.status).sort(), [303,409]);
  const winner = attempts[0].status === 303 ? buyer : otherBuyer;
  const loser = winner === buyer ? otherBuyer : buyer;
  assert.match((await winner('/orders')).html, /Order #1/);
  assert.doesNotMatch((await loser('/orders')).html, /Order #1/);
  assert.match((await buyer('/product?id=1')).html, /0 in stock/);
  assert.doesNotMatch((await buyer('/?stock=1')).html, /Handwoven Jamdani Scarf/);
  await form(otherSeller, '/seller/order', {id:'1', status:'Confirmed'}, 404);
  await form(seller, '/seller/order', {id:'1', status:'Delivered'}, 409);
  assert.equal((await winner('/admin/sales')).status, 403);
  const pendingSales = (await admin('/admin/sales')).html;
  assert.match(pendingSales, /Handwoven Jamdani Scarf/);
  assert.match(pendingSales, /<td>Placed<\/td>/);
  assert.match(pendingSales, /Units ordered: 1 · Delivered units: 0/);
  for (const status of ['Confirmed', 'Shipped', 'Delivered']) await form(seller, '/seller/order', {id:'1', status});
  assert.match((await winner('/orders')).html, /class="status">Delivered/);
  await form(seller, '/seller/listing', withPhoto({...listing, name:'Handwoven Table Runner'}, png));
  await form(admin, '/admin/listing', {id:'3'});
  await form(loser, '/cart/add', {id:'2'});
  await form(loser, '/checkout', address, 409);
  assert.match((await loser('/cart')).html, /Cotton Patchwork Quilt/);
  assert.match((await loser('/product?id=2')).html, /3 in stock/);
  assert.doesNotMatch((await loser('/orders')).html, /Cotton Patchwork Quilt/);
  await form(loser, '/cart/update', {id:'1', quantity:'0'});
  await form(loser, '/cart/add', {id:'3'});
  await form(loser, '/checkout', address);
  const orders = (await loser('/orders')).html;
  assert.match(orders, /Order #2/);
  assert.match(orders, /Order #3/);
  assert.match(orders, /Cotton Patchwork Quilt/);
  assert.match(orders, /Handwoven Table Runner/);
  assert.match((await loser('/cart')).html, /Your cart is empty/);
  assert.match((await loser('/product?id=2')).html, /2 in stock/);
  assert.match((await loser('/product?id=3')).html, /0 in stock/);
  assert.doesNotMatch((await otherSeller('/seller')).html, /Handwoven Table Runner/);
  await form(otherSeller, '/seller/order', {id:'3', status:'Confirmed'}, 404);
  await form(otherSeller, '/seller/order', {id:'2', status:'Confirmed'});
  await form(winner, '/admin/seller/remove', {id:'2'}, 403);
  await form(admin, '/admin/seller/remove', {id:'2'});
  const day = new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10);
  const sales = await admin('/admin/sales?from=' + day + '&to=' + day + '&seller=2');
  assert.equal(sales.status, 200);
  assert.match(sales.html, /Handwoven Jamdani Scarf<\/td><td>1<\/td>/);
  assert.match(sales.html, /Delivered units: 1/);
  assert.match(sales.html, /Removed/);
  const confirmedSales = (await admin('/admin/sales?seller=3')).html;
  assert.match(confirmedSales, /Cotton Patchwork Quilt/);
  assert.match(confirmedSales, /<td>Confirmed<\/td>/);
  assert.doesNotMatch(confirmedSales, /Handwoven Jamdani Scarf/);
  assert.match((await admin('/admin/sales?to=2000-01-01&from=')).html, /No orders match/);
  assert.equal((await admin('/admin/sales?from=2026-02-30')).status, 400);
  const remaining = (await buyer('/')).html;
  assert.doesNotMatch(remaining, /Handwoven Jamdani Scarf|Handwoven Table Runner/);
  assert.match(remaining, /Cotton Patchwork Quilt/);
  assert.equal((await buyer('/product?id=1')).status, 404);
  assert.equal((await buyer('/product-image?id=3')).status, 404);
  await form(admin, '/admin/listing', {id:'3'}, 404);
  await form(admin, '/admin/seller', {id:'2'}, 404);
  assert.equal((await seller('/seller')).status, 401);
  await seller('/login');
  await form(seller, '/login', {email:'first@example.test', password:'sample-password'}, 403);
  assert.match((await winner('/orders')).html, /Handwoven Jamdani Scarf/);
}

test('moderation, seller isolation and concurrent checkout (local SQLite)', (t) => marketplaceFlow(t, false));
test('moderation, seller isolation and concurrent checkout (Turso client against SQLite)', (t) => marketplaceFlow(t, true));
