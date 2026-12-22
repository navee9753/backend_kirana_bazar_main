import { BillingCartService } from './billing-cart.service';

describe('BillingCartService', () => {
  let cart: BillingCartService;

  beforeEach(() => {
    sessionStorage.clear();
    cart = new BillingCartService();
  });

  it('adds items and increments quantity for a repeated product', () => {
    cart.add({ productId: 1, name: 'Parle-G', unitPrice: 10 });
    const repeated = cart.add({ productId: 1, name: 'Parle-G', unitPrice: 10 });

    expect(repeated.qty).toBe(2);
    expect(cart.items().length).toBe(1);
  });

  it('removes an item', () => {
    cart.add({ productId: 1, name: 'Parle-G', unitPrice: 10 });
    cart.remove(1);

    expect(cart.items()).toEqual([]);
  });

  it('computes the total and persists changes in session storage', () => {
    cart.add({ productId: 1, name: 'Parle-G', unitPrice: 10 });
    cart.add({ productId: 2, name: 'Milk', unitPrice: 30 });
    cart.increment(1);

    expect(cart.total()).toBe(50);
    expect(cart.itemCount()).toBe(3);
    expect(JSON.parse(sessionStorage.getItem('kirana-billing-scan-cart') ?? '[]').length).toBe(2);
  });
});