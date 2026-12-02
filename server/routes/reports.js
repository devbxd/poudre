import { Hono } from 'hono';
import { query } from '../db.js';
import { requireStaff } from '../auth.js';
import { fail, toCsv } from '../lib.js';

export const reports = new Hono();

const PAID = `o.status in ('completed','processing','on-hold')`;

function range(c) {
  const to = c.req.query('to') || new Date().toISOString().slice(0, 10);
  const from = c.req.query('from') || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const days = Math.round((new Date(to) - new Date(from)) / 86400000) + 1;
  const prevTo = new Date(new Date(from).getTime() - 86400000).toISOString().slice(0, 10);
  const prevFrom = new Date(new Date(from).getTime() - days * 86400000).toISOString().slice(0, 10);
  const channel = c.req.query('channel') || null;
  return { from, to, days, prevFrom, prevTo, channel };
}

// Dates are compared in the shop's timezone (Beirut) so "today" means the shop's day
const TZ = `'Asia/Beirut'`;
const inRange = (a, b) => `(o.created_at at time zone ${TZ})::date between ${a}::date and ${b}::date`;

async function totals(from, to, channel) {
  const [r] = await query(`
    select count(*)::int orders, coalesce(sum(o.total - o.refunded_total), 0)::float8 revenue,
      coalesce(avg(o.total), 0)::float8 average, coalesce(sum(o.discount_total), 0)::float8 discounts,
      coalesce((select sum(oi.quantity - oi.refunded_qty) from order_items oi join orders o on o.id = oi.order_id
        where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3)), 0)::int items,
      coalesce((select sum(oi.total - coalesce(oi.purchase_price, 0) * (oi.quantity - oi.refunded_qty)) from order_items oi join orders o on o.id = oi.order_id
        where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) and oi.purchase_price is not null), 0)::float8 profit,
      coalesce((select sum(oi.total) from order_items oi join orders o on o.id = oi.order_id
        where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) and oi.purchase_price is not null), 0)::float8 revenue_with_cost
    from orders o where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3)`, [from, to, channel]);
  return r;
}

reports.get('/overview', requireStaff(), async (c) => {
  const { from, to, prevFrom, prevTo, channel, days } = range(c);
  const p = [from, to, channel];
  const [current, previous, series, channels, payments, topProducts, topCategories, topBrands, hours, staff, recent, stock, pending, today] = await Promise.all([
    totals(from, to, channel),
    totals(prevFrom, prevTo, channel),
    query(`select d::date as day, coalesce(x.revenue, 0)::float8 revenue, coalesce(x.orders, 0)::int orders
      from generate_series($1::date, $2::date, '1 day') d
      left join (select (o.created_at at time zone ${TZ})::date as day, sum(o.total - o.refunded_total) as revenue, count(*) as orders from orders o
        where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) group by 1) x on x.day = d::date order by d`, p),
    query(`select o.channel, count(*)::int orders, sum(o.total - o.refunded_total)::float8 revenue from orders o
      where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) group by 1 order by 3 desc`, p),
    query(`select coalesce(o.payment_title, o.payment_method, 'Other') method, count(*)::int orders, sum(o.total - o.refunded_total)::float8 revenue from orders o
      where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) group by 1 order by 3 desc`, p),
    query(`select oi.product_id id, max(oi.name) name, sum(oi.quantity - oi.refunded_qty)::int qty, sum(oi.total)::float8 revenue,
        (select images->0->>'url' from products where id = oi.product_id) image
      from order_items oi join orders o on o.id = oi.order_id where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3)
      group by oi.product_id order by revenue desc limit 10`, p),
    query(`select c.id, c.name, sum(oi.quantity)::int qty, sum(oi.total)::float8 revenue
      from order_items oi join orders o on o.id = oi.order_id join product_categories pc on pc.product_id = oi.product_id join categories c on c.id = pc.category_id
      where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) and c.parent_id is null group by c.id order by revenue desc limit 8`, p),
    query(`select b.id, b.name, sum(oi.quantity)::int qty, sum(oi.total)::float8 revenue
      from order_items oi join orders o on o.id = oi.order_id join product_brands pb on pb.product_id = oi.product_id join brands b on b.id = pb.brand_id
      where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) group by b.id order by revenue desc limit 8`, p),
    query(`select extract(dow from o.created_at at time zone ${TZ})::int as dow, extract(hour from o.created_at at time zone ${TZ})::int as hour, count(*)::int as orders
      from orders o where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) group by 1, 2`, p),
    query(`select s.id, s.name, count(*)::int orders, sum(o.total - o.refunded_total)::float8 revenue from orders o join staff s on s.id = o.staff_id
      where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) group by s.id order by revenue desc`, p),
    query(`select o.id, o.number, o.status, o.channel, o.total::float8, o.created_at, o.billing->>'first_name' first_name, o.billing->>'last_name' last_name
      from orders o order by o.created_at desc limit 8`),
    query(`select count(*) filter (where p.stock_status = 'outofstock' and p.status = 'publish')::int out_of_stock,
      count(*) filter (where p.manage_stock and p.stock_quantity > 0 and p.stock_quantity <= coalesce(p.low_stock_amount, 3) and p.status = 'publish')::int low_stock
      from products p`),
    query(`select count(*)::int n from orders where status in ('processing','on-hold','pending') and channel = 'online'`),
    totals(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Beirut' }), new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Beirut' }), channel),
  ]);
  return c.json({ range: { from, to, days, prevFrom, prevTo }, current, previous, today, series, channels, payments, topProducts, topCategories, topBrands, hours, staff, recent, stock: stock[0], pending_online: pending[0].n });
});

// Cost of one piece today with the VAT, delivery, discounts… of its last invoice (cost × cost_factor). A product with
// options: the average of its options.
const REAL_COST_PRODUCT = (p) => `(case when ${p}.type = 'variable'
  then (select avg(coalesce(v.purchase_price, ${p}.purchase_price) * coalesce(v.cost_factor, ${p}.cost_factor, 1)) from variations v where v.product_id = ${p}.id)
  else ${p}.purchase_price * coalesce(${p}.cost_factor, 1) end)`;
const REAL_COST_OPTION = (p, v) => `(coalesce(${v}.purchase_price, ${p}.purchase_price) * coalesce(${v}.cost_factor, ${p}.cost_factor, 1))`;

const GROUPS = {
  // stock = what is on the shelf now (sum of the options for a product with options)
  product: { select: `oi.product_id id, coalesce((select p.name from products p where p.id = oi.product_id), max(oi.name)) || case when max(oi.variation_id) is not null then ' (all colours / sizes)' else '' end label, max(oi.sku) sku, (select case when p.type = 'variable' then (select sum(v.stock_quantity) from variations v where v.product_id = p.id and v.manage_stock) when p.manage_stock then p.stock_quantity end from products p where p.id = oi.product_id)::int stock,
    (select round(${REAL_COST_PRODUCT('p')}::numeric, 2) from products p where p.id = oi.product_id)::float8 unit_cost`, join: '', group: 'oi.product_id' },
  variation: { select: `coalesce(oi.variation_id, oi.product_id) id, coalesce((select p.name || ' - ' || nullif((select string_agg(x->>'option', ', ') from jsonb_array_elements(v.attributes) x where coalesce(x->>'option', '') <> ''), '') from variations v join products p on p.id = v.product_id where v.id = max(oi.variation_id)), max(oi.name)) label, max(oi.sku) sku, coalesce((select v.stock_quantity from variations v where v.id = max(oi.variation_id) and v.manage_stock), (select p.stock_quantity from products p where p.id = max(oi.product_id) and p.manage_stock and max(oi.variation_id) is null))::int stock,
    coalesce((select round(${REAL_COST_OPTION('p', 'v')}::numeric, 2) from variations v join products p on p.id = v.product_id where v.id = max(oi.variation_id)),
      (select round(${REAL_COST_PRODUCT('p')}::numeric, 2) from products p where p.id = max(oi.product_id) and max(oi.variation_id) is null))::float8 unit_cost`, join: '', group: 'coalesce(oi.variation_id, oi.product_id)' },
  category: { select: `c.id, c.name label`, join: 'join product_categories pc on pc.product_id = oi.product_id join categories c on c.id = pc.category_id', group: 'c.id' },
  brand: { select: `b.id, b.name label`, join: 'join product_brands pb on pb.product_id = oi.product_id join brands b on b.id = pb.brand_id', group: 'b.id' },
  supplier: { select: `sp.id, sp.name label`, join: 'join products pp on pp.id = oi.product_id join suppliers sp on sp.id = pp.supplier_id', group: 'sp.id' },
  staff: { select: `s.id, s.name label`, join: 'join staff s on s.id = o.staff_id', group: 's.id' },
  payment: { select: `coalesce(o.payment_title, o.payment_method) id, coalesce(o.payment_title, o.payment_method) label`, join: '', group: '1' },
  channel: { select: `o.channel id, o.channel label`, join: '', group: 'o.channel' },
  day: { select: `to_char(o.created_at at time zone ${TZ}, 'YYYY-MM-DD') id, to_char(o.created_at at time zone ${TZ}, 'YYYY-MM-DD') label`, join: '', group: '1' },
  month: { select: `to_char(o.created_at at time zone ${TZ}, 'YYYY-MM') id, to_char(o.created_at at time zone ${TZ}, 'YYYY-MM') label`, join: '', group: '1' },
  hour: { select: `extract(hour from o.created_at at time zone ${TZ})::int id, lpad(extract(hour from o.created_at at time zone ${TZ})::text, 2, '0') || ':00' label`, join: '', group: '1' },
  customer: { select: `o.customer_id id, max(coalesce(nullif(trim(o.billing->>'first_name' || ' ' || coalesce(o.billing->>'last_name', '')), ''), 'Walk-in')) label`, join: '', group: 'o.customer_id' },
};

/**
 * One brand / one category chosen, item by item: EVERY product of it (also those not sold in the period, with 0),
 * with its stock — the full picture of that brand. byOption: one line per colour / size.
 */
async function catalogueReport({ from, to, channel, brand, category, byOption }) {
  const filter = `p.status <> 'archived'
    and ($4::int is null or exists (select 1 from product_brands fb where fb.product_id = p.id and fb.brand_id = $4))
    and ($5::int is null or exists (select 1 from product_categories fc where fc.product_id = p.id and fc.category_id in (
      with recursive tree as (select id from categories where id = $5 union all select c.id from categories c join tree on c.parent_id = tree.id) select id from tree)))`;
  const items = byOption
    ? `select p.id product_id, v.id variation_id, coalesce(v.id, p.id) id,
         p.name || coalesce(' - ' || nullif((select string_agg(x->>'option', ', ') from jsonb_array_elements(v.attributes) x where coalesce(x->>'option', '') <> ''), ''), '') label,
         coalesce(v.sku, p.sku) sku,
         (case when v.id is not null then case when v.manage_stock then v.stock_quantity end when p.manage_stock then p.stock_quantity end)::int stock,
         round((case when v.id is not null then ${REAL_COST_OPTION('p', 'v')} else ${REAL_COST_PRODUCT('p')} end)::numeric, 2)::float8 unit_cost
       from products p left join variations v on v.product_id = p.id and p.type = 'variable' where ${filter} and (p.type <> 'variable' or v.id is not null)`
    : `select p.id product_id, null::int variation_id, p.id id, p.name || case when p.type = 'variable' then ' (all colours / sizes)' else '' end label, p.sku,
         (case when p.type = 'variable' then (select sum(v.stock_quantity) from variations v where v.product_id = p.id and v.manage_stock) when p.manage_stock then p.stock_quantity end)::int stock,
         round(${REAL_COST_PRODUCT('p')}::numeric, 2)::float8 unit_cost
       from products p where ${filter}`;
  const key = byOption ? 'oi.product_id, oi.variation_id' : 'oi.product_id';
  return query(`
    with items as (${items}),
    sales as (
      select ${key}, count(distinct o.id)::int orders, sum(oi.quantity - oi.refunded_qty)::int qty, sum(oi.total)::float8 revenue, sum(oi.subtotal - oi.total)::float8 discounts,
        sum(coalesce(oi.purchase_price, 0) * (oi.quantity - oi.refunded_qty)) filter (where oi.purchase_price is not null)::float8 cost,
        sum(oi.total - coalesce(oi.purchase_price, 0) * (oi.quantity - oi.refunded_qty)) filter (where oi.purchase_price is not null)::float8 profit
      from order_items oi join orders o on o.id = oi.order_id
      where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3) group by ${key})
    select i.id, i.label, i.sku, i.stock, i.unit_cost, coalesce(s.orders, 0) orders, coalesce(s.qty, 0) qty, coalesce(s.revenue, 0) revenue, coalesce(s.discounts, 0) discounts, s.cost, s.profit
    from items i left join sales s on s.product_id = i.product_id ${byOption ? 'and s.variation_id is not distinct from i.variation_id' : ''}
    order by coalesce(s.qty, 0) desc, i.label limit 3000`, [from, to, channel, brand, category]);
}

async function salesReport(c) {
  const { from, to, channel } = range(c);
  const group = c.req.query('group') || 'product';
  const g = GROUPS[group];
  if (!g) fail(400, 'Unknown report');
  const brand = Number(c.req.query('brand')) || null;
  const category = Number(c.req.query('category')) || null;
  if ((brand || category) && (group === 'product' || group === 'variation')) {
    return catalogueReport({ from, to, channel, brand, category, byOption: group === 'variation' });
  }
  return query(`
    select ${g.select}, count(distinct o.id)::int orders, sum(oi.quantity - oi.refunded_qty)::int qty,
      sum(oi.total)::float8 revenue, sum(oi.subtotal - oi.total)::float8 discounts,
      sum(coalesce(oi.purchase_price, 0) * (oi.quantity - oi.refunded_qty)) filter (where oi.purchase_price is not null)::float8 cost,
      sum(oi.total - coalesce(oi.purchase_price, 0) * (oi.quantity - oi.refunded_qty)) filter (where oi.purchase_price is not null)::float8 profit
    from order_items oi join orders o on o.id = oi.order_id ${g.join}
    where ${PAID} and ${inRange('$1', '$2')} and ($3::text is null or o.channel = $3)
      -- optional filters: one brand, one category (with its sub-categories)
      and ($4::int is null or exists (select 1 from product_brands fb where fb.product_id = oi.product_id and fb.brand_id = $4))
      and ($5::int is null or exists (select 1 from product_categories fc where fc.product_id = oi.product_id and fc.category_id in (
        with recursive tree as (select id from categories where id = $5 union all select c.id from categories c join tree on c.parent_id = tree.id) select id from tree)))
    group by ${g.group} order by ${['day', 'month', 'hour'].includes(c.req.query('group')) ? '1' : 'revenue desc'} limit 2000`, [from, to, channel, Number(c.req.query('brand')) || null, Number(c.req.query('category')) || null]);
}

reports.get('/sales', requireStaff('manager'), async (c) => c.json(await salesReport(c)));
reports.get('/sales/export', requireStaff('manager'), async (c) => {
  const rows = await salesReport(c);
  return c.body(toCsv(rows), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="sales-${c.req.query('group') || 'product'}.csv"` });
});

/** Supplier invoices received in the period: products, VAT, other charges (delivery, tips…), total */
const PO_DAY = `(coalesce(po.received_at, po.created_at) at time zone ${TZ})`;
// a category with its sub-categories (Perfumes takes Men's perfumes, Women's perfumes…)
const inCategory = (productId, param) => `exists (select 1 from product_categories fc where fc.product_id = ${productId} and fc.category_id in (
  with recursive tree as (select id from categories where id = ${param} union all select c.id from categories c join tree on c.parent_id = tree.id) select id from tree))`;
const poFilters = (c) => [Number(c.req.query('supplier')) || null, Number(c.req.query('category')) || null];

async function purchasesReport(c) {
  const { from, to } = range(c);
  const day = PO_DAY;
  return query(`
    select po.id, po.number, ${day}::date::text date, coalesce(s.name, '') supplier, po.status, coalesce(po.notes, '') notes,
      (select coalesce(sum((i->>'qty')::numeric), 0) from jsonb_array_elements(po.items) i)::int units,
      coalesce((po.meta->>'vat_rate')::numeric, 0)::float8 vat_rate, coalesce((po.meta->>'vat')::numeric, 0)::float8 vat,
      coalesce((select sum((x->>'amount')::numeric) from jsonb_array_elements(case when jsonb_typeof(po.meta->'extras') = 'array' then po.meta->'extras' else '[]'::jsonb end) x), 0)::float8 other,
      coalesce((select string_agg((x->>'label') || ' ' || (x->>'amount'), ', ') from jsonb_array_elements(case when jsonb_typeof(po.meta->'extras') = 'array' then po.meta->'extras' else '[]'::jsonb end) x), '') other_details,
      po.total::float8 total
    from purchase_orders po left join suppliers s on s.id = po.supplier_id
    where po.status in ('received', 'partial') and ${day}::date between $1::date and $2::date
      and ($3::int is null or po.supplier_id = $3)
      -- with a category chosen: the invoices holding at least one item of it
      and ($4::int is null or exists (select 1 from jsonb_array_elements(po.items) i where (i->>'product_id') ~ '^[0-9]+$' and ${inCategory(`(i->>'product_id')::int`, '$4')}))
    order by ${day} desc, po.id desc`, [from, to, ...poFilters(c)]).then((rows) => rows.map((r) => ({ ...r, products: Math.round((r.total - r.vat - r.other) * 100) / 100 })));
}
reports.get('/purchases', requireStaff('manager'), async (c) => c.json(await purchasesReport(c)));
reports.get('/purchases/export', requireStaff('manager'), async (c) => {
  const rows = (await purchasesReport(c)).map(({ id, ...r }) => r);
  return c.body(toCsv(rows), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="purchases.csv"' });
});

/** Every item received in the period (optionally from one supplier, in one category): pieces, invoice price and real
 *  cost (with its share of the invoice's VAT, delivery, discounts…), one line per item and supplier */
async function purchasedItems(c) {
  const { from, to } = range(c);
  return query(`
    with lines as (
      select po.id po_id, coalesce(s.name, '') supplier, ${PO_DAY}::date d,
        nullif(i->>'product_id', '')::int product_id, nullif(i->>'variation_id', '')::int variation_id, i->>'name' name, coalesce(i->>'sku', '') sku,
        coalesce((i->>'received_qty')::numeric, 0) qty, coalesce((i->>'cost')::numeric, 0) cost,
        case when coalesce((po.meta->>'subtotal')::numeric, 0) > 0 then po.total / (po.meta->>'subtotal')::numeric else 1 end factor
      from purchase_orders po left join suppliers s on s.id = po.supplier_id, jsonb_array_elements(po.items) i
      where po.status in ('received', 'partial') and ${PO_DAY}::date between $1::date and $2::date
        and ($3::int is null or po.supplier_id = $3))
    select l.product_id, l.variation_id, max(l.name) name, max(l.sku) sku, l.supplier,
      sum(l.qty)::int qty, sum(l.qty * l.cost)::float8 amount, sum(l.qty * l.cost * l.factor)::float8 real_total,
      count(distinct l.po_id)::int invoices, max(l.d)::text last_date
    from lines l
    where l.qty <> 0 and ($4::int is null or (l.product_id is not null and ${inCategory('l.product_id', '$4')}))
    group by l.product_id, l.variation_id, l.supplier, case when l.product_id is null then l.name end
    order by amount desc limit 3000`, [from, to, ...poFilters(c)]);
}
reports.get('/purchases/items', requireStaff('manager'), async (c) => c.json(await purchasedItems(c)));
reports.get('/purchases/items/export', requireStaff('manager'), async (c) => {
  const rows = (await purchasedItems(c)).map((r) => ({
    item: r.name, sku: r.sku, supplier: r.supplier, pieces: r.qty, invoice_amount: Math.round(r.amount * 100) / 100,
    cost_each: r.qty ? Math.round((r.real_total / r.qty) * 100) / 100 : '', total_with_vat_delivery: Math.round(r.real_total * 100) / 100, invoices: r.invoices, last_received: r.last_date,
  }));
  return c.body(toCsv(rows), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="items-bought.csv"' });
});

/** Products that did not sell in the period (dead stock) */
reports.get('/dead-stock', requireStaff('manager'), async (c) => {
  const days = Number(c.req.query('days')) || 90;
  return c.json(await query(`
    select p.id, p.name, p.sku, p.stock_quantity, (p.purchase_price * coalesce(p.cost_factor, 1))::float8 cost, (p.stock_quantity * p.purchase_price * coalesce(p.cost_factor, 1))::float8 value,
      (select max(o.created_at) from order_items oi join orders o on o.id = oi.order_id where oi.product_id = p.id) last_sold
    from products p where p.status = 'publish' and p.manage_stock and p.stock_quantity > 0
      and not exists (select 1 from order_items oi join orders o on o.id = oi.order_id where oi.product_id = p.id and o.created_at > now() - make_interval(days => $1::int))
    order by value desc nulls last limit 500`, [days]));
});

/** End-of-day report (Z report) for the POS */
reports.get('/day', requireStaff(), async (c) => {
  const day = c.req.query('date') || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Beirut' });
  const [summary] = await query(`
    select count(*)::int orders, coalesce(sum(o.total), 0)::float8 gross, coalesce(sum(o.refunded_total), 0)::float8 refunds,
      coalesce(sum(o.discount_total), 0)::float8 discounts, coalesce(sum(o.total - o.refunded_total), 0)::float8 net
    from orders o where ${PAID} and ${inRange('$1', '$1')}`, [day]);
  const byPayment = await query(`select coalesce(o.payment_title, o.payment_method) method, count(*)::int orders, sum(o.total - o.refunded_total)::float8 total
    from orders o where ${PAID} and ${inRange('$1', '$1')} group by 1 order by 3 desc`, [day]);
  const byStaff = await query(`select coalesce(s.name, 'Online') name, count(*)::int orders, sum(o.total - o.refunded_total)::float8 total
    from orders o left join staff s on s.id = o.staff_id where ${PAID} and ${inRange('$1', '$1')} group by 1 order by 3 desc`, [day]);
  const items = await query(`select max(oi.name) name, sum(oi.quantity - oi.refunded_qty)::int qty, sum(oi.total)::float8 total
    from order_items oi join orders o on o.id = oi.order_id where ${PAID} and ${inRange('$1', '$1')} group by coalesce(oi.variation_id, oi.product_id), oi.name order by qty desc`, [day]);
  return c.json({ day, summary, byPayment, byStaff, items });
});
