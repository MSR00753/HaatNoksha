import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  async function request(path, values) {
    const headers = {cookie};
    const options = {headers, redirect:'manual'};
    if (values) {
      options.method = 'POST';
      options.body = new URLSearchParams({...values, csrf});
    }
    const response = await fetch(base + path, options);
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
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
  await client('/register');
  await form(client, '/register', {role, name, email:name + '@example.test', password:'sample-password'});
  await client(role === 'seller' ? '/seller' : '/');
}

test('moderated listing, seller isolation, concurrent checkout and buyer tracking', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'haatnoksha-'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['server.mjs'], {
    env:{...process.env, DATA_DIR:directory, PORT:String(port), DEMO_CATALOG:'0', COOKIE_SECURE:'0',
      ADMIN_EMAIL:'admin@example.test', ADMIN_PASSWORD:'sample-admin-password'},
    stdio:['ignore', 'ignore', 'inherit'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
    await rm(directory, {recursive:true, force:true});
  });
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
  await form(admin, '/login', {email:'admin@example.test', password:'sample-admin-password'});
  await admin('/admin');
  await form(admin, '/admin/seller', {id:'2'});
  await form(admin, '/admin/seller', {id:'3'});
  await form(seller, '/seller/listing', listing);
  assert.equal((await buyer('/product?id=1')).status, 404);
  await form(otherSeller, '/seller/listing', {...listing, id:'1'}, 404);
  await form(admin, '/admin/listing', {id:'1'});
  const results = await buyer('/?q=jamdani&category=Textiles');
  assert.match(results.html, /Handwoven Jamdani Scarf/);
  assert.doesNotMatch((await buyer('/?category=Jewelry')).html, /Handwoven Jamdani Scarf/);
  const secondListing = {...listing, name:'Cotton Patchwork Quilt', price:'2000'};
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
  for (const status of ['Confirmed', 'Shipped', 'Delivered']) await form(seller, '/seller/order', {id:'1', status});
  assert.match((await winner('/orders')).html, /class="status">Delivered/);
});
