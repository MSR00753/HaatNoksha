const cart = document.querySelector('[data-cart]');
const rows = [...cart.querySelectorAll('[data-cart-row]')].map(row => ({
  row,
  input: row.querySelector('input[type=number]'),
  price: Number(row.dataset.price),
  saved: Number(row.dataset.quantity),
  quantity: Number(row.dataset.quantity),
}));
const status = cart.querySelector('[data-cart-status]');
const checkoutButton = cart.querySelector('form[action="/checkout"] button');
let pending = 0;
let refreshCheckout = false;
let removing = false;
let queue = Promise.resolve();

function renderTotals() {
  let total = 0;
  let count = 0;
  for (const item of rows) {
    item.row.querySelector('[data-cart-quantity]').textContent = item.quantity;
    total += item.price * item.quantity;
    count += item.quantity;
  }
  cart.querySelector('[data-cart-total]').textContent = 'BDT ' + total.toLocaleString('en-BD');
  document.querySelector('.cart-link span').textContent = count;
}

for (const item of rows) {
  const removeForm = item.row.querySelector('input[name=quantity][type=hidden]').form;
  const removeButton = removeForm.querySelector('button');
  removeForm.addEventListener('submit', event => {
    event.preventDefault();
    if (removing) return;
    removing = true;
    removeButton.disabled = true;
    removeButton.textContent = 'Removing…';
    if (checkoutButton) checkoutButton.disabled = true;
    queue.then(() => removeForm.submit());
  });

  if (!item.input) continue;
  const form = item.input.form;
  const schedule = () => {
    const quantity = item.input.valueAsNumber;
    if (removing || !item.input.validity.valid || quantity === item.quantity) return;
    item.quantity = quantity;
    renderTotals();

    const body = new URLSearchParams(new FormData(form));
    pending++;
    if (checkoutButton) checkoutButton.disabled = true;
    status.textContent = 'Saving quantity…';
    queue = queue.then(async () => {
      try {
        const response = await fetch(form.action, {
          method: 'POST',
          headers: {Accept: 'application/json'},
          body,
        });
        if (response.status !== 204) throw new Error();
        item.saved = quantity;
        refreshCheckout ||= Number(item.input.defaultValue) > Number(item.input.max);
        status.textContent = "";
      } catch {
        if (item.quantity === quantity) {
          item.quantity = item.saved;
          item.input.value = item.saved;
          renderTotals();
        }
        status.textContent = 'Could not save that quantity. Check availability and try again.';
      } finally {
        if (--pending === 0 && !removing) {
          if (refreshCheckout) location.reload();
          else if (checkoutButton) checkoutButton.disabled = false;
        }
      }
    });
  };
  form.addEventListener('submit', event => {
    event.preventDefault();
    schedule();
  });
  item.input.addEventListener('input', schedule);
  item.input.addEventListener('change', () => {
    if (!item.input.validity.valid) item.input.value = item.quantity;
  });
}
